/* PostgreSQL 连接池管理 */

// apps/runtime/src/db/pool.ts

import { Pool } from 'pg';
import { env } from '../config/env.js';

export const pool = new Pool({
    host: env.postgres.host,
    port: env.postgres.port,
    database: env.postgres.database,
    user: env.postgres.user,
    password: env.postgres.password,

    max: env.postgres.poolMax,

    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
});

// 监听连接池中空闲客户端发生的意外错误
pool.on('error', (error: Error) => {
    console.error(
        '[Database] Unexpected idle client error:',
        error.message
    );
});