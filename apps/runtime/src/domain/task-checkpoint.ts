
/**
 * Task Checkpoint Domain Model
 *
 * 定义 Task Checkpoint 的数据结构、
 * 数值约束以及统一的领域校验规则。
 */

import {
    MAX_COMPLETED_ITEMS,
    isValidCompletedItems
} from './task-progress.js';

// =====================================================
// 1. Domain Constants
// =====================================================

/**
 * completedItems 最大值。
 *
 * 必须与 PostgreSQL INTEGER 类型保持一致。
 */
export const MAX_CHECKPOINT_COMPLETED_ITEMS =
    MAX_COMPLETED_ITEMS;


/**
 * Checkpoint Version 最大值。
 *
 * 使用 JavaScript 安全整数上限，
 * 同时与数据库 Migration 中的 CHECK 约束保持一致。
 */
export const MAX_CHECKPOINT_VERSION =
    Number.MAX_SAFE_INTEGER;


// =====================================================
// 2. Domain Validation
// =====================================================

/**
 * 判断 completedItems 是否为合法值。
 *
 * 合法条件：
 * 1. 必须是 number。
 * 2. 必须是安全整数。
 * 3. 不能小于 0。
 * 4. 不能超过 PostgreSQL INTEGER 上限。
 */
export function isValidCheckpointCompletedItems(
    value: unknown
): value is number {

    return isValidCompletedItems(value);
}


/**
 * 判断 Checkpoint Version 是否为合法值。
 *
 * 合法条件：
 * 1. 必须是 number。
 * 2. 必须是安全整数。
 * 3. 最小值为 1。
 * 4. 不能超过最大安全整数。
 */
export function isValidCheckpointVersion(
    value: unknown
): value is number {

    return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 1 &&
        value <= MAX_CHECKPOINT_VERSION
    );
}


// =====================================================
// 3. Checkpoint Model
// =====================================================

/**
 * 当前任务的执行进度快照。
 */
export interface TaskCheckpoint {

    // 所属任务，不能为空
    taskId: string;

    // 已完成文档数量，范围为 0 ~ MAX_CHECKPOINT_COMPLETED_ITEMS
    completedItems: number;

    // 下一个待处理文档
    // null 表示全部完成
    nextItemId: string | null;

    // Checkpoint 版本号
    // 必须是 1 ~ MAX_CHECKPOINT_VERSION 范围内的安全整数
    checkpointVersion: number;

    // 最近保存时间，ISO 8601 UTC 字符串
    savedAt: string;
}


// =====================================================
// 4. Create Input
// =====================================================

export interface CreateTaskCheckpointInput {

    // 所属任务，不能为空
    taskId: string;

    // 初始 Checkpoint 必须有待处理文档
    nextItemId: string;
}


// =====================================================
// 5. Update Input
// =====================================================

export interface UpdateTaskCheckpointInput {

    // 所属任务，不能为空
    taskId: string;

    // 客户端读取到的版本
    // 必须是正安全整数
    expectedVersion: number;

    // 新的完成数量
    // 必须是 0 ~ MAX_CHECKPOINT_COMPLETED_ITEMS 的整数
    completedItems: number;

    // 下一个待处理文档
    // null 表示全部完成
    nextItemId: string | null;
}
