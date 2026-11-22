/**
 * 财务补两页验收 · 真实库（docs/142 §7.5）
 *   node scripts/shot-fin5.mjs
 * 产物：.shots/fin5/*.png
 *
 * 真实库事实：/api/erp/invoices 返回 0 条（Odoo 侧没有已开票记录），
 * 所以现金流与盈利两页都只能是空态。本脚本验的就是**空态是否诚实**：
 * 说了缺什么、没画 0 柱、没编毛利率。
 * 有数据时的版式由 shot-fin5-mock.mjs 验。
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'fin5');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });

const results = [];
const errors = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) {
    console.log('LOGIN FAILED', login.status());
    process.exit(1);
  }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const at = m.location()?.url ?? '';
    if (/my-orgs|\/api\/org\/overview/.test(at)) return; // 应用外壳权限噪声，未改动页面同样报
    if (/Failed to load resource/.test(m.text()) && at) return;
    errors.push(`console: ${m.text().slice(0, 160)}`);
  });

  // ── 1) 财务导航 6 个标签 ─────────────────────────────────────────────────
  await page.goto(LIVE + '/finance', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  await page.screenshot({ path: path.join(OUT, '00-finance-nav.png') });
  const nav = await page.locator('nav[aria-label="业务经营板块导航"]').innerText().catch(() => '');
  for (const t of ['资金总览', '现金流与授信', '客户与订单盈利', '发票台账', '收付款流水', '应收台账']) {
    check(`财务标签「${t}」`, nav.includes(t));
  }

  // ── 2) 现金流与授信 ──────────────────────────────────────────────────────
  await page.goto(LIVE + '/finance/cashflow', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2800);
  await page.screenshot({ path: path.join(OUT, '01-cashflow.png'), fullPage: true });
  const cf = await page.locator('main').innerText().catch(() => '');
  check('现金流页标题', cf.includes('现金流与授信'));
  for (const k of ['期初现金', '已知流入', '已知流出', '未来 30 天到期应收']) {
    check(`现金流 KPI「${k}」`, cf.includes(k));
  }
  for (const s of ['基准', '乐观', '保守']) check(`情景「${s}」`, cf.includes(s));
  check('不写"现金预测"', !/13 周现金预测/.test(cf), '标题应为「应收应付到期分布」');
  check('期初现金显示 —', /期初现金[\s\S]{0,40}—/.test(cf) || cf.includes('无银行账户余额表'));
  check('空态说明缺什么', cf.includes('没有已知的应收或应付到期') || cf.includes('尚未接入'));
  check('授信整块空态', cf.includes('授信模型未接入'));
  // 空态不该渲染图表：13 个周的柱子一列都不该有（画 0 柱会被读成"未来没钱进来"）
  const chartCols = await page.locator('main .h-56 > div').count();
  check('空态不画 0 柱', chartCols === 0, `${chartCols} 列`);

  // 切情景不应报错
  await page.getByRole('button', { name: /^保守$/ }).first().click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, '02-cashflow-conservative.png') });
  const cf2 = await page.locator('main').innerText().catch(() => '');
  check('切保守情景后系数更新', /流出 ×1\.08/.test(cf2));

  // ── 3) 客户与订单盈利 ────────────────────────────────────────────────────
  await page.goto(LIVE + '/finance/profitability', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2800);
  await page.screenshot({ path: path.join(OUT, '03-profitability.png'), fullPage: true });
  const pf = await page.locator('main').innerText().catch(() => '');
  check('盈利页标题', pf.includes('客户与订单盈利'));
  for (const k of ['营业收入', '订单数', '客户数', '毛利率']) check(`盈利 KPI「${k}」`, pf.includes(k));
  check('毛利率显示 —（缺成本）', pf.includes('缺成本'));
  check('页头说明成本未接入', pf.includes('成本未接入'));
  for (const p of ['本月', '本季度', '本年']) check(`周期「${p}」`, pf.includes(p));
  check('空态说明没开票', pf.includes('没有开票记录') || pf.includes('暂无可观察项'));

  // 切周期
  await page.getByRole('button', { name: /^本季度$/ }).first().click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, '04-profitability-quarter.png') });
  const pf2 = await page.locator('main').innerText().catch(() => '');
  check('切本季度后仍渲染', pf2.includes('客户与订单盈利'));

  check('无页面 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
