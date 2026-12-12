
/**
 * Result Repository Errors
 */

// =====================================================
// 1. 结果记录重复
// =====================================================

export class TaskItemResultAlreadyExistsError extends Error {

    constructor(
        taskId: string,
        itemId: string
    ) {
        super(
            `Task item result already exists: ${taskId}/${itemId}`
        );

        this.name = 'TaskItemResultAlreadyExistsError';
    }
}


// =====================================================
// 2. 关联任务不存在
// =====================================================

export class ResultTaskNotFoundError extends Error {

    constructor(taskId: string) {

        super(`Task not found: ${taskId}`);

        this.name = 'ResultTaskNotFoundError';
    }
}


// =====================================================
// 3. 结果数据不合法
// =====================================================

export class InvalidTaskItemResultError extends Error {

    constructor(message: string) {

        super(message);

        this.name = 'InvalidTaskItemResultError';
    }
}

// =====================================================
// 4. 已完成结果不允许覆盖
// =====================================================

export class TaskItemResultAlreadyCompletedError
extends Error {

    constructor(
        taskId: string,
        itemId: string
    ) {

        super(
            `Task item result is already completed: ${taskId}/${itemId}`
        );

        this.name = 'TaskItemResultAlreadyCompletedError';
    }
}
