
import {
    describe,
    it,
    expect,
    beforeEach,
    afterEach
} from 'vitest';

import { randomUUID } from 'node:crypto';

import type {
    ResultRepository
} from '../../repositories/result.repository.js';

import type {
    TaskItemResult,
    TaskItemResultStatus,
    CreateTaskItemResultInput
} from '../../domain/task-item-result.js';

import {
    TaskItemResultAlreadyExistsError,
    TaskItemResultAlreadyCompletedError,
    InvalidTaskItemResultError
} from '../../errors/result.errors.js';


// =====================================================
// 1. Contract Options
// =====================================================

export interface ResultRepositoryContractOptions {

    createRepository:
        () => ResultRepository | Promise<ResultRepository>;

    // PostgreSQL 需要创建父 Task，Fake 不需要。
    prepareTask?: (taskId: string) => Promise<void>;

    // 清理当前测试创建的父 Task。
    cleanupTask?: (taskId: string) => Promise<void>;
}


// =====================================================
// 2. Contract Test Suite
// =====================================================

export function defineResultRepositoryContract(
    implementationName: string,
    options: ResultRepositoryContractOptions
): void {

    describe(
        `${implementationName} ResultRepository Contract`,
        () => {

            let repository: ResultRepository;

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

                return `result-contract-${randomUUID()}`;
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


            function makeInput(
                taskId: string,
                itemId: string,
                status: TaskItemResultStatus = 'completed',
                result = `Result content for ${itemId}`
            ): CreateTaskItemResultInput {

                return {
                    taskId,
                    itemId,
                    result,
                    status
                };
            }


            async function createResult(
                status: TaskItemResultStatus = 'completed',
                itemId = 'doc-001'
            ): Promise<TaskItemResult> {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                return repository.create(
                    makeInput(taskId, itemId, status)
                );
            }


            function expectValidProducedAt(
                result: TaskItemResult
            ): void {

                expect(
                    Number.isNaN(
                        Date.parse(result.producedAt)
                    )
                ).toBe(false);
            }


            // =================================================
            // 3. Create
            // =================================================

            it('R01 应该成功创建completed结果', async () => {

                const result = await createResult('completed');

                expect(result.status).toBe('completed');

                expect(result.itemId).toBe('doc-001');

                expect(result.result).toBe(
                    'Result content for doc-001'
                );

                expectValidProducedAt(result);
            });


            it('R02 应该成功创建failed结果', async () => {

                const result = await createResult('failed');

                expect(result.status).toBe('failed');

                expectValidProducedAt(result);
            });


            it('R03 不允许重复创建相同taskId和itemId', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const input = makeInput(
                    taskId,
                    'doc-001'
                );

                await repository.create(input);

                await expect(
                    repository.create(input)
                ).rejects.toBeInstanceOf(
                    TaskItemResultAlreadyExistsError
                );
            });


            it('R04 不同任务允许使用相同itemId', async () => {

                const taskIdA = nextTaskId();

                const taskIdB = nextTaskId();

                await prepareTask(taskIdA);

                await prepareTask(taskIdB);

                await repository.create(
                    makeInput(taskIdA, 'doc-001')
                );

                await repository.create(
                    makeInput(taskIdB, 'doc-001')
                );

                const resultA =
                    await repository.findByTaskAndItem(
                        taskIdA,
                        'doc-001'
                    );

                const resultB =
                    await repository.findByTaskAndItem(
                        taskIdB,
                        'doc-001'
                    );

                expect(resultA?.taskId).toBe(taskIdA);

                expect(resultB?.taskId).toBe(taskIdB);
            });


            // =================================================
            // 4. Find
            // =================================================

            it('R05 应该成功查询存在的结果', async () => {

                const created = await createResult();

                const found =
                    await repository.findByTaskAndItem(
                        created.taskId,
                        created.itemId
                    );

                expect(found).toMatchObject({

                    taskId: created.taskId,

                    itemId: created.itemId,

                    result: created.result,

                    status: created.status
                });
            });


            it('R06 查询不存在的结果应该返回null', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const found =
                    await repository.findByTaskAndItem(
                        taskId,
                        'doc-not-exist'
                    );

                expect(found).toBeNull();
            });


            // =================================================
            // 5. Update
            // =================================================

            it('R07 应该成功更新failed结果', async () => {

                const created = await createResult('failed');

                const updated = await repository.update({

                    taskId: created.taskId,

                    itemId: created.itemId,

                    result: 'Retry succeeded',

                    status: 'completed'
                });

                expect(updated).toMatchObject({

                    taskId: created.taskId,

                    itemId: created.itemId,

                    result: 'Retry succeeded',

                    status: 'completed'
                });
            });


            it('R08 更新不存在的结果应该返回null', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const updated = await repository.update({

                    taskId,

                    itemId: 'doc-not-exist',

                    result: 'New result',

                    status: 'completed'
                });

                expect(updated).toBeNull();
            });


            it('R09 completed结果不能被update覆盖', async () => {

                const created = await createResult('completed');

                await expect(

                    repository.update({

                        taskId: created.taskId,

                        itemId: created.itemId,

                        result: 'Overwritten result',

                        status: 'failed'
                    })

                ).rejects.toBeInstanceOf(
                    TaskItemResultAlreadyCompletedError
                );


                const saved =
                    await repository.findByTaskAndItem(
                        created.taskId,
                        created.itemId
                    );

                expect(saved).toMatchObject({

                    result: created.result,

                    status: 'completed'
                });
            });


            // =================================================
            // 6. List By Task
            // =================================================

            it('R10 应该只查询指定任务的全部结果', async () => {

                const taskIdA = nextTaskId();

                const taskIdB = nextTaskId();

                await prepareTask(taskIdA);

                await prepareTask(taskIdB);

                await repository.create(
                    makeInput(taskIdA, 'doc-001')
                );

                await repository.create(
                    makeInput(taskIdA, 'doc-002', 'failed')
                );

                await repository.create(
                    makeInput(taskIdB, 'doc-003')
                );


                const results = await repository.listByTask(
                    taskIdA
                );

                expect(results).toHaveLength(2);

                expect(
                    results.every(
                        item => item.taskId === taskIdA
                    )
                ).toBe(true);

                expect(
                    results.map(item => item.itemId).sort()
                ).toEqual([
                    'doc-001',
                    'doc-002'
                ]);
            });


            it('R11 没有结果时应该返回空数组', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const results = await repository.listByTask(
                    taskId
                );

                expect(results).toEqual([]);
            });


            // =================================================
            // 7. Save Or Retry
            // =================================================

            it('R12 saveOrRetry应该成功创建首次结果', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const outcome = await repository.saveOrRetry({

                    taskId,

                    itemId: 'doc-001',

                    result: 'First result',

                    status: 'completed'
                });

                expect(outcome.status).toBe('saved');

                if (outcome.status === 'saved') {

                    expect(outcome.result.result).toBe(
                        'First result'
                    );

                    expect(outcome.result.status).toBe(
                        'completed'
                    );
                }
            });


            it('R13 saveOrRetry允许failed重试为completed', async () => {

                const created = await createResult('failed');

                const outcome = await repository.saveOrRetry({

                    taskId: created.taskId,

                    itemId: created.itemId,

                    result: 'Retry succeeded',

                    status: 'completed'
                });

                expect(outcome.status).toBe('saved');

                if (outcome.status === 'saved') {

                    expect(outcome.result.status).toBe(
                        'completed'
                    );

                    expect(outcome.result.result).toBe(
                        'Retry succeeded'
                    );
                }
            });


            it('R14 saveOrRetry允许failed重试为failed', async () => {

                const created = await createResult('failed');

                const outcome = await repository.saveOrRetry({

                    taskId: created.taskId,

                    itemId: created.itemId,

                    result: 'Second attempt failed',

                    status: 'failed'
                });

                expect(outcome.status).toBe('saved');

                if (outcome.status === 'saved') {

                    expect(outcome.result.result).toBe(
                        'Second attempt failed'
                    );

                    expect(outcome.result.status).toBe(
                        'failed'
                    );
                }
            });


            it('R15 saveOrRetry不能覆盖completed结果', async () => {

                const created = await createResult('completed');

                const outcome = await repository.saveOrRetry({

                    taskId: created.taskId,

                    itemId: created.itemId,

                    result: 'Overwritten result',

                    status: 'failed'
                });

                expect(outcome.status).toBe(
                    'already_completed'
                );


                const saved =
                    await repository.findByTaskAndItem(
                        created.taskId,
                        created.itemId
                    );

                expect(saved).toMatchObject({

                    result: created.result,

                    status: 'completed'
                });
            });


            it('R16 并发saveOrRetry只能有一个成功', async () => {

                const created = await createResult('failed');

                const outcomes = await Promise.all([

                    repository.saveOrRetry({

                        taskId: created.taskId,

                        itemId: created.itemId,

                        result: 'Retry A',

                        status: 'completed'
                    }),

                    repository.saveOrRetry({

                        taskId: created.taskId,

                        itemId: created.itemId,

                        result: 'Retry B',

                        status: 'completed'
                    })

                ]);


                expect(
                    outcomes.filter(
                        item => item.status === 'saved'
                    )
                ).toHaveLength(1);

                expect(
                    outcomes.filter(
                        item => item.status === 'already_completed'
                    )
                ).toHaveLength(1);


                const saved =
                    await repository.findByTaskAndItem(
                        created.taskId,
                        created.itemId
                    );

                expect(saved?.status).toBe('completed');

                expect([
                    'Retry A',
                    'Retry B'
                ]).toContain(saved?.result);
            });


            // =================================================
            // 8. Input Normalization
            // =================================================

            it('R17 saveOrRetry应该规范化ID并保留结果原文', async () => {

                const taskId = nextTaskId();

                await prepareTask(taskId);

                const outcome = await repository.saveOrRetry({

                    taskId: ` ${taskId} `,

                    itemId: ' doc-001 ',

                    result: '  Original content  ',

                    status: 'completed'
                });

                expect(outcome.status).toBe('saved');

                if (outcome.status === 'saved') {

                    expect(outcome.result.taskId).toBe(taskId);

                    expect(outcome.result.itemId).toBe('doc-001');

                    expect(outcome.result.result).toBe(
                        '  Original content  '
                    );
                }
            });


            // =================================================
            // 9. Invalid Input
            // =================================================

            it('R18 taskId为空时应该拒绝saveOrRetry', async () => {

                const input = {

                    taskId: ' ',

                    itemId: 'doc-001',

                    result: 'Valid result',

                    status: 'completed'

                } as CreateTaskItemResultInput;

                await expect(
                    repository.saveOrRetry(input)
                ).rejects.toBeInstanceOf(
                    InvalidTaskItemResultError
                );
            });


            it('R19 itemId为空时应该拒绝saveOrRetry', async () => {

                const input = {

                    taskId: nextTaskId(),

                    itemId: ' ',

                    result: 'Valid result',

                    status: 'completed'

                } as CreateTaskItemResultInput;

                await expect(
                    repository.saveOrRetry(input)
                ).rejects.toBeInstanceOf(
                    InvalidTaskItemResultError
                );
            });


            it('R20 result为空时应该拒绝saveOrRetry', async () => {

                const input = {

                    taskId: nextTaskId(),

                    itemId: 'doc-001',

                    result: '   ',

                    status: 'completed'

                } as CreateTaskItemResultInput;

                await expect(
                    repository.saveOrRetry(input)
                ).rejects.toBeInstanceOf(
                    InvalidTaskItemResultError
                );
            });


            it('R21 status不合法时应该拒绝saveOrRetry', async () => {

                const input = {

                    taskId: nextTaskId(),

                    itemId: 'doc-001',

                    result: 'Valid result',

                    status: 'unknown'

                } as unknown as CreateTaskItemResultInput;

                await expect(
                    repository.saveOrRetry(input)
                ).rejects.toBeInstanceOf(
                    InvalidTaskItemResultError
                );
            });


            // =================================================
            // 10. Object Isolation
            // =================================================

            it('R22 修改create返回对象不能改变Repository内部数据', async () => {

                const created = await createResult('completed');

                const originalResult = created.result;

                created.result = 'Externally modified';

                created.status = 'failed';


                const saved =
                    await repository.findByTaskAndItem(
                        created.taskId,
                        created.itemId
                    );

                expect(saved?.result).toBe(originalResult);

                expect(saved?.status).toBe('completed');
            });

        }
    );
}
