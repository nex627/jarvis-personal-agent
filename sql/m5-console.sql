-- ============================================================
-- M5 迁移：后台（平台管理端）独立身份域
--
-- 背景（2026-11-14 架构调整）：
--   前台 = 用户端。账号真相源是 happyclaw 引擎（users 表），用户的智能体
--          （如「产品老牛」）跑在前台，用户只跟自己的智能体打交道。
--   后台 = 平台运营端。服务的是「三施自己人 + 客户组织管理员」，做组织开户、
--          账号分权、积分、派活这些**管理动作**，与前台是两套账号、两个登录口。
--
--   原先后台复用引擎账号登录（role=admin 才看得见管理菜单），结果是：
--     · 同一个登录页，前台用户和平台运营撞在一起；
--     · 小郭这类 OPC 只要被标成 admin 就能看到全平台组织名单。
--   本迁移把后台身份单独落表，互不继承、互不兑换。
--
-- 只建表，不动 M0–M4 任何既有表。
-- ============================================================

CREATE TABLE IF NOT EXISTS console_accounts (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  pw_hash       TEXT NOT NULL,                 -- scrypt$salt$key，永不存明文
  display_name  TEXT,
  role          TEXT NOT NULL DEFAULT 'org_admin'
                CHECK (role IN ('platform', 'org_admin')),
  org_scope     TEXT,                          -- NULL = 全平台；否则绑定 tenants.name
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'disabled')),
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS console_sessions (
  sid        TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES console_accounts(id),
  org_id     TEXT,                             -- 最近一次选中的组织（平台账号用）
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_console_sess_account ON console_sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_console_sess_expires ON console_sessions(expires_at);
