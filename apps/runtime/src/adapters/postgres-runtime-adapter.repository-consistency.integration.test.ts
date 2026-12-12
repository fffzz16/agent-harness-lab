
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    it
} from 'vitest';

import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';

import {
    TransactionManager
} from '../db/transaction-manager.js';

import {
    createFencingToken
} from '../domain/task-lease.js';

import type {
    CommitCompletedItemInput,
    CommitFailedItemInput,
    RuntimeLeaseContext
} from '../domain/runtime.js';

import {
    PgRuntimeExecutionPersistenceAdapter
} from './postgres-runtime-execution-persistence.adapter.js';

import {
    PgRuntimeRecoveryAdapter
} from './postgres-runtime-recovery.adapter.js';

import {
    RecoveryService
} from '../services/recovery.service.js';

import {
    PgTaskRepository
} from '../repositories/postgres-task.repository.js';

import {
    PgResultRepository
} from '../repositories/postgres-result.repository.js';

import {
    PgCheckpointRepository
} from '../repositories/postgres-checkpoint.repository.js';

import {
    PgTaskManifestRepository
} from '../repositories/postgres-task-manifest.repository.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let executionAdapter:
    PgRuntimeExecutionPersistenceAdapter;

let recoveryAdapter:
    PgRuntimeRecoveryAdapter;


// =====================================================
// 2. Repository Instances
// =====================================================

let taskRepository: PgTaskRepository;

let resultRepository: PgResultRepository;

let checkpointRepository: PgCheckpointRepository;

let manifestRepository: PgTaskManifestRepository;


// =====================================================
// 3. Constants
// =====================================================

const TEST_LEASE_OWNER = 'runtime-consistency-test';

const TEST_FENCING_TOKEN_VALUE = 11;

const TEST_FENCING_TOKEN =
    createFencingToken(TEST_FENCING_TOKEN_VALUE);

const FAILURE_TRIGGER_NAME =
    'agent_harness_consistency_fail_task_update';

const FAILURE_FUNCTION_NAME =
    'agent_harness_consistency_fail_task_update';

const createdTaskIds = new Set<string>();


// =====================================================
// 4. Environment Helpers
// =====================================================

function getRequiredEnv(name: string): string {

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


function createTaskId(prefix: string): string {

    const taskId =
        `stage435-${prefix}-${randomUUID()}`;

    createdTaskIds.add(taskId);

    return taskId;
}


// =====================================================
// 5. Initialize PostgreSQL
// =====================================================

beforeAll(async () => {

    const testDatabase = getRequiredEnv(
        'POSTGRES_TEST_DB'
    );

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


    // =====================================================
    // 清理上次异常退出可能遗留的 Trigger 和 Function
    // =====================================================

    // Step 1：删除 Trigger

    await pool.query(`
        DROP TRIGGER IF EXISTS
            agent_harness_consistency_fail_task_update
        ON public.tasks
    `);


    // Step 2：删除 Function

    await pool.query(`
        DROP FUNCTION IF EXISTS
            public.agent_harness_consistency_fail_task_update()
    `);

    // ---------------------------------------------
    // Step 3：初始化 TransactionManager
    // ---------------------------------------------
    const transactionManager =
        new TransactionManager(pool);


    // Execution Adapter

    executionAdapter =
        new PgRuntimeExecutionPersistenceAdapter(
            transactionManager
        );


    // Recovery Adapter

    const recoveryService =
        new RecoveryService(transactionManager);

    recoveryAdapter =
        new PgRuntimeRecoveryAdapter(
            transactionManager,
            recoveryService
        );


    // PostgreSQL Repositories

    taskRepository =
        new PgTaskRepository(pool);

    resultRepository =
        new PgResultRepository(pool);

    checkpointRepository =
        new PgCheckpointRepository(pool);

    manifestRepository =
        new PgTaskManifestRepository(pool);


    console.log(
        '[Test] PostgreSQL connected'
    );
});


// =====================================================
// 6. Close PostgreSQL
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log(
        '[Test] PostgreSQL connection closed'
    );
});


// =====================================================
// 7. Test Cleanup
// =====================================================

