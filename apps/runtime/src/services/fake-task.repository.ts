
import type {
    Task,
    TaskStatus,
    CreateTaskInput,
    UpdateTaskInput
} from '../domain/task.js';

import type {
    TaskRepository
} from '../repositories/task.repository.js';

import {
    TaskAlreadyExistsError,
    TaskProgressRegressionError
} from '../errors/task.errors.js';

import {
    isValidCompletedItems,
    MAX_COMPLETED_ITEMS
} from '../domain/task-progress.js';


// =====================================================
// 1. Validation Helpers
// =====================================================

function requireNonEmptyString(
    value: unknown,
    fieldName: string
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new Error(
            `${fieldName}不能为空`
        );
    }

    return value.trim();
}


function isValidStatus(
    value: unknown
): value is TaskStatus {

    return (
        value === 'pending' ||
        value === 'running' ||
        value === 'failed' ||
        value === 'completed'
    );
}


function assertValidTaskState(
    status: TaskStatus,
    currentItemId: string | null
): void {

    if (
        status === 'completed' &&
        currentItemId !== null
    ) {

        throw new Error(
            '任务完成后currentItemId必须为null'
        );
    }

    if (
        status === 'running' &&
        currentItemId === null
    ) {

        throw new Error(
            '任务运行时currentItemId不能为空'
        );
    }
}


// =====================================================
// 2. FakeTaskRepository
// =====================================================

/**
 * Fake Task Repository
 *
 * 使用内存数组模拟 PostgreSQL Repository。
 *
 * 目标：
 * 1. 遵守 TaskRepository 契约
 * 2. 保持与 PostgreSQL 一致的业务行为
 * 3. 返回数据副本，避免外部直接修改内部状态
 *
 * 注意：
 * Fake 不模拟 PostgreSQL 行锁。
 */

export class FakeTaskRepository
implements TaskRepository {

    private readonly tasks: Task[] = [];


    // -------------------------------------------------
    // 2.1 Create
    // -------------------------------------------------

    async create(
        input: CreateTaskInput
    ): Promise<Task> {

        if (!input || typeof input !== 'object') {

            throw new Error('CreateTaskInput无效');
        }

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        const currentItemId = requireNonEmptyString(
            input.currentItemId,
            'currentItemId'
        );


        // 检查重复任务

        const exists = this.tasks.some(
            task => task.taskId === taskId
        );

        if (exists) {

            throw new TaskAlreadyExistsError(
                taskId
            );
        }


        // 创建初始任务

        const task: Task = {

            taskId,

            status: 'pending',

            completedItems: 0,

            currentItemId,

            updatedAt: new Date().toISOString()
        };


        this.tasks.push(task);

        return { ...task };
    }


    // -------------------------------------------------
    // 2.2 Find By ID
    // -------------------------------------------------

    async findById(
        taskId: string
    ): Promise<Task | null> {

        const normalizedTaskId =
            requireNonEmptyString(
                taskId,
                'taskId'
            );

        const task = this.tasks.find(
            item =>
                item.taskId === normalizedTaskId
        );

        return task
            ? { ...task }
            : null;
    }


    // -------------------------------------------------
    // 2.3 Find By ID For Update
    // -------------------------------------------------

    async findByIdForUpdate(
        taskId: string
    ): Promise<Task | null> {

        // Fake 只模拟查询结果。
        // 不模拟 PostgreSQL FOR UPDATE 行锁。

        return this.findById(taskId);
    }


    // -------------------------------------------------
    // 2.4 Update
    // -------------------------------------------------

    async update(
        input: UpdateTaskInput
    ): Promise<Task | null> {

        if (!input || typeof input !== 'object') {

            throw new Error('UpdateTaskInput无效');
        }


        // Step 1：输入校验

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        if (
            !isValidCompletedItems(
                input.completedItems
            )
        ) {

            throw new Error(
                `completedItems必须是0到${MAX_COMPLETED_ITEMS}之间的整数`
            );
        }

        if (!isValidStatus(input.status)) {

            throw new Error(
                '无效的任务状态'
            );
        }

        const currentItemId =
            input.currentItemId === null
                ? null
                : requireNonEmptyString(
                    input.currentItemId,
                    'currentItemId'
                );


        // Step 2：检查 Task 状态约束

        assertValidTaskState(
            input.status,
            currentItemId
        );


        // Step 3：查找任务

        const index = this.tasks.findIndex(
            task => task.taskId === taskId
        );

        if (index === -1) {

            return null;
        }

        const currentTask = this.tasks[index];


        // Step 4：进度倒退保护

        if (
            input.completedItems <
            currentTask.completedItems
        ) {

            throw new TaskProgressRegressionError(
                taskId,
                currentTask.completedItems,
                input.completedItems
            );
        }


        // Step 5：构造更新后的任务

        const updatedTask: Task = {

            taskId,

            status: input.status,

            completedItems: input.completedItems,

            currentItemId,

            updatedAt: new Date().toISOString()
        };


        // Step 6：保存

        this.tasks[index] = updatedTask;

        return { ...updatedTask };
    }


    // -------------------------------------------------
    // 2.5 Delete
    // -------------------------------------------------

    async delete(
        taskId: string
    ): Promise<boolean> {

        const normalizedTaskId =
            requireNonEmptyString(
                taskId,
                'taskId'
            );

        const index = this.tasks.findIndex(
            task =>
                task.taskId === normalizedTaskId
        );

        if (index === -1) {

            return false;
        }

        this.tasks.splice(index, 1);

        return true;
    }

}
