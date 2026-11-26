import { MCPClient } from '@mcp-use/client';

async function main(): Promise<void> {

    // TODO 1：创建 Client
    const client = new MCPClient({
        mcpServers: {
            local: {
                url: 'http://localhost:3101/mcp'
            }
        }
    });

    try {
        // TODO 2：建立连接
        //await client.connect('local');

        // TODO 3：获取 Session
        await client.createAllSessions();
        const session = client.getSession('local');
        if(!session) {
            throw new Error('session is Null')
        }
        if(session?.isConnected === false){
            // 很多 SDK 会提供类似 isConnected 的属性
            throw new Error('Session connection failed');
        }

        // TODO 4：获取工具列表
        const tools = await session.listTools();
        
        for (const tool of tools) {
            console.log(tool.name, tool.description);
        }

        // TODO 5：调用 repeat_text
        const result = await session.callTool(
            'repeat_text',
            {
                text: 'zp',
                repeat: 3
            }
        );
        
        // TODO 6：调用 calculate
        const ret = await session?.callTool(
            'calculate',
            {
                arg1: 20,
                arg2: 30,
                op: 'add'
            }
        );
        // TODO 7：测试除数为 0
        const divideRet = await session.callTool(
            'calculate',
            {
                arg1: 1,
                arg2: 0,
                op: 'divide'
            }
        );
        if(divideRet.isError) {
            console.error('arg2 is 0, ban')
        }

        // TODO 8：检查结果
        console.log('repeat_text:', result);
        if(result.structuredContent === undefined) {
            console.error('❌ 没有返回 structuredContent');
        } else {
            console.log('✅ structuredContent 存在');
        }
        
        console.log('calculate:', ret);
        if(ret.structuredContent === undefined) {
            console.error('❌ 没有返回 structuredContent');
        } else {
            console.log('✅ structuredContent 存在');
        }
        
        console.log('divide error:', divideRet);
    } finally {

        // TODO 9：关闭 Session
        await client.close();
    }
}

main().catch(console.error);