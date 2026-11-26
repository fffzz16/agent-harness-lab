import { MCPServer } from 'mcp-use';
import { userInfo } from 'os';
import * as z from 'zod/v4';

export type User = z.infer<typeof UserSchema>;

// 2. 修正：声明为 User 的数组
const UserSchema = z.object({
    id: z.number(),
    username: z.string(),
    email: z.string(),
    age: z.number()
});

// z.infer Schema to TS
//type User = z.infer<typeof UserSchema>;

const users: User[] = [
    { id: 1, username: 'alice', email: 'alice@example.com', age: 25 },
    { id: 2, username: 'bob', email: 'bob@example.com', age: 28 }
];

// 用户 ID
let nextId = 3;

// =====================================================
// 2. 定义输入契约和输出契约
// =====================================================

const QueryUserInput = z.object({
    username: z.string().trim().min(1, '用户名不能为空')
});

const QueryUserOutput = z.object({
    userInfo: UserSchema.nullable(),
    success: z.boolean(),
    message: z.string()
});

const InsertUserInput = z.object({
    userInfo: UserSchema.omit({
        id: true
    })
});

const InsertUserOutput = z.object({
    userId: z.number().nullable(),
    success: z.boolean(),
    message: z.string()
});

const server = new MCPServer({
    name: 'mcp-use-lab',
    version: '0.1.0'
});

server.tool(
    {
        name: 'QueryUser',
        description: 'query usr in db',
        inputSchema: QueryUserInput,
        outputSchema: QueryUserOutput
    },

    async ({username}) => {
        // 1. 查询用户
        const retUser = users.find(item => (item.username.toLowerCase() === username.toLowerCase()))
        
        // 2. 判断查询结果
        const success = retUser !== undefined;

        const output: z.infer<typeof QueryUserOutput> = {
            userInfo: retUser ?? null,
            success: success,
            message: success ? '查询成功' : '用户不存在'
        }

        // 4. 返回结果
        return {
            content: [{
                type: 'text' as const,
                text: output.message
            }],

            structuredContent: output
        };
    }
)

server.tool(
    {
        name: 'InsertUser',
        description: 'insert user to db',
        inputSchema: InsertUserInput,
        outputSchema: InsertUserOutput
    },

    async ({ userInfo }) => {

        const exists = users.some(item =>
            item.username.toLocaleLowerCase() === userInfo.username.toLowerCase()
        )
        if(exists) {
            const output: z.infer<typeof InsertUserOutput> = {
                userId: null,
                success: false,
                message: `用户名已经存在：${userInfo.username}`
            };

            return {
                content: [{
                    type: 'text' as const,
                    text: output.message
                }],

                structuredContent: output
            };
        }

        // 3. 构造新用户
        const newUser: User = {
            id: nextId,
            username: userInfo.username,
            email: userInfo.email,
            age: userInfo.age
        };

        // 4. 插入用户
        users.push(newUser);

        nextId++;

        // 5. 构造输出
        const output: z.infer<typeof InsertUserOutput> = {
            userId: newUser.id,
            success: true,
            message: '用户插入成功'
        };

        // 6. 返回结果
        return {
            content: [{
                type: 'text' as const,
                text: output.message
            }],

            structuredContent: output
        };
    }
)

export default server;