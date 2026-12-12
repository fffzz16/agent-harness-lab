
import {
    beforeAll,
    afterAll
} from 'vitest';

import { Pool } from 'pg';

import {
    PgResultRepository
} from './postgres-result.repository.js';

import {
    defineResultRepositoryContract
} from '../testing/repository-contracts/result.repository.contract.js';


// =====================================================
// 1. Test Environment
// =====================================================

let pool: Pool | undefined;


// =====================================================
// 2. Environment Variables
// =====================================================

function getRequiredEnv(
    name: string
): string {

    const value = process.env[name];

    if (!value || value.trim().length === 0) {

        throw new Error(
            `Missing test environment variable: ${name}`
        );
    }

    return value.trim();
}


// =====================================================
// 3. Initialize PostgreSQL
// =====================================================

beforeAll(async () => {

    const testDatabase = getRequiredEnv(
        'POSTGRES_TEST_DB'
    );

    if (
        testDatabase === process.env.POSTGRES_DB
    ) {

        throw new Error(
            '测试数据库不能与开发数据库相同'
        );
    }

    pool = new Pool({

        host:
            process.env.POSTGRES_HOST ?? '127.0.0.1',

        port:
            Number(process.env.POSTGRES_PORT ?? 5432),

        database:
            testDatabase,

        user:
            getRequiredEnv('POSTGRES_USER'),

        password:
            getRequiredEnv('POSTGRES_PASSWORD'),

        max: 5,

        connectionTimeoutMillis: 5000
    });

    await pool.query('SELECT 1');

    console.log(
        '[Test] PostgreSQL connected'
    );
});


// =====================================================
// 4. Close PostgreSQL
// =====================================================

afterAll(async () => {

    await pool?.end();

    console.log(
        '[Test] PostgreSQL connection closed'
    );
});


// =====================================================
// 5. PostgreSQL ResultRepository Contract
// =====================================================

defineResultRepositoryContract(
    'PgResultRepository',
    {

        createRepository: () => {

            if (!pool) {

                throw new Error(
                    'PostgreSQL Pool尚未初始化'
                );
            }

            return new PgResultRepository(pool);
        },


        // 创建父 Task，满足外键约束

        prepareTask: async taskId => {

            if (!pool) {

                throw new Error(
                    'PostgreSQL Pool尚未初始化'
                );
            }

            await pool.query(

                `
                INSERT INTO public.tasks (
                    task_id,
                    status,
                    completed_items,
                    current_item_id
                )

                VALUES (
                    $1,
                    'pending',
                    0,
                    NULL
                )

                ON CONFLICT (task_id) DO NOTHING
                `,

                [taskId]
            );
        },


        // 只清理当前测试创建的父 Task。
        // Result 由数据库外键级联清理。

        cleanupTask: async taskId => {

            if (!pool) {
                return;
            }

            await pool.query(

                `
                DELETE FROM public.tasks
                WHERE task_id = $1
                `,

                [taskId]
            );
        }

    }
);
