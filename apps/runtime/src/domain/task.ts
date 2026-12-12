/**
 * Task 领域模型
 *
 * Task 是 Runtime 中 TaskMemory 的唯一领域表示。
 *
 * 负责保存：
 * 1. 任务当前状态
 * 2. 当前完成进度
 * 3. 当前处理位置
 * 4. 最后更新时间
 *
 * 不负责保存：
 * 1. 历史任务项执行结果（Result）
 * 2. 任务恢复位置（Checkpoint）
 * 3. 原始任务项清单（Manifest）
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
