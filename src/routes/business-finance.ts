// 轻财务驾驶舱后端：应收账龄 / 付款计划 / 垫资占用 / 多币种敞口 / 汇率损益参考 /
// 客户信用集中度。挂载于 /api/business/finance。
//
// 定位（与用户确认的边界）：只做「呈现层 + 预警层」，数据全部来自
// **Odoo**（account.move / account.payment）与引擎侧的 trade_receivables——
// 不建凭证、不做总账、不管报税（那是代账会计的事）。汇率取参考常量并明确标注，
// 不冒充实时牌价。
//
// 🔴 2026-11-05 数据源切换：原来读 SQLite 的 erp_invoices / erp_payments /
//    erp_partners，现改为 Odoo（用户要求「业务数据统一到 Odoo，旧表不再读写」）。
//    Odoo 服务的返回字段（invoice_no / partner_name / total_amount / paid_amount /
//    due_date / currency / status）与旧表几乎一一对应，所以**下面的账龄、敞口、
//    集中度等计算逻辑一行未改**，只替换了取数来源并补出兼容对象。
//    唯一遗留：收付款的 owner_user_id 在 Odoo 侧恒为空（payment 没有「负责人」概念），
//    所以收付款不做 owner 隔离；发票有 invoice_user_id → 已映射成 owner。
import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { getCustomerNames } from '../services/crm-odoo.js';
import { listInvoices, listPayments } from '../services/erp-odoo-invoices.js';
import { odooCallKw } from '../services/odoo-client.js';
import { logger } from '../logger.js';

const finance = new Hono<{ Variables: Variables }>();
finance.use('*', authMiddleware);

/** 主要结算币种 → 人民币参考汇率（量级参考，非实时牌价；页面会明确标注）。 */
const FX_TO_CNY: Record<string, number> = {
  USD: 7.1,
  EUR: 7.7,
  CNY: 1,
  GBP: 9.0,
  RUB: 0.078,
  AED: 1.93,
};

function toCny(amount: number, currency: string): number {
  return amount * (FX_TO_CNY[currency?.toUpperCase()] ?? 1);
}

interface InvoiceRow {
  id: string;
  invoice_no: string;
  partner_id: string;
  /** Odoo 直接带回的客户名，省掉二次查表 */
  partner_name: string;
  invoice_date: string;
  due_date: string | null;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
}

interface PaymentRow {
  id: string;
  direction: string;
  partner_id: string | null;
  invoice_id: string | null;
  purchase_id: string | null;
  amount: number;
  currency: string;
  pay_date: string;
  method: string | null;
  /** Odoo 直接带回的客户名 */
  partner_name: string;
}

/** 应收账龄分桶：0-30 / 31-60 / 61-90 / 90+（未付部分，按 due_date 起算；无 due_date 按开票日）。 */
function agingBucket(dueDate: string | null, invoiceDate: string): number {
  const base = dueDate || invoiceDate;
  const days = Math.floor((Date.now() - new Date(base).getTime()) / 86400000);
  return days;
}

/**
 * 订单号 → 已开票金额（按 `invoice_origin` 聚合已过账的销售发票）。
 *
 * 为什么要这一步：账龄的主口径是 **Odoo 发票余额**，而本地 `trade_receivables`
 * 是「订单分期的回款计划」。同一笔钱一旦开了票，两边都会算一次 ⇒ 应收虚高一倍。
 * 见 2026-11-06 的「订单财务是否都该切 Odoo」复核（docs/40）。
 */
async function invoicedAmountByOrder(orderNos: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const names = [...new Set(orderNos.filter(Boolean))];
  if (!names.length) return map;
  const rows = (await odooCallKw('account.move', 'search_read', [
    [
      ['move_type', '=', 'out_invoice'],
      ['state', '=', 'posted'],
      ['invoice_origin', 'in', names],
    ],
  ], {
    fields: ['invoice_origin', 'amount_total'],
    limit: 2000,
  })) as Array<{ invoice_origin: string | false; amount_total: number }>;
  for (const r of rows) {
    const k = String(r.invoice_origin || '');
    if (!k) continue;
    map.set(k, (map.get(k) ?? 0) + Number(r.amount_total || 0));
  }
  return map;
}

