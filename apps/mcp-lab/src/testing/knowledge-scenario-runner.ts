import { createKnowledgeSearchCaller } from '../knowledge-search-caller.js';
import {
    KnowledgeExecutionError,
    runKnowledgeSummary,
    type KnowledgeSkills
} from '../knowledge-skills.js';
import {
    ModelAdapterError,
    createTextModelAdapter
} from '../models/model-adapter.js';

import type { KnowledgeScenario } from './knowledge-scenarios.js';
import type { KnowledgeStepEvent } from '../knowledge-skills.js'



type ObservedOutcome =
    | KnowledgeScenario['expected']
    | { outcome: 'unexpected_error' };

export async function evaluateKnowledgeScenario(scenario: KnowledgeScenario) {
    const query = { path: '.', name: scenario.fileName ?? 'architecture.md' };
    const document = {
        documentId: 'architecture',
        documentContent: '测试文档正文'
    };
    const expectedText = '测试摘要';
    const simulatedFailure = new Error('模拟依赖调用失败');

    let loadCalls = 0;
    let searchCalls = 0;
    let summarizeCalls = 0;
    let modelCalls = 0;

    const callSearch = createKnowledgeSearchCaller(scenario.id, async () => {
        searchCalls += 1;
        if (scenario.fault === 'search') {
            throw simulatedFailure;
        }
        return { content: [] };
    });

    const model = createTextModelAdapter(async () => {
        modelCalls += 1;
        if (scenario.fault === 'model') {
            throw simulatedFailure;
        }
        return expectedText;
    });

    const skills: KnowledgeSkills = {
        async loadDocument(target) {
            loadCalls += 1;
            await callSearch({
                name: 'search_file',
                arguments: { path: target.path, name: target.name }
            });
            return document;
        },

        async summarizeDocument(loaded) {
            summarizeCalls += 1;
            const result = await model.generate([
                { role: 'user', content: loaded.documentContent }
            ]);
            return result.text;
        }
    };

    let observed: ObservedOutcome;
    let text: string | undefined;
    let error: unknown;
    const trace: KnowledgeStepEvent[] = [];

    try {
        text = await runKnowledgeSummary(
            query,
            skills,
            scenario.maxSteps,
            event => { trace.push(event); }
        );
        observed = { outcome: 'completed' };
    } catch (cause) {
        error = cause;

        if (cause instanceof KnowledgeExecutionError) {
            observed = { outcome: 'stopped', code: cause.code, step: cause.step };
        } else if (cause instanceof RangeError) {
            observed = { outcome: 'invalid_budget' };
        } else {
            observed = { outcome: 'unexpected_error' };
        }
    }

    const expected = scenario.expected;
    const calls = [loadCalls, searchCalls, summarizeCalls] as const;
    const cause = error instanceof KnowledgeExecutionError ? error.cause : undefined;

    const checks = {
        outcome: observed.outcome === expected.outcome,
        stop: expected.outcome !== 'stopped' || (
            observed.outcome === 'stopped' &&
            observed.code === expected.code &&
            observed.step === expected.step
        ),
        calls: calls.every((count, index) => count === scenario.calls[index]),
        modelCalls: modelCalls === scenario.calls[2],
        text: expected.outcome !== 'completed' || text === expectedText,
        cause: (
            scenario.fault !== 'search' || cause === simulatedFailure
        ) && (
            scenario.fault !== 'model' || (
                cause instanceof ModelAdapterError &&
                cause.code === 'provider_failed' &&
                cause.cause === simulatedFailure
            )
        )
    };

    return {
        id: scenario.id,
        expected,
        observed,
        calls,
        expectedCalls: scenario.calls,
        stepsUsed: loadCalls + summarizeCalls,
        checks,
        trace,
        modelErrorCode: cause instanceof ModelAdapterError ? cause.code : null,
        passed: Object.values(checks).every(Boolean)
    };
}