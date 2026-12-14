export interface ModelMessage {
    readonly role: 'system' | 'user' | 'assistant';
    readonly content: string;
}

export interface ModelAdapter {
    generate(messages: readonly ModelMessage[]): Promise<{ text: string }>;
}

type ModelErrorCode = 'invalid_input' | 'provider_failed' | 'invalid_output';

export class ModelAdapterError extends Error {
    constructor(
        readonly code: ModelErrorCode,
        message: string,
        options?: ErrorOptions
    ) {
        super(message, options);
        this.name = 'ModelAdapterError';
    }
}

export function createTextModelAdapter(
    invoke: (messages: readonly ModelMessage[]) => Promise<unknown>
): ModelAdapter {
    return {
        async generate(messages) {
            if (!messages.some(message => message.content.trim().length > 0)) {
                throw new ModelAdapterError('invalid_input', '模型消息不能为空');
            }

            let output: unknown;
            try {
                output = await invoke(messages);
            } catch (cause) {
                throw new ModelAdapterError(
                    'provider_failed',
                    '模型调用失败',
                    { cause }
                );
            }

            if (typeof output !== 'string' || output.trim().length === 0) {
                throw new ModelAdapterError('invalid_output', '模型未返回有效文本');
            }

            return { text: output };
        }
    };
}