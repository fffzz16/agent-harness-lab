
/**
 * Lease Repository Contract
 *
 * 定义任务租约的数据访问契约。
 *
 * 不关心具体使用什么数据库。
 */

import type {
    TaskLease,
    AcquireTaskLeaseInput,
    RenewTaskLeaseInput,
    ReleaseTaskLeaseInput
} from '../domain/task-lease.js';


// =====================================================
// 1. Lease Repository Interface
// =====================================================

export interface LeaseRepository {


    // -------------------------------------------------
    // 1. Acquire Lease
    // -------------------------------------------------

    /**
     * 获取任务租约
     *
     * 规则：
     *
     * 1. 任务不存在，返回 null。
     * 2. 其他 Runtime 持有有效租约，返回 null。
     * 3. 当前 Runtime 已持有有效租约，
     *    返回现有租约，不递增 Token。
     * 4. 租约不存在或已经过期，
     *    允许获取新租约。
     * 5. 每次产生新的租约所有权，
     *    fencingToken 必须递增。
     *
     * @returns 获取成功返回 TaskLease，否则返回 null
     */
    acquire(
        input: AcquireTaskLeaseInput
    ): Promise<TaskLease | null>;


    // -------------------------------------------------
    // 2. Find Lease By Task ID
    // -------------------------------------------------

    /**
     * 根据任务 ID 查询租约
     *
     * 注意：
     * 返回已存储的租约，即使租约已经过期。
     * 是否有效应由数据库操作判断，
     * 不应单纯依赖 Runtime 本地时钟。
     *
     * @returns 存在租约返回 TaskLease，否则返回 null
     */
    findByTaskId(
        taskId: string
    ): Promise<TaskLease | null>;


    // -------------------------------------------------
    // 3. Renew Lease
    // -------------------------------------------------

    /**
     * 续期任务租约
     *
     * 必须同时满足：
     *
     * 1. taskId 匹配。
     * 2. leaseOwner 匹配。
     * 3. fencingToken 匹配。
     * 4. 当前租约尚未过期。
     *
     * 续期时间由数据库当前时间计算。
     *
     * @returns 续期成功返回最新 TaskLease，
     *          否则返回 null
     */
    renew(
        input: RenewTaskLeaseInput
    ): Promise<TaskLease | null>;


    // -------------------------------------------------
    // 4. Release Lease
    // -------------------------------------------------

    /**
     * 主动释放任务租约
     *
     * 必须同时匹配：
     *
     * 1. taskId
     * 2. leaseOwner
     * 3. fencingToken
     *
     * 允许释放已经过期但尚未被新 Runtime 接管的租约。
     *
     * 释放时：
     *
     * 1. leaseOwner 设置为 null。
     * 2. leaseExpiresAt 设置为 null。
     * 3. fencingToken 保持不变。
     *
     * @returns 释放成功返回 true，否则返回 false
     */
    release(
        input: ReleaseTaskLeaseInput
    ): Promise<boolean>;

}
