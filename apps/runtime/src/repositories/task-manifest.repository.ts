
/**
 * Task Manifest Repository Contract
 *
 * 定义任务输入清单的数据访问契约。
 */

import type {
    TaskManifestItem,
    CreateTaskManifestInput
} from '../domain/task-manifest.js';


export interface TaskManifestRepository {

    /**
     * 为任务创建完整文档清单。
     *
     * 文档顺序必须与输入 itemIds 保持一致。
     *
     * 不允许重复创建。
     */
    createForTask(
        input: CreateTaskManifestInput
    ): Promise<TaskManifestItem[]>;


    /**
     * 按照原始顺序查询任务的全部文档。
     */
    listByTask(
        taskId: string
    ): Promise<TaskManifestItem[]>;

}