afterEach(async () => {

    if (!pool) {
        return;
    }


    // 清理故障注入 Trigger

    await pool.query(`
        DROP TRIGGER IF EXISTS
            ${FAILURE_TRIGGER_NAME}
        ON public.tasks
    `);


    await pool.query(`
        DROP FUNCTION IF EXISTS
            public.${FAILURE_FUNCTION_NAME}()
    `);


    // 只删除当前测试创建的 Task。
    // Result、Checkpoint、Manifest 通过外键级联删除。

    for (const taskId of createdTaskIds) {

        await pool.query(
            `
            DELETE FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );
    }

    createdTaskIds.clear();
});


// =====================================================
// 8. Execution Test Data
// =====================================================

async function seedExecutionTask(
    taskId: string,
    itemId = 'doc-001'
): Promise<void> {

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
            'running',
            0,
            $2,
            $3,
            clock_timestamp() + INTERVAL '5 minutes',
            $4
        )
        `,
        [
            taskId,
            itemId,
            TEST_LEASE_OWNER,
            TEST_FENCING_TOKEN_VALUE
        ]
    );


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
            itemId
        ]
    );
}


// =====================================================
// 9. Recovery Test Data
// =====================================================

async function seedRecoveryTask(
    taskId: string,
    itemIds: readonly string[]
): Promise<void> {

    if (itemIds.length < 2) {

        throw new Error(
            'Recovery测试至少需要两个Manifest项目'
        );
    }


    // ---------------------------------------------
    // 9.1 Task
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
            clock_timestamp() + INTERVAL '5 minutes',
            $4
        )
        `,
        [
            taskId,
            itemIds[0],
            TEST_LEASE_OWNER,
            TEST_FENCING_TOKEN_VALUE
        ]
    );


    // ---------------------------------------------
    // 9.2 Manifest
    // ---------------------------------------------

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


    // ---------------------------------------------
    // 9.3 Result
    // ---------------------------------------------

    await pool!.query(
        `
        INSERT INTO public.task_item_results (
            task_id,
            item_id,
            result,
            status
        )

        VALUES
            ($1, $2, $3, 'completed'),
            ($1, $4, $5, 'failed')
        `,
        [
            taskId,
            itemIds[0],
            `result-${itemIds[0]}`,
            itemIds[1],
            `result-${itemIds[1]}`
        ]
    );


    // ---------------------------------------------
    // 9.4 Checkpoint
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
}


// =====================================================
// 10. Input Builders
// =====================================================

function createCompletedInput(
    taskId: string
): CommitCompletedItemInput {

    return {

        taskId,

        leaseOwner: TEST_LEASE_OWNER,

        fencingToken: TEST_FENCING_TOKEN,

        itemId: 'doc-001',

        result: 'Execution consistency result',

        expectedCheckpointVersion: 1,

        completedItems: 1,

        nextItemId: null
    };
}


function createFailedInput(
    taskId: string
): CommitFailedItemInput {

    return {

        taskId,

        leaseOwner: TEST_LEASE_OWNER,

        fencingToken: TEST_FENCING_TOKEN,

        itemId: 'doc-001',

        errorMessage: 'Execution consistency failure',

        expectedCheckpointVersion: 1,

        completedItems: 0
    };
}


function createLeaseContext(
    taskId: string,
    leaseOwner = TEST_LEASE_OWNER,
    fencingToken = TEST_FENCING_TOKEN_VALUE
): RuntimeLeaseContext {

    return {

        taskId,

        leaseOwner,

        fencingToken: createFencingToken(
            fencingToken
        )
    };
}


// =====================================================
// 11. Failure Injection
// =====================================================

async function installTaskUpdateFailure(
    taskId: string
): Promise<void> {

    await pool!.query(`
        DROP TRIGGER IF EXISTS
            ${FAILURE_TRIGGER_NAME}
        ON public.tasks
    `);


    await pool!.query(`
        CREATE OR REPLACE FUNCTION
            public.${FAILURE_FUNCTION_NAME}()

        RETURNS TRIGGER

        LANGUAGE plpgsql

        AS $$
        BEGIN

            IF NEW.task_id = TG_ARGV[0] THEN

                RAISE EXCEPTION
                    'forced adapter consistency task update failure';

            END IF;

            RETURN NEW;

        END;
        $$
    `);


    // taskId由UUID生成，只包含安全字符。

    await pool!.query(`
        CREATE TRIGGER
            ${FAILURE_TRIGGER_NAME}

        BEFORE UPDATE ON public.tasks

        FOR EACH ROW

        EXECUTE FUNCTION
            public.${FAILURE_FUNCTION_NAME}('${taskId}')
    `);
}


// =====================================================
// 12. Execution Adapter Consistency Tests
// =====================================================

describe(
    '4.3.5.4 Runtime Execution Adapter Repository Consistency',
    () => {


        // -------------------------------------------------
        // E01 Successful Commit
        // -------------------------------------------------

        it(
            'E01 成功提交后Task、Result、Checkpoint Repository读取一致',
            async () => {

                const taskId = createTaskId(
                    'execution-success'
                );

                await seedExecutionTask(taskId);


                const commitResult =
                    await executionAdapter.commitCompletedItem(
                        createCompletedInput(taskId)
                    );

                expect(commitResult).toEqual({

                    status: 'committed'
                });


                // 从三个 Repository 重新读取

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const result =
                    await resultRepository.findByTaskAndItem(
                        taskId,
                        'doc-001'
                    );


                // Task

                expect(task).not.toBeNull();

                expect(task).toMatchObject({

                    taskId,

                    status: 'completed',

                    completedItems: 1,

                    currentItemId: null
                });


                // Checkpoint

                expect(checkpoint).not.toBeNull();

                expect(checkpoint).toMatchObject({

                    taskId,

                    completedItems: 1,

                    nextItemId: null,

                    checkpointVersion: 2
                });


                // Result

                expect(result).not.toBeNull();

                expect(result).toMatchObject({

                    taskId,

                    itemId: 'doc-001',

                    result: 'Execution consistency result',

                    status: 'completed'
                });


                // 三个数据模块必须指向同一任务进度

                expect(task!.completedItems).toBe(
                    checkpoint!.completedItems
                );

                expect(task!.currentItemId).toBe(
                    checkpoint!.nextItemId
                );
            }
        );


        // -------------------------------------------------
        // E02 Failed Commit
        // -------------------------------------------------

        it(
            'E02 失败提交后Result、Task正确更新且Checkpoint不推进',
            async () => {

                const taskId = createTaskId(
                    'execution-failed'
                );

                await seedExecutionTask(taskId);


                const commitResult =
                    await executionAdapter.commitFailedItem(
                        createFailedInput(taskId)
                    );

                expect(commitResult).toEqual({

                    status: 'committed'
                });


                // Repository Readback

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const result =
                    await resultRepository.findByTaskAndItem(
                        taskId,
                        'doc-001'
                    );


                expect(task).toMatchObject({

                    status: 'failed',

                    completedItems: 0,

                    currentItemId: 'doc-001'
                });


                expect(checkpoint).toMatchObject({

                    completedItems: 0,

                    nextItemId: 'doc-001',

                    checkpointVersion: 1
                });


                expect(result).toMatchObject({

                    result: 'Execution consistency failure',

                    status: 'failed'
                });


                // 失败结果不能推动 Checkpoint

                expect(task!.completedItems).toBe(
                    checkpoint!.completedItems
                );

                expect(task!.currentItemId).toBe(
                    checkpoint!.nextItemId
                );
            }
        );


        // -------------------------------------------------
        // E03 Transaction Rollback
        // -------------------------------------------------

        it(
            'E03 Task更新失败时三个Repository均应读取到事务回滚前状态',
            async () => {

                const taskId = createTaskId(
                    'execution-rollback'
                );

                await seedExecutionTask(taskId);

                await installTaskUpdateFailure(taskId);


                await expect(

                    executionAdapter.commitCompletedItem(
                        createCompletedInput(taskId)
                    )

                ).rejects.toThrow(
                    'forced adapter consistency task update failure'
                );


                // Repository Readback

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const result =
                    await resultRepository.findByTaskAndItem(
                        taskId,
                        'doc-001'
                    );


                // Task 未发生改变

                expect(task).toMatchObject({

                    status: 'running',

                    completedItems: 0,

                    currentItemId: 'doc-001'
                });


                // Checkpoint 未发生改变

                expect(checkpoint).toMatchObject({

                    completedItems: 0,

                    nextItemId: 'doc-001',

                    checkpointVersion: 1
                });


                // Result 插入必须一同回滚

                expect(result).toBeNull();
            }
        );

    }
);


// =====================================================
// 13. Recovery Adapter Consistency Tests
// =====================================================

describe(
    '4.3.5.5 Runtime Recovery Adapter Repository Consistency',
    () => {


        const originalOrder = [

            'document-z',

            'document-a',

            'document-middle'
        ];


        // -------------------------------------------------
        // R01 Recovery Snapshot Consistency
        // -------------------------------------------------

        it(
            'R01 Recovery Snapshot必须与Task、Result、Checkpoint、Manifest Repository一致',
            async () => {

                const taskId = createTaskId(
                    'recovery-success'
                );

                await seedRecoveryTask(
                    taskId,
                    originalOrder
                );


                const snapshot =
                    await recoveryAdapter.recover(
                        createLeaseContext(taskId)
                    );


                expect(snapshot).not.toBeNull();


                // -----------------------------------------
                // Snapshot自身一致性
                // -----------------------------------------

                expect(snapshot!.task).toMatchObject({

                    taskId,

                    status: 'running',

                    completedItems: 1,

                    currentItemId: 'document-a'
                });


                expect(snapshot!.checkpoint).toMatchObject({

                    taskId,

                    completedItems: 1,

                    nextItemId: 'document-a',

                    checkpointVersion: 2
                });


                expect(snapshot!.plan).toMatchObject({

                    taskId,

                    completedItems: 1,

                    nextItemId: 'document-a',

                    nextAct: 'retry'
                });


                expect(
                    snapshot!.items.map(
                        item => item.itemId
                    )
                ).toEqual(originalOrder);


                // -----------------------------------------
                // Repository Readback
                // -----------------------------------------

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const results =
                    await resultRepository.listByTask(
                        taskId
                    );

                const manifest =
                    await manifestRepository.listByTask(
                        taskId
                    );


                // Task Repository

                expect(task).toMatchObject({

                    taskId,

                    status: snapshot!.task.status,

                    completedItems:
                        snapshot!.task.completedItems,

                    currentItemId:
                        snapshot!.task.currentItemId
                });


                // Checkpoint Repository

                expect(checkpoint).toMatchObject({

                    taskId,

                    completedItems:
                        snapshot!.checkpoint.completedItems,

                    nextItemId:
                        snapshot!.checkpoint.nextItemId,

                    checkpointVersion:
                        snapshot!.checkpoint.checkpointVersion
                });


                // Result Repository

                expect(results).toHaveLength(2);

                const resultMap = new Map(
                    results.map(
                        result => [
                            result.itemId,
                            result
                        ]
                    )
                );

                expect(
                    resultMap.get('document-z')?.status
                ).toBe('completed');

                expect(
                    resultMap.get('document-a')?.status
                ).toBe('failed');


                // Manifest Repository

                expect(manifest).toEqual(
                    snapshot!.items
                );

                expect(
                    manifest.map(item => item.itemId)
                ).toEqual(originalOrder);


                // 最终验证四个模块的进度关系

                expect(task!.completedItems).toBe(
                    checkpoint!.completedItems
                );

                expect(task!.currentItemId).toBe(
                    checkpoint!.nextItemId
                );

                expect(snapshot!.plan.completedItems).toBe(
                    checkpoint!.completedItems
                );
            }
        );


        // -------------------------------------------------
        // R02 Invalid Lease
        // -------------------------------------------------

        it(
            'R02 无效Lease返回null且不能修改任何持久化数据',
            async () => {

                const taskId = createTaskId(
                    'recovery-invalid-lease'
                );

                await seedRecoveryTask(
                    taskId,
                    originalOrder
                );


                const snapshot =
                    await recoveryAdapter.recover(

                        createLeaseContext(
                            taskId,
                            'runtime-wrong',
                            TEST_FENCING_TOKEN_VALUE
                        )
                    );


                expect(snapshot).toBeNull();


                // Repository Readback

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const results =
                    await resultRepository.listByTask(
                        taskId
                    );

                const manifest =
                    await manifestRepository.listByTask(
                        taskId
                    );


                expect(task).toMatchObject({

                    status: 'failed',

                    completedItems: 0,

                    currentItemId: originalOrder[0]
                });


                expect(checkpoint).toMatchObject({

                    completedItems: 0,

                    nextItemId: originalOrder[0],

                    checkpointVersion: 1
                });


                expect(results).toHaveLength(2);

                expect(
                    results.find(
                        item => item.itemId === originalOrder[0]
                    )?.status
                ).toBe('completed');

                expect(
                    results.find(
                        item => item.itemId === originalOrder[1]
                    )?.status
                ).toBe('failed');


                expect(
                    manifest.map(item => item.itemId)
                ).toEqual(originalOrder);
            }
        );


        // -------------------------------------------------
        // R03 Recovery Transaction Rollback
        // -------------------------------------------------

        it(
            'R03 Task更新失败时Recovery必须回滚Checkpoint和其他修改',
            async () => {

                const taskId = createTaskId(
                    'recovery-rollback'
                );

                await seedRecoveryTask(
                    taskId,
                    originalOrder
                );

                await installTaskUpdateFailure(taskId);


                await expect(

                    recoveryAdapter.recover(
                        createLeaseContext(taskId)
                    )

                ).rejects.toThrow(
                    'forced adapter consistency task update failure'
                );


                // Repository Readback

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const results =
                    await resultRepository.listByTask(
                        taskId
                    );

                const manifest =
                    await manifestRepository.listByTask(
                        taskId
                    );


                // Task 必须保持原始状态

                expect(task).toMatchObject({

                    status: 'failed',

                    completedItems: 0,

                    currentItemId: originalOrder[0]
                });


                // Checkpoint 必须回滚

                expect(checkpoint).toMatchObject({

                    completedItems: 0,

                    nextItemId: originalOrder[0],

                    checkpointVersion: 1
                });


                // 原始 Result 不允许被改变

                expect(results).toHaveLength(2);

                expect(
                    results.find(
                        item => item.itemId === originalOrder[0]
                    )?.status
                ).toBe('completed');

                expect(
                    results.find(
                        item => item.itemId === originalOrder[1]
                    )?.status
                ).toBe('failed');


                // Manifest 不允许被改变

                expect(
                    manifest.map(item => item.itemId)
                ).toEqual(originalOrder);
            }
        );


        // -------------------------------------------------
        // R04 Recovery Idempotency
        // -------------------------------------------------

        it(
            'R04 重复Recovery应该保持一致且不重复推进Checkpoint',
            async () => {

                const taskId = createTaskId(
                    'recovery-idempotent'
                );

                await seedRecoveryTask(
                    taskId,
                    originalOrder
                );


                const firstSnapshot =
                    await recoveryAdapter.recover(
                        createLeaseContext(taskId)
                    );

                expect(firstSnapshot).not.toBeNull();


                const secondSnapshot =
                    await recoveryAdapter.recover(
                        createLeaseContext(taskId)
                    );

                expect(secondSnapshot).not.toBeNull();


                // 两次恢复应该指向同一执行位置

                expect(secondSnapshot!.task).toMatchObject({

                    status: 'running',

                    completedItems: 1,

                    currentItemId: 'document-a'
                });


                expect(secondSnapshot!.checkpoint).toMatchObject({

                    completedItems: 1,

                    nextItemId: 'document-a',

                    checkpointVersion: 2
                });


                expect(secondSnapshot!.plan).toMatchObject({

                    completedItems: 1,

                    nextItemId: 'document-a',

                    nextAct: 'retry',

                    expectedCheckpointVersion: 2
                });


                // Repository 最终状态

                const task =
                    await taskRepository.findById(taskId);

                const checkpoint =
                    await checkpointRepository.findByTaskId(
                        taskId
                    );

                const results =
                    await resultRepository.listByTask(
                        taskId
                    );

                const manifest =
                    await manifestRepository.listByTask(
                        taskId
                    );


                expect(task).toMatchObject({

                    status: 'running',

                    completedItems: 1,

                    currentItemId: 'document-a'
                });


                expect(checkpoint).toMatchObject({

                    completedItems: 1,

                    nextItemId: 'document-a',

                    checkpointVersion: 2
                });


                expect(results).toHaveLength(2);

                expect(
                    manifest.map(item => item.itemId)
                ).toEqual(originalOrder);
            }
        );

    }
);
