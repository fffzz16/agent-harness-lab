
import {
    describe,
    it,
    expect,
    beforeEach
} from 'vitest';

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


beforeEach(() => {

    repository = new FakeCheckpointRepository();
});


// =====================================================
// 2. FakeCheckpointRepository Tests
// =====================================================

describe('FakeCheckpointRepository Tests', () => {


    // -------------------------------------------------
    // 2.1 Create
    // -------------------------------------------------

    it('应该成功创建Checkpoint并规范化输入', async () => {

        const result = await repository.create({

            taskId: ' task-001 ',

            nextItemId: ' doc-001 '
        });

        expect(result).toMatchObject({

            taskId: 'task-001',

            completedItems: 0,

            nextItemId: 'doc-001',

            checkpointVersion: 1
        });
    });


    it('taskId为空时应该拒绝创建', async () => {

        await expect(
            repository.create({

                taskId: '   ',

                nextItemId: 'doc-001'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    it('nextItemId为空时应该拒绝创建', async () => {

        await expect(
            repository.create({

                taskId: 'task-001',

                nextItemId: '   '
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    it('不允许重复创建Checkpoint', async () => {

        await repository.create({

            taskId: 'task-001',

            nextItemId: 'doc-001'
        });

        await expect(
            repository.create({

                taskId: ' task-001 ',

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            TaskCheckpointAlreadyExistsError
        );
    });


    // -------------------------------------------------
    // 2.2 Find
    // -------------------------------------------------

    it('应该根据规范化后的taskId查询Checkpoint', async () => {

        await repository.create({

            taskId: 'task-002',

            nextItemId: 'doc-001'
        });

        const result = await repository.findByTaskId(
            ' task-002 '
        );

        expect(result?.taskId).toBe('task-002');
    });


    it('taskId为空时应该拒绝查询', async () => {

        await expect(
            repository.findByTaskId('   ')
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    it('查询不存在的Checkpoint应该返回null', async () => {

        const result = await repository.findByTaskId(
            'task-not-exist'
        );

        expect(result).toBeNull();
    });


    // -------------------------------------------------
    // 2.3 Update Input Validation
    // -------------------------------------------------

    it('completedItems超过PostgreSQL INTEGER最大值时应该拒绝更新', async () => {

        await repository.create({

            taskId: 'task-003',

            nextItemId: 'doc-001'
        });

        await expect(
            repository.update({

                taskId: 'task-003',

                expectedVersion: 1,

                completedItems: 2_147_483_648,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    it('expectedVersion超过最大安全整数时应该拒绝更新', async () => {

        await repository.create({

            taskId: 'task-004',

            nextItemId: 'doc-001'
        });

        await expect(
            repository.update({

                taskId: 'task-004',

                expectedVersion:
                    Number.MAX_SAFE_INTEGER + 1,

                completedItems: 1,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    it('nextItemId为空字符串时应该拒绝更新', async () => {

        await repository.create({

            taskId: 'task-005',

            nextItemId: 'doc-001'
        });

        await expect(
            repository.update({

                taskId: 'task-005',

                expectedVersion: 1,

                completedItems: 1,

                nextItemId: '   '
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    it('completedItems为小数时应该拒绝更新', async () => {

        await repository.create({

            taskId: 'task-006',

            nextItemId: 'doc-001'
        });

        await expect(
            repository.update({

                taskId: 'task-006',

                expectedVersion: 1,

                completedItems: 1.5,

                nextItemId: 'doc-002'
            })
        ).rejects.toBeInstanceOf(
            InvalidTaskCheckpointError
        );
    });


    // -------------------------------------------------
    // 2.4 Update Business Rules
    // -------------------------------------------------

    it('应该成功更新Checkpoint并递增版本', async () => {

        await repository.create({

            taskId: 'task-007',

            nextItemId: 'doc-001'
        });

        const result = await repository.update({

            taskId: 'task-007',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        expect(result).toMatchObject({

            completedItems: 1,

            nextItemId: 'doc-002',

            checkpointVersion: 2
        });
    });


    it('nextItemId为null时应该允许保存完成状态', async () => {

        await repository.create({

            taskId: 'task-008',

            nextItemId: 'doc-001'
        });

        const result = await repository.update({

            taskId: 'task-008',

            expectedVersion: 1,

            completedItems: 10,

            nextItemId: null
        });

        expect(result.nextItemId).toBeNull();

        expect(result.checkpointVersion).toBe(2);
    });


    it('版本冲突时应该拒绝更新', async () => {

        await repository.create({

            taskId: 'task-009',

            nextItemId: 'doc-001'
        });

        await repository.update({

            taskId: 'task-009',

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'
        });

        await expect(
            repository.update({

                taskId: 'task-009',

                expectedVersion: 1,

                completedItems: 2,

                nextItemId: 'doc-003'
            })
        ).rejects.toBeInstanceOf(
            CheckpointVersionConflictError
        );
    });


    it('completedItems不能倒退', async () => {

        await repository.create({

            taskId: 'task-010',

            nextItemId: 'doc-001'
        });

        await repository.update({

            taskId: 'task-010',

            expectedVersion: 1,

            completedItems: 5,

            nextItemId: 'doc-006'
        });

        await expect(
            repository.update({

                taskId: 'task-010',

                expectedVersion: 2,

                completedItems: 3,

                nextItemId: 'doc-004'
            })
        ).rejects.toBeInstanceOf(
            CheckpointProgressRegressionError
        );
    });


    it('更新不存在的Checkpoint应该抛出异常', async () => {

        await expect(
            repository.update({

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
    // 2.5 Data Isolation
    // -------------------------------------------------

    it('修改查询结果不应该影响内部Checkpoint', async () => {

        await repository.create({

            taskId: 'task-011',

            nextItemId: 'doc-001'
        });

        const result = await repository.findByTaskId(
            'task-011'
        );

        result!.completedItems = 999;

        const saved = await repository.findByTaskId(
            'task-011'
        );

        expect(saved?.completedItems).toBe(0);
    });


    it('修改创建结果不应该影响内部Checkpoint', async () => {

        const created = await repository.create({

            taskId: 'task-012',

            nextItemId: 'doc-001'
        });

        created.completedItems = 999;

        const saved = await repository.findByTaskId(
            'task-012'
        );

        expect(saved?.completedItems).toBe(0);
    });

});
