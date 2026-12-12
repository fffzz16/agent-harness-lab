
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from 'vitest';

import { randomUUID } from 'node:crypto';

import type {
    Task,
    CreateTaskInput,
    UpdateTaskInput
} from '../../domain/task.js';

import type {
    TaskRepository
} from '../../repositories/task.repository.js';

import {
    TaskAlreadyExistsError,
    TaskProgressRegressionError
} from '../../errors/task.errors.js';

import {
    MAX_COMPLETED_ITEMS
} from '../../domain/task-progress.js';


// =====================================================
// 1. Repository Factory
// =====================================================

type TaskRepositoryFactory = () =>
    TaskRepository | Promise<TaskRepository>;


// =====================================================
// 2. Contract Test Suite
// =====================================================

export function defineTaskRepositoryContract(
    implementationName: string,
    createRepository: TaskRepositoryFactory
): void {

    describe(
        `${implementationName} TaskRepository Contract`,
        () => {

            let repository: TaskRepository;

            let createdTaskIds: Set<string>;


            // -------------------------------------------------
            // 2.1 Initialize
            // -------------------------------------------------

            beforeEach(async () => {

                repository = await createRepository();

                createdTaskIds = new Set<string>();
            });


            // -------------------------------------------------
            // 2.2 Cleanup
            // -------------------------------------------------

            afterEach(async () => {

                for (const taskId of createdTaskIds) {

                    await repository.delete(taskId);
                }
            });


            // -------------------------------------------------
            // 2.3 Test Helpers
            // -------------------------------------------------

            function nextTaskId(): string {

                const taskId =
                    `task-contract-${randomUUID()}`;

                createdTaskIds.add(taskId);

                return taskId;
            }


            async function createTask(): Promise<Task> {

                const taskId = nextTaskId();

                const input: CreateTaskInput = {

                    taskId,

                    currentItemId: 'doc-001'
                };

                return repository.create(input);
            }


            // =================================================
            // 3. Create Tests
            // =================================================

            it('应该成功创建Task', async () => {

                const task = await createTask();

                expect(task).toMatchObject({

                    status: 'pending',

                    completedItems: 0,

                    currentItemId: 'doc-001'
                });

                expect(task.taskId).toBeDefined();

                expect(
                    Number.isNaN(Date.parse(task.updatedAt))
                ).toBe(false);
            });


            it('不允许重复创建Task', async () => {

                const taskId = nextTaskId();

                const input: CreateTaskInput = {

                    taskId,

                    currentItemId: 'doc-001'
                };

                await repository.create(input);

                await expect(
                    repository.create(input)
                ).rejects.toBeInstanceOf(
                    TaskAlreadyExistsError
                );
            });


            it('应该统一规范化Task ID和currentItemId', async () => {

                const taskId = nextTaskId();

                const task = await repository.create({

                    taskId: ` ${taskId} `,

                    currentItemId: ' doc-001 '
                });

                expect(task.taskId).toBe(taskId);

                expect(task.currentItemId).toBe('doc-001');

                expect(
                    await repository.findById(` ${taskId} `)
                ).not.toBeNull();
            });


            it('Task ID为空时应该拒绝创建', async () => {

                await expect(
                    repository.create({

                        taskId: ' ',

                        currentItemId: 'doc-001'
                    })
                ).rejects.toThrow();
            });


            it('currentItemId为空时应该拒绝创建', async () => {

                await expect(
                    repository.create({

                        taskId: nextTaskId(),

                        currentItemId: ' '
                    })
                ).rejects.toThrow();
            });


            // =================================================
            // 4. Find Tests
            // =================================================

            it('应该成功查询存在的Task', async () => {

                const task = await createTask();

                const found = await repository.findById(
                    task.taskId
                );

                expect(found).toMatchObject({

                    taskId: task.taskId,

                    status: 'pending',

                    completedItems: 0
                });
            });


            it('查询不存在的Task应该返回null', async () => {

                const taskId = nextTaskId();

                const result = await repository.findById(
                    taskId
                );

                expect(result).toBeNull();
            });


            // =================================================
            // 5. Update Tests
            // =================================================

            it('应该成功更新Task', async () => {

                const task = await createTask();

                const updated = await repository.update({

                    taskId: ` ${task.taskId} `,

                    status: 'running',

                    completedItems: 1,

                    currentItemId: ' doc-002 '
                });

                expect(updated).toMatchObject({

                    taskId: task.taskId,

                    status: 'running',

                    completedItems: 1,

                    currentItemId: 'doc-002'
                });
            });


            it('更新不存在的Task应该返回null', async () => {

                const taskId = nextTaskId();

                const result = await repository.update({

                    taskId,

                    status: 'pending',

                    completedItems: 0,

                    currentItemId: 'doc-001'
                });

                expect(result).toBeNull();
            });


            it('允许保持相同的任务进度', async () => {

                const task = await createTask();

                const updated = await repository.update({

                    taskId: task.taskId,

                    status: 'pending',

                    completedItems: 0,

                    currentItemId: 'doc-001'
                });

                expect(updated?.completedItems).toBe(0);
            });


            it('不允许任务进度倒退', async () => {

                const task = await createTask();

                await repository.update({

                    taskId: task.taskId,

                    status: 'running',

                    completedItems: 2,

                    currentItemId: 'doc-003'
                });

                await expect(

                    repository.update({

                        taskId: task.taskId,

                        status: 'running',

                        completedItems: 1,

                        currentItemId: 'doc-002'
                    })

                ).rejects.toBeInstanceOf(
                    TaskProgressRegressionError
                );


                // 验证原数据没有被修改

                const saved = await repository.findById(
                    task.taskId
                );

                expect(saved).toMatchObject({

                    completedItems: 2,

                    currentItemId: 'doc-003'
                });
            });


            it.each([
                -1,
                1.5,
                MAX_COMPLETED_ITEMS + 1
            ])(
                'completedItems=%s时应该拒绝更新',
                async completedItems => {

                    const task = await createTask();

                    await expect(

                        repository.update({

                            taskId: task.taskId,

                            status: 'pending',

                            completedItems,

                            currentItemId: 'doc-001'
                        })

                    ).rejects.toThrow();


                    const saved = await repository.findById(
                        task.taskId
                    );

                    expect(saved?.completedItems).toBe(0);
                }
            );


            it('completed状态必须使用null currentItemId', async () => {

                const task = await createTask();

                await expect(

                    repository.update({

                        taskId: task.taskId,

                        status: 'completed',

                        completedItems: 1,

                        currentItemId: 'doc-002'
                    })

                ).rejects.toThrow();
            });


            it('running状态必须存在currentItemId', async () => {

                const task = await createTask();

                await expect(

                    repository.update({

                        taskId: task.taskId,

                        status: 'running',

                        completedItems: 0,

                        currentItemId: null
                    })

                ).rejects.toThrow();
            });


            // =================================================
            // 6. Delete Tests
            // =================================================

            it('应该成功删除Task', async () => {

                const task = await createTask();

                const deleted = await repository.delete(
                    task.taskId
                );

                expect(deleted).toBe(true);

                expect(
                    await repository.findById(task.taskId)
                ).toBeNull();
            });


            it('删除不存在的Task应该返回false', async () => {

                const taskId = nextTaskId();

                const deleted = await repository.delete(
                    taskId
                );

                expect(deleted).toBe(false);
            });


            // =================================================
            // 7. Data Isolation Tests
            // =================================================

            it('修改查询结果不能改变Repository内部数据', async () => {

                const task = await createTask();

                task.status = 'failed';

                task.completedItems = 99;

                task.currentItemId = null;


                const saved = await repository.findById(
                    task.taskId
                );

                expect(saved).toMatchObject({

                    status: 'pending',

                    completedItems: 0,

                    currentItemId: 'doc-001'
                });
            });

        }
    );
}
