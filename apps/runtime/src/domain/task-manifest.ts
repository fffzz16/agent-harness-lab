
/**
 * Task Manifest Domain
 *
 * 描述任务最初提交的文档清单。
 */

export interface TaskManifestItem {

    taskId: string;

    itemId: string;

    itemOrder: number;
}


export interface CreateTaskManifestInput {

    taskId: string;

    itemIds: readonly string[];
}
