
import type {
    Task,
    CreateTaskInput,
    UpdateTaskInput
} from '../domain/task.js';

import type {
    TaskRepository
} from '../repositories/task.repository.js';


/**
 * Fake Task Repository
 *
 * 用于 Service 单元测试。
 * 使用内存数组模拟数据库行为。
 */

export class FakeTaskRepository implements TaskRepository {

    private tasks: Task[] = [];


    // 创建任务
    async create(
        input: CreateTaskInput
    ): Promise<Task> {

        const exists = this.tasks.some(
            task => task.taskId === input.taskId
        );

        if (exists) {
            throw new Error('Task already exists');
        }

        const task: Task = {

            taskId: input.taskId,

            status: 'pending',

            completedItems: 0,

            currentItemId: input.currentItemId,

            updatedAt: new Date().toISOString()
        };

        this.tasks.push(task);

        return { ...task };
    }


    // 查询任务
    async findById(
        taskId: string
    ): Promise<Task | null> {

        const task = this.tasks.find(
            item => item.taskId === taskId
        );

        return task ? { ...task } : null;
    }


    // 更新任务
    async update(
        input: UpdateTaskInput
    ): Promise<Task | null> {

        const index = this.tasks.findIndex(
            task => task.taskId === input.taskId
        );

        if (index === -1) {
            return null;
        }

        const currentTask = this.tasks[index];

        const updatedTask: Task = {

            ...currentTask,

            ...input,

            updatedAt: new Date().toISOString()
        };

        this.tasks[index] = updatedTask;

        return { ...updatedTask };
    }

    // 查询并锁定任务
    async findByIdForUpdate(
        taskId: string
    ): Promise<Task | null> {

        // Fake Repository 不连接真实数据库，
        // 因此直接复用查询逻辑，不模拟 PostgreSQL 行锁。

        return this.findById(taskId);
    }

    // 删除任务
    async delete(
        taskId: string
    ): Promise<boolean> {

        const index = this.tasks.findIndex(
            task => task.taskId === taskId
        );

        if (index === -1) {
            return false;
        }

        this.tasks.splice(index, 1);

        return true;
    }
}
