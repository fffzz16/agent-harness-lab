
import {
    describe,
    expect,
    it
} from 'vitest';

import {
    createTaskMemory,
    getTaskMemory,
    updateTaskMemory
} from './task-memory.js';

describe('TaskMemory Tests', () => {

    // 1. 创建任务
    it('应该成功创建任务', () => {

        const result = createTaskMemory({
            taskId: 'tm-test-001',
            currentItemId: 'doc-001'
        });

        expect(result).toBe(true);

        const task = getTaskMemory('tm-test-001');

        expect(task).toMatchObject({
            taskId: 'tm-test-001',
            status: 'pending',
            completedItems: 0,
            currentItemId: 'doc-001'
        });

        expect(task?.updatedAt).toBeDefined();
    });

    // 2. 重复创建
    it('不允许重复创建相同任务', () => {

        createTaskMemory({
            taskId: 'tm-test-002',
            currentItemId: 'doc-001'
        });

        const result = createTaskMemory({
            taskId: 'tm-test-002',
            currentItemId: 'doc-002'
        });

        expect(result).toBe(false);
    });

    // 3. 查询不存在的任务
    it('不存在的任务应该返回undefined', () => {

        const result = getTaskMemory('tm-not-exist');

        expect(result).toBeUndefined();
    });

    // 4. 更新任务状态
    it('应该成功更新任务状态和进度', () => {

        createTaskMemory({
            taskId: 'tm-test-004',
            currentItemId: 'doc-001'
        });

        const result = updateTaskMemory({
            taskId: 'tm-test-004',
            status: 'running',
            completedItems: 2,
            currentItemId: 'doc-003'
        });

        expect(result).toMatchObject({
            taskId: 'tm-test-004',
            status: 'running',
            completedItems: 2,
            currentItemId: 'doc-003'
        });
    });

    // 5. 进度不能倒退
    it('completedItems不能小于当前完成数量', () => {

        createTaskMemory({
            taskId: 'tm-test-005',
            currentItemId: 'doc-001'
        });

        updateTaskMemory({
            taskId: 'tm-test-005',
            status: 'running',
            completedItems: 5,
            currentItemId: 'doc-006'
        });

        expect(() => {
            updateTaskMemory({
                taskId: 'tm-test-005',
                status: 'running',
                completedItems: 3,
                currentItemId: 'doc-004'
            });
        }).toThrow(/不能倒退/);
    });

    // 6. 完成任务
    it('任务完成后currentItemId必须为null', () => {

        createTaskMemory({
            taskId: 'tm-test-006',
            currentItemId: 'doc-001'
        });

        const result = updateTaskMemory({
            taskId: 'tm-test-006',
            status: 'completed',
            completedItems: 5,
            currentItemId: null
        });

        expect(result.status).toBe('completed');
        expect(result.currentItemId).toBeNull();
    });

    // 7. 非法完成状态
    it('任务完成但currentItemId不为null应该失败', () => {

        createTaskMemory({
            taskId: 'tm-test-007',
            currentItemId: 'doc-001'
        });

        expect(() => {
            updateTaskMemory({
                taskId: 'tm-test-007',
                status: 'completed',
                completedItems: 5,
                currentItemId: 'doc-006'
            });
        }).toThrow(/必须为null/);
    });

    // 8. 查询结果隔离
    it('修改查询结果不能影响内部数据', () => {

        createTaskMemory({
            taskId: 'tm-test-008',
            currentItemId: 'doc-001'
        });

        const task = getTaskMemory('tm-test-008');

        if (task) {
            task.completedItems = 99;
            task.status = 'completed';
        }

        const saved = getTaskMemory('tm-test-008');

        expect(saved?.completedItems).toBe(0);
        expect(saved?.status).toBe('pending');
    });
});
