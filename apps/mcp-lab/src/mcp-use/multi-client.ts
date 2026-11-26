import { MCPClient } from '@mcp-use/client';
import { text } from 'stream/consumers';
import { email } from 'zod';
import type { User } from './database-server.js';

async function main(): Promise<void> {

    const client = new MCPClient({
        mcpServers: {
            local: {
                url: 'http://localhost:3104/mcp'
            },

            db: {
                url: 'http://localhost:3105/mcp'
            }
        }
    });

    //await server.listen(3101);

    try {
        await client.createAllSessions();
        const local_session = client.getSession('local');
        if(!local_session) {
            throw new Error('local_session is Null')
        }
        if(local_session?.isConnected === false){
            // 很多 SDK 会提供类似 isConnected 的属性
            throw new Error('local_session connection failed');
        }

        const db_session = client.getSession('db')
        if(!db_session) {
            throw new Error('db_session is Null')
        }
        if(db_session?.isConnected === false){
            // 很多 SDK 会提供类似 isConnected 的属性
            throw new Error('db_session connection failed');
        }

        const localTools = await local_session.listTools();
        for(const localtool of localTools) {
            console.log(localtool.name, localtool.description);
        }

        const dbTools = await db_session.listTools();
        for(const tool of dbTools) {
            console.log(tool.name, tool.description);
        }

        console.log(
            'Local Server:',
            localTools.map(item => item.name)
        );

        console.log(
            'Database Server:',
            dbTools.map(item => item.name)
        );

        const repeatRet = await local_session.callTool(
            'repeat_text',
            {
                text: 'test',
                repeat: 3
            }
        )
        console.log('repeat_text:', repeatRet);
        if(repeatRet.structuredContent === undefined) {
            console.error('❌ 没有返回 structuredContent');
        } else {
            console.log('✅ structuredContent 存在');
        }

        const calRet = await local_session.callTool(
            'calculate',
            {
                arg1: 20,
                arg2: 30,
                op: 'add'
            }
        )
        console.log('calculate:', calRet);
        if(calRet.structuredContent === undefined) {
            console.error('❌ 没有返回 structuredContent');
        } else {
            console.log('✅ structuredContent 存在');
        }
        
        const queryRet = await db_session.callTool(
            'QueryUser',
            {
                username: 'alice'
            }
        )
        console.log('QueryUser:', queryRet);
        if(queryRet.structuredContent === undefined) {
            console.error('❌ 没有返回 structuredContent');
        } else {
            console.log('✅ structuredContent 存在');
        }

        const insertUser = {
            username: 'charlie',
            email: 'charlie@example.com',
            age: 30
        };

        const insertRet = await db_session.callTool(
            'InsertUser',
            {
                userInfo: insertUser
            }
        )
        console.log('InsertUser:', insertRet);
        if(insertRet.structuredContent === undefined) {
            console.error('❌ 没有返回 structuredContent');
        } else {
            console.log('✅ structuredContent 存在');
        }
    } catch(error) {
        console.error('执行失败:', error);
    }finally {
        await client.close();
    }
}

main().catch(console.error);