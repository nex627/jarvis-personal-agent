/**
 * 浏览器实测：通用智能应用工厂（docs/weave/64 号 T2/T3）。
 *
 * 副本演练 → 临时实例（serve 新 web/dist）→ Playwright 注入 sszz 会话 →
 *   /app/f/crm：列表渲染 5 条 Odoo 商机、中文阶段、点详情、漏斗、AI对话；
 *   /app/f/sale：订单模块（仅加配方+映射，前端零改动）也正常出页 → 证明工厂成立；
 *   截图 → finally 恢复配置/删副本/关进程/关浏览器。不碰 8787 和真库。
 *
 *   node scripts/shot-factory.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-shot-factory.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (8920 + Math.floor(Math.random() * 60)));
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
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
async function getSid() {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0].split('=')[1];
}
async function openPage(sid) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addCookies([{ name: 'base_sid', value: sid, domain: '127.0.0.1', path: '/' }]);
  const page = await ctx.newPage();
  const fakeUser = { user_id: 'u_admin', username: 'admin', org_id: 'sszz', role: 'admin', setupStatus: { needsSetup: false }, initialized: true };
  await page.route('**/api/auth/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, user: fakeUser, setupStatus: { needsSetup: false } }) }));
  await page.route('**/api/appearance**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) }));
  await page.route('**/admin/v1/session*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  return { ctx, page, errors };
}

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(BASE + '/')).ok) { up = true; break; } } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error(`临时实例 :${PORT} 没起来：\n` + log.slice(-1500));
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const sid = await getSid();

    console.log('\n[1] /app/f/crm 配方驱动 CRM（Odoo 真实数据）');
    const { ctx, page, errors } = await openPage(sid);
    await page.goto(BASE + '/app/f/crm', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2200);
    const body = await page.locator('body').innerText();
    check('页面标题=客户管理（配方 meta）', body.includes('客户管理'));
    check('双组导航-业务数据', body.includes('业务数据'));
    check('双组导航-智能能力', body.includes('智能能力'));
    check('导航-商机列表', body.includes('商机列表'));
    check('导航-销售漏斗', body.includes('销售漏斗'));
    check('Odoo 真实数据标记', body.includes('Odoo 真实数据'));
    check('配方驱动标记', body.includes('配方驱动'));
    check('读到测试商机【测试】', body.includes('【测试】'));
    check('读到客户名（恒信精密等）', body.includes('恒信精密') || body.includes('华远科技'));
    check('读到金额', body.includes('¥'));
    check('共 5 条', body.includes('共 5 条'));
    check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(SHOT_DIR, 'factory-crm-list.png') });
    console.log('  截图：.shots/factory-crm-list.png');

    console.log('\n[2] 点列表行看详情（配方 detail 视图）');
    await page.getByText('【测试】产线改造方案', { exact: false }).first().click();
    await page.waitForTimeout(600);
    const detail = await page.locator('body').innerText();
    check('详情显示商机名', detail.includes('产线改造方案'));
    check('详情显示中文阶段标签', detail.includes('赢得') || detail.includes('新建'));
    check('详情有返回', detail.includes('返回列表'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'factory-crm-detail.png') });
    console.log('  截图：.shots/factory-crm-detail.png');
    await page.getByText('返回列表').click();
    await page.waitForTimeout(400);

    console.log('\n[3] 销售漏斗（配方 funnel 视图）');
    await page.getByText('销售漏斗', { exact: true }).first().click();
    await page.waitForTimeout(600);
    const funnel = await page.locator('body').innerText();
    check('漏斗标题', funnel.includes('销售漏斗'));
    check('漏斗中文阶段', funnel.includes('新建') && funnel.includes('赢得'));
    check('漏斗条数', funnel.includes('共 5 条'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'factory-crm-funnel.png') });
    console.log('  截图：.shots/factory-crm-funnel.png');

    console.log('\n[4] AI工作台（配方 chat 视图）');
    await page.getByText('AI工作台', { exact: true }).first().click();
    await page.waitForTimeout(500);
    await page.locator('input[placeholder*="查询业务数据"]').fill('查重点客户');
    await page.getByRole('button', { name: '发送' }).click();
    await page.waitForTimeout(800);
    const chat = await page.locator('body').innerText();
    check('对话有用户消息', chat.includes('查重点客户'));
    check('对话返回真实数据', chat.includes('查到 5 条'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'factory-crm-chat.png') });
    console.log('  截图：.shots/factory-crm-chat.png');
    await ctx.close();

    console.log('\n[5] T3：/app/f/sale 订单模块（零代码新增）');
    const { ctx: ctx2, page: page2, errors: errors2 } = await openPage(sid);
    await page2.goto(BASE + '/app/f/sale', { waitUntil: 'domcontentloaded' });
    await page2.waitForTimeout(2000);
    const sale = await page2.locator('body').innerText();
    check('订单页标题（配方 meta）', sale.includes('订单管理'));
    check('订单导航-订单列表', sale.includes('订单列表'));
    check('读到真实订单号', sale.includes('S00153') || sale.includes('S00155'));
    check('读到中文状态草稿', sale.includes('草稿'));
    check('读到订单金额', sale.includes('¥'));
    check('订单页无 console 错误', errors2.length === 0, errors2.slice(0, 2).join(' | '));
    await page2.screenshot({ path: path.join(SHOT_DIR, 'factory-sale-list.png') });
    console.log('  截图：.shots/factory-sale-list.png');
    await ctx2.close();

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
