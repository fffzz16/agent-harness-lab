
import { describe, expect, it, vi } from 'vitest';

import { createFencingToken } from '../domain/task-lease.js';
import type { TaskLease } from '../domain/task-lease.js';

import type { HeartbeatState } from '../domain/heartbeat.js';

import type {
    RuntimeExecutionInput,
    RuntimeExecutionPersistence,
    RuntimeLeaseContext,
    RuntimeRecoveryPort,
    RuntimeRecoverySnapshot,
} from '../domain/runtime.js';

import type {
    HeartbeatHandle,
    HeartbeatService,
} from './heartbeat.service.js';

import type {
    LeaseService,
} from './lease.service.js';

import {
    RuntimeExecutor,
} from './runtime-executor.js';

import type {
    RuntimeExecutorDependencies,
} from './runtime-executor.js';

import type {
    TaskItemProcessor,
} from './task-item-processor.js';

import type { RuntimeLogEvent, RuntimeLogger } from './runtime-logger.js';

import { createRuntimeMetrics } from './runtime-metrics.js';

import { formatRuntimeTimeline } from './runtime-timeline.js';

// =====================================================
// 1. Test Constants
// =====================================================

const TOKEN = createFencingToken(7);

const INPUT: RuntimeExecutionInput = {
    taskId: ' task-1 ',
    leaseOwner: ' runtime-1 ',
    leaseDurationMs: 30_000,
    heartbeatIntervalMs: 5_000,
};

const LEASE: TaskLease = {
    taskId: 'task-1',
    leaseOwner: 'runtime-1',
    leaseExpiresAt: '2099-01-01T00:00:00.000Z',
    fencingToken: TOKEN,
};


// =====================================================
// 2. Snapshot Factory
// =====================================================

/**
 * 创建符合 RuntimeExecutor 验证规则的恢复快照。
 *
 * completedItems 表示已经连续完成的任务项数量。
 *
 * nextItemId 表示下一个需要执行的任务项。
 */
function makeSnapshot(
    completedItems = 0,
    itemIds: string[] = ['item-1'],
    nextAct?: 'process' | 'retry' | 'completed',
): RuntimeRecoverySnapshot {

    const nextItemId =
        itemIds[completedItems] ?? null;

    const actualNextAct =
        nextAct ??
        (nextItemId === null ? 'completed' : 'process');

    return {
        task: {
            taskId: 'task-1',
            status: nextItemId === null ? 'completed' : 'running',
            completedItems,
            currentItemId: nextItemId,
        },

        checkpoint: {
            taskId: 'task-1',
            completedItems,
            nextItemId,
            checkpointVersion: completedItems,
        },

        plan: {
            taskId: 'task-1',
            completedItems,
            nextItemId,
            nextAct: actualNextAct,
        },

        items: itemIds.map((itemId, itemOrder) => ({
            taskId: 'task-1',
            itemId,
            itemOrder,
        })),

    } as unknown as RuntimeRecoverySnapshot;
}


// =====================================================
// 3. Heartbeat State Factory
// =====================================================

function makeHeartbeatState(
    status: HeartbeatState['status'] = 'running',
    lastError: string | null = null,
): HeartbeatState {

    return {
        taskId: 'task-1',
        leaseOwner: 'runtime-1',
        fencingToken: TOKEN,
        status,
        startedAt: '2026-12-03T00:00:00.000Z',
        lastRenewedAt: null,
        stoppedAt: null,
        lastError,
    };
}


// =====================================================
// 4. Test Harness
// =====================================================