/**
 * 产品标准成本（成本估算的唯一数据源，见 docs/146）
 *
 * `GET /api/business/finance/product-costs?ids=odoo:4783,odoo:4734`
 * → `{ costs: {"odoo:4783": 25.2}, list_prices: {...}, missing: [...], source: 'odoo.standard_price' }`
 *
 * 为什么只有这个来源：这个 Odoo 库没装 sale_margin，`sale.order.line.purchase_price`
 * 不存在（实测 Invalid field）；本地 erp_* 表全空。所以成本只能是「产品标准成本」，
 * 是**估算**不是实际采购成本 —— 页面必须这样标注，别当毛利真相。
 *
 * `list_prices` 是给「出口价目表漏换汇」检测用的（docs/146 §7）：外币单的行单价
 * 若与产品人民币标价一模一样，说明开单时没做汇率换算，不是毛利高。多返回这一个字段
 * 比再加一个接口省一次往返。
 *
 * 失败不阻断页面：返回 `source:'unavailable'` + 空 costs，前端把毛利列显示 `—`。
 */
finance.get('/product-costs', async (c) => {
  const raw = String(c.req.query('ids') || '');
  const nums = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s.replace(/^odoo:/, '')))
    .filter((n) => Number.isInteger(n) && n > 0);
  const uniq = [...new Set(nums)].slice(0, 500);
  if (!uniq.length) return c.json({ costs: {}, list_prices: {}, missing: [], source: 'empty' });

  try {
    const rows = (await odooCallKw('product.product', 'read', [uniq], {
      fields: ['id', 'standard_price', 'list_price'],
    })) as Array<{ id: number; standard_price?: number | false; list_price?: number | false }>;
    const costs: Record<string, number> = {};
    const listPrices: Record<string, number> = {};
    for (const r of rows) {
      costs[`odoo:${r.id}`] = Number(r.standard_price || 0);
      listPrices[`odoo:${r.id}`] = Number(r.list_price || 0);
    }
    const missing = uniq.filter((n) => costs[`odoo:${n}`] === undefined).map((n) => `odoo:${n}`);
    return c.json({
      costs,
      list_prices: listPrices,
      missing,
      source: 'odoo.standard_price',
      fetched_at: new Date().toISOString(),
    });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[business-finance] 读产品标准成本失败（毛利按不可用处理）',
    );
    return c.json({
      costs: {},
      list_prices: {},
      missing: uniq.map((n) => `odoo:${n}`),
      source: 'unavailable',
    });
  }
});

/**
 * `GET /api/business/finance/cash-balance?as_of=YYYY-MM-DD`
 *
 * 银行/现金账户的**已过账**余额（本位币），现金流页的「期初现金」用它。
 *
 * 为什么需要这个接口：现金流页原来把期初余额写成「没有账户余额表」——**这是错的**。
 * Odoo 本来就有日记账 + `asset_cash` 科目 + 已过账分录，一条 read_group 就能算。
 * 实测（docs/147 §1）库里两个 `BNK1` 日记账余额都是 0，因为没有录银行流水；
 * 所以要把「功能有、数据是 0」和「功能都没有」区分开 —— 靠 `posted_entries` 计数。
 *
 * 多公司：两家公司各有一个同名 `BNK1`，逐条列出来（company/journal），
 * 合计只给一个数但可回溯，不把两个同名日记账糊成一个。
 *
 * 只读，不改 Odoo。Odoo 不可用 → `total_cny: null`，前端回落到 `—`（不拿 0 冒充）。
 */
