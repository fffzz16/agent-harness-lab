import type { Client } from '@modelcontextprotocol/client';
import { createToolCaller } from '@agent-harness/permission';

type SearchRequest = Parameters<Client['callTool']>[0];

export function createKnowledgeSearchCaller<Result>(
    principalId: string,
    send: (request: SearchRequest) => Promise<Result>
) {
    return createToolCaller(
        'search',
        {
            principalId,
            grants: [{
                serverId: 'search',
                toolName: 'search_file',
                exactArguments: {
                    path: '.',
                    name: 'architecture.md'
                }
            }]
        },
        send
    );
}