
/**
 * Task Progress Domain
 *
 * Task 和 Checkpoint 共用的任务完成进度约束。
 */

// =====================================================
// 1. Domain Constants
// =====================================================

/**
 * PostgreSQL INTEGER 最大值。
 */
export const MAX_COMPLETED_ITEMS =
    2_147_483_647;


// =====================================================
// 2. Domain Validation
// =====================================================

/**
 * 判断 completedItems 是否为合法值。
 *
 * 合法范围：
 * 0 ~ 2_147_483_647
 */
export function isValidCompletedItems(
    value: unknown
): value is number {

    return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        value <= MAX_COMPLETED_ITEMS
    );
}
