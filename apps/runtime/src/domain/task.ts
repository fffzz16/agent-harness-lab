
/**
 * Task 领域模型
 */

// =====================================================
// 1. Task Status
// =====================================================

export type TaskStatus =
    | 'pending'
    | 'running'
    | 'failed'
    | 'completed';


// =====================================================
// 2. Task Entity
// =====================================================

export interface Task {

    // 任务唯一标识
    taskId: string;

    // 当前任务状态
    status: TaskStatus;

    // 已完成的文档数量
    completedItems: number;

    // 当前正在处理的文档
    currentItemId: string | null;

    // 最后更新时间（ISO 8601）
    updatedAt: string;
}


// =====================================================
// 3. Create Task Input
// =====================================================

export interface CreateTaskInput {

    taskId: string;

    currentItemId: string;
}


// =====================================================
// 4. Update Task Input
// =====================================================

export interface UpdateTaskInput {

    taskId: string;

    status: TaskStatus;

    completedItems: number;

    currentItemId: string | null;
}
