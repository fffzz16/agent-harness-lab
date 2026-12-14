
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

import { TransactionManager } from '../db/transaction-manager.js';

import {
    createFencingToken
} from '../domain/task-lease.js';

import type {
    CommitCompletedItemInput,
    CommitFailedItemInput
} from '../domain/runtime.js';

import {
    PgRuntimeExecutionPersistenceAdapter
} from './postgres-runtime-execution-persistence.adapter.js';

import {
    TaskItemResultAlreadyCompletedError
} from '../errors/result.errors.js';

import {
    CheckpointVersionExhaustedError
} from '../errors/checkpoint.errors.js';

// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let adapter: PgRuntimeExecutionPersistenceAdapter;

const TEST_LEASE_OWNER = 'runtime-test-001';

const TEST_FENCING_TOKEN = createFencingToken(7);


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


// =====================================================
// 2. Initialize PostgreSQL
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

        host: process.env.POSTGRES_HOST ?? '127.0.0.1',

        port: Number(
            process.env.POSTGRES_PORT ?? 5432
        ),

        database: testDatabase,

        user: getRequiredEnv('POSTGRES_USER'),

        password: getRequiredEnv('POSTGRES_PASSWORD'),

        max: 5,

        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    adapter = new PgRuntimeExecutionPersistenceAdapter(
        new TransactionManager(pool)
    );

    console.log('[Test] PostgreSQL connected');
});


afterAll(async () => {

    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});


// =====================================================
// 3. Clean Database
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

    completedItems?: number;

    currentItemId?: string | null;

    checkpointCompletedItems?: number;

    checkpointNextItemId?: string | null;

    checkpointVersion?: number;

    leaseOwner?: string;

    fencingToken?: number;

    itemIds?: string[];
}


/**
 * 创建完整测试数据：
 *
 * Task
 * Checkpoint
 * Lease
 *
 * Result 由测试本身创建。
 */
