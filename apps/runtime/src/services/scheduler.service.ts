/**
 * Runtime Scheduler
 *
 * 负责：
 *
 * 1. 自动发现待执行任务
 * 2. 控制 Runtime 并发数量
 * 3. 启动 RuntimeExecutor
 * 4. 处理失败重试
 * 5. 管理运行中的任务
 * 6. 支持取消单个任务
 * 7. 支持停止整个 Scheduler
 *
 * 不直接操作 PostgreSQL。
 * 不直接管理 Lease。
 */

import type {
    RuntimeExecutionInput,
    RuntimeExecutionResult
} from '../domain/runtime.js';

// =====================================================
// 1. Task Discovery Port
// =====================================================

export interface SchedulableTaskSource {

    listRunnableTaskIds(
        limit: number
    ): Promise<string[]>;
}


// =====================================================
// 2. Runtime Executor Port
// =====================================================

export interface SchedulerRuntimePort {

    execute(
        input: RuntimeExecutionInput
    ): Promise<RuntimeExecutionResult>;
}


// =====================================================
// 3. Scheduler Options
// =====================================================

export interface RuntimeSchedulerOptions {

    // 当前 Runtime 唯一标识
    leaseOwner: string;

    // Lease 持续时间
    leaseDurationMs: number;

    // Heartbeat 间隔
    heartbeatIntervalMs: number;

    // 最大并发任务数量
    maxConcurrency: number;

    // 轮询间隔
    pollIntervalMs?: number;

    // 单次发现任务数量
    batchSize?: number;

    // 最大重试次数
    maxRetries?: number;

    // 重试等待时间
    retryDelayMs?: number;

    // 单任务执行超时
    executionTimeoutMs?: number;
}


// =====================================================
// 4. Scheduler Dependencies
// =====================================================

export interface RuntimeSchedulerDependencies {

    taskSource: SchedulableTaskSource;

    executor: SchedulerRuntimePort;

    options: RuntimeSchedulerOptions;

    now?: () => number;

    onTaskFinished?: (
        taskId: string,
        result: RuntimeExecutionResult
    ) => void;

    onError?: (
        error: unknown,
        taskId?: string
    ) => void;
}


// =====================================================
// 5. Internal Types
// =====================================================

interface ActiveTask {

    controller: AbortController;

    promise: Promise<void>;
}


interface RetryState {

    failures: number;

    retryAt: number;

    exhausted: boolean;
}


// =====================================================
// 6. Helper Functions
// =====================================================

function requirePositiveInteger(
    value: number,
    fieldName: string
): void {

    if (
        !Number.isSafeInteger(value) ||
        value <= 0
    ) {

        throw new Error(
            `${fieldName}必须是正安全整数`
        );
    }
}


function getErrorMessage(
    error: unknown
): string {

    return error instanceof Error
        ? error.message
        : String(error);
}


// =====================================================
// 7. Runtime Scheduler
// =====================================================

export class RuntimeScheduler {

    private readonly activeTasks =
        new Map<string, ActiveTask>();

    private readonly retryStates =
        new Map<string, RetryState>();

    // 记录已经被主动取消的任务
    private readonly cancelledTasks =
        new Set<string>();

    private readonly now: () => number;

    private readonly options: Required<
        Omit<
            RuntimeSchedulerOptions,
            'executionTimeoutMs'
        >
    > & {
        executionTimeoutMs?: number;
    };

    private running = false;

    private stopping = false;

    private polling = false;

    private pollTimer:
        ReturnType<typeof setTimeout> | null = null;


