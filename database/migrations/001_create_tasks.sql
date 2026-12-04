
CREATE TABLE tasks (
    task_id TEXT PRIMARY KEY,

    status TEXT NOT NULL DEFAULT 'pending',

    completed_items INTEGER NOT NULL DEFAULT 0,

    current_item_id TEXT,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- 任务 ID 不允许为空
    CONSTRAINT tasks_task_id_check
        CHECK (LENGTH(BTRIM(task_id)) > 0),

    -- 限制任务状态
    CONSTRAINT tasks_status_check
        CHECK (
            status IN (
                'pending',
                'running',
                'failed',
                'completed'
            )
        ),

    -- 完成数量不能为负数
    CONSTRAINT tasks_completed_items_check
        CHECK (completed_items >= 0),

    -- 已完成任务不能存在当前处理文档
    CONSTRAINT tasks_completed_item_check
        CHECK (
            status <> 'completed'
            OR current_item_id IS NULL
        ),

    -- 运行中的任务必须有当前处理文档
    CONSTRAINT tasks_running_item_check
        CHECK (
            status <> 'running'
            OR current_item_id IS NOT NULL
        )
);
