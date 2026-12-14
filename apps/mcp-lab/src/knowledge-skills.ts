import type { KnowledgeSearchQuery } from './knowledge-document.js';

import { ToolPermissionDeniedError } from '@agent-harness/permission';

export interface LoadedKnowledgeDocument {
    documentId: string;
    documentContent: string;
}

export interface KnowledgeSkills {
    loadDocument(query: KnowledgeSearchQuery): Promise<LoadedKnowledgeDocument>;
    summarizeDocument(document: LoadedKnowledgeDocument): Promise<string>;
}

type KnowledgeStep = 'load_document' | 'summarize_document';

type KnowledgeStopCode =
    | 'step_limit'
    | 'permission_denied'
    | 'skill_failed';

export type KnowledgeStepEvent = { step: KnowledgeStep } & (
    | { state: 'started' | 'completed' }
    | { state: 'blocked'; code: 'step_limit' }
    | { state: 'failed'; code: 'permission_denied' | 'skill_failed' }
);

export class KnowledgeExecutionError extends Error {
    constructor(
        readonly code: KnowledgeStopCode,
        readonly step: KnowledgeStep,
        options?: ErrorOptions
    ) {
        super(`[${code}] ${step}`, options);
        this.name = 'KnowledgeExecutionError';
    }
}

export async function runKnowledgeSummary(
    query: KnowledgeSearchQuery,
    skills: KnowledgeSkills,
    maxSteps = 2,
    onStep?: (event: KnowledgeStepEvent) => void
): Promise<string> {
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) {
        throw new RangeError('maxSteps 必须是非负安全整数');
    }

    let stepsUsed = 0;

    function emit(event: KnowledgeStepEvent): void {
        try {
            onStep?.(event);
        } catch {
            // 记录步骤失败时，保留原有的执行结果。
        }
    }

    async function runStep<Result>(
        step: KnowledgeStep,
        execute: () => Promise<Result>
    ): Promise<Result> {
        if (stepsUsed >= maxSteps) {
            emit({ step, state: 'blocked', code: 'step_limit' });
            throw new KnowledgeExecutionError('step_limit', step);
        }

        stepsUsed += 1;
        emit({ step, state: 'started' });

        try {
            const result = await execute();
            emit({ step, state: 'completed' });
            return result;
        } catch (cause) {
            const code = cause instanceof ToolPermissionDeniedError
                ? 'permission_denied'
                : 'skill_failed';

            emit({ step, state: 'failed', code });
            throw new KnowledgeExecutionError(code, step, { cause });
        }
    }

    const document = await runStep(
        'load_document',
        () => skills.loadDocument(query)
    );

    return runStep(
        'summarize_document',
        () => skills.summarizeDocument(document)
    );
}