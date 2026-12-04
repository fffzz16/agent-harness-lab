import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PoolClient } from 'pg';
import { pool } from './pool.js';

interface Migration {
    filename: string;
    sql: string;
    checksum: string;
}

const BASELINE_FILES = [
    '001_create_tasks.sql',
    '002_create_task_item_results.sql',
    '003_create_task_checkpoints.sql',
    '004_create_task_items.sql',
    '005_add_task_leases.sql'
];

const EXPECTED_COLUMNS: Record<string, Record<string, string>> = {
    tasks: {
        task_id: 'text',
        status: 'text',
        completed_items: 'integer',
        current_item_id: 'text',
        updated_at: 'timestamp with time zone',
        lease_owner: 'text',
        lease_expires_at: 'timestamp with time zone',
        fencing_token: 'bigint'
    },
    task_item_results: {
        task_id: 'text',
        item_id: 'text',
        result: 'text',
        status: 'text',
        produced_at: 'timestamp with time zone'
    },
    task_checkpoints: {
        task_id: 'text',
        completed_items: 'integer',
        next_item_id: 'text',
        checkpoint_version: 'bigint',
        saved_at: 'timestamp with time zone'
    },
    task_items: {
        task_id: 'text',
        item_id: 'text',
        item_order: 'integer',
        created_at: 'timestamp with time zone'
    }
};

const EXPECTED_CONSTRAINTS = [
    'tasks_pkey',
    'tasks_task_id_check',
    'tasks_status_check',
    'tasks_completed_items_check',
    'tasks_completed_item_check',
    'tasks_running_item_check',
    'task_item_results_pkey',
    'task_item_results_task_id_fkey',
    'task_item_results_item_id_check',
    'task_item_results_status_check',
    'task_checkpoints_pkey',
    'task_checkpoints_task_id_fkey',
    'task_checkpoints_completed_items_check',
    'task_checkpoints_next_item_id_check',
    'task_checkpoints_version_check',
    'task_items_pkey',
    'task_items_task_id_fkey',
    'task_items_order_unique',
    'task_items_item_id_check',
    'task_items_order_check',
    'tasks_lease_state_check',
    'tasks_fencing_token_check'
];

// =====================================================
// 1. Load Migration Files
// =====================================================

async function loadMigrations(): Promise<Migration[]> {
    const directory = resolve(
        process.cwd(),
        'database/migrations'
    );

    const entries = await readdir(directory, {
        withFileTypes: true
    });

    const filenames = entries
        .filter(entry =>
            entry.isFile() &&
            /^\d{3}_.*\.sql$/.test(entry.name)
        )
        .map(entry => entry.name)
        .sort();

    if (filenames.length === 0) {
        throw new Error('No migration files found');
    }

    const versions = filenames.map(name => name.slice(0, 3));

    if (new Set(versions).size !== versions.length) {
        throw new Error('Duplicate migration version detected');
    }

    const migrations: Migration[] = [];

    for (const filename of filenames) {
        const sql = await readFile(
            resolve(directory, filename),
            'utf8'
        );

        const checksum = createHash('sha256')
            .update(sql)
            .digest('hex');

        migrations.push({
            filename,
            sql,
            checksum
        });
    }

    return migrations;
}

// =====================================================
// 2. Create Migration History Table
// =====================================================

async function ensureMigrationTable(
    client: PoolClient
): Promise<void> {
    await client.query(`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
            filename TEXT PRIMARY KEY,

            checksum TEXT NOT NULL,

            applied_at TIMESTAMPTZ NOT NULL
                DEFAULT CURRENT_TIMESTAMP
        )
    `);
}

// =====================================================
// 3. Verify Existing Database Schema
// =====================================================

async function verifyExistingSchema(
    client: PoolClient
): Promise<void> {
    const columnResult = await client.query<{
        table_name: string;
        column_name: string;
        data_type: string;
    }>(`
        SELECT
            table_name,
            column_name,
            data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
    `);

    const actualColumns = new Map(
        columnResult.rows.map(row => [
            `${row.table_name}.${row.column_name}`,
            row.data_type
        ])
    );

    const missingColumns: string[] = [];

    for (const [table, columns] of Object.entries(
        EXPECTED_COLUMNS
    )) {
        for (const [column, expectedType] of Object.entries(
            columns
        )) {
            const key = `${table}.${column}`;
            const actualType = actualColumns.get(key);

            if (actualType !== expectedType) {
                missingColumns.push(
                    `${key}: expected ${expectedType}, got ${actualType ?? 'missing'}`
                );
            }
        }
    }

    if (missingColumns.length > 0) {
        throw new Error(
            'Database schema verification failed:\n' +
            missingColumns.join('\n')
        );
    }

    const constraintResult = await client.query<{
        conname: string;
    }>(`
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
    `);

    const actualConstraints = new Set(
        constraintResult.rows.map(row => row.conname)
    );

    const missingConstraints = EXPECTED_CONSTRAINTS
        .filter(name => !actualConstraints.has(name));

    if (missingConstraints.length > 0) {
        throw new Error(
            'Database constraint verification failed:\n' +
            missingConstraints.join('\n')
        );
    }

    console.log('[Migration] Existing schema verified');
}

