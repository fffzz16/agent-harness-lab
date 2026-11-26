import { MCPAgent } from '@mcp-use/agent/langchain';
import { MCPClient } from '@mcp-use/client';
import { ChatDeepSeek } from '@langchain/deepseek';

// 1. 调用 cal_repeat 工具计算 20 + 10, repeat 设置为 3。
// 1. 调用 cal_repeat 工具计算 20 / 0, repeat 设置为 3。
// 1. 调用 cal_repeat 工具计算 20 - 0, repeat 设置为 2。
// 1. 调用 cal_repeat 工具计算 20 + 10, repeat 设置为 -1。

async function main(): Promise<void> {
    
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if(!apiKey) {
        throw new Error('DEEPSEEK_API_KEY 未配置');
    }

    const llm = new ChatDeepSeek({
        apiKey,
        model: 'deepseek-flash',
        temperature: 0,

        // 本次练习关闭思考模式
        modelKwargs: {
            thinking: {
                type: 'disabled'
            }
        }
    });

    const client = new MCPClient({
        mcpServers: {
            local: {
                url: 'http://127.0.0.1:3107/mcp'
            }
        }
    });

    const agent = new MCPAgent({
        llm,
        client,
        maxSteps: 5
    });

    try {
        // 5. 初始化 Agent
        await agent.initialize();

        console.log('Agent Initialized');

        const result = await agent.run({
            prompt: `
                1. 调用 cal_repeat 工具计算 20 + 10, repeat 设置为 3。
                2. 调用 cal_repeat 工具计算 20 / 0, repeat 设置为 3。
                3. 调用 cal_repeat 工具计算 20 - 0, repeat 设置为 2。
                4. 调用 cal_repeat 工具计算 20 + 10, repeat 设置为 -1。
                5. 最后向用户报告工具的四次执行结果。
            `
        });

        // 7. 输出最终结果
        console.log('\n===== Agent Result =====');
        console.log(result);

    } finally {
        // 8. 关闭 Agent 和其管理的 Client
        await agent.close();

        console.log('Agent Closed');
    }

}

main().catch((error: unknown) => {
    console.error('Agent Execution Failed:', error);
    process.exitCode = 1;
});
