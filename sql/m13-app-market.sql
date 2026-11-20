-- m13 · 应用市场：归属去组织化 + 组织启用关系
--
-- 依据：docs/93 §二「应用市场三条铁律」（2026-11-19 15:38 / 15:42）
--   ① 一个应用只有一条记录（一套代码只部署一次，只有一份 app_secret）
--   ② 归属挂在**账号**上，不挂在组织上
--   ③ 启用由平台决定，组织侧只申请
--
-- 为什么不在本迁移里重建 apps 表去掉 org_id：
--   embed_grants / embed_tokens 的 app_id 外键指向 apps(id)。迁移执行器把每个文件
--   包在一个事务里，PRAGMA foreign_keys 在事务内是 no-op → DROP TABLE / RENAME 会
--   因外键引用失败或把子表 FK 改指向临时表。风险远大于收益。
--   因此：**org_id 保留为遗留列**，语义降级为"创建时所属组织"，不参与任何判定；
--   真正的"组织 × 应用"关系全部搬进 org_app_enables。全局唯一性由 slug 在应用层保证。

-- ---------- 1. 归属：owner_user_id（可空 = 平台自研） ----------
-- 语义是"维护人"：能改应用资料、轮换密钥、发版/下线、看调用量。
-- 所有权归平台，可转交（账号离职不影响应用存活）。
ALTER TABLE apps ADD COLUMN owner_user_id TEXT;

UPDATE apps
   SET owner_user_id = created_by
 WHERE owner_user_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_apps_owner ON apps(owner_user_id);

-- ---------- 2. 组织启用关系 ----------
-- 一层一表：这家组织开了这个应用没有。与 app_members（组织内分人）严格分开。
CREATE TABLE IF NOT EXISTS org_app_enables (
  org_id        TEXT NOT NULL,
  app_id        TEXT NOT NULL REFERENCES apps(id),
  -- pending = 组织已申请、平台未批；active = 已开启；revoked = 已收回
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'active', 'revoked')),
  requested_by  TEXT,
  requested_at  TEXT,
  enabled_by    TEXT,
  enabled_at    TEXT,
  revoked_by    TEXT,
  revoked_at    TEXT,
  note          TEXT,
  PRIMARY KEY (org_id, app_id)
);

CREATE INDEX IF NOT EXISTS idx_enables_org ON org_app_enables(org_id, status);
CREATE INDEX IF NOT EXISTS idx_enables_app ON org_app_enables(app_id, status);

-- ---------- 3. 旧数据平移 ----------
-- 迁移前，apps.org_id 事实上就是"这家组织在用"，一律视为已开启。
INSERT OR IGNORE INTO org_app_enables
  (org_id, app_id, status, requested_by, requested_at, enabled_by, enabled_at, note)
SELECT org_id, id, 'active', created_by, created_at, created_by, created_at,
       'm13 平移自 apps.org_id（迁移前 org_id 即"已开启组织"）'
  FROM apps
 WHERE org_id IS NOT NULL AND org_id <> '';
