
/**
 * PgRuntimeRecoveryAdapter Integration Tests
 *
 * 测试目标：
 *
 * 1. 验证 Runtime Lease 身份
 * 2. 验证 Fencing Token
 * 3. 验证 Lease 过期保护
 * 4. 验证 Recovery 正常执行
 * 5. 验证 Manifest 原始顺序
 * 6. 验证事务回滚
 *
 * 使用真实 PostgreSQL 测试数据库。
 */

import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach,
    afterEach
} from 'vitest';

import { Pool } from 'pg';

import {
    TransactionManager
} from '../db/transaction-manager.js';

import {
    RecoveryService
} from '../services/recovery.service.js';

import {
    PgRuntimeRecoveryAdapter
} from './postgres-runtime-recovery.adapter.js';

import type {
    RuntimeLeaseContext
} from '../domain/runtime.js';

import {
    createFencingToken
} from '../domain/task-lease.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let transactionManager: TransactionManager;

let recoveryService: RecoveryService;

let adapter: PgRuntimeRecoveryAdapter;


// -----------------------------------------------------
// 1.1 Required Environment Variable
// -----------------------------------------------------

function getRequiredEnv(
    name: string
): string {

    const value = process.env[name];

    if (
        !value ||
        value.trim().length === 0
    ) {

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

    // 防止误操作开发数据库

    if (
        testDatabase === process.env.POSTGRES_DB
    ) {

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


    // 统一使用同一个 TransactionManager

    transactionManager = new TransactionManager(
        pool
    );


    // 创建 RecoveryService

    recoveryService = new RecoveryService(
        transactionManager
    );


    // 创建被测试的 Adapter

    adapter = new PgRuntimeRecoveryAdapter(

        transactionManager,

        recoveryService
    );


    console.log('[Test] PostgreSQL connected');
});


// =====================================================
// 3. Close PostgreSQL
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log(
        '[Test] PostgreSQL connection closed'
    );
});


// =====================================================
// 4. Clean Test Database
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

    // 清理事务回滚测试使用的触发器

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
// 5. Test Data Builder
// =====================================================

interface SeedTaskOptions {

    taskId: string;

    itemIds?: string[];

    leaseOwner?: string | null;

    fencingToken?: number;

    leaseExpired?: boolean;
}


// -----------------------------------------------------
// 5.1 Create Task + Manifest + Result + Checkpoint
// -----------------------------------------------------

