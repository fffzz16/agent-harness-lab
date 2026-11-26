
import type {
    TaskMemory,
    TaskStatus
} from './type.js';

// =====================================================
// 1. 内部数据存储
// =====================================================

const taskMemories: TaskMemory[] = [];

// =====================================================
// 2. 输入类型
// =====================================================

export interface CreateTaskMemoryInput {
    taskId: string;

    currentItemId: string;
}

export interface UpdateTaskMemoryInput {
    taskId: string;

    status: TaskStatus;

    completedItems: number;

    currentItemId: string | null;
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

function isValidStatus(value: unknown): value is TaskStatus {
    return (
        value === 'pending' ||
        value === 'running' ||
        value === 'failed' ||
        value === 'completed'
    );
}

// =====================================================
// 4. 创建 TaskMemory
// =====================================================

export function createTaskMemory(
    input: CreateTaskMemoryInput
): boolean {

    // Step 1：输入校验
    if (
        !input ||
        !isNonEmptyString(input.taskId) ||
        !isNonEmptyString(input.currentItemId)
    ) {
        return false;
    }

    const taskId = input.taskId.trim();
    const currentItemId = input.currentItemId.trim();

    // Step 2：检查任务是否存在
    if (taskMemories.some(item => item.taskId === taskId)) {
        return false;
    }

    // Step 3：创建初始任务状态
    const newTask: TaskMemory = {
        taskId,
        status: 'pending',
        completedItems: 0,
        currentItemId,
        updatedAt: new Date().toISOString()
    };

    // Step 4：保存
    taskMemories.push(newTask);

    return true;
}

// =====================================================
// 5. 查询 TaskMemory
// =====================================================

export function getTaskMemory(
    taskId: string
): TaskMemory | undefined {

    if (!isNonEmptyString(taskId)) {
        return undefined;
    }

    const task = taskMemories.find(
        item => item.taskId === taskId.trim()
    );

    if (!task) {
        return undefined;
    }

    return { ...task };
}

// =====================================================
// 6. 更新 TaskMemory
// =====================================================

export function updateTaskMemory(
    input: UpdateTaskMemoryInput
): TaskMemory {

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

    if (!isValidStatus(input.status)) {
        throw new Error('无效的任务状态');
    }

    if (
        input.currentItemId !== null &&
        !isNonEmptyString(input.currentItemId)
    ) {
        throw new Error('currentItemId无效');
    }

    // Step 2：规范化
    const taskId = input.taskId.trim();

    const currentItemId =
        input.currentItemId === null
            ? null
            : input.currentItemId.trim();

    // Step 3：查询任务
    const index = taskMemories.findIndex(
        item => item.taskId === taskId
    );

    if (index === -1) {
        throw new Error(`任务不存在：${taskId}`);
    }

    const currentTask = taskMemories[index];

    // Step 4：不允许进度倒退
    if (input.completedItems < currentTask.completedItems) {
        throw new Error('任务完成数量不能倒退');
    }

    // Step 5：完成状态必须没有当前文档
    if (
        input.status === 'completed' &&
        currentItemId !== null
    ) {
        throw new Error('任务完成后currentItemId必须为null');
    }

    // Step 6：运行状态必须存在当前文档
    if (
        input.status === 'running' &&
        currentItemId === null
    ) {
        throw new Error('任务运行时currentItemId不能为空');
    }

    // Step 7：构建更新数据
    const updatedTask: TaskMemory = {
        taskId,
        status: input.status,
        completedItems: input.completedItems,
        currentItemId,
        updatedAt: new Date().toISOString()
    };

    // Step 8：保存
    taskMemories[index] = updatedTask;

    return { ...updatedTask };
}
