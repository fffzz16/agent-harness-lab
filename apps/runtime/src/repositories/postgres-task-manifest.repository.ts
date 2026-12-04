
/**
 * PostgreSQL Task Manifest Repository
 *
 * 负责保存和读取任务最初提交的文档清单。
 */

import type {
    QueryResultRow
} from 'pg';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import type {
    TaskManifestItem,
    CreateTaskManifestInput
} from '../domain/task-manifest.js';

import type {
    TaskManifestRepository
} from './task-manifest.repository.js';


// =====================================================
// 1. PostgreSQL Row
// =====================================================

interface TaskManifestRow extends QueryResultRow {

    task_id: string;

    item_id: string;

    item_order: number;
}


// =====================================================
// 2. 数据转换
// =====================================================

function mapManifestRow(
    row: TaskManifestRow
): TaskManifestItem {

    return {

        taskId: row.task_id,

        itemId: row.item_id,

        itemOrder: row.item_order
    };
}


// =====================================================
// 3. 输入校验
// =====================================================

function requireNonEmptyString(
    value: unknown,
    fieldName: string
): string {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new Error(
            `${fieldName}不能为空`
        );
    }

    return value.trim();
}


// =====================================================
// 4. PgTaskManifestRepository
// =====================================================

export class PgTaskManifestRepository
implements TaskManifestRepository {

    constructor(
        private readonly db: DatabaseExecutor
    ) {}


    // -------------------------------------------------
    // 4.1 创建任务文档清单
    // -------------------------------------------------

    async createForTask(
        input: CreateTaskManifestInput
    ): Promise<TaskManifestItem[]> {

        if (!input || typeof input !== 'object') {

            throw new Error('Manifest Input无效');
        }

        const taskId = requireNonEmptyString(
            input.taskId,
            'taskId'
        );

        if (
            !Array.isArray(input.itemIds) ||
            input.itemIds.length === 0
        ) {

            throw new Error(
                'itemIds必须是非空数组'
            );
        }

        if (
            input.itemIds.length > 2_147_483_648
        ) {

            throw new Error(
                'itemIds数量超出数据库INTEGER范围'
            );
        }


        // 规范化文档 ID

        const itemIds = input.itemIds.map(
            itemId => requireNonEmptyString(
                itemId,
                'itemId'
            )
        );


        // 检查重复文档

        if (
            new Set(itemIds).size !== itemIds.length
        ) {

            throw new Error(
                'Manifest不允许重复itemId'
            );
        }


        // 使用WITH ORDINALITY生成原始顺序
        // 一条SQL完成整个清单插入

        const result = await this.db.query<TaskManifestRow>(
            `
            INSERT INTO public.task_items (
                task_id,
                item_id,
                item_order
            )
            SELECT
                $1,
                manifest.item_id,
                (manifest.ordinality - 1)::INTEGER
            FROM unnest($2::TEXT[])
                WITH ORDINALITY
                AS manifest(item_id, ordinality)
            RETURNING
                task_id,
                item_id,
                item_order
            `,
            [
                taskId,
                itemIds
            ]
        );


        // RETURNING不保证行顺序
        // 因此按照item_order重新排序

        return result.rows
            .map(mapManifestRow)
            .sort(
                (a, b) => a.itemOrder - b.itemOrder
            );
    }


    // -------------------------------------------------
    // 4.2 查询任务的完整文档清单
    // -------------------------------------------------

    async listByTask(
        taskId: string
    ): Promise<TaskManifestItem[]> {

        const normalizedTaskId =
            requireNonEmptyString(
                taskId,
                'taskId'
            );


        const result = await this.db.query<TaskManifestRow>(
            `
            SELECT
                task_id,
                item_id,
                item_order
            FROM public.task_items
            WHERE task_id = $1
            ORDER BY item_order ASC
            `,
            [
                normalizedTaskId
            ]
        );


        return result.rows.map(mapManifestRow);
    }

}
