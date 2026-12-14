
import {
    describe,
    it,
    expect,
    beforeEach,
    vi
} from 'vitest';

import {
    RecoveryCoordinator
} from './recovery-coordinator.js';

import type {
    RecoveryCoordinatorDependencies
} from './recovery-coordinator.js';

import type {
    Task
} from '../domain/task.js';

import type {
    TaskCheckpoint
} from '../domain/task-checkpoint.js';

import type {
    TaskItemResult
} from '../domain/task-item-result.js';

import type {
    TaskManifestItem
} from '../domain/task-manifest.js';


// =====================================================
// 1. Test Constants
// =====================================================

const TASK_ID = 'task-001';

const ITEM_IDS = [
    'doc-001',
    'doc-002'
];


// =====================================================
// 2. Repository Mocks
// =====================================================

const repositoryMocks = {

    findTaskForUpdate: vi.fn(),

    updateTask: vi.fn(),

    listResults: vi.fn(),

    findCheckpoint: vi.fn(),

    updateCheckpoint: vi.fn(),

    listManifest: vi.fn()

};


// =====================================================
// 3. Test Data Builders
// =====================================================

function makeTask(
    overrides: Partial<Task> = {}
): Task {

    return {

        taskId: TASK_ID,

        status: 'failed',

        completedItems: 0,

        currentItemId: 'doc-001',

        updatedAt: new Date().toISOString(),

        ...overrides
    };
}


function makeCheckpoint(
    overrides: Partial<TaskCheckpoint> = {}
): TaskCheckpoint {

    return {

        taskId: TASK_ID,

        completedItems: 0,

        nextItemId: 'doc-001',

        checkpointVersion: 1,

        savedAt: new Date().toISOString(),

        ...overrides
    };
}


function makeResult(
    itemId: string,
    status: 'completed' | 'failed'
): TaskItemResult {

    return {

        taskId: TASK_ID,

        itemId,

        result: `result-${itemId}`,

        status,

        producedAt: new Date().toISOString()
    };
}


function makeManifestItem(
    itemId: string,
    itemOrder: number
): TaskManifestItem {

    return {

        taskId: TASK_ID,

        itemId,

        itemOrder
    };
}


// =====================================================
// 4. Test Environment
// =====================================================

let coordinator: RecoveryCoordinator;


// =====================================================
// 5. Initialize Test Environment
// =====================================================

beforeEach(() => {

    vi.resetAllMocks();


    // ---------------------------------------------
    // 5.1 Create Coordinator Dependencies
    // ---------------------------------------------

    const dependencies: RecoveryCoordinatorDependencies = {

        taskRepository: {

            findByIdForUpdate:
                repositoryMocks.findTaskForUpdate,

            update:
                repositoryMocks.updateTask
        },

        resultRepository: {

            listByTask:
                repositoryMocks.listResults
        },

        checkpointRepository: {

            findByTaskId:
                repositoryMocks.findCheckpoint,

            update:
                repositoryMocks.updateCheckpoint
        },

        manifestRepository: {

            listByTask:
                repositoryMocks.listManifest
        }
    };


    // 直接实例化 Coordinator
    // 不经过 RecoveryService

    coordinator = new RecoveryCoordinator(
        dependencies
    );


    // ---------------------------------------------
    // 5.2 Default Task
    // ---------------------------------------------

    repositoryMocks.findTaskForUpdate.mockResolvedValue(
        makeTask()
    );


    // ---------------------------------------------
    // 5.3 Default Manifest
    // ---------------------------------------------

    repositoryMocks.listManifest.mockResolvedValue([

        makeManifestItem('doc-001', 0),

        makeManifestItem('doc-002', 1)

    ]);


    // ---------------------------------------------
    // 5.4 Default Results
    // ---------------------------------------------

    repositoryMocks.listResults.mockResolvedValue([

        makeResult('doc-001', 'completed'),

        makeResult('doc-002', 'failed')

    ]);


    // ---------------------------------------------
    // 5.5 Default Checkpoint
    // ---------------------------------------------

    repositoryMocks.findCheckpoint.mockResolvedValue(
        makeCheckpoint()
    );


    // ---------------------------------------------
    // 5.6 Default Checkpoint Update
    // ---------------------------------------------

    repositoryMocks.updateCheckpoint.mockResolvedValue(

        makeCheckpoint({

            completedItems: 1,

            nextItemId: 'doc-002',

            checkpointVersion: 2

        })
    );


    // ---------------------------------------------
    // 5.7 Default Task Update
    // ---------------------------------------------

    repositoryMocks.updateTask.mockResolvedValue(

        makeTask({

            status: 'running',

            completedItems: 1,

            currentItemId: 'doc-002'

        })
    );
});


