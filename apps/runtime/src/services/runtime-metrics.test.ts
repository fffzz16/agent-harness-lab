import { expect, it } from 'vitest';
import { createRuntimeMetrics } from './runtime-metrics.js';
import type { RuntimeLogEvent } from './runtime-logger.js';

it('按执行 ID 汇总结果，并累加重复阶段的耗时', () => {
    const metrics = createRuntimeMetrics();

    const context = (executionId: string, ms: number) => ({
        executionId,
        timestamp: new Date(ms).toISOString(),
        taskId: 'task-1',
        leaseOwner: 'runtime-1'
    });

    const phase = (
        executionId: string,
        ms: number,
        name: Extract<
            RuntimeLogEvent,
            { event: 'runtime.execution.phase_changed' }
        >['phase']
    ) => metrics.record({
        ...context(executionId, ms),
        event: 'runtime.execution.phase_changed',
        level: 'info',
        phase: name,
        itemId: null
    });

    metrics.record({
        ...context('run-1', 0),
        event: 'runtime.execution.started',
        level: 'info'
    });
    phase('run-1', 0, 'recovering');

    metrics.record({
        ...context('run-2', 5),
        event: 'runtime.execution.started',
        level: 'info'
    });

    phase('run-1', 10, 'processing');
    phase('run-1', 30, 'recovering');

    const completed = {
        ...context('run-1', 35),
        event: 'runtime.execution.finished',
        level: 'info',
        status: 'completed',
        completedItems: 1,
        cleanupFailed: false
    } as const;

    metrics.record(completed);
    metrics.record(completed);

    metrics.record({
        ...context('run-2', 45),
        event: 'runtime.execution.finished',
        level: 'warn',
        status: 'timed_out',
        completedItems: 0,
        cleanupFailed: false
    });

    expect(metrics.snapshot()).toEqual({
        finishedCount: 2,
        byStatus: { completed: 1, timed_out: 1 },
        successRate: 0.5,
        totalDurationMs: 75,
        phaseDurationMs: { recovering: 15, processing: 20 }
    });
});