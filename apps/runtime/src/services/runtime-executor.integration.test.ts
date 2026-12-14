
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


        // =============================================
        // Test 05
        // Runtime 崩溃后从最后一个已提交任务项继续
        // =============================================

        it(
            'Runtime在任务项处理中崩溃后，新Runtime应该从最后一个已提交任务项继续执行',
            async () => {

                const taskId = 'runtime-crash-001';


                // -------------------------------------
                // 1. 创建任务
                // -------------------------------------

                await seedTask({

                    taskId,

                    itemIds: [
                        'doc-001',
                        'doc-002',
                        'doc-003'
                    ],

                    existingResults: [

                        {
                            itemId: 'doc-001',

                            status: 'completed',

                            result: 'committed:doc-001'
                        }

                    ],

                    leaseOwner: 'runtime-A',

                    fencingToken: 1
                });


                // -------------------------------------
                // 2. 模拟 doc-001 已经成功提交
                // -------------------------------------

                await pool!.query(
                    `
                    UPDATE public.task_checkpoints

                    SET
                        completed_items = 1,

                        next_item_id = 'doc-002',

                        checkpoint_version = 2

                    WHERE task_id = $1
                    `,
                    [taskId]
                );


                // -------------------------------------
                // 3. 模拟 Runtime A 正在处理 doc-002
                //
                // doc-001 已完成
                // doc-002 尚未提交
                // -------------------------------------

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET
                        status = 'running',

                        completed_items = 1,

                        current_item_id = 'doc-002',

                        lease_expires_at =
                            clock_timestamp()
                            - INTERVAL '1 second'

                    WHERE task_id = $1
                    `,
                    [taskId]
                );


                // -------------------------------------
                // 4. Runtime A 崩溃后的数据库状态
                // -------------------------------------

                const crashedTask =
                    await readTask(taskId);

                expect(crashedTask).toMatchObject({

                    status: 'running',

                    completed_items: 1,

                    current_item_id: 'doc-002',

                    lease_owner: 'runtime-A',

                    fencing_token: '1'
                });


                // -------------------------------------
                // 5. 启动 Runtime B
                // -------------------------------------

                const processedItems: string[] = [];


                const processor: TaskItemProcessor = {

                    async process({ itemId }) {

                        processedItems.push(itemId);

                        return {

                            result: `recovered:${itemId}`
                        };
                    }
                };


                const executor =
                    createRuntimeExecutor(processor);


                const execution =
                    await executor.execute(
                        createExecutionInput(
                            taskId,
                            'runtime-B'
                        )
                    );


                // -------------------------------------
                // 6. 验证 Runtime B 执行结果
                // -------------------------------------

                expect(execution.status).toBe('completed');

                expect(execution.completedItems).toBe(3);

                expect(execution.currentItemId).toBeNull();

                expect(execution.fencingToken).toBe(2);

                expect(execution.error).toBeNull();

                expect(execution.cleanupError).toBeNull();


                // -------------------------------------
                // 7. 验证执行顺序
                //
                // doc-001 不允许重复执行
                // doc-002 必须重新执行
                // -------------------------------------

                expect(processedItems).toEqual([

                    'doc-002',

                    'doc-003'

                ]);


                // -------------------------------------
                // 8. 验证最终 Task
                // -------------------------------------

                const finalTask =
                    await readTask(taskId);

                expect(finalTask).toMatchObject({

                    status: 'completed',

                    completed_items: 3,

                    current_item_id: null,

                    lease_owner: null,

                    lease_expires_at: null,

                    fencing_token: '2'
                });


                // -------------------------------------
                // 9. 验证最终 Checkpoint
                // -------------------------------------

                const finalCheckpoint =
                    await readCheckpoint(taskId);

                expect(finalCheckpoint).toMatchObject({

                    completed_items: 3,

                    next_item_id: null,

                    checkpoint_version: '4'
                });


                // -------------------------------------
                // 10. 验证最终 Result
                // -------------------------------------

                const finalResults =
                    await readResults(taskId);

                expect(finalResults).toEqual([

                    {
                        item_id: 'doc-001',

                        result: 'committed:doc-001',

                        status: 'completed'
                    },

                    {
                        item_id: 'doc-002',

                        result: 'recovered:doc-002',

                        status: 'completed'
                    },

                    {
                        item_id: 'doc-003',

                        result: 'recovered:doc-003',

                        status: 'completed'
                    }

                ]);

            }
        );


        // =============================================
        // Test 06
        // Lease 过期后 Runtime B 接管任务
        // 旧 Runtime A 不允许继续提交结果
        // =============================================

        it(
            'Lease过期后新Runtime接管任务时旧Runtime不能提交结果',
            async () => {

                const taskId = 'runtime-takeover-001';


                // -------------------------------------
                // 1. 创建任务
                // -------------------------------------

                await seedTask({

                    taskId,

                    itemIds: [
                        'doc-001',
                        'doc-002',
                        'doc-003'
                    ],

                    existingResults: [

                        {
                            itemId: 'doc-001',

                            status: 'completed',

                            result: 'committed:doc-001'
                        }

                    ]
                });


                // -------------------------------------
                // 2. 设置已经提交的任务进度
                // -------------------------------------

                await pool!.query(
                    `
                    UPDATE public.task_checkpoints

                    SET
                        completed_items = 1,

                        next_item_id = 'doc-002',

                        checkpoint_version = 2

                    WHERE task_id = $1
                    `,
                    [taskId]
                );


                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET
                        status = 'running',

                        completed_items = 1,

                        current_item_id = 'doc-002'

                    WHERE task_id = $1
                    `,
                    [taskId]
                );


                // -------------------------------------
                // 3. 创建 Runtime A 的执行控制
                // -------------------------------------

                let notifyRuntimeAStarted!: () => void;

                const runtimeAStarted =
                    new Promise<void>(resolve => {

                        notifyRuntimeAStarted = resolve;
                    });


                let releaseRuntimeA!: (
                    result: string
                ) => void;

                const runtimeAResult =
                    new Promise<string>(resolve => {

                        releaseRuntimeA = resolve;
                    });


                const runtimeAProcessedItems: string[] = [];


                const runtimeAProcessor: TaskItemProcessor = {

                    async process({ itemId }) {

                        runtimeAProcessedItems.push(itemId);

                        notifyRuntimeAStarted();

                        // 模拟 Runtime A 长时间处理任务项
                        // 暂时不返回结果

                        return {

                            result: await runtimeAResult
                        };
                    }
                };


                const runtimeAExecutor =
                    createRuntimeExecutor(
                        runtimeAProcessor
                    );


                let runtimeAExecutionPromise:
                    ReturnType<RuntimeExecutor['execute']> | null = null;


                // -------------------------------------
                // 4. 创建 Runtime B 的执行控制
                // -------------------------------------

                let notifyRuntimeBStarted!: () => void;

                const runtimeBStarted =
                    new Promise<void>(resolve => {

                        notifyRuntimeBStarted = resolve;
                    });


                let releaseRuntimeB!: (
                    result: string
                ) => void;

                const runtimeBResult =
                    new Promise<string>(resolve => {

                        releaseRuntimeB = resolve;
                    });


                const runtimeBProcessedItems: string[] = [];


                const runtimeBProcessor: TaskItemProcessor = {

                    async process({ itemId }) {

                        runtimeBProcessedItems.push(itemId);

                        if (itemId === 'doc-002') {

                            notifyRuntimeBStarted();

                            // 等待测试主动释放
                            // 确保 Runtime B 仍持有 Lease

                            return {

                                result: await runtimeBResult
                            };
                        }

                        return {

                            result: `runtime-B:${itemId}`
                        };
                    }
                };


                const runtimeBExecutor =
                    createRuntimeExecutor(
                        runtimeBProcessor
                    );


                let runtimeBExecutionPromise:
                    ReturnType<RuntimeExecutor['execute']> | null = null;


                try {

                    // ---------------------------------
                    // 5. Runtime A 获取 Lease 并开始执行
                    // ---------------------------------

                    runtimeAExecutionPromise =
                        runtimeAExecutor.execute({

                            ...createExecutionInput(
                                taskId,
                                'runtime-A'
                            ),

                            // 延长 Lease，避免测试期间
                            // Heartbeat 定时续期干扰测试

                            leaseDurationMs: 120_000,

                            heartbeatIntervalMs: 100_000
                        });


                    // 等待 Runtime A 进入 Processor

                    await Promise.race([

                        runtimeAStarted,

                        runtimeAExecutionPromise.then(() => {

                            throw new Error(
                                'Runtime A 在进入 Processor 前结束'
                            );
                        })

                    ]);


                    // 验证 Runtime A 已经获得执行权

                    const taskOwnedByA =
                        await readTask(taskId);

                    expect(taskOwnedByA).toMatchObject({

                        status: 'running',

                        completed_items: 1,

                        current_item_id: 'doc-002',

                        lease_owner: 'runtime-A',

                        fencing_token: '1'
                    });


                    // ---------------------------------
                    // 6. 模拟 Lease 过期
                    // ---------------------------------

                    const expiredLease =
                        await pool!.query(
                            `
                            UPDATE public.tasks

                            SET
                                lease_expires_at =
                                    clock_timestamp()
                                    - INTERVAL '1 second'

                            WHERE task_id = $1

                              AND lease_owner = 'runtime-A'

                              AND fencing_token = 1

                            RETURNING task_id
                            `,
                            [taskId]
                        );


                    expect(expiredLease.rowCount).toBe(1);


                    // ---------------------------------
                    // 7. Runtime B 接管任务
                    // ---------------------------------

                    runtimeBExecutionPromise =
                        runtimeBExecutor.execute({

                            ...createExecutionInput(
                                taskId,
                                'runtime-B'
                            ),

                            leaseDurationMs: 120_000,

                            heartbeatIntervalMs: 100_000
                        });


                    // 等待 Runtime B 开始处理 doc-002

                    await Promise.race([

                        runtimeBStarted,

                        runtimeBExecutionPromise.then(() => {

                            throw new Error(
                                'Runtime B 在进入 Processor 前结束'
                            );
                        })

                    ]);


                    // ---------------------------------
                    // 8. 验证 Runtime B 已经接管
                    // ---------------------------------

                    const taskOwnedByB =
                        await readTask(taskId);

                    expect(taskOwnedByB).toMatchObject({

                        status: 'running',

                        completed_items: 1,

                        current_item_id: 'doc-002',

                        lease_owner: 'runtime-B',

                        fencing_token: '2'
                    });


                    const currentLease =
                        await pool!.query(
                            `
                            SELECT

                                lease_owner,

                                fencing_token::TEXT AS fencing_token,

                                (
                                    lease_expires_at >
                                    clock_timestamp()
                                ) AS lease_is_valid

                            FROM public.tasks

                            WHERE task_id = $1
                            `,
                            [taskId]
                        );


                    expect(currentLease.rows[0]).toMatchObject({

                        lease_owner: 'runtime-B',

                        fencing_token: '2',

                        lease_is_valid: true
                    });


                    // ---------------------------------
                    // 9. 恢复 Runtime A
                    //
                    // Runtime B 仍然持有有效 Lease
                    //
                    // Runtime A 使用旧 Token = 1
                    // 尝试提交 doc-002
                    // ---------------------------------

                    releaseRuntimeA(
                        'runtime-A:doc-002'
                    );


                    const runtimeAExecution =
                        await runtimeAExecutionPromise;


                    // ---------------------------------
                    // 10. Runtime A 必须被拒绝
                    // ---------------------------------

                    expect(runtimeAExecution.status).toBe(
                        'lease_lost'
                    );

                    expect(runtimeAExecution.fencingToken).toBe(1);

                    expect(runtimeAExecution.completedItems).toBe(1);

                    expect(runtimeAExecution.currentItemId).toBe('doc-002');

                    expect(runtimeAExecution.error).toBe(
                        '提交结果时发现 Lease 已失效'
                    );

                    expect(runtimeAExecution.cleanupError).toBeNull();


                    expect(runtimeAProcessedItems).toEqual([

                        'doc-002'

                    ]);


                    // ---------------------------------
                    // 11. 验证旧 Runtime 没有修改数据库
                    // ---------------------------------

                    const taskAfterRejectedCommit =
                        await readTask(taskId);

                    expect(taskAfterRejectedCommit).toMatchObject({

                        status: 'running',

                        completed_items: 1,

                        current_item_id: 'doc-002',

                        lease_owner: 'runtime-B',

                        fencing_token: '2'
                    });


                    const checkpointAfterRejectedCommit =
                        await readCheckpoint(taskId);

                    expect(checkpointAfterRejectedCommit).toMatchObject({

                        completed_items: 1,

                        next_item_id: 'doc-002',

                        checkpoint_version: '2'
                    });


                    const resultsAfterRejectedCommit =
                        await readResults(taskId);

                    expect(resultsAfterRejectedCommit).toEqual([

                        {
                            item_id: 'doc-001',

                            result: 'committed:doc-001',

                            status: 'completed'
                        }

                    ]);


                    // ---------------------------------
                    // 12. 允许 Runtime B 继续执行
                    // ---------------------------------

                    releaseRuntimeB(
                        'runtime-B:doc-002'
                    );


                    const runtimeBExecution =
                        await runtimeBExecutionPromise;


                    expect(runtimeBExecution.status).toBe('completed');

                    expect(runtimeBExecution.completedItems).toBe(3);

                    expect(runtimeBExecution.currentItemId).toBeNull();

                    expect(runtimeBExecution.fencingToken).toBe(2);

                    expect(runtimeBExecution.error).toBeNull();

                    expect(runtimeBExecution.cleanupError).toBeNull();


                    expect(runtimeBProcessedItems).toEqual([

                        'doc-002',

                        'doc-003'

                    ]);


                    // ---------------------------------
                    // 13. 验证最终 Task
                    // ---------------------------------

                    const finalTask =
                        await readTask(taskId);

                    expect(finalTask).toMatchObject({

                        status: 'completed',

                        completed_items: 3,

                        current_item_id: null,

                        lease_owner: null,

                        lease_expires_at: null,

                        fencing_token: '2'
                    });


                    // ---------------------------------
                    // 14. 验证最终 Checkpoint
                    // ---------------------------------

                    const finalCheckpoint =
                        await readCheckpoint(taskId);

                    expect(finalCheckpoint).toMatchObject({

                        completed_items: 3,

                        next_item_id: null,

                        checkpoint_version: '4'
                    });


                    // ---------------------------------
                    // 15. 验证最终 Result
                    // ---------------------------------

                    const finalResults =
                        await readResults(taskId);

                    expect(finalResults).toEqual([

                        {
                            item_id: 'doc-001',

                            result: 'committed:doc-001',

                            status: 'completed'
                        },

                        {
                            item_id: 'doc-002',

                            result: 'runtime-B:doc-002',

                            status: 'completed'
                        },

                        {
                            item_id: 'doc-003',

                            result: 'runtime-B:doc-003',

                            status: 'completed'
                        }

                    ]);

                } finally {

                    // 即使测试中断，也解除两个 Processor 的等待

                    releaseRuntimeA(
                        'runtime-A:doc-002'
                    );

                    releaseRuntimeB(
                        'runtime-B:doc-002'
                    );


                    await Promise.all([

                        runtimeAExecutionPromise?.then(
                            () => undefined,
                            () => undefined
                        ),

                        runtimeBExecutionPromise?.then(
                            () => undefined,
                            () => undefined
                        )

                    ]);
                }

            }
        );


        // =============================================
        // Test 07
        // Runtime 提交事务失败后的恢复一致性
        //
        // 验证：
        // 1. Recovery 修复历史进度
        // 2. Result、Checkpoint、Task 原子提交
        // 3. 数据库异常时完整回滚
        // 4. 新 Runtime 可以重新恢复并完成任务
        // =============================================

        it(
            '提交事务失败后应该保持数据一致并允许新Runtime恢复',
            async () => {

                const taskId =
                    'runtime-atomic-recovery-001';

                const triggerName =
                    'agent_harness_test_fail_runtime_commit';

                const functionName =
                    'agent_harness_test_fail_runtime_commit_fn';


                // -------------------------------------
                // 1. 创建初始任务
                // -------------------------------------

                await seedTask({

                    taskId,

                    itemIds: [
                        'doc-001',
                        'doc-002',
                        'doc-003'
                    ],

                    existingResults: [

                        {
                            itemId: 'doc-001',

                            status: 'completed',

                            result: 'committed:doc-001'
                        }

                    ]
                });


                // -------------------------------------
                // 2. 创建 PostgreSQL 故障注入触发器
                // -------------------------------------

                await pool!.query(`
                    DROP TRIGGER IF EXISTS
                        ${triggerName}
                    ON public.tasks
                `);

                await pool!.query(`
                    DROP FUNCTION IF EXISTS
                        public.${functionName}()
                `);


                await pool!.query(`
                    CREATE FUNCTION
                        public.${functionName}()

                    RETURNS TRIGGER

                    LANGUAGE plpgsql

                    AS $$
                    BEGIN

                        IF
                            NEW.task_id =
                                'runtime-atomic-recovery-001'

                            AND NEW.completed_items = 2

                            AND NEW.current_item_id = 'doc-003'

                        THEN

                            RAISE EXCEPTION
                                'forced runtime commit failure';

                        END IF;

                        RETURN NEW;

                    END;
                    $$
                `);


                await pool!.query(`
                    CREATE TRIGGER
                        ${triggerName}

                    BEFORE UPDATE ON public.tasks

                    FOR EACH ROW

                    EXECUTE FUNCTION
                        public.${functionName}()
                `);


                try {

                    // ---------------------------------
                    // 3. Runtime A 第一次执行
                    // ---------------------------------

                    const firstProcessedItems: string[] = [];


                    const firstProcessor: TaskItemProcessor = {

                        async process({ itemId }) {

                            firstProcessedItems.push(itemId);

                            return {

                                result:
                                    `runtime-A:${itemId}`
                            };
                        }
                    };


                    const firstExecutor =
                        createRuntimeExecutor(
                            firstProcessor
                        );


                    const firstExecution =
                        await firstExecutor.execute(
                            createExecutionInput(
                                taskId,
                                'runtime-A'
                            )
                        );


                    // ---------------------------------
                    // 4. 验证 Runtime A 执行失败
                    // ---------------------------------

                    expect(firstExecution.status).toBe(
                        'failed'
                    );

                    expect(firstExecution.completedItems).toBe(1);

                    expect(firstExecution.currentItemId).toBe(
                        'doc-002'
                    );

                    expect(firstExecution.fencingToken).toBe(1);

                    expect(firstExecution.error).toContain(
                        'forced runtime commit failure'
                    );

                    expect(firstExecution.cleanupError).toBeNull();


                    // Runtime A 只处理了 doc-002

                    expect(firstProcessedItems).toEqual([

                        'doc-002'

                    ]);


                    // ---------------------------------
                    // 5. 删除故障注入触发器
                    // ---------------------------------

                    await pool!.query(`
                        DROP TRIGGER IF EXISTS
                            ${triggerName}
                        ON public.tasks
                    `);

                    await pool!.query(`
                        DROP FUNCTION IF EXISTS
                            public.${functionName}()
                    `);


                    // ---------------------------------
                    // 6. 验证 Result 没有产生部分写入
                    // ---------------------------------

                    const resultsAfterFailure =
                        await readResults(taskId);


                    expect(resultsAfterFailure).toEqual([

                        {
                            item_id: 'doc-001',

                            result: 'committed:doc-001',

                            status: 'completed'
                        }

                    ]);


                    // ---------------------------------
                    // 7. 验证 Checkpoint 已保持一致
                    // ---------------------------------

                    const checkpointAfterFailure =
                        await readCheckpoint(taskId);


                    expect(checkpointAfterFailure).toMatchObject({

                        completed_items: 1,

                        next_item_id: 'doc-002',

                        checkpoint_version: '2'
                    });


                    // ---------------------------------
                    // 8. 验证 Task 已保持一致
                    // ---------------------------------

                    const taskAfterFailure =
                        await readTask(taskId);


                    expect(taskAfterFailure).toMatchObject({

                        status: 'running',

                        completed_items: 1,

                        current_item_id: 'doc-002',

                        lease_owner: null,

                        lease_expires_at: null,

                        fencing_token: '1'
                    });


                    // ---------------------------------
                    // 9. Runtime B 接管并恢复任务
                    // ---------------------------------

                    const retriedItems: string[] = [];


                    const secondProcessor: TaskItemProcessor = {

                        async process({ itemId }) {

                            retriedItems.push(itemId);

                            return {

                                result:
                                    `runtime-B:${itemId}`
                            };
                        }
                    };


                    const secondExecutor =
                        createRuntimeExecutor(
                            secondProcessor
                        );


                    const secondExecution =
                        await secondExecutor.execute(
                            createExecutionInput(
                                taskId,
                                'runtime-B'
                            )
                        );


                    // ---------------------------------
                    // 10. 验证 Runtime B 完成任务
                    // ---------------------------------

                    expect(secondExecution.status).toBe(
                        'completed'
                    );

                    expect(secondExecution.completedItems).toBe(3);

                    expect(secondExecution.currentItemId).toBeNull();

                    expect(secondExecution.fencingToken).toBe(2);

                    expect(secondExecution.error).toBeNull();

                    expect(secondExecution.cleanupError).toBeNull();


                    // doc-001 不应该重新处理

                    expect(retriedItems).toEqual([

                        'doc-002',

                        'doc-003'

                    ]);


                    // ---------------------------------
                    // 11. 验证最终 Task
                    // ---------------------------------

                    const finalTask =
                        await readTask(taskId);


                    expect(finalTask).toMatchObject({

                        status: 'completed',

                        completed_items: 3,

                        current_item_id: null,

                        lease_owner: null,

                        lease_expires_at: null,

                        fencing_token: '2'
                    });


                    // ---------------------------------
                    // 12. 验证最终 Checkpoint
                    // ---------------------------------

                    const finalCheckpoint =
                        await readCheckpoint(taskId);


                    expect(finalCheckpoint).toMatchObject({

                        completed_items: 3,

                        next_item_id: null,

                        checkpoint_version: '4'
                    });


                    // ---------------------------------
                    // 13. 验证最终 Result
                    // ---------------------------------

                    const finalResults =
                        await readResults(taskId);


                    expect(finalResults).toEqual([

                        {
                            item_id: 'doc-001',

                            result: 'committed:doc-001',

                            status: 'completed'
                        },

                        {
                            item_id: 'doc-002',

                            result: 'runtime-B:doc-002',

                            status: 'completed'
                        },

                        {
                            item_id: 'doc-003',

                            result: 'runtime-B:doc-003',

                            status: 'completed'
                        }

                    ]);

                } finally {

                    // 无论测试是否成功，都清理触发器

                    await pool!.query(`
                        DROP TRIGGER IF EXISTS
                            ${triggerName}
                        ON public.tasks
                    `);

                    await pool!.query(`
                        DROP FUNCTION IF EXISTS
                            public.${functionName}()
                    `);
                }

            }
        );


    }
);
