
/**
 * Task Service
 *
 * 负责任务业务规则和业务流程。
 * 不直接操作 PostgreSQL。
 */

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
    InvalidTaskInputError,
    InvalidTaskStateError,
    TaskProgressRegressionError
} from '../errors/task.errors.js';


// =====================================================
// 1. 辅助校验函数
// =====================================================

// 判断是否为非空字符串
function isNonEmptyString(
    value: unknown
): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


// 判断完成数量是否合法
function isValidCount(
    value: unknown
): value is number {

    return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
    );
}


// 判断任务状态是否合法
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


// =====================================================
// 2. TaskService
// =====================================================

export class TaskService {

    constructor(
        private readonly taskRepository: TaskRepository
    ) {}


    // -------------------------------------------------
    // 2.1 创建任务
    // -------------------------------------------------

    async createTask(
        input: CreateTaskInput
    ): Promise<Task> {

        if (
            !input ||
            !isNonEmptyString(input.taskId) ||
            !isNonEmptyString(input.currentItemId)
        ) {

            throw new InvalidTaskInputError(
                'taskId和currentItemId不能为空'
            );
        }

        const normalizedInput: CreateTaskInput = {

            taskId: input.taskId.trim(),

            currentItemId: input.currentItemId.trim()
        };

        return await this.taskRepository.create(
            normalizedInput
        );
    }


    // -------------------------------------------------
    // 2.2 查询任务
    // -------------------------------------------------

    async getTask(
        taskId: string
    ): Promise<Task | null> {

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskInputError(
                'taskId不能为空'
            );
        }

        return await this.taskRepository.findById(
            taskId.trim()
        );
    }


    // -------------------------------------------------
    // 2.3 更新任务
    // -------------------------------------------------

    async updateTask(
        input: UpdateTaskInput
    ): Promise<Task | null> {

        // Step 1：输入校验

        if (
            !input ||
            !isNonEmptyString(input.taskId)
        ) {

            throw new InvalidTaskInputError(
                'taskId不能为空'
            );
        }

        if (!isValidStatus(input.status)) {

            throw new InvalidTaskInputError(
                '无效的任务状态'
            );
        }

        if (!isValidCount(input.completedItems)) {

            throw new InvalidTaskInputError(
                'completedItems必须是非负安全整数'
            );
        }

        if (
            input.currentItemId !== null &&
            !isNonEmptyString(input.currentItemId)
        ) {

            throw new InvalidTaskInputError(
                'currentItemId无效'
            );
        }


        // Step 2：规范化输入

        const normalizedInput: UpdateTaskInput = {

            taskId: input.taskId.trim(),

            status: input.status,

            completedItems: input.completedItems,

            currentItemId:
                input.currentItemId === null
                    ? null
                    : input.currentItemId.trim()
        };


        // Step 3：检查状态与当前文档是否匹配

        if (
            normalizedInput.status === 'completed' &&
            normalizedInput.currentItemId !== null
        ) {

            throw new InvalidTaskStateError(
                '任务完成后currentItemId必须为null'
            );
        }

        if (
            normalizedInput.status === 'running' &&
            normalizedInput.currentItemId === null
        ) {

            throw new InvalidTaskStateError(
                '任务运行时currentItemId不能为空'
            );
        }


        // Step 4：查询当前任务

        const currentTask = await this.taskRepository.findById(
            normalizedInput.taskId
        );

        if (!currentTask) {

            return null;
        }


        // Step 5：检查进度是否倒退

        if (
            normalizedInput.completedItems <
            currentTask.completedItems
        ) {

            throw new TaskProgressRegressionError(
                normalizedInput.taskId,
                currentTask.completedItems,
                normalizedInput.completedItems
            );
        }


        // Step 6：调用 Repository 更新

        return await this.taskRepository.update(
            normalizedInput
        );
    }


    // -------------------------------------------------
    // 2.4 删除任务
    // -------------------------------------------------

    async deleteTask(
        taskId: string
    ): Promise<boolean> {

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskInputError(
                'taskId不能为空'
            );
        }

        return await this.taskRepository.delete(
            taskId.trim()
        );
    }
}
