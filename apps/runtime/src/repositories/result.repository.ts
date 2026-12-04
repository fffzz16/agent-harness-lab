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


    // 更新结果
    update(
        input: UpdateTaskItemResultInput
    ): Promise<TaskItemResult | null>;


    // 查询指定任务的全部结果
    listByTask(
        taskId: string
    ): Promise<TaskItemResult[]>;

}