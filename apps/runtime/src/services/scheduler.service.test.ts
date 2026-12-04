import {
    describe,
    it,
    expect,
    vi
} from 'vitest';

import {
    RuntimeScheduler
} from './scheduler.service.js';

import type {
    RuntimeExecutionResult,
    RuntimeExecutionStatus,
    RuntimeExecutionInput,
} from '../domain/runtime.js';

// =====================================================
// 1. Result Factory
// =====================================================

function makeResult(
    taskId: string,
    status: RuntimeExecutionStatus
): RuntimeExecutionResult {

    return {

        taskId,

        leaseOwner: 'runtime-1',

        status,

        completedItems: 0,

        currentItemId: null,

        fencingToken: null,

        startedAt: '2026-12-03T00:00:00.000Z',

        finishedAt: '2026-12-03T00:00:01.000Z',

        error: null,

        cleanupError: null
    };
}


// =====================================================
// 2. Scheduler Factory
// =====================================================

function createScheduler(
    taskIds: string[],
    execute: (
        input: RuntimeExecutionInput
    ) => Promise<RuntimeExecutionResult>,
    options: {
        maxConcurrency?: number;
        maxRetries?: number;
        retryDelayMs?: number;
        now?: () => number;
    } = {}
) {

    const taskSource = {

        listRunnableTaskIds: vi.fn(
            async () => [...taskIds]
        )
    };

    const scheduler = new RuntimeScheduler({

        taskSource,

        executor: {
            execute
        },

        options: {

            leaseOwner: 'runtime-1',

            leaseDurationMs: 30_000,

            heartbeatIntervalMs: 5_000,

            maxConcurrency:
                options.maxConcurrency ?? 2,

            pollIntervalMs: 1000,

            batchSize: 20,

            maxRetries:
                options.maxRetries ?? 2,

            retryDelayMs:
                options.retryDelayMs ?? 100
        },

        now: options.now
    });

    return {
        scheduler,
        taskSource
    };
}


// =====================================================
// 3. Tests
// =====================================================

