
/**
 * RecoveryService
 *
 * 负责管理任务恢复的事务边界。
 *
 * 职责：
 * 1. 管理数据库事务
 * 2. 创建共享事务连接的 Repository
 * 3. 创建 RecoveryCoordinator
 * 4. 调用 Coordinator 执行恢复
 *
 * 不直接处理恢复业务规则。
 */

import {
    TransactionManager
} from '../db/transaction-manager.js';

import type {
    DatabaseExecutor
} from '../db/database-executor.js';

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

import {
    RecoveryCoordinator
} from './recovery-coordinator.js';

import type {
    RecoveryCoordinatorResult
} from './recovery-coordinator.js';

import type {
    RecoveryCoordinatorPort
} from './recovery-coordinator.js';

// =====================================================
// 1. Recovery Result
// =====================================================

export type RecoveryResult =
    RecoveryCoordinatorResult;


// =====================================================
// 2. RecoveryService
// =====================================================

export class RecoveryService {

    constructor(
        private readonly transactionManager:
            TransactionManager
    ) {}


    // -------------------------------------------------
    // 2.1 Recover Task
    // -------------------------------------------------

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


    // -------------------------------------------------
    // 2.2 Recover In Transaction
    // -------------------------------------------------

    /**
     * 在调用方提供的事务中执行 Recovery。
     *
     * 本方法不创建新事务。
     *
     * 所有 Repository 使用同一个 DatabaseExecutor，
     * 确保数据库操作处于同一个事务中。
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


        // =============================================
        // Step 1：创建共享事务连接的 Repository
        // =============================================

        const taskRepository =
            new PgTaskRepository(db);

        const resultRepository =
            new PgResultRepository(db);

        const checkpointRepository =
            new PgCheckpointRepository(db);

        const manifestRepository =
            new PgTaskManifestRepository(db);


        // =============================================
        // Step 2：创建 RecoveryCoordinator
        // =============================================

        const coordinator: RecoveryCoordinatorPort =
            new RecoveryCoordinator({

                taskRepository,

                resultRepository,

                checkpointRepository,

                manifestRepository

            });


        // =============================================
        // Step 3：执行恢复协调
        // =============================================

        return coordinator.recover(
            normalizedTaskId
        );
    }
}