// =====================================================
// 6. RecoveryCoordinator Tests
// =====================================================

describe('RecoveryCoordinator Tests', () => {


    // -------------------------------------------------
    // 6.0 Recovery No-op
    // -------------------------------------------------
    it('Task和Checkpoint已经与RecoveryPlan一致时不应重复更新', async () => {

    // =============================================
    // Step 1：准备已经与恢复计划一致的 Task
    // =============================================

    repositoryMocks.findTaskForUpdate.mockResolvedValue(

        makeTask({

            status: 'running',

            completedItems: 1,

            currentItemId: 'doc-002'

        })
    );


    // =============================================
    // Step 2：准备已经与恢复计划一致的 Checkpoint
    // =============================================

    repositoryMocks.findCheckpoint.mockResolvedValue(

        makeCheckpoint({

            completedItems: 1,

            nextItemId: 'doc-002'

        })
    );


    // =============================================
    // Step 3：执行完整恢复
    // =============================================

    const result = await coordinator.recover(
        TASK_ID
    );


    // =============================================
    // Step 4：验证 RecoveryPlan
    // =============================================

    expect(result.plan).toEqual({

        taskId: TASK_ID,

        completedItems: 1,

        nextItemId: 'doc-002',

        nextAct: 'retry',

        expectedCheckpointVersion: 1

    });


    // =============================================
    // Step 5：验证 Task 没有发生不必要的更新
    // =============================================

    expect(result.task).toMatchObject({

        taskId: TASK_ID,

        status: 'running',

        completedItems: 1,

        currentItemId: 'doc-002'

    });


    // =============================================
    // Step 6：验证 Checkpoint 没有发生不必要的更新
    // =============================================

    expect(result.checkpoint).toMatchObject({

        taskId: TASK_ID,

        completedItems: 1,

        nextItemId: 'doc-002',

        checkpointVersion: 1

    });


    // =============================================
    // Step 7：验证 Manifest
    // =============================================

    expect(result.items).toEqual([

        makeManifestItem('doc-001', 0),

        makeManifestItem('doc-002', 1)

    ]);


    // =============================================
    // Step 8：验证没有重复写入
    // =============================================

    expect(
        repositoryMocks.updateCheckpoint
    ).not.toHaveBeenCalled();

    expect(
        repositoryMocks.updateTask
    ).not.toHaveBeenCalled();

});


    // -------------------------------------------------
    // 6.1 Normal Recovery
    // -------------------------------------------------

    it('应该成功恢复失败任务并返回完整Manifest', async () => {

        const result = await coordinator.recover(
            TASK_ID
        );


        expect(result.plan).toEqual({

            taskId: TASK_ID,

            completedItems: 1,

            nextItemId: 'doc-002',

            nextAct: 'retry',

            expectedCheckpointVersion: 1

        });


        expect(result.items).toEqual([

            makeManifestItem('doc-001', 0),

            makeManifestItem('doc-002', 1)

        ]);


        expect(
            repositoryMocks.updateCheckpoint
        ).toHaveBeenCalledWith({

            taskId: TASK_ID,

            expectedVersion: 1,

            completedItems: 1,

            nextItemId: 'doc-002'

        });


        expect(
            repositoryMocks.updateTask
        ).toHaveBeenCalledWith({

            taskId: TASK_ID,

            status: 'running',

            completedItems: 1,

            currentItemId: 'doc-002'

        });


        expect(result.checkpoint.checkpointVersion).toBe(2);

        expect(result.task.status).toBe('running');

        // =============================================
        // 验证 PreparedRecovery 数据只读取一次
        // =============================================

        // Task 只读取一次
        expect(
            repositoryMocks.findTaskForUpdate
        ).toHaveBeenCalledTimes(1);

        // Manifest 只读取一次
        expect(
            repositoryMocks.listManifest
        ).toHaveBeenCalledTimes(1);

        // Result 只读取一次
        expect(
            repositoryMocks.listResults
        ).toHaveBeenCalledTimes(1);

        // Checkpoint 只读取一次
        expect(
            repositoryMocks.findCheckpoint
        ).toHaveBeenCalledTimes(1);


        // =============================================
        // 验证执行阶段使用准备阶段生成的结果
        // =============================================

        // 先更新 Checkpoint
        expect(
            repositoryMocks.updateCheckpoint
        ).toHaveBeenCalledTimes(1);

        // 再更新 Task
        expect(
            repositoryMocks.updateTask
        ).toHaveBeenCalledTimes(1);

        // =============================================
        // 验证执行阶段更新顺序
        // =============================================

        // Checkpoint 必须更新一次
        expect(
            repositoryMocks.updateCheckpoint
        ).toHaveBeenCalledTimes(1);

        // Task 必须更新一次
        expect(
            repositoryMocks.updateTask
        ).toHaveBeenCalledTimes(1);


        // 验证 Checkpoint 更新必须先于 Task 更新
        expect(
            repositoryMocks.updateCheckpoint
                .mock.invocationCallOrder[0]
        ).toBeLessThan(
            repositoryMocks.updateTask
                .mock.invocationCallOrder[0]
        );

    });


    // -------------------------------------------------
    // 6.2 No Result
    // -------------------------------------------------

    it('没有Result时应该返回process', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            makeTask({

                status: 'pending',

                completedItems: 0,

                currentItemId: null

            })
        );

        repositoryMocks.listResults.mockResolvedValue([]);


        const result = await coordinator.recover(
            TASK_ID
        );


        expect(result.plan.nextAct).toBe('process');

        expect(result.plan.completedItems).toBe(0);

        expect(result.plan.nextItemId).toBe('doc-001');


        expect(
            repositoryMocks.updateTask
        ).toHaveBeenCalledWith({

            taskId: TASK_ID,

            status: 'running',

            completedItems: 0,

            currentItemId: 'doc-001'

        });


        expect(
            repositoryMocks.updateCheckpoint
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.3 All Results Completed
    // -------------------------------------------------

    it('所有Result完成后应该更新Task和Checkpoint', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            makeTask({

                status: 'running',

                completedItems: 1,

                currentItemId: 'doc-002'

            })
        );

        repositoryMocks.listResults.mockResolvedValue([

            makeResult('doc-001', 'completed'),

            makeResult('doc-002', 'completed')

        ]);

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 1,

                nextItemId: 'doc-002'

            })
        );

        repositoryMocks.updateCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 2,

                nextItemId: null,

                checkpointVersion: 2

            })
        );

        repositoryMocks.updateTask.mockResolvedValue(
            makeTask({

                status: 'completed',

                completedItems: 2,

                currentItemId: null

            })
        );


        const result = await coordinator.recover(
            TASK_ID
        );


        expect(result.plan.nextAct).toBe('completed');

        expect(result.plan.completedItems).toBe(2);

        expect(result.plan.nextItemId).toBeNull();


        expect(
            repositoryMocks.updateCheckpoint
        ).toHaveBeenCalledWith({

            taskId: TASK_ID,

            expectedVersion: 1,

            completedItems: 2,

            nextItemId: null

        });


        expect(
            repositoryMocks.updateTask
        ).toHaveBeenCalledWith({

            taskId: TASK_ID,

            status: 'completed',

            completedItems: 2,

            currentItemId: null

        });
    });


    // -------------------------------------------------
    // 6.4 Already Consistent
    // -------------------------------------------------

    it('Task和Checkpoint已经一致时不应该重复更新', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            makeTask({

                status: 'running',

                completedItems: 1,

                currentItemId: 'doc-002'

            })
        );

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 1,

                nextItemId: 'doc-002'

            })
        );


        const result = await coordinator.recover(
            TASK_ID
        );


        expect(result.plan.nextAct).toBe('retry');


        expect(
            repositoryMocks.updateCheckpoint
        ).not.toHaveBeenCalled();


        expect(
            repositoryMocks.updateTask
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.5 Invalid Task ID
    // -------------------------------------------------

    it('taskId为空时应该拒绝恢复', async () => {

        await expect(
            coordinator.recover('   ')
        ).rejects.toThrow('taskId不能为空');


        expect(
            repositoryMocks.findTaskForUpdate
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.6 Normalize Task ID
    // -------------------------------------------------

    it('taskId应该在查询前进行规范化', async () => {

        await coordinator.recover(
            ' task-001 '
        );


        expect(
            repositoryMocks.findTaskForUpdate
        ).toHaveBeenCalledWith(TASK_ID);


        expect(
            repositoryMocks.listManifest
        ).toHaveBeenCalledWith(TASK_ID);
    });


    // -------------------------------------------------
    // 6.7 Task Not Found
    // -------------------------------------------------

    it('Task不存在时应该抛出异常', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            null
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            `Task not found: ${TASK_ID}`
        );


        expect(
            repositoryMocks.listManifest
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.8 Empty Manifest
    // -------------------------------------------------

    it('Manifest为空时应该抛出异常', async () => {

        repositoryMocks.listManifest.mockResolvedValue([]);


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Task Manifest不存在或为空'
        );
    });


    // -------------------------------------------------
    // 6.9 Invalid Manifest Order
    // -------------------------------------------------

    it('Manifest顺序不连续时应该抛出异常', async () => {

        repositoryMocks.listManifest.mockResolvedValue([

            makeManifestItem('doc-001', 1),

            makeManifestItem('doc-002', 2)

        ]);


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Task Manifest数据不完整或顺序异常'
        );


        expect(
            repositoryMocks.listResults
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.10 Result Outside Manifest
    // -------------------------------------------------

    it('存在Manifest之外的Result时应该抛出异常', async () => {

        repositoryMocks.listResults.mockResolvedValue([

            makeResult('doc-999', 'completed')

        ]);


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Result不属于Task Manifest: doc-999'
        );


        expect(
            repositoryMocks.findCheckpoint
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.11 Checkpoint Not Found
    // -------------------------------------------------

    it('Checkpoint不存在时应该抛出异常', async () => {

        repositoryMocks.findCheckpoint.mockResolvedValue(
            null
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Task Checkpoint不存在'
        );
    });


    // -------------------------------------------------
    // 6.12 Checkpoint Exceeds Manifest
    // -------------------------------------------------

    it('Checkpoint完成数量超过Manifest时应该抛出异常', async () => {

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 3,

                nextItemId: null

            })
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Checkpoint完成数量超过Manifest数量'
        );
    });


    // -------------------------------------------------
    // 6.13 Checkpoint Manifest Mismatch
    // -------------------------------------------------

    it('Checkpoint的nextItemId错误时应该抛出异常', async () => {

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 0,

                nextItemId: 'doc-002'

            })
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Checkpoint与Manifest不一致'
        );
    });


    // -------------------------------------------------
    // 6.14 Result Behind Checkpoint
    // -------------------------------------------------

    it('Result进度落后于Checkpoint时应该拒绝恢复', async () => {

        repositoryMocks.listResults.mockResolvedValue([]);

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 1,

                nextItemId: 'doc-002'

            })
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Result进度落后于Checkpoint，拒绝自动恢复'
        );


        expect(
            repositoryMocks.updateCheckpoint
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.15 Completed Task With Incomplete Results
    // -------------------------------------------------

    it('Task为completed但Result不完整时应该抛出异常', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            makeTask({

                status: 'completed',

                completedItems: 0,

                currentItemId: null

            })
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Task状态为completed，但Result尚未全部完成'
        );


        expect(
            repositoryMocks.updateTask
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.16 Task Progress Ahead
    // -------------------------------------------------

    it('Task完成数量超过Result实际进度时应该抛出异常', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            makeTask({

                status: 'failed',

                completedItems: 1,

                currentItemId: 'doc-002'

            })
        );

        repositoryMocks.listResults.mockResolvedValue([]);


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Task进度超过Result实际完成进度'
        );
    });


    // -------------------------------------------------
    // 6.17 Checkpoint Update Failure
    // -------------------------------------------------

    it('Checkpoint更新失败时不应该继续更新Task', async () => {

        repositoryMocks.updateCheckpoint.mockRejectedValue(
            new Error('Checkpoint update failed')
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow(
            'Checkpoint update failed'
        );


        expect(
            repositoryMocks.updateTask
        ).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 6.18 Task Update Failure
    // -------------------------------------------------

    it('Task更新失败时应该抛出异常', async () => {

        repositoryMocks.updateTask.mockResolvedValue(
            null
        );


        await expect(
            coordinator.recover(TASK_ID)
        ).rejects.toThrow('Task更新失败');
    });

});