describe('RuntimeScheduler Tests', () => {


    // -------------------------------------------------
    // Test 01：并发控制
    // -------------------------------------------------

    it('不应该超过指定的最大并发数量', async () => {

        let current = 0;

        let maximum = 0;

        const execute = vi.fn(
            async (input: any) => {

                current++;

                maximum = Math.max(
                    maximum,
                    current
                );

                await new Promise(resolve =>
                    setTimeout(resolve, 10)
                );

                current--;

                return makeResult(
                    input.taskId,
                    'completed'
                );
            }
        );

        const { scheduler } =
            createScheduler(
                ['A', 'B', 'C'],
                execute,
                {
                    maxConcurrency: 2
                }
            );

        const started =
            await scheduler.runOnce();

        expect(started).toEqual(['A', 'B']);

        await scheduler.waitForIdle();

        expect(maximum).toBe(2);

        expect(execute).toHaveBeenCalledTimes(2);

        expect(
            scheduler.getState().activeCount
        ).toBe(0);
    });


    // -------------------------------------------------
    // Test 02：重复调度保护
    // -------------------------------------------------

    it('同一个任务正在执行时不应该重复调度', async () => {

        let resolveExecution!: (
            result: RuntimeExecutionResult
        ) => void;

        const execute = vi.fn(
            async (input: any) => {

                return new Promise<RuntimeExecutionResult>(
                    resolve => {

                        resolveExecution = resolve;
                    }
                );
            }
        );

        const { scheduler } =
            createScheduler(
                ['task-1'],
                execute
            );

        await scheduler.runOnce();

        // 等待 Promise 开始执行
        await Promise.resolve();

        const second =
            await scheduler.runOnce();

        expect(second).toEqual([]);

        expect(execute).toHaveBeenCalledTimes(1);

        resolveExecution(
            makeResult('task-1', 'completed')
        );

        await scheduler.waitForIdle();
    });


    // -------------------------------------------------
    // Test 03：失败重试
    // -------------------------------------------------

    it('失败任务应该按照重试间隔重新调度', async () => {

        let currentTime = 0;

        const execute = vi.fn()

            .mockResolvedValueOnce(
                makeResult('task-1', 'failed')
            )

            .mockResolvedValueOnce(
                makeResult('task-1', 'completed')
            );

        const { scheduler } =
            createScheduler(
                ['task-1'],
                execute,
                {
                    maxRetries: 2,
                    retryDelayMs: 100,
                    now: () => currentTime
                }
            );

        await scheduler.runOnce();

        await scheduler.waitForIdle();

        expect(execute).toHaveBeenCalledTimes(1);


        // 重试时间尚未到达

        const early =
            await scheduler.runOnce();

        expect(early).toEqual([]);

        expect(execute).toHaveBeenCalledTimes(1);


        // 推进模拟时间

        currentTime = 100;

        const retry =
            await scheduler.runOnce();

        expect(retry).toEqual(['task-1']);

        await scheduler.waitForIdle();

        expect(execute).toHaveBeenCalledTimes(2);
    });


    // -------------------------------------------------
    // Test 04：最大重试次数
    // -------------------------------------------------

    it('超过最大重试次数后应该停止自动重试', async () => {

        const execute = vi.fn(
            async (input: any) =>
                makeResult(
                    input.taskId,
                    'failed'
                )
        );

        const { scheduler } =
            createScheduler(
                ['task-1'],
                execute,
                {
                    maxRetries: 1,
                    retryDelayMs: 0
                }
            );

        await scheduler.runOnce();

        await scheduler.waitForIdle();

        await scheduler.runOnce();

        await scheduler.waitForIdle();

        expect(execute).toHaveBeenCalledTimes(2);

        // 第三次不允许再启动

        expect(
            await scheduler.runOnce()
        ).toEqual([]);

        expect(execute).toHaveBeenCalledTimes(2);
    });


    // -------------------------------------------------
    // Test 05：取消任务
    // -------------------------------------------------

    it('应该允许主动取消运行中的任务', async () => {

        let observedSignal: AbortSignal | undefined;

        const execute = vi.fn(
            async (input: any) => {

                observedSignal = input.signal;

                return new Promise<RuntimeExecutionResult>(
                    resolve => {

                        input.signal.addEventListener(
                            'abort',
                            () => {

                                resolve(
                                    makeResult(
                                        input.taskId,
                                        'cancelled'
                                    )
                                );
                            },
                            { once: true }
                        );
                    }
                );
            }
        );

        const { scheduler } =
            createScheduler(
                ['task-1'],
                execute
            );

        await scheduler.runOnce();

        await Promise.resolve();

        expect(
            scheduler.cancel('task-1')
        ).toBe(true);

        await scheduler.waitForIdle();

        expect(observedSignal?.aborted).toBe(true);

        expect(
            scheduler.getState().activeCount
        ).toBe(0);
    });


    // -------------------------------------------------
    // Test 06：停止 Scheduler
    // -------------------------------------------------

    it('停止 Scheduler 时应该取消运行中的任务', async () => {

        let observedSignal: AbortSignal | undefined;

        const execute = vi.fn(
            async (input: any) => {

                observedSignal = input.signal;

                return new Promise<RuntimeExecutionResult>(
                    resolve => {

                        input.signal.addEventListener(
                            'abort',
                            () => {

                                resolve(
                                    makeResult(
                                        input.taskId,
                                        'cancelled'
                                    )
                                );
                            },
                            { once: true }
                        );
                    }
                );
            }
        );

        const { scheduler } =
            createScheduler(
                ['task-1'],
                execute
            );

        await scheduler.runOnce();

        await Promise.resolve();

        await scheduler.stop();

        expect(observedSignal?.aborted).toBe(true);

        expect(
            scheduler.getState().running
        ).toBe(false);

        expect(
            scheduler.getState().activeCount
        ).toBe(0);
    });

});