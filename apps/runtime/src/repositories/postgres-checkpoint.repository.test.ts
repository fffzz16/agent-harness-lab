
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach
} from 'vitest';

import { Pool } from 'pg';

import {
    PgCheckpointRepository
} from './postgres-checkpoint.repository.js';

import {
    InvalidTaskCheckpointError,
    TaskCheckpointAlreadyExistsError,
    CheckpointTaskNotFoundError,
    TaskCheckpointNotFoundError,
    CheckpointVersionConflictError,
    CheckpointProgressRegressionError,
    CheckpointVersionExhaustedError
} from '../errors/checkpoint.errors.js';

import type {
    CheckpointRepository
} from './checkpoint.repository.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let repository: CheckpointRepository;


// =====================================================
// 2. Initialize Test Database
// =====================================================

beforeAll(async () => {

    const testDatabase = process.env.POSTGRES_TEST_DB;

    if (!testDatabase || !testDatabase.trim()) {

        throw new Error(
            'Missing test environment variable: POSTGRES_TEST_DB'
        );
    }

    if (
        process.env.POSTGRES_DB &&
        testDatabase === process.env.POSTGRES_DB
    ) {

        throw new Error(
            '测试数据库不能与开发数据库相同'
        );
    }

    pool = new Pool({

        host: process.env.POSTGRES_HOST ?? '127.0.0.1',

        port: Number(process.env.POSTGRES_PORT ?? 5432),

        database: testDatabase,

        user: process.env.POSTGRES_USER,

        password: process.env.POSTGRES_PASSWORD,

        max: 5,

        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    repository = new PgCheckpointRepository(pool);

    console.log('[Test] PostgreSQL connected');
});


// =====================================================
// 3. Close Database
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});


// =====================================================
// 4. Clean Test Data
// =====================================================

beforeEach(async () => {

    await pool!.query(
        'TRUNCATE TABLE public.task_checkpoints'
    );
});


// =====================================================
// 5. Test Helpers
// =====================================================

// 创建父任务
async function createTask(taskId: string): Promise<void> {

    await pool!.query(
        `
        INSERT INTO public.tasks (
            task_id,
            status,
            completed_items,
            current_item_id
        )
        VALUES ($1, 'pending', 0, NULL)
        ON CONFLICT (task_id) DO NOTHING
        `,
        [taskId]
    );
}


// 创建初始 Checkpoint
async function createCheckpoint(
    taskId: string
): Promise<void> {

    await createTask(taskId);

    await repository.create({

        taskId,

        nextItemId: 'doc-001'
    });
}


// =====================================================
// 6. Integration Tests
// =====================================================

