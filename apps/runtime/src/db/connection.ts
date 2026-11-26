/* 数据库连接和查询能力 */

// apps/runtime/src/db/connection.ts

import { pool } from './pool.js';

// 数据库连接信息
export interface DatabaseInfo {
    connected_at: Date;
    database_name: string;
    database_user: string;
}

// 检查数据库连接
export async function checkDatabaseConnection():
    Promise<DatabaseInfo> {

    const result = await pool.query<DatabaseInfo>(`
        SELECT
            CURRENT_TIMESTAMP AS connected_at,
            current_database() AS database_name,
            current_user AS database_user
    `);

    return result.rows[0];
}

// 查询 public Schema 中的业务表
export async function listPublicTables():
    Promise<string[]> {

    const result = await pool.query<{ table_name: string }>(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
        ORDER BY table_name
    `);

    return result.rows.map(row => row.table_name);
}