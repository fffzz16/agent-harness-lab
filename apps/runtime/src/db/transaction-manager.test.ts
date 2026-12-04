
import { describe, it, expect, vi } from 'vitest';

import type {
    Pool,
    PoolClient
} from 'pg';

import {
    TransactionManager
} from './transaction-manager.js';

// =====================================================
// 1. 测试数据库连接
// =====================================================

function createTestManager() {

    const query = vi.fn(
        async (_sql: string) => ({
            rows: [],
            rowCount: 0,
            command: 'SELECT',
            oid: 0,
            fields: []
        })
    );

    const release = vi.fn();

    const client = {
        query,
        release
    } as unknown as PoolClient;

    const connect = vi.fn(
        async () => client
    );

    const pool = {
        connect
    } as unknown as Pool;

    return {
        manager: new TransactionManager(pool),
        query,
        release,
        connect
    };
}

// =====================================================
// 2. TransactionManager Tests
// =====================================================

describe('TransactionManager Tests', () => {

    it('应该成功提交事务', async () => {

        const {
            manager,
            query,
            release,
            connect
        } = createTestManager();

        const result = await manager.run(
            async db => {

                await db.query('SELECT 1');

                return 'success';
            }
        );

        expect(result).toBe('success');

        expect(
            query.mock.calls.map(call => call[0])
        ).toEqual([
            'BEGIN',
            'SELECT 1',
            'COMMIT'
        ]);

        expect(connect).toHaveBeenCalledOnce();

        expect(release).toHaveBeenCalledOnce();
    });


    it('业务操作失败时应该回滚事务', async () => {

        const {
            manager,
            query,
            release
        } = createTestManager();

        await expect(
            manager.run(async db => {

                await db.query('SELECT 1');

                throw new Error('Business failed');
            })
        ).rejects.toThrow('Business failed');

        expect(
            query.mock.calls.map(call => call[0])
        ).toEqual([
            'BEGIN',
            'SELECT 1',
            'ROLLBACK'
        ]);

        expect(release).toHaveBeenCalledOnce();
    });


    it('BEGIN失败时不应该执行ROLLBACK', async () => {

        const {
            manager,
            query,
            release
        } = createTestManager();

        const beginError = new Error('BEGIN failed');

        query.mockImplementationOnce(
            async () => {
                throw beginError;
            }
        );

        await expect(
            manager.run(async () => 'success')
        ).rejects.toThrow('BEGIN failed');

        expect(query).toHaveBeenCalledOnce();

        expect(release).toHaveBeenCalledOnce();
    });


    it('ROLLBACK失败时应该保留原始业务异常', async () => {

        const {
            manager,
            query,
            release
        } = createTestManager();

        const businessError = new Error('Business failed');

        query.mockImplementation(
            async (sql: string) => {

                if (sql === 'ROLLBACK') {
                    throw new Error('Rollback failed');
                }

                return {
                    rows: [],
                    rowCount: 0,
                    command: 'SELECT',
                    oid: 0,
                    fields: []
                };
            }
        );

        let caughtError: unknown;

        try {

            await manager.run(async () => {
                throw businessError;
            });

        } catch (error) {
            caughtError = error;
        }

        expect(caughtError).toBeInstanceOf(Error);

        expect((caughtError as Error).message)
            .toBe('Transaction rollback failed: Rollback failed');

        expect((caughtError as Error).cause)
            .toBe(businessError);

        expect(release).toHaveBeenCalledOnce();
    });

});
