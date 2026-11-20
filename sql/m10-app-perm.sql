-- m10 · 通用应用权限（运行时状态）（docs/weave/66 号 §六 / §十四 · 69 号 W3 主体）
--
-- 四张表，全部是「谁被授予了什么」的**运行时状态**；策略本身不入库（它是应用产物，
-- 跟配方同级，放 recipes/<app>.policy.json）。
--
-- 与 m10a 的分工：
--   m10a = odoo_user_map（主体映射，权限的**前置数据**，已独立落地）
--   m10  = 授予 / 范围覆盖 / 团队 / 策略版本（本文件）
--
-- 三条设计取舍（写在这里，避免后人"顺手优化"掉）：
--   1. app_members 的 UNIQUE 是 (org, app, user, role) —— 一人可多角色，caps 取并集（R-P4）。
--      若改成 (org, app, user) 唯一，就变成"一人一角色"，CRM 里"销售兼经理"就表达不了。
--   2. app_scope_overrides 带 reason 且 NOT NULL —— all 档能看全组织数据，
--      必须留下"谁批的、为什么"，否则事后无法回答"他为什么能看全公司"。
--   3. app_member_teams 用 team_ref TEXT（'crm.team:1'）而不是 INTEGER —— 
--      团队来源随应用不同（D1），字符串让引擎只认引用、不认厂商表名。
--
-- 只增不改：IF NOT EXISTS，可重复执行（执行器另有 checksum 保证不重跑）。

-- 授予：人 × 应用 × 角色
CREATE TABLE IF NOT EXISTS app_members (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  app_key     TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  role_key    TEXT NOT NULL,
  granted_by  TEXT NOT NULL,
  granted_at  TEXT NOT NULL,
  UNIQUE (org_id, app_key, user_id, role_key)
);

-- 按人查"我在这个应用里有哪些角色"（每次鉴权都走这条，必须快）
CREATE INDEX IF NOT EXISTS idx_app_members_user ON app_members(org_id, app_key, user_id);
-- 授予页按应用列全体成员
CREATE INDEX IF NOT EXISTS idx_app_members_app  ON app_members(org_id, app_key);

-- 范围覆盖：把 all 从"可被授予"变成"已授予"，必须留理由（R-P3）
CREATE TABLE IF NOT EXISTS app_scope_overrides (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  app_key     TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  scope       TEXT NOT NULL CHECK (scope IN ('all')),  -- 首版只允许 all；team/self 由角色决定
  reason      TEXT NOT NULL,
  granted_by  TEXT NOT NULL,
  granted_at  TEXT NOT NULL,
  UNIQUE (org_id, app_key, user_id)
);

-- 团队归属（team 档用）
CREATE TABLE IF NOT EXISTS app_member_teams (
  org_id      TEXT NOT NULL,
  app_key     TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  team_ref    TEXT NOT NULL,        -- 'crm.team:1'
  PRIMARY KEY (org_id, app_key, user_id, team_ref)
);

-- 策略版本（审计用）：只记变化，不记每次启动（§14.7）
CREATE TABLE IF NOT EXISTS app_policy_versions (
  id          TEXT PRIMARY KEY,
  app_key     TEXT NOT NULL,
  version     INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  actor       TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_policy_versions_app ON app_policy_versions(app_key, created_at);
