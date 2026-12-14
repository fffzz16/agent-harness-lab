
import type {
    TaskItemResult
} from './task-item-result.js';


// =====================================================
// 1. Recovery Input
// =====================================================

export interface RecoveryInput {

    readonly taskId: string;

    // 必须保持原始文档顺序
    readonly itemIds: readonly string[];
}


// =====================================================
// 2. Recovery Action
// =====================================================

export type RecoveryAction =
    | 'process'
    | 'retry'
    | 'completed';


// =====================================================
// 3. Recovery Plan
// =====================================================

export interface RecoveryPlan {

    // 当前任务
    readonly taskId: string;

    // 连续完成的文档数量
    readonly completedItems: number;

    // 第一个尚未完成的文档
    readonly nextItemId: string | null;

    // 下一步执行动作
    readonly nextAct: RecoveryAction;

    // 生成计划时使用的 Checkpoint 版本
    readonly expectedCheckpointVersion: number;
}


// =====================================================
// 4. Validation Helpers
// =====================================================

function isNonEmptyString(
    value: unknown
): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


function isValidVersion(
    value: unknown
): value is number {

    return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 1
    );
}


// =====================================================
// 5. Result Validation
// =====================================================

function isValidTaskItemResult(
    value: unknown
): value is TaskItemResult {

    if (
        typeof value !== 'object' ||
        value === null ||
        Array.isArray(value)
    ) {
        return false;
    }

    const item = value as Record<string, unknown>;

    const producedAt = item.producedAt;

    return (
        isNonEmptyString(item.taskId) &&
        isNonEmptyString(item.itemId) &&
        isNonEmptyString(item.result) &&

        (
            item.status === 'completed' ||
            item.status === 'failed'
        ) &&

        isNonEmptyString(producedAt) &&
        !Number.isNaN(Date.parse(producedAt))
    );
}


// =====================================================
// 6. Recovery Input Validation
// =====================================================

export function validateRecoveryInput(
    input: unknown
): input is RecoveryInput {

    // 1. 输入对象校验
    if (
        typeof input !== 'object' ||
        input === null ||
        Array.isArray(input)
    ) {
        return false;
    }

    const value = input as Record<string, unknown>;

    // 2. taskId 校验
    if (!isNonEmptyString(value.taskId)) {
        return false;
    }

    // 3. itemIds 校验
    if (
        !Array.isArray(value.itemIds) ||
        value.itemIds.length === 0
    ) {
        return false;
    }

    // 4. 文档 ID 和唯一性校验
    const seen = new Set<string>();

    for (const itemId of value.itemIds) {

        if (!isNonEmptyString(itemId)) {
            return false;
        }

        const normalizedId = itemId.trim();

        if (seen.has(normalizedId)) {
            return false;
        }

        seen.add(normalizedId);
    }

    return true;
}


// =====================================================
// 7. Build Recovery Plan
// =====================================================

export function buildRecoveryPlan(
    input: RecoveryInput,

    recStores: readonly TaskItemResult[],

    expectedCheckpointVersion: number

): RecoveryPlan {

    // Step 1: 输入校验

    if (!validateRecoveryInput(input)) {
        throw new Error('Invalid Recovery Input');
    }

    if (!Array.isArray(recStores)) {
        throw new Error('Invalid Result Store');
    }

    if (!isValidVersion(expectedCheckpointVersion)) {
        throw new Error('Invalid Checkpoint Version');
    }


    const taskId = input.taskId.trim();

    const itemIds = input.itemIds.map(
        item => item.trim()
    );


    // Step 2: 构建结果映射

    const taskResults =
        new Map<string, TaskItemResult>();

    for (const [index, item] of recStores.entries()) {

        // 校验所有结果记录
        if (!isValidTaskItemResult(item)) {

            throw new Error(
                `Invalid Result Store record: ${index}`
            );
        }

        // 只处理当前任务
        if (item.taskId.trim() !== taskId) {
            continue;
        }

        const itemId = item.itemId.trim();

        // 检查重复记录
        if (taskResults.has(itemId)) {

            throw new Error(
                `Duplicate Result Record: ${itemId}`
            );
        }

        taskResults.set(itemId, item);
    }


    // Step 3: 按照原始文档顺序计算

    let completedItems = 0;

    for (const itemId of itemIds) {

        const result = taskResults.get(itemId);

        // 已完成：继续处理下一份文档
        if (result?.status === 'completed') {

            completedItems++;

            continue;
        }

        // 第一个未完成的文档
        const nextAct: RecoveryAction =
            result?.status === 'failed'
                ? 'retry'
                : 'process';

        return {

            taskId,

            completedItems,

            nextItemId: itemId,

            nextAct,

            expectedCheckpointVersion
        };
    }


    // Step 4: 所有文档均已完成

    return {

        taskId,

        completedItems,

        nextItemId: null,

        nextAct: 'completed',

        expectedCheckpointVersion
    };
}
