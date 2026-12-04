
/**
 * PostgreSQL Lease Repository
 *
 * 使用 PostgreSQL 实现 LeaseRepository。
 */

import type {
    QueryResultRow
} from 'pg';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import {
    createFencingToken,
    validateAcquireTaskLeaseInput,
    validateRenewTaskLeaseInput,
    validateReleaseTaskLeaseInput
} from '../domain/task-lease.js';

import type {
    TaskLease,
    AcquireTaskLeaseInput,
    RenewTaskLeaseInput,
    ReleaseTaskLeaseInput
} from '../domain/task-lease.js';

import type {
    LeaseRepository
} from './lease.repository.js';


// =====================================================
// 1. PostgreSQL Row 类型
// =====================================================

interface LeaseRow extends QueryResultRow {

    task_id: string;

    lease_owner: string | null;

    lease_expires_at: Date | null;

    // PostgreSQL BIGINT 转换为 TEXT 后接收
    fencing_token: string;

    // 以下两个字段仅用于 Acquire 内部判断
    lease_is_active?: boolean;

    lease_is_available?: boolean;
}


// =====================================================
// 2. 数据转换
// =====================================================

function mapLeaseRow(
    row: LeaseRow
): TaskLease {

    if (
        row.lease_owner === null ||
        row.lease_expires_at === null
    ) {
        throw new Error(
            '数据库租约记录不完整'
        );
    }

    const token = Number(row.fencing_token);

    const fencingToken = createFencingToken(token);

    const expiresAt =
        row.lease_expires_at instanceof Date
            ? row.lease_expires_at
            : new Date(row.lease_expires_at);

    if (Number.isNaN(expiresAt.getTime())) {
        throw new Error(
            '数据库租约到期时间无效'
        );
    }

    return {

        taskId: row.task_id,

        leaseOwner: row.lease_owner,

        leaseExpiresAt: expiresAt.toISOString(),

        fencingToken
    };
}


// =====================================================
// 3. 输入规范化
// =====================================================

function normalizeTaskId(
    taskId: string
): string {

    return taskId.trim();
}


function normalizeLeaseOwner(
    leaseOwner: string
): string {

    return leaseOwner.trim();
}


// =====================================================
// 4. PgLeaseRepository
// =====================================================

export class PgLeaseRepository implements LeaseRepository {

    constructor(
        private readonly db: DatabaseExecutor
    ) {}


    // -------------------------------------------------
    // 4.1 获取任务租约
    // -------------------------------------------------

    async acquire(
        input: AcquireTaskLeaseInput
    ): Promise<TaskLease | null> {

        validateAcquireTaskLeaseInput(input);

        const taskId = normalizeTaskId(input.taskId);

        const leaseOwner = normalizeLeaseOwner(
            input.leaseOwner
        );

        // 1. 尝试原子获取租约
        //
        // 只有租约不存在或已经过期时，
        // 才允许获取新的执行权。
        //
        // 每次产生新的租约所有权，
        // fencing_token 自动递增。

        const acquired = await this.db.query<LeaseRow>(
            `
            UPDATE public.tasks
            SET
                lease_owner = $2,

                lease_expires_at =
                    clock_timestamp()
                    + ($3::bigint * INTERVAL '1 millisecond'),

                fencing_token = fencing_token + 1

            WHERE task_id = $1

              AND (
                    lease_owner IS NULL
                    OR lease_expires_at <= clock_timestamp()
              )

              AND fencing_token < $4::bigint

            RETURNING
                task_id,
                lease_owner,
                lease_expires_at,
                fencing_token::text AS fencing_token
            `,
            [
                taskId,
                leaseOwner,
                input.leaseDurationMs,
                Number.MAX_SAFE_INTEGER
            ]
        );

        // 2. 获取成功
        if (acquired.rows.length > 0) {

            return mapLeaseRow(
                acquired.rows[0]
            );
        }


        // 3. 获取失败时，检查当前租约
        //
        // 如果当前 Runtime 已经持有有效租约，
        // 直接返回原租约，不递增 Token。

        const current = await this.db.query<LeaseRow>(
            `
            SELECT
                task_id,
                lease_owner,
                lease_expires_at,
                fencing_token::text AS fencing_token,

                (
                    lease_expires_at > clock_timestamp()
                ) AS lease_is_active,

                (
                    lease_owner IS NULL
                    OR lease_expires_at <= clock_timestamp()
                ) AS lease_is_available

            FROM public.tasks

            WHERE task_id = $1
            `,
            [
                taskId
            ]
        );

        const row = current.rows[0];

        // 任务不存在
        if (!row) {
            return null;
        }

        // 当前 Runtime 已经持有有效租约
        if (
            row.lease_owner === leaseOwner &&
            row.lease_is_active === true
        ) {

            return mapLeaseRow(row);
        }

        // Fencing Token 已经达到最大安全整数，
        // 无法再产生新的执行权版本。
        if (
            row.lease_is_available === true &&
            Number(row.fencing_token) >= Number.MAX_SAFE_INTEGER
        ) {

            throw new Error(
                'Fencing Token 已达到最大安全整数，无法获取新的租约'
            );
        }

        // 其他 Runtime 持有有效租约
        return null;
    }


