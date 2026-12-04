
CREATE TABLE public.task_item_results (

    task_id TEXT NOT NULL,

    item_id TEXT NOT NULL,

    result TEXT NOT NULL,

    status TEXT NOT NULL,

    produced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- 复合主键
    CONSTRAINT task_item_results_pkey
        PRIMARY KEY (task_id, item_id),

    -- 外键关联 tasks
    CONSTRAINT task_item_results_task_id_fkey
        FOREIGN KEY (task_id)
        REFERENCES public.tasks(task_id)
        ON DELETE CASCADE,

    -- item_id 非空字符串
    CONSTRAINT task_item_results_item_id_check
        CHECK (LENGTH(BTRIM(item_id)) > 0),

    -- 状态限制
    CONSTRAINT task_item_results_status_check
        CHECK (
            status IN (
                'completed',
                'failed'
            )
        )
);
