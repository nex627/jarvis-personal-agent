-- m10b · 组织 ↔ 业务域（公司）绑定（docs/weave/73 号 · 69 号 W3.1）
--
-- 为什么需要这张表：
--   66 号解决"谁能做什么"，本表解决"这行数据属于谁"。在没有这张表之前，
--   connector.domain 是空数组，一套 Odoo 服务两个底座组织时会互相读到对方的行，
--   而且**不报错** —— 越权会叫，串数据不会叫。
--
-- 设计取舍：
--   1. 一对多（org_id, company_id 联合主键），不是一组织一行。
--      Odoo 的公司是父子树（本地 1 是 2/3 的父），集团视角要同时看母子公司；
--      一个组织绑一组公司，domain 拼成 company_id in [...]，
--      与 66 号 scope=team 的 team_id in [...] 同构，少一个分支。
--   2. 不设 db 列。分库（一公司一库）要动运维侧 dbfilter，本波不做；
--      留一个永不生效的列比不留更坏 —— 会让人以为分库已经支持了（73 号 §3.5）。
--   3. source 区分默认行与人工行：迁移按单库形态给存量组织补 company=1，
--      这类行可以整批筛出来改，不用一条条猜哪个是配过的。
--   4. 这张表是**隔离边界**，不开前台自助编辑（改绑定 = 改数据归属）。
--
-- 只增不改：IF NOT EXISTS / INSERT OR IGNORE，可重复执行。

CREATE TABLE IF NOT EXISTS org_odoo_scope (
  org_id       TEXT    NOT NULL,
  company_id   INTEGER NOT NULL,
  -- Odoo 侧公司名，仅用于界面显示与"绑定是否失效"的比对；不参与判定
  company_name TEXT,
  source       TEXT    NOT NULL CHECK (source IN ('migration-default', 'manual')),
  note         TEXT,
  created_at   TEXT    NOT NULL,
  PRIMARY KEY (org_id, company_id)
);

-- 反查「这家公司被哪些组织绑了」：排查串数据时第一个要问的问题
CREATE INDEX IF NOT EXISTS idx_org_scope_company ON org_odoo_scope(company_id);

-- 存量组织补默认行。单库单公司是当前唯一在跑的形态，本地 res.company 里
-- id=1 是「三施智造」（2/3 是分部与 US，不默认绑）。
-- 这里写死 1 是**迁移的静态属性**，不是运行期兜底：运行期查不到行一律 409，
-- 不会有人用 `|| 1` 悄悄把边界抹掉。要改绑哪家公司，改这张表，别改代码。
INSERT OR IGNORE INTO org_odoo_scope (org_id, company_id, company_name, source, note, created_at)
SELECT t.name, 1, NULL, 'migration-default',
       'W3.1 迁移按单库形态补的默认公司；多组织共库前请逐组织核对',
       datetime('now')
  FROM tenants t
 WHERE t.name IS NOT NULL AND t.name <> '';