async function seedTask(
    options: SeedTaskOptions
): Promise<void> {

    const {

        taskId,

        taskStatus = 'running',

        completedItems = 0,

        currentItemId = 'doc-001',

        checkpointCompletedItems = 0,

        checkpointNextItemId = 'doc-001',

        checkpointVersion = 1,

        leaseOwner = TEST_LEASE_OWNER,

        fencingToken = 7,

        itemIds = [
            'doc-001',
            'doc-002'
        ],

    } = options;


    // 1. 创建 Task 和 Lease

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
            $2,
            $3,
            $4,
            $5,
            clock_timestamp() + INTERVAL '5 minutes',
            $6
        )
        `,
        [
            taskId,
            taskStatus,
            completedItems,
            currentItemId,
            leaseOwner,
            fencingToken
        ]
    );

    // 创建 Manifest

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

    // 2. 创建 Checkpoint

    await pool!.query(
        `
        INSERT INTO public.task_checkpoints (
            task_id,
            completed_items,
            next_item_id,
            checkpoint_version
        )

        VALUES ($1, $2, $3, $4)
        `,
        [
            taskId,
            checkpointCompletedItems,
            checkpointNextItemId,
            checkpointVersion
        ]
    );
}


// =====================================================
// 5. Input Builders
// =====================================================

function createCompletedInput(
    taskId: string,
    overrides: Partial<CommitCompletedItemInput> = {}
): CommitCompletedItemInput {

    return {

        taskId,

        leaseOwner: TEST_LEASE_OWNER,

        fencingToken: TEST_FENCING_TOKEN,

        itemId: 'doc-001',

        result: 'Document processed successfully',

        expectedCheckpointVersion: 1,

        completedItems: 1,

        nextItemId: 'doc-002',

        ...overrides
    };
}


function createFailedInput(
    taskId: string,
    overrides: Partial<CommitFailedItemInput> = {}
): CommitFailedItemInput {

    return {

        taskId,

        leaseOwner: TEST_LEASE_OWNER,

        fencingToken: TEST_FENCING_TOKEN,

        itemId: 'doc-001',

        errorMessage: 'Document processing failed',

        expectedCheckpointVersion: 1,

        completedItems: 0,

        ...overrides
    };
}


// =====================================================
// 6. Read Database Helpers
// =====================================================

async function readTask(taskId: string) {

    const result = await pool!.query(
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

    return result.rows[0];
}


async function readCheckpoint(taskId: string) {

    const result = await pool!.query(
        `
        SELECT
            completed_items,
            next_item_id,
            checkpoint_version::text AS checkpoint_version

        FROM public.task_checkpoints

        WHERE task_id = $1
        `,
        [taskId]
    );

    return result.rows[0];
}


async function readResult(
    taskId: string,
    itemId: string
) {

    const result = await pool!.query(
        `
        SELECT
            result,
            status

        FROM public.task_item_results

        WHERE task_id = $1
          AND item_id = $2
        `,
        [
            taskId,
            itemId
        ]
    );

    return result.rows[0];
}

async function releaseTaskLease(
    taskId: string
): Promise<void> {

    await pool!.query(
        `
        UPDATE public.tasks

        SET
            lease_owner = NULL,

            lease_expires_at = NULL

        WHERE task_id = $1
        `,
        [
            taskId
        ]
    );
}

// =====================================================
// 7. Integration Tests
// =====================================================

describe(
    'PgRuntimeExecutionPersistenceAdapter Integration Tests',
    () => {


        // -------------------------------------------------
        // 7.1 Successful Commit
        // -------------------------------------------------

        it(
            '应该成功提交任务项并原子更新三个数据表',
            async () => {

                const taskId = 'task-commit-001';

                await seedTask({
                    taskId
                });

                const result =
                    await adapter.commitCompletedItem(
                        createCompletedInput(taskId)
                    );

                expect(result).toEqual({
                    status: 'committed'
                });


                // 验证 Result

                const savedResult = await readResult(
                    taskId,
                    'doc-001'
                );

                expect(savedResult).toMatchObject({

                    result: 'Document processed successfully',

                    status: 'completed'
                });


                // 验证 Checkpoint

                const checkpoint = await readCheckpoint(
                    taskId
                );

                expect(checkpoint).toMatchObject({

                    completed_items: 1,

                    next_item_id: 'doc-002',

                    checkpoint_version: '2'
                });


                // 验证 Task

                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'running',

                    completed_items: 1,

                    current_item_id: 'doc-002'
                });
            }
        );


        // -------------------------------------------------
        // 7.2 Complete Final Item
        // -------------------------------------------------

        it(
            '最后一个任务项完成后应该将Task更新为completed',
            async () => {

                const taskId = 'task-commit-final';

                await seedTask({
                    taskId
                });

                const result =
                    await adapter.commitCompletedItem(
                        createCompletedInput(
                            taskId,
                            {
                                nextItemId: null
                            }
                        )
                    );

                expect(result.status).toBe(
                    'committed'
                );


                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'completed',

                    completed_items: 1,

                    current_item_id: null
                });


                const checkpoint = await readCheckpoint(
                    taskId
                );

                expect(checkpoint).toMatchObject({

                    completed_items: 1,

                    next_item_id: null,

                    checkpoint_version: '2'
                });
            }
        );


        // -------------------------------------------------
        // 7.3 Invalid Lease Owner
        // -------------------------------------------------

        it(
            '错误的Lease Owner不能提交结果',
            async () => {

                const taskId = 'task-invalid-owner';

                await seedTask({
                    taskId
                });

                const result =
                    await adapter.commitCompletedItem(
                        createCompletedInput(
                            taskId,
                            {
                                leaseOwner: 'runtime-wrong'
                            }
                        )
                    );

                expect(result.status).toBe(
                    'lease_lost'
                );


                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();


                expect(
                    (await readCheckpoint(taskId))
                        .checkpoint_version
                ).toBe('1');
            }
        );


        // -------------------------------------------------
        // 7.4 Invalid Fencing Token
        // -------------------------------------------------

        it(
            '旧Fencing Token不能提交结果',
            async () => {

                const taskId = 'task-invalid-token';

                await seedTask({
                    taskId
                });

                const result =
                    await adapter.commitCompletedItem(
                        createCompletedInput(
                            taskId,
                            {
                                fencingToken:
                                    createFencingToken(6)
                            }
                        )
                    );

                expect(result.status).toBe(
                    'lease_lost'
                );


                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();
            }
        );


        // -------------------------------------------------
        // 7.5 Expired Lease
        // -------------------------------------------------

        it(
            'Lease过期后不能提交结果',
            async () => {

                const taskId = 'task-expired-lease';

                await seedTask({
                    taskId
                });

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET lease_expires_at =
                        clock_timestamp() - INTERVAL '1 second'

                    WHERE task_id = $1
                    `,
                    [taskId]
                );

                const result =
                    await adapter.commitCompletedItem(
                        createCompletedInput(taskId)
                    );

                expect(result.status).toBe(
                    'lease_lost'
                );


                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();
            }
        );


        // -------------------------------------------------
        // 7.6 Checkpoint Version Conflict
        // -------------------------------------------------

        it(
            'Checkpoint版本冲突时不能提交Result',
            async () => {

                const taskId = 'task-checkpoint-conflict';

                await seedTask({
                    taskId
                });

                const result =
                    await adapter.commitCompletedItem(
                        createCompletedInput(
                            taskId,
                            {
                                expectedCheckpointVersion: 2
                            }
                        )
                    );

                expect(result.status).toBe(
                    'checkpoint_conflict'
                );


                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();


                expect(
                    (await readCheckpoint(taskId))
                        .checkpoint_version
                ).toBe('1');
            }
        );


        // -------------------------------------------------
        // 7.7 Failed Item
        // -------------------------------------------------

        it(
            '失败任务项应该保存Result并保持Checkpoint不变',
            async () => {

                const taskId = 'task-failed-item';

                await seedTask({
                    taskId
                });

                const result =
                    await adapter.commitFailedItem(
                        createFailedInput(taskId)
                    );

                expect(result.status).toBe(
                    'committed'
                );


                const savedResult = await readResult(
                    taskId,
                    'doc-001'
                );

                expect(savedResult).toMatchObject({

                    result: 'Document processing failed',

                    status: 'failed'
                });


                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'failed',

                    completed_items: 0,

                    current_item_id: 'doc-001'
                });


                // 失败时 Checkpoint 必须保持原样

                const checkpoint = await readCheckpoint(
                    taskId
                );

                expect(checkpoint).toMatchObject({

                    completed_items: 0,

                    next_item_id: 'doc-001',

                    checkpoint_version: '1'
                });
            }
        );


        // -------------------------------------------------
        // 7.8 Transaction Rollback
        // -------------------------------------------------

        it(
            'Task更新失败时必须回滚Result和Checkpoint',
            async () => {

                const taskId = 'task-commit-rollback';

                await seedTask({
                    taskId
                });


                // 创建故障注入函数

                await pool!.query(`
                    CREATE OR REPLACE FUNCTION
                        public.agent_harness_test_fail_task_update()

                    RETURNS TRIGGER

                    LANGUAGE plpgsql

                    AS $$
                    BEGIN

                        IF NEW.task_id = 'task-commit-rollback' THEN

                            RAISE EXCEPTION
                                'forced task update failure';

                        END IF;

                        RETURN NEW;

                    END;
                    $$
                `);


                // 创建触发器

                await pool!.query(`
                    CREATE TRIGGER
                        agent_harness_test_fail_task_update

                    BEFORE UPDATE ON public.tasks

                    FOR EACH ROW

                    EXECUTE FUNCTION
                        public.agent_harness_test_fail_task_update()
                `);


                // 事务必须失败

                await expect(
                    adapter.commitCompletedItem(
                        createCompletedInput(taskId)
                    )
                ).rejects.toThrow(
                    'forced task update failure'
                );


                // Result 必须回滚

                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();


                // Checkpoint 必须回滚

                const checkpoint = await readCheckpoint(
                    taskId
                );

                expect(checkpoint).toMatchObject({

                    completed_items: 0,

                    next_item_id: 'doc-001',

                    checkpoint_version: '1'
                });


                // Task 必须保持原始状态

                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'running',

                    completed_items: 0,

                    current_item_id: 'doc-001'
                });
            }
        );


        // -------------------------------------------------
        // 7.9 Concurrent Commit
        // -------------------------------------------------

        it(
            '两个并发提交请求只能有一个成功',
            async () => {

                const taskId = 'task-concurrent-commit';

                await seedTask({
                    taskId
                });

                const input = createCompletedInput(
                    taskId
                );

                const [first, second] = await Promise.all([

                    adapter.commitCompletedItem(input),

                    adapter.commitCompletedItem(input)

                ]);


                const statuses = [
                    first.status,
                    second.status
                ].sort();

                expect(statuses).toEqual([
                    'already_committed',
                    'committed'
                ]);


                // 只能产生一条 Result

                const results = await pool!.query(
                    `
                    SELECT COUNT(*)::INTEGER AS count

                    FROM public.task_item_results

                    WHERE task_id = $1
                    `,
                    [taskId]
                );

                expect(results.rows[0].count).toBe(1);


                // Checkpoint 只能递增一次

                const checkpoint = await readCheckpoint(
                    taskId
                );

                expect(checkpoint.checkpoint_version).toBe(
                    '2'
                );


                expect(checkpoint.completed_items).toBe(
                    1
                );
            }
        );


        // -------------------------------------------------
        // 7.10 Wrong Item
        // -------------------------------------------------

        it(
            '不能提交与Checkpoint当前位置不一致的任务项',
            async () => {

                const taskId = 'task-wrong-item';

                await seedTask({
                    taskId
                });

                await expect(
                    adapter.commitCompletedItem(
                        createCompletedInput(
                            taskId,
                            {
                                itemId: 'doc-002',
                                nextItemId: 'doc-003'
                            }
                        )
                    )
                ).rejects.toThrow(
                    '当前 itemId 与 Checkpoint 的 nextItemId 不匹配'
                );


                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();
            }
        );

        it('不能覆盖已经完成的Result，且必须回滚整个事务', async () => {

            const taskId = 'task-result-protect-001';

            await seedTask({ taskId });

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
                    'doc-001',
                    'Original completed result',
                    'completed'
                ]
            );

            await expect(
                adapter.commitCompletedItem(
                    createCompletedInput(taskId)
                )
            ).rejects.toBeInstanceOf(
                TaskItemResultAlreadyCompletedError
            );

            // Result 没有被覆盖
            expect(
                await readResult(taskId, 'doc-001')
            ).toMatchObject({

                result: 'Original completed result',

                status: 'completed'
            });

            // Checkpoint 没有推进
            expect(
                await readCheckpoint(taskId)
            ).toMatchObject({

                completed_items: 0,

                next_item_id: 'doc-001',

                checkpoint_version: '1'
            });

            // Task 没有被更新
            expect(
                await readTask(taskId)
            ).toMatchObject({

                status: 'running',

                completed_items: 0,

                current_item_id: 'doc-001'
            });
        });


        it('失败提交不能覆盖已经完成的Result', async () => {

            const taskId = 'task-result-protect-002';

            await seedTask({ taskId });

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
                    'doc-001',
                    'Original completed result',
                    'completed'
                ]
            );

            await expect(
                adapter.commitFailedItem(
                    createFailedInput(taskId)
                )
            ).rejects.toBeInstanceOf(
                TaskItemResultAlreadyCompletedError
            );

            expect(
                await readResult(taskId, 'doc-001')
            ).toMatchObject({

                result: 'Original completed result',

                status: 'completed'
            });

            expect(
                await readTask(taskId)
            ).toMatchObject({

                status: 'running',

                completed_items: 0
            });
        });

        // -------------------------------------------------
        // 7.11 Checkpoint Version Exhausted
        // -------------------------------------------------

        it(
            'Checkpoint版本达到最大安全整数时不能提交结果',
            async () => {

                const taskId =
                    'task-checkpoint-version-exhausted';

                // 创建版本号已经达到最大安全整数的 Checkpoint
                await seedTask({
                    taskId,

                    checkpointVersion:
                        Number.MAX_SAFE_INTEGER
                });


                // 提交时必须抛出版本耗尽异常
                await expect(
                    adapter.commitCompletedItem(
                        createCompletedInput(
                            taskId,
                            {
                                expectedCheckpointVersion:
                                    Number.MAX_SAFE_INTEGER
                            }
                        )
                    )
                ).rejects.toBeInstanceOf(
                    CheckpointVersionExhaustedError
                );


                // Result 不允许产生
                expect(
                    await readResult(taskId, 'doc-001')
                ).toBeUndefined();


                // Checkpoint 必须保持原状
                expect(
                    await readCheckpoint(taskId)
                ).toMatchObject({

                    completed_items: 0,

                    next_item_id: 'doc-001',

                    checkpoint_version:
                        String(Number.MAX_SAFE_INTEGER)
                });


                // Task 必须保持原状
                expect(
                    await readTask(taskId)
                ).toMatchObject({

                    status: 'running',

                    completed_items: 0,

                    current_item_id: 'doc-001'
                });
            }
        );


        it(
            '重复提交相同任务项应该返回already_committed',
            async () => {

                const taskId = 'task-idempotency-001';

                await seedTask({
                    taskId
                });


                // -----------------------------------------
                // 1. 第一次提交 doc-001
                // -----------------------------------------

                const firstInput =
                    createCompletedInput(taskId);

                const firstResult =
                    await adapter.commitCompletedItem(
                        firstInput
                    );

                expect(firstResult).toEqual({
                    status: 'committed'
                });


                // -----------------------------------------
                // 2. 提交 doc-002
                // -----------------------------------------

                const secondInput =
                    createCompletedInput(
                        taskId,
                        {
                            itemId: 'doc-002',

                            result:
                                'Second document processed successfully',

                            expectedCheckpointVersion: 2,

                            completedItems: 2,

                            nextItemId: null
                        }
                    );

                const secondResult =
                    await adapter.commitCompletedItem(
                        secondInput
                    );

                expect(secondResult).toEqual({
                    status: 'committed'
                });


                // -----------------------------------------
                // 3. 模拟 Lease 已经释放
                // -----------------------------------------

                await pool!.query(
                    `
            UPDATE public.tasks

            SET
                lease_owner = NULL,

                lease_expires_at = NULL

            WHERE task_id = $1
            `,
                    [taskId]
                );


                // -----------------------------------------
                // 4. 再次提交第一次的相同请求
                // -----------------------------------------

                const replayResult =
                    await adapter.commitCompletedItem(
                        firstInput
                    );

                expect(replayResult).toEqual({
                    status: 'already_committed'
                });

                // -----------------------------------------
                // 验证 Task 与 Checkpoint 保持一致
                // -----------------------------------------

                const taskState = await pool!.query(
                    `
                        SELECT

                            status,

                            completed_items,

                            current_item_id,

                            lease_owner

                        FROM public.tasks

                        WHERE task_id = $1
                        `,
                    [taskId]
                );

                expect(taskState.rows[0]).toMatchObject({

                    status: 'completed',

                    completed_items: 2,

                    current_item_id: null,

                    lease_owner: null
                });

                // -----------------------------------------
                // 5. 验证数据库没有重复写入
                // -----------------------------------------

                const checkpoint =
                    await readCheckpoint(taskId);

                expect(checkpoint).toMatchObject({

                    completed_items: 2,

                    next_item_id: null,

                    checkpoint_version: '3'
                });


                const result001 =
                    await readResult(
                        taskId,
                        'doc-001'
                    );

                expect(result001).toMatchObject({

                    result: 'Document processed successfully',

                    status: 'completed'
                });


                const countResult =
                    await pool!.query(
                        `
                SELECT COUNT(*)::INTEGER AS count

                FROM public.task_item_results

                WHERE task_id = $1
                `,
                        [taskId]
                    );

                expect(countResult.rows[0].count).toBe(2);
            }
        );

        it(
            '已经完成的任务项不允许使用不同结果重复提交',
            async () => {

                const taskId = 'task-idempotency-002';

                await seedTask({
                    taskId
                });

                const input =
                    createCompletedInput(taskId);

                await adapter.commitCompletedItem(input);


                await expect(
                    adapter.commitCompletedItem({
                        ...input,
                        result: 'Different result'
                    })
                ).rejects.toBeInstanceOf(
                    TaskItemResultAlreadyCompletedError
                );


                const saved =
                    await readResult(
                        taskId,
                        'doc-001'
                    );

                expect(saved).toMatchObject({

                    result: 'Document processed successfully',

                    status: 'completed'
                });
            }
        );
        it(
            'Task完成数量与Checkpoint不一致时不能确认重复提交',
            async () => {

                const taskId = 'task-consistency-count-001';

                await seedTask({
                    taskId
                });

                const input = createCompletedInput(taskId);

                // 首次正常提交
                const first =
                    await adapter.commitCompletedItem(input);

                expect(first.status).toBe('committed');


                // 人为制造 Task 与 Checkpoint 不一致

                await pool!.query(
                    `
                UPDATE public.tasks

                SET completed_items = 0

                WHERE task_id = $1
                `,
                    [taskId]
                );


                // 释放 Lease，进入幂等确认路径

                await releaseTaskLease(taskId);


                // 不允许错误确认

                const replay =
                    await adapter.commitCompletedItem(input);

                expect(replay).toEqual({
                    status: 'lease_lost'
                });


                // Checkpoint 不允许被修改

                expect(
                    await readCheckpoint(taskId)
                ).toMatchObject({

                    completed_items: 1,

                    next_item_id: 'doc-002',

                    checkpoint_version: '2'
                });


                // 原 Result 必须保留

                expect(
                    await readResult(taskId, 'doc-001')
                ).toMatchObject({

                    result: 'Document processed successfully',

                    status: 'completed'
                });
            }
        );

        it(
            'Task当前位置与Checkpoint不一致时不能确认重复提交',
            async () => {

                const taskId = 'task-consistency-pointer-001';

                await seedTask({
                    taskId
                });

                const input = createCompletedInput(taskId);

                await adapter.commitCompletedItem(input);


                // 修改 Task 当前任务项

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET current_item_id = 'doc-001'

                    WHERE task_id = $1
                `,
                    [taskId]
                );


                await releaseTaskLease(taskId);


                const replay =
                    await adapter.commitCompletedItem(input);

                expect(replay).toEqual({
                    status: 'lease_lost'
                });


                // Checkpoint 不应该发生变化

                expect(
                    await readCheckpoint(taskId)
                ).toMatchObject({

                    completed_items: 1,

                    next_item_id: 'doc-002',

                    checkpoint_version: '2'
                });
            }
        );

        it(
            'Task当前位置与Checkpoint不一致时不能确认重复提交',
            async () => {

                const taskId = 'task-consistency-pointer-001';

                await seedTask({
                    taskId
                });

                const input = createCompletedInput(taskId);

                await adapter.commitCompletedItem(input);


                // 修改 Task 当前任务项

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET current_item_id = 'doc-001'

                    WHERE task_id = $1
                `,
                    [taskId]
                );


                await releaseTaskLease(taskId);


                const replay =
                    await adapter.commitCompletedItem(input);

                expect(replay).toEqual({
                    status: 'lease_lost'
                });


                // Checkpoint 不应该发生变化

                expect(
                    await readCheckpoint(taskId)
                ).toMatchObject({

                    completed_items: 1,

                    next_item_id: 'doc-002',

                    checkpoint_version: '2'
                });
            }
        );

        it(
            'Checkpoint仍有待处理任务项时Task不能为completed',
            async () => {

                const taskId = 'task-consistency-status-001';

                await seedTask({
                    taskId
                });

                const input = createCompletedInput(taskId);

                await adapter.commitCompletedItem(input);


                // Checkpoint 仍然指向 doc-002
                // 但是 Task 被错误设置为 completed

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET status = 'pending'

                    WHERE task_id = $1
                `,
                    [taskId]
                );


                await releaseTaskLease(taskId);


                const replay =
                    await adapter.commitCompletedItem(input);

                expect(replay).toEqual({
                    status: 'lease_lost'
                });
            }
        );

        it(
            'Checkpoint全部完成时Task必须为completed',
            async () => {

                const taskId = 'task-consistency-status-002';

                await seedTask({
                    taskId,

                    itemIds: [
                        'doc-001'
                    ]
                });

                const input = createCompletedInput(
                    taskId,
                    {
                        nextItemId: null
                    }
                );


                // 正常完成任务

                const first =
                    await adapter.commitCompletedItem(input);

                expect(first.status).toBe('committed');


                // Checkpoint 已经全部完成
                // 人为将 Task 修改为 running

                await pool!.query(
                    `
                    UPDATE public.tasks

                    SET status = 'failed'

                    WHERE task_id = $1
                `,
                    [taskId]
                );


                await releaseTaskLease(taskId);


                const replay =
                    await adapter.commitCompletedItem(input);

                expect(replay).toEqual({
                    status: 'lease_lost'
                });
            }
        );

        it(
            'Task为failed但Checkpoint一致时允许确认此前成功提交',
            async () => {

                const taskId = 'task-consistency-failed-001';

                await seedTask({
                    taskId
                });


                // 第一个任务项正常完成

                const firstInput =
                    createCompletedInput(taskId);

                const first =
                    await adapter.commitCompletedItem(
                        firstInput
                    );

                expect(first.status).toBe('committed');


                // 第二个任务项处理失败

                const failed =
                    await adapter.commitFailedItem(
                        createFailedInput(
                            taskId,
                            {
                                itemId: 'doc-002',

                                expectedCheckpointVersion: 2,

                                completedItems: 1
                            }
                        )
                    );

                expect(failed.status).toBe('committed');


                // Task = failed
                // Checkpoint 仍然指向 doc-002

                await releaseTaskLease(taskId);


                // 再次确认第一个任务项

                const replay =
                    await adapter.commitCompletedItem(
                        firstInput
                    );

                expect(replay).toEqual({
                    status: 'already_committed'
                });


                // 确认失败状态没有被错误覆盖

                const task = await readTask(taskId);

                expect(task).toMatchObject({

                    status: 'failed',

                    completed_items: 1,

                    current_item_id: 'doc-002'
                });


                const checkpoint =
                    await readCheckpoint(taskId);

                expect(checkpoint).toMatchObject({

                    completed_items: 1,

                    next_item_id: 'doc-002',

                    checkpoint_version: '2'
                });
            }
        );

        it('Checkpoint合法推进后仍能确认较早的提交', async () => {
            const taskId = 'task-checkpoint-manifest-advanced-001';
            await seedTask({
                taskId,
                itemIds: ['doc-001', 'doc-002', 'doc-003']
            });

            const firstInput = createCompletedInput(taskId);
            const first = await adapter.commitCompletedItem(firstInput);
            expect(first.status).toBe('committed');

            const second = await adapter.commitCompletedItem(
                createCompletedInput(taskId, {
                    itemId: 'doc-002',
                    expectedCheckpointVersion: 2,
                    completedItems: 2,
                    nextItemId: 'doc-003'
                })
            );
            expect(second.status).toBe('committed');

            await releaseTaskLease(taskId);

            const replay = await adapter.commitCompletedItem(firstInput);
            expect(replay).toEqual({ status: 'already_committed' });
        });

        it('Task与Checkpoint指针一致但跳过Manifest下一项时拒绝确认重复提交', async () => {
            const taskId = 'task-checkpoint-manifest-pointer-001';

            await seedTask({
                taskId,
                itemIds: ['doc-001', 'doc-002', 'doc-003']
            });

            const input = createCompletedInput(taskId, {
                nextItemId: 'doc-002'
            });
            const first = await adapter.commitCompletedItem(input);
            expect(first.status).toBe('committed');

            await pool!.query(
                `UPDATE public.tasks
         SET current_item_id = $2
         WHERE task_id = $1`,
                [taskId, 'doc-003']
            );

            await pool!.query(
                `UPDATE public.task_checkpoints
         SET next_item_id = $2
         WHERE task_id = $1`,
                [taskId, 'doc-003']
            );

            await releaseTaskLease(taskId);

            const replay = await adapter.commitCompletedItem(input);
            expect(replay).toEqual({ status: 'lease_lost' });
        });

        it.each(['missing', 'failed'] as const)(
            '已完成任务项的 Result 为 %s 时拒绝确认后续提交',
            async (condition) => {
                const taskId = `task-result-manifest-${condition}`;

                await seedTask({
                    taskId,
                    itemIds: ['doc-001', 'doc-002', 'doc-003']
                });

                const first = await adapter.commitCompletedItem(
                    createCompletedInput(taskId)
                );
                expect(first.status).toBe('committed');

                const secondInput = createCompletedInput(taskId, {
                    itemId: 'doc-002',
                    expectedCheckpointVersion: 2,
                    completedItems: 2,
                    nextItemId: 'doc-003'
                });

                const second = await adapter.commitCompletedItem(secondInput);
                expect(second.status).toBe('committed');

                await pool!.query(
                    condition === 'missing'
                        ? `DELETE FROM public.task_item_results
                   WHERE task_id = $1 AND item_id = $2`
                        : `UPDATE public.task_item_results
                   SET status = 'failed'
                   WHERE task_id = $1 AND item_id = $2`,
                    [taskId, 'doc-001']
                );

                await releaseTaskLease(taskId);

                const replay = await adapter.commitCompletedItem(secondInput);
                expect(replay).toEqual({ status: 'lease_lost' });
            }
        );

        it('Lease有效但Checkpoint版本已推进时拒绝确认异常任务且保留原数据', async () => {
            const taskId = 'task-replay-invalid-state-valid-lease';

            await seedTask({ taskId });
            const input = createCompletedInput(taskId);

            const first = await adapter.commitCompletedItem(input);
            expect(first.status).toBe('committed');

            // 沿用首次提交的旧版本和原 Lease，确认正常重放能成功。
            const cleanReplay = await adapter.commitCompletedItem(input);
            expect(cleanReplay).toEqual({ status: 'already_committed' });

            // 数据库允许这个状态，但它和仍有待处理项的 Checkpoint 不一致。
            await pool!.query(
                `UPDATE public.tasks
                SET status = 'pending'
                WHERE task_id = $1`,
                [taskId]
            );

            const taskBefore = await readTask(taskId);
            const checkpointBefore = await readCheckpoint(taskId);
            const resultBefore = await readResult(taskId, 'doc-001');

            expect(taskBefore).toMatchObject({
                status: 'pending',
                completed_items: 1,
                current_item_id: 'doc-002'
            });
            expect(checkpointBefore).toMatchObject({
                completed_items: 1,
                next_item_id: 'doc-002',
                checkpoint_version: '2'
            });
            expect(resultBefore).toMatchObject({
                status: 'completed',
                result: input.result
            });

            const replay = await adapter.commitCompletedItem(input);

            expect(replay).toEqual({ status: 'checkpoint_conflict' });
            expect(await readTask(taskId)).toEqual(taskBefore);
            expect(await readCheckpoint(taskId)).toEqual(checkpointBefore);
            expect(await readResult(taskId, 'doc-001')).toEqual(resultBefore);
        });


    }
);
