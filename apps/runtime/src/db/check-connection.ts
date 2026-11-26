/* 连接测试入口 */

// apps/runtime/src/db/check-connection.ts

import {
    checkDatabaseConnection,
    listPublicTables
} from './connection.js';

import { pool } from './pool.js';

async function main(): Promise<void> {
    try {
        console.log('[Database] Connecting...');

        const info = await checkDatabaseConnection();

        console.log('[Database] Connected successfully');

        console.log('Database:', info.database_name);
        console.log('User:', info.database_user);
        console.log('Time:', info.connected_at.toISOString());

        const tables = await listPublicTables();

        console.log('\n[Database] Public tables:');

        for (const table of tables) {
            console.log(`- ${table}`);
        }

    } catch (error) {
        console.error('[Database] Connection failed:', error);

        process.exitCode = 1;

    } finally {
        await pool.end();
        console.log('[Database] Connection pool closed');
    }
}

await main();