describe('PgCheckpointRepository Tests', () => {


    // -------------------------------------------------
    // 6.1 Create
    // -------------------------------------------------

    it('应该成功创建Checkpoint', async () => {

        await createTask('checkpoint-test-001');

        const result = await repository.create({

            taskId: 'checkpoint-test-001',

            nextItemId: 'doc-001'
        });

        expect(result).toMatchObject({

            taskId: 'checkpoint-test-001',

            completedItems: 0,

            nextItemId: 'doc-001',

            checkpointVersion: 1
        });

        expect(
            new Date(result.savedAt).toString()
        ).not.toBe('Invalid Date');
    });


    // -------------------------------------------------
    // 6.2 Find Existing
    // -------------------------------------------------

    it('应该成功查询已经存在的Checkpoint', async () => {

        await createCheckpoint('checkpoint-test-002');

        const result = await repository.findByTaskId(
            'checkpoint-test-002'
        );

        expect(result).not.toBeNull();

        expect(result?.taskId).toBe(
            'checkpoint-test-002'
        );

        expect(result?.checkpointVersion).toBe(1);
    });


    // -------------------------------------------------
    // 6.3 Find Missing
    // -------------------------------------------------

    it('查询不存在的Checkpoint应该返回null', async () => {

        const result = await repository.findByTaskId(
            'checkpoint-not-exist'
        );

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 6.4 Update
    // -------------------------------------------------

    it('应该成功更新Checkpoint并递增版本', async () => {

        await createCheckpoint('checkpoint-test-004');

        const result = await repository.update({

            taskId: 'checkpoint-test-004',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        expect(result).toMatchObject({

            taskId: 'checkpoint-test-004',

            completedItems: 1,

            nextItemId: 'doc-002',

            checkpointVersion: 2
        });
    });


    // -------------------------------------------------
    // 6.5 Update Missing
    // -------------------------------------------------

    it('更新不存在的Checkpoint应该抛出异常', async () => {

        await expect(
            repository.update({

                taskId: 'checkpoint-not-exist',

                expectedVersion: 1,

                completedItems: 1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            TaskCheckpointNotFoundError
        );
    });


    // -------------------------------------------------
    // 6.6 Duplicate Create
    // -------------------------------------------------

    it('不允许重复创建Checkpoint', async () => {

        await createCheckpoint('checkpoint-test-006');

        await expect(
            repository.create({

                taskId: 'checkpoint-test-006',

                nextItemId: 'doc-001'
            })
        ).rejects.toBeInstanceOf(
            TaskCheckpointAlreadyExistsError
        );
    });


    // -------------------------------------------------
    // 6.7 Foreign Key
    // -------------------------------------------------

    it('不存在的taskId应该触发外键异常', async () => {

        await expect(
            repository.create({

                taskId: 'task-not-exist',

                nextItemId: 'doc-001'
            })
        ).rejects.toBeInstanceOf(
            CheckpointTaskNotFoundError
        );
    });


    // -------------------------------------------------
    // 6.8 Version Conflict
    // -------------------------------------------------

    it('使用过期版本更新应该触发版本冲突', async () => {

        await createCheckpoint('checkpoint-test-008');

        // 第一次更新：V1 -> V2
        await repository.update({

            taskId: 'checkpoint-test-008',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        // 第二次仍然使用旧版本 V1
        await expect(
            repository.update({

                taskId: 'checkpoint-test-008',

                expectedVersion: 1,

                completedItems: 2,

                nextItemId: 'doc-003'
            })
        ).rejects.toBeInstanceOf(
            CheckpointVersionConflictError
        );
    });


    // -------------------------------------------------
    // 6.9 Progress Regression
    // -------------------------------------------------

    it('不允许completedItems倒退', async () => {

        await createCheckpoint('checkpoint-test-009');

        await repository.update({

            taskId: 'checkpoint-test-009',

            expectedVersion: 1,

            completedItems: 5,

            nextItemId: 'doc-006'
        });

        await expect(
            repository.update({

                taskId: 'checkpoint-test-009',

                expectedVersion: 2,

                completedItems: 3,

                nextItemId: 'doc-004'
            })
        ).rejects.toBeInstanceOf(
            CheckpointProgressRegressionError
        );
    });


    // -------------------------------------------------
    // 6.10 Completed Checkpoint
    // -------------------------------------------------

    it('nextItemId为null时应该允许保存完成状态', async () => {

        await createCheckpoint('checkpoint-test-010');

        const result = await repository.update({

            taskId: 'checkpoint-test-010',

            expectedVersion: 1,

            completedItems: 10,

            nextItemId: null
        });

        expect(result.nextItemId).toBeNull();

        expect(result.checkpointVersion).toBe(2);
    });


    // -------------------------------------------------
    // 6.11 Concurrent Update
    // -------------------------------------------------

    it('两个并发更新只有一个能够成功', async () => {

        await createCheckpoint('checkpoint-test-011');

        const updateA = repository.update({

            taskId: 'checkpoint-test-011',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        const updateB = repository.update({

            taskId: 'checkpoint-test-011',

            expectedVersion: 1,

            completedItems: 2,

            nextItemId: 'doc-003'
        });

        const results = await Promise.allSettled([
            updateA,
            updateB
        ]);

        const successful = results.filter(
            item => item.status === 'fulfilled'
        );

        const failed = results.filter(
            item => item.status === 'rejected'
        );

        expect(successful).toHaveLength(1);

        expect(failed).toHaveLength(1);

        expect(
            (failed[0] as PromiseRejectedResult).reason
        ).toBeInstanceOf(
            CheckpointVersionConflictError
        );

        // 验证最终数据库状态
        const checkpoint = await repository.findByTaskId(
            'checkpoint-test-011'
        );

        expect(checkpoint?.checkpointVersion).toBe(2);

        expect(checkpoint?.completedItems).toBeGreaterThan(0);
    });


    // -------------------------------------------------
    // 6.12 Cascade Delete
    // -------------------------------------------------

    it('删除任务后应该自动删除Checkpoint', async () => {

        await createCheckpoint('checkpoint-test-012');

        await pool!.query(
            `
            DELETE FROM public.tasks
            WHERE task_id = $1
            `,
            ['checkpoint-test-012']
        );

        const result = await repository.findByTaskId(
            'checkpoint-test-012'
        );

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 6.13 Version Exhausted
    // -------------------------------------------------

    it('版本达到最大安全整数后不允许继续更新', async () => {

        await createCheckpoint('checkpoint-test-013');

        await pool!.query(
            `
            UPDATE public.task_checkpoints
            SET checkpoint_version = $2
            WHERE task_id = $1
            `,
            [
                'checkpoint-test-013',
                String(Number.MAX_SAFE_INTEGER)
            ]
        );

        await expect(
            repository.update({

                taskId: 'checkpoint-test-013',

                expectedVersion: Number.MAX_SAFE_INTEGER,

                completedItems: 1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            CheckpointVersionExhaustedError
        );
    });


    // -------------------------------------------------
    // 6.14 Domain Validation
    // -------------------------------------------------

    it('completedItems超过PostgreSQL INTEGER最大值时应该拒绝更新', async () => {

        const taskId = 'checkpoint-test-014';

        await createCheckpoint(taskId);

        await expect(
            repository.update({

                taskId,

                expectedVersion: 1,

                completedItems: 2_147_483_648,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );


        // 验证数据库没有发生修改

        const checkpoint =
            await repository.findByTaskId(taskId);

        expect(checkpoint).toMatchObject({

            completedItems: 0,

            checkpointVersion: 1,

            nextItemId: 'doc-001'
        });
    });


    it('expectedVersion超过最大安全整数时应该拒绝更新', async () => {

        const taskId = 'checkpoint-test-015';

        await createCheckpoint(taskId);

        await expect(
            repository.update({

                taskId,

                expectedVersion:
                    Number.MAX_SAFE_INTEGER + 1,

                completedItems: 1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );


        // 验证数据库没有发生修改

        const checkpoint =
            await repository.findByTaskId(taskId);

        expect(checkpoint).toMatchObject({

            completedItems: 0,

            checkpointVersion: 1,

            nextItemId: 'doc-001'
        });
    });





});
