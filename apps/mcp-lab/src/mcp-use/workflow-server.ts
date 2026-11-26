
import { MCPServer } from 'mcp-use';
import * as z from 'zod/v4';

// =====================================================
// 1. 定义基础契约
// =====================================================

const OpSchema = z.enum([
    'add',
    'subtract',
    'multiply',
    'divide'
]);

type CalculateOperation = z.infer<typeof OpSchema>;

// 重复次数统一约束
const RepeatSchema = z.number()
    .int()
    .min(1)
    .max(10);

// =====================================================
// 2. 定义输入契约和输出契约
// =====================================================

const CalAndRepeatInput = z.object({
    arg1: z.number(),
    arg2: z.number(),
    op: OpSchema,
    repeat: RepeatSchema
});

const CalAndRepeatOutput = z.object({
    success: z.literal(true),
    calculationResult: z.number(),
    repeatedText: z.string(),
    repeat: RepeatSchema
});

// =====================================================
// 3. Calculator Service
// =====================================================

function calculate(
    arg1: number,
    arg2: number,
    op: CalculateOperation
): number {

    let result: number;

    switch (op) {

        case 'add':
            result = arg1 + arg2;
            break;

        case 'subtract':
            result = arg1 - arg2;
            break;

        case 'multiply':
            result = arg1 * arg2;
            break;

        case 'divide':
            if (arg2 === 0) {
                throw new Error('除数不能为0');
            }

            result = arg1 / arg2;
            break;

        default: {
            const exhaustiveCheck: never = op;
            throw new Error(`未知运算类型: ${exhaustiveCheck}`);
        }
    }

    // 检查计算结果是否为有效数值
    if (!Number.isFinite(result)) {
        throw new Error('计算结果超出有效数值范围');
    }

    return result;
}

// =====================================================
// 4. Text Service
// =====================================================

function repeatText(
    text: string,
    repeat: number
): string {

    return text.repeat(repeat);
}

// =====================================================
// 5. Workflow Service
// =====================================================

function calculateThenRepeat(
    input: z.infer<typeof CalAndRepeatInput>
): z.infer<typeof CalAndRepeatOutput> {

    // Step 1：执行计算
    const calculationResult = calculate(
        input.arg1,
        input.arg2,
        input.op
    );

    // Step 2：计算成功后，才执行文本重复
    const repeatedText = repeatText(
        String(calculationResult),
        input.repeat
    );

    // Step 3：构建并校验输出
    const output = CalAndRepeatOutput.parse({
        success: true,
        calculationResult,
        repeatedText,
        repeat: input.repeat
    });

    return output;
}

// =====================================================
// 6. 创建 MCP Server
// =====================================================

const server = new MCPServer({
    name: 'workflow-server',
    version: '0.1.0'
});

// =====================================================
// 7. 注册 Workflow Tool
// =====================================================

server.tool(
    {
        name: 'cal_repeat',
        description: '先执行四则运算，再将计算结果重复指定次数',
        inputSchema: CalAndRepeatInput,
        outputSchema: CalAndRepeatOutput
    },

    async ({ arg1, arg2, op, repeat }) => {

        const result = calculateThenRepeat({
            arg1,
            arg2,
            op,
            repeat
        });

        return {
            // 面向用户阅读
            content: [
                {
                    type: 'text',
                    text:
                        `计算结果：${result.calculationResult}\n` +
                        `重复后的文本：${result.repeatedText}`
                }
            ],

            // 面向程序读取
            structuredContent: result
        };
    }
);

// =====================================================
// 8. 导出 Server
// =====================================================

export default server;
