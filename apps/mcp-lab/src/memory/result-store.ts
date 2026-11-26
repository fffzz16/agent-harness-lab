
import type {
    TaskItemResult,
    TaskItemResultStatus
} from './type.js';

// =====================================================
// 1. 内部数据存储
// =====================================================

const taskRets: TaskItemResult[] = [];

// =====================================================
// 2. 输入类型
// =====================================================

export type SaveResultInput =
    Omit<TaskItemResult, 'producedAt'>;

export type GetResultInput =
    Pick<TaskItemResult, 'taskId' | 'itemId'>;

// =====================================================
// 3. 辅助校验函数
// =====================================================

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' &&
        value.trim().length > 0;
}

function isValidStatus(
    value: unknown
): value is TaskItemResultStatus {

    return value === 'completed' || value === 'failed';
}

// =====================================================
// 4. 保存处理结果
// =====================================================

export function saveResult(
    input: SaveResultInput
): boolean {

    // Step 1：输入校验
    if (
        !input ||
        !isNonEmptyString(input.taskId) ||
        !isNonEmptyString(input.itemId) ||
        !isNonEmptyString(input.result) ||
        !isValidStatus(input.status)
    ) {
        return false;
    }

    const taskId = input.taskId.trim();
    const itemId = input.itemId.trim();

    // Step 2：查找已有结果
    const index = taskRets.findIndex(
        item =>
            item.taskId === taskId &&
            item.itemId === itemId
    );

    // Step 3：构建新结果
    const newResult: TaskItemResult = {
        taskId,
        itemId,
        result: input.result,
        status: input.status,
        producedAt: new Date().toISOString()
    };

    // Step 4：首次保存
    if (index === -1) {
        taskRets.push(newResult);
        return true;
    }

    const oldResult = taskRets[index];

    // Step 5：completed 结果不允许覆盖
    if (oldResult.status === 'completed') {
        return false;
    }

    // Step 6：failed 结果允许重试更新
    taskRets[index] = newResult;

    return true;
}

// =====================================================
// 5. 查询单条结果
// =====================================================

export function getResult(
    input: GetResultInput
): TaskItemResult | undefined {

    if (
        !input ||
        !isNonEmptyString(input.taskId) ||
        !isNonEmptyString(input.itemId)
    ) {
        return undefined;
    }

    const taskId = input.taskId.trim();
    const itemId = input.itemId.trim();

    const result = taskRets.find(
        item =>
            item.taskId === taskId &&
            item.itemId === itemId
    );

    return result ? { ...result } : undefined;
}

// =====================================================
// 6. 查询任务的所有结果
// =====================================================

export function getResultsByTask(
    taskId: string
): TaskItemResult[] {

    if (!isNonEmptyString(taskId)) {
        return [];
    }

    const normalizedTaskId = taskId.trim();

    return taskRets
        .filter(item => item.taskId === normalizedTaskId)
        .map(item => ({ ...item }));
}

// =====================================================
// 7. 判断是否已经完成
// =====================================================

export function hasCompletedResult(
    input: GetResultInput
): boolean {

    const result = getResult(input);

    return result?.status === 'completed';
}
