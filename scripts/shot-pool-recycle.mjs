/**
 * F7 验收 —— 公海到期回收落到 Odoo（docs/171 §5）
 *
 * 验的是「真的会把 user_id 置空、只动该动的单」，不是「接口 200」：
 *   1. 默认 dry-run：只出候选，Odoo 一条都不写
 *   2. 时点重放（now=+60 天）：候选算得出来（到期判据 = max(write+回收, create+保护)）
 *   3. 真跑（dry_run:false + lead_ids 限定）：目标 lead `user_id=false`、有系统留言
 *   4. 限定范围之外的演示线索**没有被动过**（回收不会误伤）
 *   5. 全流程用临时线索，跑完 unlink，演示库不留残留
 *
 * 跑法：node scripts/shot-pool-recycle.mjs
 * 依赖：127.0.0.1:8787 + 本地 Odoo；脚本会从 sanshi-engine 容器读 ODOO_PASSWORD
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/pool-recycle';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

// ── Odoo JSON-RPC（脚本内的夹具与核对都走它） ───────────────────────────
const PW = execFileSync('docker', ['exec', 'sanshi-engine', 'printenv', 'ODOO_PASSWORD'], {
  encoding: 'utf8',
}).trim();
let cookie = '';
async function rpc(path, params) {
  const r = await fetch('http://127.0.0.1:8069' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params, id: 1 }),
  });
  for (const c of r.headers.getSetCookie?.() ?? []) {
    if (c.startsWith('session_id=')) cookie = c.split(';')[0];
  }
  const j = await r.json();
  if (j.error) throw new Error((j.error.data?.message || j.error.message || '').slice(0, 200));
  return j.result;
}
const kw = (model, method, args, kwargs = {}) =>
  rpc('/web/dataset/call_kw', { model, method, args, kwargs });
await rpc('/web/session/authenticate', { db: 'odoo', login: 'admin', password: PW });

let tmpPartner = null;
let tmpLead = null;

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
try {
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const run = async (body) => {
    const res = await ctx.request.post(LIVE + '/api/business/crm/pool/recycle-run', { data: body });
    return { status: res.status(), body: await res.json().catch(() => null) };
  };

  // ── 1. 默认 dry-run ────────────────────────────────────────────────
  const dry = await run({});
  check('默认是 dry-run', dry.status === 200 && dry.body?.dry_run === true, `HTTP ${dry.status}`);
  check('dry-run 不回收任何单', dry.body?.reclaimed === 0);
  check('扫描了线索', Number(dry.body?.scanned) > 0, `scanned=${dry.body?.scanned}`);
  check('响应回显使用的时点', !!dry.body?.now, dry.body?.now || '');

  // ── 2. 时点重放：+60 天 → 应有候选 ─────────────────────────────────
  const future = new Date(Date.now() + 60 * 86400000).toISOString();
  const replay = await run({ dry_run: true, now: future });
  const cand = replay.body?.candidates ?? [];
  check('+60 天能算出候选（到期判据生效）', cand.length > 0, `${cand.length} 条`);
  check('重放仍然不写库', replay.body?.reclaimed === 0);
  const untouched = cand[0];
  const before = untouched
    ? await kw('crm.lead', 'read', [[untouched.lead_id], ['user_id']])
    : [];
  check(
    'dry-run 后原线索负责人未变',
    !!untouched && Array.isArray(before[0]?.user_id),
    `lead ${untouched?.lead_id}`,
  );

  // ── 3. 真跑：临时线索，限定 lead_ids ───────────────────────────────
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  tmpPartner = await kw('res.partner', 'create', [
    { name: `【测试】回收验收客户 ${stamp}`, is_company: true },
  ]);
  tmpLead = await kw('crm.lead', 'create', [
    {
      name: `【测试】回收验收线索 ${stamp}`,
      type: 'opportunity',
      partner_id: tmpPartner,
      user_id: 2,
    },
  ]);
  const real = await run({ dry_run: false, now: future, lead_ids: [tmpLead] });
  check('真跑返回 reclaimed=1', real.body?.reclaimed === 1, JSON.stringify(real.body?.errors));
  check('真跑只锁定指定线索', (real.body?.candidates ?? []).length === 1);

  const after = await kw('crm.lead', 'read', [[tmpLead], ['user_id']]);
  check('Odoo 里 user_id 已置空（进公海）', !after[0]?.user_id, JSON.stringify(after[0]?.user_id));

  // 系统留言（留在 lead 上，事后可追溯）
  const tl = await ctx.request.get(
    `${LIVE}/api/business/crm/customers/odo:${tmpLead}/timeline360?limit=20`,
  );
  const tlBody = await tl.json().catch(() => ({}));
  check(
    'lead 上有系统回收留言',
    JSON.stringify(tlBody.events ?? []).includes('系统自动回收'),
    `events=${(tlBody.events ?? []).length}`,
  );

  // ── 4. 范围外线索没有被误伤 ────────────────────────────────────────
  if (untouched && untouched.lead_id !== tmpLead) {
    const still = await kw('crm.lead', 'read', [[untouched.lead_id], ['user_id']]);
    check('范围外的演示线索负责人未变', Array.isArray(still[0]?.user_id));
  }

  // ── 5. 非 admin 不能触发 ───────────────────────────────────────────
  const anon = await fetch(LIVE + '/api/business/crm/pool/recycle-run', { method: 'POST' });
  check('未登录直接 401', anon.status === 401, `HTTP ${anon.status}`);
} finally {
  // 清理临时夹具（无论断言是否失败）
  try {
    if (tmpLead) await kw('crm.lead', 'unlink', [[tmpLead]]);
    if (tmpPartner) await kw('res.partner', 'unlink', [[tmpPartner]]);
    console.log('临时线索已清理');
  } catch (e) {
    console.error('清理失败（需手动检查）:', e.message);
  }
  await b.close();
  const pass = results.filter((r) => r.ok).length;
  console.log(`\nF7: ${pass}/${results.length}`);
  if (pass !== results.length) process.exitCode = 1;
}
