
import {
    beforeAll,
    afterAll
} from 'vitest';

import { Pool } from 'pg';

import {
    PgTaskRepository
} from './postgres-task.repository.js';

import {
    defineTaskRepositoryContract
} from '../testing/repository-contracts/task.repository.contract.js';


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
        process.env.POSTGRES_DB &&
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
// 5. PostgreSQL TaskRepository Contract
// =====================================================

defineTaskRepositoryContract(
    'PgTaskRepository',
    () => {

        if (!pool) {

            throw new Error(
                'PostgreSQL Pool 尚未初始化'
            );
        }

        return new PgTaskRepository(pool);
    }
);
