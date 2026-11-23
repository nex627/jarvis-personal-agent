/**
 * 财务/项目/网站一级页占位列验收（docs/145 §2.0 #6/#7/#8）
 *   node scripts/shot-bizpages.mjs
 * 产物：.shots/bizpages/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = process.cwd();
const LIVE = 'http://127.0.0.1:8787';
const OUT = path.join(root, '.shots', 'bizpages');
const CHROME =
  process.env.CHROME ||
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✔ ${name}`); }
  else { fail++; console.log(`  ✘ ${name} ${extra}`); }
};

// tableMatch: 找包含某列头关键词的那张表（页面可能有多张表）
const PAGES = [
  { path: '/finance', name: '01-finance-home', anchor: '净敞口', cols: ['币种', '应收', '应付', '净敞口', '折人民币'] },
  { path: '/finance/invoices', name: '02-invoices', anchor: '发票号码', cols: ['发票号码', '类型', '客户', '关联单据', '开票日期', '价税合计', '税额', '已收', '未收', '到期 / 认证', '状态', '负责人', '操作'] },
  { path: '/finance/payments', name: '03-payments', anchor: '流水号', cols: ['流水号', '日期', '方向', '对方', '关联单据', '金额', '方式 / 账户', '核销状态', '负责人', '操作'], chips: ['待核销'], clickTab: null, mock: true },
  { path: '/finance/receivables', name: '04-receivables', anchor: '发票', cols: ['发票', '客户', '关联订单', '发票金额', '未收', '到期日', '账龄', '状态', '负责人', '操作'] },
  { path: '/projects', name: '05-projects', anchor: null, cols: [], chips: ['全部'] },
  { path: '/website', name: '06-website', anchor: '关键词', cols: ['落地页', '负责人'], chips: [], clickTab: '关键词', mockUrl: '**/api/business/website/keywords*', mockBody: { keywords: [{ id: 'kw:1', keyword: '法兰盘 供应商', engine: 'seo', language: 'zh', target_market: 'CN', intent: ' commercial ', cluster: null, monthly_volume: 1200, difficulty: 32, priority: 1, current_rank: 8, ranking_url: 'https://example.com/flange', clicks_28d: 100, impressions_28d: 2000, ctr: 0.05, coverage: 'live', source: 'manual', last_checked_at: '2026-11-20' }], clusters: [] } },
];

async function findTable(page, anchor) {
  const tables = await page.locator('table').all();
  for (const t of tables) {
    const head = await t.locator('thead').innerText().catch(() => '');
    if (!anchor || head.includes(anchor)) return t;
  }
  return null;
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1700, height: 1000 } });
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  if (!sid) { console.log('LOGIN FAILED', login.status()); process.exit(1); }
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  for (const p of PAGES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/401|403|my-orgs|org\/overview/.test(m.text())) errors.push(m.text()); });
    // 真实库 0 笔流水时注入一条样例，只为验表头列结构（不改服务端）
    if (p.mock) {
      await page.route('**/api/erp/payments', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ payments: [{ id: 'odoo:1', direction: '收款', partner_name: '测试客户', amount: 1000, currency: 'CNY', pay_date: '2026-11-20', method: '银行转账', invoice_no: 'INV-001', ref_no: 'PAY-001' }] }),
        }),
      );
    }
    if (p.mockUrl) {
      await page.route(p.mockUrl, (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(p.mockBody) }),
      );
    }
    await page.goto(LIVE + p.path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2800);
    if (p.clickTab) {
      await page.getByRole('tab', { name: p.clickTab }).first().click().catch(async () => {
        await page.getByText(p.clickTab, { exact: true }).first().click().catch(() => {});
      });
      await page.waitForTimeout(1500);
    }

    console.log(`\n== ${p.path} ==`);
    if (p.cols.length) {
      const t = await findTable(page, p.anchor);
      const head = t ? (await t.locator('thead th').allInnerTexts()).map((h) => h.replace(/\s+/g, ' ').trim()) : [];
      const headStr = head.join('|');
      console.log('  表头:', headStr);
      ok(`找到目标表（锚点 ${p.anchor}）`, !!t);
      for (const c of p.cols) ok(`列「${c}」`, headStr.includes(c), `实际=${headStr}`);
      const cells = t ? await t.locator('tbody tr').first().locator('td').count() : 0;
      if (cells) ok(`首行 td=${head.length}`, cells === head.length, `实际=${cells}`);
    }

    const chips = await page.locator('button[aria-pressed]').allInnerTexts().catch(() => []);
    const chipStr = chips.join('|');
    if ((p.chips || []).length) {
      console.log('  标签:', chipStr.slice(0, 200));
      for (const c of p.chips) ok(`标签「${c}」`, chipStr.includes(c));
    }
    ok('无 JS 错误', errors.length === 0, errors.slice(0, 3).join(' / '));
    await page.screenshot({ path: path.join(OUT, `${p.name}.png`), fullPage: false });
    await page.close();
  }

  await browser.close();
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
