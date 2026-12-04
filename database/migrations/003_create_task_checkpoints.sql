
CREATE TABLE public.task_checkpoints (

    -- 所属任务，一个任务对应一个 Checkpoint
    task_id TEXT NOT NULL,

    -- 已完成文档数量
    completed_items INTEGER NOT NULL DEFAULT 0,

    -- 下一个需要处理的文档
    -- NULL 表示全部完成
    next_item_id TEXT,

    -- Checkpoint 版本号
    checkpoint_version BIGINT NOT NULL DEFAULT 1,

    -- 最近保存时间
    saved_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,


    -- 主键：一个任务只能有一个当前 Checkpoint
    CONSTRAINT task_checkpoints_pkey
        PRIMARY KEY (task_id),


    -- 外键关联任务
    CONSTRAINT task_checkpoints_task_id_fkey
        FOREIGN KEY (task_id)
        REFERENCES public.tasks(task_id)
        ON DELETE CASCADE,


    -- 已完成数量不能为负数
    CONSTRAINT task_checkpoints_completed_items_check
        CHECK (completed_items >= 0),


    -- next_item_id 如果存在，必须是非空字符串
    CONSTRAINT task_checkpoints_next_item_id_check
        CHECK (
            next_item_id IS NULL
            OR LENGTH(BTRIM(next_item_id)) > 0
        ),


    -- 版本号必须是 JavaScript 安全整数范围内的正整数
    CONSTRAINT task_checkpoints_version_check
        CHECK (
            checkpoint_version >= 1
            AND checkpoint_version <= 9007199254740991
        )

);