function createHarness(
    snapshots: Array<RuntimeRecoverySnapshot | null> = [
        makeSnapshot(0),
        makeSnapshot(1),
    ],

    lease: TaskLease | null = LEASE,
    logger?: RuntimeLogger
) {

    let heartbeatState = makeHeartbeatState();

    let heartbeatCallbacks:
        Parameters<HeartbeatService['start']>[1];

    const heartbeatHandle: HeartbeatHandle = {

        getState: () => ({
            ...heartbeatState,
        }),

        stop: vi.fn(),
    };

    const acquireLease =
        vi.fn<LeaseService['acquireLease']>(
            async () => lease,
        );

    const releaseLease =
        vi.fn<LeaseService['releaseLease']>(
            async () => true,
        );

    const startHeartbeat =
        vi.fn<HeartbeatService['start']>(
            (_input, callbacks) => {

                heartbeatCallbacks = callbacks;

                return heartbeatHandle;
            },
        );

    const recoveryQueue = [...snapshots];

    const recover =
        vi.fn<RuntimeRecoveryPort['recover']>(
            async (_context: RuntimeLeaseContext) => {

                return recoveryQueue.shift() ?? null;
            },
        );

    const commitCompletedItem =
        vi.fn<RuntimeExecutionPersistence['commitCompletedItem']>(
            async () => ({
                status: 'committed',
            }),
        );

    const commitFailedItem =
        vi.fn<RuntimeExecutionPersistence['commitFailedItem']>(
            async () => ({
                status: 'committed',
            }),
        );

    const process =
        vi.fn<TaskItemProcessor['process']>(
            async () => ({
                result: 'processed-result',
            }),
        );

    const dependencies: RuntimeExecutorDependencies = {

        leaseService: {
            acquireLease,
            releaseLease,
        },

        heartbeatService: {
            start: startHeartbeat,
        },

        recoveryPort: {
            recover,
        },

        persistence: {
            commitCompletedItem,
            commitFailedItem,
        },

        processor: {
            process,
        },

        now: () => new Date('2026-12-03T00:00:00.000Z'),

        logger,
    };

    const executor = new RuntimeExecutor(dependencies);

    return {

        executor,

        acquireLease,
        releaseLease,

        startHeartbeat,
        heartbeatHandle,

        recover,

        commitCompletedItem,
        commitFailedItem,

        process,

        getHeartbeatCallbacks: () => heartbeatCallbacks,

        setHeartbeatState: (state: HeartbeatState) => {
            heartbeatState = state;
        },
    };
}


// =====================================================
// 5. RuntimeExecutor Tests
// =====================================================

