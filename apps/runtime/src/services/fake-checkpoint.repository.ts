
import type {
    TaskCheckpoint,
    CreateTaskCheckpointInput,
    UpdateTaskCheckpointInput
} from '../domain/task-checkpoint.js';

import type {
    CheckpointRepository
} from '../repositories/checkpoint.repository.js';

import {
    TaskCheckpointAlreadyExistsError,
    TaskCheckpointNotFoundError,
    CheckpointVersionConflictError,
    CheckpointProgressRegressionError,
    CheckpointVersionExhaustedError
} from '../errors/checkpoint.errors.js';


// =====================================================
// Fake Checkpoint Repository
// =====================================================

export class FakeCheckpointRepository
    implements CheckpointRepository {

    private readonly checkpoints =
        new Map<string, TaskCheckpoint>();


    // -------------------------------------------------
    // 1. Create
    // -------------------------------------------------

    async create(
        input: CreateTaskCheckpointInput
    ): Promise<TaskCheckpoint> {

        const exists = this.checkpoints.has(input.taskId);

        if (exists) {

            throw new TaskCheckpointAlreadyExistsError(
                input.taskId
            );
        }

        const checkpoint: TaskCheckpoint = {

            taskId: input.taskId,

            completedItems: 0,

            nextItemId: input.nextItemId,

            checkpointVersion: 1,

            savedAt: new Date().toISOString()
        };

        this.checkpoints.set(
            checkpoint.taskId,
            checkpoint
        );

        return { ...checkpoint };
    }


    // -------------------------------------------------
    // 2. Find
    // -------------------------------------------------

    async findByTaskId(
        taskId: string
    ): Promise<TaskCheckpoint | null> {

        const checkpoint = this.checkpoints.get(taskId);

        return checkpoint
            ? { ...checkpoint }
            : null;
    }


    // -------------------------------------------------
    // 3. Update
    // -------------------------------------------------

    async update(
        input: UpdateTaskCheckpointInput
    ): Promise<TaskCheckpoint> {

        // 查找当前 Checkpoint
        const current = this.checkpoints.get(input.taskId);

        if (!current) {

            throw new TaskCheckpointNotFoundError(
                input.taskId
            );
        }


        // 版本检查
        if (
            current.checkpointVersion !==
            input.expectedVersion
        ) {

            throw new CheckpointVersionConflictError(
                input.taskId,
                input.expectedVersion,
                current.checkpointVersion
            );
        }


        // 进度倒退检查
        if (
            input.completedItems <
            current.completedItems
        ) {

            throw new CheckpointProgressRegressionError(
                current.completedItems,
                input.completedItems
            );
        }


        // 版本溢出检查
        if (
            current.checkpointVersion >=
            Number.MAX_SAFE_INTEGER
        ) {

            throw new CheckpointVersionExhaustedError(
                input.taskId
            );
        }


        // 创建新的 Checkpoint
        const updated: TaskCheckpoint = {

            taskId: current.taskId,

            completedItems: input.completedItems,

            nextItemId: input.nextItemId,

            checkpointVersion:
                current.checkpointVersion + 1,

            savedAt: new Date().toISOString()
        };


        // 更新内存数据
        this.checkpoints.set(
            input.taskId,
            updated
        );

        return { ...updated };
    }

}
