import { expect, it } from 'vitest';
import { findKnowledgeDocument } from './knowledge-document.js';

const query = { path: '.', name: 'architecture.md' };

it('返回找到的有效文档 ID', async () => {
    await expect(findKnowledgeDocument(
        async () => ({ found: true, documentId: 'architecture' }),
        query
    )).resolves.toBe('architecture');
});

it('搜索结果未找到文档时报告未找到', async () => {
    await expect(findKnowledgeDocument(
        async () => ({ found: false, documentId: '' }),
        query
    )).rejects.toThrow('未找到目标文档');
});

it('拒绝将非法文档 ID 交给下游流程', async () => {
    await expect(findKnowledgeDocument(
        async () => ({ found: true, documentId: 'invalid id' }),
        query
    )).rejects.toThrow('Search 返回了非法 documentId');
});