
/**
 * RecoveryService
 *
 * 负责从 PostgreSQL 恢复任务执行状态。
 *
 * 职责：
 * 1. 读取任务
 * 2. 读取 Manifest
 * 3. 读取处理结果
 * 4. 读取 Checkpoint
 * 5. 计算 RecoveryPlan
 * 6. 修复 Checkpoint
 * 7. 修复 Task 状态
 *
 * 所有数据库操作在同一个事务中执行。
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

import {
    TransactionManager
} from '../db/transaction-manager.js';

import {
    PgTaskRepository
} from '../repositories/postgres-task.repository.js';

import {
    PgResultRepository
} from '../repositories/postgres-result.repository.js';

import {
    PgCheckpointRepository
} from '../repositories/postgres-checkpoint.repository.js';

import {
    PgTaskManifestRepository
} from '../repositories/postgres-task-manifest.repository.js';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

// =====================================================
// 1. Recovery Result
// =====================================================

export interface RecoveryResult {

    task: Task;

    checkpoint: TaskCheckpoint;

    plan: RecoveryPlan;
}


// =====================================================
// 2. RecoveryService
// =====================================================

export class RecoveryService {

    constructor(
        private readonly transactionManager:
            TransactionManager
    ) {}


    // =================================================
    // 3. Recover Task
    // =================================================

    async recover(
    taskId: string
    ): Promise<RecoveryResult> {

        if (
            typeof taskId !== 'string' ||
            taskId.trim().length === 0
        ) {
            throw new Error('taskId不能为空');
        }

        const normalizedTaskId = taskId.trim();

        return this.transactionManager.run(
            db => this.recoverInTransaction(
                db,
                normalizedTaskId
            )
        );
    }

    /**
     * 在已有事务中恢复任务。
     *
     * 注意：
     * 调用方必须已经处于有效的 PostgreSQL 事务中。
     * 本方法不创建新事务。
     */
    async recoverInTransaction(
        db: DatabaseExecutor,
        taskId: string
    ): Promise<RecoveryResult> {

        if (
            typeof taskId !== 'string' ||
            taskId.trim().length === 0
        ) {
            throw new Error('taskId不能为空');
        }

        const normalizedTaskId = taskId.trim();

        // 将原 recover() 中：
        //
        // Step 1：创建共享事务连接的 Repository

        const taskRepository =
            new PgTaskRepository(db);

        const resultRepository =
            new PgResultRepository(db);

        const checkpointRepository =
            new PgCheckpointRepository(db);

        const manifestRepository =
            new PgTaskManifestRepository(db);


        // =====================================
        // Step 2：锁定并查询任务
        // =====================================

        const task =
            await taskRepository.findByIdForUpdate(
                normalizedTaskId
            );

        if (!task) {

            throw new Error(
                `Task not found: ${normalizedTaskId}`
            );
        }


        // =====================================
        // Step 3：查询原始文档清单
        // =====================================

        const manifest =
            await manifestRepository.listByTask(
                normalizedTaskId
            );

        if (manifest.length === 0) {

            throw new Error(
                'Task Manifest不存在或为空'
            );
        }


        // 验证原始顺序连续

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


        // =====================================
        // Step 4：查询处理结果
        // =====================================

        const results =
            await resultRepository.listByTask(
                normalizedTaskId
            );


        // 不允许存在清单之外的结果

        for (const result of results) {

            if (!itemIdSet.has(result.itemId)) {

                throw new Error(
                    `Result不属于Task Manifest: ${result.itemId}`
                );
            }
        }


        // =====================================
        // Step 5：查询 Checkpoint
        // =====================================

        const checkpoint =
            await checkpointRepository.findByTaskId(
                normalizedTaskId
            );

        if (!checkpoint) {

            throw new Error(
                'Task Checkpoint不存在'
            );
        }


        // 验证 Checkpoint 的进度范围

        if (
            checkpoint.completedItems >
            manifest.length
        ) {

            throw new Error(
                'Checkpoint完成数量超过Manifest数量'
            );
        }


        // 验证 Checkpoint 与原始文档顺序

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


        // =====================================
        // Step 6：计算恢复计划
        // =====================================

        const plan = buildRecoveryPlan(

            {
                taskId: normalizedTaskId,

                itemIds
            },

            results,

            checkpoint.checkpointVersion
        );


        // 已保存的 Checkpoint 不允许超过结果进度

        if (
            plan.completedItems <
            checkpoint.completedItems
        ) {

            throw new Error(
                'Result进度落后于Checkpoint，拒绝自动恢复'
            );
        }


        // Task 已经完成但 Result 不完整，属于数据异常

        if (
            task.status === 'completed' &&
            plan.nextAct !== 'completed'
        ) {

            throw new Error(
                'Task状态为completed，但Result尚未全部完成'
            );
        }


        // 不允许任务进度倒退

        if (
            task.completedItems >
            plan.completedItems
        ) {

            throw new Error(
                'Task进度超过Result实际完成进度'
            );
        }


        // =====================================
        // Step 7：修复 Checkpoint
        // =====================================

        let updatedCheckpoint = checkpoint;

        const checkpointChanged =

            checkpoint.completedItems !==
            plan.completedItems ||

            checkpoint.nextItemId !==
            plan.nextItemId;


        if (checkpointChanged) {

            updatedCheckpoint =
                await checkpointRepository.update({

                    taskId: normalizedTaskId,

                    expectedVersion:
                        checkpoint.checkpointVersion,

                    completedItems:
                        plan.completedItems,

                    nextItemId:
                        plan.nextItemId
                });
        }


        // =====================================
        // Step 8：修复 Task 状态
        // =====================================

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


        let updatedTask = task;

        if (taskChanged) {

            const result =
                await taskRepository.update({

                    taskId: normalizedTaskId,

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


        // =====================================
        // Step 9：返回恢复结果
        // =====================================

        return {

            task: updatedTask,

            checkpoint: updatedCheckpoint,

            plan
        };
    }
}
