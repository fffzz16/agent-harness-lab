
/**
 * Recovery Coordinator
 *
 * 负责协调任务恢复流程。
 *
 * 职责：
 * 1. 锁定并读取 Task
 * 2. 读取原始 Manifest
 * 3. 读取 Result
 * 4. 读取 Checkpoint
 * 5. 验证数据一致性
 * 6. 计算 RecoveryPlan
 * 7. 修复 Checkpoint
 * 8. 修复 Task 状态
 *
 * 不负责：
 * 1. 创建数据库连接
 * 2. 开启或提交事务
 * 3. 直接执行 SQL
 * 4. 依赖 PostgreSQL Repository 实现
 */

import type {
    Task
} from '../domain/task.js';

import type {
    TaskCheckpoint
} from '../domain/task-checkpoint.js';

import type {
    RecoveryPlan
} from '../domain/recovery-plan.js';

import {
    buildRecoveryPlan
} from '../domain/recovery-plan.js';

import type {
    TaskManifestItem
} from '../domain/task-manifest.js';

import type {
    TaskRepository
} from '../repositories/task.repository.js';

import type {
    ResultRepository
} from '../repositories/result.repository.js';

import type {
    CheckpointRepository
} from '../repositories/checkpoint.repository.js';

import type {
    TaskManifestRepository
} from '../repositories/task-manifest.repository.js';


// =====================================================
// 1. Recovery Coordinator Dependencies
// =====================================================

export interface RecoveryCoordinatorDependencies {

    readonly taskRepository: Pick<
        TaskRepository,
        'findByIdForUpdate' | 'update'
    >;

    readonly resultRepository: Pick<
        ResultRepository,
        'listByTask'
    >;

    readonly checkpointRepository: Pick<
        CheckpointRepository,
        'findByTaskId' | 'update'
    >;

    readonly manifestRepository: Pick<
        TaskManifestRepository,
        'listByTask'
    >;
}


// =====================================================
// 2. Prepared Recovery
// =====================================================

/**
 * 已完成恢复准备的数据快照。
 *
 * 职责：
 * 1. 保存准备阶段读取的 Task。
 * 2. 保存准备阶段读取的 Checkpoint。
 * 3. 保存根据 Result 生成的 RecoveryPlan。
 * 4. 保存原始 Manifest。
 *
 * 所有数据均为只读契约。
 *
 * PreparedRecovery 不代表数据库已经完成恢复。
 */
interface PreparedRecovery {

    readonly task: Readonly<Task>;

    readonly checkpoint: Readonly<TaskCheckpoint>;

    readonly plan: Readonly<RecoveryPlan>;

    readonly items: readonly Readonly<TaskManifestItem>[];
}


// =====================================================
// 3. Recovery Coordinator Result
// =====================================================

/**
 * 最终恢复结果。
 *
 * 与 PreparedRecovery 的区别：
 * task 和 checkpoint 是执行恢复后的数据。
 */
export interface RecoveryCoordinatorResult
    extends PreparedRecovery {}


// =====================================================
// 4. Recovery Coordinator Port
// =====================================================

/**
 * RecoveryCoordinator 对外提供的完整恢复接口。
 *
 * 只允许调用完整恢复流程。
 *
 * 不允许外部单独调用准备阶段，
 * 避免 PreparedRecovery 脱离原始事务使用。
 */
export interface RecoveryCoordinatorPort {

    recover(
        taskId: string
    ): Promise<RecoveryCoordinatorResult>;
}


// =====================================================
// 5. Recovery Coordinator
// =====================================================

