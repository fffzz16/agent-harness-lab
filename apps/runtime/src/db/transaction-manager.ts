
import type { Pool } from 'pg';

import type {
    DatabaseExecutor
} from './database-executor.js';

/**
 * PostgreSQL 事务管理器
 */
export class TransactionManager {

    constructor(
        private readonly pool: Pool
    ) {}

    /**
     * 在一个数据库事务中执行操作
     */
    async run<T>(
        work: (
            executor: DatabaseExecutor
        ) => Promise<T>
    ): Promise<T> {

        // 1. 获取一个专用数据库连接
        const client = await this.pool.connect();

        let transactionStarted = false;

        try {

            // 2. 开启事务
            await client.query('BEGIN');

            transactionStarted = true;

            // 3. 执行业务操作
            const result = await work(client);

            // 4. 提交事务
            await client.query('COMMIT');

            transactionStarted = false;

            return result;

        } catch (error) {

            // 5. 发生异常，回滚事务
            if (transactionStarted) {

                try {

                    await client.query('ROLLBACK');

                } catch (rollbackError) {

                    const message =
                        rollbackError instanceof Error
                            ? rollbackError.message
                            : String(rollbackError);

                    throw new Error(
                        `Transaction rollback failed: ${message}`,
                        { cause: error }
                    );
                }
            }

            throw error;

        } finally {

            // 6. 释放连接
            client.release();
        }
    }
}
