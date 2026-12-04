
/**
 * Task Item Processor
 *
 * 定义单个任务项的处理契约。
 *
 * 不负责：
 * 1. 任务调度
 * 2. Lease 管理
 * 3. Heartbeat 管理
 * 4. Checkpoint 管理
 * 5. PostgreSQL 数据持久化
 *
 * 只负责：
 * 接收一个任务项，并返回处理结果。
 */

import type {
    FencingToken
} from '../domain/task-lease.js';


// =====================================================
// 1. Task Item Processor Input
// =====================================================

/**
 * 单个任务项的处理输入
 */
export interface TaskItemProcessorInput {

    // 所属任务
    taskId: string;

    // 当前需要处理的文档
    itemId: string;

    // 当前 Runtime 身份
    leaseOwner: string;

    // 当前执行权版本
    fencingToken: FencingToken;

    // 取消信号
    signal: AbortSignal;
}


// =====================================================
// 2. Task Item Processor Output
// =====================================================

/**
 * 单个任务项的处理结果
 */
export interface TaskItemProcessorOutput {

    // 处理完成后返回的结果
    result: string;
}


// =====================================================
// 3. Task Item Processor Contract
// =====================================================

/**
 * 单个任务项处理器接口
 *
 * 具体实现可以是：
 *
 * 1. 普通 TypeScript 处理器
 * 2. Agent 处理器
 * 3. MCP Agent 处理器
 * 4. 未来的 Model Adapter 处理器
 */
export interface TaskItemProcessor {

    /**
     * 处理一个任务项
     *
     * @param input 任务项处理输入
     *
     * @returns 任务项处理结果
     *
     * @throws 处理失败时抛出异常
     */
    process(
        input: TaskItemProcessorInput
    ): Promise<TaskItemProcessorOutput>;
}
