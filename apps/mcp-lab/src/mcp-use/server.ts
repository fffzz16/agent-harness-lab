import { MCPServer } from 'mcp-use';
import * as z from 'zod/v4';

// 1. 定义常量对象
export const Op = {
    Add: 'add',
    Sub: 'subtract',
    Mul: 'multiply',
    Div: 'divide'
} as const;

// =====================================================
// 2. 定义输入契约和输出契约
// =====================================================

// repeat_text 输入
const RepeatTextInput = z.object({
    text: z.string().refine(
        value => value.trim().length > 0,
        'text不能为空'
    ),      //refine wei jiao yan han shu
    repeat: z.number().int().min(1).max(10)
});

// repeat_text 输出
const RepeatTextOutput = z.object({
    result: z.string(),
    length: z.number().int().nonnegative(), 
    repeat: z.number().int().min(1).max(10)
});

// calculate 输入
const CalculateInput = z.object({
    arg1: z.number(),
    arg2: z.number(),
    op: z.enum([Op.Add, Op.Sub, Op.Mul, Op.Div])
});

// calculate 输出
const CalculateOutput = z.object({
    result: z.number(),
    operation: z.enum([Op.Add, Op.Sub, Op.Mul, Op.Div]),
    success: z.boolean()
});

const server = new MCPServer({
    name: 'mcp-use-lab',
    version: '0.1.0'
});

// =====================================================
// 4. Tool：repeat_text
// =====================================================

server.tool(
    {
        name: 'repeat_text',
        description: '重复指定文本',
        inputSchema: RepeatTextInput,
        outputSchema: RepeatTextOutput
    },

    async ({ text, repeat }) => {

        const result = text.repeat(repeat);

        // 构建输出数据
        const output = {
            result,
            length: result.length,
            repeat
        };

        return {
            // 面向用户阅读
            content: [{
                type: 'text',
                text: `重复后的文本：${result}`
            }],

            // 面向程序读取
            structuredContent: output
        };
    }
);

server.tool(
    {
        name: 'calculate',
        description: '执行四则运算',
        inputSchema: CalculateInput,
        outputSchema: CalculateOutput
    },

    async ({ arg1, arg2, op }) => {

        let result: number;

        switch (op) {

            case Op.Add:
                result = arg1 + arg2;
                break;

            case Op.Sub:
                result = arg1 - arg2;
                break;

            case Op.Mul:
                result = arg1 * arg2;
                break;

            case Op.Div:
                if (arg2 === 0) {
                    throw new Error('除数不能为0');
                }

                result = arg1 / arg2;
                break;

            default:
                throw new Error('未知操作符');
        }

        // 构建输出数据
        const output = {
            result,
            operation: op,
            success: true
        };

        return {
            content: [{
                type: 'text',
                text: `${arg1} ${op} ${arg2} = ${result}`
            }],

            structuredContent: output
        };
    }
);

// =====================================================
// 6. 导出 Server
// =====================================================

export default server;