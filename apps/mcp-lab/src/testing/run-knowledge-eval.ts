import { evaluateKnowledgeScenario } from './knowledge-scenario-runner.js';
import { knowledgeScenarios } from './knowledge-scenarios.js';

async function main(): Promise<void> {
    const results = await Promise.all(
        knowledgeScenarios.map(evaluateKnowledgeScenario)
    );

    console.table(results.map(result => ({
        scenario: result.id,
        passed: result.passed,
        outcome: result.observed.outcome,
        stopCode: result.observed.outcome === 'stopped'
            ? result.observed.code
            : '-',
        stopStep: result.observed.outcome === 'stopped'
            ? result.observed.step
            : '-',
        steps: result.stepsUsed,
        searchCalls: result.calls[1]
    })));

    const passed = results.filter(result => result.passed).length;
    const completed = results.filter(result =>
        result.observed.outcome === 'completed'
    ).length;

    console.log(`场景通过：${passed}/${results.length}`);
    console.log(`任务完成：${completed}/${results.length}`);

    for (const result of results.filter(result =>
        result.observed.outcome !== 'completed' || !result.passed
    )) {
        const timeline = result.trace.map(event => {
            const reason = 'code' in event ? ` (${event.code})` : '';
            return `${event.step}:${event.state}${reason}`;
        }).join(' → ');

        const modelReason = result.modelErrorCode
            ? ` · 模型原因 ${result.modelErrorCode}`
            : '';

        console.log(
            `${result.id}: ${timeline || '执行前停止，未启动 Skill'}${modelReason}`
        );
    }

    if (passed !== results.length) {
        process.exitCode = 1;
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});