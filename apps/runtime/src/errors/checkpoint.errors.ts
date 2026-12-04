
/**
 * Checkpoint Domain Errors
 */

// =====================================================
// 1. Invalid Checkpoint
// =====================================================

export class InvalidTaskCheckpointError extends Error {

    constructor(message: string) {

        super(message);

        this.name = 'InvalidTaskCheckpointError';
    }
}


// =====================================================
// 2. Checkpoint Already Exists
// =====================================================

export class TaskCheckpointAlreadyExistsError extends Error {

    constructor(taskId: string) {

        super(`Checkpoint already exists: ${taskId}`);

        this.name = 'TaskCheckpointAlreadyExistsError';
    }
}


// =====================================================
// 3. Task Not Found
// =====================================================

export class CheckpointTaskNotFoundError extends Error {

    constructor(taskId: string) {

        super(`Task not found: ${taskId}`);

        this.name = 'CheckpointTaskNotFoundError';
    }
}


// =====================================================
// 4. Checkpoint Not Found
// =====================================================

export class TaskCheckpointNotFoundError extends Error {

    constructor(taskId: string) {

        super(`Checkpoint not found: ${taskId}`);

        this.name = 'TaskCheckpointNotFoundError';
    }
}


// =====================================================
// 5. Version Conflict
// =====================================================

export class CheckpointVersionConflictError extends Error {

    constructor(
        taskId: string,
        expectedVersion: number,
        currentVersion: number
    ) {

        super(
            `Checkpoint version conflict: ${taskId}, ` +
            `expected V${expectedVersion}, ` +
            `current V${currentVersion}`
        );

        this.name = 'CheckpointVersionConflictError';
    }
}


// =====================================================
// 6. Progress Regression
// =====================================================

export class CheckpointProgressRegressionError extends Error {

    constructor(
        currentCompletedItems: number,
        requestedCompletedItems: number
    ) {

        super(
            `Checkpoint progress cannot regress: ` +
            `current ${currentCompletedItems}, ` +
            `requested ${requestedCompletedItems}`
        );

        this.name = 'CheckpointProgressRegressionError';
    }
}


// =====================================================
// 7. Version Exhausted
// =====================================================

export class CheckpointVersionExhaustedError extends Error {

    constructor(taskId: string) {

        super(
            `Checkpoint version reached maximum safe integer: ${taskId}`
        );

        this.name = 'CheckpointVersionExhaustedError';
    }
}
