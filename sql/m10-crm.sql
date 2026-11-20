-- ============================================================
-- M10 迁移：标准 CRM（底座独立模块，docs/weave/61 号 D0）
--
-- 背景（61 号 22:15 改口）：
--   CRM 是底座自建表的**独立智能应用**，不再以 Odoo crm.lead 为真源。
--   Odoo 退为长期可选数据源，经 58 号应用接入层做字段映射，不共享表。
--
-- 隔离口径（60 号已验证的行级隔离）：
--   三表都带 org_id（= tenants.name），所有查询 WHERE org_id = ?。
--   不建 erp_<tenant> 分库——那是接 Odoo 才需要的重方案，首版不接。
--
-- 只建表，不动 M0–M9 任何既有表。CREATE TABLE IF NOT EXISTS，可重复执行。
-- ============================================================

-- 客户主体：名称 / 行业 / 阶段 / 金额 / 负责人
CREATE TABLE IF NOT EXISTS crm_customers (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  name          TEXT NOT NULL,
  industry      TEXT,
  region        TEXT,
  stage         TEXT NOT NULL DEFAULT 'lead'
                CHECK (stage IN ('lead','opportunity','quotation','won')),
  amount        REAL NOT NULL DEFAULT 0,
  currency      TEXT NOT NULL DEFAULT 'CNY',
  owner_id      TEXT,
  next_followup TEXT,
  note          TEXT,
  is_test       INTEGER NOT NULL DEFAULT 0,   -- 1 = 明确标注的测试数据
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crm_customer_org   ON crm_customers(org_id, stage);
CREATE INDEX IF NOT EXISTS idx_crm_customer_owner ON crm_customers(org_id, owner_id);

-- 联系人：一个客户下多个联系人
CREATE TABLE IF NOT EXISTS crm_contacts (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES crm_customers(id),
  name        TEXT NOT NULL,
  title       TEXT,
  phone       TEXT,
  email       TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crm_contact_org      ON crm_contacts(org_id);
CREATE INDEX IF NOT EXISTS idx_crm_contact_customer ON crm_contacts(org_id, customer_id);

-- 商机 / 跟进记录：客户的阶段演变与跟进流水（阶段取值同 crm_customers.stage）
CREATE TABLE IF NOT EXISTS crm_leads (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES crm_customers(id),
  title       TEXT NOT NULL,
  stage       TEXT NOT NULL DEFAULT 'lead'
              CHECK (stage IN ('lead','opportunity','quotation','won')),
  amount      REAL NOT NULL DEFAULT 0,
  owner_id    TEXT,
  note        TEXT,
  is_test     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crm_lead_org      ON crm_leads(org_id);
CREATE INDEX IF NOT EXISTS idx_crm_lead_customer ON crm_leads(org_id, customer_id);