async function seedTask(
    options: SeedTaskOptions
): Promise<void> {

    const {

        taskId,

        itemIds = [
            'doc-001',
            'doc-002'
        ],

        leaseOwner = 'runtime-A',

        fencingToken = 7,

        leaseExpired = false

    } = options;


    if (itemIds.length !== 2) {

        throw new Error(
            '当前测试 Fixture 要求两个任务项'
        );
    }


    // =============================================
    // Step 1：创建 Task
    // =============================================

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

                WHEN $5::BOOLEAN
                    THEN clock_timestamp()
                         - INTERVAL '1 second'

                ELSE clock_timestamp()
                     + INTERVAL '1 hour'

            END,

            $4
        )
        `,
        [
            taskId,
            itemIds[0],
            leaseOwner,
            fencingToken,
            leaseExpired
        ]
    );


    // =============================================
    // Step 2：创建 Manifest
    // =============================================

    for (
        let index = 0;
        index < itemIds.length;
        index++
    ) {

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


    // =============================================
    // Step 3：创建 Result
    // =============================================

    for (
        let index = 0;
        index < itemIds.length;
        index++
    ) {

        const itemId = itemIds[index];

        const status =
            index === 0
                ? 'completed'
                : 'failed';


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
                itemId,
                `result-${itemId}`,
                status
            ]
        );
    }


    // =============================================
    // Step 4：创建 Checkpoint
    // =============================================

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
}


// =====================================================
// 6. Runtime Lease Context Builder
// =====================================================

function createLeaseContext(

    taskId: string,

    leaseOwner = 'runtime-A',

    fencingToken = 7

): RuntimeLeaseContext {

    return {

        taskId,

        leaseOwner,

        fencingToken:
            createFencingToken(fencingToken)
    };
}


// =====================================================
// 7. Database State Assertions
// =====================================================

async function expectTaskAndCheckpointUnchanged(

    taskId: string,

    expectedLeaseOwner: string | null,

    expectedFencingToken: number

): Promise<void> {


    // ---------------------------------------------
    // 7.1 检查 Task
    // ---------------------------------------------

    const taskResult = await pool!.query(
        `
        SELECT

            status,

            completed_items,

            current_item_id,

            lease_owner,

            fencing_token::TEXT AS fencing_token

        FROM public.tasks

        WHERE task_id = $1
        `,
        [taskId]
    );


    expect(taskResult.rows).toHaveLength(1);


    expect(taskResult.rows[0]).toMatchObject({

        status: 'failed',

        completed_items: 0,

        current_item_id: 'doc-001',

        lease_owner: expectedLeaseOwner,

        fencing_token:
            String(expectedFencingToken)
    });


    // ---------------------------------------------
    // 7.2 检查 Checkpoint
    // ---------------------------------------------

    const checkpointResult = await pool!.query(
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


    expect(checkpointResult.rows).toHaveLength(1);


    expect(checkpointResult.rows[0]).toMatchObject({

        completed_items: 0,

        next_item_id: 'doc-001',

        checkpoint_version: '1'
    });
}


// =====================================================
// 8. Integration Tests
// =====================================================

describe(
    'PgRuntimeRecoveryAdapter Integration Tests',
    () => {


        // =============================================
        // 8.1 Valid Lease
        // =============================================

        it(
            '有效Lease应该成功恢复任务并返回Snapshot',
            async () => {

                const taskId =
                    'runtime-recovery-001';


                await seedTask({
                    taskId
                });


                const context =
                    createLeaseContext(taskId);


                const snapshot =
                    await adapter.recover(context);


                // 验证 Snapshot

                expect(snapshot).not.toBeNull();


                expect(snapshot!.task).toMatchObject({

                    taskId,

                    status: 'running',

                    completedItems: 1,

                    currentItemId: 'doc-002'
                });


                expect(snapshot!.checkpoint).toMatchObject({

                    taskId,

                    completedItems: 1,

                    nextItemId: 'doc-002',

                    checkpointVersion: 2
                });


                expect(snapshot!.plan).toMatchObject({

                    completedItems: 1,

                    nextItemId: 'doc-002',

                    nextAct: 'retry'
                });


                // 验证数据库中的 Task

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


                // 验证 Checkpoint

                const checkpoint =
                    await pool!.query(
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
            }
        );


        // =============================================
        // 8.2 Wrong Lease Owner
        // =============================================

        it(
            '错误的Runtime Owner不能恢复任务',
            async () => {

                const taskId =
                    'runtime-recovery-002';


                await seedTask({
                    taskId,
                    leaseOwner: 'runtime-A'
                });


                const context =
                    createLeaseContext(
                        taskId,
                        'runtime-B',
                        7
                    );


                const snapshot =
                    await adapter.recover(context);


                expect(snapshot).toBeNull();


                await expectTaskAndCheckpointUnchanged(
                    taskId,
                    'runtime-A',
                    7
                );
            }
        );


        // =============================================
        // 8.3 Wrong Fencing Token
        // =============================================

        it(
            '旧Fencing Token不能恢复任务',
            async () => {

                const taskId =
                    'runtime-recovery-003';


                await seedTask({
                    taskId,
                    leaseOwner: 'runtime-A',
                    fencingToken: 7
                });


                const context =
                    createLeaseContext(
                        taskId,
                        'runtime-A',
                        6
                    );


                const snapshot =
                    await adapter.recover(context);


                expect(snapshot).toBeNull();


                await expectTaskAndCheckpointUnchanged(
                    taskId,
                    'runtime-A',
                    7
                );
            }
        );


        // =============================================
        // 8.4 Expired Lease
        // =============================================

        it(
            '已经过期的Lease不能恢复任务',
            async () => {

                const taskId =
                    'runtime-recovery-004';


                await seedTask({

                    taskId,

                    leaseOwner: 'runtime-A',

                    fencingToken: 7,

                    leaseExpired: true
                });


                const context =
                    createLeaseContext(taskId);


                const snapshot =
                    await adapter.recover(context);


                expect(snapshot).toBeNull();


                await expectTaskAndCheckpointUnchanged(
                    taskId,
                    'runtime-A',
                    7
                );
            }
        );


        // =============================================
        // 8.5 No Lease
        // =============================================

        it(
            '没有Lease的任务不能被恢复',
            async () => {

                const taskId =
                    'runtime-recovery-005';


                await seedTask({

                    taskId,

                    leaseOwner: null,

                    fencingToken: 7
                });


                const context =
                    createLeaseContext(taskId);


                const snapshot =
                    await adapter.recover(context);


                expect(snapshot).toBeNull();


                await expectTaskAndCheckpointUnchanged(
                    taskId,
                    null,
                    7
                );
            }
        );


        // =============================================
        // 8.6 Missing Task
        // =============================================

        it(
            '不存在的Task应该返回null',
            async () => {

                const context =
                    createLeaseContext(
                        'runtime-task-not-exist'
                    );


                const snapshot =
                    await adapter.recover(context);


                expect(snapshot).toBeNull();
            }
        );


        // =============================================
        // 8.7 Manifest Order
        // =============================================

        it(
            '返回的Manifest必须保持原始顺序',
            async () => {

                const taskId =
                    'runtime-recovery-007';


                const originalOrder = [

                    'document-z',

                    'document-a'
                ];


                await seedTask({

                    taskId,

                    itemIds: originalOrder
                });


                const snapshot =
                    await adapter.recover(
                        createLeaseContext(taskId)
                    );


                expect(snapshot).not.toBeNull();


                expect(
                    snapshot!.items.map(
                        item => item.itemId
                    )
                ).toEqual(originalOrder);


                expect(
                    snapshot!.items.map(
                        item => item.itemOrder
                    )
                ).toEqual([0, 1]);
            }
        );


        // =============================================
        // 8.8 Transaction Rollback
        // =============================================

        it(
            'Task更新失败时应该回滚Checkpoint',
            async () => {

                const taskId =
                    'adapter-rollback';


                await seedTask({
                    taskId
                });


                // 创建测试触发器。
                //
                // RecoveryService 首先更新 Checkpoint，
                // 随后更新 Task。
                //
                // 此处强制 Task UPDATE 失败，
                // 验证整个事务是否回滚。

                await pool!.query(`
                    CREATE OR REPLACE FUNCTION
                        public.agent_harness_test_fail_task_update()
                    RETURNS TRIGGER
                    LANGUAGE plpgsql
                    AS $$
                    BEGIN

                        IF NEW.task_id = 'adapter-rollback' THEN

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


                // 执行恢复，预期数据库异常

                await expect(

                    adapter.recover(
                        createLeaseContext(taskId)
                    )

                ).rejects.toThrow(
                    'forced task update failure'
                );


                // 验证 Checkpoint 已回滚

                const checkpoint =
                    await pool!.query(
                        `
                        SELECT

                            completed_items,

                            next_item_id,

                            checkpoint_version::TEXT
                                AS checkpoint_version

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


                // 验证 Task 没有被修改

                await expectTaskAndCheckpointUnchanged(
                    taskId,
                    'runtime-A',
                    7
                );
            }
        );


        // =============================================
        // 8.9 Lease Lost During Recovery
        // =============================================

        it(
            'Recovery执行期间Lease过期应该回滚整个事务',
            async () => {

                const taskId =
                    'runtime-recovery-lease-expiry-during';


                // -----------------------------------------
                // Step 1：创建初始任务数据
                // -----------------------------------------

                await seedTask({
                    taskId
                });


                // -----------------------------------------
                // Step 2：将Lease设置为短期有效
                // -----------------------------------------

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET lease_expires_at =
                        clock_timestamp() + INTERVAL '5 seconds'

                    WHERE task_id = $1
                    `,
                    [taskId]
                );


                // -----------------------------------------
                // Step 3：确认Recovery开始前Lease有效
                // -----------------------------------------

                const initialLease =
                    await pool!.query(
                        `
                        SELECT
                            lease_expires_at >
                                clock_timestamp()
                                AS lease_is_valid

                        FROM public.tasks

                        WHERE task_id = $1
                        `,
                        [taskId]
                    );


                expect(
                    initialLease.rows[0]?.lease_is_valid
                ).toBe(true);


                // -----------------------------------------
                // Step 4：创建延迟Task更新的Trigger
                // -----------------------------------------

                // RecoveryService的执行顺序：
                //
                // 1. 更新Checkpoint
                // 2. 更新Task
                //
                // 在Task更新时暂停5.5秒，
                // 使原本有效的Lease自然过期。

                await pool!.query(`
                    CREATE OR REPLACE FUNCTION
                        public.agent_harness_test_fail_task_update()

                    RETURNS TRIGGER

                    LANGUAGE plpgsql

                    AS $$
                    BEGIN

                        IF NEW.task_id =
                            'runtime-recovery-lease-expiry-during'
                        THEN

                            PERFORM pg_sleep(5.5);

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


                // -----------------------------------------
                // Step 5：执行Recovery
                // -----------------------------------------

                const snapshot =
                    await adapter.recover(
                        createLeaseContext(taskId)
                    );


                // Lease在Recovery期间过期，
                // Adapter应该返回null。

                expect(snapshot).toBeNull();


                // -----------------------------------------
                // Step 6：验证Lease确实已经过期
                // -----------------------------------------

                const finalLease =
                    await pool!.query(
                        `
                        SELECT
                            lease_expires_at <=
                                clock_timestamp()
                                AS lease_expired

                        FROM public.tasks

                        WHERE task_id = $1
                        `,
                        [taskId]
                    );


                expect(
                    finalLease.rows[0]?.lease_expired
                ).toBe(true);


                // -----------------------------------------
                // Step 7：验证事务已经回滚
                // -----------------------------------------

                // Task必须保持原始状态：
                //
                // status = failed
                // completed_items = 0
                // current_item_id = doc-001

                await expectTaskAndCheckpointUnchanged(
                    taskId,
                    'runtime-A',
                    7
                );

            },
            10000
        );


    }
);