export class RecoveryCoordinator
implements RecoveryCoordinatorPort {

    constructor(
        private readonly dependencies:
            RecoveryCoordinatorDependencies
    ) {}


    // -------------------------------------------------
    // 5.1 Prepare Recovery
    // -------------------------------------------------

    /**
     * 准备恢复。
     *
     * 职责：
     * 1. 锁定并读取 Task
     * 2. 读取 Manifest
     * 3. 读取 Result
     * 4. 读取 Checkpoint
     * 5. 验证数据一致性
     * 6. 计算 RecoveryPlan
     *
     * 不负责：
     * 1. 更新 Task
     * 2. 更新 Checkpoint
     * 3. 管理数据库事务
     *
     * 注意：
     * 必须在调用方提供的事务中执行，
     * 保证 Task 行锁在后续恢复执行期间仍然有效。
     */
    private async prepareRecovery(
        taskId: string
    ): Promise<PreparedRecovery> {

        // =============================================
        // Step 1：验证输入
        // =============================================

        if (
            typeof taskId !== 'string' ||
            taskId.trim().length === 0
        ) {
            throw new Error('taskId不能为空');
        }

        const normalizedTaskId = taskId.trim();

        const {
            taskRepository,
            resultRepository,
            checkpointRepository,
            manifestRepository
        } = this.dependencies;


        // =============================================
        // Step 2：锁定并查询 Task
        // =============================================

        const task =
            await taskRepository.findByIdForUpdate(
                normalizedTaskId
            );

        if (!task) {
            throw new Error(
                `Task not found: ${normalizedTaskId}`
            );
        }


        // =============================================
        // Step 3：查询原始 Manifest
        // =============================================

        const manifest =
            await manifestRepository.listByTask(
                normalizedTaskId
            );

        if (manifest.length === 0) {
            throw new Error(
                'Task Manifest不存在或为空'
            );
        }


        // =============================================
        // Step 4：验证 Manifest 顺序
        // =============================================

        for (
            let index = 0;
            index < manifest.length;
            index++
        ) {

            const item = manifest[index];

            if (
                item.taskId !== normalizedTaskId ||
                item.itemOrder !== index
            ) {
                throw new Error(
                    'Task Manifest数据不完整或顺序异常'
                );
            }
        }


        const itemIds = manifest.map(
            item => item.itemId
        );

        const itemIdSet = new Set(itemIds);


        // =============================================
        // Step 5：查询 Result
        // =============================================

        const results =
            await resultRepository.listByTask(
                normalizedTaskId
            );


        // 不允许存在 Manifest 之外的 Result

        for (const result of results) {

            if (!itemIdSet.has(result.itemId)) {

                throw new Error(
                    `Result不属于Task Manifest: ${result.itemId}`
                );
            }
        }


        // =============================================
        // Step 6：查询 Checkpoint
        // =============================================

        const checkpoint =
            await checkpointRepository.findByTaskId(
                normalizedTaskId
            );

        if (!checkpoint) {

            throw new Error(
                'Task Checkpoint不存在'
            );
        }


        // =============================================
        // Step 7：验证 Checkpoint
        // =============================================

        if (
            checkpoint.completedItems >
            manifest.length
        ) {

            throw new Error(
                'Checkpoint完成数量超过Manifest数量'
            );
        }


        const expectedNextItemId =
            checkpoint.completedItems === manifest.length
                ? null
                : itemIds[checkpoint.completedItems];

        if (
            checkpoint.nextItemId !==
            expectedNextItemId
        ) {

            throw new Error(
                'Checkpoint与Manifest不一致'
            );
        }


        // =============================================
        // Step 8：计算 RecoveryPlan
        // =============================================

        const plan = buildRecoveryPlan(

            {
                taskId: normalizedTaskId,
                itemIds
            },

            results,

            checkpoint.checkpointVersion
        );


        // Result 进度不能落后于 Checkpoint

        if (
            plan.completedItems <
            checkpoint.completedItems
        ) {

            throw new Error(
                'Result进度落后于Checkpoint，拒绝自动恢复'
            );
        }


        // 已完成 Task 不允许存在未完成 Result

        if (
            task.status === 'completed' &&
            plan.nextAct !== 'completed'
        ) {

            throw new Error(
                'Task状态为completed，但Result尚未全部完成'
            );
        }


        // Task 进度不允许超过 Result 实际进度

        if (
            task.completedItems >
            plan.completedItems
        ) {

            throw new Error(
                'Task进度超过Result实际完成进度'
            );
        }


        // =============================================
        // Step 9：返回 PreparedRecovery
        // =============================================

        return {

            task,

            checkpoint,

            plan,

            items: manifest
        };
    }


    // -------------------------------------------------
    // 5.2 Recover
    // -------------------------------------------------

    /**
     * 完整恢复流程。
     *
     * 执行顺序：
     * 1. prepareRecovery
     * 2. executeRecoveryPlan
     *
     * 事务要求：
     * 两个阶段必须处于同一个数据库事务中。
     *
     * 本方法不创建、提交或回滚数据库事务。
     * 事务由调用方负责。
     */
    async recover(
        taskId: string
    ): Promise<RecoveryCoordinatorResult> {

        const prepared =
            await this.prepareRecovery(taskId);

        return this.executeRecoveryPlan(prepared);
    }


    // -------------------------------------------------
    // 5.3 Execute Recovery Plan
    // -------------------------------------------------

    /**
     * 执行已经准备好的恢复计划。
     *
     * 只负责：
     * 1. 修复 Checkpoint
     * 2. 修复 Task
     *
     * 不负责：
     * 1. 重新读取 Manifest
     * 2. 重新读取 Result
     * 3. 重新生成 RecoveryPlan
     * 4. 管理数据库事务
     *
     * 必须使用 prepareRecovery 返回的 PreparedRecovery。
     *
     * 该方法仅允许 Coordinator 内部调用。
     */
    private async executeRecoveryPlan(
        prepared: PreparedRecovery
    ): Promise<RecoveryCoordinatorResult> {

        const {
            task,
            checkpoint,
            plan,
            items
        } = prepared;

        const {
            taskRepository,
            checkpointRepository
        } = this.dependencies;


        // =============================================
        // Step 1：修复 Checkpoint
        // =============================================

        let updatedCheckpoint = checkpoint;

        const checkpointChanged =

            checkpoint.completedItems !==
            plan.completedItems ||

            checkpoint.nextItemId !==
            plan.nextItemId;


        if (checkpointChanged) {

            updatedCheckpoint =
                await checkpointRepository.update({

                    taskId: task.taskId,

                    expectedVersion:
                        plan.expectedCheckpointVersion,

                    completedItems:
                        plan.completedItems,

                    nextItemId:
                        plan.nextItemId
                });
        }


        // =============================================
        // Step 2：计算 Task 状态
        // =============================================

        const nextStatus =

            plan.nextAct === 'completed'
                ? 'completed'
                : 'running';


        const taskChanged =

            task.status !== nextStatus ||

            task.completedItems !==
            plan.completedItems ||

            task.currentItemId !==
            plan.nextItemId;


        // =============================================
        // Step 3：修复 Task
        // =============================================

        let updatedTask = task;

        if (taskChanged) {

            const result =
                await taskRepository.update({

                    taskId: task.taskId,

                    status: nextStatus,

                    completedItems:
                        plan.completedItems,

                    currentItemId:
                        plan.nextItemId
                });

            if (!result) {

                throw new Error(
                    'Task更新失败'
                );
            }

            updatedTask = result;
        }


        // =============================================
        // Step 4：返回完整恢复结果
        // =============================================

        return {

            task: updatedTask,

            checkpoint: updatedCheckpoint,

            plan,

            items
        };
    }
}
