
/**
 * Task Checkpoint Domain Model
 */

// =====================================================
// 1. Checkpoint Model
// =====================================================

export interface TaskCheckpoint {

    // 所属任务
    taskId: string;

    // 已完成文档数量
    completedItems: number;

    // 下一个待处理文档
    // null 表示全部完成
    nextItemId: string | null;

    // Checkpoint 版本号
    checkpointVersion: number;

    // 最近保存时间
    savedAt: string;
}


// =====================================================
// 2. Create Input
// =====================================================

export interface CreateTaskCheckpointInput {

    taskId: string;

    // 初始 Checkpoint 必须有待处理文档
    nextItemId: string;
}


// =====================================================
// 3. Update Input
// =====================================================

export interface UpdateTaskCheckpointInput {

    taskId: string;

    // 客户端读取到的版本
    expectedVersion: number;

    // 新的完成数量
    completedItems: number;

    // 下一个待处理文档
    nextItemId: string | null;
}
