
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach
} from 'vitest';

import { Pool } from 'pg';

import {
    PgLeaseRepository
} from './postgres-lease.repository.js';

import type {
    LeaseRepository
} from './lease.repository.js';

import {
    createFencingToken,
    type TaskLease
} from '../domain/task-lease.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;

let repository: LeaseRepository;


// =====================================================
// 2. Initialize Test Database
// =====================================================

beforeAll(async () => {

    const testDatabase = process.env.POSTGRES_TEST_DB;

    if (!testDatabase || !testDatabase.trim()) {

        throw new Error(
            'Missing test environment variable: POSTGRES_TEST_DB'
        );
    }

    if (
        process.env.POSTGRES_DB &&
        testDatabase === process.env.POSTGRES_DB
    ) {

        throw new Error(
            '测试数据库不能与开发数据库相同'
        );
    }

    pool = new Pool({

        host: process.env.POSTGRES_HOST ?? '127.0.0.1',

        port: Number(process.env.POSTGRES_PORT ?? 5432),

        database: testDatabase,

        user: process.env.POSTGRES_USER,

        password: process.env.POSTGRES_PASSWORD,

        max: 5,

        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    repository = new PgLeaseRepository(pool);

    console.log('[Test] PostgreSQL connected');
});


// =====================================================
// 3. Close Database
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});


// =====================================================
// 4. Clean Test Data
// =====================================================

beforeEach(async () => {

    await pool!.query(
        `
        DELETE FROM public.tasks
        WHERE task_id LIKE 'lease-test-%'
        `
    );
});


// =====================================================
// 5. Test Helpers
// =====================================================

// 创建父任务
async function createTask(taskId: string): Promise<void> {

    await pool!.query(
        `
        INSERT INTO public.tasks (
            task_id,
            status,
            completed_items,
            current_item_id
        )
        VALUES ($1, 'pending', 0, NULL)
        `,
        [taskId]
    );
}


// 获取租约，要求必须成功
async function acquireLease(
    taskId: string,
    leaseOwner: string,
    leaseDurationMs = 60_000
): Promise<TaskLease> {

    const lease = await repository.acquire({

        taskId,

        leaseOwner,

        leaseDurationMs
    });

    if (!lease) {

        throw new Error('获取租约失败');
    }

    return lease;
}


// 强制将租约设置为过期
async function expireLease(taskId: string): Promise<void> {

    await pool!.query(
        `
        UPDATE public.tasks
        SET lease_expires_at =
            CURRENT_TIMESTAMP - INTERVAL '1 second'
        WHERE task_id = $1
        `,
        [taskId]
    );
}


// =====================================================
// 6. Integration Tests
// =====================================================

