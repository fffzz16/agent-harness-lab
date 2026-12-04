
import {
    describe,
    it,
    expect,
    vi
} from 'vitest';

import {
    LeaseService
} from './lease.service.js';

import type {
    LeaseRepository
} from '../repositories/lease.repository.js';

import type {
    TaskLease,
    FencingToken,
    AcquireTaskLeaseInput,
    RenewTaskLeaseInput,
    ReleaseTaskLeaseInput
} from '../domain/task-lease.js';

import {
    createFencingToken
} from '../domain/task-lease.js';

import {
    InvalidTaskLeaseError
} from '../errors/lease.errors.js';


// =====================================================
// 1. Test Helpers
// =====================================================

function createLease(
    expiresAt = '2030-01-01T00:00:00.000Z'
): TaskLease {

    return {
        taskId: 'task-001',
        leaseOwner: 'runtime-001',
        leaseExpiresAt: expiresAt,
        fencingToken: createFencingToken(1)
    };
}


// =====================================================
// 2. Fake Repository
// =====================================================

function createFixture() {

    const lease = createLease();

    const repository = {

        acquire: vi.fn(
            async (
                _input: AcquireTaskLeaseInput
            ): Promise<TaskLease | null> => lease
        ),

        findByTaskId: vi.fn(
            async (
                _taskId: string
            ): Promise<TaskLease | null> => lease
        ),

        renew: vi.fn(
            async (
                _input: RenewTaskLeaseInput
            ): Promise<TaskLease | null> => lease
        ),

        release: vi.fn(
            async (
                _input: ReleaseTaskLeaseInput
            ): Promise<boolean> => true
        )

    } satisfies LeaseRepository;

    const service = new LeaseService(repository);

    return {
        service,
        repository,
        lease
    };
}


// =====================================================
// 3. Acquire Lease Tests
// =====================================================

