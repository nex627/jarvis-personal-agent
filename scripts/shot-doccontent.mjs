/**
 * 单份单证详情 + 内容详情整页验收（docs/145 §2.1 第三、四项）
 *
 * 本地真实库为空，用 page.route 注入样例验证版式：
 *   - 单证 /documents/:id —— 一份已签发商业发票（有 doc_no/日期/签发/审核/meta）+ 一份草稿
 *     验证 hero / 单证预览字段表 / 版本审核 / 右栏关键字段·审核动作·关联对象；
 *   - 内容 /website/content/:id —— 一份撰写中的 Brief（有大纲/FAQ/内链/关键词）
 *     验证 hero / 4 KPI / 4 页签（概览/Brief/SEO/审核）。
 * 另测真实空库直访落明确空态 + console/pageerror 干净。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const LIVE = 'http://127.0.0.1:8787';
const OUT = '.shots/doccontent';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
fs.mkdirSync(OUT, { recursive: true });

const DOC_ID = 'doc-demo-901';
const CONTENT_ID = 'brief-demo-01';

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

// 单证列表：注入一份已签发 + 一份草稿
await ctx.route(/\/api\/business\/documents/, (route) =>
  route.fulfill({
    json: {
      documents: [
        {
          id: DOC_ID,
          order_id: 'odoo:501',
          doc_type: 'commercial_invoice',
          doc_type_name: '商业发票',
          name: 'Commercial Invoice',
          file_ref: null,
          review_status: 'issued',
          status: 'issued',
          doc_no: 'CI-2604-021',
          doc_date: '2026-11-20',
          issuer: 'Sanshi Trading',
          issued_at: '2026-11-20 11:00:00',
          expires_at: '2026-12-20',
          reviewed_by: '王敏',
          reviewed_at: '2026-11-20 10:30:00',
          reject_reason: null,
          meta: { 收货人: 'NordPipe GmbH', 目的港: 'Hamburg', 唛头: 'N/M' },
          version: 2,
          superseded_by: null,
          created_at: '2026-11-18 09:00:00',
          updated_at: '2026-11-20 11:00:00',
          order_no: 'SO-2604-021',
          customer_name: 'NordPipe GmbH',
          order_currency: 'USD',
          order_amount: 48600,
        },
        {
          id: 'doc-demo-902',
          order_id: 'odoo:501',
          doc_type: 'packing_list',
          doc_type_name: '装箱单',
          name: 'Packing List',
          review_status: 'draft',
          status: 'draft',
          doc_no: null,
          doc_date: null,
          issuer: null,
          issued_at: null,
          expires_at: null,
          reviewed_by: null,
          reviewed_at: null,
          reject_reason: null,
          meta: {},
          version: 1,
          created_at: '2026-11-19 09:00:00',
          order_no: 'SO-2604-021',
          customer_name: 'NordPipe GmbH',
        },
      ],
      total: 2,
      page: 1,
      page_size: 500,
    },
  }),
);

// 应收详情：一份逾期发票（有真值金额/已收/到期/客户/订单）
await ctx.route(/\/api\/erp\/invoices/, (route) =>
  route.fulfill({
    json: {
      invoices: [
        {
          id: 'inv-demo-01',
          invoice_no: 'INV-2604-021',
          order_id: 'so:501',
          partner_id: 'odo:42',
          partner_name: 'NordPipe GmbH',
          invoice_date: '2026-11-05',
          due_date: '2026-11-20',
          currency: 'USD',
          status: '未付款',
          total_amount: 48600,
          paid_amount: 14580,
          notes: '尾款到期未付，需电话确认付款计划。',
        },
      ],
    },
  }),
);

// 内容详情：briefs + pages + keywords
await ctx.route(/\/api\/business\/website\/briefs/, (route) =>
  route.fulfill({
    json: {
      briefs: [
        {
          id: CONTENT_ID,
          keyword_id: 'kw-01',
          primary_keyword: 'DN80 flange dimensions',
          title: 'DN80 法兰尺寸与标准对照',
          intent: 'informational',
          outline: JSON.stringify(['法兰标准概览', 'DN80 尺寸参数', '选型建议']),
          faq_questions: JSON.stringify(['DN80 法兰外径是多少？', '选 PN16 还是 PN25？', '如何匹配螺栓孔距？']),
          schema_type: 'FAQPage',
          internal_links: JSON.stringify(['产品页 /products/flange', '询价页 /inquiry']),
          target_words: 1800,
          priority: 1,
          status: 'drafting',
          assignee: '李哲',
          due_at: '2026-12-05',
          page_id: 'page-01',
          note: '面向工业买家，讲清 DN80 法兰的尺寸与标准，引导到产品页询价。',
          updated_at: '2026-11-20 10:00:00',
        },
      ],
      counts: {},
    },
  }),
);
await ctx.route(/\/api\/business\/website\/pages/, (route) =>
  route.fulfill({
    json: {
      pages: [
        { id: 'page-01', slug: 'dn80-flange-guide', title: 'DN80 法兰指南', status: 'published', published_url: 'https://sanshiai.com/dn80-flange-guide', word_count: 1200 },
      ],
    },
  }),
);
await ctx.route(/\/api\/business\/website\/keywords/, (route) =>
  route.fulfill({
    json: {
      keywords: [
        { id: 'kw-01', keyword: 'DN80 flange dimensions', engine: 'seo', language: 'en', monthly_volume: 480, current_rank: 8, coverage: 'live', ranking_url: 'https://sanshiai.com/dn80-flange-guide' },
      ],
    },
  }),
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

// ── 单证详情 ────────────────────────────────────────────────────────
await page.goto(LIVE + `/documents/${DOC_ID}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, '01-doc.png'), fullPage: true });

const docBody = await page.locator('main').innerText().catch(() => '');
check('单证 hero kicker', docBody.toUpperCase().includes(DOC_ID.toUpperCase()) && docBody.includes('SO-2604-021'));
check('单证 hero 类型/状态/版本', docBody.includes('商业发票') && docBody.includes('已签发') && docBody.includes('v2'));
for (const k of ['单证预览', '版本与审核', '关键字段', '审核动作', '关联对象'])
  check(`单证栏「${k}」`, docBody.includes(k));
check('单证：doc_no 真值', docBody.includes('CI-2604-021'));
check('单证：meta 字段真值', ['收货人', 'NordPipe GmbH', '目的港', 'Hamburg'].every((s) => docBody.includes(s)));
check('单证：审核人真值', docBody.includes('王敏'));
check('单证：审核通过文案', docBody.includes('审核通过'));
check('单证：关联对象链接', docBody.includes('单证包') && docBody.includes('销售订单'));

// ── 内容详情 ────────────────────────────────────────────────────────
await page.goto(LIVE + `/website/content/${CONTENT_ID}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, '02-content.png'), fullPage: true });

const ctBody = await page.locator('main').innerText().catch(() => '');
check('内容 hero kicker', ctBody.includes('WEBSITE CONTENT'));
check('内容 hero 标题/状态', ctBody.includes('DN80 法兰尺寸与标准对照') && ctBody.includes('撰写中'));
check('内容 hero 关键词/目标/截止', ['DN80 flange dimensions', '1800', '2026-12-05'].every((s) => ctBody.includes(s)));
for (const k of ['月搜索量', '当前排名', '字数进度', '已上线内容']) check(`内容 KPI「${k}」`, ctBody.includes(k));
check('内容：月搜索量真值', ctBody.includes('480'));
check('内容：排名真值', ctBody.includes('#8'));
for (const k of ['概览', 'Brief 与大纲', 'SEO 与内链', '审核与发布']) check(`内容页签「${k}」`, ctBody.includes(k));
check('内容：大纲真值', ['法兰标准概览', 'DN80 尺寸参数', '选型建议'].every((s) => ctBody.includes(s)));
check('内容：字数进度无已写字数不编百分比', ctBody.includes('已写字数无数据源'));

// 切到 Brief 页签
await page.getByRole('button', { name: 'Brief 与大纲' }).click();
await page.waitForTimeout(400);
const briefTab = await page.locator('main').innerText().catch(() => '');
check('内容 Brief 页签：FAQ 真值', ['DN80 法兰外径是多少', '如何匹配螺栓孔距'].every((s) => briefTab.includes(s)));
check('内容 Brief 页签：内链真值', briefTab.includes('产品页') && briefTab.includes('询价页'));

// 切到 SEO 页签
await page.getByRole('button', { name: 'SEO 与内链' }).click();
await page.waitForTimeout(400);
const seoTab = await page.locator('main').innerText().catch(() => '');
check('内容 SEO 页签：未编造 SEO 数据', seoTab.includes('未编造 SEO 数据'));
check('内容 SEO 页签：关键词真值', seoTab.includes('DN80 flange dimensions'));

// ── 应收详情 ────────────────────────────────────────────────────────
await page.goto(LIVE + '/finance/receivables/inv-demo-01', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(OUT, '03-receivable.png'), fullPage: true });

const arBody = await page.locator('main').innerText().catch(() => '');
check('应收 hero kicker', arBody.includes('RECEIVABLE'));
check('应收 hero 客户/金额/状态', ['NordPipe GmbH', '48,600', '未付款'].every((s) => arBody.includes(s)));
check('应收 hero 单号/订单/账期', ['INV-2604-021', '501', '逾期'].every((s) => arBody.includes(s)));
for (const k of ['发票金额', '已收款', '未收金额', '收款节点']) check(`应收 KPI「${k}」`, arBody.includes(k));
check('应收：已收真值 14,580', arBody.includes('14,580'));
check('应收：未收真值 34,020', arBody.includes('34,020'));
check('应收：收款进度 30%', arBody.includes('30%'));
for (const k of ['概览', '收款计划', '催收与收款记录']) check(`应收页签「${k}」`, arBody.includes(k));
check('应收：左栏发票信息/收款进度', arBody.includes('发票信息') && arBody.includes('收款进度'));
check('应收：右栏客户授信未接入', arBody.includes('客户与授信') && arBody.includes('未接入'));
check('应收：收款建议（逾期分支）', arBody.includes('电话确认付款计划'));
check('应收：销售订单链接', arBody.includes('查看销售订单'));
// 收款计划页签空态
await page.getByRole('button', { name: '收款计划' }).click();
await page.waitForTimeout(300);
const planTab = await page.locator('main').innerText().catch(() => '');
check('应收收款计划页签空态（不编造分期）', planTab.includes('收款计划模型未接入'));

// ── 空库直访（取消注入） ────────────────────────────────────────────
await ctx.unroute(/\/api\/business\/documents/);
await page.goto(LIVE + `/documents/${DOC_ID}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const emptyDoc = await page.locator('main').innerText().catch(() => '');
check('单证空库直访给明确空态', emptyDoc.includes('没有找到这份单证'));

check('无未解释 console/pageerror', errors.length === 0, errors.slice(0, 3).join(' | ') || '干净');

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
await b.close();
process.exit(failed.length ? 1 : 0);
