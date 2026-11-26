
import type { TaskItemResult } from './type.js';

import {
    getTaskMemory,
    updateTaskMemory
} from './task-memory.js';

import {
    getResultsByTask
} from './result-store.js';

import {
    getCheckpoint,
    updateCheckpoint
} from './checkpoint-store.js';

// =====================================================
// 1. Recovery Input
// =====================================================

export interface RecoveryInput {
    taskId: string;

    // 必须保持原始文档顺序
    itemIds: readonly string[];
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
    taskId: string;

    completedItems: number;

    nextItemId: string | null;

    nextAct: RecoveryAction;

    expectedCheckpointVersion: number;
}

// =====================================================
// 4. Recovery Execution Result
// =====================================================

export interface RecoveryExecutionResult {
    plan: RecoveryPlan;

    checkpoint: NonNullable<
        ReturnType<typeof getCheckpoint>
    >;

    taskMemory: NonNullable<
        ReturnType<typeof getTaskMemory>
    >;
}

// =====================================================
// 5. 基础校验函数
// =====================================================

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' &&
        value.trim().length > 0;
}

function isValidCount(value: unknown): value is number {
    return typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0;
}

function isValidVersion(value: unknown): value is number {
    return typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 1;
}

// =====================================================
// 6. ResultStore 记录校验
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
// 7. Recovery Input 校验
// =====================================================

