
-- =====================================================
-- Migration 005
-- Add Task Lease and Fencing Token
-- =====================================================

-- 1. 增加 Lease 字段

ALTER TABLE public.tasks

ADD COLUMN lease_owner TEXT,

ADD COLUMN lease_expires_at TIMESTAMPTZ,

ADD COLUMN fencing_token BIGINT NOT NULL DEFAULT 0;


-- 2. Lease Owner 校验

ALTER TABLE public.tasks

ADD CONSTRAINT tasks_lease_state_check

CHECK (
    (
        lease_owner IS NULL
        AND lease_expires_at IS NULL
    )
    OR
    (
        lease_owner IS NOT NULL
        AND LENGTH(BTRIM(lease_owner)) > 0
        AND lease_expires_at IS NOT NULL
    )
);


-- 3. Fencing Token 范围校验

ALTER TABLE public.tasks

ADD CONSTRAINT tasks_fencing_token_check

CHECK (
    fencing_token >= 0
    AND fencing_token <= 9007199254740991
);


-- 4. 创建 Lease 到期时间索引

CREATE INDEX tasks_lease_expires_at_idx

ON public.tasks (lease_expires_at)

WHERE lease_expires_at IS NOT NULL;


-- 5. 添加字段注释

COMMENT ON COLUMN public.tasks.lease_owner
IS '当前任务租约持有者 Runtime ID';

COMMENT ON COLUMN public.tasks.lease_expires_at
IS '当前任务租约到期时间';

COMMENT ON COLUMN public.tasks.fencing_token
IS '单调递增的任务执行权版本号';
