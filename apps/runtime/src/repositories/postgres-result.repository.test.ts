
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
    PgResultRepository
} from './postgres-result.repository.js';

import {
    TaskItemResultAlreadyExistsError,
    ResultTaskNotFoundError
} from '../errors/result.errors.js';

import type {
    CreateTaskItemResultInput
} from '../domain/task-item-result.js';

import {
    TaskItemResultAlreadyCompletedError
} from '../errors/result.errors.js';

// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let repository: PgResultRepository;


// =====================================================
// 2. Environment Variables
// =====================================================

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
// 3. Initialize Test Database
// =====================================================

beforeAll(async () => {

    const testDatabase = getRequiredEnv(
        'POSTGRES_TEST_DB'
    );

    // 防止连接到开发数据库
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

    repository = new PgResultRepository(pool);

    console.log('[Test] PostgreSQL connected');
});


// =====================================================
// 4. Close Database
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});


// =====================================================
// 5. Clean Test Results
// =====================================================

beforeEach(async () => {

    await pool!.query(
        'TRUNCATE TABLE public.task_item_results'
    );
});


// =====================================================
// 6. Test Helpers
// =====================================================

// 创建父任务，满足 task_item_results 外键约束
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


// 创建结果测试输入
function makeResultInput(
    taskId: string,
    itemId: string,
    status: 'completed' | 'failed' = 'completed'
): CreateTaskItemResultInput {

    return {

        taskId,

        itemId,

        result: `Result content for ${itemId}`,

        status
    };
}


// =====================================================
// 7. Repository Integration Tests
// =====================================================

