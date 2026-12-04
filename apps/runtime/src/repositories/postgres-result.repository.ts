
import type {
    QueryResultRow
} from 'pg';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import type {
    TaskItemResult,
    TaskItemResultStatus,
    CreateTaskItemResultInput,
    UpdateTaskItemResultInput
} from '../domain/task-item-result.js';

import type {
    ResultRepository
} from './result.repository.js';

import {
    TaskItemResultAlreadyExistsError,
    ResultTaskNotFoundError,
    InvalidTaskItemResultError
} from '../errors/result.errors.js';


// =====================================================
// 1. Database Row
// =====================================================

interface ResultRow extends QueryResultRow {

    task_id: string;

    item_id: string;

    result: string;

    status: TaskItemResultStatus;

    produced_at: Date;
}


// =====================================================
// 2. Row Mapping
// =====================================================

function mapResultRow(
    row: ResultRow
): TaskItemResult {

    return {

        taskId: row.task_id,

        itemId: row.item_id,

        result: row.result,

        status: row.status,

        producedAt: row.produced_at.toISOString()
    };
}


// =====================================================
// 3. Input Validation
// =====================================================

// 校验并规范化 ID
function requireNonEmptyString(
    value: string,
    fieldName: string
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new InvalidTaskItemResultError(
            `${fieldName}不能为空`
        );
    }

    return value.trim();
}


// 校验结果内容，但不改变原始内容
function requireValidResult(
    value: string
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new InvalidTaskItemResultError(
            'result不能为空'
        );
    }

    return value;
}


// 校验结果状态
function requireValidStatus(
    value: unknown
): TaskItemResultStatus {

    if (
        value !== 'completed' &&
        value !== 'failed'
    ) {

        throw new InvalidTaskItemResultError(
            'status必须是completed或failed'
        );
    }

    return value;
}


// =====================================================
// 4. PostgreSQL Error Handling
// =====================================================

function hasPostgresErrorCode(
    error: unknown,
    code: string
): boolean {

    return (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === code
    );
}


// 转换数据库写入异常
function handleDatabaseWriteError(
    error: unknown,
    taskId: string,
    itemId: string
): never {

    // 23505: Unique Violation
    if (hasPostgresErrorCode(error, '23505')) {

        throw new TaskItemResultAlreadyExistsError(
            taskId,
            itemId
        );
    }

    // 23503: Foreign Key Violation
    if (hasPostgresErrorCode(error, '23503')) {

        throw new ResultTaskNotFoundError(
            taskId
        );
    }

    // 23514: Check Violation
    if (hasPostgresErrorCode(error, '23514')) {

        throw new InvalidTaskItemResultError(
            `Task item result violates database constraint: ${taskId}/${itemId}`
        );
    }

    // 其他数据库异常继续向上传递
    throw error;
}


// =====================================================
// 5. PgResultRepository
// =====================================================

export class PgResultRepository implements ResultRepository {

    constructor(
        private readonly db: DatabaseExecutor
    ) {}


    // -------------------------------------------------
    // 5.1 Create
    // -------------------------------------------------

    async create(
        input: CreateTaskItemResultInput
    ): Promise<TaskItemResult> {

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        const itemId = requireNonEmptyString(
            input.itemId,
            'itemId'
        );

        const resultText = requireValidResult(
            input.result
        );

        const status = requireValidStatus(
            input.status
        );

        try {

            const queryResult = await this.db.query<ResultRow>(
                `
                INSERT INTO public.task_item_results (
                    task_id,
                    item_id,
                    result,
                    status
                )
                VALUES ($1, $2, $3, $4)
                RETURNING *
                `,
                [
                    taskId,
                    itemId,
                    resultText,
                    status
                ]
            );

            const row = queryResult.rows[0];

            if (!row) {

                throw new Error(
                    'Failed to create task item result'
                );
            }

            return mapResultRow(row);

        } catch (error) {

            handleDatabaseWriteError(
                error,
                taskId,
                itemId
            );
        }
    }


    // -------------------------------------------------
    // 5.2 Find By Task And Item
    // -------------------------------------------------

    async findByTaskAndItem(
        taskId: string,
        itemId: string
    ): Promise<TaskItemResult | null> {

        const normalizedTaskId = requireNonEmptyString(
            taskId,
            'taskId'
        );

        const normalizedItemId = requireNonEmptyString(
            itemId,
            'itemId'
        );

        const queryResult = await this.db.query<ResultRow>(
            `
            SELECT *
            FROM public.task_item_results
            WHERE task_id = $1
              AND item_id = $2
            `,
            [
                normalizedTaskId,
                normalizedItemId
            ]
        );

        const row = queryResult.rows[0];

        if (!row) {

            return null;
        }

        return mapResultRow(row);
    }


    // -------------------------------------------------
    // 5.3 Update
    // -------------------------------------------------

    async update(
        input: UpdateTaskItemResultInput
    ): Promise<TaskItemResult | null> {

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        const itemId = requireNonEmptyString(
            input.itemId,
            'itemId'
        );

        const resultText = requireValidResult(
            input.result
        );

        const status = requireValidStatus(
            input.status
        );

        try {

            const queryResult = await this.db.query<ResultRow>(
                `
                UPDATE public.task_item_results
                SET
                    result = $3,
                    status = $4,
                    produced_at = CURRENT_TIMESTAMP
                WHERE task_id = $1
                  AND item_id = $2
                RETURNING *
                `,
                [
                    taskId,
                    itemId,
                    resultText,
                    status
                ]
            );

            const row = queryResult.rows[0];

            if (!row) {

                return null;
            }

            return mapResultRow(row);

        } catch (error) {

            handleDatabaseWriteError(
                error,
                taskId,
                itemId
            );
        }
    }


    // -------------------------------------------------
    // 5.4 List By Task
    // -------------------------------------------------

    async listByTask(
        taskId: string
    ): Promise<TaskItemResult[]> {

        const normalizedTaskId = requireNonEmptyString(
            taskId,
            'taskId'
        );

        const queryResult = await this.db.query<ResultRow>(
            `
            SELECT *
            FROM public.task_item_results
            WHERE task_id = $1
            ORDER BY produced_at ASC, item_id ASC
            `,
            [
                normalizedTaskId
            ]
        );

        return queryResult.rows.map(
            row => mapResultRow(row)
        );
    }

}
