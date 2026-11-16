-- sql/m9-units-usage.sql
-- ---------------------------------------------------------------------------
-- M9 · 一次迁移：41 单元地基 + 43 用量台账
--
-- 为什么合并：41 与 43 都要 ALTER ledger，而 ledger 是只追加账本
--   （m0:108 有 ledger_no_update / ledger_no_delete 两个触发器）。
--   分两批 = 两次锁表、两次备份、两次上线窗口，中间还会留下
--   「有 unit_id 但无成本快照」的对不上版本。见 docs/weave/44 §二。
--
-- 原则：**只增不改**。不重建任何表，不删任何列，不改任何 CHECK。
-- 回填逻辑在 scripts/migrate-m9.mjs（幂等，默认 dry-run）。
-- ---------------------------------------------------------------------------

-- ── 41 · 单元树 ──────────────────────────────────────────────────────────
-- 单元不是数据边界：org_id 指向 tenants.name，无 engine_org_id 列。
CREATE TABLE IF NOT EXISTS org_units (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  parent_id  TEXT,
  path       TEXT NOT NULL,
  depth      INTEGER NOT NULL DEFAULT 1,
  name       TEXT NOT NULL,
  unit_type  TEXT NOT NULL DEFAULT 'dept'
             CHECK (unit_type IN ('root','dept','squad','seat')),
  isolation  TEXT NOT NULL DEFAULT 'closed'
             CHECK (isolation IN ('shared','closed')),
  member_visible INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unit_path ON org_units(org_id, path);
CREATE INDEX IF NOT EXISTS idx_unit_parent ON org_units(org_id, parent_id);

-- 主单元唯一（归属唯一），但可属于多个单元（范围可多）：36 R1。
CREATE TABLE IF NOT EXISTS unit_members (
  org_id     TEXT NOT NULL,
  unit_id    TEXT NOT NULL REFERENCES org_units(id),
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('lead','member')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  joined_at  TEXT NOT NULL,
  PRIMARY KEY (unit_id, user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unit_primary
  ON unit_members(org_id, user_id) WHERE is_primary = 1;
CREATE INDEX IF NOT EXISTS idx_unit_members_user ON unit_members(org_id, user_id);

-- ── 43 · 按模型的采购成本价（USD / 百万 token，五维） ──────────────────────
-- 单价是客观事实：种子由 scripts/migrate-m9.mjs 按官方公开价插入，带来源与生效日。
-- 上游自己就是峰谷计价（DeepSeek 官方：闲时 = 峰时一半），所以 phase 是**成本侧**维度，
-- 与积分侧的峰谷折扣是两回事（见 42 §六 判定一）。
-- 没有有效单价时 P2 必须把 cost_usd 写 NULL，绝不猜、绝不按 0 记。
CREATE TABLE IF NOT EXISTS model_prices (
  id                       TEXT PRIMARY KEY,
  provider                 TEXT NOT NULL,
  pattern                  TEXT NOT NULL,
  display_name             TEXT NOT NULL,
  phase                    TEXT NOT NULL DEFAULT 'peak'
                           CHECK (phase IN ('peak','offpeak')),
  input_usd_per_m          REAL NOT NULL,
  output_usd_per_m         REAL NOT NULL,
  cache_read_usd_per_m     REAL NOT NULL DEFAULT 0,
  cache_write_usd_per_m    REAL NOT NULL DEFAULT 0,
  reasoning_usd_per_m      REAL NOT NULL DEFAULT 0,
  is_fallback              INTEGER NOT NULL DEFAULT 0,
  source                   TEXT NOT NULL,       -- 价格出处（URL / 合同号）
  effective_from           TEXT NOT NULL,
  version                  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mp_match
  ON model_prices(provider, pattern, phase, version);

-- ── ledger：只追加账本，只加列（历史行一律留 NULL，禁止 UPDATE 回填） ──────
-- 41：主单元快照
ALTER TABLE ledger ADD COLUMN unit_id TEXT;
-- 43：成本与价目快照（改价不追溯，客户对账能复算）
ALTER TABLE ledger ADD COLUMN cost_usd REAL;
ALTER TABLE ledger ADD COLUMN price_version INTEGER;
ALTER TABLE ledger ADD COLUMN price_snapshot TEXT;
-- 41 §3.2：结算按单元聚合要用到（U8 的 unassigned 桶、U9 的恒等式）。17:06 补齐，之前漏了。
CREATE INDEX IF NOT EXISTS idx_led_unit ON ledger(org_id, unit_id, created_at);

-- ── model_calls：计量事实补齐五维 token + 成本快照 ────────────────────────
ALTER TABLE model_calls ADD COLUMN cached_input_tokens  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_calls ADD COLUMN cache_creation_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_calls ADD COLUMN reasoning_tokens      INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_calls ADD COLUMN cost_usd              REAL;
ALTER TABLE model_calls ADD COLUMN price_version         INTEGER;
ALTER TABLE model_calls ADD COLUMN price_snapshot        TEXT;

-- 「user × model × 时间」是"查得清"的物理前提（43 G4）
CREATE INDEX IF NOT EXISTS idx_mc_user_model ON model_calls(org_id, charged_to, model, created_at);