describe('PgResultRepository Tests', () => {


    // -------------------------------------------------
    // 7.1 Create completed result
    // -------------------------------------------------

    it('应该成功创建completed结果', async () => {

        await createTask('result-test-001');

        const input = makeResultInput(
            'result-test-001',
            'doc-001',
            'completed'
        );

        const result = await repository.create(input);

        expect(result).toMatchObject({

            taskId: 'result-test-001',

            itemId: 'doc-001',

            result: 'Result content for doc-001',

            status: 'completed'
        });

        expect(
            new Date(result.producedAt).toString()
        ).not.toBe('Invalid Date');
    });


    // -------------------------------------------------
    // 7.2 Create failed result
    // -------------------------------------------------

    it('应该成功创建failed结果', async () => {

        await createTask('result-test-002');

        const input = makeResultInput(
            'result-test-002',
            'doc-002',
            'failed'
        );

        const result = await repository.create(input);

        expect(result.status).toBe('failed');
    });


    // -------------------------------------------------
    // 7.3 Find existing result
    // -------------------------------------------------

    it('应该成功查询已经存在的结果', async () => {

        await createTask('result-test-003');

        await repository.create(
            makeResultInput(
                'result-test-003',
                'doc-003'
            )
        );

        const result = await repository.findByTaskAndItem(
            'result-test-003',
            'doc-003'
        );

        expect(result).not.toBeNull();

        expect(result?.taskId).toBe('result-test-003');

        expect(result?.itemId).toBe('doc-003');
    });


    // -------------------------------------------------
    // 7.4 Find missing result
    // -------------------------------------------------

    it('查询不存在的结果应该返回null', async () => {

        const result = await repository.findByTaskAndItem(
            'result-test-004',
            'doc-not-exist'
        );

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 7.5 Update existing result
    // -------------------------------------------------

    it('应该成功更新结果', async () => {

        await createTask('result-test-005');

        await repository.create(
            makeResultInput(
                'result-test-005',
                'doc-005',
                'failed'
            )
        );

        const updated = await repository.update({

            taskId: 'result-test-005',

            itemId: 'doc-005',

            result: 'Updated result content',

            status: 'failed'
        });

        expect(updated).toMatchObject({

            taskId: 'result-test-005',

            itemId: 'doc-005',

            result: 'Updated result content',

            status: 'failed'
        });
    });


    // -------------------------------------------------
    // 7.6 Update missing result
    // -------------------------------------------------

    it('更新不存在的结果应该返回null', async () => {

        const result = await repository.update({

            taskId: 'result-test-006',

            itemId: 'doc-not-exist',

            result: 'Updated content',

            status: 'completed'
        });

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 7.7 List results by task
    // -------------------------------------------------

    it('应该查询指定任务的全部结果', async () => {

        await createTask('result-test-007');

        await createTask('result-test-other');

        await repository.create(
            makeResultInput(
                'result-test-007',
                'doc-001'
            )
        );

        await repository.create(
            makeResultInput(
                'result-test-007',
                'doc-002'
            )
        );

        await repository.create(
            makeResultInput(
                'result-test-other',
                'doc-003'
            )
        );

        const results = await repository.listByTask(
            'result-test-007'
        );

        expect(results).toHaveLength(2);

        expect(
            results.every(
                item => item.taskId === 'result-test-007'
            )
        ).toBe(true);

        expect(
            results.map(item => item.itemId)
        ).toEqual(['doc-001', 'doc-002']);
    });


    // -------------------------------------------------
    // 7.8 Duplicate result
    // -------------------------------------------------

    it('不允许重复创建相同taskId和itemId', async () => {

        await createTask('result-test-008');

        const input = makeResultInput(
            'result-test-008',
            'doc-008'
        );

        await repository.create(input);

        await expect(
            repository.create(input)
        ).rejects.toBeInstanceOf(
            TaskItemResultAlreadyExistsError
        );
    });


    // -------------------------------------------------
    // 7.9 Foreign key constraint
    // -------------------------------------------------

    it('不存在的taskId应该触发外键异常', async () => {

        const input = makeResultInput(
            'result-task-not-exist',
            'doc-009'
        );

        await expect(
            repository.create(input)
        ).rejects.toBeInstanceOf(
            ResultTaskNotFoundError
        );
    });


    // -------------------------------------------------
    // 7.10 Check constraint
    // -------------------------------------------------

    it('数据库不允许非法status', async () => {

        await createTask('result-test-010');

        await expect(

            pool!.query(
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
                    'result-test-010',
                    'doc-010',
                    'Invalid status test',
                    'processing'
                ]
            )

        ).rejects.toMatchObject({

            code: '23514'
        });
    });


    // -------------------------------------------------
    // 7.11 Same itemId in different tasks
    // -------------------------------------------------

    it('不同任务允许使用相同itemId', async () => {

        await createTask('result-test-011-A');

        await createTask('result-test-011-B');

        await repository.create(
            makeResultInput(
                'result-test-011-A',
                'doc-shared'
            )
        );

        const second = await repository.create(
            makeResultInput(
                'result-test-011-B',
                'doc-shared'
            )
        );

        expect(second.itemId).toBe('doc-shared');

        expect(second.taskId).toBe('result-test-011-B');
    });


    // -------------------------------------------------
    // 7.12 Cascade delete
    // -------------------------------------------------

    it('删除任务后应该自动删除关联结果', async () => {

        await createTask('result-test-012');

        await repository.create(
            makeResultInput(
                'result-test-012',
                'doc-012'
            )
        );

        // 删除父任务
        await pool!.query(
            `
            DELETE FROM public.tasks
            WHERE task_id = $1
            `,
            ['result-test-012']
        );

        // 查询关联结果
        const result = await repository.findByTaskAndItem(
            'result-test-012',
            'doc-012'
        );

        expect(result).toBeNull();
    });

    it('completed结果不能被update覆盖', async () => {

        await createTask('result-test-013');

        await repository.create(
            makeResultInput(
                'result-test-013',
                'doc-001',
                'completed'
            )
        );

        await expect(
            repository.update({

                taskId: 'result-test-013',

                itemId: 'doc-001',

                result: 'New result',

                status: 'failed'
            })
        ).rejects.toBeInstanceOf(
            TaskItemResultAlreadyCompletedError
        );

        const saved = await repository.findByTaskAndItem(
            'result-test-013',
            'doc-001'
        );

        expect(saved?.status).toBe('completed');

        expect(saved?.result).toBe(
            'Result content for doc-001'
        );
    });


    it('saveOrRetry应该允许failed更新为completed', async () => {

        await createTask('result-test-014');

        await repository.create(
            makeResultInput(
                'result-test-014',
                'doc-001',
                'failed'
            )
        );

        const outcome = await repository.saveOrRetry({

            taskId: 'result-test-014',

            itemId: 'doc-001',

            result: 'Retry succeeded',

            status: 'completed'
        });

        expect(outcome.status).toBe('saved');

        if (outcome.status === 'saved') {
            expect(outcome.result.status).toBe('completed');
        }
    });

    it('saveOrRetry不能覆盖completed结果', async () => {

        await createTask('result-test-015');

        await repository.create(
            makeResultInput(
                'result-test-015',
                'doc-001',
                'completed'
            )
        );

        const outcome = await repository.saveOrRetry({

            taskId: 'result-test-015',

            itemId: 'doc-001',

            result: 'Overwritten result',

            status: 'failed'
        });

        expect(outcome).toEqual({
            status: 'already_completed'
        });

        const saved = await repository.findByTaskAndItem(
            'result-test-015',
            'doc-001'
        );

        expect(saved?.result).toBe(
            'Result content for doc-001'
        );

        expect(saved?.status).toBe('completed');
    });

    it('并发重试不能覆盖已经完成的结果', async () => {

        await createTask('result-test-016');

        await repository.create(
            makeResultInput(
                'result-test-016',
                'doc-001',
                'failed'
            )
        );

        const outcomes = await Promise.all([

            repository.saveOrRetry({

                taskId: 'result-test-016',

                itemId: 'doc-001',

                result: 'Retry A',

                status: 'completed'
            }),

            repository.saveOrRetry({

                taskId: 'result-test-016',

                itemId: 'doc-001',

                result: 'Retry B',

                status: 'completed'
            })

        ]);

        expect(
            outcomes.filter(item => item.status === 'saved')
        ).toHaveLength(1);

        expect(
            outcomes.filter(
                item => item.status === 'already_completed'
            )
        ).toHaveLength(1);

        const saved = await repository.findByTaskAndItem(
            'result-test-016',
            'doc-001'
        );

        expect(saved?.status).toBe('completed');

        expect([
            'Retry A',
            'Retry B'
        ]).toContain(saved?.result);
    });

});
