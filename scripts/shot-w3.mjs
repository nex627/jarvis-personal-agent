/**
 * W3 第 0 步交付截图：用户 ↔ Odoo 账号绑定（66 号 §13）
 *
 * ⚠️ **已失效，不要跑**：11-18 14:41 用户判定「不该让人从前台配账号关系，只配权限」，
 * 绑定表格已从 /org/permissions 撤下，改为服务端按邮箱自动匹配（66 号 §14.0）。
 * 本脚本保留仅作历史留档（当时的界面证据在 .shots/w3/01~02），当前口径用 scripts/shot-perm.mjs。
 *
 *   node scripts/shot-w3.mjs
 *
 * 打在**已部署的 8787**（真实登录，因为 /org/* 在 AuthGuard requireAdmin 后面，
 * mock 身份进不去）。这一段是**真操作**：手工把 dev_sales 绑到 Odoo 的 hc.sales，
 * 截完再解绑还原 —— 不靠伪数据摆拍，否则"能绑"这件事没有证据。
 *
 * 产物：.shots/w3/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const SHOT_DIR = path.join(root, '.shots', 'w3');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
const TARGET_USER = 'dev_sales';
const TARGET_UID = 8; // Odoo hc.sales（三施智造销售专员）

fs.mkdirSync(SHOT_DIR, { recursive: true });

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

/** 用 DEV 会话直接调接口：只用于收尾还原 */
async function devCookie() {
  const r = await fetch(LIVE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'niuguangzu', org_id: 'sanshi' }),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

(async () => {
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    const loginRes = await ctx.request.post(LIVE + '/api/auth/login', {
      data: { username: 'niuguangzu', password: 'Sanshi@2026' },
    });
    const setCookie = loginRes.headers()['set-cookie'] || '';
    const sid = /happyclaw_session=([^;]+)/.exec(setCookie)?.[1];
    check('真实登录拿到 happyclaw_session', Boolean(sid));
    if (sid) await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(LIVE + '/org/permissions', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    const t0 = await page.innerText('body').catch(() => '');
    check('页面打开（没被守卫踢回 /chat）', /用户 ↔ Odoo 账号/.test(t0),
      t0.slice(0, 140).replace(/\s+/g, ' '));
    check('顶部有「已绑定 N / M」计数', /已绑定\s*\d+\s*\/\s*\d+/.test(t0));
    check('未绑定的成员显示「未绑定」而不是中间态', /未绑定/.test(t0));
    check('有邮箱输入框（自动匹配的输入口）', await page.locator('input[placeholder="name@company.com"]').count() > 0);
    check('有「按邮箱自动匹配」按钮', await page.locator('button:has-text("按邮箱自动匹配")').count() === 1);

    await page.screenshot({ path: path.join(SHOT_DIR, '01-odoo-bind-unmapped.png') });

    // ── 真操作：手工绑一个人 ──────────────────────────────────────────
    // 不能按 hasText 找行：下拉里会出现「已被 u_dev_sales 占用」，别人的行也会命中。
    // 按第一列（成员名）精确匹配，且每次重新解析（重载后行序会变）。
    const findRow = async () => {
      const rows = page.locator('tbody tr');
      const n = await rows.count();
      for (let i = 0; i < n; i += 1) {
        const t = (await rows.nth(i).locator('td').first().innerText()).trim();
        if (t.startsWith(TARGET_USER)) return rows.nth(i);
      }
      return null;
    };
    const before = await findRow();
    check('表里找到目标成员', Boolean(before));
    await before.locator('select').selectOption(String(TARGET_UID));
    await page.waitForTimeout(200);
    await before.locator('button:has-text("绑定")').first().click();
    await page.waitForTimeout(2000);

    const after = await findRow();
    const rowText = after ? await after.innerText().catch(() => '') : '';
    check('手工绑定成功：行内变成「已绑定」', /已绑定/.test(rowText), rowText.replace(/\s+/g, ' ').slice(0, 120));
    check('显示 Odoo 账号与来源「手工绑定」', /hc\.sales/.test(rowText) && /手工绑定/.test(rowText),
      rowText.replace(/\s+/g, ' ').slice(0, 140));
    check('页面无 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

    await page.screenshot({ path: path.join(SHOT_DIR, '02-odoo-bind-bound.png') });
    await ctx.close();

    // ── 还原：把刚才的绑定解掉，别给真库留脏数据 ──────────────────────
    const cookie = await devCookie();
    const un = await fetch(LIVE + '/base-sdk/v1/app/perm/odoo-unbind', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: 'sanshi', user_id: 'u_dev_sales' }),
    });
    check('截图后已解绑还原', un.status === 200, `status=${un.status} ${(await un.text()).slice(0, 120)}`);

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL　截图目录：${path.relative(root, SHOT_DIR)}`);
    if (failCount) process.exitCode = 1;
  } catch (e) {
    failCount++;
    console.log('  FAIL 异常中断：' + (e && e.message));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
})();
