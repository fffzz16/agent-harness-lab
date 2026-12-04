
/**
 * Heartbeat Service
 *
 * 负责在 Runtime 执行任务期间，
 * 定期通过 LeaseService 续租。
 *
 * 不直接操作 PostgreSQL。
 */

import type {
    TaskLease
} from '../domain/task-lease.js';

import type {
    StartHeartbeatInput,
    HeartbeatState
} from '../domain/heartbeat.js';

import {
    validateStartHeartbeatInput
} from '../domain/heartbeat.js';

import type {
    LeaseService
} from './lease.service.js';


// =====================================================
// 1. Heartbeat Callbacks
// =====================================================

/**
 * 心跳事件回调
 *
 * onRenewed:
 *     成功续租时触发
 *
 * onLeaseLost:
 *     确认失去租约时触发
 *
 * onError:
 *     心跳发生运行异常时触发
 */
export interface HeartbeatCallbacks {

    onRenewed?: (
        lease: TaskLease
    ) => void;

    onLeaseLost?: (
        state: HeartbeatState
    ) => void;

    onError?: (
        error: unknown,
        state: HeartbeatState
    ) => void;
}


// =====================================================
// 2. Heartbeat Handle
// =====================================================

/**
 * Heartbeat 控制句柄
 *
 * 外部 Runtime 通过它：
 *
 * 1. 获取当前心跳状态
 * 2. 主动停止心跳
 */
export interface HeartbeatHandle {

    getState(): HeartbeatState;

    stop(): void;
}


// =====================================================
// 3. Internal Session
// =====================================================

/**
 * Heartbeat 内部运行实例
 */
interface InternalSession {

    // 当前状态
    state: HeartbeatState;

    // 定时器
    timer: ReturnType<typeof setInterval> | null;

    // 是否正在执行续租
    inFlight: boolean;
}


// =====================================================
// 4. Helper Functions
// =====================================================

/**
 * 安全获取错误信息
 */
function getErrorMessage(
    error: unknown
): string {

    return error instanceof Error
        ? error.message
        : String(error);
}


/**
 * 安全执行事件回调
 *
 * 回调异常不应该破坏 Heartbeat 自身运行。
 */
function notifySafely<T extends unknown[]>(
    callback: ((...args: T) => void) | undefined,
    ...args: T
): void {

    try {

        callback?.(...args);

    } catch {

        // 观察者回调异常不能影响心跳机制
    }
}


/**
 * 创建状态快照
 *
 * 避免外部直接修改内部状态。
 */
function cloneState(
    state: HeartbeatState
): HeartbeatState {

    return {
        ...state
    };
}


// =====================================================
// 5. Heartbeat Service
// =====================================================

export class HeartbeatService {

    /**
     * 当前正在运行的心跳实例
     *
     * Key: taskId
     * Value: Heartbeat Session
     */
    private readonly sessions =
        new Map<string, InternalSession>();


    constructor(
        private readonly leaseService:
            Pick<LeaseService, 'renewLease'>,

        private readonly now:
            () => Date = () => new Date()
    ) {}


    // -------------------------------------------------
    // 5.1 Start Heartbeat
    // -------------------------------------------------

