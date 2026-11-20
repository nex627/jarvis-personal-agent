/**
 * 智能应用归类门禁（docs/92 §九）。
 *
 * 口径变了：不再按"ERP 业务套件 / 独立智能应用"分两组展示，而是
 * **origin=odoo 的配方一律视为「模块」，列表上只出现一张「智能ERP」卡**，
 * 模块在 `/apps/erp` 里按需启用。
 *
 * A. 静态：锁住归类逻辑——按 origin 判定（不写死名单）、聚合卡、跳转、两页共用数据源。
 * B. 浏览器实测：副本实例打开 /apps，断言只有一张智能ERP 卡、crm/sale 不再各自成卡；
 *    点进去断言 /apps/erp 里两个模块都在。
 *
 * 副本演练：复制底座库 → 临时端口（serve web/dist）→ bootstrapPerm → Playwright →
 * finally 恢复配置、删副本、关进程、关浏览器。不碰 8787 真库。
 *
 *   node scripts/verify-app-grouping.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-app-grouping.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (9120 + Math.floor(Math.random() * 30)));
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
  console.log('[A] 智能ERP 归类的静态契约');
  const src = read('web/src/pages/AppsPage.tsx');
  const erpSrc = read('web/src/pages/erp/SmartErpPage.tsx');
  const hookSrc = read('web/src/hooks/useFactoryApps.ts');
  const appSrc = read('web/src/App.tsx');

  check('两页共用一份数据源（不各拉一遍）',
    /useFactoryApps/.test(src) && /useFactoryApps/.test(erpSrc) && /export function useFactoryApps/.test(hookSrc));
  check('调 /factory/recipes 拿底座来源（零后端改动）',
    /app\/factory\/recipes/.test(hookSrc) && /Promise\.all/.test(hookSrc));
  check('按 origin 判定是否 ERP，不写死应用名单',
    /isErpOrigin/.test(hookSrc) && /['"]odoo['"]/.test(hookSrc)
      && !/app_key\s*===\s*['"]crm['"]/.test(src + erpSrc));
  check('列表用聚合卡（智能ERP 一张），不再两组并列',
    /智能ERP/.test(src) && /打开智能ERP/.test(src) && !/ERP 业务套件/.test(src));
  check('聚合卡按 origin 收模块',
    /erpModules\s*=\s*rows\.filter/.test(src) && /isErpOrigin\(origins\[r\.app_key\]\)/.test(src));
  check('ERP 页只列 ERP 模块，且模块页留在 ERP 命名空间（docs/92 §九′）',
    /isErpOrigin\(origins\[r\.app_key\]\)/.test(erpSrc)
      && /\/apps\/erp\/\$\{encodeURIComponent\(row\.app_key\)\}/.test(erpSrc)
      && !/\/app\/f\/\$\{row\.app_key\}/.test(erpSrc));
  check('路由挂 /apps/erp（与老 /erp 区分），且模块页是 /apps/erp/:appKey',
    /path="\/apps\/erp"/.test(appSrc) && /path="\/apps\/erp\/:appKey"/.test(appSrc)
      && /SmartErpPage/.test(appSrc) && /const ErpPage = lazy/.test(appSrc));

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

    // 确保 crm/sale 在副本库里是 published（否则聚合卡显示"未启用"、按钮禁用）
    for (const k of ['crm', 'sale']) {
      await fetch(`${BASE}/base-sdk/v1/app/factory/apps/${k}/publish`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `base_sid=${sid}` }, body: '{}',
      });
    }

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // mock 前端认证，避免 /apps 被 AppLayout 重定向到登录页
    const fakeUser = {
      user_id: 'u_admin', username: 'admin', org_id: 'sszz',
      role: 'admin', setupStatus: { needsSetup: false }, initialized: true,
    };
    await page.route('**/api/auth/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }) }));
    await page.route('**/api/appearance**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }));
    await page.route('**/admin/v1/session*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));

    console.log('\n[B] 浏览器实测：/apps 上只有一张智能ERP 卡');
    await page.goto(BASE + '/apps', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const bodyText = await page.locator('body').innerText();

    check('出现「智能ERP」聚合入口',
      bodyText.includes('智能ERP') && bodyText.includes('打开智能ERP'), bodyText.slice(0, 400));
    check('不再有「ERP 业务套件」分组',
      !bodyText.includes('ERP 业务套件'), bodyText.slice(0, 400));
    check('聚合卡上标出模块（客户管理 / 订单管理）',
      bodyText.includes('客户管理') && bodyText.includes('订单管理'), bodyText.slice(0, 600));

    const erpBtn = page.getByRole('button', { name: '打开智能ERP' });
    check('列表上只有一张智能ERP 卡（不是两张应用卡）',
      (await erpBtn.count()) === 1, String(await erpBtn.count()));
    await page.screenshot({ path: path.join(SHOT_DIR, 'w5.1-apps-smart-erp.png'), fullPage: true });

    console.log('\n[C] 浏览器实测：/apps/erp 模块导航');
    await erpBtn.click();
    await page.waitForTimeout(2000);
    const erpText = await page.locator('body').innerText();

    check('跳进 /apps/erp', page.url().includes('/apps/erp'), page.url());
    check('ERP 页列出两个模块',
      erpText.includes('客户管理') && erpText.includes('订单管理'), erpText.slice(0, 600));
    const moduleBtns = page.getByRole('button', { name: '打开模块' });
    check('每个模块都能打开', (await moduleBtns.count()) === 2, String(await moduleBtns.count()));
    check('ERP 页说明为什么合并（一套底座）',
      erpText.includes('一套底座') && erpText.includes('模块按需启用'), erpText.slice(0, 700));
    check('无运行时异常', errors.length === 0, errors.join(' | '));
    await page.screenshot({ path: path.join(SHOT_DIR, 'w5.2-smart-erp-modules.png'), fullPage: true });

    console.log('\n[D] 浏览器实测：模块在 ERP 内切换，不跳出去');
    await moduleBtns.first().click();
    await page.waitForTimeout(2600);
    check('模块页 URL 在 /apps/erp/:appKey 下（不是 /app/f/:appKey）',
      /\/apps\/erp\/[a-z0-9-]+/.test(page.url()) && !page.url().includes('/app/f/'), page.url());

    const shellText = await page.locator('body').innerText();
    check('左栏有「智能ERP · 模块」标头与「模块总览」入口',
      shellText.includes('智能ERP · 模块') && shellText.includes('模块总览'), shellText.slice(0, 500));
    check('左栏能切到兄弟模块（客户管理 / 订单管理 同时可见）',
      shellText.includes('客户管理') && shellText.includes('订单管理'), shellText.slice(0, 700));
    check('不再挂独立应用外壳（"智能应用 · 配方驱动"）',
      !shellText.includes('智能应用 · 配方驱动'), shellText.slice(0, 500));

    await page.getByRole('button', { name: '订单管理' }).first().click();
    await page.waitForTimeout(2400);
    check('切模块后仍在 ERP 命名空间内，且换了 appKey',
      /\/apps\/erp\/sale\b/.test(page.url()) && !page.url().includes('/app/f/'), page.url());
    check('切模块无运行时异常', errors.length === 0, errors.join(' | '));
    await page.screenshot({ path: path.join(SHOT_DIR, 'w5.3-erp-module-shell.png'), fullPage: true });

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
