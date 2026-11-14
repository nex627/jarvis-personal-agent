/**
 * 本地 DEV 演示数据。幂等，可反复跑。
 * 只写本地 mock 库，绝不回灌服务器（INSTANCE.md 四条红线）。
 *
 *   node scripts/verify-mock.mjs --fresh && node scripts/seed-dev.mjs
 */
import { db, now, run, one, all } from '../base-server/db.mjs';

const ORG = 'sanshi';
const ts = now();

function resource(row) {
  run(`INSERT OR IGNORE INTO resources
       (id, org_id, type, product_id, owner_id, name, summary, endpoint,
        visibility, shared_with, price, origin, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    row.id, ORG, row.type, row.product_id ?? null, row.owner_id ?? null,
    row.name, row.summary ?? null, row.endpoint ?? null,
    row.visibility ?? 'org', row.shared_with ?? null, row.price ?? 0,
    row.origin ?? 'internal', row.status ?? 'active', ts);
}

function grant(userId, amount) {
  run(`INSERT OR IGNORE INTO ledger
       (id, ref_id, root_ref_id, parent_ref_id, org_id, charged_to, consumed_by,
        product_id, amount, unit, qty, kind, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `led_grant_${userId}`, `grant:${ORG}:${userId}`, null, null, ORG,
    userId, 'res_system', 'prod_platform', amount, 'point', 1, 'grant',
    'DEV 初始额度', ts);
}

// ---- 1. 系统资源 + 产品容器 ----
resource({ id: 'res_system', type: 'tool', name: '系统（额度发放）', price: 0 });
resource({ id: 'prod_platform', type: 'product', name: '智能底座', price: 0 });
resource({ id: 'prod_odoo', type: 'product', name: 'Odoo 业务', summary: '销售、采购、生产的数据底座' });
resource({ id: 'prod_video', type: 'product', name: '视频', summary: '已有产品，作为智能体容器' });
resource({ id: 'prod_image', type: 'product', name: '图片', summary: '后续产品占位' });

// ---- 2. 账号补稳定主键 + 自动分配分身（需求 §3「注册之后就会分配一个智能体」）----
const accounts = all('SELECT username, role FROM accounts WHERE tenant = ? /* org_id = tenant */', ORG);
for (const a of accounts) {
  const userId = `u_${a.username}`;
  const teamId = a.username === 'dev_buyer' ? 't_buyer' : 't_sales';
  run(`UPDATE accounts
          SET user_id = ?, team_id = ?, register_status = 'active', joined_at = ?
        WHERE tenant = ? AND username = ? AND user_id IS NULL`,
    userId, teamId, ts, ORG, a.username);

  const row = one('SELECT avatar_resource_id FROM accounts WHERE tenant = ? AND username = ? /* org_id = tenant */',
    ORG, a.username);
  if (!row?.avatar_resource_id) {
    const avatarId = `res_avatar_${a.username}`;
    resource({
      id: avatarId, type: 'avatar', owner_id: userId, visibility: 'private',
      name: `${a.username} 的分身`, summary: '本人专属：接活、派活、待办汇聚', price: 0,
    });
    run('UPDATE accounts SET avatar_resource_id = ? WHERE tenant = ? AND username = ?', avatarId, ORG, a.username);
  }
  grant(userId, 100);
}

// ---- 3. 演示智能体：产品是容器，一个产品下可有多个智能体 ----
const agents = [
  { id: 'agent_sales', product_id: 'prod_odoo', name: '销售智能体', summary: '建报价、确认订单、操作 Odoo',
    visibility: 'org', price: 1, owner_id: 'u_dev_sales' },
  { id: 'agent_buyer', product_id: 'prod_odoo', name: '采购智能体', summary: '核对物料、生成采购单、操作 Odoo',
    visibility: 'team', shared_with: JSON.stringify({ teams: ['t_buyer'], users: [] }), price: 1,
    owner_id: 'u_dev_buyer' },
  { id: 'agent_video', product_id: 'prod_video', name: '视频智能体', summary: '生成分镜、渲染、配乐',
    visibility: 'shared', shared_with: JSON.stringify({ teams: ['t_sales'], users: [] }), price: 3,
    owner_id: 'u_dev_admin' },
  { id: 'agent_marks', product_id: 'prod_image', name: '包装标识助手', summary: '写警示语与唛头',
    visibility: 'private', price: 1, owner_id: 'u_dev_sales' },
];
for (const a of agents) resource({ ...a, type: 'agent', endpoint: 'mock://local' });

// 工具注册示例：工具与智能体共用 resources 注册表
resource({ id: 'tool_render', type: 'tool', product_id: 'prod_video', name: '渲染镜头',
  summary: '单次输入输出，无自主协商', visibility: 'org', price: 0.5 });
run(`INSERT OR IGNORE INTO tools (resource_id, entry, params_schema, timeout_ms, runtime, created_by, created_at)
     VALUES (?,?,?,?,?,?,?)`, 'tool_render', 'mock://render',
  JSON.stringify({ storyboard: 'string', duration: 'number' }), 30000, 'mcp', 'u_dev_admin', ts);

// ---- 6. 计费费率（M3，适配层用）：峰/谷每百万 tokens 定价，对齐旧引擎默认值 ----
run(`INSERT OR IGNORE INTO billing_rates
     (id, version, peak_input_per_m, peak_input_cached_per_m, peak_output_per_m,
      valley_input_per_m, valley_input_cached_per_m, valley_output_per_m,
      peak_start_hour, peak_end_hour, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  'rate_dev_v1', 1, 20, 4, 60, 10, 2, 30, 9, 21, ts);

// ---- 4. 旧 agent_profiles 挂到统一注册表（resources.id 直接取旧 profile_id，避免双 ID）----
run(`UPDATE agent_profiles
        SET resource_id = 'agent_sales', owner_id = 'u_dev_sales',
            product_id = 'prod_odoo', kind = 'service'
      WHERE id = 'profile-dev-1' AND resource_id IS NULL`);

// ---- 5. 演示任务：含一个人工节点 waiting_human ----
const tasks = [
  { id: 'task_dev_1', title: '确认订单 SO00183 交期', type: 'order', requester: 'u_dev_sales',
    assignee: 'agent_buyer', avatar_id: 'res_avatar_dev_buyer', status: 'waiting_human',
    flow_ref: 'flow_order_v1' },
  { id: 'task_dev_2', title: '给新品做一条 30 秒介绍视频', type: 'video', requester: 'u_dev_admin',
    assignee: 'agent_video', avatar_id: 'res_avatar_dev_sales', status: 'open',
    flow_ref: 'flow_video_v1' },
];
for (const t of tasks) {
  run(`INSERT OR IGNORE INTO tasks
       (id, org_id, title, type, requester, assignee, avatar_id, status, deadline,
        result_ref, order_ref, root_ref_id, flow_ref, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    t.id, ORG, t.title, t.type, t.requester, t.assignee, t.avatar_id, t.status,
    null, null, null, t.id, t.flow_ref, ts, ts);
}

const summary = {
  orgs: one('SELECT COUNT(*) AS n FROM tenants WHERE name = ?', ORG).n,
  accounts: one('SELECT COUNT(*) AS n FROM accounts WHERE tenant = ?', ORG).n,
  avatars: one("SELECT COUNT(*) AS n FROM resources WHERE org_id = ? AND type = 'avatar'", ORG).n,
  agents: one("SELECT COUNT(*) AS n FROM resources WHERE org_id = ? AND type = 'agent'", ORG).n,
  products: one("SELECT COUNT(*) AS n FROM resources WHERE org_id = ? AND type = 'product'", ORG).n,
  tasks: one('SELECT COUNT(*) AS n FROM tasks WHERE org_id = ?', ORG).n,
  ledger: one('SELECT COUNT(*) AS n FROM ledger WHERE org_id = ?', ORG).n,
};
console.log('本地 DEV 演示数据已就绪（幂等）');
console.log(JSON.stringify(summary, null, 2));
db.close();
