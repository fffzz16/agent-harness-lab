
/**
 * Runtime Domain
 *
 * 定义 Runtime 执行任务所需要的领域模型、
 * 输入输出契约，以及执行过程中的持久化边界。
 *
 * Runtime 不直接依赖 PostgreSQL 或 MCP SDK。
 */

import type {
    FencingToken
} from './task-lease.js';

import type {
    Task
} from './task.js';

import type {
    TaskCheckpoint
} from './task-checkpoint.js';

import type {
    TaskManifestItem
} from './task-manifest.js';

import type {
    RecoveryPlan
} from './recovery-plan.js';


// =====================================================
// 1. Runtime Execution Phase
// =====================================================

/**
 * Runtime 当前执行阶段
 *
 * acquiring_lease:
 *     正在获取任务执行权
 *
 * recovering:
 *     正在恢复任务状态
 *
 * processing:
 *     正在处理任务项
 *
 * committing:
 *     正在保存执行结果
 */
export type RuntimeExecutionPhase =
    | 'acquiring_lease'
    | 'recovering'
    | 'processing'
    | 'committing';


// =====================================================
// 2. Runtime Execution Status
// =====================================================

/**
 * Runtime 最终执行状态
 */
export type RuntimeExecutionStatus =
    | 'completed'
    | 'failed'
    | 'lease_lost'
    | 'lease_unavailable'
    | 'cancelled'
    | 'timed_out';

// =====================================================
// 3. Runtime Execution Input
// =====================================================

/**
 * 启动 Runtime 执行所需要的参数
 */
export interface RuntimeExecutionInput {

    // 需要执行的任务
    taskId: string;

    // 当前 Runtime 的唯一标识
    leaseOwner: string;

    // 租约持续时间（毫秒）
    leaseDurationMs: number;

    // 心跳间隔（毫秒）
    heartbeatIntervalMs: number;

    // 外部取消信号
    signal?: AbortSignal;

    // 整个 Runtime 执行的最大持续时间
    timeoutMs?: number;
}


// =====================================================
// 4. Runtime Lease Context
// =====================================================

/**
 * 当前 Runtime 的执行权上下文
 *
 * 后续所有受保护的数据库操作，
 * 都必须携带这三个身份信息。
 */
export interface RuntimeLeaseContext {

    taskId: string;

    leaseOwner: string;

    fencingToken: FencingToken;
}


// =====================================================
// 5. Runtime Recovery Snapshot
// =====================================================

/**
 * Runtime 恢复任务时需要的数据快照
 *
 * items 必须按照 Manifest 原始顺序排列。
 */
export interface RuntimeRecoverySnapshot {

    // 当前任务
    task: Task;

    // 当前 Checkpoint
    checkpoint: TaskCheckpoint;

    // 恢复计划
    plan: RecoveryPlan;

    // 完整任务清单
    items: readonly TaskManifestItem[];
}


// =====================================================
// 6. Runtime Commit Result
// =====================================================

/**
 * 数据持久化操作的结果
 *
 * committed:
 *     当前请求成功完成持久化
 *
 * already_committed:
 *     相同任务项及相同结果已经持久化
 *     本次请求不再执行写入
 *
 * lease_lost:
 *     当前 Runtime 已经失去执行权
 *
 * checkpoint_conflict:
 *     Checkpoint 版本发生冲突
 */
export type RuntimeCommitResult =
    | {
        status: 'committed';
    }
    | {
        status: 'already_committed';
    }
    | {
        status: 'lease_lost';
    }
    | {
        status: 'checkpoint_conflict';
    };

// =====================================================
// 7. Commit Completed Item Input
// =====================================================

/**
 * 成功完成一个任务项后需要提交的数据
 */
export interface CommitCompletedItemInput
    extends RuntimeLeaseContext {

    // 当前处理完成的文档
    itemId: string;

    // 处理结果
    result: string;

    // 提交前的 Checkpoint 版本
    expectedCheckpointVersion: number;

    // 新的完成数量
    completedItems: number;

    // 下一个待处理文档
    // null 表示任务全部完成
    nextItemId: string | null;
}


// =====================================================
// 8. Commit Failed Item Input
// =====================================================

/**
 * 任务项处理失败后需要提交的数据
 */
