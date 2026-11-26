/**
 * 线上测试服冒烟（只读）：确认新前端产物能跑、CRM 页面不白屏、
 * 阶段下拉来自真实 Odoo 阶段、看板/管道页有数据。
 *
 * 跑法：node scripts/shot-online-smoke.mjs
 * 凭据：默认 admin / Sanshi@2026（测试服本地库账号），可用
 *       ONLINE_USER / ONLINE_PASS 环境变量覆盖。**只做读操作，不写任何数据。**
 *
 * 已知噪声（与本脚本无关，docs/95 §六 / docs/107 / docs/113 记录过）：
 *   401 /base-sdk/v1/my-orgs、403 /api/org/overview —— 引擎组织与底座组织未打通，
 *   线上长期如此，`无 console error` 一项因此恒红，看输出里的「非 2xx 响应」清单区分。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const LIVE = process.env.ONLINE_BASE || 'https://erp.sanshiai.com/base-test';
const USER = process.env.ONLINE_USER || 'admin';
const PASS = process.env.ONLINE_PASS || 'Sanshi@2026';
/** 已知噪声：出现在这两个 URL 上的非 2xx 不计入「本次引入的问题」 */
const KNOWN_NOISE = ['/base-sdk/v1/my-orgs', '/api/org/overview'];
const OUT = path.resolve('.shots/online-smoke');
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
const page = await ctx.newPage();

const pageErrors = [];
const consoleErrors = [];
const badResponses = [];
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)));
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
});
page.on('response', (r) => {
  if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`);
});

try {
  const login = await ctx.request.post(`${LIVE}/api/auth/login`, {
    data: { username: USER, password: PASS },
  });
  const cookie = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  check('登录成功', login.status() === 200 && !!cookie, `status=${login.status()}`);
  if (cookie) {
    await ctx.addCookies([
      { name: 'happyclaw_session', value: cookie, domain: 'erp.sanshiai.com', path: '/' },
    ]);
  }

  const resp = await page.goto(`${LIVE}/crm/customers`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  check('页面返回 200', resp?.status() === 200, `status=${resp?.status()}`);

  await page.waitForTimeout(9000);
  await page.screenshot({ path: path.join(OUT, '01-crm-customers.png') });

  const text = await page.evaluate(() => document.body.innerText);
  check('页面有内容（非白屏）', text.trim().length > 200, `${text.trim().length} 字符`);
  check(
    '已进入 CRM 客户列表（出现表头或空态）',
    /客户|阶段|团队客户/.test(text),
    text.slice(0, 80).replace(/\n/g, ' | '),
  );

  const stageSelect = page.locator('#crm-stage-filter');
  const hasSelect = (await stageSelect.count()) > 0;
  check('阶段下拉渲染出来', hasSelect, hasSelect ? '' : '可能未登录/骨架屏未退');

  if (hasSelect) {
    const opts = await page
      .locator('#crm-stage-filter option')
      .evaluateAll((els) => els.map((e) => e.getAttribute('value')));
    check(
      '阶段下拉来自真实 Odoo 阶段（首项 all）',
      opts.length >= 2 && opts[0] === 'all',
      JSON.stringify(opts),
    );
  }

  // 商机管道页
  await page.goto(`${LIVE}/crm/opportunities`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(OUT, '02-opportunities.png') });
  const pipeText = await page.evaluate(() => document.body.innerText);
  check('商机管道页有内容', pipeText.trim().length > 200, `${pipeText.trim().length} 字符`);

  // 经营看板（A1 改动落点）
  await page.goto(`${LIVE}/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(OUT, '03-dashboard.png') });
  const dashText = await page.evaluate(() => document.body.innerText);
  check('经营看板有内容', dashText.trim().length > 200, `${dashText.trim().length} 字符`);

  check('无未捕获 JS 异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' || '));

  const unknownBad = [...new Set(badResponses)].filter(
    (s) => !KNOWN_NOISE.some((n) => s.includes(n)),
  );
  check(
    '无非噪声请求失败（401 my-orgs / 403 org-overview 属既有缺口）',
    unknownBad.length === 0,
    unknownBad.slice(0, 3).join(' || '),
  );
  if (badResponses.length) {
    console.log('--- 非 2xx 响应 ---');
    for (const s of [...new Set(badResponses)].slice(0, 12)) console.log(`   ${s}`);
  }
} finally {
  await b.close();
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} 通过`);
if (passed !== results.length) process.exitCode = 1;
