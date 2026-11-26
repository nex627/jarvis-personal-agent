/**
 * A1 同源验收 —— docs/170
 *
 * 验的是「两个数字是同一个数」，不是「接口 200」：
 *   - 看板「进行中询盘」== 询盘列表默认视图里的进行中行数
 *   - 看板「待回款笔数」== 发票台账未结清笔数（/api/erp/invoices）
 *   - 逾期应收（cockpit/orders、cockpit/alerts、台账）三处发票号集合相同
 *   - owner.money 的应收合计 == 台账未收合计
 *   - 页面上点进去行数也对得上（下钻 ?status=进行中 真的生效）
 *   - 静态：这几处不再 FROM trade_receivables（received_this_month 除外）
 *
 * 跑法：node scripts/shot-cockpit-same-source.mjs
 * 依赖：127.0.0.1:8787（容器已按本次改动重建）、本地 Odoo 在线
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

/** 未收 = total - paid（与台账 outstanding() 同一算式） */
const outstanding = (inv) =>
  Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0));
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const sumBy = (rows, key) => {
  const m = new Map();
  for (const r of rows) m.set(key(r), r2((m.get(key(r)) ?? 0) + Number(r.amount || 0)));
  return m;
};
const sameMap = (a, b) => {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (Math.abs((b.get(k) ?? NaN) - v) > 0.02) return false;
  return true;
};

const IN_PROGRESS = ['新建', '已分配', '跟进中'];
const VOIDED = ['已作废', '已取消'];

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });

