import { expect, it, vi } from 'vitest';
import { ToolPermissionDeniedError } from '@agent-harness/permission';
import { createKnowledgeSearchCaller } from './knowledge-search-caller.js';

type SearchRequest = Parameters<
    ReturnType<typeof createKnowledgeSearchCaller>
>[0];

it('Knowledge Host 将授权的 Search 请求发送一次', async () => {
    const response = { content: [] };
    const send = vi.fn(async (_request: SearchRequest) => response);
    const callSearchTool = createKnowledgeSearchCaller('knowledge-run-1', send);

    const request = {
        name: 'search_file',
        arguments: { path: '.', name: 'architecture.md' }
    };

    await expect(callSearchTool(request)).resolves.toBe(response);
    expect(send).toHaveBeenCalledExactlyOnceWith(request);
});

it('Knowledge Host 拒绝未经授权的文件且不发送 MCP 请求', async () => {
    const send = vi.fn(async (_request: SearchRequest) => ({ content: [] }));
    const callSearchTool = createKnowledgeSearchCaller('knowledge-run-1', send);

    await expect(callSearchTool({
        name: 'search_file',
        arguments: { path: '.', name: 'notes.md' }
    })).rejects.toBeInstanceOf(ToolPermissionDeniedError);

    expect(send).not.toHaveBeenCalled();
});