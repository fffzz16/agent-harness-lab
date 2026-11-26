/* 环境变量读取、校验 */

// apps/runtime/src/config/env.ts

function getRequiredEnv(name: string): string {
    const value = process.env[name];

    if (!value || value.trim().length === 0) {
        throw new Error(`Missing required environment variable: ${name}`);
    }

    return value;
}

function getPositiveInteger(
    name: string,
    defaultValue: number
): number {
    const rawValue = process.env[name] ?? String(defaultValue);
    const value = Number(rawValue);

    if (!Number.isInteger(value) || value <= 0) {
        throw new Error(
            `Environment variable ${name} must be a positive integer`
        );
    }

    return value;
}

export const env = Object.freeze({
    postgres: {
        host: process.env.POSTGRES_HOST?.trim() || '127.0.0.1',
        port: getPositiveInteger('POSTGRES_PORT', 5432),
        database: getRequiredEnv('POSTGRES_DB'),
        user: getRequiredEnv('POSTGRES_USER'),
        password: getRequiredEnv('POSTGRES_PASSWORD'),
        poolMax: getPositiveInteger('PG_POOL_MAX', 10)
    }
});