export function validateRecoveryInput(
    input: unknown
): input is RecoveryInput {

    // Step 1：输入对象校验
    if (
        typeof input !== 'object' ||
        input === null ||
        Array.isArray(input)
    ) {
        return false;
    }

    const value = input as Record<string, unknown>;

    // Step 2：taskId 校验
    if (!isNonEmptyString(value.taskId)) {
        return false;
    }

    // Step 3：itemIds 校验
    if (
        !Array.isArray(value.itemIds) ||
        value.itemIds.length === 0
    ) {
        return false;
    }

    // Step 4：文档 ID 和唯一性校验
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
// 8. 构建 Recovery Plan
// =====================================================

export function buildRecoveryPlan(
    input: RecoveryInput,
    recStores: readonly TaskItemResult[],
    expectedCheckpointVersion: number
): RecoveryPlan {

    // Step 1：输入校验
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

    // Step 2：构建结果映射
    const taskResults = new Map<string, TaskItemResult>();

    for (const [index, item] of recStores.entries()) {

        if (!isValidTaskItemResult(item)) {
            throw new Error(
                `Invalid Result Store record: ${index}`
            );
        }

        if (item.taskId.trim() !== taskId) {
            continue;
        }

        const itemId = item.itemId.trim();

        if (taskResults.has(itemId)) {
            throw new Error(
                `Duplicate Result Record: ${itemId}`
            );
        }

        taskResults.set(itemId, item);
    }

    // Step 3：按照原始文档顺序计算
    let completedItems = 0;

    for (const itemId of itemIds) {

        const result = taskResults.get(itemId);

        // 已完成
        if (result?.status === 'completed') {

            completedItems++;

            continue;
        }

        // 第一个尚未完成的文档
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

    // Step 4：全部完成
    return {
        taskId,
        completedItems,
        nextItemId: null,
        nextAct: 'completed',
        expectedCheckpointVersion
    };
}

// =====================================================
// 9. 准备恢复计划
// =====================================================

export function prepareRecovery(
    input: RecoveryInput
): RecoveryPlan {

    // Step 1：入口校验
    if (!validateRecoveryInput(input)) {
        throw new Error('Invalid Recovery Input');
    }

    const taskId = input.taskId.trim();

    const itemIds = input.itemIds.map(
        item => item.trim()
    );

    // Step 2：读取 TaskMemory
    const taskMemory = getTaskMemory(taskId);

    if (!taskMemory) {
        throw new Error(`TaskMemory不存在：${taskId}`);
    }

    // Step 3：读取 Checkpoint
    const checkpoint = getCheckpoint(taskId);

    if (!checkpoint) {
        throw new Error(`Checkpoint不存在：${taskId}`);
    }

    // Step 4：检查 Checkpoint 位置是否合法
    if (checkpoint.completedItems > itemIds.length) {
        throw new Error('Checkpoint完成数量超出文档总数');
    }

    const expectedNextItemId =
        itemIds[checkpoint.completedItems] ?? null;

    if (checkpoint.nextItemId !== expectedNextItemId) {
        throw new Error('Checkpoint恢复位置与文档顺序不一致');
    }

    // Step 5：读取 ResultStore
    const results = getResultsByTask(taskId);

    // Step 6：生成恢复计划
    const plan = buildRecoveryPlan(
        {
            taskId,
            itemIds
        },
        results,
        checkpoint.checkpointVersion
    );

    // Step 7：校验业务结果与检查点
    if (plan.completedItems < checkpoint.completedItems) {
        throw new Error(
            'ResultStore完成数量落后于Checkpoint，数据不一致'
        );
    }

    // Step 8：校验 TaskMemory
    if (plan.completedItems < taskMemory.completedItems) {
        throw new Error(
            'ResultStore完成数量落后于TaskMemory，数据不一致'
        );
    }

    if (
        taskMemory.status === 'completed' &&
        plan.nextAct !== 'completed'
    ) {
        throw new Error(
            'TaskMemory显示任务已完成，但ResultStore并未全部完成'
        );
    }

    return plan;
}

// =====================================================
// 10. 执行 Recovery Plan
// =====================================================

export function executeRecoveryPlan(
    plan: RecoveryPlan
): RecoveryExecutionResult {

    // Step 1：校验计划
    if (
        !plan ||
        !isNonEmptyString(plan.taskId) ||
        !isValidCount(plan.completedItems) ||
        !isValidVersion(plan.expectedCheckpointVersion)
    ) {
        throw new Error('Invalid Recovery Plan');
    }

    if (
        plan.nextAct !== 'process' &&
        plan.nextAct !== 'retry' &&
        plan.nextAct !== 'completed'
    ) {
        throw new Error('Invalid Recovery Action');
    }

    if (
        plan.nextAct === 'completed' &&
        plan.nextItemId !== null
    ) {
        throw new Error('Completed任务的nextItemId必须为null');
    }

    if (
        plan.nextAct !== 'completed' &&
        !isNonEmptyString(plan.nextItemId)
    ) {
        throw new Error('未完成任务必须存在nextItemId');
    }

    const taskId = plan.taskId.trim();

    const nextItemId =
        plan.nextItemId === null
            ? null
            : plan.nextItemId.trim();

    // Step 2：重新读取最新 Checkpoint
    const currentCheckpoint = getCheckpoint(taskId);

    if (!currentCheckpoint) {
        throw new Error(`Checkpoint不存在：${taskId}`);
    }

    // Step 3：重新读取 TaskMemory
    const currentTaskMemory = getTaskMemory(taskId);

    if (!currentTaskMemory) {
        throw new Error(`TaskMemory不存在：${taskId}`);
    }

    // Step 4：校验版本
    if (
        currentCheckpoint.checkpointVersion !==
        plan.expectedCheckpointVersion
    ) {
        throw new Error(
            'Checkpoint版本冲突，请重新生成Recovery Plan'
        );
    }

    // Step 5：检查进度
    if (
        plan.completedItems < currentCheckpoint.completedItems ||
        plan.completedItems < currentTaskMemory.completedItems
    ) {
        throw new Error('Recovery Plan不能使任务进度倒退');
    }

    // Step 6：更新 Checkpoint
    let updatedCheckpoint = currentCheckpoint;

    const checkpointChanged =
        currentCheckpoint.completedItems !== plan.completedItems ||
        currentCheckpoint.nextItemId !== nextItemId;

    if (checkpointChanged) {

        updatedCheckpoint = updateCheckpoint({
            taskId,

            expectedVersion:
                plan.expectedCheckpointVersion,

            completedItems: plan.completedItems,

            nextItemId
        });
    }

    // Step 7：确定任务状态
    const nextStatus =
        plan.nextAct === 'completed'
            ? 'completed'
            : 'running';

    // Step 8：更新 TaskMemory
    const updatedTaskMemory = updateTaskMemory({
        taskId,

        status: nextStatus,

        completedItems: plan.completedItems,

        currentItemId: nextItemId
    });

    // Step 9：返回执行结果
    return {
        plan: { ...plan },

        checkpoint: updatedCheckpoint,

        taskMemory: updatedTaskMemory
    };
}

// =====================================================
// 11. 一键恢复入口
// =====================================================

export function recoverTask(
    input: RecoveryInput
): RecoveryExecutionResult {

    // 生成恢复计划
    const plan = prepareRecovery(input);

    // 执行恢复计划
    return executeRecoveryPlan(plan);
}
