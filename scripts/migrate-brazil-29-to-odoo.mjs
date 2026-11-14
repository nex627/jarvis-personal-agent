/**
 * 把引擎侧 SQLite `crm_customers` 里那批巴西法兰客户迁到 Odoo。
 *
 * 背景：2026-11-05 起 `/api/business/crm` 已由 `business-crm-odoo.ts` 接管
 * （web.ts:393 注释写明必须早于旧 businessRoutes 注册），CRM 页面只认 Odoo，
 * 于是 crm_customers 里这批历史客户在界面上"消失"了 —— 数据还在，只是页面
 * 不再读它。本脚本把它们补进 Odoo，让页面重新看得到。
 *
 * 用法（在服务器 /opt/sanshi-waimao 下）：
 *   node .migrate-29.mjs            # dry-run，只查重、不写
 *   node .migrate-29.mjs --commit   # 真写
 *
 * 取哪一批：同一天导入过两次（11-03 初版 / 11-05 补背调版），两批公司完全一致。
 * 默认取**最新一批**（created_at 最大那天），名字里的【巴西】之类后缀会剥掉。
 */
import { initDatabase, getDb } from './dist/db.js';
import { createCustomer, patchExtOfCustomer } from './dist/services/crm-odoo.js';

const COMMIT = process.argv.includes('--commit');
const DAY = process.env.BATCH_DAY || '2026-11-05';

const stripSuffix = (s) => String(s || '').replace(/【[^】]*】/g, '').trim();
const parseTags = (v) => {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
};

await initDatabase();
const db = getDb();

const rows = db
  .prepare(
    `SELECT * FROM crm_customers
     WHERE deleted_at IS NULL AND substr(created_at, 1, 10) = ?
     ORDER BY created_at`,
  )
  .all(DAY);

if (!rows.length) {
  console.error(`这一天没有客户: ${DAY}`);
  process.exit(1);
}

const owner = db
  .prepare('SELECT id, username FROM users WHERE id = ?')
  .get(rows[0].owner_user_id);
const odooUid = db
  .prepare('SELECT odoo_uid FROM crm_user_map WHERE hc_user_id = ?')
  .get(rows[0].owner_user_id);

console.log(`批次日期      : ${DAY}`);
console.log(`条数          : ${rows.length}`);
console.log(`归属          : ${owner?.username} (${owner?.id}) → odoo_uid=${odooUid?.odoo_uid ?? '未映射'}`);
console.log(`模式          : ${COMMIT ? '★ 真写' : 'dry-run（只查重）'}`);
console.log('');

// ── 查重：Odoo 里已有的公司档案名字（防止重复导入）──────────────────
let odooPartnerNames = new Set();
try {
  const { odooCallKw } = await import('./dist/services/odoo-client.js');
  const list = await odooCallKw('res.partner', 'search_read', [
    [['is_company', '=', true]],
    ['name'],
  ]);
  odooPartnerNames = new Set(list.map((p) => String(p.name || '').trim().toLowerCase()));
  console.log(`Odoo 现有公司档案: ${odooPartnerNames.size} 个（用于查重）`);
} catch (e) {
  console.warn('读取 Odoo partner 失败，跳过查重:', String(e).slice(0, 80));
}

const results = [];
let skipped = 0;

for (const r of rows) {
  const company = stripSuffix(r.name);
  const key = company.toLowerCase();
  if (odooPartnerNames.has(key)) {
    console.log(`  跳过（Odoo 已有同名）: ${company}`);
    skipped++;
    continue;
  }

  const tags = parseTags(r.tags);
  // 长文本全部并进 description，保证在 Odoo 界面里直接能看到，
  // 不依赖引擎侧 crm_ext（换环境就丢）。
  const descParts = [
    r.key_requirements && `【关键需求】${r.key_requirements}`,
    r.business_profile && `【业务画像】${r.business_profile}`,
    r.decision_chain && `【决策链】${r.decision_chain}`,
    r.follow_up_records && `【跟进记录】${r.follow_up_records}`,
    r.comm_records && `【沟通记录】${r.comm_records}`,
    r.competitor_info && `【竞品】${r.competitor_info}`,
    r.risk_notes_360 && `【360 风险】${r.risk_notes_360}`,
    r.region && `【地区】${r.region}`,
    tags.length && `【标签】${tags.join(' / ')}`,
    r.source && `【来源】${r.source}`,
  ].filter(Boolean);

  const payload = {
    ownerUserId: r.owner_user_id,
    name: company,
    company_name: company,
    stage: '线索',
    lifecycle_stage: '线索',
    contact_name: r.contact_name || '',
    contact_title: r.contact_title || '',
    contact_phone: r.contact_phone || '',
    region: r.region || '',
    industry: r.industry || '',
    company_type: r.company_type || '',
    tags,
    source: r.source || '',
    business_profile: r.business_profile || '',
    risk_notes_360: r.risk_notes_360 || '',
    competitor_info: r.competitor_info || '',
    intent_level: r.intent_level || '中',
    intent_product: r.intent_product || '',
    key_requirements: descParts.join('\n\n'),
    next_follow_up_at: r.next_follow_up_at || null,
  };

  if (!COMMIT) {
    console.log(`  将新建: ${company.padEnd(38)} 联系人=${(r.contact_name || '-').slice(0, 12).padEnd(12)} 电话=${(r.contact_phone || '-').slice(0, 16)}`);
    results.push({ company, ok: true });
    continue;
  }

  try {
    const out = await createCustomer(payload);
    // 补扩展字段（crm_ext）：白名单之外的跟进/决策类文本
    patchExtOfCustomer(out.customer_id, {
      follow_up_records: r.follow_up_records || '',
      decision_chain: r.decision_chain || '',
      comm_records: r.comm_records || '',
      deal_probability: r.deal_probability ?? '',
      next_follow_up_at: r.next_follow_up_at || '',
      intent_product: r.intent_product || '',
      source: r.source || '',
      company_type: r.company_type || '',
      industry: r.industry || '',
      intent_level: r.intent_level || '中',
    });
    console.log(`  ✔ ${company.padEnd(38)} → ${out.customer_id} (partner=${out.partner_id}, lead=${out.lead_id})`);
    results.push({ company, ...out, ok: true });
  } catch (e) {
    console.error(`  ✘ ${company}: ${String(e).slice(0, 140)}`);
    results.push({ company, ok: false, error: String(e) });
  }
}

console.log('');
console.log(`完成：成功 ${results.filter((x) => x.ok).length} / 跳过 ${skipped} / 失败 ${results.filter((x) => !x.ok).length}`);
if (!COMMIT) console.log('（dry-run，未写入。加 --commit 执行）');
db.close?.();
