
import type {
    TaskCheckpoint,
    CreateTaskCheckpointInput,
    UpdateTaskCheckpointInput
} from '../domain/task-checkpoint.js';

import type {
    CheckpointRepository
} from '../repositories/checkpoint.repository.js';

import {
    InvalidTaskCheckpointError
} from '../errors/checkpoint.errors.js';


// =====================================================
// 1. Validation Helpers
// =====================================================

function isNonEmptyString(value: unknown): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


// =====================================================
// 2. CheckpointService
// =====================================================

export class CheckpointService {

    constructor(
        private readonly checkpointRepository: CheckpointRepository
    ) {}


    // -------------------------------------------------
    // 2.1 Create Checkpoint
    // -------------------------------------------------

    async createCheckpoint(
        input: CreateTaskCheckpointInput
    ): Promise<TaskCheckpoint> {

        if (
            !input ||
            !isNonEmptyString(input.taskId) ||
            !isNonEmptyString(input.nextItemId)
        ) {

            throw new InvalidTaskCheckpointError(
                'taskId和nextItemId不能为空'
            );
        }

        const normalizedInput: CreateTaskCheckpointInput = {

            taskId: input.taskId.trim(),

            nextItemId: input.nextItemId.trim()
        };

        return await this.checkpointRepository.create(
            normalizedInput
        );
    }


    // -------------------------------------------------
    // 2.2 Get Checkpoint
    // -------------------------------------------------

    async getCheckpoint(
        taskId: string
    ): Promise<TaskCheckpoint | null> {

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskCheckpointError(
                'taskId不能为空'
            );
        }

        return await this.checkpointRepository.findByTaskId(
            taskId.trim()
        );
    }


    // -------------------------------------------------
    // 2.3 Update Checkpoint
    // -------------------------------------------------

    async updateCheckpoint(
        input: UpdateTaskCheckpointInput
    ): Promise<TaskCheckpoint> {

        // taskId 校验
        if (
            !input ||
            !isNonEmptyString(input.taskId)
        ) {

            throw new InvalidTaskCheckpointError(
                'taskId不能为空'
            );
        }


        // expectedVersion 校验
        if (
            !Number.isSafeInteger(input.expectedVersion) ||
            input.expectedVersion < 1
        ) {

            throw new InvalidTaskCheckpointError(
                'expectedVersion必须是正安全整数'
            );
        }


        // completedItems 校验
        if (
            !Number.isSafeInteger(input.completedItems) ||
            input.completedItems < 0
        ) {

            throw new InvalidTaskCheckpointError(
                'completedItems必须是非负安全整数'
            );
        }


        // nextItemId 校验
        if (
            input.nextItemId !== null &&
            !isNonEmptyString(input.nextItemId)
        ) {

            throw new InvalidTaskCheckpointError(
                'nextItemId无效'
            );
        }


        // 输入规范化
        const normalizedInput: UpdateTaskCheckpointInput = {

            taskId: input.taskId.trim(),

            expectedVersion: input.expectedVersion,

            completedItems: input.completedItems,

            nextItemId:
                input.nextItemId === null
                    ? null
                    : input.nextItemId.trim()
        };


        // 调用 Repository
        return await this.checkpointRepository.update(
            normalizedInput
        );
    }

}
