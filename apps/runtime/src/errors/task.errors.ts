
/**
 * Task 业务异常
 */

// =====================================================
// 1. 任务已经存在
// =====================================================

export class TaskAlreadyExistsError extends Error {

    constructor(taskId: string) {

        super(`Task already exists: ${taskId}`);

        this.name = 'TaskAlreadyExistsError';
    }
}


// =====================================================
// 2. 输入参数不合法
// =====================================================

export class InvalidTaskInputError extends Error {

    constructor(message: string) {

        super(message);

        this.name = 'InvalidTaskInputError';
    }
}


// =====================================================
// 3. 任务进度倒退
// =====================================================

export class TaskProgressRegressionError extends Error {

    constructor(
        taskId: string,
        current: number,
        requested: number
    ) {

        super(
            `Task ${taskId} progress cannot decrease: ${current} -> ${requested}`
        );

        this.name = 'TaskProgressRegressionError';
    }
}


// =====================================================
// 4. 任务状态不合法
// =====================================================

export class InvalidTaskStateError extends Error {

    constructor(message: string) {

        super(message);

        this.name = 'InvalidTaskStateError';
    }
}
