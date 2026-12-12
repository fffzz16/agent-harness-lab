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

/**
 * 保存任务项结果的执行状态
 *
 * saved:
 *     成功创建或更新失败记录
 *
 * already_completed:
 *     已经存在完成记录，本次不修改
 */
export type SaveTaskItemResultOutcome =
    | {
        status: 'saved';
        result: TaskItemResult;
    }
    | {
        status: 'already_completed';
    };