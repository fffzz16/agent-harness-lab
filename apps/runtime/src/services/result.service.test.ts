
import {
    describe,
    it,
    expect,
    beforeEach
} from 'vitest';

import {
    ResultService
} from './result.service.js';

import {
    FakeResultRepository
} from './fake-result.repository.js';

import {
    InvalidTaskItemResultError,
    TaskItemResultAlreadyExistsError,
    TaskItemResultAlreadyCompletedError
} from '../errors/result.errors.js';

import type {
    ResultRepository
} from '../repositories/result.repository.js';


// =====================================================
// 1. Test Environment
// =====================================================

let repository: ResultRepository;

let service: ResultService;


// =====================================================
// 2. Initialize
// =====================================================

beforeEach(() => {

    repository = new FakeResultRepository();

    service = new ResultService(repository);
});


// =====================================================
// 3. ResultService Tests
// =====================================================

describe('ResultService Tests', () => {


    // 3.1 创建结果

    it('应该成功创建结果', async () => {

        const result = await service.createResult({

            taskId: 'task-001',

            itemId: 'doc-001',

            result: 'Knowledge extracted',

            status: 'completed'
        });

        expect(result).toMatchObject({

            taskId: 'task-001',

            itemId: 'doc-001',

            result: 'Knowledge extracted',

            status: 'completed'
        });

        expect(result.producedAt).toBeDefined();
    });


    // 3.2 taskId 不能为空

    it('taskId为空时应该抛出异常', async () => {

        await expect(
            service.createResult({

                taskId: '',

                itemId: 'doc-001',

                result: 'Result',

                status: 'completed'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskItemResultError
        );
    });


    // 3.3 itemId 不能为空

    it('itemId为空时应该抛出异常', async () => {

        await expect(
            service.createResult({

                taskId: 'task-001',

                itemId: ' ',

                result: 'Result',

                status: 'completed'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskItemResultError
        );
    });


    // 3.4 result 不能为空

    it('result为空时应该抛出异常', async () => {

        await expect(
            service.createResult({

                taskId: 'task-001',

                itemId: 'doc-001',

                result: '  ',

                status: 'completed'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskItemResultError
        );
    });


    // 3.5 status 必须合法

    it('status不合法时应该抛出异常', async () => {

        await expect(
            service.createResult({

                taskId: 'task-001',

                itemId: 'doc-001',

                result: 'Result',

                status: 'processing' as 'completed'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskItemResultError
        );
    });


    // 3.6 查询存在的结果

    it('应该成功查询已存在的结果', async () => {

        await service.createResult({

            taskId: 'task-002',

            itemId: 'doc-001',

            result: 'Result',

            status: 'completed'
        });

        const result = await service.getResult(
            'task-002',
            'doc-001'
        );

        expect(result?.taskId).toBe('task-002');
    });


    // 3.7 查询不存在的结果

    it('查询不存在的结果应该返回null', async () => {

        const result = await service.getResult(
            'task-003',
            'doc-not-exist'
        );

        expect(result).toBeNull();
    });


    // 3.8 更新结果

    it('应该成功更新结果', async () => {

        await service.createResult({

            taskId: 'task-004',

            itemId: 'doc-001',

            result: 'Old result',

            status: 'failed'
        });

        const updated = await service.updateResult({

            taskId: 'task-004',

            itemId: 'doc-001',

            result: 'New result',

            status: 'completed'
        });

        expect(updated?.result).toBe('New result');

        expect(updated?.status).toBe('completed');
    });


    // 3.9 更新不存在的结果

    it('更新不存在的结果应该返回null', async () => {

        const result = await service.updateResult({

            taskId: 'task-005',

            itemId: 'doc-001',

            result: 'New result',

            status: 'completed'
        });

        expect(result).toBeNull();
    });


    // 3.10 查询任务全部结果

    it('应该成功查询任务的全部结果', async () => {

        await service.createResult({

            taskId: 'task-006',

            itemId: 'doc-001',

            result: 'Result 1',

            status: 'completed'
        });

        await service.createResult({

            taskId: 'task-006',

            itemId: 'doc-002',

            result: 'Result 2',

            status: 'failed'
        });

        await service.createResult({

            taskId: 'task-other',

            itemId: 'doc-003',

            result: 'Other result',

            status: 'completed'
        });

        const results = await service.listResultsByTask(
            'task-006'
        );

        expect(results).toHaveLength(2);

        expect(
            results.every(item => item.taskId === 'task-006')
        ).toBe(true);
    });


    // 3.11 查询空列表

    it('没有结果时应该返回空数组', async () => {

        const results = await service.listResultsByTask(
            'task-007'
        );

        expect(results).toEqual([]);
    });


    // 3.12 重复创建

    it('不允许重复创建相同结果', async () => {

        const input = {

            taskId: 'task-008',

            itemId: 'doc-001',

            result: 'Result',

            status: 'completed' as const
        };

        await service.createResult(input);

        await expect(
            service.createResult(input)
        ).rejects.toBeInstanceOf(
            TaskItemResultAlreadyExistsError
        );
    });


    // =====================================================
    // 3.13 saveResult 首次保存
    // =====================================================

    it('saveResult应该成功创建首次结果', async () => {

        const outcome = await service.saveResult({

            taskId: 'task-009',

            itemId: 'doc-001',

            result: 'First result',

            status: 'completed'
        });

        expect(outcome.status).toBe('saved');

        if (outcome.status === 'saved') {

            expect(outcome.result.result).toBe('First result');

            expect(outcome.result.status).toBe('completed');
        }
    });


    // =====================================================
    // 3.14 failed -> completed
    // =====================================================

    it('saveResult应该允许failed重试为completed', async () => {

        await service.createResult({

            taskId: 'task-010',

            itemId: 'doc-001',

            result: 'First attempt failed',

            status: 'failed'
        });

        const outcome = await service.saveResult({

            taskId: 'task-010',

            itemId: 'doc-001',

            result: 'Retry succeeded',

            status: 'completed'
        });

        expect(outcome.status).toBe('saved');

        const saved = await service.getResult(
            'task-010',
            'doc-001'
        );

        expect(saved?.status).toBe('completed');

        expect(saved?.result).toBe('Retry succeeded');
    });


    // =====================================================
    // 3.15 failed -> failed
    // =====================================================

    it('saveResult应该允许failed重试为failed', async () => {

        await service.createResult({

            taskId: 'task-011',

            itemId: 'doc-001',

            result: 'First failure',

            status: 'failed'
        });

        const outcome = await service.saveResult({

            taskId: 'task-011',

            itemId: 'doc-001',

            result: 'Second failure',

            status: 'failed'
        });

        expect(outcome.status).toBe('saved');

        const saved = await service.getResult(
            'task-011',
            'doc-001'
        );

        expect(saved?.result).toBe('Second failure');

        expect(saved?.status).toBe('failed');
    });


    // =====================================================
    // 3.16 completed 不允许覆盖
    // =====================================================

    it('saveResult不能覆盖已经completed的结果', async () => {

        await service.createResult({

            taskId: 'task-012',

            itemId: 'doc-001',

            result: 'Original result',

            status: 'completed'
        });

        const outcome = await service.saveResult({

            taskId: 'task-012',

            itemId: 'doc-001',

            result: 'Overwritten result',

            status: 'failed'
        });

        expect(outcome).toEqual({

            status: 'already_completed'
        });

        const saved = await service.getResult(
            'task-012',
            'doc-001'
        );

        expect(saved?.result).toBe('Original result');

        expect(saved?.status).toBe('completed');
    });


    // =====================================================
    // 3.17 updateResult 不允许修改 completed
    // =====================================================

    it('updateResult不能修改已经completed的结果', async () => {

        await service.createResult({

            taskId: 'task-013',

            itemId: 'doc-001',

            result: 'Original result',

            status: 'completed'
        });

        await expect(
            service.updateResult({

                taskId: 'task-013',

                itemId: 'doc-001',

                result: 'New result',

                status: 'failed'
            })
        ).rejects.toBeInstanceOf(
            TaskItemResultAlreadyCompletedError
        );
    });


    // =====================================================
    // 3.18 saveResult 输入校验
    // =====================================================

    it('saveResult不允许空结果内容', async () => {

        await expect(
            service.saveResult({

                taskId: 'task-014',

                itemId: 'doc-001',

                result: '  ',

                status: 'completed'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskItemResultError
        );
    });


});
