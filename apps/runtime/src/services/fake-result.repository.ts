
import type {
    TaskItemResult,
    CreateTaskItemResultInput,
    UpdateTaskItemResultInput
} from '../domain/task-item-result.js';

import type {
    ResultRepository
} from '../repositories/result.repository.js';

import {
    TaskItemResultAlreadyExistsError
} from '../errors/result.errors.js';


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