describe('PgLeaseRepository Tests', () => {


    // -------------------------------------------------
    // 6.1 Acquire Lease
    // -------------------------------------------------

    it('应该成功获取任务租约', async () => {

        const taskId = 'lease-test-001';

        await createTask(taskId);

        const lease = await repository.acquire({

            taskId,

            leaseOwner: 'runtime-A',

            leaseDurationMs: 60_000
        });

        expect(lease).not.toBeNull();

        expect(lease).toMatchObject({

            taskId,

            leaseOwner: 'runtime-A',

            fencingToken: 1
        });

        expect(
            new Date(lease!.leaseExpiresAt).toString()
        ).not.toBe('Invalid Date');

        const dbResult = await pool!.query(
            `
            SELECT
                lease_expires_at > CURRENT_TIMESTAMP AS is_future
            FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(dbResult.rows[0].is_future).toBe(true);
    });


    // -------------------------------------------------
    // 6.2 Missing Task
    // -------------------------------------------------

    it('不存在的任务不能获取租约', async () => {

        const lease = await repository.acquire({

            taskId: 'lease-test-missing',

            leaseOwner: 'runtime-A',

            leaseDurationMs: 60_000
        });

        expect(lease).toBeNull();
    });


    // -------------------------------------------------
    // 6.3 Find Missing Lease
    // -------------------------------------------------

    it('查询不存在的租约应该返回null', async () => {

        const lease = await repository.findByTaskId(
            'lease-test-003'
        );

        expect(lease).toBeNull();
    });


    // -------------------------------------------------
    // 6.4 Find Expired Lease
    // -------------------------------------------------

    it('查询租约时应该允许返回已经过期的记录', async () => {

        const taskId = 'lease-test-004';

        await createTask(taskId);

        const original = await acquireLease(
            taskId,
            'runtime-A'
        );

        await expireLease(taskId);

        const lease = await repository.findByTaskId(taskId);

        expect(lease).not.toBeNull();

        expect(lease?.leaseOwner).toBe('runtime-A');

        expect(lease?.fencingToken).toBe(
            original.fencingToken
        );
    });


    // -------------------------------------------------
    // 6.5 Other Runtime Cannot Acquire
    // -------------------------------------------------

    it('其他Runtime不能抢占有效租约', async () => {

        const taskId = 'lease-test-005';

        await createTask(taskId);

        await acquireLease(taskId, 'runtime-A');

        const lease = await repository.acquire({

            taskId,

            leaseOwner: 'runtime-B',

            leaseDurationMs: 60_000
        });

        expect(lease).toBeNull();

        const current = await repository.findByTaskId(taskId);

        expect(current?.leaseOwner).toBe('runtime-A');
    });


    // -------------------------------------------------
    // 6.6 Same Runtime Idempotency
    // -------------------------------------------------

    it('同一Runtime重复获取不应该递增Token', async () => {

        const taskId = 'lease-test-006';

        await createTask(taskId);

        const first = await acquireLease(
            taskId,
            'runtime-A'
        );

        const second = await acquireLease(
            taskId,
            'runtime-A'
        );

        expect(second.fencingToken).toBe(
            first.fencingToken
        );

        expect(second.leaseOwner).toBe('runtime-A');
    });


    // -------------------------------------------------
    // 6.7 Expired Lease Takeover
    // -------------------------------------------------

    it('租约过期后允许其他Runtime接管并递增Token', async () => {

        const taskId = 'lease-test-007';

        await createTask(taskId);

        const first = await acquireLease(
            taskId,
            'runtime-A'
        );

        await expireLease(taskId);

        const second = await acquireLease(
            taskId,
            'runtime-B'
        );

        expect(second.leaseOwner).toBe('runtime-B');

        expect(second.fencingToken).toBe(
            first.fencingToken + 1
        );
    });


    // -------------------------------------------------
    // 6.8 Renew Lease
    // -------------------------------------------------

    it('应该成功续期并保持Token不变', async () => {

        const taskId = 'lease-test-008';

        await createTask(taskId);

        const original = await acquireLease(
            taskId,
            'runtime-A',
            60_000
        );

        const renewed = await repository.renew({

            taskId,

            leaseOwner: 'runtime-A',

            expectedFencingToken: original.fencingToken,

            leaseDurationMs: 120_000
        });

        expect(renewed).not.toBeNull();

        expect(renewed?.fencingToken).toBe(
            original.fencingToken
        );

        expect(
            Date.parse(renewed!.leaseExpiresAt)
        ).toBeGreaterThan(
            Date.parse(original.leaseExpiresAt)
        );
    });


    // -------------------------------------------------
    // 6.9 Wrong Owner Cannot Renew
    // -------------------------------------------------

    it('错误Runtime不能续期租约', async () => {

        const taskId = 'lease-test-009';

        await createTask(taskId);

        const lease = await acquireLease(
            taskId,
            'runtime-A'
        );

        const renewed = await repository.renew({

            taskId,

            leaseOwner: 'runtime-B',

            expectedFencingToken: lease.fencingToken,

            leaseDurationMs: 60_000
        });

        expect(renewed).toBeNull();
    });


    // -------------------------------------------------
    // 6.10 Stale Token Cannot Renew
    // -------------------------------------------------

    it('旧Fencing Token不能续期新Runtime的租约', async () => {

        const taskId = 'lease-test-010';

        await createTask(taskId);

        const first = await acquireLease(
            taskId,
            'runtime-A'
        );

        await expireLease(taskId);

        const second = await acquireLease(
            taskId,
            'runtime-B'
        );

        const renewed = await repository.renew({

            taskId,

            leaseOwner: 'runtime-A',

            expectedFencingToken: first.fencingToken,

            leaseDurationMs: 60_000
        });

        expect(second.fencingToken).toBe(
            first.fencingToken + 1
        );

        expect(renewed).toBeNull();
    });


    // -------------------------------------------------
    // 6.11 Expired Lease Cannot Renew
    // -------------------------------------------------

    it('已经过期的租约不能续期', async () => {

        const taskId = 'lease-test-011';

        await createTask(taskId);

        const lease = await acquireLease(
            taskId,
            'runtime-A'
        );

        await expireLease(taskId);

        const renewed = await repository.renew({

            taskId,

            leaseOwner: 'runtime-A',

            expectedFencingToken: lease.fencingToken,

            leaseDurationMs: 60_000
        });

        expect(renewed).toBeNull();
    });


    // -------------------------------------------------
    // 6.12 Release Lease
    // -------------------------------------------------

    it('应该成功释放租约并保留Token', async () => {

        const taskId = 'lease-test-012';

        await createTask(taskId);

        const lease = await acquireLease(
            taskId,
            'runtime-A'
        );

        const released = await repository.release({

            taskId,

            leaseOwner: 'runtime-A',

            expectedFencingToken: lease.fencingToken
        });

        expect(released).toBe(true);

        const result = await pool!.query(
            `
            SELECT
                lease_owner,
                lease_expires_at,
                fencing_token
            FROM public.tasks
            WHERE task_id = $1
            `,
            [taskId]
        );

        expect(result.rows[0].lease_owner).toBeNull();

        expect(result.rows[0].lease_expires_at).toBeNull();

        expect(String(result.rows[0].fencing_token)).toBe(
            String(lease.fencingToken)
        );
    });


    // -------------------------------------------------
    // 6.13 Stale Token Cannot Release
    // -------------------------------------------------

    it('旧Token不能释放新Runtime的租约', async () => {

        const taskId = 'lease-test-013';

        await createTask(taskId);

        const first = await acquireLease(
            taskId,
            'runtime-A'
        );

        await expireLease(taskId);

        const second = await acquireLease(
            taskId,
            'runtime-B'
        );

        const released = await repository.release({

            taskId,

            leaseOwner: 'runtime-A',

            expectedFencingToken: first.fencingToken
        });

        expect(released).toBe(false);

        const current = await repository.findByTaskId(taskId);

        expect(current?.leaseOwner).toBe('runtime-B');

        expect(current?.fencingToken).toBe(
            second.fencingToken
        );
    });


    // -------------------------------------------------
    // 6.14 Release Expired Lease
    // -------------------------------------------------

    it('允许释放已经过期但尚未被接管的租约', async () => {

        const taskId = 'lease-test-014';

        await createTask(taskId);

        const lease = await acquireLease(
            taskId,
            'runtime-A'
        );

        await expireLease(taskId);

        const released = await repository.release({

            taskId,

            leaseOwner: 'runtime-A',

            expectedFencingToken: lease.fencingToken
        });

        expect(released).toBe(true);

        const current = await repository.findByTaskId(taskId);

        expect(current).toBeNull();
    });


    // -------------------------------------------------
    // 6.15 Concurrent Acquire
    // -------------------------------------------------

    it('两个Runtime并发获取时只能有一个成功', async () => {

        const taskId = 'lease-test-015';

        await createTask(taskId);

        const [leaseA, leaseB] = await Promise.all([

            repository.acquire({

                taskId,

                leaseOwner: 'runtime-A',

                leaseDurationMs: 60_000
            }),

            repository.acquire({

                taskId,

                leaseOwner: 'runtime-B',

                leaseDurationMs: 60_000
            })
        ]);

        const successful = [leaseA, leaseB].filter(
            (lease) => lease !== null
        );

        expect(successful).toHaveLength(1);

        const current = await repository.findByTaskId(taskId);

        expect(current).not.toBeNull();

        expect(current?.fencingToken).toBe(1);

        expect(current?.leaseOwner).toBe(
            successful[0]!.leaseOwner
        );
    });

});