// =====================================================
// 4. Baseline Existing Migrations
// =====================================================

async function baseline(
    client: PoolClient
): Promise<void> {
    const existing = await client.query(
        'SELECT filename FROM public.schema_migrations'
    );

    if ((existing.rowCount ?? 0) > 0) {
        throw new Error(
            'Migration history already exists. Baseline refused.'
        );
    }

    const migrations = await loadMigrations();

    const migrationMap = new Map(
        migrations.map(item => [item.filename, item])
    );

    const baselineMigrations = BASELINE_FILES.map(
        filename => migrationMap.get(filename)
    );

    if (baselineMigrations.some(item => !item)) {
        throw new Error(
            'One or more baseline migration files are missing'
        );
    }

    await verifyExistingSchema(client);

    await client.query('BEGIN');

    try {
        for (const migration of baselineMigrations) {
            if (!migration) continue;

            await client.query(`
                INSERT INTO public.schema_migrations (
                    filename,
                    checksum
                )
                VALUES ($1, $2)
            `, [
                migration.filename,
                migration.checksum
            ]);

            console.log(
                `[Migration] Baseline: ${migration.filename}`
            );
        }

        await client.query('COMMIT');

        console.log(
            '[Migration] Baseline completed successfully'
        );
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
}

// =====================================================
// 5. Execute Pending Migrations
// =====================================================

async function migrate(
    client: PoolClient
): Promise<void> {
    const migrations = await loadMigrations();

    const appliedResult = await client.query<{
        filename: string;
        checksum: string;
    }>(`
        SELECT filename, checksum
        FROM public.schema_migrations
    `);

    const applied = new Map(
        appliedResult.rows.map(row => [
            row.filename,
            row.checksum
        ])
    );

    let executed = 0;

    for (const migration of migrations) {
        const previousChecksum = applied.get(
            migration.filename
        );

        if (previousChecksum !== undefined) {
            if (previousChecksum !== migration.checksum) {
                throw new Error(
                    `Checksum mismatch: ${migration.filename}. ` +
                    'An applied migration must not be modified.'
                );
            }

            console.log(
                `[Migration] Already applied: ${migration.filename}`
            );

            continue;
        }

        console.log(
            `[Migration] Executing: ${migration.filename}`
        );

        await client.query('BEGIN');

        try {
            await client.query(migration.sql);

            await client.query(`
                INSERT INTO public.schema_migrations (
                    filename,
                    checksum
                )
                VALUES ($1, $2)
            `, [
                migration.filename,
                migration.checksum
            ]);

            await client.query('COMMIT');

            executed++;

            console.log(
                `[Migration] Completed: ${migration.filename}`
            );
        } catch (error) {
            await client.query('ROLLBACK');

            console.error(
                `[Migration] Failed: ${migration.filename}`
            );

            throw error;
        }
    }

    console.log(
        `[Migration] Finished. New migrations: ${executed}`
    );
}

// =====================================================
// 6. Main
// =====================================================

async function main(): Promise<void> {
    const command = process.argv[2] ?? 'up';

    if (!['baseline', 'up'].includes(command)) {
        throw new Error(
            'Usage: migrate.ts [baseline|up]'
        );
    }

    const client = await pool.connect();

    let lockAcquired = false;

    try {
        await client.query(
            'SELECT pg_advisory_lock($1, $2)',
            [41031, 1]
        );

        lockAcquired = true;

        await ensureMigrationTable(client);

        if (command === 'baseline') {
            await baseline(client);
        } else {
            await migrate(client);
        }
    } finally {
        try {
            if (lockAcquired) {
                await client.query(
                    'SELECT pg_advisory_unlock($1, $2)',
                    [41031, 1]
                );
            }
        } finally {
            client.release();
            await pool.end();
        }
    }
}

main().catch(error => {
    console.error('[Migration] Error:', error);
    process.exitCode = 1;
});