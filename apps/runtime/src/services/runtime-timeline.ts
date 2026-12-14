import type { RuntimeLogEvent } from './runtime-logger.js';

function elapsedMs(from: string, to: string): number {
    return Math.max(0, Date.parse(to) - Date.parse(from));
}

export function formatRuntimeTimeline(
    events: readonly RuntimeLogEvent[],
    executionId: string
): string {
    const trace = events.filter(event => event.executionId === executionId);
    const start = trace.find(event => event.event === 'runtime.execution.started');

    if (!start) {
        return `执行 ${executionId} 缺少开始事件`;
    }

    const phases = trace.filter(event =>
        event.event === 'runtime.execution.phase_changed'
    );
    const finish = trace.find(event =>
        event.event === 'runtime.execution.finished'
    );

    const lines = [`执行 ${executionId} · 任务 ${start.taskId}`];
    let phaseIndex = 0;

    for (const event of trace) {
        const offset = `+${elapsedMs(start.timestamp, event.timestamp)}ms`;

        switch (event.event) {
            case 'runtime.execution.started':
                lines.push(`${offset} started`);
                break;

            case 'runtime.execution.phase_changed': {
                phaseIndex += 1;
                const boundary = phases[phaseIndex] ?? finish;
                const item = event.itemId === null ? '' : ` [${event.itemId}]`;
                const duration = boundary
                    ? `${elapsedMs(event.timestamp, boundary.timestamp)}ms`
                    : '待结束';

                lines.push(`${offset} ${event.phase}${item} (${duration})`);
                break;
            }

            case 'runtime.execution.interrupted':
                lines.push(`${offset} interrupted: ${event.status} (${event.phase})`);
                break;

            case 'runtime.execution.cleanup_failed':
                lines.push(`${offset} cleanup_failed: ${event.operation}`);
                break;

            case 'runtime.execution.finished':
                lines.push(
                    `${offset} finished: ${event.status} · 已完成 ${event.completedItems} 项`
                );
                break;
        }
    }

    return lines.join('\n');
}