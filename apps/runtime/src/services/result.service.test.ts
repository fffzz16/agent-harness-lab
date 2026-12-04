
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
    TaskItemResultAlreadyExistsError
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

});
