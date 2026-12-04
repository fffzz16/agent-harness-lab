
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach
} from 'vitest';

import { Pool } from 'pg';

import { TransactionManager } from '../db/transaction-manager.js';

import { PgLeaseRepository } from '../repositories/postgres-lease.repository.js';

import { PgRuntimeRecoveryAdapter } from '../adapters/postgres-runtime-recovery.adapter.js';

import { PgRuntimeExecutionPersistenceAdapter } from '../adapters/postgres-runtime-execution-persistence.adapter.js';

import { LeaseService } from './lease.service.js';

import { HeartbeatService } from './heartbeat.service.js';

import { RecoveryService } from './recovery.service.js';

import { RuntimeExecutor } from './runtime-executor.js';

import type { TaskItemProcessor } from './task-item-processor.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let transactionManager: TransactionManager;


const LEASE_DURATION_MS = 60_000;

const HEARTBEAT_INTERVAL_MS = 20_000;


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
// 2. Initialize PostgreSQL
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

        host:
            process.env.POSTGRES_HOST ?? '127.0.0.1',

        port:
            Number(process.env.POSTGRES_PORT ?? 5432),

        database:
            testDatabase,

        user:
            getRequiredEnv('POSTGRES_USER'),

        password:
            getRequiredEnv('POSTGRES_PASSWORD'),

        max: 5,

        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    transactionManager = new TransactionManager(pool);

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


// =====================================================
// 4. Test Data Builder
// =====================================================

interface SeedResult {

    itemId: string;

    status: 'completed' | 'failed';

    result?: string;
}


interface SeedTaskOptions {

    taskId: string;

    itemIds?: string[];

    existingResults?: SeedResult[];

    leaseOwner?: string | null;

    fencingToken?: number;
}


/**
 * 创建完整测试任务：
 *
 * 1. Task
 * 2. Manifest
 * 3. Checkpoint
 * 4. 可选的历史 Result
 *
 * 默认不创建 Lease。
 */
async function seedTask(
    options: SeedTaskOptions
): Promise<void> {

    const {

        taskId,

        itemIds = [
            'doc-001',
            'doc-002'
        ],

        existingResults = [],

        leaseOwner = null,

        fencingToken = 0

    } = options;


    if (itemIds.length === 0) {

        throw new Error(
            '测试任务至少需要一个任务项'
        );
    }


    // ---------------------------------------------
    // 4.1 创建 Task
    // ---------------------------------------------

    await pool!.query(
        `
        INSERT INTO public.tasks (
            task_id,
            status,
            completed_items,
            current_item_id,
            lease_owner,
            lease_expires_at,
            fencing_token
        )

        VALUES (
            $1,
            'failed',
            0,
            $2,
            $3,

            CASE
                WHEN $3::TEXT IS NULL
                    THEN NULL

                ELSE
                    clock_timestamp()
                    + INTERVAL '5 minutes'
            END,

            $4
        )
        `,
        [
            taskId,
            itemIds[0],
            leaseOwner,
            fencingToken
        ]
    );


    // ---------------------------------------------
    // 4.2 创建 Manifest
    // ---------------------------------------------

    await pool!.query(
        `
        INSERT INTO public.task_items (
            task_id,
            item_id,
            item_order
        )

        SELECT
            $1,
            manifest.item_id,
            (manifest.ordinality - 1)::INTEGER

        FROM unnest($2::TEXT[])
            WITH ORDINALITY
            AS manifest(item_id, ordinality)
        `,
        [
            taskId,
            itemIds
        ]
    );


    // ---------------------------------------------
    // 4.3 创建 Checkpoint
    // ---------------------------------------------

    await pool!.query(
        `
        INSERT INTO public.task_checkpoints (
            task_id,
            completed_items,
            next_item_id,
            checkpoint_version
        )

        VALUES ($1, 0, $2, 1)
        `,
        [
            taskId,
            itemIds[0]
        ]
    );


    // ---------------------------------------------
    // 4.4 创建历史 Result
    // ---------------------------------------------

    for (const item of existingResults) {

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
                item.itemId,
                item.result ?? `seed-${item.itemId}`,
                item.status
            ]
        );
    }
}


// =====================================================
// 5. Runtime Factory
// =====================================================

