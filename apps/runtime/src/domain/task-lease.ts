
/**
 * Task Lease Domain Model
 */

// =====================================================
// 1. Fencing Token
// =====================================================

/**
 * Fencing Token 必须是非负安全整数。
 *
 * 使用品牌类型，避免普通 number
 * 被误认为合法的 Fencing Token。
 */
declare const fencingTokenBrand: unique symbol;

export type FencingToken = number & {
    readonly [fencingTokenBrand]: 'FencingToken';
};


/**
 * 验证 Fencing Token
 */
export function assertValidFencingToken(
    value: number
): asserts value is FencingToken {

    if (
        !Number.isSafeInteger(value) ||
        value < 0
    ) {
        throw new Error(
            'Fencing Token 必须是非负安全整数'
        );
    }
}


/**
 * 创建合法的 Fencing Token
 */
export function createFencingToken(
    value: number
): FencingToken {

    assertValidFencingToken(value);

    return value;
}


// =====================================================
// 2. Task Lease Entity
// =====================================================

/**
 * 当前任务租约
 */
export interface TaskLease {

    // 所属任务
    taskId: string;

    // 当前租约持有者 Runtime ID
    leaseOwner: string;

    // 租约到期时间（ISO 8601）
    leaseExpiresAt: string;

    // 执行权版本号
    fencingToken: FencingToken;
}


// =====================================================
// 3. Acquire Lease Input
// =====================================================

/**
 * 获取任务租约
 */
export interface AcquireTaskLeaseInput {

    taskId: string;

    // 请求租约的 Runtime ID
    leaseOwner: string;

    // 租约持续时间（毫秒）
    leaseDurationMs: number;
}


// =====================================================
// 4. Renew Lease Input
// =====================================================

/**
 * 续期任务租约
 */
export interface RenewTaskLeaseInput {

    taskId: string;

    leaseOwner: string;

    // 必须匹配当前数据库中的 Fencing Token
    expectedFencingToken: FencingToken;

    // 新的租约持续时间（毫秒）
    leaseDurationMs: number;
}


// =====================================================
// 5. Release Lease Input
// =====================================================

/**
 * 主动释放任务租约
 */
export interface ReleaseTaskLeaseInput {

    taskId: string;

    leaseOwner: string;

    // 必须匹配当前数据库中的 Fencing Token
    expectedFencingToken: FencingToken;
}


// =====================================================
// 6. Validation Helpers
// =====================================================

function assertNonEmptyString(
    value: string,
    fieldName: string
): void {

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {
        throw new Error(
            `${fieldName}不能为空`
        );
    }
}


function assertValidLeaseDuration(
    value: number
): void {

    if (
        !Number.isSafeInteger(value) ||
        value <= 0
    ) {
        throw new Error(
            'leaseDurationMs必须是正安全整数'
        );
    }
}


// =====================================================
// 7. Acquire Lease Validation
// =====================================================

export function validateAcquireTaskLeaseInput(
    input: AcquireTaskLeaseInput
): void {

    assertNonEmptyString(
        input.taskId,
        'taskId'
    );

    assertNonEmptyString(
        input.leaseOwner,
        'leaseOwner'
    );

    assertValidLeaseDuration(
        input.leaseDurationMs
    );
}


// =====================================================
// 8. Renew Lease Validation
// =====================================================

export function validateRenewTaskLeaseInput(
    input: RenewTaskLeaseInput
): void {

    assertNonEmptyString(
        input.taskId,
        'taskId'
    );

    assertNonEmptyString(
        input.leaseOwner,
        'leaseOwner'
    );

    assertValidFencingToken(
        input.expectedFencingToken
    );

    assertValidLeaseDuration(
        input.leaseDurationMs
    );
}


// =====================================================
// 9. Release Lease Validation
// =====================================================

export function validateReleaseTaskLeaseInput(
    input: ReleaseTaskLeaseInput
): void {

    assertNonEmptyString(
        input.taskId,
        'taskId'
    );

    assertNonEmptyString(
        input.leaseOwner,
        'leaseOwner'
    );

    assertValidFencingToken(
        input.expectedFencingToken
    );
}
