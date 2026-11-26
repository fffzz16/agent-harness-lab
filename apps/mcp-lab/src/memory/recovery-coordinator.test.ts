
import {
    describe,
    expect,
    it
} from 'vitest';

import {
    createTaskMemory,
    getTaskMemory,
    updateTaskMemory
} from './task-memory.js';

import {
    saveResult,
    getResult
} from './result-store.js';

import {
    createCheckpoint,
    getCheckpoint,
    updateCheckpoint
} from './checkpoint-store.js';

import {
    validateRecoveryInput,
    buildRecoveryPlan,
    prepareRecovery,
    executeRecoveryPlan,
    recoverTask
} from './recovery-coordinator.js';

import type {
    TaskItemResult
} from './type.js';

// =====================================================
// 1. 测试辅助函数
// =====================================================

function createResult(
    taskId: string,
    itemId: string,
    status: 'completed' | 'failed'
): TaskItemResult {

    return {
        taskId,
        itemId,
        result: status === 'completed'
            ? '处理成功'
            : '处理失败',
        status,
        producedAt: '2026-11-20T00:00:00.000Z'
    };
}

function initializeTask(
    taskId: string,
    itemIds: readonly string[]
): void {

    const taskCreated = createTaskMemory({
        taskId,
        currentItemId: itemIds[0]
    });

    const checkpointCreated = createCheckpoint({
        taskId,
        nextItemId: itemIds[0]
    });

    expect(taskCreated).toBe(true);
    expect(checkpointCreated).toBe(true);
}

// =====================================================
// 2. Recovery Input 测试
// =====================================================

describe('Recovery Coordinator - Input', () => {

    it('合法输入应该通过', () => {

        const result = validateRecoveryInput({
            taskId: 'rc-input-001',
            itemIds: ['doc-001', 'doc-002']
        });

        expect(result).toBe(true);
    });

    it('taskId为空应该拒绝', () => {

        expect(validateRecoveryInput({
            taskId: ' ',
            itemIds: ['doc-001']
        })).toBe(false);
    });

    it('itemIds为空数组应该拒绝', () => {

        expect(validateRecoveryInput({
            taskId: 'rc-input-003',
            itemIds: []
        })).toBe(false);
    });

    it('重复itemId应该拒绝', () => {

        expect(validateRecoveryInput({
            taskId: 'rc-input-004',
            itemIds: [
                'doc-001',
                'doc-002',
                'doc-001'
            ]
        })).toBe(false);
    });

    it('空格规范化后重复的itemId应该拒绝', () => {

        expect(validateRecoveryInput({
            taskId: 'rc-input-005',
            itemIds: [
                'doc-001',
                ' doc-001 '
            ]
        })).toBe(false);
    });

    it('非法对象应该拒绝', () => {

        expect(validateRecoveryInput(null)).toBe(false);
        expect(validateRecoveryInput([])).toBe(false);
    });
});

// =====================================================
// 3. Recovery Plan 测试
// =====================================================

describe('Recovery Coordinator - Build Plan', () => {

    const taskId = 'rc-plan-001';

    const itemIds = [
        'doc-001',
        'doc-002',
        'doc-003',
        'doc-004',
        'doc-005'
    ];

    it('应该正确计算连续完成数量', () => {

        const results = [
            createResult(taskId, 'doc-001', 'completed'),
            createResult(taskId, 'doc-002', 'completed'),
            createResult(taskId, 'doc-003', 'failed'),
            createResult(taskId, 'doc-004', 'completed')
        ];

        const plan = buildRecoveryPlan(
            { taskId, itemIds },
            results,
            1
        );

        expect(plan).toEqual({
            taskId,
            completedItems: 2,
            nextItemId: 'doc-003',
            nextAct: 'retry',
            expectedCheckpointVersion: 1
        });
    });

    it('没有结果记录应该正常处理', () => {

        const plan = buildRecoveryPlan(
            {
                taskId,
                itemIds
            },
            [],
            1
        );

        expect(plan.completedItems).toBe(0);
        expect(plan.nextItemId).toBe('doc-001');
        expect(plan.nextAct).toBe('process');
    });

    it('所有文档完成应该返回completed', () => {

        const results = itemIds.map(itemId =>
            createResult(taskId, itemId, 'completed')
        );

        const plan = buildRecoveryPlan(
            { taskId, itemIds },
            results,
            1
        );

        expect(plan.completedItems).toBe(5);
        expect(plan.nextItemId).toBeNull();
        expect(plan.nextAct).toBe('completed');
    });

    it('后续文档完成不能越过失败文档', () => {

        const results = [
            createResult(taskId, 'doc-001', 'completed'),
            createResult(taskId, 'doc-002', 'failed'),
            createResult(taskId, 'doc-003', 'completed'),
            createResult(taskId, 'doc-004', 'completed')
        ];

        const plan = buildRecoveryPlan(
            { taskId, itemIds },
            results,
            1
        );

        expect(plan.completedItems).toBe(1);
        expect(plan.nextItemId).toBe('doc-002');
        expect(plan.nextAct).toBe('retry');
    });

    it('当前任务存在重复结果记录应该拒绝', () => {

        const results = [
            createResult(taskId, 'doc-001', 'completed'),
            createResult(taskId, 'doc-001', 'completed')
        ];

        expect(() => {
            buildRecoveryPlan(
                { taskId, itemIds },
                results,
                1
            );
        }).toThrow(/Duplicate Result Record/);
    });

    it('Checkpoint版本为0应该拒绝', () => {

        expect(() => {
            buildRecoveryPlan(
                { taskId, itemIds },
                [],
                0
            );
        }).toThrow(/Invalid Checkpoint Version/);
    });
});

