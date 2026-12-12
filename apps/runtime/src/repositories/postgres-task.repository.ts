
/**
 * PostgreSQL Task Repository
 *
 * 使用 PostgreSQL 实现 TaskRepository。
 */

import type {
    QueryResultRow
} from 'pg';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import type {
    Task,
    TaskStatus,
    CreateTaskInput,
    UpdateTaskInput,
} from '../domain/task.js';

import type {
    TaskRepository
} from './task.repository.js';

import {
    TaskAlreadyExistsError,
    TaskProgressRegressionError
} from '../errors/task.errors.js';

import {
    isValidCompletedItems,
    MAX_COMPLETED_ITEMS
} from '../domain/task-progress.js';

// =====================================================
// 1. PostgreSQL Row 类型 TaskRow 继承 QueryResultRow
// =====================================================

interface TaskRow extends QueryResultRow {

    task_id: string;

    status: TaskStatus;

    completed_items: number;

    current_item_id: string | null;

    updated_at: Date;
}

interface TaskProgressRow extends QueryResultRow {
    completed_items: number;
}

// =====================================================
// 2. 数据转换
// =====================================================

function mapTaskRow(row: TaskRow): Task {

    return {

        taskId: row.task_id,

        status: row.status,

        completedItems: row.completed_items,

        currentItemId: row.current_item_id,

        updatedAt: row.updated_at.toISOString()
    };
}


// =====================================================
// 3. 输入校验
// =====================================================

function requireNonEmptyString(
    value: string,
    fieldName: string
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {
        throw new Error(`${fieldName}不能为空`);
    }

    return value.trim();
}


// =====================================================
// 4. PostgreSQL 错误码判断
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


// =====================================================
// 5. PgTaskRepository
// =====================================================

export class PgTaskRepository implements TaskRepository {

    constructor(
        private readonly db: DatabaseExecutor
    ) {}


    // -------------------------------------------------
    // 5.1 创建任务
    // -------------------------------------------------

    async create(
        input: CreateTaskInput
    ): Promise<Task> {

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        const currentItemId = requireNonEmptyString(
            input.currentItemId,
            'currentItemId'
        );

        try {
            // RETURNING 直接返回插入后的记录。
            // VALUES ($1, $2) 参数化查询, 防止 SQL 注入,后面的[taskId, currentItemId]按顺序替换掉 SQL 语句里的 $1 和 $2
            const result = await this.db.query<TaskRow>(
                `
                INSERT INTO tasks (
                    task_id,
                    current_item_id
                )
                VALUES ($1, $2)
                RETURNING *
                `,
                [
                    taskId,
                    currentItemId
                ]
            );

            return mapTaskRow(result.rows[0]);

        } catch (error) {

            if (hasPostgresErrorCode(error, '23505')) {

                throw new TaskAlreadyExistsError(taskId);
            }

            throw error;
        }
    }


    // -------------------------------------------------
    // 5.2 根据 taskId 查询任务
    // -------------------------------------------------

    async findById(
        taskId: string
    ): Promise<Task | null> {

        const normalizedTaskId = requireNonEmptyString(
            taskId,
            'taskId'
        );

        const result = await this.db.query<TaskRow>(
            `
            SELECT *
            FROM tasks
            WHERE task_id = $1
            `,
            [
                normalizedTaskId
            ]
        );

        const row = result.rows[0];

        if (!row) {
            return null;
        }

        return mapTaskRow(row);
    }


    // -------------------------------------------------
    // 5.3 更新任务
    // -------------------------------------------------

    async update(
        input: UpdateTaskInput
    ): Promise<Task | null> {

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        // Step 1：进度校验

        if (!isValidCompletedItems(input.completedItems)) {

            throw new Error(
                `completedItems必须是0到${MAX_COMPLETED_ITEMS}之间的整数`
            );
        }


        // Step 2：当前文档校验

        if (
            input.currentItemId !== null &&
            (
                typeof input.currentItemId !== 'string' ||
                input.currentItemId.trim().length === 0
            )
        ) {

            throw new Error('currentItemId无效');
        }


        const currentItemId =
            input.currentItemId === null
                ? null
                : input.currentItemId.trim();


        // Step 3：原子更新
        // 只有新进度大于等于数据库现有进度时才允许更新。

        const result = await this.db.query<TaskRow>(
            `
        UPDATE public.tasks

        SET
            status = $2,
            completed_items = $3,
            current_item_id = $4,
            updated_at = CURRENT_TIMESTAMP

        WHERE task_id = $1
          AND completed_items <= $3

        RETURNING *
        `,
            [
                taskId,
                input.status,
                input.completedItems,
                currentItemId
            ]
        );

        const row = result.rows[0];

        if (row) {

            return mapTaskRow(row);
        }


        // Step 4：更新失败后，判断任务是否存在。

        const current = await this.db.query<TaskProgressRow>(
            `
        SELECT completed_items

        FROM public.tasks

        WHERE task_id = $1
        `,
            [taskId]
        );

        const currentRow = current.rows[0];


        // 任务不存在。

        if (!currentRow) {

            return null;
        }


        // Step 5：判断是否发生进度倒退。

        if (
            currentRow.completed_items >
            input.completedItems
        ) {

            throw new TaskProgressRegressionError(
                taskId,
                currentRow.completed_items,
                input.completedItems
            );
        }


        // 任务存在，但更新未生效。

        throw new Error(
            `Task更新失败：${taskId}`
        );
    }

    // -------------------------------------------------
    // 5.3 查询并锁定任务
    // -------------------------------------------------

    async findByIdForUpdate(
        taskId: string
    ): Promise<Task | null> {

        const normalizedTaskId = requireNonEmptyString(
            taskId,
            'taskId'
        );

        const result = await this.db.query<TaskRow>(
            `
            SELECT *
            FROM public.tasks
            WHERE task_id = $1
            FOR UPDATE
            `,
            [
                normalizedTaskId
            ]
        );

        const row = result.rows[0];

        if (!row) {
            return null;
        }

        return mapTaskRow(row);
    }

    // -------------------------------------------------
    // 5.4 删除任务
    // -------------------------------------------------

    async delete(
        taskId: string
    ): Promise<boolean> {

        const normalizedTaskId = requireNonEmptyString(
            taskId,
            'taskId'
        );

        const result = await this.db.query(
            `
            DELETE FROM tasks
            WHERE task_id = $1
            `,
            [
                normalizedTaskId
            ]
        );

        return (result.rowCount ?? 0) > 0;
    }
}
