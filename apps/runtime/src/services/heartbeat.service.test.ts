
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi
} from 'vitest';

import {
    createFencingToken
} from '../domain/task-lease.js';

import type {
    TaskLease
} from '../domain/task-lease.js';

import type {
    StartHeartbeatInput,
    HeartbeatState
} from '../domain/heartbeat.js';

import type {
    LeaseService
} from './lease.service.js';

import {
    HeartbeatService
} from './heartbeat.service.js';


// =====================================================
// 1. Test Helpers
// =====================================================

/**
 * 创建测试输入
 */
function createInput(
    overrides: Partial<StartHeartbeatInput> = {}
): StartHeartbeatInput {

    return {

        taskId: 'task-001',

        leaseOwner: 'runtime-A',

        expectedFencingToken:
            createFencingToken(7),

        leaseDurationMs: 30_000,

        intervalMs: 10_000,

        ...overrides
    };
}


/**
 * 创建模拟租约
 */
function createLease(
    overrides: Partial<TaskLease> = {}
): TaskLease {

    return {

        taskId: 'task-001',

        leaseOwner: 'runtime-A',

        leaseExpiresAt:
            '2026-12-02T10:00:30.000Z',

        fencingToken:
            createFencingToken(7),

        ...overrides
    };
}


/**
 * 创建测试环境
 */
function createFixture() {

    const renewLease =
        vi.fn<LeaseService['renewLease']>();

    renewLease.mockResolvedValue(
        createLease()
    );

    const service = new HeartbeatService({
        renewLease
    });

    return {
        service,
        renewLease
    };
}


// =====================================================
// 2. Test Lifecycle
// =====================================================

