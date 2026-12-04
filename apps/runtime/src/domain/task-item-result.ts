/**
 * Task Item Result Domain Model
 */

// 1. 结果状态
export type TaskItemResultStatus =
    | 'completed'
    | 'failed';


// 2. 完整结果实体
export interface TaskItemResult {

    taskId: string;

    itemId: string;

    result: string;

    status: TaskItemResultStatus;

    producedAt: string;
}


// 3. 创建结果的输入
export type CreateTaskItemResultInput =
    Omit<TaskItemResult, 'producedAt'>;


// 4. 更新结果的输入
export type UpdateTaskItemResultInput =
    Pick<
        TaskItemResult,
        'taskId' | 'itemId' | 'result' | 'status'
    >;