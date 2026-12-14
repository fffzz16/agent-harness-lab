import { expect, it, vi } from 'vitest';
import { createTextModelAdapter } from './model-adapter.js';

const messages = [{ role: 'user', content: '你好' }] as const;

it('转发原消息并返回统一的文本结果', async () => {
    const invoke = vi.fn(async () => '你好');
    const model = createTextModelAdapter(invoke);

    await expect(model.generate(messages)).resolves.toEqual({ text: '你好' });
    expect(invoke).toHaveBeenCalledExactlyOnceWith(messages);
});

it('空输入在调用模型前被拒绝', async () => {
    const invoke = vi.fn(async () => '你好');

    await expect(createTextModelAdapter(invoke).generate([]))
        .rejects.toMatchObject({ code: 'invalid_input' });
    expect(invoke).not.toHaveBeenCalled();
});

it('把供应商异常转换成统一错误', async () => {
    const cause = new Error('network failed');
    const model = createTextModelAdapter(async () => { throw cause; });

    await expect(model.generate(messages))
        .rejects.toMatchObject({ code: 'provider_failed', cause });
});

it('拒绝空白文本响应', async () => {
    const model = createTextModelAdapter(async () => '  ');

    await expect(model.generate(messages))
        .rejects.toMatchObject({ code: 'invalid_output' });
});