describe('RuntimeExecutor Tests', () => {


    // -------------------------------------------------
    // Test 01：正常执行多个任务项
    // -------------------------------------------------

    it('应该按照 Manifest 原始顺序完成多个任务项', async () => {

        const h = createHarness([
            makeSnapshot(0, ['A', 'B']),
            makeSnapshot(1, ['A', 'B']),
            makeSnapshot(2, ['A', 'B']),
        ]);

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('completed');

        expect(result.completedItems).toBe(2);

        expect(result.currentItemId).toBeNull();

        expect(
            h.process.mock.calls.map(([input]) => input.itemId),
        ).toEqual(['A', 'B']);

        expect(h.commitCompletedItem).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                taskId: 'task-1',
                itemId: 'A',
                expectedCheckpointVersion: 0,
                completedItems: 1,
                nextItemId: 'B',
            }),
        );

        expect(h.commitCompletedItem).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                itemId: 'B',
                expectedCheckpointVersion: 1,
                completedItems: 2,
                nextItemId: null,
            }),
        );

        expect(h.startHeartbeat).toHaveBeenCalledTimes(1);

        expect(h.recover).toHaveBeenCalledTimes(3);

        expect(h.releaseLease).toHaveBeenCalledTimes(1);

        expect(h.heartbeatHandle.stop).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 02：任务已经全部完成
    // -------------------------------------------------

    it('任务已经全部完成时不应该再次执行 Processor', async () => {

        const h = createHarness([
            makeSnapshot(1, ['A']),
        ]);

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('completed');

        expect(result.completedItems).toBe(1);

        expect(h.process).not.toHaveBeenCalled();

        expect(h.commitCompletedItem).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // Test 03：获取 Lease 失败
    // -------------------------------------------------

    it('获取 Lease 失败时不应该执行任务', async () => {

        const h = createHarness();

        h.acquireLease.mockResolvedValueOnce(null);

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('lease_unavailable');

        expect(h.startHeartbeat).not.toHaveBeenCalled();

        expect(h.recover).not.toHaveBeenCalled();

        expect(h.process).not.toHaveBeenCalled();

        expect(h.releaseLease).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // Test 04：Heartbeat 启动失败
    // -------------------------------------------------

    it('Heartbeat 启动失败时应该释放已经获取的 Lease', async () => {

        const h = createHarness();

        h.startHeartbeat.mockImplementationOnce(() => {
            throw new Error('Heartbeat start failed');
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('failed');

        expect(result.error).toContain('Heartbeat start failed');

        expect(h.recover).not.toHaveBeenCalled();

        expect(h.process).not.toHaveBeenCalled();

        expect(h.releaseLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 05：Recovery 返回 null
    // -------------------------------------------------

    it('Recovery 返回 null 时应该判定 Lease 已经丢失', async () => {

        const h = createHarness([null]);

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('lease_lost');

        expect(result.error).toContain('Lease');

        expect(h.process).not.toHaveBeenCalled();

        expect(h.heartbeatHandle.stop).toHaveBeenCalledTimes(1);

        expect(h.releaseLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 06：Recovery 抛出异常
    // -------------------------------------------------

    it('Recovery 抛出异常时应该正确清理资源', async () => {

        const h = createHarness();

        h.recover.mockRejectedValueOnce(
            new Error('Recovery database error'),
        );

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('failed');

        expect(result.error).toContain('Recovery database error');

        expect(h.process).not.toHaveBeenCalled();

        expect(h.heartbeatHandle.stop).toHaveBeenCalledTimes(1);

        expect(h.releaseLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 07：Processor 处理失败
    // -------------------------------------------------

    it('Processor 失败时应该提交失败结果', async () => {

        const logger = vi.fn<RuntimeLogger>();
        const h = createHarness(undefined, undefined, logger);

        h.process.mockRejectedValueOnce(
            new Error('Processor execution failed'),
        );

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('failed');

        expect(result.error).toContain('Processor execution failed');

        expect(h.commitFailedItem).toHaveBeenCalledWith(
            expect.objectContaining({
                taskId: 'task-1',
                itemId: 'item-1',
                errorMessage: 'Processor execution failed',
                expectedCheckpointVersion: 0,
                completedItems: 0,
            }),
        );

        expect(h.commitCompletedItem).not.toHaveBeenCalled();

        expect(logger).toHaveBeenCalledWith(expect.objectContaining({
            event: 'runtime.execution.interrupted',
            level: 'error',
            status: 'failed',
            phase: 'processing',
            itemId: 'item-1'
        }));
    });


    // -------------------------------------------------
    // Test 08：失败提交时 Lease 丢失
    // -------------------------------------------------

    it('失败结果提交时发现 Lease 丢失应该返回 lease_lost', async () => {

        const h = createHarness();

        h.process.mockRejectedValueOnce(
            new Error('Processor failed'),
        );

        h.commitFailedItem.mockResolvedValueOnce({
            status: 'lease_lost',
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('lease_lost');

        expect(result.error).toContain('Lease 已失效');
    });


    // -------------------------------------------------
    // Test 09：失败提交时 Checkpoint 冲突
    // -------------------------------------------------

    it('失败结果提交时发生 Checkpoint 冲突应该返回 failed', async () => {

        const logger = vi.fn<RuntimeLogger>();
const h = createHarness(undefined, undefined, logger);

        h.process.mockRejectedValueOnce(
            new Error('Processor failed'),
        );

        h.commitFailedItem.mockResolvedValueOnce({
            status: 'checkpoint_conflict',
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('failed');

        expect(result.error).toContain('Checkpoint 版本冲突');
    });


    // -------------------------------------------------
    // Test 10：处理期间 Heartbeat 丢失
    // -------------------------------------------------

    it('Processor 执行期间 Lease 丢失时不允许提交成功结果', async () => {

        const h = createHarness();

        h.process.mockImplementationOnce(async ({ signal }) => {

            const lostState = makeHeartbeatState(
                'lease_lost',
                'Lease ownership lost',
            );

            h.setHeartbeatState(lostState);

            h.getHeartbeatCallbacks()?.onLeaseLost?.(lostState);

            expect(signal.aborted).toBe(true);

            return {
                result: 'processed-result',
            };
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('lease_lost');

        expect(h.commitCompletedItem).not.toHaveBeenCalled();

        expect(h.commitFailedItem).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // Test 11：成功提交时 Lease 丢失
    // -------------------------------------------------

    it('成功提交时发现 Lease 丢失应该停止执行', async () => {

        const h = createHarness();

        h.commitCompletedItem.mockResolvedValueOnce({
            status: 'lease_lost',
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('lease_lost');

        expect(result.completedItems).toBe(0);

        expect(h.commitCompletedItem).toHaveBeenCalledTimes(1);

        expect(h.process).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 12：成功提交时 Checkpoint 冲突
    // -------------------------------------------------

    it('成功提交时发生 Checkpoint 冲突应该停止执行', async () => {

        const h = createHarness();

        h.commitCompletedItem.mockResolvedValueOnce({
            status: 'checkpoint_conflict',
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('failed');

        expect(result.completedItems).toBe(0);

        expect(result.error).toContain('Checkpoint 版本冲突');

        expect(h.process).toHaveBeenCalledTimes(1);

        expect(h.recover).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 13：Recovery Snapshot 异常
    // -------------------------------------------------

    it('Recovery Snapshot 的 taskId 不一致时应该拒绝执行', async () => {

        const snapshot = makeSnapshot(0);

        const invalidSnapshot = {
            ...snapshot,

            task: {
                ...snapshot.task,
                taskId: 'another-task',
            },
        } as RuntimeRecoverySnapshot;

        const h = createHarness([
            invalidSnapshot,
        ]);

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('failed');

        expect(result.error).toContain('taskId 不一致');

        expect(h.process).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // Test 14：观察回调异常
    // -------------------------------------------------

    it('阶段观察回调异常不应该破坏 Runtime 执行', async () => {

        const h = createHarness();

        const result = await h.executor.execute(
            INPUT,
            {
                onPhaseChanged: () => {
                    throw new Error('Observer error');
                },
            },
        );

        expect(result.status).toBe('completed');

        expect(result.completedItems).toBe(1);
    });


    // -------------------------------------------------
    // Test 15：防止重复执行
    // -------------------------------------------------

    it('同一个 Executor 不允许重复执行同一个任务', async () => {

        const h = createHarness();

        let resolveProcessing!: (
            value: { result: string },
        ) => void;

        let notifyStarted!: () => void;

        const processingStarted = new Promise<void>(
            resolve => {
                notifyStarted = resolve;
            },
        );

        const pendingProcessing = new Promise<{ result: string }>(
            resolve => {
                resolveProcessing = resolve;
            },
        );

        h.process.mockImplementationOnce(async () => {

            notifyStarted();

            return pendingProcessing;
        });

        const firstExecution =
            h.executor.execute(INPUT);

        await processingStarted;

        await expect(
            h.executor.execute(INPUT),
        ).rejects.toThrow('已经在当前 Runtime 中执行');

        resolveProcessing({
            result: 'processed-result',
        });

        const result = await firstExecution;

        expect(result.status).toBe('completed');

        expect(h.process).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 16：Heartbeat 清理失败
    // -------------------------------------------------

    it('Heartbeat 停止失败时仍然应该释放 Lease', async () => {

        const h = createHarness();

        h.heartbeatHandle.stop = vi.fn(() => {
            throw new Error('Heartbeat stop failed');
        });

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('completed');

        expect(result.cleanupError).toContain('Heartbeat 停止失败');

        expect(h.releaseLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 17：Lease 释放失败
    // -------------------------------------------------

    it('Lease 释放异常时应该记录 cleanupError', async () => {

        const logger = vi.fn<RuntimeLogger>();
        const h = createHarness(undefined, undefined, logger);

        h.releaseLease.mockRejectedValueOnce(
            new Error('Lease release failed'),
        );

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('completed');

        expect(result.cleanupError).toContain('Lease 释放失败');

        expect(h.heartbeatHandle.stop).toHaveBeenCalledTimes(1);

        expect(h.releaseLease).toHaveBeenCalledTimes(1);

        expect(logger).toHaveBeenCalledWith(expect.objectContaining({
            event: 'runtime.execution.cleanup_failed',
            operation: 'release_lease'
        }));
        expect(logger).not.toHaveBeenCalledWith(expect.objectContaining({
            event: 'runtime.execution.interrupted'
        }));
    });

    // -------------------------------------------------
    // Test 18：外部取消
    // -------------------------------------------------

    it('外部取消时不应该提交任务结果', async () => {

        const h = createHarness();

        const controller = new AbortController();

        let notifyStarted!: () => void;

        const processingStarted = new Promise<void>(
            resolve => {
                notifyStarted = resolve;
            }
        );

        h.process.mockImplementationOnce(
            async ({ signal }) => {

                notifyStarted();

                return new Promise<{ result: string }>(
                    (_resolve, reject) => {

                        signal.addEventListener(
                            'abort',
                            () => reject(signal.reason),
                            { once: true }
                        );
                    }
                );
            }
        );

        const execution =
            h.executor.execute({
                ...INPUT,
                signal: controller.signal
            });

        await processingStarted;

        controller.abort(
            new Error('用户主动取消')
        );

        const result = await execution;

        expect(result.status).toBe('cancelled');

        expect(result.error).toContain('用户主动取消');

        expect(h.commitCompletedItem).not.toHaveBeenCalled();

        expect(h.commitFailedItem).not.toHaveBeenCalled();

        expect(h.heartbeatHandle.stop).toHaveBeenCalledTimes(1);

        expect(h.releaseLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // Test 19：执行超时
    // -------------------------------------------------

    it('Runtime 超时后应该停止提交任务结果', async () => {

        const logger = vi.fn<RuntimeLogger>();
        const h = createHarness(undefined, undefined, logger);

        h.process.mockImplementationOnce(
            async ({ signal }) => {

                return new Promise<{ result: string }>(
                    (_resolve, reject) => {

                        signal.addEventListener(
                            'abort',
                            () => reject(signal.reason),
                            { once: true }
                        );
                    }
                );
            }
        );

        const result = await h.executor.execute({
            ...INPUT,
            timeoutMs: 30
        });

        expect(result.status).toBe('timed_out');

        expect(result.error).toContain('30ms');

        expect(h.commitCompletedItem).not.toHaveBeenCalled();

        expect(h.commitFailedItem).not.toHaveBeenCalled();

        expect(h.releaseLease).toHaveBeenCalledTimes(1);
        expect(logger).toHaveBeenCalledWith(expect.objectContaining({
            event: 'runtime.execution.interrupted',
            level: 'warn',
            status: 'timed_out'
        }));
    });


    // -------------------------------------------------
    // Test 20：执行之前已经取消
    // -------------------------------------------------

    it('已经取消的任务不应该获取 Lease', async () => {

        const logger = vi.fn<RuntimeLogger>();
        const h = createHarness(undefined, undefined, logger);

        const controller = new AbortController();

        controller.abort(
            new Error('任务已经取消')
        );

        const result = await h.executor.execute({
            ...INPUT,
            signal: controller.signal
        });

        expect(result.status).toBe('cancelled');

        expect(h.acquireLease).not.toHaveBeenCalled();

        expect(h.startHeartbeat).not.toHaveBeenCalled();

        expect(h.process).not.toHaveBeenCalled();

        expect(logger).toHaveBeenCalledWith(expect.objectContaining({
            event: 'runtime.execution.interrupted',
            level: 'warn',
            status: 'cancelled'
        }));
    });

    it(
        'Persistence确认任务项已经提交时应该继续恢复任务',
        async () => {

            const h = createHarness();

            h.commitCompletedItem.mockResolvedValueOnce({
                status: 'already_committed'
            });


            const result =
                await h.executor.execute(INPUT);


            expect(result.status).toBe('completed');

            expect(result.completedItems).toBe(1);

            expect(h.process).toHaveBeenCalledTimes(1);

            expect(h.commitCompletedItem).toHaveBeenCalledTimes(1);

            expect(h.recover).toHaveBeenCalledTimes(2);

            expect(h.releaseLease).toHaveBeenCalledTimes(1);
        }
    );

    it.each([
        { lease: LEASE, status: 'completed', level: 'info' },
        { lease: null, status: 'lease_unavailable', level: 'warn' }
    ] as const)('记录执行开始和结束（$status）', async ({ lease, status, level }) => {
        const logger = vi.fn<RuntimeLogger>();
        const h = createHarness(
            [makeSnapshot(0, ['A']), makeSnapshot(1, ['A'])],
            lease,
            logger
        );


        const result = await h.executor.execute(INPUT);
        expect(result.status).toBe(status);

        const calls = logger.mock.calls;
        expect(calls.length).toBeGreaterThan(2);

        const firstEvent = calls[0][0];
        const lastEvent = calls[calls.length - 1][0];

        expect(firstEvent).toEqual({
            event: 'runtime.execution.started',
            level: 'info',
            timestamp: result.startedAt,
            taskId: result.taskId,
            leaseOwner: result.leaseOwner,
            executionId: expect.any(String)
        });

        expect(lastEvent).toEqual({
            event: 'runtime.execution.finished',
            level,
            timestamp: result.finishedAt,
            taskId: result.taskId,
            leaseOwner: result.leaseOwner,
            executionId: firstEvent.executionId,
            status,
            completedItems: result.completedItems,
            cleanupFailed: false
        });
    });

    it('日志写入失败时仍完成任务并释放 Lease', async () => {
        const logger = vi.fn<RuntimeLogger>(() => {
            throw new Error('log sink unavailable');
        });
        const h = createHarness(
            [makeSnapshot(0, ['A']), makeSnapshot(1, ['A'])],
            LEASE,
            logger
        );

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('completed');
        expect(result.completedItems).toBe(1);
        expect(h.releaseLease).toHaveBeenCalledTimes(1);
        expect(logger).toHaveBeenCalled();
    });

    it('按执行 ID 串起阶段，并区分同一任务的两次执行', async () => {
        const logger = vi.fn<RuntimeLogger>();

        const run = async () => {
            logger.mockClear();
            const h = createHarness(
                [makeSnapshot(0, ['A']), makeSnapshot(1, ['A'])],
                LEASE,
                logger
            );

            const result = await h.executor.execute(INPUT);
            expect(result.status).toBe('completed');
            return logger.mock.calls.map(([event]) => event);
        };

        const first = await run();
        const second = await run();

        expect(first[0].executionId).not.toBe(second[0].executionId);

        for (const events of [first, second]) {
            const executionId = events[0].executionId;
            expect(events.every(event => event.executionId === executionId)).toBe(true);

            const phases = events.flatMap(event =>
                event.event === 'runtime.execution.phase_changed' ? [event.phase] : []
            );

            expect(phases.slice(0, 3)).toEqual([
                'acquiring_lease', 'recovering', 'processing'
            ]);
            expect(phases.filter(phase => phase !== 'recovering')).toEqual([
                'acquiring_lease', 'processing', 'committing', 'cleaning_up'
            ]);
            expect(events[events.length - 1].event).toBe('runtime.execution.finished');
        }
    });

    it('Runtime 执行结束后可以查询指标', async () => {
        const metrics = createRuntimeMetrics();
        const h = createHarness(undefined, undefined, metrics.record);

        const result = await h.executor.execute(INPUT);

        expect(result.status).toBe('completed');
        expect(metrics.snapshot()).toMatchObject({
            finishedCount: 1,
            byStatus: { completed: 1 },
            successRate: 1
        });
    });

    it('将成功执行的真实事件渲染为一条时间线', async () => {
        const events: RuntimeLogEvent[] = [];
        const h = createHarness(undefined, undefined, event => {
            events.push(event);
        });

        await h.executor.execute(INPUT);

        const timeline = formatRuntimeTimeline(events, events[0].executionId);

        expect(timeline).toContain('任务 task-1');
        expect(timeline).toMatch(
            /started[\s\S]*acquiring_lease[\s\S]*processing \[item-1\][\s\S]*committing[\s\S]*cleaning_up/
        );
        expect(timeline).toContain('finished: completed · 已完成 1 项');
    });

    it('将任务中断和清理失败显示为独立的时间线事件', async () => {
        const events: RuntimeLogEvent[] = [];
        const h = createHarness(undefined, undefined, event => {
            events.push(event);
        });

        h.process.mockRejectedValueOnce(new Error('Processor failed'));
        h.releaseLease.mockRejectedValueOnce(new Error('Lease release failed'));

        await h.executor.execute(INPUT);

        const executionId = events[0].executionId;
        const timeline = formatRuntimeTimeline(events, executionId);

        expect(timeline).toMatch(
            /interrupted: failed \(processing\)[\s\S]*cleaning_up[\s\S]*cleanup_failed: release_lease[\s\S]*finished: failed/
        );
    });

});
