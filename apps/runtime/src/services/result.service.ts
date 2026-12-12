
/**
 * Result Service
 *
 * 负责处理结果的业务规则和业务流程。
 * 不直接操作 PostgreSQL。
 */

import type {
    TaskItemResult,
    TaskItemResultStatus,
    CreateTaskItemResultInput,
    UpdateTaskItemResultInput
} from '../domain/task-item-result.js';

import type {
    ResultRepository
} from '../repositories/result.repository.js';

import {
    InvalidTaskItemResultError
} from '../errors/result.errors.js';

import type {
    SaveTaskItemResultOutcome
} from '../domain/task-item-result.js';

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


// 判断结果状态是否合法
function isValidStatus(
    value: unknown
): value is TaskItemResultStatus {

    return (
        value === 'completed' ||
        value === 'failed'
    );
}


// 判断结果内容是否合法
function isValidResult(
    value: unknown
): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


// =====================================================
// 2. ResultService
// =====================================================

export class ResultService {

    constructor(
        private readonly resultRepository: ResultRepository
    ) {}


    // -------------------------------------------------
    // 2.1 创建结果
    // -------------------------------------------------

    async createResult(
        input: CreateTaskItemResultInput
    ): Promise<TaskItemResult> {

        // Step 1：输入校验

        if (
            !input ||
            !isNonEmptyString(input.taskId) ||
            !isNonEmptyString(input.itemId)
        ) {

            throw new InvalidTaskItemResultError(
                'taskId和itemId不能为空'
            );
        }

        if (!isValidResult(input.result)) {

            throw new InvalidTaskItemResultError(
                'result不能为空'
            );
        }

        if (!isValidStatus(input.status)) {

            throw new InvalidTaskItemResultError(
                '无效的结果状态'
            );
        }


        // Step 2：规范化输入

        const normalizedInput: CreateTaskItemResultInput = {

            taskId: input.taskId.trim(),

            itemId: input.itemId.trim(),

            result: input.result,

            status: input.status
        };


        // Step 3：调用 Repository

        return await this.resultRepository.create(
            normalizedInput
        );
    }


    // -------------------------------------------------
    // 2.2 查询单条结果
    // -------------------------------------------------

    async getResult(
        taskId: string,
        itemId: string
    ): Promise<TaskItemResult | null> {

        // Step 1：输入校验

        if (
            !isNonEmptyString(taskId) ||
            !isNonEmptyString(itemId)
        ) {

            throw new InvalidTaskItemResultError(
                'taskId和itemId不能为空'
            );
        }


        // Step 2：调用 Repository

        return await this.resultRepository.findByTaskAndItem(
            taskId.trim(),
            itemId.trim()
        );
    }


    // -------------------------------------------------
    // 2.3 更新结果
    // -------------------------------------------------

    async updateResult(
        input: UpdateTaskItemResultInput
    ): Promise<TaskItemResult | null> {

        // Step 1：输入校验

        if (
            !input ||
            !isNonEmptyString(input.taskId) ||
            !isNonEmptyString(input.itemId)
        ) {

            throw new InvalidTaskItemResultError(
                'taskId和itemId不能为空'
            );
        }

        if (!isValidResult(input.result)) {

            throw new InvalidTaskItemResultError(
                'result不能为空'
            );
        }

        if (!isValidStatus(input.status)) {

            throw new InvalidTaskItemResultError(
                '无效的结果状态'
            );
        }


        // Step 2：规范化输入

        const normalizedInput: UpdateTaskItemResultInput = {

            taskId: input.taskId.trim(),

            itemId: input.itemId.trim(),

            result: input.result,

            status: input.status
        };


        // Step 3：调用 Repository

        return await this.resultRepository.update(
            normalizedInput
        );
    }

    async saveResult(
        input: CreateTaskItemResultInput
    ): Promise<SaveTaskItemResultOutcome> {

        // Step 1：输入校验

        if (
            !input ||
            !isNonEmptyString(input.taskId) ||
            !isNonEmptyString(input.itemId)
        ) {

            throw new InvalidTaskItemResultError(
                'taskId和itemId不能为空'
            );
        }

        if (!isValidResult(input.result)) {

            throw new InvalidTaskItemResultError(
                'result不能为空'
            );
        }

        if (!isValidStatus(input.status)) {

            throw new InvalidTaskItemResultError(
                '无效的结果状态'
            );
        }

        // Step 2：规范化输入

        const normalizedInput: CreateTaskItemResultInput = {

            taskId: input.taskId.trim(),

            itemId: input.itemId.trim(),

            result: input.result,

            status: input.status
        };

        // Step 3：调用统一保存接口

        return await this.resultRepository.saveOrRetry(
            normalizedInput
        );
    }

    // -------------------------------------------------
    // 2.4 查询任务全部结果
    // -------------------------------------------------

    async listResultsByTask(
        taskId: string
    ): Promise<TaskItemResult[]> {

        // Step 1：输入校验

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskItemResultError(
                'taskId不能为空'
            );
        }


        // Step 2：调用 Repository

        return await this.resultRepository.listByTask(
            taskId.trim()
        );
    }

}
