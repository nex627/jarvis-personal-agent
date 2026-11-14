-- ============================================================
-- M8 迁移：1a 后端骨架（纯新增，不动任何既有表的 CHECK / 数据）
--
-- 依据：docs/weave/28-开发实施契约.md；决策来自 19 号台账（20 条已拍完）。
--   capabilities        ← 13 §5 能力登记表
--   services            ← 15 §3.1 可被引用的服务
--   app_service_bindings← 15 §3.2 服务端钉死 tenant_value
--   agent_bindings      ← 23 §8.1 共享智能体 1 实例 + N 绑定（S9 分表）
--   action_proposals    ← P20 主动式 observe 默认档
--   app_reviews         ← P3 分级审核留痕
--   补列                ← P8 责任留痕 / P16 派生即冻结 / P10 默认分身指针注释
--
-- ⚠️ 不含 resources.visibility 补 'platform' 与 apps.status 状态机：
--    SQLite 的 CHECK 不能 ALTER，重建表属破坏性迁移，
--    由 scripts/migrate-m8.mjs（默认 dry-run）单独处理。
--
-- 启动期由 base-server/weave.mjs::ensureWeaveSchema() 等价执行，
-- 必须排在 ensureEmbedSchema() 之后（app_service_bindings 引用 apps.id）。
-- ============================================================

-- ---------- 1. capabilities：能力登记表 ----------
-- 1:1 挂在 agent_profiles.id 或 resources.id 上。
-- available=0 是硬过滤条件；does_not 只进 prompt，不参与硬过滤（13 §7）。
-- tags 沿用 TEAM_ROLES 的 18 岗位词表，不另编一份。
CREATE TABLE IF NOT EXISTS capabilities (
  subject_id   TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('agent', 'tool')),
  tags         TEXT NOT NULL DEFAULT '[]',
  does         TEXT,
  does_not     TEXT,
  input_schema TEXT,
  scope        TEXT NOT NULL DEFAULT 'owner'
               CHECK (scope IN ('owner', 'org', 'platform')),
  available    INTEGER NOT NULL DEFAULT 1,
  cost_hint    REAL NOT NULL DEFAULT 0,
  org_id       TEXT,
  owner_id     TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (subject_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_cap_org_avail ON capabilities(org_id, available);
CREATE INDEX IF NOT EXISTS idx_cap_scope     ON capabilities(scope, available);

-- ---------- 2. services：可被引用的服务 ----------
-- org_id IS NULL 表示平台级共享实例（Odoo / happyclaw 那种）。
-- endpoint / credential_ref / tenant_key 对组织视图一律不返回（P5）。
CREATE TABLE IF NOT EXISTS services (
  id             TEXT PRIMARY KEY,
  org_id         TEXT,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'shared'
                 CHECK (kind IN ('sidecar', 'shared', 'dedicated', 'external')),
  endpoint       TEXT,
  tenant_key     TEXT,
  credential_ref TEXT,
  visibility     TEXT NOT NULL DEFAULT 'org'
                 CHECK (visibility IN ('platform', 'org', 'app_list')),
  health         TEXT NOT NULL DEFAULT 'unknown'
                 CHECK (health IN ('unknown', 'healthy', 'degraded', 'down')),
  status         TEXT NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active', 'suspended')),
  owner_by       TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_svc_org ON services(org_id, status);

-- ---------- 3. app_service_bindings ----------
-- tenant_value 是服务端钉死的隔离值，绝不接受调用方传 db/company_id/tenant。
-- 默认 pending_review：未审核的绑定不可调用（15 §6 验收第 7 条）。
CREATE TABLE IF NOT EXISTS app_service_bindings (
  id           TEXT PRIMARY KEY,
  app_id       TEXT NOT NULL,
  service_id   TEXT NOT NULL REFERENCES services(id),
  tenant_value TEXT,
  scopes       TEXT NOT NULL DEFAULT '[]',
  quota        TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'pending_review'
               CHECK (status IN ('pending_review', 'active', 'revoked')),
  granted_by   TEXT,
  granted_at   TEXT,
  created_at   TEXT NOT NULL,
  UNIQUE (app_id, service_id)
);
CREATE INDEX IF NOT EXISTS idx_asb_app ON app_service_bindings(app_id, status);

-- ---------- 4. agent_bindings：共享智能体的使用者绑定 ----------
-- P14 两级隔离键：tenant_value 至少含 org_id，坐席级数据再加 user_id。
-- P21：通用智能体私有记忆不进本表，按 user_id 隔离。
CREATE TABLE IF NOT EXISTS agent_bindings (
  id                TEXT PRIMARY KEY,
  agent_resource_id TEXT NOT NULL,
  subject_type      TEXT NOT NULL CHECK (subject_type IN ('user', 'org')),
  subject_id        TEXT NOT NULL,
  tenant_value      TEXT,
  credential_ref    TEXT,
  quota             TEXT NOT NULL DEFAULT '{}',
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended', 'revoked')),
  granted_by        TEXT,
  granted_at        TEXT,
  created_at        TEXT NOT NULL,
  UNIQUE (agent_resource_id, subject_type, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_ab_subject ON agent_bindings(subject_type, subject_id, status);

-- ---------- 5. action_proposals：主动式 observe ----------
-- observe 档只落库、不执行；cross_org 永远 observe 起步 + 人工确认。
-- risk_class 由 action_type 服务端推导，不接受客户端传入。
CREATE TABLE IF NOT EXISTS action_proposals (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('read_only', 'write', 'cross_org')),
  risk_class  TEXT NOT NULL CHECK (risk_class IN ('low', 'medium', 'high')),
  title       TEXT NOT NULL,
  payload     TEXT NOT NULL DEFAULT '{}',
  mode        TEXT NOT NULL DEFAULT 'observe'
              CHECK (mode IN ('observe', 'auto')),
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'executed')),
  decided_by  TEXT,
  decided_at  TEXT,
  decided_note TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ap_org_status ON action_proposals(org_id, status, created_at);

-- ---------- 6. app_reviews：分级审核留痕 ----------
-- P3：visibility='org' 免审直接 active；'platform' 强制过平台审核。
CREATE TABLE IF NOT EXISTS app_reviews (
  id          TEXT PRIMARY KEY,
  app_id      TEXT NOT NULL,
  org_id      TEXT NOT NULL,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  decision    TEXT NOT NULL CHECK (decision IN ('submit', 'approve', 'reject', 'auto_approved')),
  note        TEXT,
  actor       TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_app ON app_reviews(app_id, created_at);

-- ---------- 7. 补列（幂等，由 ensureColumn 执行） ----------
-- tasks：P8 责任不转移 —— 按环节回放「谁接的、谁交的」
--   ALTER TABLE tasks ADD COLUMN accepted_by  TEXT;
--   ALTER TABLE tasks ADD COLUMN delivered_by TEXT;
-- agent_profiles：P16 派生即冻结，记来源之后两边独立演进
--   ALTER TABLE agent_profiles ADD COLUMN derived_from TEXT;
--   ALTER TABLE agent_profiles ADD COLUMN is_default   INTEGER DEFAULT 0;
--   ALTER TABLE agent_profiles ADD COLUMN visibility   TEXT DEFAULT 'private';
-- accounts：P10 分身 1:N —— avatar_resource_id 降为「默认分身指针」，
--           真正的分身清单在 resources(type='avatar')，此列不再承担唯一性。
