export interface ToolGrant {
    readonly serverId: string;
    readonly toolName: string;
    readonly exactArguments?: Readonly<Record<string, string>>;
}

export interface ToolPermissionPolicy {
    readonly principalId: string;
    readonly grants: readonly ToolGrant[];
}

export class ToolPermissionDeniedError extends Error {
    constructor(principalId: string, serverId: string, toolName: string) {
        super(`Tool call denied: ${principalId} -> ${serverId}/${toolName}`);
        this.name = 'ToolPermissionDeniedError';
    }
}

export function createToolCaller<
    Request extends { name: string; arguments?: unknown },
    Result
>(
    serverId: string,
    policy: ToolPermissionPolicy,
    dispatch: (request: Request) => Promise<Result>
): (request: Request) => Promise<Result> {
    const grants = policy.grants
        .filter(grant => grant.serverId === serverId)
        .map(grant => ({
            toolName: grant.toolName,
            exactArguments: grant.exactArguments === undefined
                ? undefined
                : Object.entries(grant.exactArguments)
        }));
    const { principalId } = policy;

    return async request => {
        const allowed = grants.some(grant =>
            grant.toolName === request.name &&
            (
                grant.exactArguments === undefined ||
                matchesExactArguments(request.arguments, grant.exactArguments)
            )
        );

        if (!allowed) {
            throw new ToolPermissionDeniedError(
                principalId,
                serverId,
                request.name
            );
        }

        return dispatch(request);
    };
}

function matchesExactArguments(
    actual: unknown,
    expected: readonly [string, string][]
): boolean {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) {
        return false;
    }

    const args = actual as Record<string, unknown>;
    return Object.keys(args).length === expected.length &&
        expected.every(([key, value]) =>
            Object.hasOwn(args, key) && args[key] === value
        );
}