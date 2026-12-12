
import type {
    QueryResultRow
} from 'pg';

import type {
    RuntimeLeaseContext,
    RuntimeRecoveryPort,
    RuntimeRecoverySnapshot
} from '../domain/runtime.js';

import {
    assertValidFencingToken
} from '../domain/task-lease.js';

import {
    TransactionManager
} from '../db/transaction-manager.js';

import {
    PgTaskManifestRepository
} from '../repositories/postgres-task-manifest.repository.js';

import {
    RecoveryService
} from '../services/recovery.service.js';


// =====================================================
// 1. Database Row
// =====================================================

interface LeaseGuardRow extends QueryResultRow {

    lease_is_valid: boolean | null;
}


// =====================================================
// 2. Recovery Lease Error
// =====================================================

class LeaseLostDuringRecoveryError extends Error {

    constructor() {

        super(
            'Runtime Lease 在 Recovery 提交前已经失效'
        );

        this.name = 'LeaseLostDuringRecoveryError';
    }
}


// =====================================================
// 3. Input Validation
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
// 4. PostgreSQL Runtime Recovery Adapter
// =====================================================

export class PgRuntimeRecoveryAdapter
implements RuntimeRecoveryPort {

    constructor(
        private readonly transactionManager:
            TransactionManager,

        private readonly recoveryService:
            RecoveryService
    ) {}


    // -------------------------------------------------
    // 4.1 Recover Task
    // -------------------------------------------------

    async recover(
        context: RuntimeLeaseContext
    ): Promise<RuntimeRecoverySnapshot | null> {

        if (
            !context ||
            typeof context !== 'object'
        ) {

            throw new Error(
                'RuntimeLeaseContext无效'
            );
        }


        const taskId = requireNonEmptyString(
            context.taskId,
            'taskId'
        );


        const leaseOwner = requireNonEmptyString(
            context.leaseOwner,
            'leaseOwner'
        );


        assertValidFencingToken(
            context.fencingToken
        );


        // =============================================
        // Step 1：开启 PostgreSQL 事务
        // =============================================

        try {

            return await this.transactionManager.run(
                async db => {

                    // =====================================
                    // Step 2：锁定 Task 并校验 Lease
                    // =====================================

                    const leaseResult =
                        await db.query<LeaseGuardRow>(
                            `
                            SELECT

                                (
                                    lease_owner = $2

                                    AND fencing_token = $3::BIGINT

                                    AND lease_expires_at >
                                        clock_timestamp()

                                ) AS lease_is_valid

                            FROM public.tasks

                            WHERE task_id = $1

                            FOR UPDATE
                            `,
                            [
                                taskId,
                                leaseOwner,
                                context.fencingToken
                            ]
                        );


                    const leaseRow =
                        leaseResult.rows[0];


                    // =====================================
                    // Step 3：验证初始执行权
                    // =====================================

                    if (
                        !leaseRow ||
                        leaseRow.lease_is_valid !== true
                    ) {

                        return null;
                    }


                    // =====================================
                    // Step 4：在当前事务中执行 Recovery
                    // =====================================

                    const recovery =
                        await this.recoveryService
                            .recoverInTransaction(
                                db,
                                taskId
                            );


                    // =====================================
                    // Step 5：读取完整 Manifest
                    // =====================================

                    const manifestRepository =
                        new PgTaskManifestRepository(db);

                    const items =
                        await manifestRepository.listByTask(
                            taskId
                        );


                    // =====================================
                    // Step 6：最终验证 Lease
                    // =====================================

                    const finalLeaseResult =
                        await db.query<LeaseGuardRow>(
                            `
                            SELECT

                                (
                                    lease_owner = $2

                                    AND fencing_token = $3::BIGINT

                                    AND lease_expires_at >
                                        clock_timestamp()

                                ) AS lease_is_valid

                            FROM public.tasks

                            WHERE task_id = $1

                            FOR UPDATE
                            `,
                            [
                                taskId,
                                leaseOwner,
                                context.fencingToken
                            ]
                        );


                    const finalLeaseRow =
                        finalLeaseResult.rows[0];


                    // 如果 Recovery 执行期间 Lease 已失效，
                    // 必须抛出异常，使整个事务回滚。

                    if (
                        !finalLeaseRow ||
                        finalLeaseRow.lease_is_valid !== true
                    ) {

                        throw new LeaseLostDuringRecoveryError();
                    }


                    // =====================================
                    // Step 7：构建 Runtime Snapshot
                    // =====================================

                    return {

                        task: recovery.task,

                        checkpoint: recovery.checkpoint,

                        plan: recovery.plan,

                        items

                    };

                }
            );

        } catch (error) {

            // =============================================
            // Step 8：处理 Recovery 期间 Lease 丢失
            // =============================================

            // TransactionManager 已经先执行 ROLLBACK。
            // 这里仅将专用异常转换为 null。

            if (
                error instanceof LeaseLostDuringRecoveryError
            ) {

                return null;
            }


            // 其他数据库错误和业务错误继续向上抛出。

            throw error;
        }
    }
}