/**
 * 创建真实 Runtime 执行环境。
 *
 * 所有核心依赖均使用真实实现：
 *
 * PostgreSQL
 *     ↓
 * PgLeaseRepository
 *     ↓
 * LeaseService
 *     ↓
 * HeartbeatService
 *
 * PostgreSQL
 *     ↓
 * RecoveryService
 *     ↓
 * PgRuntimeRecoveryAdapter
 *
 * PostgreSQL
 *     ↓
 * PgRuntimeExecutionPersistenceAdapter
 *
 * 最后由 RuntimeExecutor 统一编排。
 */
function createRuntimeExecutor(
    processor: TaskItemProcessor
): RuntimeExecutor {

    // 1. Lease Repository

    const leaseRepository =
        new PgLeaseRepository(pool!);


    // 2. Lease Service

    const leaseService =
        new LeaseService(leaseRepository);


    // 3. Heartbeat Service

    const heartbeatService =
        new HeartbeatService(leaseService);


    // 4. Recovery Service

    const recoveryService =
        new RecoveryService(transactionManager);


    // 5. Recovery Adapter

    const recoveryPort =
        new PgRuntimeRecoveryAdapter(
            transactionManager,
            recoveryService
        );


    // 6. Persistence Adapter

    const persistence =
        new PgRuntimeExecutionPersistenceAdapter(
            transactionManager
        );


    // 7. Runtime Executor

    return new RuntimeExecutor({

        leaseService,

        heartbeatService,

        recoveryPort,

        persistence,

        processor
    });
}


// =====================================================
// 6. Runtime Input Builder
// =====================================================

function createExecutionInput(
    taskId: string,
    leaseOwner = 'runtime-A'
) {

    return {

        taskId,

        leaseOwner,

        leaseDurationMs:
            LEASE_DURATION_MS,

        heartbeatIntervalMs:
            HEARTBEAT_INTERVAL_MS
    };
}


// =====================================================
// 7. Database Read Helpers
// =====================================================

async function readTask(taskId: string) {

    const result = await pool!.query(
        `
        SELECT
            status,
            completed_items,
            current_item_id,
            lease_owner,
            lease_expires_at,
            fencing_token::TEXT AS fencing_token

        FROM public.tasks

        WHERE task_id = $1
        `,
        [taskId]
    );

    return result.rows[0] as {

        status: string;

        completed_items: number;

        current_item_id: string | null;

        lease_owner: string | null;

        lease_expires_at: Date | null;

        fencing_token: string;
    };
}


async function readCheckpoint(taskId: string) {

    const result = await pool!.query(
        `
        SELECT
            completed_items,
            next_item_id,
            checkpoint_version::TEXT AS checkpoint_version

        FROM public.task_checkpoints

        WHERE task_id = $1
        `,
        [taskId]
    );

    return result.rows[0] as {

        completed_items: number;

        next_item_id: string | null;

        checkpoint_version: string;
    };
}


async function readResults(taskId: string) {

    const result = await pool!.query(
        `
        SELECT
            r.item_id,
            r.result,
            r.status

        FROM public.task_item_results r

        INNER JOIN public.task_items i

            ON r.task_id = i.task_id

            AND r.item_id = i.item_id

        WHERE r.task_id = $1

        ORDER BY i.item_order ASC
        `,
        [taskId]
    );

    return result.rows as Array<{

        item_id: string;

        result: string;

        status: string;
    }>;
}


// =====================================================
// 8. RuntimeExecutor Integration Tests
// =====================================================

