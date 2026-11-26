
/* =====================================================
 * 1. TaskMemory
 * ===================================================== */

export type TaskStatus =
    | 'pending'
    | 'running'
    | 'failed'
    | 'completed';

export interface TaskMemory {
    taskId: string;

    status: TaskStatus;

    completedItems: number;

    currentItemId: string | null;

    updatedAt: string;
}

/* =====================================================
 * 2. ResultStore
 * ===================================================== */

export type TaskItemResultStatus =
    | 'completed'
    | 'failed';

export interface TaskItemResult {
    taskId: string;

    itemId: string;

    result: string;

    status: TaskItemResultStatus;

    producedAt: string;
}

/* =====================================================
 * 3. CheckpointStore
 * ===================================================== */

export interface Checkpoint {
    taskId: string;

    completedItems: number;

    nextItemId: string | null;

    checkpointVersion: number;
}
