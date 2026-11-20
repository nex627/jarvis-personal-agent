/**
 * 三层产品命名门禁（docs/89）：智能平台 / 智能组织 / 智能应用
 *
 * A. 静态：三个落点的标题字符串锁死，防止回退到"管理后台"
 * B. 浏览器实测：/chat/main 场域品牌名 = 三施智能组织（不读配置里的"管理后台"）
 *
 * 副本演练：复制库 → 临时端口 → 测完恢复配置/删副本/关进程。
 *   node scripts/verify-naming.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';
import { chromium } from 'playwright';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-verify-naming.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (9060 + Math.floor(Math.random() * 30)));
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT_DIR = path.join(root, '.shots');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

(async () => {
  /* ── A. 静态门禁 ─────────────────────────────────────────────────── */
  console.log('[A] 三层命名的静态字符串');
  const consoleLayout = read('web/src/components/console/ConsoleLayout.tsx');
  check('智能平台：ConsoleLayout 侧栏 = 三施智能平台',
    /三施智能平台/.test(consoleLayout) && !/智能管理后台/.test(consoleLayout));

  const consoleLogin = read('web/src/pages/console/ConsoleLoginPage.tsx');
  check('智能平台：登录页标题/按钮已改平台名',
    /document\.title = '三施智能平台'/.test(consoleLogin)
    && /进入智能平台/.test(consoleLogin) && !/管理后台/.test(consoleLogin));

  const tenant = read('web/src/config/tenant.ts');
  check('智能组织：sceneBrandName 定义 /chat → 三施智能组织',
    /sceneBrandName/.test(tenant) && /三施智能组织/.test(tenant) && /startsWith\('\/chat'\)/.test(tenant));

  const sidebar = read('web/src/components/layout/UnifiedSidebar.tsx');
  check('智能组织：UnifiedSidebar 品牌区接 sceneBrandName',
    /sceneBrandName\(/.test(sidebar) && /\{brandName\}/.test(sidebar));

  const appLayout = read('web/src/components/layout/AppLayout.tsx');
  check('智能组织：document.title 接 sceneBrandName',
    /sceneBrandName\(location\.pathname/.test(appLayout) && !/tenantBrandName\(\)/.test(appLayout));

  // 智能应用侧栏头是配方应用名，与品牌名无关 —— 确认没被误改成组织/平台名
  const factoryNav = read('web/src/factory/GenericAppPage.tsx');
  check('智能应用：侧栏头仍用配方应用名（未被改名污染）',
    /recipe\.meta\.title/.test(factoryNav) && !/三施智能组织|三施智能平台/.test(factoryNav));

  /* ── B. 浏览器实测（副本演练）──────────────────────────────────── */
  fs.copyFileSync(path.join(root, cfg.db.path), testDb);
  cfg.db.path = testDbRel;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

  const child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  let browser = null;
  try {
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error(`临时实例 :${PORT} 没起来：\n` + log.slice(-1200));
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    const r = await fetch(BASE + '/dev/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
    });
    const sid = (r.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
    await bootstrapPerm(BASE, `base_sid=${sid}`);

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // appearance 注入"管理后台"——正是要被场域覆盖的那个值
    await page.route('**/api/config/appearance/public', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ appName: '管理后台' }),
    }));
    await page.route('**/api/auth/**', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ success: true, user: { user_id: 'u_admin', username: 'admin', org_id: 'sszz', role: 'admin', setupStatus: { needsSetup: false } }, setupStatus: { needsSetup: false } }),
    }));
    await page.route('**/admin/v1/session*', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
    }));

    console.log('\n[B] 浏览器实测：/chat/main 智能组织场域');
    await page.goto(BASE + '/chat/main', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const bodyText = await page.locator('body').innerText();
    const docTitle = await page.title();
    check('侧栏品牌显示「三施智能组织」', bodyText.includes('三施智能组织'), bodyText.slice(0, 200));
    check('浏览器标题含「三施智能组织」', docTitle.includes('三施智能组织'), docTitle);
    check('未被配置的「管理后台」覆盖', !/管理后台/.test(bodyText.split('\n').slice(0, 8).join(' ')), bodyText.slice(0, 200));
    check('无运行时异常', errors.length === 0, errors.join(' | '));
    await page.screenshot({ path: path.join(SHOT_DIR, 'w3.9-org-brand.png'), fullPage: true });

    await ctx.close();
    console.log(`\n结果：${pass} PASS / ${failCount} FAIL`);
    if (failCount) process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    try { fs.unlinkSync(testDb); } catch { /* noop */ }
  }
})().catch((e) => {
  console.error('实测异常：', e);
  fs.writeFileSync(cfgPath, origText);
  try { fs.unlinkSync(testDb); } catch { /* noop */ }
  process.exitCode = 1;
});
