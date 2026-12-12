
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from 'vitest';

import { randomUUID } from 'node:crypto';

import type {
    CheckpointRepository
} from '../../repositories/checkpoint.repository.js';

import type {
    TaskCheckpoint,
    CreateTaskCheckpointInput,
    UpdateTaskCheckpointInput
} from '../../domain/task-checkpoint.js';

import {
    MAX_CHECKPOINT_COMPLETED_ITEMS,
    MAX_CHECKPOINT_VERSION
} from '../../domain/task-checkpoint.js';

import {
    InvalidTaskCheckpointError,
    TaskCheckpointAlreadyExistsError,
    TaskCheckpointNotFoundError,
    CheckpointVersionConflictError,
    CheckpointProgressRegressionError
} from '../../errors/checkpoint.errors.js';


// =====================================================
// 1. Contract Options
// =====================================================

export interface CheckpointRepositoryContractOptions {

    createRepository:
        () => CheckpointRepository | Promise<CheckpointRepository>;

    // PostgreSQL 创建父 Task
    prepareTask?: (taskId: string) => Promise<void>;

    // PostgreSQL 清理父 Task
    cleanupTask?: (taskId: string) => Promise<void>;
}


// =====================================================
// 2. Contract Test Suite
// =====================================================

export function defineCheckpointRepositoryContract(
    implementationName: string,
    options: CheckpointRepositoryContractOptions
): void {

    describe(
        `${implementationName} CheckpointRepository Contract`,
        () => {

            let repository: CheckpointRepository;

            let preparedTaskIds: Set<string>;


            // -------------------------------------------------
            // 2.1 Initialize
            // -------------------------------------------------

            beforeEach(async () => {

                repository = await options.createRepository();

                preparedTaskIds = new Set<string>();
            });


            // -------------------------------------------------
            // 2.2 Cleanup
            // -------------------------------------------------

            afterEach(async () => {

                if (!options.cleanupTask) {
                    return;
                }

                for (const taskId of preparedTaskIds) {

                    await options.cleanupTask(taskId);
                }
            });


            // -------------------------------------------------
            // 2.3 Helpers
            // -------------------------------------------------

            function nextTaskId(): string {

                return `checkpoint-contract-${randomUUID()}`;
            }


            async function prepareTask(
                taskId: string
            ): Promise<void> {

                if (preparedTaskIds.has(taskId)) {
                    return;
                }

                preparedTaskIds.add(taskId);

                await options.prepareTask?.(taskId);
            }


            async function createCheckpoint(
                nextItemId = 'doc-001'
            ): Promise<TaskCheckpoint> {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                return repository.create({

                    taskId,

                    nextItemId
                });
            }


            function makeUpdateInput(
                taskId: string,
                overrides: Partial<UpdateTaskCheckpointInput> = {}
            ): UpdateTaskCheckpointInput {

                return {

                    taskId,

                    expectedVersion: 1,

                    completedItems: 1,

                    nextItemId: 'doc-002',

                    ...overrides
                };
            }


            async function expectInvalidUpdate(
                overrides: Partial<UpdateTaskCheckpointInput>
            ): Promise<void> {

                const created = await createCheckpoint();

                await expect(

                    repository.update(
                        makeUpdateInput(
                            created.taskId,
                            overrides
                        )
                    )

                ).rejects.toBeInstanceOf(
                    InvalidTaskCheckpointError
                );


                // 验证非法输入没有修改数据

                const saved = await repository.findByTaskId(
                    created.taskId
                );

                expect(saved).toMatchObject({

                    completedItems: 0,

                    nextItemId: 'doc-001',

                    checkpointVersion: 1
                });
            }


            function expectValidSavedAt(
                checkpoint: TaskCheckpoint
            ): void {

                expect(
                    Number.isNaN(
                        Date.parse(checkpoint.savedAt)
                    )
                ).toBe(false);
            }


            // =================================================
            // 3. Create
            // =================================================

            it('C01 应该成功创建初始Checkpoint', async () => {

                const checkpoint = await createCheckpoint();

                expect(checkpoint).toMatchObject({

                    completedItems: 0,

                    nextItemId: 'doc-001',

                    checkpointVersion: 1
                });

                expect(checkpoint.taskId).toBeDefined();

                expectValidSavedAt(checkpoint);
            });


            it('C02 不允许重复创建相同任务的Checkpoint', async () => {

                const created = await createCheckpoint();

                await expect(

                    repository.create({

                        taskId: created.taskId,

                        nextItemId: 'doc-002'
                    })

                ).rejects.toBeInstanceOf(
                    TaskCheckpointAlreadyExistsError
                );
            });


            // =================================================
            // 4. Find
            // =================================================

            it('C03 应该成功查询存在的Checkpoint', async () => {

                const created = await createCheckpoint();

                const found = await repository.findByTaskId(
                    created.taskId
                );

                expect(found).toMatchObject({

                    taskId: created.taskId,

                    completedItems: 0,

                    nextItemId: 'doc-001',

                    checkpointVersion: 1
                });
            });


            it('C04 查询不存在的Checkpoint应该返回null', async () => {

                const checkpoint = await repository.findByTaskId(
                    nextTaskId()
                );

                expect(checkpoint).toBeNull();
            });


            // =================================================
            // 5. Update
            // =================================================

            it('C05 应该成功更新Checkpoint并递增版本', async () => {

                const created = await createCheckpoint();

                const updated = await repository.update({

                    taskId: created.taskId,

                    expectedVersion: 1,

                    completedItems: 1,

                    nextItemId: 'doc-002'
                });

                expect(updated).toMatchObject({

                    taskId: created.taskId,

                    completedItems: 1,

                    nextItemId: 'doc-002',

                    checkpointVersion: 2
                });

                expectValidSavedAt(updated);
            });


            it('C06 更新不存在的Checkpoint应该抛出异常', async () => {

                await expect(

                    repository.update({

                        taskId: nextTaskId(),

                        expectedVersion: 1,

                        completedItems: 1,

                        nextItemId: 'doc-002'
                    })

                ).rejects.toBeInstanceOf(
                    TaskCheckpointNotFoundError
                );
            });


            it('C07 使用过期版本更新应该触发版本冲突', async () => {

                const created = await createCheckpoint();

                await expect(

                    repository.update({

                        taskId: created.taskId,

                        expectedVersion: 2,

                        completedItems: 1,

                        nextItemId: 'doc-002'
                    })

                ).rejects.toBeInstanceOf(
                    CheckpointVersionConflictError
                );
            });


            it('C08 completedItems不能倒退', async () => {

                const created = await createCheckpoint();

                await repository.update({

                    taskId: created.taskId,

                    expectedVersion: 1,

                    completedItems: 5,

                    nextItemId: 'doc-006'
                });

                await expect(

                    repository.update({

                        taskId: created.taskId,

                        expectedVersion: 2,

                        completedItems: 4,

                        nextItemId: 'doc-005'
                    })

                ).rejects.toBeInstanceOf(
                    CheckpointProgressRegressionError
                );


                const saved = await repository.findByTaskId(
                    created.taskId
                );

                expect(saved).toMatchObject({

                    completedItems: 5,

                    checkpointVersion: 2,

                    nextItemId: 'doc-006'
                });
            });


            it('C09 nextItemId为null表示任务全部完成', async () => {

                const created = await createCheckpoint();

                const updated = await repository.update({

                    taskId: created.taskId,

                    expectedVersion: 1,

                    completedItems: 5,

                    nextItemId: null
                });

                expect(updated).toMatchObject({

                    completedItems: 5,

                    nextItemId: null,

                    checkpointVersion: 2
                });
            });


            // =================================================
            // 6. Concurrent Update
            // =================================================

            it('C10 相同版本的并发更新只能成功一次', async () => {

                const created = await createCheckpoint();

                const results = await Promise.allSettled([

                    repository.update({

                        taskId: created.taskId,

                        expectedVersion: 1,

                        completedItems: 1,

                        nextItemId: 'doc-002'
                    }),

                    repository.update({

                        taskId: created.taskId,

                        expectedVersion: 1,

                        completedItems: 2,

                        nextItemId: 'doc-003'
                    })

                ]);


                const successful = results.filter(
                    item => item.status === 'fulfilled'
                );

                const failed = results.filter(
                    item => item.status === 'rejected'
                );

                expect(successful).toHaveLength(1);

                expect(failed).toHaveLength(1);


                const failure = results.find(
                    item => item.status === 'rejected'
                );

                if (failure?.status === 'rejected') {

                    expect(failure.reason).toBeInstanceOf(
                        CheckpointVersionConflictError
                    );
                }


                const saved = await repository.findByTaskId(
                    created.taskId
                );

                expect(saved?.checkpointVersion).toBe(2);

                expect([
                    1,
                    2
                ]).toContain(saved?.completedItems);
            });


            // =================================================
            // 7. Data Isolation
            // =================================================

            it('C11 不同任务的Checkpoint应该相互隔离', async () => {

                const taskIdA = nextTaskId();

                const taskIdB = nextTaskId();

                await prepareTask(taskIdA);

                await prepareTask(taskIdB);

                await repository.create({

                    taskId: taskIdA,

                    nextItemId: 'doc-A'
                });

                await repository.create({

                    taskId: taskIdB,

                    nextItemId: 'doc-B'
                });


                const checkpointA =
                    await repository.findByTaskId(taskIdA);

                const checkpointB =
                    await repository.findByTaskId(taskIdB);

                expect(checkpointA?.nextItemId).toBe('doc-A');

                expect(checkpointB?.nextItemId).toBe('doc-B');
            });


            // =================================================
            // 8. Input Normalization
            // =================================================

            it('C12 应该规范化taskId和nextItemId', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const created = await repository.create({

                    taskId: ` ${taskId} `,

                    nextItemId: ' doc-001 '
                });

                expect(created.taskId).toBe(taskId);

                expect(created.nextItemId).toBe('doc-001');


                const found = await repository.findByTaskId(
                    ` ${taskId} `
                );

                expect(found?.taskId).toBe(taskId);
            });


            // =================================================
            // 9. Boundary Value
            // =================================================

            it('C13 应该允许最大合法completedItems', async () => {

                const created = await createCheckpoint();

                const updated = await repository.update({

                    taskId: created.taskId,

                    expectedVersion: 1,

                    completedItems:
                        MAX_CHECKPOINT_COMPLETED_ITEMS,

                    nextItemId: null
                });

                expect(updated.completedItems).toBe(
                    MAX_CHECKPOINT_COMPLETED_ITEMS
                );
            });


            // =================================================
            // 10. Object Isolation
            // =================================================

            it('C14 修改create返回对象不能改变内部数据', async () => {

                const created = await createCheckpoint();

                created.completedItems = 99;

                created.checkpointVersion = 99;

                created.nextItemId = 'modified';


                const saved = await repository.findByTaskId(
                    created.taskId
                );

                expect(saved).toMatchObject({

                    completedItems: 0,

                    checkpointVersion: 1,

                    nextItemId: 'doc-001'
                });
            });


            it('C15 修改find返回对象不能改变内部数据', async () => {

                const created = await createCheckpoint();

                const found = await repository.findByTaskId(
                    created.taskId
                );

                if (found) {

                    found.completedItems = 99;

                    found.checkpointVersion = 99;
                }


                const saved = await repository.findByTaskId(
                    created.taskId
                );

                expect(saved).toMatchObject({

                    completedItems: 0,

                    checkpointVersion: 1
                });
            });


            it('C16 修改update返回对象不能改变内部数据', async () => {

                const created = await createCheckpoint();

                const updated = await repository.update({

                    taskId: created.taskId,

                    expectedVersion: 1,

                    completedItems: 1,

                    nextItemId: 'doc-002'
                });

                updated.completedItems = 99;

                updated.checkpointVersion = 99;


                const saved = await repository.findByTaskId(
                    created.taskId
                );

                expect(saved).toMatchObject({

                    completedItems: 1,

                    checkpointVersion: 2,

                    nextItemId: 'doc-002'
                });
            });


            // =================================================
            // 11. Invalid Input
            // =================================================

            it('C17 taskId为空时应该拒绝创建', async () => {

                const input = {

                    taskId: ' ',

                    nextItemId: 'doc-001'

                } as CreateTaskCheckpointInput;

                await expect(

                    repository.create(input)

                ).rejects.toBeInstanceOf(
                    InvalidTaskCheckpointError
                );
            });


            it('C18 nextItemId为空时应该拒绝创建', async () => {

                const input = {

                    taskId: nextTaskId(),

                    nextItemId: ' '

                } as CreateTaskCheckpointInput;

                await expect(

                    repository.create(input)

                ).rejects.toBeInstanceOf(
                    InvalidTaskCheckpointError
                );
            });


            it('C19 taskId为空时应该拒绝查询', async () => {

                await expect(

                    repository.findByTaskId(' ')

                ).rejects.toBeInstanceOf(
                    InvalidTaskCheckpointError
                );
            });


            it('C20 update的taskId为空时应该拒绝更新', async () => {

                await expectInvalidUpdate({

                    taskId: ' '
                });
            });


            it('C21 completedItems不能小于0', async () => {

                await expectInvalidUpdate({

                    completedItems: -1
                });
            });


            it('C22 completedItems必须是整数', async () => {

                await expectInvalidUpdate({

                    completedItems: 1.5
                });
            });


            it('C23 completedItems不能超过PostgreSQL INTEGER上限', async () => {

                await expectInvalidUpdate({

                    completedItems:
                        MAX_CHECKPOINT_COMPLETED_ITEMS + 1
                });
            });


            it('C24 nextItemId不能是空字符串', async () => {

                await expectInvalidUpdate({

                    nextItemId: ' '
                });
            });


            it('C25 expectedVersion必须大于0', async () => {

                await expectInvalidUpdate({

                    expectedVersion: 0
                });
            });


            it('C26 expectedVersion必须是整数', async () => {

                await expectInvalidUpdate({

                    expectedVersion: 1.5
                });
            });


            it('C27 expectedVersion不能超过最大安全整数', async () => {

                await expectInvalidUpdate({

                    expectedVersion:
                        MAX_CHECKPOINT_VERSION + 1
                });
            });

        }
    );
}