    /**
     * 启动任务心跳
     */
    start(
        input: StartHeartbeatInput,
        callbacks: HeartbeatCallbacks = {}
    ): HeartbeatHandle {

        // 1. 验证输入

        validateStartHeartbeatInput(input);


        // 2. 规范化输入

        const normalizedInput: StartHeartbeatInput = {

            taskId: input.taskId.trim(),

            leaseOwner: input.leaseOwner.trim(),

            expectedFencingToken:
                input.expectedFencingToken,

            leaseDurationMs:
                input.leaseDurationMs,

            intervalMs:
                input.intervalMs
        };


        // 3. 防止同一个任务重复启动心跳

        if (
            this.sessions.has(normalizedInput.taskId)
        ) {

            throw new Error(
                `任务 ${normalizedInput.taskId} 已经存在运行中的Heartbeat`
            );
        }


        // 4. 创建初始状态

        const state: HeartbeatState = {

            taskId: normalizedInput.taskId,

            leaseOwner: normalizedInput.leaseOwner,

            fencingToken:
                normalizedInput.expectedFencingToken,

            status: 'running',

            startedAt:
                this.now().toISOString(),

            lastRenewedAt: null,

            stoppedAt: null,

            lastError: null
        };


        // 5. 创建内部Session

        const session: InternalSession = {

            state,

            timer: null,

            inFlight: false
        };


        // 6. 注册Session

        this.sessions.set(
            normalizedInput.taskId,
            session
        );


        // -------------------------------------------------
        // 7. 清理函数
        // -------------------------------------------------

        const cleanup = (): void => {

            if (session.timer !== null) {

                clearInterval(session.timer);

                session.timer = null;
            }

            // 防止删除其他新创建的Session

            if (
                this.sessions.get(normalizedInput.taskId)
                === session
            ) {

                this.sessions.delete(
                    normalizedInput.taskId
                );
            }
        };


        // -------------------------------------------------
        // 8. 主动停止函数
        // -------------------------------------------------

        const stop = (): void => {

            if (state.status !== 'running') {
                return;
            }

            state.status = 'stopped';

            state.stoppedAt =
                this.now().toISOString();

            cleanup();
        };


        // -------------------------------------------------
        // 9. 处理租约丢失
        // -------------------------------------------------

        const markLeaseLost = (
            reason: string
        ): void => {

            if (state.status !== 'running') {
                return;
            }

            state.status = 'lease_lost';

            state.lastError = reason;

            state.stoppedAt =
                this.now().toISOString();

            cleanup();

            notifySafely(
                callbacks.onLeaseLost,
                cloneState(state)
            );
        };


        // -------------------------------------------------
        // 10. 执行一次续租
        // -------------------------------------------------

        const renew = async (): Promise<void> => {

            // 10.1 已经停止则不再续租

            if (state.status !== 'running') {
                return;
            }


            // 10.2 防止续租操作重叠

            if (session.inFlight) {
                return;
            }

            session.inFlight = true;


            try {

                // 10.3 调用 LeaseService 续租

                const renewedLease =
                    await this.leaseService.renewLease({

                        taskId:
                            normalizedInput.taskId,

                        leaseOwner:
                            normalizedInput.leaseOwner,

                        expectedFencingToken:
                            normalizedInput.expectedFencingToken,

                        leaseDurationMs:
                            normalizedInput.leaseDurationMs
                    });


                // 10.4 续租过程中可能已经被主动停止

                if (state.status !== 'running') {
                    return;
                }


                // 10.5 数据库确认续租失败

                if (renewedLease === null) {

                    markLeaseLost(
                        '租约续期失败：当前租约已经失效或所有权不匹配'
                    );

                    return;
                }


                // 10.6 检查返回的租约身份

                if (
                    renewedLease.taskId !==
                        normalizedInput.taskId ||

                    renewedLease.leaseOwner !==
                        normalizedInput.leaseOwner ||

                    renewedLease.fencingToken !==
                        normalizedInput.expectedFencingToken
                ) {

                    markLeaseLost(
                        '续租返回的租约身份与当前Runtime不匹配'
                    );

                    return;
                }


                // 10.7 记录成功续租时间

                state.lastRenewedAt =
                    this.now().toISOString();


                // 10.8 通知外部续租成功

                notifySafely(
                    callbacks.onRenewed,
                    renewedLease
                );


            } catch (error) {

                // 10.9 处理数据库等运行异常

                if (state.status !== 'running') {
                    return;
                }

                state.status = 'failed';

                state.lastError =
                    getErrorMessage(error);

                state.stoppedAt =
                    this.now().toISOString();

                cleanup();

                notifySafely(
                    callbacks.onError,
                    error,
                    cloneState(state)
                );


            } finally {

                // 10.10 释放续租锁

                session.inFlight = false;
            }
        };


        // -------------------------------------------------
        // 11. 启动定时器
        // -------------------------------------------------

        session.timer = setInterval(() => {

            void renew();

        }, normalizedInput.intervalMs);


        // -------------------------------------------------
        // 12. 返回控制句柄
        // -------------------------------------------------

        const handle: HeartbeatHandle = {

            getState: () => cloneState(state),

            stop
        };

        return handle;
    }
}
