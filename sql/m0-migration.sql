-- ============================================================
-- M0 迁移：只加列、只建表，不删不改（架构与迁移设计.md §10）
-- 执行前提：目标库已有五表 + agent_profiles；执行前必须全量备份
-- 本文件由 scripts/verify-mock.mjs 在本地 mock 库上验证过语法与触发器
-- ★ 本地 DEV 验证 ≠ 线上可执行：真实 schema 待 PROBE-02/03 校准
-- ============================================================

-- ---------- 1. 现有表加列（线上无感） ----------
ALTER TABLE tenants  ADD COLUMN settings TEXT;              -- JSON
ALTER TABLE tenants  ADD COLUMN owner_id TEXT;
ALTER TABLE accounts ADD COLUMN user_id TEXT;               -- 稳定主键，不用 username
ALTER TABLE accounts ADD COLUMN avatar_resource_id TEXT;    -- 注册后自动分配的分身
ALTER TABLE accounts ADD COLUMN team_id TEXT;
ALTER TABLE accounts ADD COLUMN register_status TEXT DEFAULT 'active';
ALTER TABLE accounts ADD COLUMN joined_at TEXT;

ALTER TABLE agent_profiles ADD COLUMN resource_id TEXT;     -- = resources.id，取旧 profile_id
ALTER TABLE agent_profiles ADD COLUMN owner_id TEXT;
ALTER TABLE agent_profiles ADD COLUMN product_id TEXT;
ALTER TABLE agent_profiles ADD COLUMN kind TEXT DEFAULT 'service';  -- avatar | service

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_uid ON accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_profiles_owner ON agent_profiles(owner_id, product_id);

-- ---------- 2. resources：统一注册表 ----------
-- 产品 / 智能体 / 分身 / 工具 / 知识库都是一行；产品是容器
CREATE TABLE IF NOT EXISTS resources (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,             -- = tenants.name，硬隔离边界
  type         TEXT NOT NULL CHECK (type IN ('product','agent','avatar','tool','kb')),
  product_id   TEXT REFERENCES resources(id),
  owner_id     TEXT,
  name         TEXT NOT NULL,
  summary      TEXT,
  endpoint     TEXT,
  visibility   TEXT NOT NULL DEFAULT 'team'
               CHECK (visibility IN ('private','shared','team','org')),
  shared_with  TEXT,
  price        REAL NOT NULL DEFAULT 0,   -- 单价，不是余额
  origin       TEXT NOT NULL DEFAULT 'internal'
               CHECK (origin IN ('internal','partner','public')),
  status       TEXT NOT NULL DEFAULT 'active'
               CHECK (status IN ('draft','active','suspended')),
  health_at    TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_res_org_type ON resources(org_id, type);
CREATE INDEX IF NOT EXISTS idx_res_owner    ON resources(owner_id);
CREATE INDEX IF NOT EXISTS idx_res_product  ON resources(product_id);

-- ---------- 3. tools：工具详情 ----------
CREATE TABLE IF NOT EXISTS tools (
  resource_id   TEXT PRIMARY KEY REFERENCES resources(id),
  entry         TEXT NOT NULL,
  params_schema TEXT,
  timeout_ms    INTEGER DEFAULT 30000,
  runtime       TEXT DEFAULT 'mcp',
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

-- ---------- 4. tasks：任务与待办 ----------
-- waiting_human 是人工节点的统一表达：编排在产品侧，底座只认这个状态
CREATE TABLE IF NOT EXISTS tasks (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  title        TEXT NOT NULL,
  type         TEXT NOT NULL DEFAULT 'generic',
  requester    TEXT NOT NULL,
  assignee     TEXT NOT NULL,
  avatar_id    TEXT,
  status       TEXT NOT NULL DEFAULT 'open'
               CHECK (status IN ('open','doing','waiting_human','done','rejected')),
  deadline     TEXT,
  result_ref   TEXT,
  order_ref    TEXT,                      -- 涉钱指向 Odoo 采购单，本表不自持
  root_ref_id  TEXT,
  flow_ref     TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_avatar ON tasks(avatar_id, status);
CREATE INDEX IF NOT EXISTS idx_task_asg    ON tasks(assignee, status);

-- ---------- 5. ledger：只追加 ----------
CREATE TABLE IF NOT EXISTS ledger (
  id             TEXT PRIMARY KEY,
  ref_id         TEXT NOT NULL UNIQUE,    -- 幂等键，至少 30 天
  root_ref_id    TEXT,
  parent_ref_id  TEXT,
  org_id         TEXT NOT NULL,
  charged_to     TEXT NOT NULL,           -- 底座从会话解出，不接受产品传
  consumed_by    TEXT NOT NULL REFERENCES resources(id),
  product_id     TEXT NOT NULL,
  amount         REAL NOT NULL,           -- 可为负：冲正/退费
  unit           TEXT NOT NULL DEFAULT 'call',
  qty            REAL NOT NULL DEFAULT 1,
  kind           TEXT NOT NULL DEFAULT 'usage'
                 CHECK (kind IN ('usage','adjust','refund','grant','shadow')),
  note           TEXT,
  created_at     TEXT NOT NULL            -- 统一 UTC
);
CREATE INDEX IF NOT EXISTS idx_led_charged ON ledger(charged_to, created_at);
CREATE INDEX IF NOT EXISTS idx_led_product ON ledger(product_id, created_at);
CREATE INDEX IF NOT EXISTS idx_led_root    ON ledger(root_ref_id);
CREATE INDEX IF NOT EXISTS idx_led_org     ON ledger(org_id, created_at);

-- L1 硬约束：账本只追加，UPDATE / DELETE 由数据库直接拒绝
CREATE TRIGGER IF NOT EXISTS ledger_no_update
BEFORE UPDATE ON ledger
BEGIN
  SELECT RAISE(ABORT, 'ledger is append-only: use a negative adjustment row');
END;

CREATE TRIGGER IF NOT EXISTS ledger_no_delete
BEFORE DELETE ON ledger
BEGIN
  SELECT RAISE(ABORT, 'ledger is append-only: deletion is forbidden');
END;