try {
  // ── 0. 登录 ───────────────────────────────────────────────────────────
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const getJson = async (path) => {
    const res = await ctx.request.get(LIVE + path);
    if (!res.ok()) throw new Error(`${path} → HTTP ${res.status()}`);
    return res.json();
  };

  // ── 1. 三个数据源各取一次 ─────────────────────────────────────────────
  const meRes = await getJson('/api/auth/me');
  const me = meRes.user ?? meRes;
  const globalAccess = me.role === 'admin' || me.data_scope === 'all';
  const scopeParam = globalAccess ? 'all' : 'mine';

  // 询盘列表：不带 voided 参数 = 页面默认视图（隐藏作废）；
  // 负责人口径取页面实际用的那个（职能岗/管理员 = all，业务岗 = mine）
  const inqRes = await getJson(`/api/business/inquiries?owner=${scopeParam}`);
  const inquiries = inqRes.inquiries ?? [];
  check('询盘列表来自 Odoo', inqRes._source === 'odoo', `_source=${inqRes._source}`);
  const inqLive = inquiries.filter((r) => !VOIDED.includes(r.status));
  const inqInProgress = inqLive.filter((r) => IN_PROGRESS.includes(r.status));

  const invRes = await getJson('/api/erp/invoices');
  const invoices = invRes.invoices ?? [];
  const openInvoices = invoices.filter(
    (i) => i.status !== '已作废' && outstanding(i) > 0.005,
  );
  const nowD = new Date();
  const today = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-${String(
    nowD.getDate(),
  ).padStart(2, '0')}`;
  const overdueInvoices = openInvoices.filter(
    (i) => String(i.due_date || '').slice(0, 10) < today,
  );
  // 归一成 { currency, amount } —— 发票对象上叫 total_amount/paid_amount，没有 amount
  const norm = (list) =>
    list.map((i) => ({ currency: i.currency || 'CNY', amount: outstanding(i) }));
  const invOpenByCur = sumBy(norm(openInvoices), (r) => r.currency);
  const invOverdueByCur = sumBy(norm(overdueInvoices), (r) => r.currency);

  const overview = await getJson('/api/business/cockpit/overview');
  const card = (key) => (overview.cards ?? []).find((c) => c.key === key);
  const ordersCk = await getJson('/api/business/cockpit/orders');
  const alertsCk = await getJson('/api/business/cockpit/alerts');
  const ownerCk = await getJson('/api/business/cockpit/owner');

  check('看板无降级标记（Odoo 在线）', !overview._degraded, JSON.stringify(overview._degraded ?? []));

  // ── 2. 询盘卡 == 询盘列表 ────────────────────────────────────────────
  const inqCard = card('inquiries');
  check('存在询盘卡', Boolean(inqCard));
  check(
    '询盘卡数 == 列表进行中行数',
    Number(inqCard?.value) === inqInProgress.length,
    `卡片 ${inqCard?.value} / 列表 ${inqInProgress.length}`,
  );
  check(
    '询盘卡 extra.total == 列表未作废行数',
    Number(inqCard?.extra?.total) === inqLive.length,
    `卡片 ${inqCard?.extra?.total} / 列表 ${inqLive.length}`,
  );

  // ── 3. 应收卡 == 发票台账 ────────────────────────────────────────────
  const recvCard = card('receivables');
  check('存在应收卡', Boolean(recvCard));
  check(
    '待回款笔数 == 未结清发票笔数',
    Number(recvCard?.value) === openInvoices.length,
    `卡片 ${recvCard?.value} / 发票 ${openInvoices.length}`,
  );
  const cardByCur = new Map(
    (recvCard?.extra?.due_by_currency ?? []).map((x) => [x.currency, r2(x.amount)]),
  );
  check(
    '应收卡分币种金额 == 发票未收合计',
    sameMap(cardByCur, invOpenByCur),
    `卡片 ${JSON.stringify([...cardByCur])} / 发票 ${JSON.stringify([...invOpenByCur])}`,
  );
  check(
    '应收卡 overdue_count == 逾期发票数',
    Number(recvCard?.extra?.overdue_count) === overdueInvoices.length,
    `卡片 ${recvCard?.extra?.overdue_count} / 发票 ${overdueInvoices.length}`,
  );

  // ── 4. 逾期明细三处同集合 ────────────────────────────────────────────
  const overdueNos = overdueInvoices.map((i) => i.invoice_no).sort();
  for (const [label, rows] of [
    ['cockpit/orders', ordersCk.overdue_receivables ?? []],
    ['cockpit/alerts', alertsCk.overdue_receivables ?? []],
  ]) {
    const got = rows.map((r) => r.invoice_no ?? r.order_no).sort();
    check(
      `${label} 逾期发票集合 == 台账`,
      JSON.stringify(got) === JSON.stringify(overdueNos),
      `${got.join(',') || '(空)'} vs ${overdueNos.join(',') || '(空)'}`,
    );
  }

  // ── 4b. 财务看板「逾期应收」== 台账逾期 ──────────────────────────────
  // 经营看板 KPI「逾期应收 ¥x / N 笔待催收」读的是 /business/finance/dashboard。
  // 该接口原先把「逾期榜」写在「90+ 天」分支里 ⇒ 7 天前到期的发票不进榜，看板恒 ¥0。
  const fin = await getJson('/api/business/finance/dashboard');
  const finOverdueTop = fin.receivable?.overdue_top ?? [];
  const finInvoiceOverdue = finOverdueTop
    .filter((r) => r.source === '销售发票')
    .map((r) => r.no)
    .sort();
  check(
    '财务看板逾期榜（发票）== 台账逾期集合',
    JSON.stringify(finInvoiceOverdue) === JSON.stringify(overdueNos),
    `${finInvoiceOverdue.join(',') || '(空)'} vs ${overdueNos.join(',') || '(空)'}`,
  );
  check(
    '财务看板逾期笔数 >= 台账逾期笔数（另含外贸分期）',
    finOverdueTop.length >= overdueInvoices.length,
    `看板 ${finOverdueTop.length} / 台账 ${overdueInvoices.length}`,
  );

  // ── 5. owner.money 合计 ──────────────────────────────────────────────
  const money = ownerCk.money ?? {};
  const moneyAllByCur = new Map(
    (money.receivable_all ?? []).map((x) => [x.currency, r2(x.amount)]),
  );
  const moneyOverByCur = new Map(
    (money.receivable_overdue ?? []).map((x) => [x.currency, r2(x.amount)]),
  );
  check('owner.money.receivable_all == 发票未收合计', sameMap(moneyAllByCur, invOpenByCur),
    `${JSON.stringify([...moneyAllByCur])} / ${JSON.stringify([...invOpenByCur])}`);
  check('owner.money.receivable_overdue == 逾期合计', sameMap(moneyOverByCur, invOverdueByCur),
    `${JSON.stringify([...moneyOverByCur])} / ${JSON.stringify([...invOverdueByCur])}`);

  // ── 6. 页面：下钻真的生效 ────────────────────────────────────────────
  const page = await ctx.newPage();
  await page.goto(LIVE + '/orders/inquiries?status=进行中', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  const chip = page.locator('button[aria-pressed]', { hasText: '进行中' }).first();
  const chipCount = (await chip.count()) > 0;
  check('页面存在「进行中」筛选标签', chipCount);
  if (chipCount) {
    const pressed = await chip.getAttribute('aria-pressed');
    check('「进行中」标签为选中态（URL 参数生效）', pressed === 'true', `aria-pressed=${pressed}`);
    const chipNum = Number((await chip.innerText()).replace(/[^\d]/g, ''));
    check(
      '标签数字 == 看板卡片数字',
      chipNum === Number(inqCard?.value),
      `标签 ${chipNum} / 卡片 ${inqCard?.value}`,
    );
  }
  const rowsOnPage = await page
    .locator('[role="tabpanel"]:visible tbody tr')
    .count();
  check(
    '列表行数 == 看板卡片数字',
    rowsOnPage === Number(inqCard?.value),
    `页面 ${rowsOnPage} 行 / 卡片 ${inqCard?.value}`,
  );

  // ── 7. 页面：应收台账「未结清发票」张数 == 卡片 ──────────────────────
  await page.goto(LIVE + '/finance/receivables', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const metaText = await page.locator('text=张未结清发票').first().innerText().catch(() => '');
  const metaNum = Number((metaText.match(/(\d+)/) ?? [])[1] ?? NaN);
  check(
    '台账「N 张未结清发票」== 看板待回款笔数',
    metaNum === Number(recvCard?.value),
    `台账 ${metaText || '(未找到)'} / 卡片 ${recvCard?.value}`,
  );

  // ── 7b. 经营看板界面：逾期应收 KPI 不再恒 0 ─────────────────────────
  await page.goto(LIVE + '/dashboard', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  const kpiNote = await page
    .locator('text=笔待催收')
    .first()
    .innerText()
    .catch(() => '');
  const kpiNum = Number((kpiNote.match(/(\d+)/) ?? [])[1] ?? NaN);
  check(
    '看板「逾期应收」笔数与逾期发票数一致',
    overdueInvoices.length === 0 ? kpiNum === 0 : kpiNum === finOverdueTop.length,
    `界面 ${kpiNote || '(未找到)'} / 逾期榜 ${finOverdueTop.length}`,
  );

  // ── 8. 静态：这几处不再读本地应收表 ──────────────────────────────────
  const src = fs.readFileSync('src/routes/business-cockpit.ts', 'utf8');
  const hits = [...src.matchAll(/FROM\s+trade_receivables/gi)];
  // 只允许 received_this_month（已到账流水）保留本地表
  check(
    'business-cockpit 仅剩 1 处读 trade_receivables（已到账流水）',
    hits.length === 1,
    `命中 ${hits.length} 处`,
  );
  const src2 = fs.readFileSync('src/routes/business-cockpit.ts', 'utf8');
  check(
    '看板询盘不再读 trade_inquiries',
    !/FROM\s+trade_inquiries/i.test(src2),
  );
} catch (err) {
  check('执行未抛错', false, err.message);
} finally {
  await b.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);