    // -------------------------------------------------
    // 4.2 根据任务 ID 查询租约
    // -------------------------------------------------

    async findByTaskId(
        taskId: string
    ): Promise<TaskLease | null> {

        if (
            typeof taskId !== 'string' ||
            taskId.trim().length === 0
        ) {
            throw new Error(
                'taskId不能为空'
            );
        }

        const result = await this.db.query<LeaseRow>(
            `
            SELECT
                task_id,
                lease_owner,
                lease_expires_at,
                fencing_token::text AS fencing_token

            FROM public.tasks

            WHERE task_id = $1
            `,
            [
                normalizeTaskId(taskId)
            ]
        );

        const row = result.rows[0];

        if (!row) {
            return null;
        }

        // 没有租约
        if (
            row.lease_owner === null ||
            row.lease_expires_at === null
        ) {
            return null;
        }

        // 即使已经过期，也返回数据库中的租约记录
        return mapLeaseRow(row);
    }


    // -------------------------------------------------
    // 4.3 续期任务租约
    // -------------------------------------------------

    async renew(
        input: RenewTaskLeaseInput
    ): Promise<TaskLease | null> {

        validateRenewTaskLeaseInput(input);

        const taskId = normalizeTaskId(input.taskId);

        const leaseOwner = normalizeLeaseOwner(
            input.leaseOwner
        );

        const result = await this.db.query<LeaseRow>(
            `
            UPDATE public.tasks

            SET
                lease_expires_at =
                    clock_timestamp()
                    + ($4::bigint * INTERVAL '1 millisecond')

            WHERE task_id = $1

              AND lease_owner = $2

              AND fencing_token = $3::bigint

              AND lease_expires_at > clock_timestamp()

            RETURNING
                task_id,
                lease_owner,
                lease_expires_at,
                fencing_token::text AS fencing_token
            `,
            [
                taskId,
                leaseOwner,
                input.expectedFencingToken,
                input.leaseDurationMs
            ]
        );

        const row = result.rows[0];

        if (!row) {
            return null;
        }

        return mapLeaseRow(row);
    }


    // -------------------------------------------------
    // 4.4 释放任务租约
    // -------------------------------------------------

    async release(
        input: ReleaseTaskLeaseInput
    ): Promise<boolean> {

        validateReleaseTaskLeaseInput(input);

        const taskId = normalizeTaskId(input.taskId);

        const leaseOwner = normalizeLeaseOwner(
            input.leaseOwner
        );

        const result = await this.db.query(
            `
            UPDATE public.tasks

            SET
                lease_owner = NULL,
                lease_expires_at = NULL

            WHERE task_id = $1

              AND lease_owner = $2

              AND fencing_token = $3::bigint
            `,
            [
                taskId,
                leaseOwner,
                input.expectedFencingToken
            ]
        );

        return (result.rowCount ?? 0) > 0;
    }

}
