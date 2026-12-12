// Repository 接口


/**
 * Task Repository Contract
 *
 * 定义任务数据访问层的统一契约。
 * 不关心具体使用什么数据库。
 */

import type {
    Task,
    CreateTaskInput,
    UpdateTaskInput
} from '../domain/task.js';


// =====================================================
// 1. Task Repository Interface
// =====================================================

export interface TaskRepository {

    /**
     * 创建任务
     *
     * @returns 创建成功的完整任务
     * @throws 任务重复或数据持久化失败
     */
    create(
        input: CreateTaskInput
    ): Promise<Task>;


    /**
     * 根据 taskId 查询任务
     *
     * @returns 找到任务返回 Task，否则返回 null
     */
    findById(
        taskId: string
    ): Promise<Task | null>;

    /**
     * 在事务中查询并锁定任务。
     *
     * 必须在 TransactionManager.run() 提供的事务连接中调用。
     *
     * 其他事务需要等待当前事务释放任务行锁。
     */
    findByIdForUpdate(
        taskId: string
    ): Promise<Task | null>;

    /**
    * 更新任务
    *
    * 约束：
    * 1. completedItems 不允许小于当前数据库中的完成数量。
    * 2. 该约束必须由 Repository 原子保证。
    * 3. 不允许仅依靠 Service 层的先查询、后更新实现。
    *
    * @returns 更新成功返回 Task，不存在返回 null
    *
    * @throws TaskProgressRegressionError
    * 当更新后的完成数量小于当前完成数量时抛出。
    */
    update(
        input: UpdateTaskInput
    ): Promise<Task | null>;


    /**
     * 删除任务
     *
     * @returns 删除成功返回 true，不存在返回 false
     */
    delete(
        taskId: string
    ): Promise<boolean>;

}
