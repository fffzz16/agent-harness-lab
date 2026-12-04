/**
 * PostgreSQL Schedulable Task Adapter
 *
 * 从 PostgreSQL 中发现可调度任务。
 *
 * 可调度状态：
 *
 * pending:
 *     尚未执行
 *
 * failed:
 *     上一次执行失败，可以重试
 *
 * running:
 *     上一次 Runtime 可能异常退出，
 *     需要在 Lease 过期后恢复
 *
 * 只有没有有效 Lease 的任务才会被发现。
 *
 * 注意：
 * 这里仅负责发现任务。
 * 真正的执行权仍然由 PgLeaseRepository 原子获取。
 */

import type {
    QueryResultRow
} from 'pg';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import type {
    SchedulableTaskSource
} from '../services/scheduler.service.js';


// =====================================================
// 1. Database Row
// =====================================================

interface SchedulableTaskRow
    extends QueryResultRow {

    task_id: string;
}


// =====================================================
// 2. PostgreSQL Adapter
// =====================================================

export class PgSchedulableTaskAdapter
implements SchedulableTaskSource {

    constructor(
        private readonly db: DatabaseExecutor
    ) {}


    /**
     * 查询当前可以调度的任务。
     *
     * 不在这里获取 Lease。
     *
     * 多个 Runtime 同时发现同一个任务没有关系，
     * 因为后续获取 Lease 时 PostgreSQL 会保证原子性。
     */
    async listRunnableTaskIds(
        limit: number
    ): Promise<string[]> {

        if (
            !Number.isSafeInteger(limit) ||
            limit <= 0
        ) {

            throw new Error(
                'limit 必须是正安全整数'
            );
        }


        const result =
            await this.db.query<SchedulableTaskRow>(
                `
                SELECT
                    task_id

                FROM public.tasks

                WHERE status IN (
                    'pending',
                    'failed',
                    'running'
                )

                AND (
                    lease_owner IS NULL

                    OR lease_expires_at <=
                        clock_timestamp()
                )

                ORDER BY
                    updated_at ASC,
                    task_id ASC

                LIMIT $1
                `,
                [limit]
            );


        return result.rows.map(
            row => row.task_id
        );
    }
}