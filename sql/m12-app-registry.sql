-- m12 · 应用注册表（docs/weave/69 号 W1.5 / 72 号 §2.7 A2）
--
-- 解决的问题：配方文件写在 recipes/ 里，工作台并不知道"有哪些应用"。
-- 之前第二个应用（sale）只能靠手敲 /app/f/sale 才能进去。
--
-- 边界（72 号 §2.7 已定）：
--   app_registry 只管「入口 + 上架状态」，不碰计费与配额（那些走 resources）。
--   status 是**平台级**的（配方全公司一套）；"哪个组织能用"属于 66 号权限，不在本表。
--
-- 只增不改：本文件可重复执行（IF NOT EXISTS）。

CREATE TABLE IF NOT EXISTS app_registry (
  app_key       TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  icon          TEXT,
  -- 配方内容指纹：变了说明配方被改过，需要人重新看一眼再上架
  recipe_hash   TEXT,
  -- draft = 新配方默认状态（工作台不显示，但直连 URL 仍可打开）
  -- published = 已上架（工作台可见）
  -- offline = 主动下线（工作台不显示，数据不动）
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'published', 'offline')),
  sort_order    INTEGER NOT NULL DEFAULT 100,
  published_at  TEXT,
  published_by  TEXT,
  updated_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_app_registry_status ON app_registry(status);