finance.get('/cash-balance', async (c) => {
  const asOf = String(c.req.query('as_of') || '').slice(0, 10) || new Date().toISOString().slice(0, 10);

  try {
    const journals = (await odooCallKw('account.journal', 'search_read',
      [[['type', 'in', ['bank', 'cash']]]],
      { fields: ['id', 'name', 'code', 'type', 'currency_id', 'company_id'] },
    )) as Array<{
      id: number;
      name: string;
      code: string;
      type: string;
      currency_id?: [number, string] | false;
      company_id?: [number, string] | false;
    }>;

    const accounts: Array<{
      company: string;
      journal: string;
      name: string;
      type: string;
      currency: string;
      balance: number;
    }> = [];
    let total = 0;
    let postedEntries = 0;

    for (const j of journals) {
      const rows = (await odooCallKw('account.move.line', 'read_group',
        [[['journal_id', '=', j.id], ['parent_state', '=', 'posted'], ['date', '<=', asOf]], ['balance:sum'], []],
      )) as Array<{ balance?: number; __count?: number }>;
      const balance = Number(rows?.[0]?.balance || 0);
      postedEntries += Number(rows?.[0]?.__count || 0);
      total += balance;
      accounts.push({
        company: Array.isArray(j.company_id) ? j.company_id[1] : '未命名公司',
        journal: j.code || '',
        name: j.name || '',
        type: j.type,
        // 日记账没设币种 → 跟随公司本位币（本项目三家公司都是 CNY，实测）
        currency: Array.isArray(j.currency_id) ? j.currency_id[1] : 'CNY',
        balance,
      });
    }

    return c.json({
      as_of: asOf,
      total_cny: total,
      accounts,
      posted_entries: postedEntries,
      currency: 'CNY',
      source: 'odoo.account.move.line',
      fetched_at: new Date().toISOString(),
    });
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[business-finance] 读银行账户余额失败（期初现金按不可用处理）',
    );
    return c.json({
      as_of: asOf,
      total_cny: null,
      accounts: [],
      posted_entries: 0,
      currency: 'CNY',
      source: 'unavailable',
    });
  }
});

