
import type {
    QueryResult,
    QueryResultRow
} from 'pg';

/**
 * 统一的数据库执行接口
 *
 * Pool 和 PoolClient 都可以提供该能力。
 */
export interface DatabaseExecutor {

    query<R extends QueryResultRow = QueryResultRow>(
        text: string,
        values?: any[]
    ): Promise<QueryResult<R>>;

}
