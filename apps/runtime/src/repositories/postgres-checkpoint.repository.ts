
import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import type {
    TaskCheckpoint,
    CreateTaskCheckpointInput,
    UpdateTaskCheckpointInput
} from '../domain/task-checkpoint.js';

import type {
    CheckpointRepository
} from './checkpoint.repository.js';

import {
    InvalidTaskCheckpointError,
    TaskCheckpointAlreadyExistsError,
    CheckpointTaskNotFoundError,
    TaskCheckpointNotFoundError,
    CheckpointVersionConflictError,
    CheckpointProgressRegressionError,
    CheckpointVersionExhaustedError
} from '../errors/checkpoint.errors.js';

import {
    isValidCheckpointCompletedItems,
    isValidCheckpointVersion,
    MAX_CHECKPOINT_VERSION
} from '../domain/task-checkpoint.js';

// =====================================================
// 1. Database Row
// =====================================================

// PostgreSQL BIGINT 默认以 string 返回
interface CheckpointRow {

    task_id: string;

    completed_items: number;

    next_item_id: string | null;

    checkpoint_version: string;

    saved_at: Date | string;
}


// =====================================================
// 2. Helper Functions
// =====================================================

function isNonEmptyString(value: unknown): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


function getPostgresErrorCode(error: unknown): string | undefined {

    if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error)
    ) {
        return undefined;
    }

    const code = error.code;

    return typeof code === 'string'
        ? code
        : undefined;
}


// =====================================================
// 3. Database Row Mapping
// =====================================================


function mapCheckpointRow(
    row: CheckpointRow
): TaskCheckpoint {

    const completedItems = row.completed_items;

    const checkpointVersion = Number(
        row.checkpoint_version
    );


    // 检查 completedItems

    if (
        !isValidCheckpointCompletedItems(
            completedItems
        )
    ) {

        throw new Error(
            'Invalid completed_items returned by PostgreSQL'
        );
    }


    // 检查 checkpointVersion

    if (
        !isValidCheckpointVersion(
            checkpointVersion
        )
    ) {

        throw new Error(
            'Invalid checkpoint_version returned by PostgreSQL'
        );
    }


    // 检查 savedAt

    const savedAt = row.saved_at instanceof Date
        ? row.saved_at
        : new Date(row.saved_at);

    if (Number.isNaN(savedAt.getTime())) {

        throw new Error(
            'Invalid saved_at returned by PostgreSQL'
        );
    }


    return {

        taskId: row.task_id,

        completedItems,

        nextItemId: row.next_item_id,

        checkpointVersion,

        savedAt: savedAt.toISOString()
    };
}



// =====================================================
// 4. PgCheckpointRepository
// =====================================================

export class PgCheckpointRepository
    implements CheckpointRepository {

    constructor(
        private readonly db: DatabaseExecutor
    ) {}


    // -------------------------------------------------
    // 4.1 Create Checkpoint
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

        const taskId = input.taskId.trim();

        const nextItemId = input.nextItemId.trim();


        // Step 2：创建 Checkpoint

        try {

            const result = await this.db.query<CheckpointRow>(
                `
                INSERT INTO public.task_checkpoints (
                    task_id,
                    completed_items,
                    next_item_id,
                    checkpoint_version
                )
                VALUES ($1, 0, $2, 1)

                RETURNING
                    task_id,
                    completed_items,
                    next_item_id,
                    checkpoint_version::text AS checkpoint_version,
                    saved_at
                `,
                [
                    taskId,
                    nextItemId
                ]
            );

            return mapCheckpointRow(result.rows[0]);

        } catch (error) {

            const code = getPostgresErrorCode(error);

            // 唯一约束冲突
            if (code === '23505') {

                throw new TaskCheckpointAlreadyExistsError(
                    taskId
                );
            }

            // 外键约束冲突
            if (code === '23503') {

                throw new CheckpointTaskNotFoundError(
                    taskId
                );
            }

            throw error;
        }
    }


    // -------------------------------------------------
    // 4.2 Find Checkpoint By Task ID
    // -------------------------------------------------

    async findByTaskId(
        taskId: string
    ): Promise<TaskCheckpoint | null> {

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskCheckpointError(
                'taskId不能为空'
            );
        }

        const result = await this.db.query<CheckpointRow>(
            `
            SELECT
                task_id,
                completed_items,
                next_item_id,
                checkpoint_version::text AS checkpoint_version,
                saved_at

            FROM public.task_checkpoints

            WHERE task_id = $1
            `,
            [
                taskId.trim()
            ]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return mapCheckpointRow(result.rows[0]);
    }


    // -------------------------------------------------
    // 4.3 Update Checkpoint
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

        if (
            !isValidCheckpointCompletedItems(
                input.completedItems
            )
        ) {

            throw new InvalidTaskCheckpointError(
                'completedItems必须是0到2147483647之间的整数'
            );
        }

        if (
            input.nextItemId !== null &&
            !isNonEmptyString(input.nextItemId)
        ) {

            throw new InvalidTaskCheckpointError(
                'nextItemId无效'
            );
        }

        if (
            !isValidCheckpointVersion(
                input.expectedVersion
            )
        ) {

            throw new InvalidTaskCheckpointError(
                'expectedVersion必须是正安全整数'
            );
        }


        // Step 2：规范化输入

        const taskId = input.taskId.trim();

        const nextItemId =
            input.nextItemId === null
                ? null
                : input.nextItemId.trim();


        // Step 3：读取当前 Checkpoint

        const current = await this.findByTaskId(taskId);

        if (!current) {

            throw new TaskCheckpointNotFoundError(
                taskId
            );
        }


        // Step 4：检查版本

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


        // Step 5：检查进度是否倒退

        if (
            input.completedItems <
            current.completedItems
        ) {

            throw new CheckpointProgressRegressionError(
                current.completedItems,
                input.completedItems
            );
        }


        // Step 6：检查版本号溢出

        if (
            current.checkpointVersion >=
            MAX_CHECKPOINT_VERSION
        ) {

            throw new CheckpointVersionExhaustedError(
                taskId
            );
        }


        // Step 7：执行原子更新（乐观锁）

        const result = await this.db.query<CheckpointRow>(
            `
            UPDATE public.task_checkpoints

            SET
                completed_items = $3,
                next_item_id = $4,
                checkpoint_version = checkpoint_version + 1,
                saved_at = CURRENT_TIMESTAMP

            WHERE task_id = $1
              AND checkpoint_version = $2

            RETURNING
                task_id,
                completed_items,
                next_item_id,
                checkpoint_version::text AS checkpoint_version,
                saved_at
            `,
            [
                taskId,
                input.expectedVersion,
                input.completedItems,
                nextItemId
            ]
        );


        // Step 8：检查更新是否成功

        if (result.rows.length === 0) {

            // 可能有其他 Agent 抢先更新了版本
            const latest = await this.findByTaskId(taskId);

            if (!latest) {

                throw new TaskCheckpointNotFoundError(
                    taskId
                );
            }

            if (
                latest.checkpointVersion !==
                input.expectedVersion
            ) {

                throw new CheckpointVersionConflictError(
                    taskId,
                    input.expectedVersion,
                    latest.checkpointVersion
                );
            }

            throw new Error(
                'Checkpoint update failed unexpectedly'
            );
        }


        // Step 9：返回更新结果

        return mapCheckpointRow(result.rows[0]);
    }

}
