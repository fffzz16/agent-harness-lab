
import type {
    TaskCheckpoint,
    CreateTaskCheckpointInput,
    UpdateTaskCheckpointInput
} from '../domain/task-checkpoint.js';


// =====================================================
// Checkpoint Repository Interface
// =====================================================

export interface CheckpointRepository {


    // -------------------------------------------------
    // 1. Create Checkpoint
    // -------------------------------------------------

    create(
        input: CreateTaskCheckpointInput
    ): Promise<TaskCheckpoint>;


    // -------------------------------------------------
    // 2. Find Checkpoint By Task ID
    // -------------------------------------------------

    findByTaskId(
        taskId: string
    ): Promise<TaskCheckpoint | null>;


    // -------------------------------------------------
    // 3. Update Checkpoint
    // -------------------------------------------------

    update(
        input: UpdateTaskCheckpointInput
    ): Promise<TaskCheckpoint>;

}
