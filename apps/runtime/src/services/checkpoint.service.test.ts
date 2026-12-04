
import {
    describe,
    it,
    expect,
    beforeEach
} from 'vitest';

import {
    CheckpointService
} from './checkpoint.service.js';

import {
    FakeCheckpointRepository
} from './fake-checkpoint.repository.js';

import {
    InvalidTaskCheckpointError,
    TaskCheckpointAlreadyExistsError,
    TaskCheckpointNotFoundError,
    CheckpointVersionConflictError,
    CheckpointProgressRegressionError
} from '../errors/checkpoint.errors.js';


// =====================================================
// 1. Test Environment
// =====================================================

let repository: FakeCheckpointRepository;

let service: CheckpointService;


// =====================================================
// 2. Initialize
// =====================================================

beforeEach(() => {

    repository = new FakeCheckpointRepository();

    service = new CheckpointService(repository);
});


// =====================================================
// 3. CheckpointService Tests
// =====================================================

describe('CheckpointService Tests', () => {


    // -------------------------------------------------
    // 3.1 Create
    // -------------------------------------------------

    it('应该成功创建Checkpoint', async () => {

        const result = await service.createCheckpoint({

            taskId: 'task-001',

            nextItemId: 'doc-001'
        });

        expect(result).toMatchObject({

            taskId: 'task-001',

            completedItems: 0,

            nextItemId: 'doc-001',

            checkpointVersion: 1
        });

        expect(result.savedAt).toBeDefined();
    });


    // -------------------------------------------------
    // 3.2 Invalid taskId
    // -------------------------------------------------

    it('taskId为空时应该抛出异常', async () => {

        await expect(
            service.createCheckpoint({

                taskId: ' ',

                nextItemId: 'doc-001'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 3.3 Invalid nextItemId
    // -------------------------------------------------

    it('创建时nextItemId为空应该抛出异常', async () => {

        await expect(
            service.createCheckpoint({

                taskId: 'task-002',

                nextItemId: ' '
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 3.4 Duplicate Create
    // -------------------------------------------------

    it('不允许重复创建Checkpoint', async () => {

        const input = {

            taskId: 'task-003',

            nextItemId: 'doc-001'
        };

        await service.createCheckpoint(input);

        await expect(
            service.createCheckpoint(input)
        ).rejects.toBeInstanceOf(
            TaskCheckpointAlreadyExistsError
        );
    });


    // -------------------------------------------------
    // 3.5 Find Existing
    // -------------------------------------------------

    it('应该成功查询已存在的Checkpoint', async () => {

        await service.createCheckpoint({

            taskId: 'task-004',

            nextItemId: 'doc-001'
        });

        const result = await service.getCheckpoint(
            'task-004'
        );

        expect(result?.taskId).toBe('task-004');
    });


    // -------------------------------------------------
    // 3.6 Find Missing
    // -------------------------------------------------

    it('查询不存在的Checkpoint应该返回null', async () => {

        const result = await service.getCheckpoint(
            'task-not-exist'
        );

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 3.7 Invalid Find Input
    // -------------------------------------------------

    it('查询时taskId为空应该抛出异常', async () => {

        await expect(
            service.getCheckpoint(' ')
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 3.8 Update
    // -------------------------------------------------

    it('应该成功更新Checkpoint并递增版本', async () => {

        await service.createCheckpoint({

            taskId: 'task-008',

            nextItemId: 'doc-001'
        });

        const result = await service.updateCheckpoint({

            taskId: 'task-008',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        expect(result.checkpointVersion).toBe(2);

        expect(result.completedItems).toBe(1);

        expect(result.nextItemId).toBe('doc-002');
    });


    // -------------------------------------------------
    // 3.9 Update Missing
    // -------------------------------------------------

    it('更新不存在的Checkpoint应该抛出异常', async () => {

        await expect(
            service.updateCheckpoint({

                taskId: 'task-not-exist',

                expectedVersion: 1,

                completedItems: 1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            TaskCheckpointNotFoundError
        );
    });


    // -------------------------------------------------
    // 3.10 Invalid Expected Version
    // -------------------------------------------------

    it('expectedVersion不合法应该抛出异常', async () => {

        await expect(
            service.updateCheckpoint({

                taskId: 'task-010',

                expectedVersion: 0,

                completedItems: 1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 3.11 Invalid Completed Items
    // -------------------------------------------------

    it('completedItems不能为负数', async () => {

        await expect(
            service.updateCheckpoint({

                taskId: 'task-011',

                expectedVersion: 1,

                completedItems: -1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 3.12 Invalid Next Item
    // -------------------------------------------------

    it('nextItemId不能是空字符串', async () => {

        await expect(
            service.updateCheckpoint({

                taskId: 'task-012',

                expectedVersion: 1,

                completedItems: 1,

                nextItemId: ' '
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 3.13 Version Conflict
    // -------------------------------------------------

    it('使用过期版本更新应该触发版本冲突', async () => {

        await service.createCheckpoint({

            taskId: 'task-013',

            nextItemId: 'doc-001'
        });

        await service.updateCheckpoint({

            taskId: 'task-013',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        await expect(
            service.updateCheckpoint({

                taskId: 'task-013',

                expectedVersion: 1,

                completedItems: 2,

                nextItemId: 'doc-003'
            })
        ).rejects.toBeInstanceOf(
            CheckpointVersionConflictError
        );
    });


    // -------------------------------------------------
    // 3.14 Progress Regression
    // -------------------------------------------------

    it('不允许完成数量倒退', async () => {

        await service.createCheckpoint({

            taskId: 'task-014',

            nextItemId: 'doc-001'
        });

        await service.updateCheckpoint({

            taskId: 'task-014',

            expectedVersion: 1,

            completedItems: 5,

            nextItemId: 'doc-006'
        });

        await expect(
            service.updateCheckpoint({

                taskId: 'task-014',

                expectedVersion: 2,

                completedItems: 3,

                nextItemId: 'doc-004'
            })
        ).rejects.toBeInstanceOf(
            CheckpointProgressRegressionError
        );
    });


    // -------------------------------------------------
    // 3.15 Completed Checkpoint
    // -------------------------------------------------

    it('nextItemId为null时允许保存完成状态', async () => {

        await service.createCheckpoint({

            taskId: 'task-015',

            nextItemId: 'doc-001'
        });

        const result = await service.updateCheckpoint({

            taskId: 'task-015',

            expectedVersion: 1,

            completedItems: 10,

            nextItemId: null
        });

        expect(result.nextItemId).toBeNull();

        expect(result.checkpointVersion).toBe(2);
    });

});
