
import {
    TaskCheckpoint,
    CreateTaskCheckpointInput,
    UpdateTaskCheckpointInput,
    isValidCheckpointCompletedItems,
    isValidCheckpointVersion,
    MAX_CHECKPOINT_VERSION
} from '../domain/task-checkpoint.js';

import type {
    CheckpointRepository
} from '../repositories/checkpoint.repository.js';

import {
    InvalidTaskCheckpointError,
    TaskCheckpointAlreadyExistsError,
    TaskCheckpointNotFoundError,
    CheckpointVersionConflictError,
    CheckpointProgressRegressionError,
    CheckpointVersionExhaustedError
} from '../errors/checkpoint.errors.js';

// =====================================================
// 1. Helper Functions
// =====================================================

function isNonEmptyString(value: unknown): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


// =====================================================
// 2. Fake Checkpoint Repository
// =====================================================

export class FakeCheckpointRepository
    implements CheckpointRepository {

    private readonly checkpoints =
        new Map<string, TaskCheckpoint>();


    // -------------------------------------------------
    // 2.1 Create
    // -------------------------------------------------

    async create(
        input: CreateTaskCheckpointInput
    ): Promise<TaskCheckpoint> {

        // Step 1：输入校验

        if (
            !input ||
            !isNonEmptyString(input.taskId) ||
            !isNonEmptyString(input.nextItemId)
        ) {

            throw new InvalidTaskCheckpointError(
                'taskId和nextItemId不能为空'
            );
        }


        // Step 2：输入规范化

        const taskId = input.taskId.trim();

        const nextItemId = input.nextItemId.trim();


        // Step 3：重复创建检查

        if (this.checkpoints.has(taskId)) {

            throw new TaskCheckpointAlreadyExistsError(
                taskId
            );
        }


        // Step 4：创建 Checkpoint

        const checkpoint: TaskCheckpoint = {

            taskId,

            completedItems: 0,

            nextItemId,

            checkpointVersion: 1,

            savedAt: new Date().toISOString()
        };


        // Step 5：保存

        this.checkpoints.set(
            taskId,
            checkpoint
        );


        // 返回副本，避免外部修改内部数据

        return { ...checkpoint };
    }


    // -------------------------------------------------
    // 2.2 Find
    // -------------------------------------------------

    async findByTaskId(
        taskId: string
    ): Promise<TaskCheckpoint | null> {

        // Step 1：输入校验

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskCheckpointError(
                'taskId不能为空'
            );
        }


        // Step 2：规范化

        const normalizedTaskId = taskId.trim();


        // Step 3：查询

        const checkpoint =
            this.checkpoints.get(normalizedTaskId);


        // Step 4：返回副本

        return checkpoint
            ? { ...checkpoint }
            : null;
    }


    // -------------------------------------------------
    // 2.3 Update
    // -------------------------------------------------

    async update(
        input: UpdateTaskCheckpointInput
    ): Promise<TaskCheckpoint> {

        // Step 1：输入校验

        if (
            !input ||
            !isNonEmptyString(input.taskId)
        ) {

            throw new InvalidTaskCheckpointError(
                'taskId不能为空'
            );
        }


        // Step 2：completedItems 校验

        if (
            !isValidCheckpointCompletedItems(
                input.completedItems
            )
        ) {

            throw new InvalidTaskCheckpointError(
                'completedItems必须是0到2147483647之间的整数'
            );
        }


        // Step 3：nextItemId 校验

        if (
            input.nextItemId !== null &&
            !isNonEmptyString(input.nextItemId)
        ) {

            throw new InvalidTaskCheckpointError(
                'nextItemId无效'
            );
        }


        // Step 4：expectedVersion 校验

        if (
            !isValidCheckpointVersion(
                input.expectedVersion
            )
        ) {

            throw new InvalidTaskCheckpointError(
                'expectedVersion必须是正安全整数'
            );
        }


        // Step 5：输入规范化

        const taskId = input.taskId.trim();

        const nextItemId =
            input.nextItemId === null
                ? null
                : input.nextItemId.trim();


        // Step 6：查找当前 Checkpoint

        const current = this.checkpoints.get(taskId);

        if (!current) {

            throw new TaskCheckpointNotFoundError(
                taskId
            );
        }


        // Step 7：版本检查

        if (
            current.checkpointVersion !==
            input.expectedVersion
        ) {

            throw new CheckpointVersionConflictError(
                taskId,
                input.expectedVersion,
                current.checkpointVersion
            );
        }


        // Step 8：进度倒退检查

        if (
            input.completedItems <
            current.completedItems
        ) {

            throw new CheckpointProgressRegressionError(
                current.completedItems,
                input.completedItems
            );
        }


        // Step 9：版本溢出检查

        if (
            current.checkpointVersion >=
            MAX_CHECKPOINT_VERSION
        ) {

            throw new CheckpointVersionExhaustedError(
                taskId
            );
        }


        // Step 10：创建更新后的 Checkpoint

        const updated: TaskCheckpoint = {

            taskId: current.taskId,

            completedItems: input.completedItems,

            nextItemId,

            checkpointVersion:
                current.checkpointVersion + 1,

            savedAt: new Date().toISOString()
        };


        // Step 11：保存

        this.checkpoints.set(
            taskId,
            updated
        );


        // 返回副本

        return { ...updated };
    }

}
