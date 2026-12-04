
import {
    assertValidFencingToken
} from './task-lease.js';

import type {
    FencingToken
} from './task-lease.js';


// =====================================================
// 1. Heartbeat Status
// =====================================================

/**
 * 心跳状态
 *
 * running:
 *     心跳正在运行
 *
 * stopped:
 *     心跳被主动停止
 *
 * lease_lost:
 *     已确认当前 Runtime 失去任务租约
 *
 * failed:
 *     心跳发生运行异常，例如数据库连接失败
 */
export type HeartbeatStatus =
    | 'running'
    | 'stopped'
    | 'lease_lost'
    | 'failed';


// =====================================================
// 2. Start Heartbeat Input
// =====================================================

/**
 * 启动心跳所需的参数
 */
export interface StartHeartbeatInput {

    // 当前任务 ID
    taskId: string;

    // 当前 Runtime ID
    leaseOwner: string;

    // 当前任务的 Fencing Token
    expectedFencingToken: FencingToken;

    // 租约持续时间（毫秒）
    leaseDurationMs: number;

    // 心跳间隔（毫秒）
    intervalMs: number;
}


// =====================================================
// 3. Heartbeat State
// =====================================================

/**
 * 心跳运行状态
 *
 * 用于观察一个 Heartbeat 实例的生命周期。
 */
export interface HeartbeatState {

    // 所属任务
    taskId: string;

    // 当前 Runtime
    leaseOwner: string;

    // 当前 Fencing Token
    fencingToken: FencingToken;

    // 心跳状态
    status: HeartbeatStatus;

    // 启动时间
    startedAt: string;

    // 最近一次成功续租时间
    lastRenewedAt: string | null;

    // 停止时间
    stoppedAt: string | null;

    // 最近一次错误信息
    lastError: string | null;
}


// =====================================================
// 4. Validation Helpers
// =====================================================

/**
 * 验证字符串不能为空
 */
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


/**
 * 验证正安全整数
 */
function assertPositiveSafeInteger(
    value: number,
    fieldName: string
): void {

    if (
        !Number.isSafeInteger(value) ||
        value <= 0
    ) {

        throw new Error(
            `${fieldName}必须是正安全整数`
        );
    }
}


// =====================================================
// 5. Start Heartbeat Validation
// =====================================================

/**
 * 验证启动心跳的输入
 */
export function validateStartHeartbeatInput(
    input: StartHeartbeatInput
): void {

    if (
        !input ||
        typeof input !== 'object'
    ) {

        throw new Error(
            'Heartbeat输入不能为空'
        );
    }


    // 1. 验证任务 ID

    assertNonEmptyString(
        input.taskId,
        'taskId'
    );


    // 2. 验证 Runtime ID

    assertNonEmptyString(
        input.leaseOwner,
        'leaseOwner'
    );


    // 3. 验证 Fencing Token

    assertValidFencingToken(
        input.expectedFencingToken
    );


    // 4. 验证租约持续时间

    assertPositiveSafeInteger(
        input.leaseDurationMs,
        'leaseDurationMs'
    );


    // 5. 验证心跳间隔

    assertPositiveSafeInteger(
        input.intervalMs,
        'intervalMs'
    );


    // 6. 心跳间隔必须小于租约持续时间

    if (
        input.intervalMs >= input.leaseDurationMs
    ) {

        throw new Error(
            'Heartbeat间隔必须小于Lease持续时间'
        );
    }
}