    constructor(
        private readonly dependencies:
            RuntimeSchedulerDependencies
    ) {

        const input = dependencies.options;

        this.options = {

            leaseOwner: input.leaseOwner,

            leaseDurationMs:
                input.leaseDurationMs,

            heartbeatIntervalMs:
                input.heartbeatIntervalMs,

            maxConcurrency:
                input.maxConcurrency,

            pollIntervalMs:
                input.pollIntervalMs ?? 1000,

            batchSize:
                input.batchSize ?? 50,

            maxRetries:
                input.maxRetries ?? 2,

            retryDelayMs:
                input.retryDelayMs ?? 3000,

            executionTimeoutMs:
                input.executionTimeoutMs
        };

        if (
            typeof this.options.leaseOwner !== 'string' ||
            this.options.leaseOwner.trim().length === 0
        ) {

            throw new Error(
                'leaseOwner不能为空'
            );
        }

        requirePositiveInteger(
            this.options.leaseDurationMs,
            'leaseDurationMs'
        );

        requirePositiveInteger(
            this.options.heartbeatIntervalMs,
            'heartbeatIntervalMs'
        );

        requirePositiveInteger(
            this.options.maxConcurrency,
            'maxConcurrency'
        );

        requirePositiveInteger(
            this.options.pollIntervalMs,
            'pollIntervalMs'
        );

        requirePositiveInteger(
            this.options.batchSize,
            'batchSize'
        );

        if (
            this.options.heartbeatIntervalMs >=
            this.options.leaseDurationMs
        ) {

            throw new Error(
                'Heartbeat 间隔必须小于 Lease 持续时间'
            );
        }

        if (
            !Number.isSafeInteger(this.options.maxRetries) ||
            this.options.maxRetries < 0
        ) {

            throw new Error(
                'maxRetries 必须是非负安全整数'
            );
        }

        if (
            !Number.isSafeInteger(this.options.retryDelayMs) ||
            this.options.retryDelayMs < 0
        ) {

            throw new Error(
                'retryDelayMs 必须是非负安全整数'
            );
        }

        if (
            this.options.executionTimeoutMs !== undefined
        ) {

            requirePositiveInteger(
                this.options.executionTimeoutMs,
                'executionTimeoutMs'
            );
        }

        this.now =
            dependencies.now ?? Date.now;
    }


    // -------------------------------------------------
    // 7.1 Start
    // -------------------------------------------------

    /**
     * 启动自动调度。
     *
     * 立即执行第一次轮询。
     */
    start(): void {

        if (this.running) {
            return;
        }

        this.stopping = false;

        this.running = true;

        void this.poll();
    }


    // -------------------------------------------------
    // 7.2 Poll
    // -------------------------------------------------

    private async poll(): Promise<void> {

        if (!this.running) {
            return;
        }

        try {

            await this.runOnce();

        } catch (error) {

            this.notifyError(error);
        }

        if (this.running) {

            this.pollTimer = setTimeout(
                () => {
                    void this.poll();
                },
                this.options.pollIntervalMs
            );
        }
    }


    // -------------------------------------------------
    // 7.3 Run Once
    // -------------------------------------------------

    /**
     * 执行一次任务发现和调度。
     *
     * 不等待任务执行完成。
     * 返回本次启动的任务 ID。
     */
    async runOnce(): Promise<string[]> {

        if (
            this.stopping ||
            this.polling
        ) {

            return [];
        }

        this.polling = true;

        try {

            const availableSlots =
                this.options.maxConcurrency -
                this.activeTasks.size;

            if (availableSlots <= 0) {
                return [];
            }

            const taskIds =
                await this.dependencies.taskSource
                    .listRunnableTaskIds(
                        this.options.batchSize
                    );

            if (this.stopping) {
                return [];
            }

            const started: string[] = [];

            const seen = new Set<string>();

            for (const rawTaskId of taskIds) {

                const taskId = rawTaskId.trim();

                if (!taskId || seen.has(taskId)) {
                    continue;
                }

                seen.add(taskId);

                if (
                    this.activeTasks.has(taskId)
                ) {
                    continue;
                }

                if (this.cancelledTasks.has(taskId)) {
                    continue;
                }

                if (
                    started.length >= availableSlots
                ) {
                    break;
                }

                const retry =
                    this.retryStates.get(taskId);

                if (retry?.exhausted) {
                    continue;
                }

                if (
                    retry &&
                    retry.retryAt > this.now()
                ) {
                    continue;
                }

                this.startTask(taskId);

                started.push(taskId);
            }

            return started;

        } finally {

            this.polling = false;
        }
    }


    // -------------------------------------------------
    // 7.4 Start Task
    // -------------------------------------------------

    private startTask(
        taskId: string
    ): void {

        const controller =
            new AbortController();

        const input: RuntimeExecutionInput = {

            taskId,

            leaseOwner:
                this.options.leaseOwner,

            leaseDurationMs:
                this.options.leaseDurationMs,

            heartbeatIntervalMs:
                this.options.heartbeatIntervalMs,

            signal: controller.signal,

            timeoutMs:
                this.options.executionTimeoutMs
        };

        const promise = Promise.resolve()

            .then(() =>
                this.dependencies.executor.execute(input)
            )

            .then(result => {

                this.handleResult(
                    taskId,
                    result
                );

            })

            .catch(error => {

                this.handleError(
                    taskId,
                    error
                );

            })

            .finally(() => {

                this.activeTasks.delete(taskId);
            });

        this.activeTasks.set(
            taskId,
            {
                controller,
                promise
            }
        );
    }