describe('HeartbeatService Tests', () => {

    beforeEach(() => {

        vi.useFakeTimers();

        vi.setSystemTime(
            new Date('2026-12-02T10:00:00.000Z')
        );
    });


    afterEach(() => {

        vi.useRealTimers();
    });


    // -------------------------------------------------
    // 2.1 Start Heartbeat
    // -------------------------------------------------

    it('应该成功启动Heartbeat', () => {

        const {
            service,
            renewLease
        } = createFixture();

        const handle = service.start(
            createInput()
        );

        const state = handle.getState();

        expect(state.status).toBe('running');

        expect(state.taskId).toBe('task-001');

        expect(state.leaseOwner).toBe('runtime-A');

        expect(state.fencingToken).toBe(7);

        expect(state.lastRenewedAt).toBeNull();

        expect(state.stoppedAt).toBeNull();

        expect(renewLease).not.toHaveBeenCalled();

        handle.stop();
    });


    // -------------------------------------------------
    // 2.2 Periodic Renewal
    // -------------------------------------------------

    it('应该按照指定间隔定期续租', async () => {

        const {
            service,
            renewLease
        } = createFixture();

        const handle = service.start(
            createInput()
        );


        // 9.999 秒，不应该续租

        await vi.advanceTimersByTimeAsync(
            9_999
        );

        expect(renewLease).not.toHaveBeenCalled();


        // 第 10 秒，执行第一次续租

        await vi.advanceTimersByTimeAsync(
            1
        );

        expect(renewLease).toHaveBeenCalledTimes(1);

        expect(renewLease).toHaveBeenCalledWith({

            taskId: 'task-001',

            leaseOwner: 'runtime-A',

            expectedFencingToken:
                createFencingToken(7),

            leaseDurationMs: 30_000
        });


        expect(
            handle.getState().lastRenewedAt
        ).toBe(
            '2026-12-02T10:00:10.000Z'
        );


        // 再过 10 秒，执行第二次续租

        await vi.advanceTimersByTimeAsync(
            10_000
        );

        expect(renewLease).toHaveBeenCalledTimes(2);

        handle.stop();
    });


    // -------------------------------------------------
    // 2.3 Input Normalization
    // -------------------------------------------------

    it('应该规范化taskId和leaseOwner', async () => {

        const {
            service,
            renewLease
        } = createFixture();

        const handle = service.start(
            createInput({

                taskId: ' task-001 ',

                leaseOwner: ' runtime-A '
            })
        );


        await vi.advanceTimersByTimeAsync(
            10_000
        );


        expect(renewLease).toHaveBeenCalledWith(
            expect.objectContaining({

                taskId: 'task-001',

                leaseOwner: 'runtime-A'
            })
        );

        expect(handle.getState().taskId).toBe(
            'task-001'
        );

        handle.stop();
    });


    // -------------------------------------------------
    // 2.4 Lease Lost
    // -------------------------------------------------

    it('续租返回null时应该进入lease_lost状态', async () => {

        const {
            service,
            renewLease
        } = createFixture();

        renewLease.mockResolvedValue(null);

        const onLeaseLost = vi.fn();

        const handle = service.start(
            createInput(),
            {
                onLeaseLost
            }
        );


        await vi.advanceTimersByTimeAsync(
            10_000
        );


        expect(
            handle.getState().status
        ).toBe('lease_lost');


        expect(onLeaseLost).toHaveBeenCalledTimes(1);


        // 失去租约后不能继续续租

        await vi.advanceTimersByTimeAsync(
            30_000
        );

        expect(renewLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // 2.5 Database Error
    // -------------------------------------------------

    it('数据库异常时应该进入failed状态', async () => {

        const {
            service,
            renewLease
        } = createFixture();

        const databaseError = new Error(
            'PostgreSQL connection failed'
        );

        renewLease.mockRejectedValue(
            databaseError
        );

        const onError = vi.fn();

        const onLeaseLost = vi.fn();

        const handle = service.start(
            createInput(),
            {
                onError,
                onLeaseLost
            }
        );


        await vi.advanceTimersByTimeAsync(
            10_000
        );


        const state = handle.getState();

        expect(state.status).toBe('failed');

        expect(state.lastError).toBe(
            'PostgreSQL connection failed'
        );

        expect(onError).toHaveBeenCalledTimes(1);

        // 数据库异常不能直接认定租约已经丢失

        expect(onLeaseLost).not.toHaveBeenCalled();


        // 发生异常后停止继续续租

        await vi.advanceTimersByTimeAsync(
            30_000
        );

        expect(renewLease).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // 2.6 Prevent Overlapping Renewal
    // -------------------------------------------------

    it('上一次续租未完成时不应该重复执行续租', async () => {

        const {
            service,
            renewLease
        } = createFixture();


        // 使用一个不会立即完成的Promise

        let resolveRenewal!: (
            value: TaskLease | null
        ) => void;


        renewLease.mockImplementation(
            () => new Promise((resolve) => {

                resolveRenewal = resolve;
            })
        );


        const handle = service.start(
            createInput({

                leaseDurationMs: 5_000,

                intervalMs: 1_000
            })
        );


        // 第一次续租开始

        await vi.advanceTimersByTimeAsync(
            1_000
        );

        expect(renewLease).toHaveBeenCalledTimes(1);


        // 续租尚未完成，时间继续推进

        await vi.advanceTimersByTimeAsync(
            3_000
        );


        // 不应该产生第二次、第三次续租

        expect(renewLease).toHaveBeenCalledTimes(1);


        // 第一次续租完成

        resolveRenewal(
            createLease()
        );


        await vi.advanceTimersByTimeAsync(
            1_000
        );


        // 下一次允许续租

        expect(renewLease).toHaveBeenCalledTimes(2);

        handle.stop();
    });


    // -------------------------------------------------
    // 2.7 Manual Stop
    // -------------------------------------------------

    it('应该成功主动停止Heartbeat', async () => {

        const {
            service,
            renewLease
        } = createFixture();

        const handle = service.start(
            createInput()
        );


        handle.stop();


        expect(
            handle.getState().status
        ).toBe('stopped');


        expect(
            handle.getState().stoppedAt
        ).toBe(
            '2026-12-02T10:00:00.000Z'
        );


        // 停止后不再执行续租

        await vi.advanceTimersByTimeAsync(
            30_000
        );

        expect(renewLease).not.toHaveBeenCalled();
    });


    // -------------------------------------------------
    // 2.8 Duplicate Heartbeat
    // -------------------------------------------------

    it('不允许同一个任务重复启动Heartbeat', () => {

        const {
            service
        } = createFixture();

        const firstHandle = service.start(
            createInput()
        );


        expect(() => {

            service.start(
                createInput()
            );

        }).toThrow(
            '已经存在运行中的Heartbeat'
        );


        firstHandle.stop();
    });


    // -------------------------------------------------
    // 2.9 Invalid Interval
    // -------------------------------------------------

    it('Heartbeat间隔不能大于或等于Lease持续时间', () => {

        const {
            service
        } = createFixture();


        expect(() => {

            service.start(
                createInput({

                    leaseDurationMs: 10_000,

                    intervalMs: 10_000
                })
            );

        }).toThrow(
            'Heartbeat间隔必须小于Lease持续时间'
        );
    });


    // -------------------------------------------------
    // 2.10 Fencing Token Mismatch
    // -------------------------------------------------

    it('续租返回的Fencing Token不匹配时应该停止心跳', async () => {

        const {
            service,
            renewLease
        } = createFixture();


        renewLease.mockResolvedValue(
            createLease({

                fencingToken:
                    createFencingToken(8)
            })
        );


        const onLeaseLost = vi.fn();

        const handle = service.start(
            createInput(),
            {
                onLeaseLost
            }
        );


        await vi.advanceTimersByTimeAsync(
            10_000
        );


        expect(
            handle.getState().status
        ).toBe('lease_lost');


        expect(
            handle.getState().lastError
        ).toContain('租约身份');


        expect(onLeaseLost).toHaveBeenCalledTimes(1);
    });


    // -------------------------------------------------
    // 2.11 Restart After Stop
    // -------------------------------------------------

    it('主动停止后应该允许重新启动Heartbeat', () => {

        const {
            service
        } = createFixture();


        const firstHandle = service.start(
            createInput()
        );

        firstHandle.stop();


        const secondHandle = service.start(
            createInput()
        );


        expect(
            secondHandle.getState().status
        ).toBe('running');


        secondHandle.stop();
    });


    // -------------------------------------------------
    // 2.12 Callback Error Isolation
    // -------------------------------------------------

    it('续租成功回调异常不应该破坏Heartbeat', async () => {

        const {
            service,
            renewLease
        } = createFixture();


        const handle = service.start(
            createInput(),
            {
                onRenewed: () => {
                    throw new Error(
                        'Observer callback failed'
                    );
                }
            }
        );


        await vi.advanceTimersByTimeAsync(
            10_000
        );


        expect(
            handle.getState().status
        ).toBe('running');


        await vi.advanceTimersByTimeAsync(
            10_000
        );


        expect(renewLease).toHaveBeenCalledTimes(2);


        handle.stop();
    });

});
