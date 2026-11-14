-- ============================================================
-- M7 迁移：接入方应用（App）与可嵌入 SDK 的凭证
--
-- 背景（2026-11-14 场景文档 §10）：
--   外部产品（先拿"横竖屏视频工坊"举例）已有自己的前端与后端，
--   要接入我们的智能层。它需要三样东西：
--     ① 一个身份 —— 在自己的库里能查到"这是谁、属于哪个组织"；
--     ② 一个凭证 —— 能证明请求确实来自它，而不是别人冒充；
--     ③ 一条记账路径 —— 智能体调它的工具产生的消耗能归到它头上。
--
--   本迁移只解决 ①②（P0 的 embed 形态），③ 靠 apps.product_id 挂进
--   resources 已经预留好了：ledger.consumed_by / product_id 都有外键指向
--   resources(id)，所以建应用时**同时建一行 resources(type='product')**，
--   不另立门户 —— 否则 App 的消耗既挂不上账也归不了类。
--
--   App 与 resources 是 1:1：apps.product_id 唯一，且必填。
--
-- 只建表，不动 M0–M6 任何既有表。
-- ============================================================

-- ---------- 1. apps：接入方应用 ----------
-- 一个 App = 一套前端代码 + 一个（或多个）工具 + 一个产品身份。
-- 本期只做 kind='external'（客户的产品），kind='internal' 留给自家的第二个产品。
CREATE TABLE IF NOT EXISTS apps (
  id            TEXT PRIMARY KEY,                 -- app_xxxxxxxx
  org_id        TEXT NOT NULL,                    -- 归属组织，硬隔离边界（= tenants.name）
  product_id    TEXT NOT NULL UNIQUE REFERENCES resources(id),  -- 1:1，产品身份
  slug          TEXT NOT NULL,                    -- 前台路径 /a/<slug>
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'external'
                CHECK (kind IN ('external', 'internal')),
  secret_hash   TEXT NOT NULL,                    -- scrypt$salt$key；明文只在创建时返回一次
  origin_allow  TEXT NOT NULL DEFAULT '[]',       -- 允许嵌入的域名，JSON 数组；[] = 仅同源
  entry_url     TEXT,                             -- 产品前端入口（跨域接入时用）
  embed         TEXT NOT NULL DEFAULT '{}',       -- 布局/主题声明，JSON
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'suspended')),
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  UNIQUE (org_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_apps_org ON apps(org_id);
CREATE INDEX IF NOT EXISTS idx_apps_status ON apps(status);

-- ---------- 2. embed_grants：一次性授权码（60 秒） ----------
-- 为什么要有这一层：app_secret 不能进前端。
-- 流程是 浏览器带登录态来换 code → 产品**服务端**拿 code + secret 换 token。
-- code 一次性、60 秒、绑定 redirect_uri，被截获也最多换一次。
CREATE TABLE IF NOT EXISTS embed_grants (
  code          TEXT PRIMARY KEY,
  app_id        TEXT NOT NULL REFERENCES apps(id),
  user_id       TEXT NOT NULL,
  org_id        TEXT NOT NULL,
  redirect_uri  TEXT,
  expires_at    TEXT NOT NULL,
  used_at       TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grant_expires ON embed_grants(expires_at);

-- ---------- 3. embed_tokens：短票据（5 分钟） ----------
-- 只给前端用，只读、只能访问 /sdk/v1/embed/*。丢了就丢了，5 分钟自己过期。
CREATE TABLE IF NOT EXISTS embed_tokens (
  token         TEXT PRIMARY KEY,
  app_id        TEXT NOT NULL REFERENCES apps(id),
  user_id       TEXT NOT NULL,
  org_id        TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_embed_token_expires ON embed_tokens(expires_at);
