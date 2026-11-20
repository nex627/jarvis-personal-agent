/**
 * W3 交付截图：应用角色与三档数据范围（66 号 §十 / §14.9）
 *
 *   node scripts/shot-perm.mjs
 *
 * 打在**已部署的 8787**上，用 /dev/login 拿 base_sid（不依赖账号密码），
 * 前端 AuthGuard 的 /api/auth/** 用假身份兜住（与 verify-shell 同一套做法）。
 *
 * 四张图对应四种视角，不摆拍：
 *   01 应用角色页（管理员）—— 已授予 / 未授予 / 缺邮箱三种状态同屏
 *   02 销售视角列表 —— 顶部明说「只显示你自己的数据」，行数确实只有自己的
 *   03 只读视角详情 —— 没有保存按钮，只有「只读查看」
 *   04 负责人视角详情 —— 有保存按钮（同一页面，差别只来自服务端 actions）
 *
 * 图为**真操作**产生的状态：先用接口授予角色/补邮箱，再截图。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const SHOT_DIR = path.join(root, '.shots', 'w3');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const ORG = 'sanshi';
const ADMIN = 'niuguangzu';
const SALES = 'dev_sales';
const ADMIN_UID = 'u_8c379be4';
const SALES_UID = 'u_dev_sales';

fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function devLogin(username) {
  const r = await fetch(LIVE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: ORG }),
  });
  const raw = r.headers.get('set-cookie') || '';
  const sid = (/base_sid=([^;]+)/.exec(raw) || [])[1];
  if (!sid) throw new Error(`登录失败：${username}`);
  return sid;
}

async function realLogin(username, password) {
  const r = await fetch(LIVE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const sid = (/happyclaw_session=([^;]+)/.exec(r.headers.get('set-cookie') || '') || [])[1];
  if (!sid) throw new Error('真实登录失败：' + username);
  return sid;
}

async function api(sid, method, p, body) {
  const headers = { cookie: `base_sid=${sid}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(LIVE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null;
  try { j = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, body: j };
}

/** 每个视角一个新 context：同一浏览器里 cookie 互不干扰 */
async function openAs(browser, sid, who, { cookieName = 'base_sid', mockAuth = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: cookieName, value: sid, domain: '127.0.0.1', path: '/' }]);
  if (mockAuth) {
  const fakeUser = {
    user_id: who.user_id, username: who.username, org_id: ORG, role: who.role,
    setupStatus: { needsSetup: false }, initialized: true,
  };
  await ctx.route('**/api/auth/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }),
  }));
  await ctx.route('**/api/appearance**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await ctx.route('**/admin/v1/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { ctx, page, errors };
}

