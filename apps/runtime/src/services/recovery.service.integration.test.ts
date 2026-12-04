
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach,
    afterEach
} from 'vitest';

import { Pool, type PoolClient } from 'pg';

import { TransactionManager } from '../db/transaction-manager.js';
import { RecoveryService } from './recovery.service.js';

// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;
let service: RecoveryService;

function getRequiredEnv(name: string): string {
    const value = process.env[name];

    if (!value || value.trim().length === 0) {
        throw new Error(
            `Missing test environment variable: ${name}`
        );
    }

    return value.trim();
}

// =====================================================
// 2. Initialize Test Database
// =====================================================

beforeAll(async () => {
    const testDatabase = getRequiredEnv(
        'POSTGRES_TEST_DB'
    );

    if (testDatabase === process.env.POSTGRES_DB) {
        throw new Error(
            '测试数据库不能与开发数据库相同'
        );
    }

    pool = new Pool({
        host: process.env.POSTGRES_HOST ?? '127.0.0.1',
        port: Number(process.env.POSTGRES_PORT ?? 5432),
        database: testDatabase,
        user: getRequiredEnv('POSTGRES_USER'),
        password: getRequiredEnv('POSTGRES_PASSWORD'),
        max: 5,
        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    service = new RecoveryService(
        new TransactionManager(pool)
    );

    console.log('[Test] PostgreSQL connected');
});

afterAll(async () => {
    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});

// =====================================================
// 3. Clean Test Database
// =====================================================

beforeEach(async () => {
    await pool!.query(`
        TRUNCATE TABLE
            public.task_item_results,
            public.task_checkpoints,
            public.task_items,
            public.tasks
    `);
});

afterEach(async () => {
    await pool!.query(`
        DROP TRIGGER IF EXISTS
            agent_harness_test_fail_task_update
        ON public.tasks
    `);

    await pool!.query(`
        DROP FUNCTION IF EXISTS
            public.agent_harness_test_fail_task_update()
    `);
});

// =====================================================
// 4. Test Data Builder
// =====================================================

interface SeedTaskOptions {
    taskId: string;

    taskStatus?: 'pending' | 'running' | 'failed' | 'completed';

    taskCompletedItems?: number;

    taskCurrentItemId?: string | null;

    itemIds?: string[];

    results?: Array<{
        itemId: string;
        status: 'completed' | 'failed';
    }>;

    checkpointCompletedItems?: number;

    checkpointNextItemId?: string | null;
}

async function seedTask(
    options: SeedTaskOptions
): Promise<void> {

    const {
        taskId,
        taskStatus = 'failed',
        taskCompletedItems = 0,
        taskCurrentItemId = 'doc-001',

        itemIds = [
            'doc-001',
            'doc-002'
        ],

        results = [
            {
                itemId: 'doc-001',
                status: 'completed'
            },
            {
                itemId: 'doc-002',
                status: 'failed'
            }
        ],

        checkpointCompletedItems = 0,
        checkpointNextItemId = 'doc-001'

    } = options;

    // 1. 创建 Task

    await pool!.query(
        `
        INSERT INTO public.tasks (
            task_id,
            status,
            completed_items,
            current_item_id
        )
        VALUES ($1, $2, $3, $4)
        `,
        [
            taskId,
            taskStatus,
            taskCompletedItems,
            taskCurrentItemId
        ]
    );

    // 2. 创建 Manifest

    for (let index = 0; index < itemIds.length; index++) {
        await pool!.query(
            `
            INSERT INTO public.task_items (
                task_id,
                item_id,
                item_order
            )
            VALUES ($1, $2, $3)
            `,
            [
                taskId,
                itemIds[index],
                index
            ]
        );
    }

    // 3. 创建 Result

    for (const result of results) {
        await pool!.query(
            `
            INSERT INTO public.task_item_results (
                task_id,
                item_id,
                result,
                status
            )
            VALUES ($1, $2, $3, $4)
            `,
            [
                taskId,
                result.itemId,
                `result-${result.itemId}`,
                result.status
            ]
        );
    }

    // 4. 创建 Checkpoint

    await pool!.query(
        `
        INSERT INTO public.task_checkpoints (
            task_id,
            completed_items,
            next_item_id,
            checkpoint_version
        )
        VALUES ($1, $2, $3, 1)
        `,
        [
            taskId,
            checkpointCompletedItems,
            checkpointNextItemId
        ]
    );
}



/**
 * 等待指定数量的 PostgreSQL FOR UPDATE 查询进入锁等待状态。
 *
 * 不要求所有请求都直接被同一个 PID 阻塞，
 * 因为 PostgreSQL 可能存在锁等待队列。
 */
async function waitForBlockedQueries(
    pool: Pool,
    expectedCount: number
): Promise<void> {

    const deadline = Date.now() + 3000;

    while (Date.now() < deadline) {

        const result = await pool.query<{
            pid: number;
            wait_event: string;
            blocking_pids: number[];
        }>(
            `
            SELECT
                activity.pid,
                activity.wait_event,
                pg_blocking_pids(activity.pid) AS blocking_pids
            FROM pg_stat_activity AS activity
            WHERE activity.datname = current_database()
              AND activity.pid <> pg_backend_pid()
              AND activity.wait_event_type = 'Lock'
              AND activity.query ILIKE '%FOR UPDATE%'
              AND cardinality(
                  pg_blocking_pids(activity.pid)
              ) > 0
            `
        );

        if (result.rows.length >= expectedCount) {

            console.log(
                '[Test] Observed blocked queries:',
                result.rows
            );

            return;
        }

        await new Promise(resolve =>
            setTimeout(resolve, 50)
        );
    }

    // 输出 PostgreSQL 当前活动连接，便于诊断

    const diagnostic = await pool.query(`
        SELECT
            pid,
            state,
            wait_event_type,
            wait_event,
            pg_blocking_pids(pid) AS blocking_pids,
            LEFT(query, 300) AS query
        FROM pg_stat_activity
        WHERE datname = current_database()
        ORDER BY pid
    `);

    console.error(
        '[Test] PostgreSQL activity diagnostic:',
        diagnostic.rows
    );

    throw new Error(
        `锁等待检测超时：预期 ${expectedCount} 个，` +
        `实际观察到的锁等待数量不足`
    );
}


// =====================================================
// 5. Integration Tests
// =====================================================

describe('RecoveryService PostgreSQL Integration Tests', () => {

    // -------------------------------------------------
    // 5.1 正常恢复失败任务
    // -------------------------------------------------

    it('应该成功恢复失败任务并持久化状态', async () => {

        const taskId = 'task-recovery-001';

        await seedTask({ taskId });

        const result = await service.recover(taskId);

        expect(result.plan.completedItems).toBe(1);
        expect(result.plan.nextItemId).toBe('doc-002');
        expect(result.plan.nextAct).toBe('retry');

        const task = await pool!.query(
            `
            SELECT status, completed_items, current_item_id
            FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(task.rows[0]).toMatchObject({
            status: 'running',
            completed_items: 1,
            current_item_id: 'doc-002'
        });

        const checkpoint = await pool!.query(
            `
            SELECT completed_items, next_item_id,
                   checkpoint_version
            FROM public.task_checkpoints
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(checkpoint.rows[0]).toMatchObject({
            completed_items: 1,
            next_item_id: 'doc-002',
            checkpoint_version: '2'
        });
    });

    // -------------------------------------------------
    // 5.2 全部文档完成
    // -------------------------------------------------

    it('所有文档完成后应该持久化completed状态', async () => {

        const taskId = 'task-recovery-002';

        await seedTask({
            taskId,

            taskStatus: 'running',
            taskCompletedItems: 1,
            taskCurrentItemId: 'doc-002',

            results: [
                {
                    itemId: 'doc-001',
                    status: 'completed'
                },
                {
                    itemId: 'doc-002',
                    status: 'completed'
                }
            ],

            checkpointCompletedItems: 1,
            checkpointNextItemId: 'doc-002'
        });

        const result = await service.recover(taskId);

        expect(result.plan.nextAct).toBe('completed');
        expect(result.plan.completedItems).toBe(2);
        expect(result.plan.nextItemId).toBeNull();

        const task = await pool!.query(
            `
            SELECT status, completed_items, current_item_id
            FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(task.rows[0]).toMatchObject({
            status: 'completed',
            completed_items: 2,
            current_item_id: null
        });

        const checkpoint = await pool!.query(
            `
            SELECT completed_items, next_item_id,
                   checkpoint_version
            FROM public.task_checkpoints
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(checkpoint.rows[0]).toMatchObject({
            completed_items: 2,
            next_item_id: null,
            checkpoint_version: '2'
        });
    });

    // -------------------------------------------------
    // 5.3 幂等性
    // -------------------------------------------------

    it('重复恢复不应该重复更新Checkpoint', async () => {

        const taskId = 'task-recovery-003';

        await seedTask({
            taskId,

            taskStatus: 'running',
            taskCompletedItems: 1,
            taskCurrentItemId: 'doc-002',

            checkpointCompletedItems: 1,
            checkpointNextItemId: 'doc-002'
        });

        const first = await service.recover(taskId);

        const second = await service.recover(taskId);

        expect(first.checkpoint.checkpointVersion).toBe(1);
        expect(second.checkpoint.checkpointVersion).toBe(1);

        const checkpoint = await pool!.query(
            `
            SELECT checkpoint_version
            FROM public.task_checkpoints
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(checkpoint.rows[0].checkpoint_version).toBe('1');
    });

    // -------------------------------------------------
    // 5.4 真实数据库事务回滚
    // -------------------------------------------------

    it('Task更新失败时应该回滚Checkpoint', async () => {

        const taskId = 'task-rollback';

        await seedTask({ taskId });

        // 创建数据库触发器。
        // 当 RecoveryService 更新指定 Task 时，
        // PostgreSQL 主动抛出异常。

        await pool!.query(`
            CREATE OR REPLACE FUNCTION
                public.agent_harness_test_fail_task_update()
            RETURNS TRIGGER
            LANGUAGE plpgsql
            AS $$
            BEGIN
                IF NEW.task_id = 'task-rollback' THEN
                    RAISE EXCEPTION
                        'forced task update failure';
                END IF;

                RETURN NEW;
            END;
            $$
        `);

        await pool!.query(`
            CREATE TRIGGER
                agent_harness_test_fail_task_update
            BEFORE UPDATE ON public.tasks
            FOR EACH ROW
            EXECUTE FUNCTION
                public.agent_harness_test_fail_task_update()
        `);

        await expect(
            service.recover(taskId)
        ).rejects.toThrow(
            'forced task update failure'
        );

        // 验证 Checkpoint 被真实回滚

        const checkpoint = await pool!.query(
            `
            SELECT completed_items, next_item_id,
                   checkpoint_version
            FROM public.task_checkpoints
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(checkpoint.rows[0]).toMatchObject({
            completed_items: 0,
            next_item_id: 'doc-001',
            checkpoint_version: '1'
        });

        // 验证 Task 也没有被修改

        const task = await pool!.query(
            `
            SELECT status, completed_items, current_item_id
            FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(task.rows[0]).toMatchObject({
            status: 'failed',
            completed_items: 0,
            current_item_id: 'doc-001'
        });
    });

    // -------------------------------------------------
    // 5.5 并发恢复
    // -------------------------------------------------


it('两个并发恢复请求应该在Task行锁上串行执行', async () => {

    const taskId = 'task-concurrent-lock';

    await seedTask({ taskId });

    // 获取独立数据库连接
    const blocker = await pool!.connect();

    let transactionStarted = false;

    const recoveryPromises: Promise<unknown>[] = [];

    try {

        // 1. 测试连接开启事务

        await blocker.query('BEGIN');

        transactionStarted = true;


        // 2. 获取当前连接的 PostgreSQL PID

        const pidResult = await blocker.query<{
            pid: number;
        }>(
            'SELECT pg_backend_pid() AS pid'
        );

        const blockerPid = Number(
            pidResult.rows[0].pid
        );


        // 3. 主动锁定目标 Task

        await blocker.query(
            `
            SELECT task_id
            FROM public.tasks
            WHERE task_id = $1
            FOR UPDATE
            `,
            [taskId]
        );


        // 4. 启动两个恢复请求

        const firstPromise = service.recover(taskId);

        const secondPromise = service.recover(taskId);

        recoveryPromises.push(
            firstPromise,
            secondPromise
        );

        // 立即为两个 Promise 注册完成处理
        const completion = Promise.all([
            firstPromise,
            secondPromise
        ]);


        // 5. 验证两个请求确实正在等待行锁

        await waitForBlockedQueries(
            pool!,
            2
        );


        // 6. 释放测试连接持有的锁

        await blocker.query('COMMIT');

        transactionStarted = false;


        // 7. 等待两个恢复请求完成

        const [first, second] = await completion;


        // 8. 两个请求都应该读取到正确恢复位置

        expect(first.plan.completedItems).toBe(1);

        expect(second.plan.completedItems).toBe(1);

        expect(first.plan.nextItemId).toBe('doc-002');

        expect(second.plan.nextItemId).toBe('doc-002');


        // 9. Checkpoint 只能递增一次

        expect(first.checkpoint.checkpointVersion).toBe(2);

        expect(second.checkpoint.checkpointVersion).toBe(2);


        // 10. 验证数据库最终状态

        const checkpoint = await pool!.query(
            `
            SELECT
                completed_items,
                next_item_id,
                checkpoint_version
            FROM public.task_checkpoints
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(checkpoint.rows[0]).toMatchObject({

            completed_items: 1,

            next_item_id: 'doc-002',

            checkpoint_version: '2'

        });


        const task = await pool!.query(
            `
            SELECT
                status,
                completed_items,
                current_item_id
            FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(task.rows[0]).toMatchObject({

            status: 'running',

            completed_items: 1,

            current_item_id: 'doc-002'

        });

    } finally {

        // 确保测试异常时也释放锁

        if (transactionStarted) {

            await blocker.query('ROLLBACK').catch(() => undefined);
        }

        await Promise.allSettled(recoveryPromises);

        blocker.release();
    }

    }, 10000);


});
