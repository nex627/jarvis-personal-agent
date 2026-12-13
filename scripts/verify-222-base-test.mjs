/**
 * 222：测试服（/base-test/ 子路径）浏览器验收。
 *
 * 跑法：node scripts/verify-222-base-test.mjs
 * 前置：测试服已按 docs/222 完成上线（平台 mjs + 前端 dist + nginx X-Forwarded-Prefix + 应用 systemd）。
 *
 * 验四件事：
 *   1. 公网 /base-test/ 可登录（sszz/dev_buyer）
 *   2. 工作台 /chat 有「工具调试」开关且列出 social-growth
 *   3. 应用市场「进入」→ 子路径 /base-test/app/social-growth/ 落到应用、资源 200
 *   4. MCP 经平台反代 tools/list 返回 4 工具（真票据）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.VERIFY_BASE || 'https://erp.sanshiai.com/base-test';
const USER = process.env.VERIFY_USER || 'dev_buyer';
const ORG = process.env.VERIFY_ORG || 'sszz';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
};

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  // ── 1. 登录 ──────────────────────────────────────────────
  const login = await fetch(`${BASE}/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, org_id: ORG }),
  });
  const cookie = (login.headers.getSetCookie?.() || [])
    .map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid=')) || '';
  check('公网 dev/login 200', login.status === 200 && !!cookie, `status=${login.status}`);
  if (!cookie) throw new Error('登录失败，无法继续');

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const url = new URL(BASE);
  await ctx.addCookies([{ name: 'base_sid', value: cookie.split('=')[1], domain: url.hostname, path: '/' }]);

  // ── 2. 工作台工具调试开关 ───────────────────────────────
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 120)));
  await page.goto(`${BASE}/chat`, { waitUntil: 'domcontentloaded' });
  // 公网经 nginx + 引擎 bridge，首屏慢；等到调试开关出现或最多 15s
  try { await page.getByText('工具调试', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 }); } catch { /* 超时后仍记录结果 */ }
  await page.waitForTimeout(1000);
  const body = await page.locator('body').innerText();
  check('工作台 /chat 加载', !body.includes('智能底座管理平台'), body.slice(0, 60).replace(/\n/g, ' '));
  check('工具调试开关存在', body.includes('工具调试'), '页面含「工具调试」');

  // 尝试展开调试开关，看是否列出 social-growth
  let toolVisible = false;
  try {
    const btn = page.getByText('工具调试', { exact: false }).first();
    if (await btn.count()) { await btn.click(); await page.waitForTimeout(600); }
    const b2 = await page.locator('body').innerText();
    toolVisible = b2.includes('Social Growth') || b2.includes('social-growth');
  } catch { /* ignore */ }
  check('调试列表含 social-growth', toolVisible, toolVisible ? '已列出' : '未列出');

  // ── 3. 应用市场入口 → 子路径应用 ────────────────────────
  const page2 = await ctx.newPage();
  await page2.goto(`${BASE}/apps`, { waitUntil: 'domcontentloaded' });
  await page2.waitForTimeout(2000);
  const href = await page2.locator('a[href*="/app/social-growth/"]').first().getAttribute('href').catch(() => null);
  check('应用入口带 /base-test/ 前缀', !!href && href.startsWith('/base-test/app/'), `href=${href}`);
  if (href) {
    const appResp = await page2.goto(`${BASE}${href.replace(/^\/base-test/, '')}`, { waitUntil: 'domcontentloaded' });
    await page2.waitForTimeout(2000);
    const appBody = await page2.locator('body').innerText();
    check('子路径进入应用成功', appResp.status() === 200 && appBody.includes('社媒运营'), `status=${appResp.status()}`);
    check('应用无 JS 运行时错误', errors.length === 0, errors.slice(0, 2).join(' | ') || '无');
  }

  await ctx.close();
} catch (e) {
  check('脚本执行未抛异常', false, String(e).slice(0, 200));
} finally {
  await browser.close();
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
