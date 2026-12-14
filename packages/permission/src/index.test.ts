import { expect, it, vi } from 'vitest';
import {
    createToolCaller,
    ToolPermissionDeniedError
} from './index.js';

const policy = {
    principalId: 'knowledge-run-1',
    grants: [{ serverId: 'search', toolName: 'search_file' }]
};

it('把已授权的工具请求原样发送一次', async () => {
    const request = {
        name: 'search_file',
        arguments: { path: '.', name: 'architecture.md' }
    };
    const dispatch = vi.fn(async (_request: typeof request) => ({
        found: true
    }));

    const callTool = createToolCaller('search', policy, dispatch);

    await expect(callTool(request)).resolves.toEqual({ found: true });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(request);
});

it.each([
    { serverId: 'search', toolName: 'write_file' },
    { serverId: 'another-search', toolName: 'search_file' }
])('拒绝 $serverId/$toolName 且不发送请求', async ({ serverId, toolName }) => {
    const dispatch = vi.fn(async (_request: { name: string }) => ({
        found: true
    }));
    const callTool = createToolCaller(serverId, policy, dispatch);

    await expect(callTool({ name: toolName })).rejects.toBeInstanceOf(
        ToolPermissionDeniedError
    );
    expect(dispatch).not.toHaveBeenCalled();
});

it.each([
    { args: { path: '.', name: 'architecture.md' }, allowed: true },
    { args: { path: 'archive', name: 'architecture.md' }, allowed: false },
    { args: { path: '.', name: 'notes.md' }, allowed: false },
    { args: { path: '.' }, allowed: false },
    {
        args: { path: '.', name: 'architecture.md', recursive: 'true' },
        allowed: false
    }
])('按参数授权 search_file（允许：$allowed）', async ({ args, allowed }) => {
    const request = { name: 'search_file', arguments: args };
    const dispatch = vi.fn(async (_request: typeof request) => ({
        found: true
    }));

    const callTool = createToolCaller('search', {
        principalId: 'knowledge-run-1',
        grants: [{
            serverId: 'search',
            toolName: 'search_file',
            exactArguments: { path: '.', name: 'architecture.md' }
        }]
    }, dispatch);

    if (allowed) {
        await expect(callTool(request)).resolves.toEqual({ found: true });
        expect(dispatch).toHaveBeenCalledExactlyOnceWith(request);
    } else {
        await expect(callTool(request)).rejects.toBeInstanceOf(
            ToolPermissionDeniedError
        );
        expect(dispatch).not.toHaveBeenCalled();
    }
});

