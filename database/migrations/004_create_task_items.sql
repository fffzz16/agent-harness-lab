
CREATE TABLE public.task_items (

    -- 所属任务
    task_id TEXT NOT NULL,

    -- 文档唯一标识
    item_id TEXT NOT NULL,

    -- 原始文档顺序，从 0 开始
    item_order INTEGER NOT NULL,

    -- 创建时间
    created_at TIMESTAMPTZ NOT NULL
        DEFAULT CURRENT_TIMESTAMP,


    -- 同一个任务中，文档 ID 不能重复
    CONSTRAINT task_items_pkey
        PRIMARY KEY (task_id, item_id),


    -- 关联任务
    CONSTRAINT task_items_task_id_fkey
        FOREIGN KEY (task_id)
        REFERENCES public.tasks(task_id)
        ON DELETE CASCADE,


    -- 同一个任务中，顺序不能重复
    CONSTRAINT task_items_order_unique
        UNIQUE (task_id, item_order),


    -- 文档 ID 不能为空
    CONSTRAINT task_items_item_id_check
        CHECK (LENGTH(BTRIM(item_id)) > 0),


    -- 文档顺序不能为负数
    CONSTRAINT task_items_order_check
        CHECK (item_order >= 0)

);
