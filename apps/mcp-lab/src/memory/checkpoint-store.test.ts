
import {
    describe,
    expect,
    it
} from 'vitest';

import {
    createCheckpoint,
    getCheckpoint,
    updateCheckpoint
} from './checkpoint-store.js';

describe('CheckpointStore Tests', () => {

    // 1. 首次创建
    it('首次创建版本号应该为1', () => {

        const result = createCheckpoint({
            taskId: 'cp-test-001',
            nextItemId: 'doc-001'
        });

        expect(result).toBe(true);

        const checkpoint = getCheckpoint('cp-test-001');

        expect(checkpoint).toEqual({
            taskId: 'cp-test-001',
            completedItems: 0,
            nextItemId: 'doc-001',
            checkpointVersion: 1
        });
    });

    // 2. 重复创建
    it('相同taskId不允许重复创建', () => {

        createCheckpoint({
            taskId: 'cp-test-002',
            nextItemId: 'doc-001'
        });

        const result = createCheckpoint({
            taskId: 'cp-test-002',
            nextItemId: 'doc-002'
        });

        expect(result).toBe(false);
    });

    // 3. 正常更新
    it('使用当前版本更新应该成功', () => {

        createCheckpoint({
            taskId: 'cp-test-003',
            nextItemId: 'doc-001'
        });

        const result = updateCheckpoint({
            taskId: 'cp-test-003',
            expectedVersion: 1,
            completedItems: 10,
            nextItemId: 'doc-011'
        });

        expect(result).toEqual({
            taskId: 'cp-test-003',
            completedItems: 10,
            nextItemId: 'doc-011',
            checkpointVersion: 2
        });
    });

    // 4. 版本号递增
    it('每次成功更新版本号增加1', () => {

        createCheckpoint({
            taskId: 'cp-test-004',
            nextItemId: 'doc-001'
        });

        updateCheckpoint({
            taskId: 'cp-test-004',
            expectedVersion: 1,
            completedItems: 10,
            nextItemId: 'doc-011'
        });

        const result = updateCheckpoint({
            taskId: 'cp-test-004',
            expectedVersion: 2,
            completedItems: 20,
            nextItemId: 'doc-021'
        });

        expect(result.checkpointVersion).toBe(3);
    });

    // 5. 旧版本更新拒绝
    it('使用过期版本更新应该失败', () => {

        createCheckpoint({
            taskId: 'cp-test-005',
            nextItemId: 'doc-001'
        });

        updateCheckpoint({
            taskId: 'cp-test-005',
            expectedVersion: 1,
            completedItems: 10,
            nextItemId: 'doc-011'
        });

        expect(() => {
            updateCheckpoint({
                taskId: 'cp-test-005',
                expectedVersion: 1,
                completedItems: 20,
                nextItemId: 'doc-021'
            });
        }).toThrow(/版本冲突/);

        const saved = getCheckpoint('cp-test-005');

        expect(saved?.completedItems).toBe(10);
        expect(saved?.checkpointVersion).toBe(2);
    });

    // 6. 进度不能倒退
    it('completedItems不能倒退', () => {

        createCheckpoint({
            taskId: 'cp-test-006',
            nextItemId: 'doc-001'
        });

        updateCheckpoint({
            taskId: 'cp-test-006',
            expectedVersion: 1,
            completedItems: 10,
            nextItemId: 'doc-011'
        });

        expect(() => {
            updateCheckpoint({
                taskId: 'cp-test-006',
                expectedVersion: 2,
                completedItems: 5,
                nextItemId: 'doc-006'
            });
        }).toThrow(/不能倒退/);
    });

    // 7. 允许任务完成
    it('nextItemId为null表示全部完成', () => {

        createCheckpoint({
            taskId: 'cp-test-007',
            nextItemId: 'doc-001'
        });

        const result = updateCheckpoint({
            taskId: 'cp-test-007',
            expectedVersion: 1,
            completedItems: 5,
            nextItemId: null
        });

        expect(result.completedItems).toBe(5);
        expect(result.nextItemId).toBeNull();
        expect(result.checkpointVersion).toBe(2);
    });

    // 8. 查询结果隔离
    it('修改查询结果不能影响内部数据', () => {

        createCheckpoint({
            taskId: 'cp-test-008',
            nextItemId: 'doc-001'
        });

        const checkpoint = getCheckpoint('cp-test-008');

        if (checkpoint) {
            checkpoint.completedItems = 99;
            checkpoint.checkpointVersion = 99;
        }

        const saved = getCheckpoint('cp-test-008');

        expect(saved?.completedItems).toBe(0);
        expect(saved?.checkpointVersion).toBe(1);
    });
});
