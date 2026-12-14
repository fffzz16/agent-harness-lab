
/**
 * Runtime Executor
 *
 * 负责组织一个 Task 的完整执行生命周期。
 *
 * 职责：
 *
 * 1. 获取任务 Lease
 * 2. 启动 Heartbeat
 * 3. 恢复任务状态
 * 4. 执行任务项
 * 5. 持久化处理结果
 * 6. 检测 Lease 丢失
 * 7. 清理执行资源
 *
 * 不直接操作 PostgreSQL。
 * 不直接依赖 MCP SDK。
 */

import type {
    TaskLease
} from '../domain/task-lease.js';

import {
    assertValidFencingToken
} from '../domain/task-lease.js';

import {
    validateRuntimeExecutionInput
} from '../domain/runtime.js';

import type {
    RuntimeExecutionInput,
    RuntimeExecutionResult,
    RuntimeExecutionStatus,
    RuntimeExecutionPhase,
    RuntimeRecoverySnapshot,
    RuntimeLeaseContext,
    RuntimeRecoveryPort,
    RuntimeExecutionPersistence,
} from '../domain/runtime.js';

import type {
    LeaseService
} from './lease.service.js';

import type {
    HeartbeatService,
    HeartbeatHandle,
    HeartbeatCallbacks
} from './heartbeat.service.js';

import type {
    TaskItemProcessor
} from './task-item-processor.js';

import type { RuntimeLogEvent, RuntimeLogger } from './runtime-logger.js';

import { randomUUID } from 'node:crypto';

// =====================================================
// 1. Runtime Executor Dependencies
// =====================================================

/**
 * RuntimeExecutor 所需要的依赖
 *
 * 使用 Pick 限制依赖范围。
 */
export interface RuntimeExecutorDependencies {

    // 只需要获取和释放 Lease
    leaseService: Pick<
        LeaseService,
        'acquireLease' | 'releaseLease'
    >;

    // 只需要启动 Heartbeat
    heartbeatService: Pick<
        HeartbeatService,
        'start'
    >;

    // 恢复任务状态
    recoveryPort: RuntimeRecoveryPort;

    // 持久化执行结果
    persistence: RuntimeExecutionPersistence;

    // 处理单个任务项
    processor: TaskItemProcessor;

    // 时间提供器，便于测试
    now?: () => Date;

    // 可选的日志写入函数
    logger?: RuntimeLogger;
}


// =====================================================
// 2. Runtime Executor Callbacks
// =====================================================

/**
 * Runtime 执行过程中的观察回调
 */
export interface RuntimeExecutorCallbacks {

    onPhaseChanged?: (
        phase: RuntimeExecutionPhase,
        currentItemId: string | null
    ) => void;
}


// =====================================================
// 3. Helper Functions
// =====================================================

/**
 * 获取异常信息
 */
function getErrorMessage(
    error: unknown
): string {

    return error instanceof Error
        ? error.message
        : String(error);
}


/**
 * 判断是否为非空字符串
 */
function isNonEmptyString(
    value: unknown
): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


/**
 * 安全通知观察者
 *
 * 观察者异常不能破坏 Runtime。
 */
function notifyPhaseChanged(
    callback: RuntimeExecutorCallbacks['onPhaseChanged'],
    phase: RuntimeExecutionPhase,
    currentItemId: string | null
): void {

    try {

        callback?.(
            phase,
            currentItemId
        );

    } catch {

        // 观察者异常不影响执行
    }
}


/**
 * 检查 Heartbeat 是否已经进入异常状态
 */
function getHeartbeatFailure(
    heartbeat: HeartbeatHandle
): {
    status: RuntimeExecutionStatus;
    message: string;
} | null {

    const state = heartbeat.getState();


    if (state.status === 'lease_lost') {

        return {
            status: 'lease_lost',
            message:
                state.lastError ??
                'Runtime 已经失去任务租约'
        };
    }


    if (state.status === 'failed') {

        return {
            status: 'failed',
            message:
                state.lastError ??
                'Heartbeat 执行失败'
        };
    }


    if (state.status === 'stopped') {

        return {
            status: 'failed',
            message:
                'Heartbeat 意外停止'
        };
    }


    return null;
}


