
import { MCPAgent } from '@mcp-use/agent/langchain';
import { MCPClient } from '@mcp-use/client';
import { ChatDeepSeek } from '@langchain/deepseek';

async function main(): Promise<void> {

    // 1. 检查 API Key
    const apiKey = process.env.DEEPSEEK_API_KEY;

    if (!apiKey) {
        throw new Error('DEEPSEEK_API_KEY 未配置');
    }

    // 2. 创建 DeepSeek 模型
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

    // 3. 创建 MCP Client
    const client = new MCPClient({
        mcpServers: {
            local: {
                url: 'http://127.0.0.1:3107/mcp'
            }
        }
    });

    // 4. 创建 MCP Agent
    const agent = new MCPAgent({
        llm,
        client,
        maxSteps: 5
    });

    try {

        // 5. 初始化 Agent
        await agent.initialize();

        console.log('Agent Initialized');

        // 6. 提交自然语言任务
        const result = await agent.run({
            prompt: `
请完成以下任务：

1. 调用 cal_repeat 工具计算 20 + 10, repeat 设置为 3。
2. 最后向用户报告工具的执行结果。

必须按照顺序调用工具。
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
