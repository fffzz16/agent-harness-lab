
import type {
    TaskItemResult,
    TaskItemResultStatus,
    CreateTaskItemResultInput,
    UpdateTaskItemResultInput,
    SaveTaskItemResultOutcome
} from '../domain/task-item-result.js';

import type {
    ResultRepository
} from '../repositories/result.repository.js';

import {
    TaskItemResultAlreadyExistsError,
    TaskItemResultAlreadyCompletedError,
    InvalidTaskItemResultError
} from '../errors/result.errors.js';


// =====================================================
// 1. Input Validation
// =====================================================

function requireNonEmptyString(
    value: unknown,
    fieldName: string
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new InvalidTaskItemResultError(
            `${fieldName}不能为空`
        );
    }

    return value.trim();
}


function requireValidResult(
    value: unknown
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new InvalidTaskItemResultError(
            'result不能为空'
        );
    }

    return value;
}


function requireValidStatus(
    value: unknown
): TaskItemResultStatus {

    if (
        value !== 'completed' &&
        value !== 'failed'
    ) {

        throw new InvalidTaskItemResultError(
            'status必须是completed或failed'
        );
    }

    return value;
}


/**
 * Fake Result Repository
 *
 * 用于 ResultService 单元测试。
 * 使用内存数组模拟数据库行为。
 */

export class FakeResultRepository implements ResultRepository {

    private results: TaskItemResult[] = [];


    // 创建结果
    async create(
        input: CreateTaskItemResultInput
    ): Promise<TaskItemResult> {

        const exists = this.results.some(
            item =>
                item.taskId === input.taskId &&
                item.itemId === input.itemId
        );

        if (exists) {

            throw new TaskItemResultAlreadyExistsError(
                input.taskId,
                input.itemId
            );
        }

        const result: TaskItemResult = {

            taskId: input.taskId,

            itemId: input.itemId,

            result: input.result,

            status: input.status,

            producedAt: new Date().toISOString()
        };

        this.results.push(result);

        return { ...result };
    }


    async saveOrRetry(
        input: CreateTaskItemResultInput
    ): Promise<SaveTaskItemResultOutcome> {

        // Step 1：输入校验与规范化

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        const itemId = requireNonEmptyString(
            input.itemId,
            'itemId'
        );

        const resultText = requireValidResult(
            input.result
        );

        const status = requireValidStatus(
            input.status
        );


        // Step 2：查找已有结果

        const index = this.results.findIndex(
            item =>
                item.taskId === taskId &&
                item.itemId === itemId
        );


        // Step 3：构造新结果

        const newResult: TaskItemResult = {

            taskId,

            itemId,

            result: resultText,

            status,

            producedAt: new Date().toISOString()
        };


        // Step 4：首次创建

        if (index === -1) {

            this.results.push(newResult);

            return {
                status: 'saved',
                result: { ...newResult }
            };
        }


        const current = this.results[index];


        // Step 5：已完成结果禁止覆盖

        if (current.status === 'completed') {

            return {
                status: 'already_completed'
            };
        }


        // Step 6：失败结果允许重试

        this.results[index] = newResult;

        return {
            status: 'saved',
            result: { ...newResult }
        };
    }


    // 查询单条结果
    async findByTaskAndItem(
        taskId: string,
        itemId: string
    ): Promise<TaskItemResult | null> {

        const result = this.results.find(
            item =>
                item.taskId === taskId &&
                item.itemId === itemId
        );

        return result ? { ...result } : null;
    }


    // 更新结果
    async update(
        input: UpdateTaskItemResultInput
    ): Promise<TaskItemResult | null> {

        const index = this.results.findIndex(
            item =>
                item.taskId === input.taskId &&
                item.itemId === input.itemId
        );

        if (index === -1) {
            return null;
        }

        const currentResult = this.results[index];
        if (currentResult.status === 'completed') {

            throw new TaskItemResultAlreadyCompletedError(
                input.taskId,
                input.itemId
            );
        }

        const updatedResult: TaskItemResult = {

            ...currentResult,

            result: input.result,

            status: input.status,

            producedAt: new Date().toISOString()
        };

        this.results[index] = updatedResult;

        return { ...updatedResult };
    }


    // 查询指定任务的全部结果
    async listByTask(
        taskId: string
    ): Promise<TaskItemResult[]> {

        return this.results
            .filter(item => item.taskId === taskId)
            .sort((a, b) => {

                const timeCompare =
                    a.producedAt.localeCompare(b.producedAt);

                if (timeCompare !== 0) {
                    return timeCompare;
                }

                return a.itemId.localeCompare(b.itemId);
            })
            .map(item => ({ ...item }));
    }

}
