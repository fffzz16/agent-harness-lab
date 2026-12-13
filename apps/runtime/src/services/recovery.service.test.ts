
import {
    describe,
    it,
    expect,
    beforeEach,
    vi
} from 'vitest';

import {
    RecoveryService
} from './recovery.service.js';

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
    DatabaseExecutor
} from '../db/database-executor.js';

import type {
    TransactionManager
} from '../db/transaction-manager.js';


// =====================================================
// 1. Repository Mocks
// =====================================================

const repositoryMocks = vi.hoisted(() => ({

    findTaskForUpdate: vi.fn(),

    updateTask: vi.fn(),

    listResults: vi.fn(),

    findCheckpoint: vi.fn(),

    updateCheckpoint: vi.fn(),

    listManifest: vi.fn(),

    // 记录四个 Repository 接收到的数据库执行器
    repositoryExecutors: [] as unknown[]

}));


// =====================================================
// 2. Mock PostgreSQL Repositories
// =====================================================

vi.mock('../repositories/postgres-task.repository.js', () => ({

    PgTaskRepository: class {

        constructor(db: unknown) {

            repositoryMocks.repositoryExecutors.push(db);

        }

        findByIdForUpdate =
            repositoryMocks.findTaskForUpdate;

        update =
            repositoryMocks.updateTask;

    }

}));


vi.mock('../repositories/postgres-result.repository.js', () => ({

    PgResultRepository: class {

        constructor(db: unknown) {

            repositoryMocks.repositoryExecutors.push(db);

        }

        listByTask =
            repositoryMocks.listResults;

    }

}));


vi.mock('../repositories/postgres-checkpoint.repository.js', () => ({

    PgCheckpointRepository: class {

        constructor(db: unknown) {

            repositoryMocks.repositoryExecutors.push(db);

        }

        findByTaskId =
            repositoryMocks.findCheckpoint;

        update =
            repositoryMocks.updateCheckpoint;

    }

}));


vi.mock('../repositories/postgres-task-manifest.repository.js', () => ({

    PgTaskManifestRepository: class {

        constructor(db: unknown) {

            repositoryMocks.repositoryExecutors.push(db);

        }

        listByTask =
            repositoryMocks.listManifest;

    }

}));


// =====================================================
// 3. Test Constants
// =====================================================

const TASK_ID = 'task-001';

const ITEM_IDS = [
    'doc-001',
    'doc-002'
];


// =====================================================
// 4. Test Data Builders
// =====================================================

function makeTask(
    overrides: Partial<Task> = {}
): Task {

    return {

        taskId: TASK_ID,

        status: 'failed',

        completedItems: 0,

        currentItemId: 'doc-001',

        ...overrides

    } as Task;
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

    } as TaskCheckpoint;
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

    } as TaskItemResult;
}


function makeManifestItem(
    itemId: string,
    itemOrder: number
) {

    return {

        taskId: TASK_ID,

        itemId,

        itemOrder

    };
}


// =====================================================
// 5. Test Environment
// =====================================================

let service: RecoveryService;

let transactionRun: ReturnType<typeof vi.fn>;


// =====================================================
// 6. Initialize Test Environment
// =====================================================

beforeEach(() => {

    vi.resetAllMocks();

    repositoryMocks.repositoryExecutors.length = 0;

    // 模拟事务执行器
    const db = {} as DatabaseExecutor;

    transactionRun = vi.fn(
        async (
            work: (
                executor: DatabaseExecutor
            ) => Promise<unknown>
        ) => work(db)
    );

    const transactionManager = {

        run: transactionRun

    } as unknown as TransactionManager;

    service = new RecoveryService(
        transactionManager
    );


    // 默认 Task

    repositoryMocks.findTaskForUpdate.mockResolvedValue(
        makeTask()
    );


    // 默认 Manifest

    repositoryMocks.listManifest.mockResolvedValue([

        makeManifestItem('doc-001', 0),

        makeManifestItem('doc-002', 1)

    ]);


    // 默认 Result

    repositoryMocks.listResults.mockResolvedValue([

        makeResult('doc-001', 'completed'),

        makeResult('doc-002', 'failed')

    ]);


    // 默认 Checkpoint

    repositoryMocks.findCheckpoint.mockResolvedValue(
        makeCheckpoint()
    );


    // 默认 Checkpoint 更新结果

    repositoryMocks.updateCheckpoint.mockResolvedValue(
        makeCheckpoint({

            completedItems: 1,

            nextItemId: 'doc-002',

            checkpointVersion: 2

        })
    );


    // 默认 Task 更新结果

    repositoryMocks.updateTask.mockResolvedValue(

        makeTask({

            status: 'running',

            completedItems: 1,

            currentItemId: 'doc-002'

        })

    );

});


// =====================================================
// 7. RecoveryService Tests
// =====================================================

