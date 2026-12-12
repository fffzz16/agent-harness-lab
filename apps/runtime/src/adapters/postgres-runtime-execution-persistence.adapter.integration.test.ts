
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

        fencingToken = 7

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

                    'checkpoint_conflict',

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


    }
);
