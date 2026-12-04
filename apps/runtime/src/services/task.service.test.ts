
import {
    describe,
    it,
    expect,
    beforeEach
} from 'vitest';

import {
    TaskService
} from './task.service.js';

import {
    FakeTaskRepository
} from './fake-task.repository.js';

import {
    InvalidTaskInputError,
    InvalidTaskStateError,
    TaskProgressRegressionError
} from '../errors/task.errors.js';

import type {
    TaskRepository
} from '../repositories/task.repository.js';


// =====================================================
// 1. 测试环境
// =====================================================

let repository: TaskRepository;

let service: TaskService;


// =====================================================
// 2. 初始化
// =====================================================

beforeEach(() => {

    repository = new FakeTaskRepository();

    service = new TaskService(repository);
});


// =====================================================
// 3. TaskService Tests
// =====================================================

describe('TaskService Tests', () => {


    // -------------------------------------------------
    // 3.1 创建合法任务
    // -------------------------------------------------

    it('应该成功创建任务', async () => {

        const task = await service.createTask({

            taskId: 'task-001',

            currentItemId: 'doc-001'
        });

        expect(task).toMatchObject({

            taskId: 'task-001',

            status: 'pending',

            completedItems: 0,

            currentItemId: 'doc-001'
        });

        expect(task.updatedAt).toBeDefined();
    });


    // -------------------------------------------------
    // 3.2 创建任务时输入不合法
    // -------------------------------------------------

    it('taskId为空时应该抛出异常', async () => {

        await expect(
            service.createTask({

                taskId: '',

                currentItemId: 'doc-001'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskInputError
        );
    });


    // -------------------------------------------------
    // 3.3 查询存在的任务
    // -------------------------------------------------

    it('应该成功查询已存在的任务', async () => {

        await service.createTask({

            taskId: 'task-003',

            currentItemId: 'doc-001'
        });

        const task = await service.getTask('task-003');

        expect(task).not.toBeNull();

        expect(task?.taskId).toBe('task-003');
    });


    // -------------------------------------------------
    // 3.4 查询不存在的任务
    // -------------------------------------------------

    it('查询不存在的任务应该返回null', async () => {

        const task = await service.getTask(
            'task-not-exist'
        );

        expect(task).toBeNull();
    });


    // -------------------------------------------------
    // 3.5 正常更新任务进度
    // -------------------------------------------------

    it('应该允许任务进度正常增加', async () => {

        await service.createTask({

            taskId: 'task-005',

            currentItemId: 'doc-001'
        });

        // 先模拟任务已经完成30份文档
        await repository.update({

            taskId: 'task-005',

            status: 'running',

            completedItems: 30,

            currentItemId: 'doc-031'
        });

        // 再通过 Service 更新到40
        const updated = await service.updateTask({

            taskId: 'task-005',

            status: 'running',

            completedItems: 40,

            currentItemId: 'doc-041'
        });

        expect(updated?.completedItems).toBe(40);

        expect(updated?.currentItemId).toBe('doc-041');
    });


    // -------------------------------------------------
    // 3.6 任务进度不能倒退
    // -------------------------------------------------

    it('不允许任务完成数量倒退', async () => {

        await service.createTask({

            taskId: 'task-006',

            currentItemId: 'doc-001'
        });

        await repository.update({

            taskId: 'task-006',

            status: 'running',

            completedItems: 30,

            currentItemId: 'doc-031'
        });

        await expect(

            service.updateTask({

                taskId: 'task-006',

                status: 'running',

                completedItems: 20,

                currentItemId: 'doc-021'
            })

        ).rejects.toBeInstanceOf(
            TaskProgressRegressionError
        );
    });


    // -------------------------------------------------
    // 3.7 completed状态不能存在当前文档
    // -------------------------------------------------

    it('任务完成后currentItemId必须为null', async () => {

        await expect(

            service.updateTask({

                taskId: 'task-007',

                status: 'completed',

                completedItems: 100,

                currentItemId: 'doc-101'
            })

        ).rejects.toBeInstanceOf(
            InvalidTaskStateError
        );
    });


    // -------------------------------------------------
    // 3.8 running状态必须存在当前文档
    // -------------------------------------------------

    it('任务运行时currentItemId不能为空', async () => {

        await expect(

            service.updateTask({

                taskId: 'task-008',

                status: 'running',

                completedItems: 10,

                currentItemId: null
            })

        ).rejects.toBeInstanceOf(
            InvalidTaskStateError
        );
    });


    // -------------------------------------------------
    // 3.9 删除任务
    // -------------------------------------------------

    it('应该成功删除任务', async () => {

        await service.createTask({

            taskId: 'task-009',

            currentItemId: 'doc-001'
        });

        const result = await service.deleteTask(
            'task-009'
        );

        expect(result).toBe(true);

        const task = await service.getTask('task-009');

        expect(task).toBeNull();
    });


    // -------------------------------------------------
    // 3.10 删除不存在的任务
    // -------------------------------------------------

    it('删除不存在的任务应该返回false', async () => {

        const result = await service.deleteTask(
            'task-not-exist'
        );

        expect(result).toBe(false);
    });

});
