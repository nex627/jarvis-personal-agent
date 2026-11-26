/**
 * 冗余清理验收 —— docs/168（第二轮·纯删除）
 *
 * 验的是「删干净 + 没删错」，不是「接口 200」：
 *   - 幽灵表（13 张 erp_* / crm_contacts / crm_transfer_requests）真从库里消失
 *   - 死端点真 404（可能被别的路由"顺手接住"，所以必须逐个打）
 *   - 留下的活端点真活着（pool-policy / follow-ups / crm 列表 / pipeline / 订单详情 / 项目）
 *   - crm_customers 已删除（docs/169；docs/168 时为「保留 0 行」）
 *   - 注册种子默认关闭（静态检查 auth.ts + runtime-config.ts）
 *
 * 跑法：node scripts/shot-redundancy.mjs
 * 依赖：127.0.0.1:8787、data/db/messages.db
 */
import { chromium } from 'playwright';
import Database from 'better-sqlite3';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

// ── 静态检查：注册种子默认关闭 ───────────────────────────────────────────
const authSrc = fs.readFileSync('src/routes/auth.ts', 'utf8');
const cfgSrc = fs.readFileSync('src/runtime-config.ts', 'utf8');
check(
  'auth.ts 只在显式 true 时播种',
  authSrc.includes('getSystemSettings().newCustomerAutoSeed === true'),
);
check(
  'runtime-config 默认值为 false',
  /newCustomerAutoSeed:\s*false/.test(cfgSrc),
);

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });

try {
  // ── 0. 登录 ───────────────────────────────────────────────────────────
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  // ── 1. 库：幽灵表 ─────────────────────────────────────────────────────
  let db = null;
  try {
    db = new Database('data/db/messages.db', { readonly: true, fileMustExist: true });
  } catch (err) {
    check('打开 SQLite（只读）', false, err.message);
  }
  if (db) {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name);
    const erp = tables.filter((n) => n.startsWith('erp_'));
    check('13 张 erp_* 已删除', erp.length === 0, erp.join(',') || '(none)');
    check('crm_contacts 已删除', !tables.includes('crm_contacts'));
    check('crm_transfer_requests 已删除', !tables.includes('crm_transfer_requests'));
    // docs/169：crm_customers 已正式删除（本轮之前是"保留 0 行"）
    check('crm_customers 已删除（docs/169）', !tables.includes('crm_customers'));
    db.close();
  }

  // ── 2. 死端点必须 404 ─────────────────────────────────────────────────
  const dead = [
    ['POST', '/api/business/customers/import'],
    ['POST', '/api/business/customers/x/transfer'],
    ['GET', '/api/business/transfer-requests'],
    ['GET', '/api/business/customers/x/timeline360'],
    ['GET', '/api/business/customers/x/timeline'],
    ['POST', '/api/business/customers/dedupe-preview'],
    ['GET', '/api/business/customers/x/relations'],
    ['PATCH', '/api/business/customers/x/trade-profile'],
    ['PATCH', '/api/business/customers/x/stage'],
    ['POST', '/api/org/crm-sharing/x'],
  ];
  for (const [method, p] of dead) {
    const r = await ctx.request.fetch(LIVE + p, {
      method,
      data: method === 'GET' ? undefined : {},
    });
    check(`${method} ${p} → 404`, r.status() === 404, `HTTP ${r.status()}`);
  }

  // ── 3. 活端点必须还在 ─────────────────────────────────────────────────
  const get = async (p) => {
    const r = await ctx.request.get(LIVE + p);
    return { status: r.status(), json: await r.json().catch(() => ({})) };
  };
  const policy = await get('/api/business/pool-policy');
  check(
    'GET /pool-policy 200 且有策略',
    policy.status === 200 && Number(policy.json?.policy?.max_holdings) > 0,
    `max_holdings=${policy.json?.policy?.max_holdings}`,
  );
  const follow = await get('/api/business/follow-ups?limit=5');
  check(
    'GET /follow-ups 200 且仍是数组',
    follow.status === 200 && Array.isArray(follow.json?.follow_ups),
    `n=${follow.json?.follow_ups?.length}`,
  );
  const crm = await get('/api/business/crm/customers?limit=3');
  const first = crm.json?.customers?.[0];
  check(
    'GET /crm/customers 返回 Odoo 客户',
    crm.status === 200 && String(first?.id || '').startsWith('odo:'),
    `id=${first?.id}`,
  );
  const pipe = await get('/api/business/crm/pipeline');
  check(
    'GET /crm/pipeline 200 且 total>=1',
    pipe.status === 200 && Number(pipe.json?.total) >= 1,
    `total=${pipe.json?.total}`,
  );
  const order = await get('/api/business/orders/so:164');
  check('GET /orders/so:164 200', order.status === 200, `HTTP ${order.status}`);
  const projects = await get('/api/business/projects');
  check('GET /projects 200', projects.status === 200, `HTTP ${projects.status}`);
  const dash = await get('/api/business/dashboard?days=30');
  check(
    'GET /dashboard 200（客户统计改 Odoo 后不崩）',
    dash.status === 200,
    `HTTP ${dash.status}`,
  );
  const auto = await ctx.request.post(LIVE + '/api/business/automations/dry-run', {
    data: { filters: { pool: 'all' } },
  });
  check(
    'POST /automations/dry-run 200（圈人改 Odoo）',
    auto.status() === 200,
    `HTTP ${auto.status()}`,
  );

  // ── 4. 前端产物目录数量（只报告，不失败）────────────────────────────
  const dists = fs
    .readdirSync('web', { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('dist'))
    .map((d) => d.name);
  console.log(`ℹ web/dist* 目录数 = ${dists.length}（目标 ≤2，超出部分待用户确认后删）`);
} finally {
  await b.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(` - ${f.name} ${f.note}`);
}
process.exit(failed.length ? 1 : 0);