describe(
    'RecoveryService / RecoveryCoordinator Tests',
    () => {


    // -------------------------------------------------
    // 7.1 正常恢复失败任务
    // -------------------------------------------------

    it('应该成功恢复失败任务并修复Checkpoint', async () => {

        const result = await service.recover(TASK_ID);

        // 验证完整 Manifest 被返回
        expect(result.items).toEqual([

            makeManifestItem('doc-001', 0),

            makeManifestItem('doc-002', 1)

        ]);

        expect(result.plan).toEqual({

            taskId: TASK_ID,

            completedItems: 1,

            nextItemId: 'doc-002',

            nextAct: 'retry',

            expectedCheckpointVersion: 1

        });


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

    });


    // -------------------------------------------------
    // 7.2 恢复未处理任务
    // -------------------------------------------------

    it('第一个文档没有结果时应该返回process', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(
            makeTask({

                status: 'pending',

                completedItems: 0,

                currentItemId: null

            })
        );

        repositoryMocks.listResults.mockResolvedValue([]);

        const result = await service.recover(TASK_ID);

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
    // 7.3 全部文档完成
    // -------------------------------------------------

    it('所有文档完成后应该将任务状态更新为completed', async () => {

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


        const result = await service.recover(TASK_ID);

        expect(result.plan.nextAct).toBe('completed');

        expect(result.plan.completedItems).toBe(2);

        expect(result.plan.nextItemId).toBeNull();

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
    // 7.4 数据已经一致，不需要更新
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


        const result = await service.recover(TASK_ID);

        expect(result.plan.nextAct).toBe('retry');

        expect(
            repositoryMocks.updateCheckpoint
        ).not.toHaveBeenCalled();

        expect(
            repositoryMocks.updateTask
        ).not.toHaveBeenCalled();

    });


    // -------------------------------------------------
    // 7.5 空 taskId
    // -------------------------------------------------

    it('taskId为空时应该抛出异常', async () => {

        await expect(
            service.recover('   ')
        ).rejects.toThrow('taskId不能为空');

        expect(transactionRun).not.toHaveBeenCalled();

    });


    // -------------------------------------------------
    // 7.6 Task不存在
    // -------------------------------------------------

    it('Task不存在时应该抛出异常', async () => {

        repositoryMocks.findTaskForUpdate.mockResolvedValue(null);

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            `Task not found: ${TASK_ID}`
        );

        expect(
            repositoryMocks.listManifest
        ).not.toHaveBeenCalled();

    });


    // -------------------------------------------------
    // 7.7 Manifest不存在
    // -------------------------------------------------

    it('Manifest为空时应该抛出异常', async () => {

        repositoryMocks.listManifest.mockResolvedValue([]);

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Task Manifest不存在或为空'
        );

    });


    // -------------------------------------------------
    // 7.8 Manifest顺序异常
    // -------------------------------------------------

    it('Manifest顺序不连续时应该抛出异常', async () => {

        repositoryMocks.listManifest.mockResolvedValue([

            makeManifestItem('doc-001', 1),

            makeManifestItem('doc-002', 2)

        ]);

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Task Manifest数据不完整或顺序异常'
        );

    });


    // -------------------------------------------------
    // 7.9 Result不属于Manifest
    // -------------------------------------------------

    it('存在Manifest之外的Result时应该抛出异常', async () => {

        repositoryMocks.listResults.mockResolvedValue([

            makeResult('doc-999', 'completed')

        ]);

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Result不属于Task Manifest: doc-999'
        );

    });


    // -------------------------------------------------
    // 7.10 Checkpoint不存在
    // -------------------------------------------------

    it('Checkpoint不存在时应该抛出异常', async () => {

        repositoryMocks.findCheckpoint.mockResolvedValue(null);

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Task Checkpoint不存在'
        );

    });


    // -------------------------------------------------
    // 7.11 Checkpoint超过Manifest数量
    // -------------------------------------------------

    it('Checkpoint完成数量超过Manifest时应该抛出异常', async () => {

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 3,

                nextItemId: null

            })
        );

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Checkpoint完成数量超过Manifest数量'
        );

    });


    // -------------------------------------------------
    // 7.12 Checkpoint与Manifest不一致
    // -------------------------------------------------

    it('Checkpoint的nextItemId错误时应该抛出异常', async () => {

        repositoryMocks.findCheckpoint.mockResolvedValue(
            makeCheckpoint({

                completedItems: 0,

                nextItemId: 'doc-002'

            })
        );

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Checkpoint与Manifest不一致'
        );

    });


    // -------------------------------------------------
    // 7.13 Result进度落后于Checkpoint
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
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Result进度落后于Checkpoint，拒绝自动恢复'
        );

    });


    // -------------------------------------------------
    // 7.14 已完成Task但Result不完整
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
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Task状态为completed，但Result尚未全部完成'
        );

    });


    // -------------------------------------------------
    // 7.15 Task进度超过Result进度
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
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Task进度超过Result实际完成进度'
        );

    });


    // -------------------------------------------------
    // 7.16 Checkpoint更新失败
    // -------------------------------------------------

    it('Checkpoint更新失败时不应该继续更新Task', async () => {

        repositoryMocks.updateCheckpoint.mockRejectedValue(
            new Error('Checkpoint update failed')
        );

        await expect(
            service.recover(TASK_ID)
        ).rejects.toThrow(
            'Checkpoint update failed'
        );

        expect(
            repositoryMocks.updateTask
        ).not.toHaveBeenCalled();

    });

    // -------------------------------------------------
    // 7.X Transaction Boundary
    // -------------------------------------------------
    it(
        'recoverInTransaction应该复用同一个DatabaseExecutor且不创建嵌套事务',
        async () => {

            // 模拟调用方已经提供的事务连接
            const db = {} as DatabaseExecutor;

            // 直接执行事务内部恢复
            await service.recoverInTransaction(
                db,
                TASK_ID
            );

            // 不允许再次开启事务
            expect(
                transactionRun
            ).not.toHaveBeenCalled();

            // 四个 Repository 必须全部创建
            expect(
                repositoryMocks.repositoryExecutors
            ).toHaveLength(4);

            // 四个 Repository 必须使用同一个事务连接
            expect(
                repositoryMocks.repositoryExecutors.every(
                    executor => executor === db
                )
            ).toBe(true);

        }
    );

});