export interface CommitFailedItemInput
    extends RuntimeLeaseContext {

    // 当前处理失败的文档
    itemId: string;

    // 错误信息
    errorMessage: string;

    // 当前 Checkpoint 版本
    expectedCheckpointVersion: number;

    // 已经完成的文档数量
    completedItems: number;
}


// =====================================================
// 9. Runtime Recovery Port
// =====================================================

/**
 * Runtime 恢复接口
 *
 * 具体实现负责：
 *
 * 1. 校验 Runtime 的租约身份
 * 2. 检查 Fencing Token
 * 3. 读取 Task、Manifest、Result、Checkpoint
 * 4. 计算 RecoveryPlan
 * 5. 修复必要的执行状态
 *
 * null 表示当前 Runtime 已经失去执行权。
 */
export interface RuntimeRecoveryPort {

    recover(
        context: RuntimeLeaseContext
    ): Promise<RuntimeRecoverySnapshot | null>;
}


// =====================================================
// 10. Runtime Execution Persistence
// =====================================================

/**
 * Runtime 执行持久化接口
 *
 * 具体实现负责 PostgreSQL 事务。
 *
 * 注意：
 * 这里定义的是契约，不是 PostgreSQL 实现。
 */
export interface RuntimeExecutionPersistence {

    /**
     * 成功提交一个任务项
     *
     * 必须在同一个事务中：
     *
     * 1. 校验 Lease Owner
     * 2. 校验 Fencing Token
     * 3. 校验 Lease 未过期
     * 4. 保存 Result
     * 5. 更新 Checkpoint
     * 6. 更新 Task
     */
    commitCompletedItem(
        input: CommitCompletedItemInput
    ): Promise<RuntimeCommitResult>;


    /**
     * 提交一个失败的任务项
     *
     * 必须在同一个事务中：
     *
     * 1. 校验 Lease Owner
     * 2. 校验 Fencing Token
     * 3. 校验 Lease 未过期
     * 4. 保存失败 Result
     * 5. 将 Task 更新为 failed
     * 6. 保持 Checkpoint 不变
     */
    commitFailedItem(
        input: CommitFailedItemInput
    ): Promise<RuntimeCommitResult>;
}


// =====================================================
// 11. Runtime Execution Result
// =====================================================

/**
 * Runtime 执行结束后返回的结果
 */
export interface RuntimeExecutionResult {

    taskId: string;

    leaseOwner: string;

    status: RuntimeExecutionStatus;

    // 当前任务累计完成数量
    completedItems: number;

    // 当前正在处理或失败的文档
    currentItemId: string | null;

    // 本次执行所使用的 Token
    fencingToken: FencingToken | null;

    // 执行开始时间
    startedAt: string;

    // 执行结束时间
    finishedAt: string;

    // 执行错误
    error: string | null;

    // 资源清理错误
    cleanupError: string | null;
}


// =====================================================
// 12. Runtime Input Validation
// =====================================================

function assertNonEmptyString(
    value: unknown,
    fieldName: string
): void {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {

        throw new Error(
            `${fieldName}不能为空`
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


/**
 * 验证 Runtime 执行输入
 */
export function validateRuntimeExecutionInput(
    input: RuntimeExecutionInput
): void {

    if (
        !input ||
        typeof input !== 'object'
    ) {

        throw new Error(
            'Runtime 执行输入不能为空'
        );
    }


    assertNonEmptyString(
        input.taskId,
        'taskId'
    );


    assertNonEmptyString(
        input.leaseOwner,
        'leaseOwner'
    );


    assertPositiveSafeInteger(
        input.leaseDurationMs,
        'leaseDurationMs'
    );


    assertPositiveSafeInteger(
        input.heartbeatIntervalMs,
        'heartbeatIntervalMs'
    );


    if (
        input.heartbeatIntervalMs >=
        input.leaseDurationMs
    ) {

        throw new Error(
            'Heartbeat 间隔必须小于 Lease 持续时间'
        );
    }
    // 验证外部取消信号

    if (
        input.signal !== undefined &&
        (
            typeof input.signal.aborted !== 'boolean' ||
            typeof input.signal.addEventListener !== 'function'
        )
    ) {
        throw new Error(
            'Runtime signal 无效'
        );
    }


    // 验证执行超时时间

    if (
        input.timeoutMs !== undefined &&
        (
            !Number.isSafeInteger(input.timeoutMs) ||
            input.timeoutMs <= 0
        )
    ) {
        throw new Error(
            'timeoutMs 必须是正安全整数'
        );
    }
}
