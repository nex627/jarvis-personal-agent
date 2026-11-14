-- ============================================================
-- 仅本地 DEV 使用：造一份空壳 mock 库
-- ★ 绝不用于生产、绝不回灌服务器（强制规范总纲 N1 例外二）
-- ★ 下表结构按 2026-11-11 实测记录「推断」重建，不是线上真实 schema。
--   真实结构待 probe-current-state.sh PROBE-02 / 03 回来后校准。
-- 由 scripts/verify-mock.mjs 执行。
-- ============================================================

PRAGMA foreign_keys = ON;

-- 现有五表（最小占位，字段按已知记录）
CREATE TABLE IF NOT EXISTS tenants (
  name          TEXT PRIMARY KEY,
  display_name  TEXT,
  status        TEXT DEFAULT 'active',
  created_at    TEXT
);

CREATE TABLE IF NOT EXISTS features (
  tenant  TEXT NOT NULL,
  key     TEXT NOT NULL,
  enabled INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS permissions (
  tenant             TEXT PRIMARY KEY,
  allowed_groups     TEXT,
  member_isolation   INTEGER DEFAULT 0,
  exclusive_agents   TEXT,
  erp_db_name        TEXT,
  engine_base        TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  tenant     TEXT NOT NULL,
  username   TEXT NOT NULL,
  pw_hash    TEXT,
  role       TEXT DEFAULT 'member',
  is_active  INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS admins (
  username  TEXT PRIMARY KEY,
  pw_hash   TEXT
);

-- agent_profiles 真实字段未知（PROBE-03 待核实），这里只建占位最小集
CREATE TABLE IF NOT EXISTS agent_profiles (
  id     TEXT PRIMARY KEY,
  name   TEXT,
  prompt TEXT
);

-- 演示数据：一个组织、三个人。纯假数据。
INSERT OR IGNORE INTO tenants (name, display_name, status, created_at)
  VALUES ('sanshi', '三施智造', 'active', '2026-11-13T00:00:00Z');
INSERT OR IGNORE INTO permissions (tenant, engine_base)
  VALUES ('sanshi', 'local-dev');
INSERT OR IGNORE INTO accounts (tenant, username, role)
  VALUES ('sanshi', 'dev_admin', 'admin'),
         ('sanshi', 'dev_sales', 'member'),
         ('sanshi', 'dev_buyer', 'member');
INSERT OR IGNORE INTO agent_profiles (id, name, prompt)
  VALUES ('profile-dev-1', '本地测试智能体', '仅用于 DEV 验证');
