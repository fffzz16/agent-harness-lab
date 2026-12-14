import { expect, it, vi } from 'vitest';
import {
    runKnowledgeSummary,
    type KnowledgeSkills
} from './knowledge-skills.js';
import { createTextModelAdapter } from './models/model-adapter.js';
import { knowledgeScenarios } from './testing/knowledge-scenarios.js';
import { createKnowledgeSearchCaller } from './knowledge-search-caller.js';
import { evaluateKnowledgeScenario } from './testing/knowledge-scenario-runner.js';

const query = { path: '.', name: 'architecture.md' };
const document = {
    documentId: 'architecture',
    documentContent: '测试文档正文'
};

it('把加载得到的文档交给摘要 Skill，并返回摘要', async () => {
    const loadDocument = vi.fn(async () => document);
    const summarizeDocument = vi.fn(async () => '测试摘要');

    await expect(
        runKnowledgeSummary(query, { loadDocument, summarizeDocument })
    ).resolves.toBe('测试摘要');

    expect(loadDocument).toHaveBeenCalledExactlyOnceWith(query);
    expect(summarizeDocument).toHaveBeenCalledExactlyOnceWith(document);
});

it('加载失败时原样返回错误，摘要 Skill 不启动', async () => {
    const failure = new Error('未找到目标文档');
    const loadDocument = vi.fn(async () => { throw failure; });
    const summarizeDocument = vi.fn(async () => '测试摘要');

    await expect(
        runKnowledgeSummary(query, { loadDocument, summarizeDocument })
    ).rejects.toMatchObject({
        code: 'skill_failed',
        step: 'load_document',
        cause: failure
    });

    expect(summarizeDocument).not.toHaveBeenCalled();
});

it('只有一步预算时完成加载，但不启动摘要', async () => {
    const loadDocument = vi.fn(async () => document);
    const summarizeDocument = vi.fn(async () => '测试摘要');

    await expect(
        runKnowledgeSummary(query, { loadDocument, summarizeDocument }, 1)
    ).rejects.toMatchObject({
        code: 'step_limit',
        step: 'summarize_document'
    });

    expect(loadDocument).toHaveBeenCalledExactlyOnceWith(query);
    expect(summarizeDocument).not.toHaveBeenCalled();
});

it('权限拒绝时停止，MCP 请求和摘要都不启动', async () => {
    const send = vi.fn(async () => ({ content: [] }));
    const callSearch = createKnowledgeSearchCaller('test-run', send);
    const summarizeDocument = vi.fn(async () => '测试摘要');

    await expect(
        runKnowledgeSummary({ ...query, name: 'notes.md' }, {
            async loadDocument(target) {
                await callSearch({
                    name: 'search_file',
                    arguments: { path: target.path, name: target.name }
                });
                return document;
            },
            summarizeDocument
        })
    ).rejects.toMatchObject({
        code: 'permission_denied',
        step: 'load_document'
    });

    expect(send).not.toHaveBeenCalled();
    expect(summarizeDocument).not.toHaveBeenCalled();
});

it('摘要失败时记录摘要步骤，且只尝试一次', async () => {
    const failure = new Error('模型调用失败');
    const loadDocument = vi.fn(async () => document);
    const summarizeDocument = vi.fn(async () => { throw failure; });

    await expect(
        runKnowledgeSummary(query, { loadDocument, summarizeDocument })
    ).rejects.toMatchObject({
        code: 'skill_failed',
        step: 'summarize_document',
        cause: failure
    });

    expect(summarizeDocument).toHaveBeenCalledExactlyOnceWith(document);
});

it.each(knowledgeScenarios)('$id', async scenario => {
    const result = await evaluateKnowledgeScenario(scenario);

    expect(result.observed).toEqual(scenario.expected);
    expect(result.calls).toEqual(scenario.calls);
    expect(result.passed).toBe(true);
});

it('实际调用次数与预期不符时，评测判定场景失败', async () => {
    const success = knowledgeScenarios.find(scenario => scenario.id === 'success');
    if (!success) {
        throw new Error('缺少正常完成场景');
    }

    const result = await evaluateKnowledgeScenario({
        ...success,
        calls: [1, 0, 1]
    });

    expect(result.observed.outcome).toBe('completed');
    expect(result.checks.calls).toBe(false);
    expect(result.passed).toBe(false);
});

it.each([
    {
        id: 'one-step-budget',
        expectedLast: {
            step: 'summarize_document',
            state: 'blocked',
            code: 'step_limit'
        },
        expectedModelError: null
    },
    {
        id: 'model-failure',
        expectedLast: {
            step: 'summarize_document',
            state: 'failed',
            code: 'skill_failed'
        },
        expectedModelError: 'provider_failed'
    }
])('$id：记录可区分的停止事件', async testCase => {
    const scenario = knowledgeScenarios.find(item => item.id === testCase.id);
    if (!scenario) {
        throw new Error(`缺少评测场景：${testCase.id}`);
    }

    const result = await evaluateKnowledgeScenario(scenario);

    expect(result.passed).toBe(true);
    expect(result.trace.at(-1)).toEqual(testCase.expectedLast);
    expect(result.modelErrorCode).toBe(testCase.expectedModelError);

    const summaryStarted = result.trace.some(event =>
        event.step === 'summarize_document' && event.state === 'started'
    );
    expect(summaryStarted).toBe(testCase.id === 'model-failure');
});
