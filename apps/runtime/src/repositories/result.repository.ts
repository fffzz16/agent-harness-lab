/**
 * Result Repository Contract
 *
 * 定义任务处理结果的数据访问契约。
 */

import type {
    TaskItemResult,
    CreateTaskItemResultInput,
    UpdateTaskItemResultInput
} from '../domain/task-item-result.js';

import type {
    SaveTaskItemResultOutcome
} from '../domain/task-item-result.js';

export interface ResultRepository {

    // 创建结果
    create(
        input: CreateTaskItemResultInput
    ): Promise<TaskItemResult>;


    // 根据任务ID和文档ID查询
    findByTaskAndItem(
        taskId: string,
        itemId: string
    ): Promise<TaskItemResult | null>;


    /**
     * 更新结果。
     *
     * 只允许更新 status = failed 的记录。
     * completed 结果不可修改。
     *
     * 不存在返回 null。
     * 已完成结果抛出 TaskItemResultAlreadyCompletedError。
     */
    update(
        input: UpdateTaskItemResultInput
    ): Promise<TaskItemResult | null>;


    // 查询指定任务的全部结果
    listByTask(
        taskId: string
    ): Promise<TaskItemResult[]>;

    /**
     * 保存结果或重试失败结果。
     *
     * 1. 不存在：创建
     * 2. failed：允许更新
     * 3. completed：不允许覆盖
     */
    saveOrRetry(
        input: CreateTaskItemResultInput
    ): Promise<SaveTaskItemResultOutcome>;

}