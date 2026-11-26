/**
 * A8 + A5 验收 —— 客户 360 时间线不再是空壳 / 海关画像入口（docs/171 §2、§3）
 *
 * A8：
 *   1. `timeline360` 返回 events 非空，且同时给 `summary` 与 `title`（两个前端入口各读一个）
 *   2. events 至少含一条 Odoo 消息（`mail.message` → kind=note/email/change）
 *   3. `summary` 里的计数与 events 实际条数一致
 *   4. `CrmPage` 用的 `/crm/follow-ups` 空壳端点已删（404），真实跟进在 `/api/business/follow-ups`
 *   5. 页面「最近动态」不再显示「暂无动态记录」
 * A5：
 *   6. `odo:<lead>` 返回 `no_hit`（走通 Odoo），旧 uuid 返回 `customer_not_found`，两者不同
 *
 * 跑法：node scripts/shot-timeline360.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/timeline360';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
try {
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const getJson = async (path) => {
    const res = await ctx.request.get(LIVE + path);
    return { status: res.status(), body: res.ok() ? await res.json() : null };
  };

  const custRes = await getJson('/api/business/crm/customers');
  const customers = custRes.body?.customers ?? [];
  const cust = customers.find((c) => String(c.id).startsWith('odo:'));
  check('客户列表来自 Odoo', !!cust, `${customers.length} 条`);

  // ── A8：时间线 ─────────────────────────────────────────────────────
  const tl = await getJson(
    `/api/business/crm/customers/${encodeURIComponent(cust.id)}/timeline360?limit=60`,
  );
  check('timeline360 200', tl.status === 200, `HTTP ${tl.status}`);
  const events = tl.body?.events ?? [];
  check('时间线非空（原来恒空）', events.length > 0, `${events.length} 条`);
  check('没有 _odoo_error', !tl.body?._odoo_error, tl.body?._odoo_error || '');
  check(
    '每条都有 summary 且与 title 同值',
    events.every((e) => e.summary && e.title && e.summary === e.title),
  );
  check('每条都有时间', events.every((e) => !!e.at));
  const odooMsgs = events.filter((e) => e.kind !== 'followup');
  check(
    '含 Odoo 侧事件',
    odooMsgs.length > 0,
    `kind=${[...new Set(events.map((e) => e.kind))]}`,
  );
  check(
    'summary 计数与 events 一致',
    Number(tl.body?.summary?.total) === events.length &&
      Number(tl.body?.summary?.odoo_events) === odooMsgs.length,
    JSON.stringify(tl.body?.summary),
  );
  check(
    '时间倒序',
    events.every((e, i) => i === 0 || String(events[i - 1].at) >= String(e.at)),
  );

  // 空壳端点已删 / 保留端点标明未启用
  const deadFollow = await getJson('/api/business/crm/follow-ups');
  check('/crm/follow-ups 空壳端点已删（404）', deadFollow.status === 404, `HTTP ${deadFollow.status}`);
  const liveFollow = await getJson('/api/business/follow-ups?limit=5');
  check('真实跟进仍可用（/business/follow-ups）', liveFollow.status === 200, `HTTP ${liveFollow.status}`);
  const transfer = await getJson('/api/business/crm/transfer-requests');
  check('移交端点标明未启用', !!transfer.body?._retired, transfer.body?._retired || '');

  // ── A5：海关画像入口 ───────────────────────────────────────────────
  const hit = await getJson(`/api/data/customers/${encodeURIComponent(cust.id)}/customs`);
  check('odo:<lead> 能进匹配函数', hit.status === 200, `HTTP ${hit.status}`);
  const bogus = await getJson('/api/data/customers/6f1c0e2a-old-uuid/customs');
  const hitReason = hit.body?.reason ?? (hit.body?.matched ? 'matched' : '');
  const bogusReason = bogus.body?.reason ?? (bogus.body?.matched ? 'matched' : '');
  check(
    'Odoo 入口 ≠ 旧 uuid 入口（no_hit vs customer_not_found）',
    bogusReason === 'customer_not_found' && hitReason !== 'customer_not_found',
    `${hitReason} / ${bogusReason}`,
  );

  // ── 页面「最近动态」 ────────────────────────────────────────────────
  const page = await ctx.newPage();
  await page.goto(`${LIVE}/crm/customers/${encodeURIComponent(cust.id)}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(3500);
  const body = await page.locator('main').innerText().catch(() => '');
  check('页面有「最近动态」卡', body.includes('最近动态'));
  check('页面不再显示「暂无动态记录」', !body.includes('暂无动态记录'));
  await page.screenshot({ path: `${OUT}/01-360-timeline.png`, fullPage: true });

  const pass = results.filter((r) => r.ok).length;
  console.log(`\nA8+A5: ${pass}/${results.length}`);
  if (pass !== results.length) process.exitCode = 1;
} finally {
  await b.close();
}
