import type { RuntimeExecutionStatus } from '../domain/runtime.js';
import type { RuntimeLogEvent, RuntimeLogger } from './runtime-logger.js';

type Phase = Extract<
    RuntimeLogEvent,
    { event: 'runtime.execution.phase_changed' }
>['phase'];

interface ActiveExecution {
    startedAt: number;
    phase: { name: Phase; startedAt: number } | null;
    phaseDurationMs: Map<Phase, number>;
}

export function createRuntimeMetrics() {
    const active = new Map<string, ActiveExecution>();
    const byStatus: Partial<Record<RuntimeExecutionStatus, number>> = {};
    const phaseDurationMs = new Map<Phase, number>();

    let finishedCount = 0;
    let totalDurationMs = 0;

    const record: RuntimeLogger = event => {
        if (
            event.event === 'runtime.execution.interrupted' ||
            event.event === 'runtime.execution.cleanup_failed'
        ) {
            return;
        }

        const at = Date.parse(event.timestamp);
        if (!Number.isFinite(at)) {
            return;
        }

        if (event.event === 'runtime.execution.started') {
            active.set(event.executionId, {
                startedAt: at,
                phase: null,
                phaseDurationMs: new Map()
            });
            return;
        }

        const execution = active.get(event.executionId);
        if (!execution) {
            return;
        }

        if (execution.phase) {
            const { name, startedAt } = execution.phase;
            const previous = execution.phaseDurationMs.get(name) ?? 0;
            execution.phaseDurationMs.set(
                name,
                previous + Math.max(0, at - startedAt)
            );
        }

        if (event.event === 'runtime.execution.phase_changed') {
            execution.phase = { name: event.phase, startedAt: at };
            return;
        }

        active.delete(event.executionId);
        finishedCount += 1;
        byStatus[event.status] = (byStatus[event.status] ?? 0) + 1;
        totalDurationMs += Math.max(0, at - execution.startedAt);

        for (const [phase, duration] of execution.phaseDurationMs) {
            phaseDurationMs.set(
                phase,
                (phaseDurationMs.get(phase) ?? 0) + duration
            );
        }
    };

    return {
        record,
        snapshot() {
            return {
                finishedCount,
                byStatus: { ...byStatus },
                successRate: finishedCount === 0
                    ? null
                    : (byStatus.completed ?? 0) / finishedCount,
                totalDurationMs,
                phaseDurationMs: Object.fromEntries(phaseDurationMs)
            };
        }
    };
}