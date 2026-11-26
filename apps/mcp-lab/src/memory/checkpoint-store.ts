
import type { Checkpoint } from './type.js';

// =====================================================
// 1. 内部数据存储
// =====================================================

const checkpoints: Checkpoint[] = [];

// =====================================================
// 2. 输入类型
// =====================================================

export interface CreateCheckpointInput {
    taskId: string;
    nextItemId: string;
}

export interface UpdateCheckpointInput {
    taskId: string;

    expectedVersion: number;

    completedItems: number;

    nextItemId: string | null;
}

// =====================================================
// 3. 辅助校验函数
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
// 4. 创建 Checkpoint
// =====================================================

export function createCheckpoint(
    input: CreateCheckpointInput
): boolean {

    // Step 1：输入校验
    if (
        !input ||
        !isNonEmptyString(input.taskId) ||
        !isNonEmptyString(input.nextItemId)
    ) {
        return false;
    }

    const taskId = input.taskId.trim();
    const nextItemId = input.nextItemId.trim();

    // Step 2：检查重复任务
    if (checkpoints.some(item => item.taskId === taskId)) {
        return false;
    }

    // Step 3：创建初始检查点
    const newCheckpoint: Checkpoint = {
        taskId,
        completedItems: 0,
        nextItemId,
        checkpointVersion: 1
    };

    // Step 4：保存
    checkpoints.push(newCheckpoint);

    return true;
}

// =====================================================
// 5. 查询 Checkpoint
// =====================================================

export function getCheckpoint(
    taskId: string
): Checkpoint | undefined {

    if (!isNonEmptyString(taskId)) {
        return undefined;
    }

    const checkpoint = checkpoints.find(
        item => item.taskId === taskId.trim()
    );

    return checkpoint ? { ...checkpoint } : undefined;
}

// =====================================================
// 6. 更新 Checkpoint
// =====================================================

export function updateCheckpoint(
    input: UpdateCheckpointInput
): Checkpoint {

    // Step 1：输入校验
    if (
        !input ||
        !isNonEmptyString(input.taskId)
    ) {
        throw new Error('taskId不能为空');
    }

    if (!isValidCount(input.completedItems)) {
        throw new Error('completedItems必须是非负安全整数');
    }

    if (
        input.nextItemId !== null &&
        !isNonEmptyString(input.nextItemId)
    ) {
        throw new Error('nextItemId无效');
    }

    if (!isValidVersion(input.expectedVersion)) {
        throw new Error('expectedVersion必须是正安全整数');
    }

    const taskId = input.taskId.trim();

    const nextItemId =
        input.nextItemId === null
            ? null
            : input.nextItemId.trim();

    // Step 2：查找 Checkpoint
    const index = checkpoints.findIndex(
        item => item.taskId === taskId
    );

    if (index === -1) {
        throw new Error(`任务不存在：${taskId}`);
    }

    const current = checkpoints[index];

    // Step 3：乐观并发控制
    if (current.checkpointVersion !== input.expectedVersion) {
        throw new Error(
            `版本冲突：当前 V${current.checkpointVersion}，` +
            `提交 V${input.expectedVersion}`
        );
    }

    // Step 4：不允许进度倒退
    if (input.completedItems < current.completedItems) {
        throw new Error('completedItems不能倒退');
    }

    // Step 5：版本号溢出保护
    if (current.checkpointVersion >= Number.MAX_SAFE_INTEGER) {
        throw new Error('Checkpoint版本号已达到最大值');
    }

    // Step 6：构建新检查点
    const updatedCheckpoint: Checkpoint = {
        taskId,
        completedItems: input.completedItems,
        nextItemId,
        checkpointVersion: current.checkpointVersion + 1
    };

    // Step 7：保存
    checkpoints[index] = updatedCheckpoint;

    return { ...updatedCheckpoint };
}
