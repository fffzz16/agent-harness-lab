
import {
    describe,
    it,
    expect
} from 'vitest';

import {
    createFencingToken,
    validateAcquireTaskLeaseInput,
    validateRenewTaskLeaseInput,
    validateReleaseTaskLeaseInput
} from './task-lease.js';

import type {
    TaskLease,
    FencingToken,
    AcquireTaskLeaseInput,
    RenewTaskLeaseInput,
    ReleaseTaskLeaseInput
} from './task-lease.js';


// =====================================================
// 1. Task Lease Entity Tests
// =====================================================

describe('TaskLease Domain Tests', () => {

    it('应该成功创建合法的TaskLease', () => {

        const lease: TaskLease = {

            taskId: 'task-001',

            leaseOwner: 'runtime-001',

            leaseExpiresAt: '2026-12-02T12:00:00.000Z',

            fencingToken: createFencingToken(1)

        };

        expect(lease.taskId).toBe('task-001');

        expect(lease.leaseOwner).toBe('runtime-001');

        expect(lease.fencingToken).toBe(1);
    });

});


// =====================================================
// 2. Fencing Token Tests
// =====================================================

describe('FencingToken Tests', () => {

    it('应该接受0', () => {

        expect(createFencingToken(0)).toBe(0);
    });


    it('应该接受正整数', () => {

        expect(createFencingToken(1)).toBe(1);
    });


    it('应该接受最大安全整数', () => {

        expect(
            createFencingToken(Number.MAX_SAFE_INTEGER)
        ).toBe(Number.MAX_SAFE_INTEGER);
    });


    it('不允许负数', () => {

        expect(() =>
            createFencingToken(-1)
        ).toThrow();
    });


    it('不允许小数', () => {

        expect(() =>
            createFencingToken(1.5)
        ).toThrow();
    });


    it('不允许超过最大安全整数', () => {

        expect(() =>
            createFencingToken(
                Number.MAX_SAFE_INTEGER + 1
            )
        ).toThrow();
    });


    it('不允许NaN', () => {

        expect(() =>
            createFencingToken(NaN)
        ).toThrow();
    });


    it('不允许Infinity', () => {

        expect(() =>
            createFencingToken(Infinity)
        ).toThrow();
    });

});


// =====================================================
// 3. Acquire Lease Input Tests
// =====================================================

describe('AcquireTaskLeaseInput Tests', () => {

    const validInput: AcquireTaskLeaseInput = {

        taskId: 'task-001',

        leaseOwner: 'runtime-001',

        leaseDurationMs: 30000

    };


    it('应该接受合法的租约获取输入', () => {

        expect(() =>
            validateAcquireTaskLeaseInput(validInput)
        ).not.toThrow();
    });


    it('taskId为空时应该抛出异常', () => {

        expect(() =>
            validateAcquireTaskLeaseInput({
                ...validInput,
                taskId: ' '
            })
        ).toThrow();
    });


    it('leaseOwner为空时应该抛出异常', () => {

        expect(() =>
            validateAcquireTaskLeaseInput({
                ...validInput,
                leaseOwner: ''
            })
        ).toThrow();
    });


    it('leaseDurationMs不能为0', () => {

        expect(() =>
            validateAcquireTaskLeaseInput({
                ...validInput,
                leaseDurationMs: 0
            })
        ).toThrow();
    });


    it('leaseDurationMs不能为负数', () => {

        expect(() =>
            validateAcquireTaskLeaseInput({
                ...validInput,
                leaseDurationMs: -1000
            })
        ).toThrow();
    });


    it('leaseDurationMs不能为小数', () => {

        expect(() =>
            validateAcquireTaskLeaseInput({
                ...validInput,
                leaseDurationMs: 1000.5
            })
        ).toThrow();
    });

});


// =====================================================
// 4. Renew Lease Input Tests
// =====================================================

describe('RenewTaskLeaseInput Tests', () => {

    const validInput: RenewTaskLeaseInput = {

        taskId: 'task-001',

        leaseOwner: 'runtime-001',

        expectedFencingToken: createFencingToken(1),

        leaseDurationMs: 30000

    };


    it('应该接受合法的租约续期输入', () => {

        expect(() =>
            validateRenewTaskLeaseInput(validInput)
        ).not.toThrow();
    });


    it('不允许空taskId', () => {

        expect(() =>
            validateRenewTaskLeaseInput({
                ...validInput,
                taskId: ''
            })
        ).toThrow();
    });


    it('不允许空leaseOwner', () => {

        expect(() =>
            validateRenewTaskLeaseInput({
                ...validInput,
                leaseOwner: ' '
            })
        ).toThrow();
    });


    it('不允许非法Fencing Token', () => {

        expect(() =>
            validateRenewTaskLeaseInput({
                ...validInput,
                expectedFencingToken: -1 as FencingToken
            })
        ).toThrow();
    });


    it('不允许非法续期时间', () => {

        expect(() =>
            validateRenewTaskLeaseInput({
                ...validInput,
                leaseDurationMs: 0
            })
        ).toThrow();
    });

});


// =====================================================
// 5. Release Lease Input Tests
// =====================================================

describe('ReleaseTaskLeaseInput Tests', () => {

    const validInput: ReleaseTaskLeaseInput = {

        taskId: 'task-001',

        leaseOwner: 'runtime-001',

        expectedFencingToken: createFencingToken(1)

    };


    it('应该接受合法的租约释放输入', () => {

        expect(() =>
            validateReleaseTaskLeaseInput(validInput)
        ).not.toThrow();
    });


    it('不允许空taskId', () => {

        expect(() =>
            validateReleaseTaskLeaseInput({
                ...validInput,
                taskId: ''
            })
        ).toThrow();
    });


    it('不允许空leaseOwner', () => {

        expect(() =>
            validateReleaseTaskLeaseInput({
                ...validInput,
                leaseOwner: ''
            })
        ).toThrow();
    });


    it('不允许非法Fencing Token', () => {

        expect(() =>
            validateReleaseTaskLeaseInput({
                ...validInput,
                expectedFencingToken: -1 as FencingToken
            })
        ).toThrow();
    });

});
