import { ChatDeepSeek } from '@langchain/deepseek';
import { createTextModelAdapter, type ModelAdapter } from './model-adapter.js';

const providerRoles = {
    system: 'system',
    user: 'human',
    assistant: 'ai'
} as const;

export function createDeepSeekModel(apiKey: string): ModelAdapter {
    const client = new ChatDeepSeek({
        apiKey,
        model: 'deepseek-flash',
        maxRetries: 0,
        modelKwargs: { thinking: { type: 'disabled' } }
    });

    return createTextModelAdapter(async messages => {
        const response = await client.invoke(
            messages.map(message =>
                [providerRoles[message.role], message.content] as [
                    'system' | 'human' | 'ai',
                    string
                ]
            )
        );

        return response.content;
    });
}