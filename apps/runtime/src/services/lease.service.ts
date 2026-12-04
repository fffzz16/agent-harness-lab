
/**
 * Lease Service
 *
 * 负责任务租约的业务规则和业务流程。
 * 不直接操作 PostgreSQL。
 */

import type {
    TaskLease,
    AcquireTaskLeaseInput,
    RenewTaskLeaseInput,
    ReleaseTaskLeaseInput
} from '../domain/task-lease.js';

import {
    validateAcquireTaskLeaseInput,
    validateRenewTaskLeaseInput,
    validateReleaseTaskLeaseInput
} from '../domain/task-lease.js';

import type {
    LeaseRepository
} from '../repositories/lease.repository.js';

import {
    InvalidTaskLeaseError
} from '../errors/lease.errors.js';


// =====================================================
// 1. Validation Helpers
// =====================================================

function isNonEmptyString(
    value: unknown
): value is string {

    return (
        typeof value === 'string' &&
        value.trim().length > 0
    );
}


// 将 Domain 校验异常转换为 Lease 业务异常
function runValidation(
    validation: () => void
): void {

    try {

        validation();

    } catch (error) {

        const message =
            error instanceof Error
                ? error.message
                : String(error);

        throw new InvalidTaskLeaseError(message);
    }
}


// =====================================================
// 2. LeaseService
// =====================================================

export class LeaseService {

    constructor(
        private readonly leaseRepository: LeaseRepository
    ) {}


    // -------------------------------------------------
    // 2.1 获取任务租约
    // -------------------------------------------------

    async acquireLease(
        input: AcquireTaskLeaseInput
    ): Promise<TaskLease | null> {

        if (
            !input ||
            typeof input !== 'object'
        ) {

            throw new InvalidTaskLeaseError(
                '租约获取输入不能为空'
            );
        }

        runValidation(() => {
            validateAcquireTaskLeaseInput(input);
        });

        const normalizedInput: AcquireTaskLeaseInput = {

            taskId: input.taskId.trim(),

            leaseOwner: input.leaseOwner.trim(),

            leaseDurationMs: input.leaseDurationMs
        };

        return await this.leaseRepository.acquire(
            normalizedInput
        );
    }


    // -------------------------------------------------
    // 2.2 查询任务租约
    // -------------------------------------------------

    async getLease(
        taskId: string
    ): Promise<TaskLease | null> {

        if (!isNonEmptyString(taskId)) {

            throw new InvalidTaskLeaseError(
                'taskId不能为空'
            );
        }

        return await this.leaseRepository.findByTaskId(
            taskId.trim()
        );
    }


    // -------------------------------------------------
    // 2.3 续期任务租约
    // -------------------------------------------------

    async renewLease(
        input: RenewTaskLeaseInput
    ): Promise<TaskLease | null> {

        if (
            !input ||
            typeof input !== 'object'
        ) {

            throw new InvalidTaskLeaseError(
                '租约续期输入不能为空'
            );
        }

        runValidation(() => {
            validateRenewTaskLeaseInput(input);
        });

        const normalizedInput: RenewTaskLeaseInput = {

            taskId: input.taskId.trim(),

            leaseOwner: input.leaseOwner.trim(),

            expectedFencingToken:
                input.expectedFencingToken,

            leaseDurationMs: input.leaseDurationMs
        };

        return await this.leaseRepository.renew(
            normalizedInput
        );
    }


    // -------------------------------------------------
    // 2.4 释放任务租约
    // -------------------------------------------------

    async releaseLease(
        input: ReleaseTaskLeaseInput
    ): Promise<boolean> {

        if (
            !input ||
            typeof input !== 'object'
        ) {

            throw new InvalidTaskLeaseError(
                '租约释放输入不能为空'
            );
        }

        runValidation(() => {
            validateReleaseTaskLeaseInput(input);
        });

        const normalizedInput: ReleaseTaskLeaseInput = {

            taskId: input.taskId.trim(),

            leaseOwner: input.leaseOwner.trim(),

            expectedFencingToken:
                input.expectedFencingToken
        };

        return await this.leaseRepository.release(
            normalizedInput
        );
    }

}