/**
 * 验证恢复快照
 *
 * 确保 Manifest、Task、Checkpoint、RecoveryPlan 一致。
 */
function validateRecoverySnapshot(
    snapshot: RuntimeRecoverySnapshot,
    taskId: string
): void {

    if (
        !snapshot ||
        !snapshot.task ||
        !snapshot.checkpoint ||
        !snapshot.plan ||
        !Array.isArray(snapshot.items)
    ) {

        throw new Error(
            'Runtime Recovery Snapshot 不完整'
        );
    }


    if (
        snapshot.task.taskId !== taskId ||
        snapshot.checkpoint.taskId !== taskId ||
        snapshot.plan.taskId !== taskId
    ) {

        throw new Error(
            'Recovery Snapshot 的 taskId 不一致'
        );
    }


    if (snapshot.items.length === 0) {

        throw new Error(
            'Task Manifest 不存在或为空'
        );
    }


    // 验证 Manifest 原始顺序

    for (
        let index = 0;
        index < snapshot.items.length;
        index++
    ) {

        const item = snapshot.items[index];

        if (
            item.taskId !== taskId ||
            item.itemOrder !== index ||
            !isNonEmptyString(item.itemId)
        ) {

            throw new Error(
                'Task Manifest 顺序或数据异常'
            );
        }
    }


    const completedItems =
        snapshot.plan.completedItems;


    if (
        !Number.isSafeInteger(completedItems) ||
        completedItems < 0 ||
        completedItems > snapshot.items.length
    ) {

        throw new Error(
            'RecoveryPlan completedItems 无效'
        );
    }


    // 验证 Checkpoint 与 RecoveryPlan

    if (
        snapshot.checkpoint.completedItems !==
            completedItems ||

        snapshot.checkpoint.nextItemId !==
            snapshot.plan.nextItemId
    ) {

        throw new Error(
            'Checkpoint 与 RecoveryPlan 不一致'
        );
    }


    // 验证 Task 与 RecoveryPlan

    if (
        snapshot.task.completedItems !==
            completedItems ||

        snapshot.task.currentItemId !==
            snapshot.plan.nextItemId
    ) {

        throw new Error(
            'Task 与 RecoveryPlan 不一致'
        );
    }


    // 全部完成

    if (
        snapshot.plan.nextAct === 'completed'
    ) {

        if (
            snapshot.plan.nextItemId !== null ||
            completedItems !== snapshot.items.length ||
            snapshot.task.status !== 'completed'
        ) {

            throw new Error(
                'RecoveryPlan 完成状态异常'
            );
        }

        return;
    }


    // 仍有任务需要处理

    const expectedItem =
        snapshot.items[completedItems];

    if (
        !expectedItem ||
        snapshot.plan.nextItemId !== expectedItem.itemId ||
        snapshot.task.status !== 'running'
    ) {

        throw new Error(
            'RecoveryPlan 下一个任务项不正确'
        );
    }


    if (
        snapshot.plan.nextAct !== 'process' &&
        snapshot.plan.nextAct !== 'retry'
    ) {

        throw new Error(
            'RecoveryPlan nextAct 无效'
        );
    }
}


// =====================================================
// 4. RuntimeExecutor
// =====================================================

export class RuntimeExecutor {

    /**
     * 当前 Executor 正在执行的任务。
     *
     * 防止同一个 Executor 实例重复执行相同任务。
     */
    private readonly activeTasks =
        new Set<string>();


    private readonly now: () => Date;


    constructor(
        private readonly dependencies:
            RuntimeExecutorDependencies
    ) {

        this.now =
            dependencies.now ??
            (() => new Date());
    }

    private writeLog(createEvent: () => RuntimeLogEvent): void {
        try {
            this.dependencies.logger?.(createEvent());
        } catch {
            // 日志生成或写入失败时，继续执行 Runtime 的业务流程。
        }
    }

    // -------------------------------------------------
    // 4.1 Execute Task
    // -------------------------------------------------

