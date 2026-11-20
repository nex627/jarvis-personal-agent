/**
 * 建「三施智造」干净公司（本地 DEV 专用，幂等，可反复跑）。
 *
 *   node scripts/seed-sszz.mjs
 *
 * 定位（docs/weave/59 §十一，对齐 57 号"一公司一台、台里多应用"）：
 *   · 公司 = 主体（一个新的 tenants 组织 sszz，不动旧 sanshi）
 *   · Odoo / CRM / 营销 / 视频 / 智能底座 = 各自独立的 resources(type='product')
 *   · 每个产品下挂一个示例 agent（产品是智能体容器）
 *
 * 边界：只写本地 mock 库；不接 Odoo 业务数据；不碰引擎 / 3010 / 线上。
 * 幂等：INSERT OR IGNORE，重跑不覆盖已有数据。
 */
import { db, now, run, one, all } from '../base-server/db.mjs';
import { hashPassword } from '../base-server/console.mjs';

const ORG = 'sszz';
const DISPLAY = '三施智造';
const ADMIN = 'admin';
const PW = process.env.SSZZ_ADMIN_PASSWORD || 'Sanshi@2026';
const ts = now();

// ---- 0. 幂等前置：公司已在则跳过（不覆盖）----
if (one('SELECT name FROM tenants WHERE name = ?', ORG)) {
  console.log(`[seed-sszz] 公司 ${ORG} 已存在，跳过创建（幂等）。现有数据：`);
  console.log(JSON.stringify({
    products: one("SELECT COUNT(*) n FROM resources WHERE org_id=? AND type='product'", ORG).n,
    agents: one("SELECT COUNT(*) n FROM resources WHERE org_id=? AND type='agent'", ORG).n,
    accounts: one('SELECT COUNT(*) n FROM accounts WHERE tenant=?', ORG).n,
  }, null, 2));
  db.close();
  process.exit(0);
}

function tx(fn) { run('BEGIN'); try { fn(); run('COMMIT'); } catch (e) { run('ROLLBACK'); throw e; } }

tx(() => {
  // ---- 1. 公司主体 ----
  run(`INSERT INTO tenants
       (name, display_name, status, created_at, description, join_policy, review_status, created_by, reviewed_by, reviewed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ORG, DISPLAY, 'active', ts, '干净演示公司：一公司一台、台里多应用',
    'invite', 'approved', 'platform_seed', 'platform_seed', ts);
  run('INSERT OR IGNORE INTO permissions (tenant, engine_base) VALUES (?,?)', ORG, 'local-dev');

  // ---- 2. 独立应用（产品），Odoo 只是其中一个 ----
  const products = [
    { id: 'prod_sszz_platform', name: '智能底座', summary: '组织、身份、派活、任务、SDK 接入' },
    { id: 'prod_sszz_odoo', name: 'Odoo 业务', summary: 'ERP：销售、采购、生产、库存的数据底座' },
    { id: 'prod_sszz_crm', name: 'CRM 客户管理', summary: '线索、商机、跟进、客户阶段' },
    { id: 'prod_sszz_marketing', name: '营销增长', summary: '邮件营销、社媒运营、独立站增长' },
    { id: 'prod_sszz_video', name: '视频', summary: '分镜、渲染、配乐' },
  ];
  for (const p of products) {
    run(`INSERT OR IGNORE INTO resources
         (id, org_id, type, product_id, owner_id, name, summary, endpoint,
          visibility, shared_with, price, origin, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.id, ORG, 'product', null, null, p.name, p.summary, null,
      'org', null, 0, 'internal', 'active', ts);
  }

  // 系统分身：账本 ledger.consumed_by 外键指向 resources(id)，新库里没有 res_system 就会
  // 直接 FK 失败（历史库里是早期冒烟数据顺带建的，所以本地没暴露）。这里显式保证它存在。
  run(`INSERT OR IGNORE INTO resources
       (id, org_id, type, product_id, owner_id, name, summary, endpoint,
        visibility, shared_with, price, origin, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'res_system', ORG, 'avatar', 'prod_sszz_platform', null, '系统',
    '平台扣费主体（不对外）', null, 'org', null, 0, 'internal', 'active', ts);

  // ---- 3. 管理员账号 + 分身 + 额度 ----
  const userId = `u_${ADMIN}`;
  const avatarId = `res_avatar_${ADMIN}`;
  run(`INSERT INTO accounts
       (tenant, username, pw_hash, role, is_active, user_id, avatar_resource_id, team_id,
        register_status, joined_at, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ORG, ADMIN, hashPassword(PW), 'admin', 1, userId, avatarId, null,
    'active', ts, 'active');
  run(`INSERT OR IGNORE INTO resources
       (id, org_id, type, product_id, owner_id, name, summary, visibility, price, origin, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    avatarId, ORG, 'avatar', null, userId, `${ADMIN} 的分身`,
    '本人专属：接活、派活、待办汇聚', 'private', 0, 'internal', 'active', ts);
  run(`INSERT OR IGNORE INTO ledger
       (id, ref_id, root_ref_id, parent_ref_id, org_id, charged_to, consumed_by,
        product_id, amount, unit, qty, kind, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `led_grant_sszz_${ADMIN}`, `grant:${ORG}:${ADMIN}`, null, null, ORG,
    userId, 'res_system', 'prod_sszz_platform', 1000, 'point', 1, 'grant',
    '三施智造初始额度', ts);

  // ---- 4. 每个产品挂一个示例 agent（体现"产品是智能体容器"）----
  const agents = [
    { product: 'prod_sszz_odoo', name: 'Odoo 业务助理', summary: '查单、建单、操作 ERP' },
    { product: 'prod_sszz_crm', name: 'CRM 助理', summary: '管线索、商机、跟进' },
    { product: 'prod_sszz_marketing', name: '营销助理', summary: '邮件、社媒、独立站增长' },
    { product: 'prod_sszz_video', name: '视频助理', summary: '分镜、渲染、配乐' },
    { product: 'prod_sszz_platform', name: '办公助理', summary: '派活、待办、知识库' },
  ];
  for (const a of agents) {
    run(`INSERT OR IGNORE INTO resources
         (id, org_id, type, product_id, owner_id, name, summary, endpoint,
          visibility, price, origin, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      `agent_${a.product.replace('prod_sszz_', 'sszz_')}`, ORG, 'agent', a.product,
      userId, a.name, a.summary, 'mock://local', 'org', 1, 'internal', 'active', ts);
  }
});

const summary = {
  org: one('SELECT name, display_name, status, join_policy, review_status FROM tenants WHERE name=?', ORG),
  products: all("SELECT id, name FROM resources WHERE org_id=? AND type='product' ORDER BY id", ORG),
  agents: one("SELECT COUNT(*) n FROM resources WHERE org_id=? AND type='agent'", ORG).n,
  accounts: all('SELECT username, role, user_id, avatar_resource_id FROM accounts WHERE tenant=?', ORG),
};
console.log('[seed-sszz] 三施智造干净公司已建（幂等）');
console.log(JSON.stringify(summary, null, 2));
console.log(`[seed-sszz] 管理员登录：org=${ORG} / ${ADMIN} / ${PW}（仅本地）`);
db.close();