// =====================================================
// 4. 三模块整合测试
// =====================================================

describe('Recovery Coordinator - Integration', () => {

    // -------------------------------------------------
    // 测试1：首次恢复
    // -------------------------------------------------

    it('没有任何结果时应该从第一份文档开始处理', () => {

        const taskId = 'rc-integration-001';

        const itemIds = [
            'doc-001',
            'doc-002',
            'doc-003'
        ];

        initializeTask(taskId, itemIds);

        const result = recoverTask({
            taskId,
            itemIds
        });

        expect(result.plan.nextAct).toBe('process');
        expect(result.plan.completedItems).toBe(0);

        expect(result.checkpoint.checkpointVersion).toBe(1);

        expect(result.taskMemory.status).toBe('running');
        expect(result.taskMemory.currentItemId).toBe('doc-001');
    });

    // -------------------------------------------------
    // 测试2：Result已保存，Checkpoint尚未更新
    // -------------------------------------------------

    it('应该根据ResultStore推进尚未更新的Checkpoint', () => {

        const taskId = 'rc-integration-002';

        const itemIds = [
            'doc-001',
            'doc-002',
            'doc-003'
        ];

        initializeTask(taskId, itemIds);

        // ResultStore已经成功保存
        saveResult({
            taskId,
            itemId: 'doc-001',
            result: '文档1摘要',
            status: 'completed'
        });

        // Checkpoint仍然停留在V1
        const oldCheckpoint = getCheckpoint(taskId);

        expect(oldCheckpoint?.completedItems).toBe(0);

        // 执行恢复
        const result = recoverTask({
            taskId,
            itemIds
        });

        expect(result.plan.completedItems).toBe(1);
        expect(result.plan.nextItemId).toBe('doc-002');

        expect(result.checkpoint.completedItems).toBe(1);
        expect(result.checkpoint.nextItemId).toBe('doc-002');
        expect(result.checkpoint.checkpointVersion).toBe(2);

        expect(result.taskMemory.completedItems).toBe(1);
        expect(result.taskMemory.currentItemId).toBe('doc-002');
    });

    // -------------------------------------------------
    // 测试3：失败文档重试
    // -------------------------------------------------

    it('failed文档重试成功后应该继续恢复', () => {

        const taskId = 'rc-integration-003';

        const itemIds = [
            'doc-001',
            'doc-002',
            'doc-003',
            'doc-004'
        ];

        initializeTask(taskId, itemIds);

        // 前两份文档完成
        saveResult({
            taskId,
            itemId: 'doc-001',
            result: '结果1',
            status: 'completed'
        });

        saveResult({
            taskId,
            itemId: 'doc-002',
            result: '结果2',
            status: 'completed'
        });

        // 第三份文档失败
        saveResult({
            taskId,
            itemId: 'doc-003',
            result: '处理失败',
            status: 'failed'
        });

        const firstRecovery = recoverTask({
            taskId,
            itemIds
        });

        expect(firstRecovery.plan.nextAct).toBe('retry');
        expect(firstRecovery.plan.nextItemId).toBe('doc-003');
        expect(firstRecovery.plan.completedItems).toBe(2);

        // 重试成功
        const retryResult = saveResult({
            taskId,
            itemId: 'doc-003',
            result: '重新处理成功',
            status: 'completed'
        });

        expect(retryResult).toBe(true);

        // 第四份文档完成
        saveResult({
            taskId,
            itemId: 'doc-004',
            result: '结果4',
            status: 'completed'
        });

        // 再次恢复
        const finalRecovery = recoverTask({
            taskId,
            itemIds
        });

        expect(finalRecovery.plan.nextAct).toBe('completed');
        expect(finalRecovery.plan.completedItems).toBe(4);
        expect(finalRecovery.plan.nextItemId).toBeNull();

        expect(finalRecovery.checkpoint.completedItems).toBe(4);
        expect(finalRecovery.checkpoint.nextItemId).toBeNull();
        expect(finalRecovery.checkpoint.checkpointVersion).toBe(3);

        expect(finalRecovery.taskMemory.status).toBe('completed');
        expect(finalRecovery.taskMemory.currentItemId).toBeNull();
    });

    // -------------------------------------------------
    // 测试4：版本冲突
    // -------------------------------------------------

    it('旧版本RecoveryPlan不应该覆盖新Checkpoint', () => {

        const taskId = 'rc-integration-004';

        const itemIds = [
            'doc-001',
            'doc-002'
        ];

        initializeTask(taskId, itemIds);

        // 读取V1并生成恢复计划
        const plan = prepareRecovery({
            taskId,
            itemIds
        });

        expect(plan.expectedCheckpointVersion).toBe(1);

        // 模拟其他执行者更新Checkpoint到V2
        updateCheckpoint({
            taskId,
            expectedVersion: 1,
            completedItems: 0,
            nextItemId: 'doc-001'
        });

        // 再使用旧计划提交
        expect(() => {
            executeRecoveryPlan(plan);
        }).toThrow(/版本冲突/);

        const checkpoint = getCheckpoint(taskId);

        expect(checkpoint?.checkpointVersion).toBe(2);
    });

    // -------------------------------------------------
    // 测试5：所有文档完成
    // -------------------------------------------------

    it('所有文档完成后两个位置字段都应该为null', () => {

        const taskId = 'rc-integration-005';

        const itemIds = [
            'doc-001',
            'doc-002',
            'doc-003'
        ];

        initializeTask(taskId, itemIds);

        // 保存全部结果
        for (const itemId of itemIds) {
            saveResult({
                taskId,
                itemId,
                result: '处理成功',
                status: 'completed'
            });
        }

        const result = recoverTask({
            taskId,
            itemIds
        });

        expect(result.plan.nextItemId).toBeNull();

        expect(result.checkpoint.nextItemId).toBeNull();

        expect(result.taskMemory.currentItemId).toBeNull();

        expect(result.taskMemory.status).toBe('completed');

        expect(result.checkpoint.completedItems).toBe(3);
    });

    // -------------------------------------------------
    // 测试6：TaskMemory与ResultStore不一致
    // -------------------------------------------------

    it('TaskMemory进度超过ResultStore时应该拒绝恢复', () => {

        const taskId = 'rc-integration-006';

        const itemIds = [
            'doc-001',
            'doc-002',
            'doc-003'
        ];

        initializeTask(taskId, itemIds);

        // ResultStore只有一份完成记录
        saveResult({
            taskId,
            itemId: 'doc-001',
            result: '处理成功',
            status: 'completed'
        });

        // 人为制造TaskMemory数据不一致
        updateTaskMemory({
            taskId,
            status: 'running',
            completedItems: 2,
            currentItemId: 'doc-003'
        });

        expect(() => {
            prepareRecovery({
                taskId,
                itemIds
            });
        }).toThrow(/TaskMemory/);

    });

    // -------------------------------------------------
    // 测试7：恢复后TaskMemory和Checkpoint一致
    // -------------------------------------------------

    it('恢复完成后TaskMemory与Checkpoint进度应该一致', () => {

        const taskId = 'rc-integration-007';

        const itemIds = [
            'doc-001',
            'doc-002',
            'doc-003'
        ];

        initializeTask(taskId, itemIds);

        saveResult({
            taskId,
            itemId: 'doc-001',
            result: '结果1',
            status: 'completed'
        });

        saveResult({
            taskId,
            itemId: 'doc-002',
            result: '结果2',
            status: 'completed'
        });

        const result = recoverTask({
            taskId,
            itemIds
        });

        const task = getTaskMemory(taskId);
        const checkpoint = getCheckpoint(taskId);

        expect(task?.completedItems).toBe(2);
        expect(checkpoint?.completedItems).toBe(2);

        expect(task?.currentItemId).toBe('doc-003');
        expect(checkpoint?.nextItemId).toBe('doc-003');

        expect(result.taskMemory.status).toBe('running');
    });
});