describe(
    'RuntimeExecutor PostgreSQL Integration Tests',
    () => {


        // =============================================
        // Test 01
        // 正常完成完整任务
        // =============================================

        it(
            '应该通过真实 PostgreSQL 完成多个任务项',
            async () => {

                const taskId = 'runtime-e2e-001';

                await seedTask({
                    taskId
                });


                const processedItems: string[] = [];


                const processor: TaskItemProcessor = {

                    async process({ itemId, signal }) {

                        expect(signal.aborted).toBe(false);

                        processedItems.push(itemId);

                        return {
                            result: `processed:${itemId}`
                        };
                    }
                };


                const executor =
                    createRuntimeExecutor(processor);


                const execution =
                    await executor.execute(
                        createExecutionInput(taskId)
                    );


                // -------------------------------------
                // 验证 Runtime 执行结果
                // -------------------------------------

                expect(execution.status).toBe('completed');

                expect(execution.completedItems).toBe(2);

                expect(execution.currentItemId).toBeNull();

                expect(execution.error).toBeNull();

                expect(execution.cleanupError).toBeNull();

                expect(execution.fencingToken).toBe(1);


                // -------------------------------------
                // 验证 Processor 执行顺序
                // -------------------------------------

                expect(processedItems).toEqual([
                    'doc-001',
                    'doc-002'
                ]);


                // -------------------------------------
                // 验证 Task
                // -------------------------------------

                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'completed',

                    completed_items: 2,

                    current_item_id: null,

                    lease_owner: null,

                    lease_expires_at: null,

                    fencing_token: '1'
                });


                // -------------------------------------
                // 验证 Checkpoint
                // -------------------------------------

                const checkpoint =
                    await readCheckpoint(taskId);

                expect(checkpoint).toMatchObject({

                    completed_items: 2,

                    next_item_id: null,

                    checkpoint_version: '3'
                });


                // -------------------------------------
                // 验证 Result
                // -------------------------------------

                const results =
                    await readResults(taskId);

                expect(results).toEqual([

                    {
                        item_id: 'doc-001',

                        result: 'processed:doc-001',

                        status: 'completed'
                    },

                    {
                        item_id: 'doc-002',

                        result: 'processed:doc-002',

                        status: 'completed'
                    }

                ]);
            }
        );


        // =============================================
        // Test 02
        // 从历史完成记录恢复
        // =============================================

        it(
            '应该识别历史完成结果并从下一个任务项继续执行',
            async () => {

                const taskId = 'runtime-e2e-002';


                // doc-001 已经完成
                // 但 Checkpoint 仍然停留在 0

                await seedTask({

                    taskId,

                    existingResults: [

                        {
                            itemId: 'doc-001',

                            status: 'completed',

                            result: 'historical-result'
                        }

                    ]
                });


                const processedItems: string[] = [];


                const processor: TaskItemProcessor = {

                    async process({ itemId }) {

                        processedItems.push(itemId);

                        return {
                            result: `processed:${itemId}`
                        };
                    }
                };


                const executor =
                    createRuntimeExecutor(processor);


                const execution =
                    await executor.execute(
                        createExecutionInput(taskId)
                    );


                // -------------------------------------
                // 验证 Runtime
                // -------------------------------------

                expect(execution.status).toBe('completed');

                expect(execution.completedItems).toBe(2);


                // -------------------------------------
                // 不能重复处理 doc-001
                // -------------------------------------

                expect(processedItems).toEqual([
                    'doc-002'
                ]);


                // -------------------------------------
                // 验证 Checkpoint 修复
                // -------------------------------------

                const checkpoint =
                    await readCheckpoint(taskId);

                expect(checkpoint).toMatchObject({

                    completed_items: 2,

                    next_item_id: null,

                    checkpoint_version: '3'
                });


                // -------------------------------------
                // 验证历史结果没有丢失
                // -------------------------------------

                const results =
                    await readResults(taskId);

                expect(results).toEqual([

                    {
                        item_id: 'doc-001',

                        result: 'historical-result',

                        status: 'completed'
                    },

                    {
                        item_id: 'doc-002',

                        result: 'processed:doc-002',

                        status: 'completed'
                    }

                ]);


                const task = await readTask(taskId);

                expect(task.status).toBe('completed');

                expect(task.lease_owner).toBeNull();
            }
        );


        // =============================================
        // Test 03
        // Processor 失败后重新执行
        // =============================================

        it(
            '失败任务项应该持久化并允许下一次 Runtime 重试',
            async () => {

                const taskId = 'runtime-e2e-003';


                await seedTask({
                    taskId
                });


                // -------------------------------------
                // 第一次执行：Processor 故意失败
                // -------------------------------------

                const failingProcessor: TaskItemProcessor = {

                    async process() {

                        throw new Error(
                            'Simulated processor failure'
                        );
                    }
                };


                const firstExecutor =
                    createRuntimeExecutor(failingProcessor);


                const firstExecution =
                    await firstExecutor.execute(
                        createExecutionInput(
                            taskId,
                            'runtime-A'
                        )
                    );


                expect(firstExecution.status).toBe('failed');

                expect(firstExecution.completedItems).toBe(0);

                expect(firstExecution.error).toContain(
                    'Simulated processor failure'
                );


                // 验证失败结果已经保存

                const failedResults =
                    await readResults(taskId);

                expect(failedResults).toEqual([

                    {
                        item_id: 'doc-001',

                        result: 'Simulated processor failure',

                        status: 'failed'
                    }

                ]);


                // 失败不能推进 Checkpoint

                const failedCheckpoint =
                    await readCheckpoint(taskId);

                expect(failedCheckpoint).toMatchObject({

                    completed_items: 0,

                    next_item_id: 'doc-001',

                    checkpoint_version: '1'
                });


                // 失败任务必须释放 Lease

                const failedTask =
                    await readTask(taskId);

                expect(failedTask.status).toBe('failed');

                expect(failedTask.lease_owner).toBeNull();


                // -------------------------------------
                // 第二次执行：使用新的 Runtime 重试
                // -------------------------------------

                const retriedItems: string[] = [];


                const successfulProcessor: TaskItemProcessor = {

                    async process({ itemId }) {

                        retriedItems.push(itemId);

                        return {
                            result: `retry-success:${itemId}`
                        };
                    }
                };


                const secondExecutor =
                    createRuntimeExecutor(successfulProcessor);


                const secondExecution =
                    await secondExecutor.execute(
                        createExecutionInput(
                            taskId,
                            'runtime-B'
                        )
                    );


                // -------------------------------------
                // 验证重试完成
                // -------------------------------------

                expect(secondExecution.status).toBe('completed');

                expect(secondExecution.completedItems).toBe(2);

                expect(secondExecution.fencingToken).toBe(2);


                expect(retriedItems).toEqual([

                    'doc-001',

                    'doc-002'

                ]);


                // -------------------------------------
                // 验证失败结果被成功结果覆盖
                // -------------------------------------

                const finalResults =
                    await readResults(taskId);

                expect(finalResults).toEqual([

                    {
                        item_id: 'doc-001',

                        result: 'retry-success:doc-001',

                        status: 'completed'
                    },

                    {
                        item_id: 'doc-002',

                        result: 'retry-success:doc-002',

                        status: 'completed'
                    }

                ]);


                // -------------------------------------
                // 验证最终数据库状态
                // -------------------------------------

                const finalTask =
                    await readTask(taskId);

                expect(finalTask.status).toBe('completed');

                expect(finalTask.completed_items).toBe(2);

                expect(finalTask.lease_owner).toBeNull();


                const finalCheckpoint =
                    await readCheckpoint(taskId);

                expect(finalCheckpoint).toMatchObject({

                    completed_items: 2,

                    next_item_id: null,

                    checkpoint_version: '3'
                });
            }
        );


        // =============================================
        // Test 04
        // 其他 Runtime 持有有效 Lease
        // =============================================

        it(
            '其他 Runtime 持有有效 Lease 时应该拒绝执行',
            async () => {

                const taskId = 'runtime-e2e-004';


                await seedTask({

                    taskId,

                    leaseOwner: 'runtime-other',

                    fencingToken: 9
                });


                let processorCalled = false;


                const processor: TaskItemProcessor = {

                    async process() {

                        processorCalled = true;

                        return {
                            result: 'should-not-execute'
                        };
                    }
                };


                const executor =
                    createRuntimeExecutor(processor);


                const execution =
                    await executor.execute(
                        createExecutionInput(
                            taskId,
                            'runtime-A'
                        )
                    );


                // -------------------------------------
                // 验证 Runtime 拒绝执行
                // -------------------------------------

                expect(execution.status).toBe(
                    'lease_unavailable'
                );

                expect(execution.fencingToken).toBeNull();

                expect(processorCalled).toBe(false);


                // -------------------------------------
                // 验证原 Lease 没有被覆盖
                // -------------------------------------

                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'failed',

                    lease_owner: 'runtime-other',

                    fencing_token: '9'
                });


                // -------------------------------------
                // 验证数据库没有产生结果
                // -------------------------------------

                const results =
                    await readResults(taskId);

                expect(results).toEqual([]);


                const checkpoint =
                    await readCheckpoint(taskId);

                expect(checkpoint).toMatchObject({

                    completed_items: 0,

                    next_item_id: 'doc-001',

                    checkpoint_version: '1'
                });
            }
        );

    }
);
