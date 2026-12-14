import type {
    RuntimeExecutionPhase,
    RuntimeExecutionStatus
} from '../domain/runtime.js';

interface RuntimeLogContext {
    timestamp: string;
    taskId: string;
    leaseOwner: string;
    executionId: string;
}

export type RuntimeLogEvent = RuntimeLogContext & (
    | {
        event: 'runtime.execution.started';
        level: 'info';
    }
    | {
        event: 'runtime.execution.finished';
        level: 'info' | 'warn';
        status: RuntimeExecutionStatus;
        completedItems: number;
        cleanupFailed: boolean;
    }
    | {
        event: 'runtime.execution.phase_changed';
        level: 'info';
        phase: RuntimeExecutionPhase | 'cleaning_up';
        itemId: string | null;
    }
    | {
        event: 'runtime.execution.interrupted';
        level: 'warn' | 'error';
        status: Exclude<RuntimeExecutionStatus, 'completed'>;
        phase: RuntimeExecutionPhase;
        itemId: string | null;
    }
    | {
        event: 'runtime.execution.cleanup_failed';
        level: 'warn';
        operation: 'stop_heartbeat' | 'release_lease';
    }
);

export type RuntimeLogger = (event: RuntimeLogEvent) => void;

