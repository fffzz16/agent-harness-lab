import { defineConfig } from 'vitest/config';

export default defineConfig({

    test: {

        // PostgreSQL 集成测试共享数据库，
        // 禁止不同测试文件并行执行。

        fileParallelism: false
    }
});