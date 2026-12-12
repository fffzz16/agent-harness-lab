
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach
} from 'vitest';

import { Pool } from 'pg';

import { PgTaskRepository } from './postgres-task.repository.js';

import {
    TaskAlreadyExistsError,
    TaskProgressRegressionError
} from '../errors/task.errors.js';

import type {
    CreateTaskInput
} from '../domain/task.js';


// =====================================================
// 1. 测试环境
// =====================================================

let pool: Pool;

let repository: PgTaskRepository;


// =====================================================
// 2. 环境变量读取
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
// 3. 创建测试连接池
// =====================================================

beforeAll(async () => {

    const testDatabase = getRequiredEnv('POSTGRES_TEST_DB');

    // 防止误连接到正式开发数据库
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

    // 验证数据库连接
    await pool.query('SELECT 1');

    repository = new PgTaskRepository(pool);

    console.log('[Test] PostgreSQL connected');
});


// =====================================================
// 4. 关闭连接池
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});


// =====================================================
// 5. 每个测试执行前清理数据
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
// 6. 测试数据
// =====================================================

function makeCreateInput(
    taskId: string
): CreateTaskInput {

    return {
        taskId,
        currentItemId: 'doc-001'
    };
}


// =====================================================
// 7. Repository Tests
// =====================================================

describe('PgTaskRepository Tests', () => {


    // -------------------------------------------------
    // 7.1 创建任务
    // -------------------------------------------------

    it('应该成功创建任务', async () => {

        const input = makeCreateInput('task-001');

        const task = await repository.create(input);

        expect(task).toMatchObject({

            taskId: 'task-001',

            status: 'pending',

            completedItems: 0,

            currentItemId: 'doc-001'
        });

        expect(
            new Date(task.updatedAt).toString()
        ).not.toBe('Invalid Date');
    });


    // -------------------------------------------------
    // 7.2 查询任务
    // -------------------------------------------------

    it('应该成功查询已经存在的任务', async () => {

        const input = makeCreateInput('task-002');

        const created = await repository.create(input);

        const found = await repository.findById(
            'task-002'
        );

        expect(found).toEqual(created);
    });


    // -------------------------------------------------
    // 7.3 查询不存在的任务
    // -------------------------------------------------

    it('查询不存在的任务应该返回null', async () => {

        const result = await repository.findById(
            'task-not-exist'
        );

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 7.4 更新任务
    // -------------------------------------------------

    it('应该成功更新任务', async () => {

        await repository.create(
            makeCreateInput('task-003')
        );

        const updated = await repository.update({

            taskId: 'task-003',

            status: 'running',

            completedItems: 2,

            currentItemId: 'doc-003'
        });

        expect(updated).toMatchObject({

            taskId: 'task-003',

            status: 'running',

            completedItems: 2,

            currentItemId: 'doc-003'
        });
    });


    // -------------------------------------------------
    // 7.5 更新不存在的任务
    // -------------------------------------------------

    it('更新不存在的任务应该返回null', async () => {

        const result = await repository.update({

            taskId: 'task-not-exist',

            status: 'running',

            completedItems: 0,

            currentItemId: 'doc-001'
        });

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 7.6 删除任务
    // -------------------------------------------------

    it('应该成功删除任务', async () => {

        await repository.create(
            makeCreateInput('task-004')
        );

        const deleted = await repository.delete(
            'task-004'
        );

        expect(deleted).toBe(true);

        const found = await repository.findById(
            'task-004'
        );

        expect(found).toBeNull();
    });


    // -------------------------------------------------
    // 7.7 删除不存在的任务
    // -------------------------------------------------

    it('删除不存在的任务应该返回false', async () => {

        const result = await repository.delete(
            'task-not-exist'
        );

        expect(result).toBe(false);
    });


    // -------------------------------------------------
    // 7.8 重复创建任务
    // -------------------------------------------------

    it('不允许重复创建相同taskId', async () => {

        const input = makeCreateInput('task-005');

        await repository.create(input);

        await expect(
            repository.create(input)
        ).rejects.toBeInstanceOf(
            TaskAlreadyExistsError
        );
    });

    it('Repository不允许降低任务完成进度', async () => {

        await repository.create(
            makeCreateInput('task-memory-001')
        );

        await repository.update({

            taskId: 'task-memory-001',

            status: 'running',

            completedItems: 30,

            currentItemId: 'doc-031'
        });

        await expect(
            repository.update({

                taskId: 'task-memory-001',

                status: 'running',

                completedItems: 20,

                currentItemId: 'doc-021'
            })
        ).rejects.toBeInstanceOf(
            TaskProgressRegressionError
        );

        const task = await repository.findById(
            'task-memory-001'
        );

        expect(task?.completedItems).toBe(30);
    });

    it('并发更新不能导致任务进度倒退', async () => {

        await repository.create(
            makeCreateInput('task-memory-002')
        );

        const updates = await Promise.allSettled([

            repository.update({

                taskId: 'task-memory-002',

                status: 'running',

                completedItems: 1,

                currentItemId: 'doc-002'
            }),

            repository.update({

                taskId: 'task-memory-002',

                status: 'running',

                completedItems: 2,

                currentItemId: 'doc-003'
            })

        ]);

        const task = await repository.findById(
            'task-memory-002'
        );

        expect(task?.completedItems).toBe(2);

        expect(
            updates.some(item => item.status === 'fulfilled')
        ).toBe(true);
    });

    it('不允许任务完成进度倒退', async () => {

        const taskId = 'task-progress-regression-001';


        // 创建任务

        await repository.create({

            taskId,

            currentItemId: 'doc-001'
        });


        // 先将进度更新到 2

        await repository.update({

            taskId,

            status: 'running',

            completedItems: 2,

            currentItemId: 'doc-003'
        });


        // 再尝试将进度退回到 1

        await expect(

            repository.update({

                taskId,

                status: 'running',

                completedItems: 1,

                currentItemId: 'doc-002'
            })

        ).rejects.toBeInstanceOf(
            TaskProgressRegressionError
        );


        // 验证数据库中的进度没有改变

        const current = await repository.findById(
            taskId
        );

        expect(current?.completedItems).toBe(2);
    });

});
