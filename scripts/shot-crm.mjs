/**
 * 浏览器实测：标准 CRM 智能应用（docs/weave/61 号，底座独立模块只读）。
 *
 * 副本演练：复制库 → config 指向副本 → 起临时实例（serve web/dist 新前端）→
 * Playwright 登录 sszz/admin、打开 /app/crm、断言默认客户列表渲染真实数据 →
 * 逐个点联系人/商机/销售漏斗/AI工作台导航断言 → 截图 →
 * 再验 sanshi 登录只见自己数据 → finally 恢复配置、删副本、关子进程、关浏览器。
 * 不碰 8787 和真库。
 *
 *   node scripts/shot-crm.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-shot-crm.db';
const testDb = path.join(root, testDbRel);
// 避开 Docker 端口转发占用的 8800–8831 段。
const PORT = Number(process.env.VERIFY_PORT || (8900 + Math.floor(Math.random() * 90)));
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT_DIR = path.join(root, '.shots');
const CHROME = process.env.CHROME
  || 'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });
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
let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
async function getSid(username, orgId) {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: orgId }),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
}
async function openPage(sid) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
  const page = await ctx.newPage();
  // 引擎 3001 因 Docker daemon 挂掉不可用，AuthGuard 的 /api/auth/me 会 503 → 弹回登录页。
  // 这里只 mock 与 CRM 无关的「登录态」请求，让前端壳放行；CRM 数据端点仍走真实副本实例。
  const fakeUser = {
    user_id: currentOrgIsSszz ? 'u_admin' : 'dev_admin',
    username: currentOrgIsSszz ? 'admin' : 'dev_admin',
    org_id: currentOrgIsSszz ? 'sszz' : 'sanshi',
    role: 'admin', setupStatus: { needsSetup: false }, initialized: true,
  };
  await page.route('**/api/auth/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }) }));
  await page.route('**/api/appearance**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }));
  // 前端 auth subscribe 会用假用户去 /admin/v1/session 兑换底座会话，
  // 真实兑换会按 org 重签 cookie、覆盖我注入的 sszz 会话 → mock 掉，保持注入的会话不变。
  await page.route('**/admin/v1/session*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  return { ctx, page, errors };
}

// openPage 需要知道当前是不是 sszz：用一个模块级标记（在调用前设置）
let currentOrgIsSszz = true;

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error(`临时实例 :${PORT} 没起来：\n` + log.slice(-1500));

    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    // ── sszz：默认客户列表 + 逐个业务导航 ──
    console.log('\n[1] sszz CRM 页面（默认客户列表）');
    const sidSszz = await getSid('admin', 'sszz');
    check('sszz 登录拿到 sid', !!sidSszz);
    const { ctx, page, errors } = await openPage(sidSszz);
    await page.goto(BASE + '/app/crm', { waitUntil: 'domcontentloaded' });
    await page.locator('text=CRM 客户管理').first().waitFor({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1800);

    const bodyText = await page.locator('body').innerText();
    check('页面标题 CRM 客户管理', bodyText.includes('CRM 客户管理'));
    check('双组导航-业务数据', bodyText.includes('业务数据'));
    check('双组导航-智能能力', bodyText.includes('智能能力'));
    check('导航含客户（商家）', bodyText.includes('客户（商家）'));
    check('导航含联系人', bodyText.includes('联系人'));
    check('导航含商机', bodyText.includes('商机'));
    check('导航含销售漏斗', bodyText.includes('销售漏斗'));
    check('导航含 AI工作台', bodyText.includes('AI工作台'));
    check('显示真实数据标记', bodyText.includes('真实数据'));
    // 默认落点 = 客户列表，首屏就应读到真实客户
    check('默认客户列表读到 Nordwind', bodyText.includes('Nordwind'));
    check('默认客户列表读到 BluePeak', bodyText.includes('BluePeak'));
    check('默认客户列表读数 5 个', bodyText.includes('共 5 个'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'app-crm-real-data.png'), fullPage: false });
    console.log('  截图：.shots/app-crm-real-data.png（默认客户列表）');

    // 点客户行看详情
    console.log('\n[2] 点客户看详情（联系人 + 商机）');
    await page.getByText('德国 Nordwind GmbH', { exact: false }).first().click();
    await page.waitForTimeout(700);
    const detailText = await page.locator('body').innerText();
    check('详情显示客户名', detailText.includes('Nordwind'));
    check('详情含联系人区块', detailText.includes('联系人（'));
    check('详情含商机区块', detailText.includes('商机（'));
    check('详情有返回按钮', detailText.includes('返回客户列表'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'app-crm-detail.png'), fullPage: false });
    console.log('  截图：.shots/app-crm-detail.png');
    await page.getByText('返回客户列表').click();
    await page.waitForTimeout(400);

    // 联系人导航
    console.log('\n[3] 联系人导航');
    await page.getByRole('button', { name: '联系人', exact: true }).click();
    await page.waitForTimeout(500);
    const contactText = await page.locator('body').innerText();
    check('联系人列表读数 2 个', contactText.includes('共 2 个'));
    check('联系人带所属客户名', contactText.includes('Nordwind') || contactText.includes('BluePeak'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'app-crm-contacts.png'), fullPage: false });
    console.log('  截图：.shots/app-crm-contacts.png');

    // 商机导航
    console.log('\n[4] 商机导航');
    await page.getByRole('button', { name: '商机', exact: true }).click();
    await page.waitForTimeout(500);
    const leadText = await page.locator('body').innerText();
    check('商机列表读数 2 个', leadText.includes('共 2 个'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'app-crm-leads.png'), fullPage: false });
    console.log('  截图：.shots/app-crm-leads.png');

    // 销售漏斗导航
    console.log('\n[5] 销售漏斗导航');
    await page.getByRole('button', { name: '销售漏斗', exact: true }).click();
    await page.waitForTimeout(500);
    const funnelText = await page.locator('body').innerText();
    check('漏斗显示阶段', funnelText.includes('线索') && funnelText.includes('报价'));
    check('漏斗显示总数 5', funnelText.includes('5 个客户'));

    // AI工作台对话
    console.log('\n[6] AI工作台对话查客户');
    await page.getByRole('button', { name: 'AI工作台', exact: true }).click();
    await page.waitForTimeout(400);
    await page.getByPlaceholder(/用一句话查询/).fill('查重点客户');
    await page.getByRole('button', { name: '发送' }).click();
    await page.waitForTimeout(900);
    const chatText = await page.locator('body').innerText();
    check('对话返回真实客户名', chatText.includes('Nordwind') && chatText.includes('BluePeak'));
    check('对话只读标记', chatText.includes('只读展示'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'app-crm-real-chat.png'), fullPage: false });
    console.log('  截图：.shots/app-crm-real-chat.png');
    check('无控制台错误', errors.length === 0, errors.join(' | '));
    await ctx.close();

    // ── sanshi：只见自己数据（跨公司隔离）──
    console.log('\n[7] sanshi 跨公司隔离');
    currentOrgIsSszz = false;
    const sidSanshi = await getSid('dev_admin', 'sanshi');
    const s2 = await openPage(sidSanshi);
    await s2.page.goto(BASE + '/app/crm', { waitUntil: 'domcontentloaded' });
    await s2.page.locator('text=CRM 客户管理').first().waitFor({ timeout: 15000 }).catch(() => {});
    await s2.page.waitForTimeout(1800);
    const s2Text = await s2.page.locator('body').innerText();
    check('sanshi 看不到 sszz 的 Nordwind', !s2Text.includes('Nordwind'));
    check('sanshi 默认列表读数 1 个', s2Text.includes('共 1 个'));
    check('sanshi 只见自己客户', s2Text.includes('sanshi 内部测试客户'));
    await s2.ctx.close();

    console.log(`\n===== CRM 浏览器实测：${pass} PASS / ${failCount} FAIL =====`);
    if (failCount) console.log('服务日志尾部：\n' + log.slice(-1500));
  } catch (e) {
    console.error('浏览器实测异常：', e);
    failCount++;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* ignore */ } }
    // Windows 下 SIGTERM 杀不干净 → 用 taskkill /F 强杀进程本身。
    // 绝不能加 /T：脚本由工具子 shell 启动，/T 会误伤父 shell 导致外层 SIGTERM。
    try {
      const { execSync } = await import('node:child_process');
      execSync(`taskkill //PID ${child.pid} //F`, { stdio: 'ignore' });
    } catch { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    fs.writeFileSync(cfgPath, origText);
    try { fs.unlinkSync(testDb); } catch { /* ignore */ }
    console.log('[cleanup] 浏览器/临时实例已关、配置已恢复、副本已删');
  }
  process.exitCode = failCount ? 1 : 0;
})();
