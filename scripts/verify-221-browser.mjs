/**
 * 221 S5 验收：工作台「工具调试」入口（真 Chrome）。
 *
 * 跑法：node scripts/verify-221-browser.mjs
 *
 * 验五件事：
 *   0. 默认（无 `?debug=1`）**不显示**工具调试条 —— 2026-11-29 改成开发者开关
 *   1. `/chat?debug=1` 有工具调试开关，且只列出本组织已启用应用
 *   2. 打开调试模式后 sessionStorage 记录选择
 *   3. 发消息时请求体带工具上下文前缀（拦截 /api/messages）
 *   4. 关掉调试模式后不再注入
 *   5. 组织关闭应用后，调试开关里不再出现该应用
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.VERIFY_BASE || 'http://127.0.0.1:8787';
const SLUG = 'social-growth';
const APP_ID = 'app_b013e8ab';
const ORG = 'sanshi';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const db = new DatabaseSync(cfg.db.path);
const enableBefore = db.prepare('SELECT status FROM org_app_enables WHERE org_id=? AND app_id=?').get(ORG, APP_ID);
if (!enableBefore) { console.error('缺少 sanshi 启用行'); process.exit(1); }

let exitCode = 0;
let browser;
try {
  const login = await fetch(`${BASE}/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'dev_sales', org_id: ORG }),
  });
  const cookie = (login.headers.getSetCookie?.() || []).map((s) => s.split(';')[0]).find((s) => s.startsWith('base_sid=')) || '';

  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: 'base_sid', value: cookie.split('=')[1], domain: '127.0.0.1', path: '/' }]);
  const page = await ctx.newPage();

  // 0. 默认不显示（2026-11-29：改成 ?debug=1 开发者开关，普通成员不该看到）
  await page.goto(`${BASE}/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  check('默认不显示工具调试条', await page.locator('[data-testid="tool-debug-bar"]').count() === 0,
    `count=${await page.locator('[data-testid="tool-debug-bar"]').count()}`);

  await page.goto(`${BASE}/chat?debug=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  // 1. 开关存在且列出应用
  const bar = page.locator('[data-testid="tool-debug-bar"]');
  check('工作台有工具调试开关', await bar.count() > 0, `count=${await bar.count()}`);
  const option = bar.locator(`[data-tool-slug="${SLUG}"]`);
  check('只列本组织已启用应用', await option.count() > 0, await bar.innerText().catch(() => ''));

  // 2. 打开调试
  if (await option.count()) {
    await option.click();
    await page.waitForTimeout(500);
    check('调试选择已记录', await page.evaluate(() => sessionStorage.getItem('sanshi:toolDebugApp')) === SLUG,
      String(await page.evaluate(() => sessionStorage.getItem('sanshi:toolDebugApp'))));

    // 3. 发消息拦截请求体
    const sent = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/messages') && r.method() === 'POST') {
        try { sent.push(JSON.parse(r.postData() || '{}')); } catch { /* ignore */ }
      }
    });
    const input = page.locator('textarea').first();
    if (await input.count()) {
      await input.fill('列出我的社媒账号');
      await input.press('Enter');
      await page.waitForTimeout(1200);
      const body = sent[sent.length - 1];
      check('消息带工具上下文前缀', String(body?.content || '').includes('social-growth') && String(body?.content || '').includes('工具'),
        String(body?.content || '').slice(0, 120));
    } else {
      check('消息带工具上下文前缀', false, '找不到输入框');
    }

    // 4. 关闭调试
    const off = page.locator('[data-testid="tool-debug-off"]');
    if (await off.count()) {
      await off.click();
      await page.waitForTimeout(400);
      check('关闭后选择清除', await page.evaluate(() => sessionStorage.getItem('sanshi:toolDebugApp')) === null);
    } else check('关闭后选择清除', false, '找不到关闭按钮');
  } else {
    check('调试选择已记录', false, '找不到应用选项');
    check('消息带工具上下文前缀', false, '前置失败');
    check('关闭后选择清除', false, '前置失败');
  }

  // 5. 组织关闭应用后开关里不再出现
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run('revoked', ORG, APP_ID);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const after = page.locator('[data-testid="tool-debug-bar"] [data-tool-slug="social-growth"]');
  check('关闭应用后调试入口消失', await after.count() === 0, `count=${await after.count()}`);
  db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run(enableBefore.status, ORG, APP_ID);
} catch (err) {
  console.error('FAIL  异常：' + err.message);
  results.push({ name: '异常', pass: false, detail: err.message });
} finally {
  try { db.prepare('UPDATE org_app_enables SET status=? WHERE org_id=? AND app_id=?').run(enableBefore.status, ORG, APP_ID); } catch { /* ignore */ }
  try { await browser?.close(); } catch { /* ignore */ }
  try { db.close(); } catch { /* ignore */ }
}

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} 通过`);
if (passed !== results.length) exitCode = 1;
process.exit(exitCode);
