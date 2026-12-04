
import {
    describe,
    it,
    expect
} from 'vitest';

import {
    validateRecoveryInput,
    buildRecoveryPlan
} from './recovery-plan.js';

import type {
    RecoveryInput
} from './recovery-plan.js';

import type {
    TaskItemResult
} from './task-item-result.js';


// =====================================================
// 1. Test Fixtures
// =====================================================

const validInput: RecoveryInput = {

    taskId: 'task-001',

    itemIds: [
        'doc-001',
        'doc-002',
        'doc-003'
    ]
};


function createResult(
    itemId: string,
    status: 'completed' | 'failed',
    taskId = 'task-001'
): TaskItemResult {

    return {

        taskId,

        itemId,

        result: `result-${itemId}`,

        status,

        producedAt: '2026-01-01T00:00:00.000Z'
    };
}


// =====================================================
// 2. Recovery Input Tests
// =====================================================

describe('Recovery Input Tests', () => {

    it('应该接受合法的Recovery Input', () => {

        expect(
            validateRecoveryInput(validInput)
        ).toBe(true);
    });


    it('不允许空输入对象', () => {

        expect(
            validateRecoveryInput(null)
        ).toBe(false);
    });


    it('不允许空文档列表', () => {

        expect(
            validateRecoveryInput({

                taskId: 'task-001',

                itemIds: []
            })
        ).toBe(false);
    });


    it('不允许重复的文档ID', () => {

        expect(
            validateRecoveryInput({

                taskId: 'task-001',

                itemIds: [
                    'doc-001',
                    ' doc-001 '
                ]
            })
        ).toBe(false);
    });

});


// =====================================================
// 3. Recovery Plan Tests
// =====================================================

describe('Recovery Plan Tests', () => {

    it('第一个文档没有结果时应该返回process', () => {

        const plan = buildRecoveryPlan(
            validInput,
            [],
            1
        );

        expect(plan).toMatchObject({

            taskId: 'task-001',

            completedItems: 0,

            nextItemId: 'doc-001',

            nextAct: 'process',

            expectedCheckpointVersion: 1
        });
    });


    it('第一个文档失败时应该返回retry', () => {

        const results = [

            createResult('doc-001', 'failed')
        ];

        const plan = buildRecoveryPlan(
            validInput,
            results,
            1
        );

        expect(plan.nextAct).toBe('retry');

        expect(plan.nextItemId).toBe('doc-001');
    });


    it('应该统计连续完成的文档', () => {

        const results = [

            createResult('doc-001', 'completed'),

            createResult('doc-002', 'failed'),

            createResult('doc-003', 'completed')
        ];

        const plan = buildRecoveryPlan(
            validInput,
            results,
            2
        );

        expect(plan.completedItems).toBe(1);

        expect(plan.nextItemId).toBe('doc-002');

        expect(plan.nextAct).toBe('retry');
    });


    it('全部文档完成时应该返回completed', () => {

        const results = [

            createResult('doc-001', 'completed'),

            createResult('doc-002', 'completed'),

            createResult('doc-003', 'completed')
        ];

        const plan = buildRecoveryPlan(
            validInput,
            results,
            3
        );

        expect(plan.completedItems).toBe(3);

        expect(plan.nextItemId).toBeNull();

        expect(plan.nextAct).toBe('completed');
    });


    it('不应该使用其他任务的结果', () => {

        const results = [

            createResult(
                'doc-001',
                'completed',
                'task-002'
            )
        ];

        const plan = buildRecoveryPlan(
            validInput,
            results,
            1
        );

        expect(plan.completedItems).toBe(0);

        expect(plan.nextAct).toBe('process');
    });


    it('非法结果记录应该触发异常', () => {

        const invalidResults = [

            {
                ...createResult('doc-001', 'completed'),

                producedAt: 'invalid-date'
            }
        ];

        expect(() => {

            buildRecoveryPlan(
                validInput,
                invalidResults as TaskItemResult[],
                1
            );

        }).toThrow('Invalid Result Store record');
    });


    it('不允许同一任务存在重复结果记录', () => {

        const results = [

            createResult('doc-001', 'completed'),

            createResult('doc-001', 'failed')
        ];

        expect(() => {

            buildRecoveryPlan(
                validInput,
                results,
                1
            );

        }).toThrow('Duplicate Result Record');
    });


    it('Checkpoint版本必须是正安全整数', () => {

        expect(() => {

            buildRecoveryPlan(
                validInput,
                [],
                0
            );

        }).toThrow('Invalid Checkpoint Version');
    });


    it('非法Recovery Input应该触发异常', () => {

        expect(() => {

            buildRecoveryPlan(
                {
                    taskId: 'task-001',
                    itemIds: []
                },
                [],
                1
            );

        }).toThrow('Invalid Recovery Input');
    });

});
