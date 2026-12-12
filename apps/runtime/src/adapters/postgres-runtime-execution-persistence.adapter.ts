
/**
 * PostgreSQL Runtime Execution Persistence Adapter
 *
 * 职责：
 * 1. 实现 RuntimeExecutionPersistence 契约
 * 2. 验证 Runtime Lease
 * 3. 验证 Fencing Token
 * 4. 验证 Checkpoint Version
 * 5. 原子提交 Result、Checkpoint 和 Task
 *
 * 设计原则：
 * - Runtime Domain 不依赖 PostgreSQL
 * - Adapter 负责数据库实现
 * - 所有写操作必须处于同一个 PostgreSQL 事务
 * - 任何执行权丢失都不能继续写入
 */

import type {
    QueryResultRow
} from 'pg';

import {
    assertValidFencingToken
} from '../domain/task-lease.js';

import type {
    CommitCompletedItemInput,
    CommitFailedItemInput,
    RuntimeExecutionPersistence,
    RuntimeCommitResult,
    RuntimeLeaseContext
} from '../domain/runtime.js';

import {
    TransactionManager
} from '../db/transaction-manager.js';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

import {
    PgResultRepository
} from '../repositories/postgres-result.repository.js';

import {
    TaskItemResultAlreadyCompletedError
} from '../errors/result.errors.js';

import {
    CheckpointVersionExhaustedError
} from '../errors/checkpoint.errors.js';

import {
    isValidCompletedItems,
    MAX_COMPLETED_ITEMS
} from '../domain/task-progress.js';

import {
    MAX_CHECKPOINT_VERSION
} from '../domain/task-checkpoint.js';

// =====================================================
// 1. Database Row Types
// =====================================================

/**
 * Task Lease 校验结果
 */
interface LeaseGuardRow extends QueryResultRow {

    task_id: string;

    lease_is_valid: boolean | null;
}


/**
 * Checkpoint 数据库记录
 *
 * PostgreSQL BIGINT 通过 ::text 返回字符串，
 * 避免 JavaScript Number 精度问题。
 */
interface CheckpointGuardRow extends QueryResultRow {

    completed_items: number;

    next_item_id: string | null;

    checkpoint_version: string;
}


// =====================================================
// 2. Internal Types
// =====================================================

interface NormalizedLeaseContext {

    taskId: string;

    leaseOwner: string;

    fencingToken: number;
}


interface CheckpointSnapshot {

    completedItems: number;

    nextItemId: string | null;

    checkpointVersion: number;
}


/**
 * 在事务写入过程中发现 Lease 已经失效时，
 * 通过异常触发完整事务回滚。
 *
 * 在事务外部再转换为 lease_lost。
 */
class LeaseLostBeforeCommitError extends Error {