describe('LeaseService Tests', () => {

    describe('Acquire Lease', () => {

        it('应该成功获取任务租约', async () => {

            const {
                service,
                repository,
                lease
            } = createFixture();

            const result = await service.acquireLease({

                taskId: 'task-001',

                leaseOwner: 'runtime-001',

                leaseDurationMs: 30000
            });

            expect(result).toEqual(lease);

            expect(repository.acquire).toHaveBeenCalledOnce();
        });


        it('应该规范化taskId和leaseOwner', async () => {

            const {
                service,
                repository
            } = createFixture();

            await service.acquireLease({

                taskId: ' task-001 ',

                leaseOwner: ' runtime-001 ',

                leaseDurationMs: 30000
            });

            expect(repository.acquire).toHaveBeenCalledWith({

                taskId: 'task-001',

                leaseOwner: 'runtime-001',

                leaseDurationMs: 30000
            });
        });


        it('获取失败时应该返回null', async () => {

            const {
                service,
                repository
            } = createFixture();

            repository.acquire.mockResolvedValue(null);

            const result = await service.acquireLease({

                taskId: 'task-001',

                leaseOwner: 'runtime-001',

                leaseDurationMs: 30000
            });

            expect(result).toBeNull();
        });


        it('输入为空时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.acquireLease(
                    null as unknown as AcquireTaskLeaseInput
                )

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.acquire).not.toHaveBeenCalled();
        });


        it('taskId为空时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.acquireLease({

                    taskId: ' ',

                    leaseOwner: 'runtime-001',

                    leaseDurationMs: 30000
                })

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.acquire).not.toHaveBeenCalled();
        });


        it('leaseOwner为空时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.acquireLease({

                    taskId: 'task-001',

                    leaseOwner: ' ',

                    leaseDurationMs: 30000
                })

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.acquire).not.toHaveBeenCalled();
        });


        it('leaseDurationMs非法时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.acquireLease({

                    taskId: 'task-001',

                    leaseOwner: 'runtime-001',

                    leaseDurationMs: 0
                })

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.acquire).not.toHaveBeenCalled();
        });
    });


    // =================================================
    // 4. Get Lease Tests
    // =================================================

    describe('Get Lease', () => {

        it('应该成功查询任务租约', async () => {

            const {
                service,
                repository,
                lease
            } = createFixture();

            const result = await service.getLease('task-001');

            expect(result).toEqual(lease);

            expect(repository.findByTaskId)
                .toHaveBeenCalledWith('task-001');
        });


        it('查询不存在的租约应该返回null', async () => {

            const {
                service,
                repository
            } = createFixture();

            repository.findByTaskId.mockResolvedValue(null);

            const result = await service.getLease('task-001');

            expect(result).toBeNull();
        });


        it('应该规范化taskId', async () => {

            const {
                service,
                repository
            } = createFixture();

            await service.getLease(' task-001 ');

            expect(repository.findByTaskId)
                .toHaveBeenCalledWith('task-001');
        });


        it('应该返回已过期的租约记录', async () => {

            const {
                service,
                repository
            } = createFixture();

            const expiredLease = createLease(
                '2000-01-01T00:00:00.000Z'
            );

            repository.findByTaskId.mockResolvedValue(
                expiredLease
            );

            const result = await service.getLease('task-001');

            expect(result).toEqual(expiredLease);
        });


        it('taskId为空时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.getLease(' ')

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.findByTaskId)
                .not.toHaveBeenCalled();
        });
    });


    // =================================================
    // 5. Renew Lease Tests
    // =================================================

    describe('Renew Lease', () => {

        const validInput: RenewTaskLeaseInput = {

            taskId: 'task-001',

            leaseOwner: 'runtime-001',

            expectedFencingToken: createFencingToken(1),

            leaseDurationMs: 30000
        };


        it('应该成功续期任务租约', async () => {

            const {
                service,
                repository,
                lease
            } = createFixture();

            const result = await service.renewLease(validInput);

            expect(result).toEqual(lease);

            expect(repository.renew).toHaveBeenCalledOnce();
        });


        it('应该规范化taskId和leaseOwner', async () => {

            const {
                service,
                repository
            } = createFixture();

            await service.renewLease({

                ...validInput,

                taskId: ' task-001 ',

                leaseOwner: ' runtime-001 '
            });

            expect(repository.renew).toHaveBeenCalledWith({

                ...validInput,

                taskId: 'task-001',

                leaseOwner: 'runtime-001'
            });
        });


        it('续期失败时应该返回null', async () => {

            const {
                service,
                repository
            } = createFixture();

            repository.renew.mockResolvedValue(null);

            const result = await service.renewLease(validInput);

            expect(result).toBeNull();
        });


        it('Fencing Token非法时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.renewLease({

                    ...validInput,

                    expectedFencingToken: -1 as FencingToken
                })

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.renew).not.toHaveBeenCalled();
        });


        it('续期时间非法时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.renewLease({

                    ...validInput,

                    leaseDurationMs: -1
                })

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.renew).not.toHaveBeenCalled();
        });
    });


    // =================================================
    // 6. Release Lease Tests
    // =================================================

    describe('Release Lease', () => {

        const validInput: ReleaseTaskLeaseInput = {

            taskId: 'task-001',

            leaseOwner: 'runtime-001',

            expectedFencingToken: createFencingToken(1)
        };


        it('应该成功释放任务租约', async () => {

            const {
                service,
                repository
            } = createFixture();

            const result = await service.releaseLease(validInput);

            expect(result).toBe(true);

            expect(repository.release).toHaveBeenCalledOnce();
        });


        it('释放失败时应该返回false', async () => {

            const {
                service,
                repository
            } = createFixture();

            repository.release.mockResolvedValue(false);

            const result = await service.releaseLease(validInput);

            expect(result).toBe(false);
        });


        it('应该规范化taskId和leaseOwner', async () => {

            const {
                service,
                repository
            } = createFixture();

            await service.releaseLease({

                ...validInput,

                taskId: ' task-001 ',

                leaseOwner: ' runtime-001 '
            });

            expect(repository.release).toHaveBeenCalledWith({

                ...validInput,

                taskId: 'task-001',

                leaseOwner: 'runtime-001'
            });
        });


        it('Fencing Token非法时应该抛出异常', async () => {

            const {
                service,
                repository
            } = createFixture();

            await expect(

                service.releaseLease({

                    ...validInput,

                    expectedFencingToken: -1 as FencingToken
                })

            ).rejects.toBeInstanceOf(InvalidTaskLeaseError);

            expect(repository.release).not.toHaveBeenCalled();
        });
    });


    // =================================================
    // 7. Repository Error Tests
    // =================================================

    describe('Repository Error Handling', () => {

        it('Repository异常应该向上传递', async () => {

            const {
                service,
                repository
            } = createFixture();

            const error = new Error('Database connection failed');

            repository.acquire.mockRejectedValue(error);

            await expect(

                service.acquireLease({

                    taskId: 'task-001',

                    leaseOwner: 'runtime-001',

                    leaseDurationMs: 30000
                })

            ).rejects.toBe(error);
        });
    });

});
