/**
 * 219 §9.10 浏览器验收：真 Chrome 走「登录 → 应用市场 → 进入 → 授权链」。
 *
 * 跑法：node scripts/verify-219-browser.mjs
 * 为什么需要它：HTTP 断言只能证明反代通、redirect_uri 字符串对，
 * 证明不了平台**接受**这个 redirect_uri，也证明不了普通成员看得到入口。
 */
import { chromium } from 'playwright';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.VERIFY_BASE || 'http://127.0.0.1:8787';
const SLUG = 'social-growth';
const APP_ID = 'app_b013e8ab';
const ORG = 'sanshi';

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function loginAs(username) {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, org_id: ORG }),
  });
  const cookie = (r.headers.getSetCookie?.() || [])
    .map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid='));
  if (!cookie) throw new Error(`${username} 登录失败 (${r.status})`);
  return cookie.split('=')[1];
}

async function walkIn(ctx, username) {
  const page = await ctx.newPage();
  const http = [];
  const consoleErrors = [];
  page.on('response', (q) => {
    if (q.status() >= 400) http.push(`${q.status()} ${new URL(q.url()).pathname}`);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 140));
  });

  await page.goto(BASE + '/apps', { waitUntil: 'networkidle' }).catch(() => {});
  const link = page.locator(`a[href="/app/${SLUG}/"]`).first();
  check(`${username}：应用市场有「进入」`, (await link.count()) > 0);
  if (!(await link.count())) { await page.close(); return; }

  await link.click();
  // 授权链：/app/... → /auth/start → /sdk/v1/authorize → /auth/callback → /app/...
  await page.waitForURL(new URL(`/app/${SLUG}/`, BASE).href, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const url = page.url();
  const text = (await page.locator('body').innerText()).slice(0, 700);
  const mounted = new URL(`/app/${SLUG}/`, BASE).href;
  check(`${username}：落到应用（无二次登录/授权错误）`,
    url.startsWith(mounted) && text.includes('社媒运营') &&
      !text.includes('origin_denied') && !text.includes('换票失败') && !text.includes('请输入用户名'),
    `${url} | ${text.replace(/\n/g, ' ').slice(0, 70)}`);

  // 首屏未拿到 sg_sid 时应用 API 回 401 是授权链的起点，属预期；
  // 真正要看的是授权完成后，带最终 cookie 的 API 是否 200。
  const api = await page.evaluate(async (p) => {
    const r = await fetch(p + 'api/accounts', { credentials: 'same-origin' });
    return { status: r.status, body: (await r.text()).slice(0, 100) };
  }, mounted);
  check(`${username}：授权后应用 API 200`, api.status === 200,
    `status=${api.status}, ${api.body.replace(/\n/g, ' ')}`);

  const fatal = http.filter((x) => /^400 .*authorize|^.*换票失败/.test(x));
  check(`${username}：无授权链 400`, fatal.length === 0, fatal.join(', ') || '无');
  console.log(`     4xx 记录（供排查，非断言）: ${http.join(' | ') || '无'}`);
  console.log(`     控制台错误（供排查，非断言）: ${consoleErrors.slice(0, 4).join(' | ') || '无'}`);
  await page.close();
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const db = new DatabaseSync(cfg.db.path);
const before = db.prepare('SELECT status FROM org_app_enables WHERE org_id = ? AND app_id = ?').get(ORG, APP_ID);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });

try {
  for (const username of ['dev_sales', 'dev_admin']) {
    const ctx = await browser.newContext();
    await ctx.addCookies([{
      name: 'base_sid', value: await loginAs(username), domain: '127.0.0.1', path: '/',
    }]);
    await walkIn(ctx, username);
    await ctx.close();
  }

  // 门禁前移：关闭应用后，直敲集成地址应 403（浏览器 + cookie）
  const ctx = await browser.newContext();
  await ctx.addCookies([{
    name: 'base_sid', value: await loginAs('dev_sales'), domain: '127.0.0.1', path: '/',
  }]);
  db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run('revoked', ORG, APP_ID);
  const denied = await ctx.request.get(`${BASE}/app/${SLUG}/`);
  db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run('active', ORG, APP_ID);
  check('关闭应用后集成地址 403', denied.status() === 403, `status=${denied.status()}`);
  await ctx.close();
} catch (err) {
  check('异常', false, err.message);
} finally {
  try { db.prepare('UPDATE org_app_enables SET status = ? WHERE org_id = ? AND app_id = ?').run(before.status, ORG, APP_ID); } catch {}
  db.close();
  await browser.close();
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} passed`);
if (passed !== results.length) process.exitCode = 1;