(async () => {
  let browser = null;
  try {
    // 管理页在 requireAdmin 后面，走真实登录（base_sid 过不了那道守卫）
    const adminSid = await realLogin(ADMIN, 'Sanshi@2026');
    const adminDevSid = await devLogin(ADMIN);
    const salesSid = await devLogin(SALES);

    // ── 用接口造出"已授予 / 只读 / 已就绪"的状态（真操作，不摆拍）────────
    // 管理员本人：负责人 + 全组织（否则连自己都进不去，这是失败关闭的代价）
    for (const app of ['crm', 'sale']) {
      await api(adminDevSid, 'POST', '/base-sdk/v1/app/perm/grant', {
        org_id: ORG, app_key: app, user_id: ADMIN_UID, role_keys: ['owner'], teams: [],
      });
      await api(adminDevSid, 'POST', '/base-sdk/v1/app/perm/override', {
        org_id: ORG, app_key: app, user_id: ADMIN_UID, granted: true, reason: '组织负责人，需要查看全部业务数据',
      });
    }
    // 销售：crm 可读写但不能推阶段；sale 只读（用来演示"没有保存按钮"）
    await api(adminDevSid, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'crm', user_id: SALES_UID, role_keys: ['sales'], teams: [],
    });
    await api(adminDevSid, 'POST', '/base-sdk/v1/app/perm/grant', {
      org_id: ORG, app_key: 'sale', user_id: SALES_UID, role_keys: ['sales'], teams: [],
    });
    // 补邮箱 → 立刻重跑自动匹配（系统建立身份对应，没有人挑账号）
    await api(adminDevSid, 'POST', '/base-sdk/v1/app/perm/member-email', {
      org_id: ORG, user_id: SALES_UID, email: 'admin@example.com',
    });
    const auto = await api(adminDevSid, 'POST', '/base-sdk/v1/app/perm/odoo-auto', { org_id: ORG });
    check('补邮箱后自动匹配有命中', (auto.body?.matched || []).length > 0, JSON.stringify(auto.body).slice(0, 160));

    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    // ── 01 应用角色页 ────────────────────────────────────────────────────
    const a = await openAs(browser, adminSid, { user_id: ADMIN_UID, username: ADMIN, role: 'admin' }, { cookieName: 'happyclaw_session', mockAuth: false });
    await a.page.goto(LIVE + '/org/permissions', { waitUntil: 'domcontentloaded' });
    await a.page.waitForTimeout(3500);
    const t1 = await a.page.innerText('body').catch(() => '');
    check('权限页打开并显示「应用角色」', /应用角色/.test(t1), t1.slice(0, 120).replace(/\s+/g, ' '));
    check('有应用切换（客户管理 / 销售订单）', /客户管理/.test(t1) && /订单管理/.test(t1));
    check('统计条显示「身份就绪 N/M · 已授予 K 人」', /身份就绪\s*\d+\s*\/\s*\d+/.test(t1));
    check('已授予的角色是"点亮"的（负责人 chip 存在）', /负责人/.test(t1));
    check('未授予的成员显示「未授予」', /未授予/.test(t1));
    await a.page.screenshot({ path: path.join(SHOT_DIR, '01-app-roles.png') });

    // ── 02 销售视角列表 ──────────────────────────────────────────────────
    const s = await openAs(browser, salesSid, { user_id: SALES_UID, username: SALES, role: 'member' });
    await s.page.goto(LIVE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await s.page.waitForTimeout(3500);
    const t2 = await s.page.innerText('body').catch(() => '');
    check('销售能看到列表（不是 403 死页）', /共\s*\d+\s*条/.test(t2), t2.slice(0, 160).replace(/\s+/g, ' '));
    check('顶部说明「只显示你自己的数据」', /只显示你自己的数据/.test(t2));
    check('列表行数等于自己的（5 条）', /共\s*5\s*条/.test(t2), (t2.match(/共\s*\d+\s*条/) || [''])[0]);
    await s.page.screenshot({ path: path.join(SHOT_DIR, '02-sales-self.png') });

    // ── 03 只读详情（sale 只有 read）────────────────────────────────────
    await s.page.goto(LIVE + '/app/f/sale', { waitUntil: 'domcontentloaded' });
    await s.page.waitForTimeout(3000);
    const rows = s.page.locator('div.cursor-pointer');
    check('sale 列表有数据（订单 2 条）', await rows.count() > 0, String(await rows.count()));
    if (await rows.count() > 0) {
      await rows.first().locator('span').first().click();
      await s.page.waitForTimeout(1200);
      const t3 = await s.page.innerText('body').catch(() => '');
      check('只读详情有「只读查看」说明', /只读查看/.test(t3), t3.slice(0, 120).replace(/\s+/g, ' '));
      check('只读详情没有「保存」按钮', await s.page.locator('button:has-text("保存")').count() === 0);
      await s.page.screenshot({ path: path.join(SHOT_DIR, '03-sale-readonly.png') });
    }

    // ── 04 负责人视角：可写 ─────────────────────────────────────────────
    await a.page.goto(LIVE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await a.page.waitForTimeout(3000);
    const adminRows = a.page.locator('div.cursor-pointer');
    check('负责人能看全量（≥5 条）', await adminRows.count() >= 5, String(await adminRows.count()));
    if (await adminRows.count() > 0) {
      await adminRows.first().locator('span').first().click();
      await a.page.waitForTimeout(1200);
      check('负责人详情有「保存」按钮（同一页面，差别只来自 actions）',
        await a.page.locator('button:has-text("保存")').count() > 0);
      await a.page.screenshot({ path: path.join(SHOT_DIR, '04-owner-editable.png') });
    }

    check('全流程无页面级报错', [...a.errors, ...s.errors].filter((e) => !/favicon|401|403|WebSocket|ws:|Failed to load resource/.test(e)).length === 0,
      [...a.errors, ...s.errors].slice(0, 2).join(' | '));
  } catch (e) {
    failCount++;
    console.log('  ✗ 异常：' + (e && e.stack ? e.stack : e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    console.log(`\n合计 ${pass} PASS / ${failCount} FAIL　截图在 .shots/w3/`);
    process.exit(failCount ? 1 : 0);
  }
})();
