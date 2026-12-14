import type { KnowledgeExecutionError } from '../knowledge-skills.js';

export interface KnowledgeScenario {
    id: string;
    maxSteps: number;
    fileName?: string;
    fault?: 'search' | 'model';
    expected:
        | { outcome: 'completed' }
        | { outcome: 'invalid_budget' }
        | {
            outcome: 'stopped';
            code: KnowledgeExecutionError['code'];
            step: KnowledgeExecutionError['step'];
        };
    calls: readonly [load: number, search: number, summarize: number];
}

export const knowledgeScenarios: readonly KnowledgeScenario[] = [
    {
        id: 'success',
        maxSteps: 2,
        expected: { outcome: 'completed' },
        calls: [1, 1, 1]
    },
    {
        id: 'search-failure',
        maxSteps: 2,
        fault: 'search',
        expected: { outcome: 'stopped', code: 'skill_failed', step: 'load_document' },
        calls: [1, 1, 0]
    },
    {
        id: 'one-step-budget',
        maxSteps: 1,
        expected: { outcome: 'stopped', code: 'step_limit', step: 'summarize_document' },
        calls: [1, 1, 0]
    },
    {
        id: 'permission-denied',
        maxSteps: 2,
        fileName: 'notes.md',
        expected: { outcome: 'stopped', code: 'permission_denied', step: 'load_document' },
        calls: [1, 0, 0]
    },
    {
        id: 'model-failure',
        maxSteps: 2,
        fault: 'model',
        expected: { outcome: 'stopped', code: 'skill_failed', step: 'summarize_document' },
        calls: [1, 1, 1]
    },
    {
        id: 'zero-step-budget',
        maxSteps: 0,
        expected: { outcome: 'stopped', code: 'step_limit', step: 'load_document' },
        calls: [0, 0, 0]
    },
    {
        id: 'invalid-budget',
        maxSteps: -1,
        expected: { outcome: 'invalid_budget' },
        calls: [0, 0, 0]
    }
];