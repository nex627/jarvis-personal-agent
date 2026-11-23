/**
 * 样例数据回退验收（docs/145 §3.1 / §5 第三层 #3）
 *
 * 目标：本地真实库为空的六个模块，页面不再空着——接口 GET 返回空集时，
 * 客户端按登记表换成样例，并在顶部给出「样例数据」通栏，明确不是真实业务。
 *
 * 断言分两类：
 *   1. 该出现的在：报价单 / 项目 / 单证 / 收付款 / 邮件活动 / 内容任务 的样例行；
 *   2. 不该出现的别乱来：有真实数据的页面（销售订单）不挂样例通栏；
 *      关掉回退（localStorage demo-fallback=0）后，页面回到空态、通栏消失。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/demofallback';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1920, height: 1000 } });
const r = await ctx.request.post(LIVE + '/api/auth/login', {
  data: { username: 'niuguangzu', password: 'Sanshi@2026' },
});
const sid = /happyclaw_session=([^;]+)/.exec(r.headers()['set-cookie'] || '')?.[1];
await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(String(e)));

async function open(path, waitFor) {
  await page.goto(LIVE + path, { waitUntil: 'domcontentloaded' });
  if (waitFor) {
    await page.waitForFunction((needle) => document.body.innerText.includes(needle), waitFor, {
      timeout: 15000,
    });
  } else {
    await page.waitForTimeout(1800);
  }
  await page.waitForTimeout(400);
}

const bodyText = () => page.evaluate(() => document.body.innerText);
const bannerText = () =>
  page.evaluate(() => {
    const el = document.querySelector('[data-data-state="demo-fallback"]');
    return el ? el.textContent || '' : '';
  });

/* ── 1. 报价单 ─────────────────────────────────────────────── */
await open('/orders/quotes', 'QT-2611-201');
let t = await bodyText();
check('报价：样例行出现（QT-2611-201）', t.includes('QT-2611-201'));
check('报价：客户名出现', t.includes('天津渤海管道工程有限公司'));
check('报价：状态标签含已发送/已接受', t.includes('已发送') && t.includes('已接受'));
let bn = await bannerText();
check('报价：顶部样例通栏', bn.includes('样例数据') && bn.includes('报价单'), bn.slice(0, 40));
await page.screenshot({ path: `${OUT}/01-quotes.png`, fullPage: false });

/* ── 2. 项目交付 ───────────────────────────────────────────── */
await open('/projects', '大口径法兰产线改造');
t = await bodyText();
check('项目：样例行出现', t.includes('大口径法兰产线改造'));
check('项目：客户列出现', t.includes('HANOI STEEL & PIPE JSC'));
check('项目：通栏含项目交付', (await bannerText()).includes('项目交付'));
await page.screenshot({ path: `${OUT}/02-projects.png` });

/* ── 3. 单证：故意不回退，保持真实 ─────────────────────────── */
await open('/documents', 'S00165');
t = await bodyText();
check('单证：真实订单仍在（不回退）', t.includes('S00165') && t.includes('缺单证'));
check('单证：不挂样例通栏（不给真实订单伪造齐套）', (await bannerText()) === '');
await page.screenshot({ path: `${OUT}/03-documents-real.png` });

/* ── 4. 收付款流水 ─────────────────────────────────────────── */
await open('/finance/payments', 'TT2611200089');
t = await bodyText();
check('收付款：收款流水出现', t.includes('TT2611200089'));
check('收付款：付款流水出现', t.includes('江苏永盛管件'));
check('收付款：通栏含收付款流水', (await bannerText()).includes('收付款流水'));
await page.screenshot({ path: `${OUT}/04-payments.png` });

/* ── 5. 邮件活动 ───────────────────────────────────────────── */
await open('/email-business');
// 活动表在「营销活动」页签里，默认落在总览，需要切一下
await page.getByRole('button', { name: /^营销活动/ }).first().click();
await page.waitForFunction(
  () => document.body.innerText.includes('11 月东南亚管件询盘唤醒'),
  null,
  { timeout: 15000 },
);
await page.waitForTimeout(300);
t = await bodyText();
check('邮件：五个活动都在', t.includes('11 月东南亚管件询盘唤醒') && t.includes('中东客户 · 大口径法兰推介'));
check('邮件：状态标签含待审批', t.includes('待审批'));
check('邮件：通栏含邮件活动', (await bannerText()).includes('邮件活动'));
await page.screenshot({ path: `${OUT}/05-mail.png` });

/* ── 6. 内容详情（briefs 样例） ─────────────────────────────── */
await open('/website/content/BRIEF-2026-001', 'ASTM A234 WPB');
t = await bodyText();
check('内容：brief 标题出现', t.includes('ASTM A234 WPB 弯头'));
check('内容：大纲样例出现', t.includes('压力等级与壁厚对照'));
await page.screenshot({ path: `${OUT}/06-content.png` });

/* ── 6b. 独立站概览 + 关键词 ───────────────────────────────── */
await open('/website', 'www.sanshi-pipe.com');
t = await bodyText();
check('独立站：概览档案域名出现', t.includes('www.sanshi-pipe.com'));
check('独立站：KPI 取样例（28 天点击 372）', t.includes('372') && t.includes('Top10 关键词'));
check('独立站：诊断样例出现（有量无页）', t.includes('butt weld elbow 90 degree price'));
await page.screenshot({ path: `${OUT}/06b-site-overview.png` });

await page.getByRole('tab', { name: '关键词' }).first().click();
await page.waitForFunction(
  () => document.body.innerText.includes('astm a234 wpb elbow'),
  null,
  { timeout: 15000 },
);
await page.waitForTimeout(300);
t = await bodyText();
check('独立站：关键词台账 6 行', t.includes('astm a234 wpb elbow') && t.includes('dn600 flange dimensions'));
check('独立站：关键词通栏', (await bannerText()).includes('关键词台账'));
await page.screenshot({ path: `${OUT}/06c-site-keywords.png` });

/* ── 7. 真实数据页面不应挂样例通栏 ─────────────────────────── */
await open('/orders/sales', 'S00169');
t = await bodyText();
bn = await bannerText();
check('销售订单：真实数据仍在', t.includes('S00169'));
check('销售订单：不挂样例通栏', bn === '', bn.slice(0, 40));
await page.screenshot({ path: `${OUT}/07-sales-real.png` });

/* ── 8. 关掉回退后回到空态 ─────────────────────────────────── */
await page.evaluate(() => localStorage.setItem('demo-fallback', '0'));
await open('/orders/quotes');
t = await bodyText();
check('关闭回退：样例行消失', !t.includes('QT-2611-201'));
check('关闭回退：通栏消失', (await bannerText()) === '');
await page.screenshot({ path: `${OUT}/08-quotes-off.png` });

/* ── 9. console 干净 ───────────────────────────────────────── */
// 401/403 是既有的权限探测（/base-sdk/v1/my-orgs、/api/org/overview），
// 与本次改动无关，不纳入判断。
const realErrors = consoleErrors.filter(
  (e) => !/401|403|Unauthorized|Forbidden|favicon|net::ERR_/i.test(e),
);
check('console 干净', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

await b.close();

const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  process.exit(1);
}