    constructor() {

        super('Runtime Lease 在提交前已经失效');

        this.name = 'LeaseLostBeforeCommitError';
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

function assertValidCompletedItems(
    value: unknown
): void {

    if (!isValidCompletedItems(value)) {

        throw new Error(
            `completedItems必须是0到${MAX_COMPLETED_ITEMS}之间的整数`
        );
    }
}


function assertPositiveSafeInteger(
    value: unknown,
    fieldName: string
): void {

    if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value <= 0
    ) {

        throw new Error(
            `${fieldName}必须是正安全整数`
        );
    }
}


// =====================================================
// 4. Runtime Context Normalization
// =====================================================

/**
 * 统一验证 Runtime 的执行权身份。
 */
function normalizeLeaseContext(
    input: RuntimeLeaseContext
): NormalizedLeaseContext {

    if (
        !input ||
        typeof input !== 'object'
    ) {

        throw new Error(
            'RuntimeLeaseContext 无效'
        );
    }

    const taskId = requireNonEmptyString(
        input.taskId,
        'taskId'
    );

    const leaseOwner = requireNonEmptyString(
        input.leaseOwner,
        'leaseOwner'
    );

    assertValidFencingToken(
        input.fencingToken
    );

    return {

        taskId,

        leaseOwner,

        fencingToken: input.fencingToken
    };
}


// =====================================================
// 5. Checkpoint Loading
// =====================================================

/**
 * 在当前事务中锁定 Checkpoint。
 *
 * FOR UPDATE 保证其他事务不能同时修改
 * 当前任务的 Checkpoint。
 */
async function loadCheckpointForUpdate(
    db: DatabaseExecutor,
    taskId: string
): Promise<CheckpointSnapshot> {

    const result = await db.query<CheckpointGuardRow>(
        `
        SELECT
            completed_items,
            next_item_id,
            checkpoint_version::text AS checkpoint_version

        FROM public.task_checkpoints

        WHERE task_id = $1

        FOR UPDATE
        `,
        [
            taskId
        ]
    );

    const row = result.rows[0];

    if (!row) {

        throw new Error(
            `Task Checkpoint 不存在：${taskId}`
        );
    }

    const checkpointVersion = Number(
        row.checkpoint_version
    );

    if (
        !Number.isSafeInteger(checkpointVersion) ||
        checkpointVersion < 1
    ) {

        throw new Error(
            '数据库 Checkpoint Version 无效'
        );
    }

    assertValidCompletedItems(
        row.completed_items
    );

    return {

        completedItems: row.completed_items,

        nextItemId: row.next_item_id,

        checkpointVersion
    };
}


// =====================================================
// 6. Lease Guard
// =====================================================

/**
 * 锁定 Task，并验证当前 Runtime 是否仍然拥有执行权。
 *
 * 必须同时满足：
 *
 * 1. taskId 匹配
 * 2. leaseOwner 匹配
 * 3. fencingToken 匹配
 * 4. Lease 尚未过期
 */
async function lockAndValidateLease(
    db: DatabaseExecutor,
    context: NormalizedLeaseContext
): Promise<boolean> {

    const result = await db.query<LeaseGuardRow>(
        `
        SELECT
            task_id,

            (
                lease_owner = $2

                AND fencing_token = $3::BIGINT

                AND lease_expires_at > clock_timestamp()

            ) AS lease_is_valid

        FROM public.tasks

        WHERE task_id = $1

        FOR UPDATE
        `,
        [
            context.taskId,
            context.leaseOwner,
            context.fencingToken
        ]
    );

    const row = result.rows[0];

    return (
        row !== undefined &&
        row.lease_is_valid === true
    );
}


// =====================================================
// 7. Checkpoint Validation
// =====================================================

/**
 * 检查客户端使用的 Checkpoint Version。
 */
function assertExpectedCheckpointVersion(
    checkpoint: CheckpointSnapshot,
    expectedVersion: number
): boolean {

    return (
        checkpoint.checkpointVersion ===
        expectedVersion
    );
}


/**
 * 验证当前提交的任务项是否确实是
 * Checkpoint 指向的下一个任务项。
 */
function assertCurrentItem(
    checkpoint: CheckpointSnapshot,
    itemId: string
): void {

    if (
        checkpoint.nextItemId !== itemId
    ) {

        throw new Error(
            '当前 itemId 与 Checkpoint 的 nextItemId 不匹配'
        );
    }
}


// =====================================================
// 8. Save Result
// =====================================================

/**
 * 保存任务项执行结果。
 *
 * 使用 ON CONFLICT：
 *
 * - 首次执行：INSERT
 * - 之前失败、现在重试成功：UPDATE
 * - 重复失败：UPDATE
 */
async function saveResult(
    db: DatabaseExecutor,
    input: {
        taskId: string;
        itemId: string;
        result: string;
        status: 'completed' | 'failed';
    }
): Promise<void> {

    // 使用当前事务的 DatabaseExecutor
    const repository = new PgResultRepository(db);

    const outcome = await repository.saveOrRetry(input);

    // 如果原结果已经完成，禁止继续提交事务。
    if (outcome.status === 'already_completed') {

        throw new TaskItemResultAlreadyCompletedError(
            input.taskId,
            input.itemId
        );
    }
}


// =====================================================
// 9. PgRuntimeExecutionPersistenceAdapter
// =====================================================

export class PgRuntimeExecutionPersistenceAdapter
implements RuntimeExecutionPersistence {

    constructor(
        private readonly transactionManager:
            TransactionManager
    ) {}


    // -------------------------------------------------
    // 9.1 Commit Completed Item
    // -------------------------------------------------

    /**
     * 成功提交一个任务项。
     *
    * 事务执行顺序：
     *
     * 1. 锁定 Task
     * 2. 验证 Lease
     * 3. 锁定 Checkpoint
     * 4. 验证 Checkpoint Version
     * 5. 验证当前任务项和进度
     * 6. 检查 Checkpoint Version 是否耗尽
     * 7. 更新 Checkpoint
     * 8. 保存 Result
     * 9. 更新 Task
     * 10. COMMIT
     *
     * 任意数据库写入失败都会回滚。
     */

    async commitCompletedItem(
        input: CommitCompletedItemInput
    ): Promise<RuntimeCommitResult> {

        const context = normalizeLeaseContext(
            input
        );

        const itemId = requireNonEmptyString(
            input.itemId,
            'itemId'
        );

        const resultText = requireNonEmptyString(
            input.result,
            'result'
        );

        assertPositiveSafeInteger(
            input.expectedCheckpointVersion,
            'expectedCheckpointVersion'
        );

        assertValidCompletedItems(
            input.completedItems
        );

        const nextItemId =
            input.nextItemId === null
                ? null
                : requireNonEmptyString(
                    input.nextItemId,
                    'nextItemId'
                );

        if (nextItemId === itemId) {

            throw new Error(
                'nextItemId 不能与当前 itemId 相同'
            );
        }

        try {

            return await this.transactionManager.run(
                async db => {

                    // Step 1：锁定 Task 并验证 Lease

                    const leaseValid =
                        await lockAndValidateLease(
                            db,
                            context
                        );

                    if (!leaseValid) {

                        return {
                            status: 'lease_lost'
                        };
                    }


                    // Step 2：锁定 Checkpoint

                    const checkpoint =
                        await loadCheckpointForUpdate(
                            db,
                            context.taskId
                        );


                    // Step 3：验证 Checkpoint Version

                    if (
                        !assertExpectedCheckpointVersion(
                            checkpoint,
                            input.expectedCheckpointVersion
                        )
                    ) {

                        return {
                            status: 'checkpoint_conflict'
                        };
                    }


                    // Step 4：验证当前任务项和进度

                    assertCurrentItem(
                        checkpoint,
                        itemId
                    );

                    if (
                        input.completedItems !==
                        checkpoint.completedItems + 1
                    ) {

                        throw new Error(
                            'completedItems 必须比当前 Checkpoint 增加 1'
                        );
                    }


                    // Step 5：检查 Checkpoint Version 是否耗尽

                    if (
                        checkpoint.checkpointVersion >=
                        MAX_CHECKPOINT_VERSION
                    ) {

                        throw new CheckpointVersionExhaustedError(
                            context.taskId
                        );
                    }


                    // Step 6：更新 Checkpoint

                    const checkpointUpdate =
                        await db.query(
                            `
                        UPDATE public.task_checkpoints

                        SET
                            completed_items = $3,

                            next_item_id = $4,

                            checkpoint_version =
                                checkpoint_version + 1,

                            saved_at = clock_timestamp()

                        WHERE task_id = $1

                          AND checkpoint_version = $2::BIGINT

                        RETURNING task_id
                        `,
                            [
                                context.taskId,
                                input.expectedCheckpointVersion,
                                input.completedItems,
                                nextItemId
                            ]
                        );

                    if (
                        checkpointUpdate.rows.length !== 1
                    ) {

                        return {
                            status: 'checkpoint_conflict'
                        };
                    }


                    // Step 7：保存已完成 Result

                    await saveResult(
                        db,
                        {
                            taskId: context.taskId,
                            itemId,
                            result: resultText,
                            status: 'completed'
                        }
                    );


                    // Step 8：更新 Task

                    const taskUpdate =
                        await db.query(
                            `
                        UPDATE public.tasks

                        SET
                            status = CASE

                                WHEN $3::TEXT IS NULL
                                    THEN 'completed'

                                ELSE 'running'

                            END,

                            completed_items = $2,

                            current_item_id = $3,

                            updated_at = clock_timestamp()

                        WHERE task_id = $1

                          AND lease_owner = $4

                          AND fencing_token = $5::BIGINT

                          AND lease_expires_at >
                              clock_timestamp()

                        RETURNING task_id
                        `,
                            [
                                context.taskId,
                                input.completedItems,
                                nextItemId,
                                context.leaseOwner,
                                context.fencingToken
                            ]
                        );

                    if (
                        taskUpdate.rows.length !== 1
                    ) {

                        throw new LeaseLostBeforeCommitError();
                    }


                    // Step 9：TransactionManager 自动 COMMIT

                    return {
                        status: 'committed'
                    };
                }
            );

        } catch (error) {

            if (
                error instanceof LeaseLostBeforeCommitError
            ) {

                return {
                    status: 'lease_lost'
                };
            }

            throw error;
        }
    }


    // -------------------------------------------------
    // 9.2 Commit Failed Item
    // -------------------------------------------------

    /**
     * 提交一个失败的任务项。
     *
     * 事务执行顺序：
     *
     * 1. 锁定 Task
     * 2. 验证 Lease
     * 3. 锁定 Checkpoint
     * 4. 验证 Checkpoint Version
     * 5. 保存失败 Result
     * 6. 更新 Task 为 failed
     * 7. 保持 Checkpoint 不变
     *
     * 失败任务可以通过 Recovery 重新执行。
     */
    async commitFailedItem(
        input: CommitFailedItemInput
    ): Promise<RuntimeCommitResult> {

        const context = normalizeLeaseContext(
            input
        );

        const itemId = requireNonEmptyString(
            input.itemId,
            'itemId'
        );

        const errorMessage = requireNonEmptyString(
            input.errorMessage,
            'errorMessage'
        );

        assertPositiveSafeInteger(
            input.expectedCheckpointVersion,
            'expectedCheckpointVersion'
        );

        assertValidCompletedItems(
            input.completedItems
        );

        try {

            return await this.transactionManager.run(
                async db => {

                    // Step 1：验证执行权

                    const leaseValid =
                        await lockAndValidateLease(
                            db,
                            context
                        );

                    if (!leaseValid) {

                        return {
                            status: 'lease_lost'
                        };
                    }


                    // Step 2：锁定 Checkpoint

                    const checkpoint =
                        await loadCheckpointForUpdate(
                            db,
                            context.taskId
                        );


                    // Step 3：验证版本

                    if (
                        !assertExpectedCheckpointVersion(
                            checkpoint,
                            input.expectedCheckpointVersion
                        )
                    ) {

                        return {
                            status: 'checkpoint_conflict'
                        };
                    }


                    // Step 4：验证任务项和进度

                    assertCurrentItem(
                        checkpoint,
                        itemId
                    );

                    if (
                        input.completedItems !==
                        checkpoint.completedItems
                    ) {

                        throw new Error(
                            '失败任务的 completedItems 必须保持不变'
                        );
                    }


                    // Step 5：保存失败结果

                    await saveResult(
                        db,
                        {
                            taskId: context.taskId,
                            itemId,
                            result: errorMessage,
                            status: 'failed'
                        }
                    );


                    // Step 6：更新 Task

                    const taskUpdate =
                        await db.query(
                            `
                            UPDATE public.tasks

                            SET
                                status = 'failed',

                                completed_items = $2,

                                current_item_id = $3,

                                updated_at = clock_timestamp()

                            WHERE task_id = $1

                              AND lease_owner = $4

                              AND fencing_token = $5::BIGINT

                              AND lease_expires_at >
                                  clock_timestamp()

                            RETURNING task_id
                            `,
                            [
                                context.taskId,
                                input.completedItems,
                                itemId,
                                context.leaseOwner,
                                context.fencingToken
                            ]
                        );

                    if (
                        taskUpdate.rows.length !== 1
                    ) {

                        throw new LeaseLostBeforeCommitError();
                    }


                    // Step 7：Checkpoint 不做任何更新

                    return {
                        status: 'committed'
                    };
                }
            );

        } catch (error) {

            if (
                error instanceof LeaseLostBeforeCommitError
            ) {

                return {
                    status: 'lease_lost'
                };
            }

            throw error;
        }
    }
}
