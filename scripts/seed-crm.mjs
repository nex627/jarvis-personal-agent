/**
 * 灌标准 CRM 测试数据（docs/weave/61 号 D4：测试数据，明确标注，不用 odoo_demo）。
 *
 *   node scripts/seed-crm.mjs
 *
 * 前置：先跑过 node scripts/migrate-crm.mjs（建 m10 三表），或本脚本自带建表。
 * 边界：只写本地 mock 库；CRM 是底座独立模块，不碰 Odoo、不碰引擎、不碰线上。
 * 幂等：INSERT OR IGNORE + 固定 id，重跑不覆盖已有数据。
 * 隔离：主数据灌 sszz（三施智造），另灌 sanshi 一条用于"跨公司互不串"验收。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, now, run, one, all } from '../base-server/db.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = now();

// 自带建表（幂等），这样单独跑本脚本也能用；迁移文件是契约真源。
db.exec(fs.readFileSync(path.join(root, 'sql', 'm10-crm.sql'), 'utf8'));

function tx(fn) { run('BEGIN'); try { fn(); run('COMMIT'); } catch (e) { run('ROLLBACK'); throw e; } }

// 客户：5 条给 sszz，覆盖四个阶段；阶段 count 用于漏斗。
// is_test=1 明确标注，前端/验收都据此识别为测试数据。
const CUSTOMERS = [
  { id: 'crm_cus_nordwind', org: 'sszz', name: '德国 Nordwind GmbH',       industry: '工业设备',   region: '欧洲', stage: 'quotation',   amount: 240000, currency: 'CNY', owner: 'u_admin', followup: '2026-11-20', note: '测试数据' },
  { id: 'crm_cus_bluepeak', org: 'sszz', name: '美国 BluePeak Trading',    industry: '贸易',       region: '北美', stage: 'opportunity', amount: 185000, currency: 'CNY', owner: 'u_admin', followup: '2026-11-22', note: '测试数据' },
  { id: 'crm_cus_alnoor',   org: 'sszz', name: '中东 Al-Noor Group',       industry: '建材',       region: '中东', stage: 'lead',        amount: 0,      currency: 'CNY', owner: 'u_admin', followup: null,          note: '测试数据' },
  { id: 'crm_cus_harbor',   org: 'sszz', name: '新加坡 Harbor Link Pte',   industry: '物流',       region: '东南亚', stage: 'lead',      amount: 0,      currency: 'CNY', owner: 'u_admin', followup: '2026-11-25', note: '测试数据' },
  { id: 'crm_cus_terra',    org: 'sszz', name: '巴西 Terra Comércio',      industry: '农业',       region: '南美', stage: 'won',         amount: 96000,  currency: 'CNY', owner: 'u_admin', followup: null,          note: '测试数据' },
  // 对照组：sanshi 公司的一条，验收时用 sanshi 登录应只看得到这条、看不到上面 5 条。
  { id: 'crm_cus_sanshi_only', org: 'sanshi', name: 'sanshi 内部测试客户', industry: '内部', region: '本地', stage: 'lead', amount: 0, currency: 'CNY', owner: 'dev_admin', followup: null, note: '测试数据-隔离对照' },
];

const CONTACTS = [
  { id: 'crm_con_1', org: 'sszz', customer: 'crm_cus_nordwind', name: 'Klaus Weber', title: '采购总监', phone: '+49-xxx', email: 'k.weber@example.test' },
  { id: 'crm_con_2', org: 'sszz', customer: 'crm_cus_bluepeak', name: 'Sarah Chen',  title: 'VP Sales',  phone: '+1-xxx',  email: 's.chen@example.test' },
];

const LEADS = [
  { id: 'crm_lead_1', org: 'sszz', customer: 'crm_cus_nordwind', title: '工业设备询价', stage: 'quotation', amount: 240000, owner: 'u_admin' },
  { id: 'crm_lead_2', org: 'sszz', customer: 'crm_cus_terra',    title: '农机出口',     stage: 'won',       amount: 96000,  owner: 'u_admin' },
];

tx(() => {
  for (const c of CUSTOMERS) {
    run(`INSERT OR IGNORE INTO crm_customers
         (id, org_id, name, industry, region, stage, amount, currency, owner_id, next_followup, note, is_test, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      c.id, c.org, c.name, c.industry, c.region, c.stage, c.amount, c.currency,
      c.owner, c.followup, c.note, ts, ts);
  }
  for (const x of CONTACTS) {
    run(`INSERT OR IGNORE INTO crm_contacts
         (id, org_id, customer_id, name, title, phone, email, created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      x.id, x.org, x.customer, x.name, x.title, x.phone, x.email, ts);
  }
  for (const x of LEADS) {
    run(`INSERT OR IGNORE INTO crm_leads
         (id, org_id, customer_id, title, stage, amount, owner_id, note, is_test, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,1,?,?)`,
      x.id, x.org, x.customer, x.title, x.stage, x.amount, x.owner, '测试数据', ts, ts);
  }
});

const summary = {
  customers: all('SELECT org_id, COUNT(*) n FROM crm_customers GROUP BY org_id'),
  by_stage: all("SELECT stage, COUNT(*) n FROM crm_customers WHERE org_id='sszz' GROUP BY stage"),
  contacts: one('SELECT COUNT(*) n FROM crm_contacts').n,
  leads: one('SELECT COUNT(*) n FROM crm_leads').n,
};
console.log('[seed-crm] CRM 测试数据已灌（幂等，全部 is_test=1）');
console.log(JSON.stringify(summary, null, 2));
db.close();