finance.get('/dashboard', async (c) => {
  const user = c.get('user') as AuthUser;
  const db = getDb();

  // ── 取数：Odoo 发票 + 收付款（失败时降级为空，页面不至于 500） ──
  let invoices: InvoiceRow[] = [];
  let payments: PaymentRow[] = [];
  try {
    const invEngines = await listInvoices({ limit: 1000 });
    invoices = invEngines
      // 已作废的不计入账龄（与旧口径一致）
      .filter((i) => i.status !== '已作废')
      // member 只看自己负责的发票；admin 看全量。
      // 发票的 owner 由 Odoo invoice_user_id 经 crm_user_map 翻译而来，
      // 翻译不到时为空串 —— 这种保留给所有人看，避免因映射缺失把数据藏掉。
      .filter((i) => user.role === 'admin' || !i.owner_user_id || i.owner_user_id === user.id)
      .map((i) => ({
        id: i.id,
        invoice_no: i.invoice_no,
        partner_id: i.partner_id,
        invoice_date: i.invoice_date,
        due_date: i.due_date || null,
        currency: i.currency || 'USD',
        status: i.status,
        total_amount: i.total_amount || 0,
        paid_amount: i.paid_amount || 0,
        // 供下方 partners 映射直接取用（Odoo 一次就把名字带回来了）
        partner_name: i.partner_name,
      }));
    payments = (await listPayments({ limit: 1000 })).map((p) => ({
      id: p.id,
      direction: p.direction,
      partner_id: p.partner_id,
      invoice_id: p.invoice_id,
      purchase_id: p.purchase_id,
      amount: p.amount || 0,
      currency: p.currency || 'USD',
      pay_date: p.pay_date,
      method: p.method,
      partner_name: p.partner_name,
    }));
  } catch (err) {
    logger.error({ err }, '[business-finance] 读取 Odoo 财务数据失败，按空数据返回');
  }

  // 归属人显示名：直接用 Odoo 带回来的 partner_name，
  // 省掉原来那次 erp_partners 的二次查询（旧库该表已不再维护）。
  const partners = new Map<string, string>();
  for (const inv of invoices) {
    if (inv.partner_id && inv.partner_name) {
      partners.set(inv.partner_id, inv.partner_name);
    }
  }
  for (const pay of payments) {
    if (pay.partner_id && pay.partner_name && !partners.has(pay.partner_id)) {
      partners.set(pay.partner_id, pay.partner_name);
    }
  }

  // 【T06①】真实应收并入：trade_receivables 回款计划（kind='plan'、status='pending'）
  // ——没推 ERP 的订单应收也计入（经 trade_sales_orders 关联过滤归属；无 due_date 按计划日）。
  interface TradeReceivableRow {
    id: string;
    order_id: string;
    stage: string | null;
    due_date: string | null;
    amount: number;
    currency: string;
    remark: string | null;
    order_no: string;
    customer_id: string | null;
    customer_name: string | null;
  }
  const tradeScopeSql = user.role === 'admin' ? '' : ' AND o.owner_user_id = ?';
  const receivableRows = db
    .prepare(
      `SELECT r.id, r.order_id, r.stage, r.due_date, r.amount, r.currency, r.remark,
              o.order_no, o.customer_id
       FROM trade_receivables r
       JOIN trade_sales_orders o ON o.id = r.order_id AND o.deleted_at IS NULL
       WHERE r.kind = 'plan' AND r.status = 'pending'${tradeScopeSql}`,
    )
    .all(...(user.role === 'admin' ? [] : [user.id])) as Array<
    Omit<TradeReceivableRow, 'customer_name'>
  >;
  // 客户名从 Odoo 取（本地 crm_customers 已删，见 docs/168）
  const receivableCustomerNames = await getCustomerNames(
    Array.from(
      new Set(receivableRows.map((r) => String(r.customer_id || '')).filter(Boolean)),
    ),
  );
  const tradeReceivables: TradeReceivableRow[] = receivableRows.map((r) => ({
    ...r,
    customer_name: receivableCustomerNames.get(String(r.customer_id)) ?? null,
  }));

  // 已经开过票的订单：应收口径交给 Odoo 发票，本地计划不再并进来（否则同一笔算两次）。
  const invoicedByOrder = await invoicedAmountByOrder(
    tradeReceivables.map((r) => r.order_no),
  ).catch((err) => {
    // Odoo 读不到时不敢乱剔：宁可保留（可能轻微双计）也不能把真实应收抹掉。
    logger.warn(
      { err: (err as Error).message?.slice(0, 120) },
      '[business-finance] 读已开票金额失败，本地回款计划全量并入（可能双计）',
    );
    return new Map<string, number>();
  });

  // ── 应收账龄（销售发票未付部分） ──
  const buckets = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 } as Record<string, number>;
  const overdueList: Array<{
    invoice_no: string;
    partner: string;
    currency: string;
    outstanding: number;
    overdue_days: number;
  }> = [];
  let totalReceivableCny = 0;

  for (const inv of invoices) {
    const outstanding = (inv.total_amount || 0) - (inv.paid_amount || 0);
    if (outstanding <= 0.005) continue;
    totalReceivableCny += toCny(outstanding, inv.currency);
    const days = agingBucket(inv.due_date, inv.invoice_date);
    if (days <= 30) buckets['0-30'] += toCny(outstanding, inv.currency);
    else if (days <= 60) buckets['31-60'] += toCny(outstanding, inv.currency);
    else if (days <= 90) buckets['61-90'] += toCny(outstanding, inv.currency);
    else buckets['90+'] += toCny(outstanding, inv.currency);
    // 🔴 2026-11-25（docs/170）：逾期榜原先**只收 90 天以上的**（push 写在 else 分支里），
    //   结果看板「逾期应收 ¥0 / 0 笔待催收」，而台账里明明有一张 7 天前到期的发票。
    //   逾期口径与台账 `isOverdue()` 一致：到期日已过即逾期（days > 0），与账龄桶无关。
    if (days > 0) {
      overdueList.push({
        invoice_no: inv.invoice_no,
        partner: partners.get(inv.partner_id) || inv.partner_id,
        currency: inv.currency,
        outstanding,
        overdue_days: days,
      });
    }
  }
  overdueList.sort((a, b) => b.overdue_days - a.overdue_days);

  // ── 【T06①】外贸应收账龄（trade_receivables pending 计划并桶展示） ──
  // 与 erp 口径分别统计再合并：buckets 叠加、总额单独字段、逾期榜并列。
  const tradeBuckets = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 } as Record<string, number>;
  const tradeOverdueList: Array<{
    source: string;
    no: string;
    partner: string;
    currency: string;
    outstanding: number;
    overdue_days: number;
  }> = [];
  let tradeReceivableTotalCny = 0;
  /** 因已开票而剔出总桶的本地计划（透明化：不让总额变小变成无解释的黑箱） */
  const overlappedPlans: Array<{ order_no: string; amount: number; currency: string }> = [];
  let overlappedCny = 0;
  for (const r of tradeReceivables) {
    const amount = r.amount || 0;
    if (amount <= 0.005) continue;
    if ((invoicedByOrder.get(r.order_no) ?? 0) > 0.005) {
      overlappedPlans.push({ order_no: r.order_no, amount, currency: r.currency });
      overlappedCny += toCny(amount, r.currency);
      continue;
    }
    tradeReceivableTotalCny += toCny(amount, r.currency);
    const base = r.due_date || new Date().toISOString().slice(0, 10);
    const days = Math.floor((Date.now() - new Date(base).getTime()) / 86400000);
    if (days <= 30) tradeBuckets['0-30'] += toCny(amount, r.currency);
    else if (days <= 60) tradeBuckets['31-60'] += toCny(amount, r.currency);
    else if (days <= 90) tradeBuckets['61-90'] += toCny(amount, r.currency);
    else {
      tradeBuckets['90+'] += toCny(amount, r.currency);
      tradeOverdueList.push({
        source: '外贸订单',
        no: r.order_no,
        partner: r.customer_name || r.customer_id || '未关联客户',
        currency: r.currency,
        outstanding: amount,
        overdue_days: days,
      });
    }
    // 并入总桶（合并展示口径）
    if (days <= 30) buckets['0-30'] += toCny(amount, r.currency);
    else if (days <= 60) buckets['31-60'] += toCny(amount, r.currency);
    else if (days <= 90) buckets['61-90'] += toCny(amount, r.currency);
    else buckets['90+'] += toCny(amount, r.currency);
    totalReceivableCny += toCny(amount, r.currency);
  }
  tradeOverdueList.sort((a, b) => b.overdue_days - a.overdue_days);

  // ── 多币种敞口（应收 - 应付 按币种） ──
  const byCurrency = new Map<string, { receivable: number; payable: number }>();
  for (const inv of invoices) {
    const outstanding = (inv.total_amount || 0) - (inv.paid_amount || 0);
    if (outstanding <= 0.005) continue;
    const cur = (inv.currency || 'USD').toUpperCase();
    const e = byCurrency.get(cur) ?? { receivable: 0, payable: 0 };
    e.receivable += outstanding;
    byCurrency.set(cur, e);
  }
  // 应付口径：采购发票没有独立表，用「付款方向=付款 且 purchase_id 非空」的历史净流出做近似敞口
  for (const pay of payments) {
    if (pay.direction !== '付款') continue;
    const cur = (pay.currency || 'USD').toUpperCase();
    const e = byCurrency.get(cur) ?? { receivable: 0, payable: 0 };
    e.payable += pay.amount;
    byCurrency.set(cur, e);
  }
  const exposure = [...byCurrency.entries()]
    .map(([currency, v]) => ({
      currency,
      receivable: Math.round(v.receivable * 100) / 100,
      payable: Math.round(v.payable * 100) / 100,
      net_cny: Math.round(toCny(v.receivable - v.payable, currency)),
    }))
    .sort((a, b) => Math.abs(b.net_cny) - Math.abs(a.net_cny));

  // ── 垫资占用：先付供应商、后收客户的在途资金（付款无对应收款核销的净额，按 CNY 折算） ──
  const paidOutCny = payments
    .filter((p) => p.direction === '付款')
    .reduce((s, p) => s + toCny(p.amount, p.currency), 0);
  const receivedCny = payments
    .filter((p) => p.direction === '收款')
    .reduce((s, p) => s + toCny(p.amount, p.currency), 0);
  const advanceOccupiedCny = Math.max(0, paidOutCny - receivedCny);

  // ── 客户集中度（应收口径，Top5） ──
  const byPartner = new Map<string, number>();
  for (const inv of invoices) {
    const outstanding = (inv.total_amount || 0) - (inv.paid_amount || 0);
    if (outstanding <= 0.005) continue;
    const name = partners.get(inv.partner_id) || inv.partner_id;
    byPartner.set(name, (byPartner.get(name) ?? 0) + toCny(outstanding, inv.currency));
  }
  const concentration = [...byPartner.entries()]
    .map(([partner, amount_cny]) => ({
      partner,
      amount_cny: Math.round(amount_cny),
      pct: totalReceivableCny > 0 ? Math.round((amount_cny / totalReceivableCny) * 100) : 0,
    }))
    .sort((a, b) => b.amount_cny - a.amount_cny)
    .slice(0, 5);

  // ── 近期付款计划（未来 30 天到期的销售发票，提醒催收） ──
  const upcomingDue = invoices
    .filter((inv) => {
      const outstanding = (inv.total_amount || 0) - (inv.paid_amount || 0);
      if (outstanding <= 0.005 || !inv.due_date) return false;
      const days = Math.ceil(
        (new Date(inv.due_date).getTime() - Date.now()) / 86400000,
      );
      return days >= 0 && days <= 30;
    })
    .map((inv) => ({
      invoice_no: inv.invoice_no,
      partner: partners.get(inv.partner_id) || inv.partner_id,
      currency: inv.currency,
      outstanding: Math.round(((inv.total_amount || 0) - (inv.paid_amount || 0)) * 100) / 100,
      due_date: inv.due_date as string,
    }))
    .slice(0, 10);

  return c.json({
    receivable: {
      total_cny: Math.round(totalReceivableCny),
      buckets: Object.fromEntries(
        Object.entries(buckets).map(([k, v]) => [k, Math.round(v)]),
      ),
      overdue_top: [
        ...overdueList.slice(0, 8).map((v) => ({ source: '销售发票', no: v.invoice_no, partner: v.partner, currency: v.currency, outstanding: v.outstanding, overdue_days: v.overdue_days })),
        ...tradeOverdueList.slice(0, 8),
      ].sort((a, b) => b.overdue_days - a.overdue_days).slice(0, 8),
    },
    // 【T06①】外贸应收（trade_receivables pending 计划；与 erp 口径分列）
    trade_receivable_total_cny: Math.round(tradeReceivableTotalCny),
    trade_receivable_buckets: Object.fromEntries(
      Object.entries(tradeBuckets).map(([k, v]) => [k, Math.round(v)]),
    ),
    // 已开票订单的本地回款计划不并入总桶（否则与发票余额重复计）。
    // 这里如实列出被剔除的单，方便财务核对「为什么这块没算」。
    trade_receivable_overlap: {
      count: overlappedPlans.length,
      amount_cny: Math.round(overlappedCny),
      orders: overlappedPlans.slice(0, 10),
      note: '这些订单在 Odoo 已开票，应收已按发票余额计入，本地分期计划不再重复相加',
    },
    exposure,
    advance_occupied_cny: Math.round(advanceOccupiedCny),
    concentration,
    upcoming_due: upcomingDue,
    fx_note: `汇率参考常量（USD≈${FX_TO_CNY.USD}、EUR≈${FX_TO_CNY.EUR}，非实时牌价），仅用于量级判断`,
    has_data: invoices.length > 0 || payments.length > 0 || tradeReceivables.length > 0,
  });
});

export default finance;
