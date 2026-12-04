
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
    PgTaskManifestRepository
} from './postgres-task-manifest.repository.js';

import type {
    CreateTaskManifestInput
} from '../domain/task-manifest.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let repository: PgTaskManifestRepository;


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

    repository = new PgTaskManifestRepository(pool);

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
// 5. Clean Test Manifest
// =====================================================

beforeEach(async () => {

    await pool!.query(
        'TRUNCATE TABLE public.task_items'
    );
});


// =====================================================
// 6. Test Helpers
// =====================================================

// 创建父任务，满足外键约束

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


// 创建 Manifest 测试输入

function makeManifestInput(
    taskId: string,
    itemIds: string[]
): CreateTaskManifestInput {

    return {

        taskId,

        itemIds
    };
}


// =====================================================
// 7. Repository Integration Tests
// =====================================================

describe('PgTaskManifestRepository Tests', () => {


    // -------------------------------------------------
    // 7.1 Create Manifest
    // -------------------------------------------------

    it('应该成功创建任务文档清单', async () => {

        await createTask('manifest-test-001');

        const input = makeManifestInput(
            'manifest-test-001',
            [
                'doc-001',
                'doc-002',
                'doc-003'
            ]
        );

        const result = await repository.createForTask(input);

        expect(result).toHaveLength(3);

        expect(result).toEqual([

            {
                taskId: 'manifest-test-001',
                itemId: 'doc-001',
                itemOrder: 0
            },

            {
                taskId: 'manifest-test-001',
                itemId: 'doc-002',
                itemOrder: 1
            },

            {
                taskId: 'manifest-test-001',
                itemId: 'doc-003',
                itemOrder: 2
            }
        ]);
    });


    // -------------------------------------------------
    // 7.2 Preserve Original Order
    // -------------------------------------------------

    it('应该保持输入文档的原始顺序', async () => {

        await createTask('manifest-test-002');

        const input = makeManifestInput(
            'manifest-test-002',
            [
                'doc-003',
                'doc-001',
                'doc-002'
            ]
        );

        const result = await repository.createForTask(input);

        expect(
            result.map(item => item.itemId)
        ).toEqual([
            'doc-003',
            'doc-001',
            'doc-002'
        ]);

        expect(
            result.map(item => item.itemOrder)
        ).toEqual([0, 1, 2]);
    });


    // -------------------------------------------------
    // 7.3 List Manifest By Task
    // -------------------------------------------------

    it('应该成功查询指定任务的全部文档', async () => {

        await createTask('manifest-test-003');

        await createTask('manifest-test-other');

        await repository.createForTask(
            makeManifestInput(
                'manifest-test-003',
                [
                    'doc-001',
                    'doc-002'
                ]
            )
        );

        await repository.createForTask(
            makeManifestInput(
                'manifest-test-other',
                [
                    'doc-003'
                ]
            )
        );

        const result = await repository.listByTask(
            'manifest-test-003'
        );

        expect(result).toHaveLength(2);

        expect(
            result.every(
                item => item.taskId === 'manifest-test-003'
            )
        ).toBe(true);

        expect(
            result.map(item => item.itemId)
        ).toEqual([
            'doc-001',
            'doc-002'
        ]);
    });


    // -------------------------------------------------
    // 7.4 List Missing Manifest
    // -------------------------------------------------

    it('查询不存在的任务清单应该返回空数组', async () => {

        const result = await repository.listByTask(
            'manifest-task-not-exist'
        );

        expect(result).toEqual([]);
    });


    // -------------------------------------------------
    // 7.5 Duplicate Manifest
    // -------------------------------------------------

    it('不允许重复创建相同任务的文档清单', async () => {

        await createTask('manifest-test-005');

        const input = makeManifestInput(
            'manifest-test-005',
            [
                'doc-001',
                'doc-002'
            ]
        );

        await repository.createForTask(input);

        await expect(
            repository.createForTask(input)
        ).rejects.toMatchObject({

            code: '23505'
        });
    });


    // -------------------------------------------------
    // 7.6 Duplicate Item ID
    // -------------------------------------------------

    it('不允许同一个清单中出现重复itemId', async () => {

        await createTask('manifest-test-006');

        const input = makeManifestInput(
            'manifest-test-006',
            [
                'doc-001',
                'doc-002',
                'doc-001'
            ]
        );

        await expect(
            repository.createForTask(input)
        ).rejects.toThrow(
            'Manifest不允许重复itemId'
        );
    });


    // -------------------------------------------------
    // 7.7 Empty Item ID
    // -------------------------------------------------

    it('不允许空itemId', async () => {

        await createTask('manifest-test-007');

        const input = makeManifestInput(
            'manifest-test-007',
            [
                'doc-001',
                '   ',
                'doc-003'
            ]
        );

        await expect(
            repository.createForTask(input)
        ).rejects.toThrow(
            'itemId不能为空'
        );
    });


    // -------------------------------------------------
    // 7.8 Empty Item List
    // -------------------------------------------------

    it('不允许创建空文档清单', async () => {

        await createTask('manifest-test-008');

        const input = makeManifestInput(
            'manifest-test-008',
            []
        );

        await expect(
            repository.createForTask(input)
        ).rejects.toThrow(
            'itemIds必须是非空数组'
        );
    });


    // -------------------------------------------------
    // 7.9 Invalid Task ID
    // -------------------------------------------------

    it('不允许空taskId', async () => {

        const input = makeManifestInput(
            '   ',
            ['doc-001']
        );

        await expect(
            repository.createForTask(input)
        ).rejects.toThrow(
            'taskId不能为空'
        );
    });


    // -------------------------------------------------
    // 7.10 Foreign Key Constraint
    // -------------------------------------------------

    it('不存在的taskId应该触发外键异常', async () => {

        const input = makeManifestInput(
            'manifest-task-not-exist',
            ['doc-001']
        );

        await expect(
            repository.createForTask(input)
        ).rejects.toMatchObject({

            code: '23503'
        });
    });


    // -------------------------------------------------
    // 7.11 Database Unique Constraint
    // -------------------------------------------------

    it('数据库不允许同一个任务出现重复itemOrder', async () => {

        await createTask('manifest-test-011');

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
                'manifest-test-011',
                'doc-001',
                0
            ]
        );

        await expect(
            pool!.query(
                `
                INSERT INTO public.task_items (
                    task_id,
                    item_id,
                    item_order
                )
                VALUES ($1, $2, $3)
                `,
                [
                    'manifest-test-011',
                    'doc-002',
                    0
                ]
            )
        ).rejects.toMatchObject({

            code: '23505'
        });
    });


    // -------------------------------------------------
    // 7.12 Cascade Delete
    // -------------------------------------------------

    it('删除任务后应该自动删除关联文档清单', async () => {

        await createTask('manifest-test-012');

        await repository.createForTask(
            makeManifestInput(
                'manifest-test-012',
                [
                    'doc-001',
                    'doc-002'
                ]
            )
        );

        // 删除父任务
        await pool!.query(
            `
            DELETE FROM public.tasks
            WHERE task_id = $1
            `,
            ['manifest-test-012']
        );

        // 查询关联清单
        const result = await repository.listByTask(
            'manifest-test-012'
        );

        expect(result).toEqual([]);
    });

});
