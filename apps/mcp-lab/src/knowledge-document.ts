export interface KnowledgeSearchQuery {
    path: string;
    name: string;
}

export interface KnowledgeSearchResult {
    found: boolean;
    documentId: string;
}

export type SearchKnowledge = (
    query: KnowledgeSearchQuery
) => Promise<KnowledgeSearchResult>;

export async function findKnowledgeDocument(
    search: SearchKnowledge,
    query: KnowledgeSearchQuery
): Promise<string> {
    const result = await search(query);

    if (!result.found) {
        throw new Error('未找到目标文档');
    }

    if (!/^[A-Za-z0-9_-]+$/.test(result.documentId)) {
        throw new Error('Search 返回了非法 documentId');
    }

    return result.documentId;
}