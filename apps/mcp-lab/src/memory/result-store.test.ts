
import {
    describe,
    expect,
    it
} from 'vitest';

import {
    saveResult,
    getResult,
    getResultsByTask,
    hasCompletedResult
} from './result-store.js';

describe('ResultStore Tests', () => {

    // 1. 首次保存
    it('应该成功保存处理结果', () => {

        const result = saveResult({
            taskId: 'rs-test-001',
            itemId: 'doc-001',
            result: '文档摘要',
            status: 'completed'
        });

        expect(result).toBe(true);

        const saved = getResult({
            taskId: 'rs-test-001',
            itemId: 'doc-001'
        });

        expect(saved).toMatchObject({
            taskId: 'rs-test-001',
            itemId: 'doc-001',
            result: '文档摘要',
            status: 'completed'
        });

        expect(saved?.producedAt).toBeDefined();
    });

    // 2. completed结果不能覆盖
    it('已经完成的结果不能被覆盖', () => {

        saveResult({
            taskId: 'rs-test-002',
            itemId: 'doc-001',
            result: '原始结果',
            status: 'completed'
        });

        const result = saveResult({
            taskId: 'rs-test-002',
            itemId: 'doc-001',
            result: '新结果',
            status: 'completed'
        });

        expect(result).toBe(false);

        const saved = getResult({
            taskId: 'rs-test-002',
            itemId: 'doc-001'
        });

        expect(saved?.result).toBe('原始结果');
    });

    // 3. failed结果允许重试
    it('failed结果应该允许更新为completed', () => {

        saveResult({
            taskId: 'rs-test-003',
            itemId: 'doc-001',
            result: '处理失败',
            status: 'failed'
        });

        const result = saveResult({
            taskId: 'rs-test-003',
            itemId: 'doc-001',
            result: '重新处理成功',
            status: 'completed'
        });

        expect(result).toBe(true);

        const saved = getResult({
            taskId: 'rs-test-003',
            itemId: 'doc-001'
        });

        expect(saved?.status).toBe('completed');
        expect(saved?.result).toBe('重新处理成功');
    });

    // 4. 查询不存在的结果
    it('不存在的结果应该返回undefined', () => {

        const result = getResult({
            taskId: 'rs-test-004',
            itemId: 'doc-001'
        });

        expect(result).toBeUndefined();
    });

    // 5. 查询任务的全部结果
    it('应该返回指定任务的所有结果', () => {

        saveResult({
            taskId: 'rs-test-005',
            itemId: 'doc-001',
            result: '结果1',
            status: 'completed'
        });

        saveResult({
            taskId: 'rs-test-005',
            itemId: 'doc-002',
            result: '结果2',
            status: 'completed'
        });

        saveResult({
            taskId: 'rs-other-005',
            itemId: 'doc-003',
            result: '其他任务',
            status: 'completed'
        });

        const results = getResultsByTask('rs-test-005');

        expect(results).toHaveLength(2);

        expect(
            results.every(item => item.taskId === 'rs-test-005')
        ).toBe(true);
    });

    // 6. 判断是否完成
    it('应该正确判断completed状态', () => {

        saveResult({
            taskId: 'rs-test-006',
            itemId: 'doc-001',
            result: '成功',
            status: 'completed'
        });

        expect(hasCompletedResult({
            taskId: 'rs-test-006',
            itemId: 'doc-001'
        })).toBe(true);
    });

    // 7. 判断失败结果
    it('failed状态不应该被判断为已完成', () => {

        saveResult({
            taskId: 'rs-test-007',
            itemId: 'doc-001',
            result: '失败',
            status: 'failed'
        });

        expect(hasCompletedResult({
            taskId: 'rs-test-007',
            itemId: 'doc-001'
        })).toBe(false);
    });

    // 8. 查询结果隔离
    it('修改查询结果不能影响内部数据', () => {

        saveResult({
            taskId: 'rs-test-008',
            itemId: 'doc-001',
            result: '原始内容',
            status: 'completed'
        });

        const result = getResult({
            taskId: 'rs-test-008',
            itemId: 'doc-001'
        });

        if (result) {
            result.result = '修改后的内容';
        }

        const saved = getResult({
            taskId: 'rs-test-008',
            itemId: 'doc-001'
        });

        expect(saved?.result).toBe('原始内容');
    });
});
