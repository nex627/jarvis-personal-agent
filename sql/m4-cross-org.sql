-- ============================================================
-- M4 跨组织派活（只增不改 M0/M1/M2/M3）
--
-- 目标：让 A 组织把一张任务单派给 B 组织，B 承接并回填结果，
--      A 在自己的任务列表里看到状态变化。
--
-- 设计（关键）：
--   一条任务两列归属 ——
--     org_id           仍是「派发方」，数据归属不变。所有既有的
--                      WHERE org_id = ? 查询语义与隔离强度零变化。
--     assignee_org_id  「承接方」，NULL 表示组织内任务（旧数据全是 NULL）。
--   跨组织读取只允许发生在 assignee_org_id 这一个维度上，且只经由
--   /admin/v1/tasks/inbound 那组新端点。既有端点一行不改。
--
--   身份映射：引擎的 org id 形如 org_1794627191210_ca7c8f61，不能直接当
--   租户名用。此前把它当 tenant 传，会在底座凭空建出没有归档记录的孤儿
--   租户（accounts 有、tenants 没有），导致「组织管理」统计与列表对不上。
--   这里补一列 engine_org_id 做反查，兑换会话时先映射再鉴权。
-- ============================================================

-- ---------- 1. 租户 ↔ 引擎组织映射 ----------
ALTER TABLE tenants ADD COLUMN engine_org_id TEXT;

-- 一个引擎组织最多映射一个底座租户；NULL 不参与唯一约束
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_engine_org
  ON tenants(engine_org_id) WHERE engine_org_id IS NOT NULL;

-- ---------- 2. 任务承接方 ----------
ALTER TABLE tasks ADD COLUMN assignee_org_id TEXT;   -- 承接方组织；NULL = 组织内任务
ALTER TABLE tasks ADD COLUMN accepted_at     TEXT;   -- 承接时间（谁接的落在 result_note 前的审计里）
ALTER TABLE tasks ADD COLUMN result_note     TEXT;   -- 承接方回填的交付说明
ALTER TABLE tasks ADD COLUMN dispatched_at   TEXT;   -- 派单时间（区别于 created_at，便于看对方响应时长）

CREATE INDEX IF NOT EXISTS idx_task_asg_org
  ON tasks(assignee_org_id, status);
