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
    PgSchedulableTaskAdapter
} from './postgres-schedulable-task.adapter.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool;

let adapter: PgSchedulableTaskAdapter;


function getRequiredEnv(name: string): string {

    const value = process.env[name];

    if (!value || value.trim().length === 0) {

        throw new Error(
            `Missing test environment variable: ${name}`
        );
    }

    return value.trim();
}


// =====================================================
// 2. Initialize PostgreSQL
// =====================================================

beforeAll(async () => {

    const testDatabase =
        getRequiredEnv('POSTGRES_TEST_DB');

    if (testDatabase === process.env.POSTGRES_DB) {

        throw new Error(
            '测试数据库不能与开发数据库相同'
        );
    }

    pool = new Pool({

        host:
            process.env.POSTGRES_HOST ?? '127.0.0.1',

        port:
            Number(process.env.POSTGRES_PORT ?? 5432),

        database: testDatabase,

        user:
            getRequiredEnv('POSTGRES_USER'),

        password:
            getRequiredEnv('POSTGRES_PASSWORD'),

        max: 5,

        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    adapter =
        new PgSchedulableTaskAdapter(pool);

    console.log('[Test] PostgreSQL connected');
});


afterAll(async () => {

    await pool?.end();

    console.log('[Test] PostgreSQL connection closed');
});


// =====================================================
// 3. Clean Test Database
// =====================================================

beforeEach(async () => {

    await pool.query(`
        TRUNCATE TABLE
            public.task_item_results,
            public.task_checkpoints,
            public.task_items,
            public.tasks
    `);
});


// =====================================================
// 4. Test Data Builder
// =====================================================

interface SeedTaskInput {

    taskId: string;

    status:
        | 'pending'
        | 'running'
        | 'failed'
        | 'completed';

    ageMinutes?: number;

    leaseOwner?: string | null;

    leaseExpiresAt?: string | null;
}


async function seedTask(
    input: SeedTaskInput
): Promise<void> {

    await pool.query(
        `
        INSERT INTO public.tasks (
            task_id,
            status,
            completed_items,
            current_item_id,
            lease_owner,
            lease_expires_at,
            updated_at
        )

        VALUES (
            $1,
            $2,
            0,
            $3,
            $4,
            $5,
            clock_timestamp()
                - ($6::INTEGER * INTERVAL '1 minute')
        )
        `,
        [
            input.taskId,

            input.status,

            input.status === 'completed'
                ? null
                : 'doc-001',

            input.leaseOwner ?? null,

            input.leaseExpiresAt ?? null,

            input.ageMinutes ?? 0
        ]
    );
}


// =====================================================
// 5. Integration Tests
// =====================================================

describe(
    'PgSchedulableTaskAdapter Integration Tests',
    () => {


        // -------------------------------------------------
        // Test 01：发现不同状态的任务
        // -------------------------------------------------

        it(
            '应该发现 pending、failed 和已过期的 running 任务',
            async () => {

                await seedTask({
                    taskId: 'task-pending',
                    status: 'pending',
                    ageMinutes: 4
                });

                await seedTask({
                    taskId: 'task-failed',
                    status: 'failed',
                    ageMinutes: 3
                });

                await seedTask({
                    taskId: 'task-running',
                    status: 'running',
                    ageMinutes: 2
                });

                await seedTask({
                    taskId: 'task-completed',
                    status: 'completed',
                    ageMinutes: 1
                });

                const result =
                    await adapter.listRunnableTaskIds(10);

                expect(result).toEqual([
                    'task-pending',
                    'task-failed',
                    'task-running'
                ]);
            }
        );


        // -------------------------------------------------
        // Test 02：有效 Lease 保护
        // -------------------------------------------------

        it(
            '不应该发现其他 Runtime 持有有效 Lease 的任务',
            async () => {

                await seedTask({
                    taskId: 'task-active',
                    status: 'running',
                    leaseOwner: 'runtime-other',
                    leaseExpiresAt:
                        '2099-01-01T00:00:00.000Z'
                });

                await seedTask({
                    taskId: 'task-expired',
                    status: 'running',
                    leaseOwner: 'runtime-old',
                    leaseExpiresAt:
                        '2000-01-01T00:00:00.000Z'
                });

                const result =
                    await adapter.listRunnableTaskIds(10);

                expect(result).toEqual([
                    'task-expired'
                ]);
            }
        );


        // -------------------------------------------------
        // Test 03：数量限制
        // -------------------------------------------------

        it(
            '应该遵守指定的任务发现数量限制',
            async () => {

                await seedTask({
                    taskId: 'task-001',
                    status: 'pending',
                    ageMinutes: 3
                });

                await seedTask({
                    taskId: 'task-002',
                    status: 'pending',
                    ageMinutes: 2
                });

                await seedTask({
                    taskId: 'task-003',
                    status: 'pending',
                    ageMinutes: 1
                });

                const result =
                    await adapter.listRunnableTaskIds(2);

                expect(result).toEqual([
                    'task-001',
                    'task-002'
                ]);
            }
        );


        // -------------------------------------------------
        // Test 04：空任务列表
        // -------------------------------------------------

        it(
            '没有可调度任务时应该返回空数组',
            async () => {

                const result =
                    await adapter.listRunnableTaskIds(10);

                expect(result).toEqual([]);
            }
        );


        // -------------------------------------------------
        // Test 05：非法 limit
        // -------------------------------------------------

        it(
            '不允许使用非法的任务发现数量',
            async () => {

                await expect(
                    adapter.listRunnableTaskIds(0)
                ).rejects.toThrow(
                    'limit 必须是正安全整数'
                );
            }
        );

    }
);