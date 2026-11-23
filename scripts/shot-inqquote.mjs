/**
 * 询盘 / 报价详情整页验收（docs/145 §2.1 第一、二项）
 *
 * 本地真实库为空（/api/business/inquiries|quotations = []，且 mapQuotation
 * 恒把 cost/margin 置 null），所以用 page.route 注入样例验证版式：
 *   - 询盘：一条已报价状态的询盘，验证 hero / 4 指标 / 需求信息 / 产品明细 /
 *     跟进记录 / 右栏客户摘要·报价历史·建议下一步；
 *   - 报价：一条已接受报价，验证 hero / 4 指标 / 明细表 / 条款 / 检查清单，
 *     并验证成本/毛利为空时显示「—」不编 0。
 * 另测真实空库直访 URL 落明确空态，以及 console/pageerror 干净。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/inqquote';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const INQ_ID = 'inq-demo-071';
const QT_ID = 'qt-demo-112';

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

// 客户表：给名字，验证右栏客户摘要取真值
await ctx.route(/\/api\/business\/crm\/customers/, (route) =>
  route.fulfill({
    json: { customers: [{ id: 'odo:42', name: 'NordPipe GmbH', country: '德国' }] },
  }),
);
// 询盘 + 报价：注入样例行（字段名对齐 mapInquiry/mapQuotation）
await ctx.route(/\/api\/business\/inquiries/, (route) =>
  route.fulfill({
    json: {
      inquiries: [
        {
          id: INQ_ID,
          inquiry_no: 'INQ-2604-071',
          customer_id: 'odo:42',
          title: 'DN100 止回阀',
          expected_qty: '500 台',
          target_price: '$48 / 台',
          incoterm: 'FOB 青岛',
          delivery_term: '2026-12-15',
          source: '阿里国际站',
          priority: '高',
          owner_name: '王强',
          status: '已报价',
          created_at: '2026-11-18 09:20:00',
          remark: '客户要求提供 PED 认证与汉堡港到货参考价，首次询盘。',
        },
      ],
    },
  }),
);
await ctx.route(/\/api\/business\/quotations/, (route) =>
  route.fulfill({
    json: {
      quotations: [
        {
          id: QT_ID,
          quotation_no: 'QT-2604-112',
          customer_id: 'odo:42',
          current_version: 2,
          currency: 'USD',
          total_amount: 96000,
          payment_term: 'T/T 30% 定金 + 70% 见提单副本',
          incoterm: 'CIF 杰贝阿里',
          valid_until: '2026-12-28',
          owner_name: '李婷',
          status: '已接受',
          updated_at: '2026-11-20 10:12:00',
        },
      ],
    },
  }),
);
await ctx.route(/\/api\/business\/samples/, (route) =>
  route.fulfill({ json: { samples: [] } }),
);
await ctx.route(/\/api\/business\/orders\?/, (route) =>
  route.fulfill({ json: { orders: [] } }),
);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const t = m.text();
  const url = m.location()?.url ?? '';
  if (/my-orgs|\/api\/org\/overview/.test(t) || /my-orgs|\/api\/org\/overview/.test(url)) return;
  errors.push(`console: ${t.slice(0, 200)}`);
});

// ── 询盘详情 ────────────────────────────────────────────────────────
await page.goto(LIVE + `/orders/inquiries/${INQ_ID}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, '01-inquiry.png'), fullPage: true });

const inqBody = await page.locator('main').innerText().catch(() => '');
check('询盘 hero kicker', inqBody.includes('INQUIRY · INQ-2604-071'));
check('询盘 hero 产品', inqBody.includes('DN100 止回阀'));
check('询盘 hero 状态', inqBody.includes('已报价'));
check('询盘 hero 客户/来源/负责人', ['NordPipe GmbH', '阿里国际站', '王强'].every((s) => inqBody.includes(s)));
for (const k of ['目标价', '产品数量', '期望交期', '报价进度']) check(`询盘指标「${k}」`, inqBody.includes(k));
check('询盘：目标价真值', inqBody.includes('$48 / 台'));
for (const k of ['需求信息', '产品明细', '跟进记录', '客户摘要', '报价历史', '建议下一步'])
  check(`询盘左/右栏「${k}」`, inqBody.includes(k));
check('询盘：创建事件（真值）', inqBody.includes('收到客户询盘') && inqBody.includes('2026-11-18'));
check('询盘：无数据源字段显式占位', inqBody.includes('暂无数据源') || inqBody.includes('未编造'));
check('询盘：客户 360 入口（按名字命中）', inqBody.includes('打开客户 360'));

// ── 报价详情 ────────────────────────────────────────────────────────
await page.goto(LIVE + `/orders/quotes/${QT_ID}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, '02-quotation.png'), fullPage: true });

const qtBody = await page.locator('main').innerText().catch(() => '');
check('报价 hero kicker', qtBody.includes('QUOTATION · QT-2604-112'));
check('报价 hero 版本', qtBody.includes('v2'));
check('报价 hero 客户/状态', qtBody.includes('NordPipe GmbH') && qtBody.includes('已接受'));
check('报价 hero 有效期/负责人', ['2026-12-28', '李婷'].every((s) => qtBody.includes(s)));
for (const k of ['报价金额', '预估成本', '毛利', '有效期']) check(`报价指标「${k}」`, qtBody.includes(k));
check('报价：金额真值', qtBody.includes('96,000'));
check('报价：成本/毛利为空不编 0', qtBody.includes('成本未回填') || qtBody.includes('毛利率 —'));
for (const k of ['报价明细', '条款与版本', '客户', '报价检查', '审批记录'])
  check(`报价左/右栏「${k}」`, qtBody.includes(k));
check('报价：检查清单真值（付款条款已确认）', qtBody.includes('付款条款已确认'));
check('报价：无数据源不编造', qtBody.includes('未编造审批轨迹') || qtBody.includes('未记录产品行'));

// ── 空库直访（取消注入） ────────────────────────────────────────────
await ctx.unroute(/\/api\/business\/inquiries/);
await ctx.unroute(/\/api\/business\/quotations/);
await page.goto(LIVE + `/orders/inquiries/${INQ_ID}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const emptyInq = await page.locator('main').innerText().catch(() => '');
check('询盘空库直访给明确空态', emptyInq.includes('没有找到这条询盘'));

check('无未解释 console/pageerror', errors.length === 0, errors.slice(0, 3).join(' | ') || '干净');

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
await b.close();
process.exit(failed.length ? 1 : 0);