    /**
     * 执行一个完整任务
     */
    async execute(
        input: RuntimeExecutionInput,
        callbacks: RuntimeExecutorCallbacks = {}
    ): Promise<RuntimeExecutionResult> {

        // =============================================
        // Step 1：输入验证
        // =============================================

        validateRuntimeExecutionInput(input);


        const taskId = input.taskId.trim();

        const leaseOwner = input.leaseOwner.trim();


        // =============================================
        // Step 2：防止重复执行
        // =============================================

        if (this.activeTasks.has(taskId)) {

            throw new Error(
                `Task ${taskId} 已经在当前 Runtime 中执行`
            );
        }

        // =============================================
        // Step 3：初始化执行状态
        // =============================================
        const executionId = randomUUID();

        const startedAt =
            this.now().toISOString();

        this.activeTasks.add(taskId);

        this.writeLog(() =>({
            event: 'runtime.execution.started',
            level: 'info',
            timestamp: startedAt,
            taskId,
            leaseOwner,
            executionId,
        }));

        let lease: TaskLease | null = null;

        let heartbeat: HeartbeatHandle | null = null;


        let finalStatus: RuntimeExecutionStatus =
            'failed';


        let completedItems = 0;

        let currentItemId: string | null = null;

        let errorMessage: string | null = null;

        let cleanupError: string | null = null;


        let phase: RuntimeExecutionPhase =
            'acquiring_lease';
        let failurePhase: RuntimeExecutionPhase | null = null;

        const abortController =
            new AbortController();

        const logPhase = (
            phase: RuntimeExecutionPhase | 'cleaning_up',
            itemId: string | null
        ): void => {
            this.writeLog(() => ({
                event: 'runtime.execution.phase_changed',
                level: 'info',
                timestamp: this.now().toISOString(),
                taskId,
                leaseOwner,
                executionId,
                phase,
                itemId
            }));
        };

        const logCleanupFailure = (
            operation: 'stop_heartbeat' | 'release_lease'
        ): void => {
            this.writeLog(() => ({
                event: 'runtime.execution.cleanup_failed',
                level: 'warn',
                timestamp: this.now().toISOString(),
                taskId,
                leaseOwner,
                executionId,
                operation
            }));
        };

        const setPhase = (
            nextPhase: RuntimeExecutionPhase,
            itemId: string | null
        ): void => {

            phase = nextPhase;
            logPhase(nextPhase, itemId);
            notifyPhaseChanged(
                callbacks.onPhaseChanged,
                phase,
                itemId
            );
        };


        const abort = (
            reason: unknown
        ): void => {

            if (
                !abortController.signal.aborted
            ) {

                abortController.abort(reason);
            }
        };

        // =====================================================
        // Runtime Cancellation Control
        // =====================================================

        let timedOut = false;

        const externalSignal = input.signal;


        // 获取取消原因

        const getAbortOutcome = ():
            {
                status: 'cancelled' | 'timed_out';
                message: string;
            } | null => {

            if (timedOut) {

                return {
                    status: 'timed_out',
                    message:
                        `Runtime 执行超过 ${input.timeoutMs}ms，已请求取消`
                };
            }

            if (externalSignal?.aborted) {

                return {
                    status: 'cancelled',
                    message: externalSignal.reason
                        ? getErrorMessage(externalSignal.reason)
                        : 'Runtime 已被外部取消'
                };
            }

            return null;
        };


        // 外部取消事件

        const onExternalAbort = (): void => {

            abort(
                externalSignal?.reason ??
                new Error('Runtime 已被外部取消')
            );
        };


        // 注册外部取消信号

        if (externalSignal) {

            if (externalSignal.aborted) {

                onExternalAbort();

            } else {

                externalSignal.addEventListener(
                    'abort',
                    onExternalAbort,
                    { once: true }
                );
            }
        }


        // 超时定时器

        const timeoutTimer =
            input.timeoutMs === undefined
                ? null
                : setTimeout(() => {

                    timedOut = true;

                    abort(
                        new Error(
                            `Runtime 执行超过 ${input.timeoutMs}ms`
                        )
                    );

                }, input.timeoutMs);


        // 检查是否需要取消

        const throwIfAbortRequested = (): void => {

            const outcome = getAbortOutcome();

            if (outcome) {

                throw new Error(outcome.message);
            }
        };

        try {

            // =========================================
            // Step 4：获取任务租约
            // =========================================

            setPhase(
                'acquiring_lease',
                null
            );

            throwIfAbortRequested();

            lease =
                await this.dependencies.leaseService.acquireLease({

                    taskId,

                    leaseOwner,

                    leaseDurationMs:
                        input.leaseDurationMs
                });


            throwIfAbortRequested();
            // 没有获得执行权

            if (!lease) {

                finalStatus = 'lease_unavailable';

                errorMessage =
                    '当前 Runtime 未能获得任务租约';
            }


            else {

                // =====================================
                // Step 5：验证租约身份
                // =====================================

                if (
                    lease.taskId !== taskId ||
                    lease.leaseOwner !== leaseOwner
                ) {

                    throw new Error(
                        '获取到的 Lease 身份不匹配'
                    );
                }


                assertValidFencingToken(
                    lease.fencingToken
                );


                const leaseContext: RuntimeLeaseContext = {

                    taskId,

                    leaseOwner,

                    fencingToken:
                        lease.fencingToken
                };


                // =====================================
                // Step 6：启动 Heartbeat
                // =====================================

                const heartbeatCallbacks: HeartbeatCallbacks = {

                    onLeaseLost: state => {

                        abort(
                            new Error(
                                state.lastError ??
                                'Runtime 已经失去 Lease'
                            )
                        );
                    },


                    onError: error => {

                        abort(error);
                    }
                };


                heartbeat =
                    this.dependencies.heartbeatService.start(

                        {
                            taskId,

                            leaseOwner,

                            expectedFencingToken:
                                lease.fencingToken,

                            leaseDurationMs:
                                input.leaseDurationMs,

                            intervalMs:
                                input.heartbeatIntervalMs
                        },

                        heartbeatCallbacks
                    );

                throwIfAbortRequested();
                // =====================================
                // Step 7：恢复任务状态
                // =====================================

                setPhase(
                    'recovering',
                    null
                );


                let snapshot =
                    await this.dependencies.recoveryPort.recover(
                        leaseContext
                    );
                throwIfAbortRequested();

                if (!snapshot) {

                    finalStatus = 'lease_lost';

                    errorMessage =
                        '恢复任务时发现 Lease 已经失效';
                }
                else {

                    validateRecoverySnapshot(
                        snapshot,
                        taskId
                    );


                    completedItems =
                        snapshot.plan.completedItems;

                    currentItemId =
                        snapshot.plan.nextItemId;


                    // =================================
                    // Step 8：执行任务循环
                    // =================================

                    while (true) {

                        throwIfAbortRequested();

                        // ---------------------------------
                        // 8.1 检查 Heartbeat
                        // ---------------------------------

                        const postProcessingHeartbeatFailure =
                            getHeartbeatFailure(heartbeat);


                        if (postProcessingHeartbeatFailure) {

                            finalStatus =
                                postProcessingHeartbeatFailure.status;

                            errorMessage =
                                postProcessingHeartbeatFailure.message;

                            break;
                        }


                        // ---------------------------------
                        // 8.2 检查是否全部完成
                        // ---------------------------------

                        if (
                            snapshot.plan.nextAct ===
                            'completed'
                        ) {

                            finalStatus = 'completed';

                            currentItemId = null;

                            break;
                        }


                        // ---------------------------------
                        // 8.3 确定当前任务项
                        // ---------------------------------

                        const itemId =
                            snapshot.plan.nextItemId;


                        if (!itemId) {

                            throw new Error(
                                'RecoveryPlan 缺少 nextItemId'
                            );
                        }


                        currentItemId = itemId;


                        // ---------------------------------
                        // 8.4 执行单个任务项
                        // ---------------------------------

                        setPhase(
                            'processing',
                            itemId
                        );


                        let processingResult: string;


                        try {

                            const output =
                                await this.dependencies.processor.process({

                                    taskId,

                                    itemId,

                                    leaseOwner,

                                    fencingToken:
                                        lease.fencingToken,

                                    signal:
                                        abortController.signal
                                });
                            throwIfAbortRequested();

                            if (
                                !output ||
                                typeof output.result !== 'string' ||
                                output.result.trim().length === 0
                            ) {

                                throw new Error(
                                    'TaskItemProcessor 返回的 result 不能为空'
                                );
                            }


                            processingResult =
                                output.result.trim();


                        } catch (processingError) {

                            // 如果是 Lease 或 Heartbeat 问题，
                            // 不允许继续提交结果。

                            const heartbeatFailure =
                                getHeartbeatFailure(heartbeat);


                            if (heartbeatFailure) {

                                finalStatus =
                                    heartbeatFailure.status;

                                errorMessage =
                                    heartbeatFailure.message;

                                break;
                            }

                            const abortOutcome = getAbortOutcome();

                            if (abortOutcome) {

                                finalStatus = abortOutcome.status;

                                errorMessage = abortOutcome.message;

                                break;
                            }

                            // -----------------------------
                            // 8.5 保存失败结果
                            // -----------------------------

                            setPhase(
                                'committing',
                                itemId
                            );


                            const failedCommit =
                                await this.dependencies.persistence
                                    .commitFailedItem({

                                        ...leaseContext,

                                        itemId,

                                        errorMessage:
                                            getErrorMessage(processingError),

                                        expectedCheckpointVersion:
                                            snapshot.checkpoint.checkpointVersion,

                                        completedItems:
                                            snapshot.plan.completedItems
                                    });


                            if (
                                failedCommit.status ===
                                'lease_lost'
                            ) {

                                finalStatus = 'lease_lost';

                                errorMessage =
                                    '保存失败结果时发现 Lease 已失效';
                            }


                            else if (
                                failedCommit.status ===
                                'checkpoint_conflict'
                            ) {

                                finalStatus = 'failed';

                                errorMessage =
                                    '保存失败结果时发生 Checkpoint 版本冲突';
                            }


                            else {

                                finalStatus = 'failed';
                                failurePhase = 'processing';
                                errorMessage =
                                    getErrorMessage(processingError);
                            }


                            break;
                        }
                        throwIfAbortRequested();

                        // ---------------------------------
                        // 8.6 再次检查执行权
                        // ---------------------------------

                        const heartbeatFailure =
                            getHeartbeatFailure(heartbeat);


                        if (heartbeatFailure) {

                            finalStatus =
                                heartbeatFailure.status;

                            errorMessage =
                                heartbeatFailure.message;

                            break;
                        }


                        // ---------------------------------
                        // 8.7 计算下一个任务项
                        // ---------------------------------

                        const nextCompletedItems =
                            snapshot.plan.completedItems + 1;


                        const nextItemId =
                            snapshot.items[nextCompletedItems]?.itemId ??
                            null;


                        // ---------------------------------
                        // 8.8 提交成功结果
                        // ---------------------------------

                        setPhase(
                            'committing',
                            itemId
                        );


                        const commitResult =
                            await this.dependencies.persistence
                                .commitCompletedItem({

                                    ...leaseContext,

                                    itemId,

                                    result:
                                        processingResult,

                                    expectedCheckpointVersion:
                                        snapshot.checkpoint.checkpointVersion,

                                    completedItems:
                                        nextCompletedItems,

                                    nextItemId
                                });


                        if (
                            commitResult.status ===
                            'lease_lost'
                        ) {

                            finalStatus = 'lease_lost';

                            errorMessage =
                                '提交结果时发现 Lease 已失效';

                            break;
                        }


                        if (
                            commitResult.status ===
                            'checkpoint_conflict'
                        ) {

                            finalStatus = 'failed';

                            errorMessage =
                                'Checkpoint 版本冲突，拒绝覆盖进度';

                            break;
                        }

                        const commitSucceeded =
                            commitResult.status === 'committed' ||
                            commitResult.status === 'already_committed';

                        if (!commitSucceeded) {

                            finalStatus = 'failed';

                            errorMessage =
                                '任务项提交返回了无法识别的持久化状态';

                            break;
                        }

                        // ---------------------------------
                        // 8.9 更新本地执行进度
                        // ---------------------------------

                        completedItems =
                            nextCompletedItems;

                        currentItemId =
                            nextItemId;

                        const abortOutcome = getAbortOutcome();
                        if (abortOutcome) {

                            finalStatus = abortOutcome.status;

                            errorMessage = abortOutcome.message;

                            break;
                        }

                        // ---------------------------------
                        // 8.10 重新恢复并验证任务状态
                        // ---------------------------------

                        setPhase(
                            'recovering',
                            currentItemId
                        );


                        const nextSnapshot =
                            await this.dependencies.recoveryPort.recover(
                                leaseContext
                            );


                        if (!nextSnapshot) {

                            finalStatus = 'lease_lost';

                            errorMessage =
                                '提交结果后发现 Lease 已失效';

                            break;
                        }


                        validateRecoverySnapshot(
                            nextSnapshot,
                            taskId
                        );


                        snapshot = nextSnapshot;


                        completedItems =
                            snapshot.plan.completedItems;

                        currentItemId =
                            snapshot.plan.nextItemId;
                    }
                }
            }


        } catch (error) {

            const heartbeatFailure =
                heartbeat
                    ? getHeartbeatFailure(heartbeat)
                    : null;


            if (heartbeatFailure) {

                finalStatus =
                    heartbeatFailure.status;

                errorMessage =
                    heartbeatFailure.message;
            }

            else {

                finalStatus = 'failed';

                errorMessage =
                    getErrorMessage(error);
            }

            const abortOutcome = getAbortOutcome();

            if (heartbeatFailure) {

                finalStatus = heartbeatFailure.status;

                errorMessage = heartbeatFailure.message;

            } else if (abortOutcome) {

                finalStatus = abortOutcome.status;

                errorMessage = abortOutcome.message;

            } else {

                finalStatus = 'failed';

                errorMessage = getErrorMessage(error);
            }
        } finally {

            const status = finalStatus;

            if (status !== 'completed') {
                this.writeLog(() => ({
                    event: 'runtime.execution.interrupted',
                    level: status === 'failed' ? 'error' : 'warn',
                    timestamp: this.now().toISOString(),
                    taskId,
                    leaseOwner,
                    executionId,
                    status,
                    phase: failurePhase ?? phase,
                    itemId: currentItemId
                }));
            }

            logPhase('cleaning_up', currentItemId);

            if (timeoutTimer !== null) {
                clearTimeout(timeoutTimer);
            }

            externalSignal?.removeEventListener(
                'abort',
                onExternalAbort
            );

            // =========================================
            // Step 9：清理 Heartbeat
            // =========================================

            if (heartbeat) {

                try {

                    heartbeat.stop();

                } catch (error) {

                    cleanupError =
                        `Heartbeat 停止失败：${getErrorMessage(error)}`;
                    logCleanupFailure('stop_heartbeat');
                }
            }


            // =========================================
            // Step 10：释放 Lease
            // =========================================

            if (lease) {

                try {

                    const released =
                        await this.dependencies.leaseService.releaseLease({

                            taskId,

                            leaseOwner,

                            expectedFencingToken:
                                lease.fencingToken
                        });


                    if (
                        !released &&
                        finalStatus !== 'lease_lost'
                    ) {

                        cleanupError =
                            'Lease 未能正常释放，可能已经过期或被其他 Runtime 接管';
                        logCleanupFailure('release_lease');
                    }


                } catch (error) {

                    cleanupError =
                        `Lease 释放失败：${getErrorMessage(error)}`;
                    logCleanupFailure('release_lease');
                }
            }


            // =========================================
            // Step 11：解除本地执行锁
            // =========================================

            this.activeTasks.delete(taskId);
        }

        const finishedAt = this.now().toISOString();

        this.writeLog(() =>({
            event: 'runtime.execution.finished',
            level: finalStatus === 'completed' && cleanupError === null
                ? 'info'
                : 'warn',
            timestamp: finishedAt,
            taskId,
            leaseOwner,
            executionId,
            status: finalStatus,
            completedItems,
            cleanupFailed: cleanupError !== null
        }));

        // =============================================
        // Step 12：返回最终执行结果
        // =============================================

        return {

            taskId,

            leaseOwner,

            status: finalStatus,

            completedItems,

            currentItemId,

            fencingToken:
                lease?.fencingToken ?? null,

            startedAt,

            finishedAt:
                this.now().toISOString(),

            error: errorMessage,

            cleanupError
        };
    }
}