    // -------------------------------------------------
    // 7.5 Handle Runtime Result
    // -------------------------------------------------

    private handleResult(
        taskId: string,
        result: RuntimeExecutionResult
    ): void {

        if (!this.stopping) {

            switch (result.status) {

                case 'completed':

                    this.retryStates.delete(taskId);

                    break;

                case 'failed':
                case 'timed_out':

                    this.recordFailure(taskId);

                    break;

                case 'lease_lost':
                case 'lease_unavailable':

                    this.deferRetry(taskId);

                    break;

                case 'cancelled':

                    break;
            }
        }

        try {

            this.dependencies.onTaskFinished?.(
                taskId,
                result
            );

        } catch {

            // 观察者异常不能破坏 Scheduler
        }
    }


    // -------------------------------------------------
    // 7.6 Retry
    // -------------------------------------------------

    private recordFailure(
        taskId: string
    ): void {

        const previous =
            this.retryStates.get(taskId);

        const failures =
            (previous?.failures ?? 0) + 1;

        const exhausted =
            failures > this.options.maxRetries;

        this.retryStates.set(
            taskId,
            {
                failures,

                retryAt: exhausted
                    ? Number.POSITIVE_INFINITY
                    : this.now() + this.options.retryDelayMs,

                exhausted
            }
        );
    }


    private deferRetry(
        taskId: string
    ): void {

        const previous =
            this.retryStates.get(taskId);

        this.retryStates.set(
            taskId,
            {
                failures:
                    previous?.failures ?? 0,

                retryAt:
                    this.now() + this.options.retryDelayMs,

                exhausted: false
            }
        );
    }


    // -------------------------------------------------
    // 7.7 Handle Error
    // -------------------------------------------------

    private handleError(
        taskId: string,
        error: unknown
    ): void {

        if (!this.stopping) {

            this.recordFailure(taskId);
        }

        this.notifyError(
            error,
            taskId
        );
    }


    private notifyError(
        error: unknown,
        taskId?: string
    ): void {

        try {

            this.dependencies.onError?.(
                error,
                taskId
            );

        } catch {

            // 观察者异常不影响调度
        }
    }


    // -------------------------------------------------
    // 7.8 Cancel One Task
    // -------------------------------------------------

    /**
     * 主动取消一个正在运行的任务。
     */
    cancel(
        taskId: string,
        reason = '任务被外部取消'
    ): boolean {

        const active = this.activeTasks.get(taskId);

        if (!active) {
            return false;
        }

        this.cancelledTasks.add(taskId);

        active.controller.abort(
            new Error(reason)
        );

        return true;
    }

    resume(taskId: string): boolean {
        return this.cancelledTasks.delete(taskId);
    }

    // -------------------------------------------------
    // 7.9 Wait For Idle
    // -------------------------------------------------

    async waitForIdle(): Promise<void> {

        while (this.activeTasks.size > 0) {

            const promises =
                [...this.activeTasks.values()]
                    .map(item => item.promise);

            await Promise.allSettled(promises);
        }
    }


    // -------------------------------------------------
    // 7.10 Stop
    // -------------------------------------------------

    /**
     * 停止 Scheduler。
     *
     * 1. 停止发现新任务
     * 2. 清除轮询定时器
     * 3. 取消运行中的任务
     * 4. 等待任务完成清理
     */
    async stop(): Promise<void> {

        this.running = false;

        this.stopping = true;

        if (this.pollTimer !== null) {

            clearTimeout(this.pollTimer);

            this.pollTimer = null;
        }

        for (
            const [taskId, active]
            of this.activeTasks
        ) {

            active.controller.abort(
                new Error(
                    `Scheduler 正在停止，取消任务：${taskId}`
                )
            );
        }

        await this.waitForIdle();
    }


    // -------------------------------------------------
    // 7.11 State
    // -------------------------------------------------

    getState(): {
        running: boolean;
        activeCount: number;
        activeTaskIds: string[];
    } {

        return {

            running: this.running,

            activeCount:
                this.activeTasks.size,

            activeTaskIds:
                [...this.activeTasks.keys()]
        };
    }
}