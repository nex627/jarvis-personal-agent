/**
 * 客户与订单盈利（`/finance/profitability`，原型 `profitabilityPage`）
 *
 * ## 两个口径，分开算，绝不混减
 *
 * - **发票口径（收入）**：发票金额折 CNY。真值，来自 `/api/erp/invoices`。
 * - **订单口径（估算毛利）**：`订单额 − Σ(行数量 × 产品标准成本)`，折 CNY。
 *   成本来自 Odoo `product.standard_price`（docs/146 实测：本库没有
 *   `sale.order.line.purchase_price`，也没装 sale_margin）。
 *
 * ⚠️ 两条不能相减：发票的 `order_id` 当前全是 null（实测），发票与订单关联不上。
 * 所以「客户收入表」里的收入是发票口径，毛利列是订单口径，页脚明确写「不可相减」，
 * 并另给一张整表都是订单口径的「订单毛利」表。
 *
 * ## 为什么叫「估算」
 *
 * 标准成本是**当前**标准成本，不是下单时点快照；不含运费/关税/退税/制造费用；
 * 部分产品（运费、服务）`standard_price = 0`，这些行不能当 0 成本 ——
 * 只要一单里有一行缺成本，该单毛利就显示 `—`，并计入「未计价」计数。
 *
 * ## ⚠未换汇：这不是毛利高，是价目表没换汇（docs/146 §7）
 *
 * 外币单的收入按参考汇率折 CNY，成本是本位币不折 —— 数学没错。但实测发现
 * `S00165~S00169` 这批 USD 单的行单价与产品**人民币标价一模一样**
 * （如 3,053.4598 对 3,053.4598），价目表「出口价目表 (USD)」沿用了人民币数字，
 * 等于按 1:1 报美元价。收入折 CNY 后被放大 7.1 倍，毛利率冲到 89.9%。
 * 判据：外币单里过半行的单价与 `list_price` 相差 ≤0.5% → 标「⚠未换汇」。
 * 这是**数据问题，不是算错**，所以只在页面上标出来，不擅自改口径也不改 Odoo。
 *
 * ## 客户不含链接
 *
 * 发票只带 `partner_name`，没有 CRM 客户 ID。所以客户名不做成链接——
 * 用名字去猜 id 会跳到错误的客户（同名、改名都会错），宁可少一个入口。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDownLeft,
  Boxes,
  Loader2,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { BarRow, EmptyHint, PageBody, Panel, Stat, StatGrid, TABLE, TD, TH, TR } from '@/components/biz/ui';
import { usePageActions } from '@/stores/page-actions';
import {
  downloadCsv,
  isOverdue,
  moneyCny,
  outstanding,
  toCny,
  useFinanceData,
  wan,
} from './finance-data';

type Period = 'month' | 'quarter' | 'year';

const PERIODS: Array<{ key: Period; label: string }> = [
  { key: 'month', label: '本月' },
  { key: 'quarter', label: '本季度' },
  { key: 'year', label: '本年' },
];

/* ── 订单口径的类型与解析 ─────────────────────────────────────── */

interface OrderItem {
  name: string;
  qty: string | number;
  price: number;
  /** `odoo:4783`；缺这个键 = 该行查不到标准成本，不能当 0 */
  product_id?: string;
}

interface BizOrder {
  id: string;
  order_no?: string;
  customer_name?: string;
  currency?: string;
  total_amount?: number;
  items?: string | OrderItem[];
  created_at?: string;
  status?: string;
}

function parseOrderItems(raw: BizOrder['items']): OrderItem[] {
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x) => {
      const r = (x ?? {}) as Record<string, unknown>;
      return {
        name: String(r.name ?? ''),
        qty: (r.qty ?? 0) as string | number,
        price: Number(r.price ?? 0) || 0,
        product_id: r.product_id ? String(r.product_id) : undefined,
      };
    })
    .filter((x) => x.name);
}

/** 周期起点（含当天）：本月 1 日 / 本季首月 1 日 / 1 月 1 日 */
function periodStart(p: Period, now = new Date()): string {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d =
    p === 'month'
      ? new Date(y, m, 1)
      : p === 'quarter'
        ? new Date(y, Math.floor(m / 3) * 3, 1)
        : new Date(y, 0, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const monthOf = (date: string | null | undefined) => String(date ?? '').slice(0, 7);

export function ProfitabilityPage() {
  const navigate = useNavigate();
  const { invoices, loading, error, reload } = useFinanceData();
  const [period, setPeriod] = useState<Period>('year');

  /* ── 订单口径数据：订单 + 产品标准成本（docs/146 方案 A） ───── */
  const [orders, setOrders] = useState<BizOrder[]>([]);
  const [costs, setCosts] = useState<Record<string, number>>({});
  const [listPrices, setListPrices] = useState<Record<string, number>>({});
  const [costSource, setCostSource] = useState<string>('pending');
  const [orderLoading, setOrderLoading] = useState(true);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      setOrderLoading(true);
      setOrderError(null);
      try {
        const res = await api.get<{ orders?: BizOrder[] }>('/api/business/orders?limit=500');
        if (!alive) return;
        const rows = (res.orders ?? []).filter((o) => o.status !== '已取消' && o.status !== '已作废');
        setOrders(rows);

        // 只查用到的产品，别整库拉标准成本
        const ids = new Set<string>();
        for (const o of rows) {
          for (const it of parseOrderItems(o.items)) {
            if (it.product_id) ids.add(it.product_id);
          }
        }
        if (!ids.size) {
          setCosts({});
          setListPrices({});
          setCostSource('empty');
          return;
        }
        const costRes = await api.get<{
          costs?: Record<string, number>;
          list_prices?: Record<string, number>;
          source?: string;
        }>(`/api/business/finance/product-costs?ids=${encodeURIComponent([...ids].join(','))}`);
        if (!alive) return;
        setCosts(costRes.costs ?? {});
        setListPrices(costRes.list_prices ?? {});
        setCostSource(costRes.source || 'unknown');
      } catch (err) {
        if (alive) setOrderError((err as { message?: string })?.message || '订单数据加载失败');
      } finally {
        if (alive) setOrderLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  /** 周期内订单（按订单日期） */
  const scopedOrders = useMemo(() => {
    const from = periodStart(period);
    return orders.filter((o) => {
      const d = String(o.created_at ?? '').slice(0, 10);
      return !d || d >= from;
    });
  }, [orders, period]);

  /**
   * 每张订单的估算成本。
   * 口径（见 docs/146 §2 方案 A）：Σ(行数量 × 产品标准成本)。
   * 标准成本以公司本位币（CNY）计价，所以不乘订单汇率 —— 收入折 CNY、成本是 CNY，
   * 两边同量纲。唯一的例外是价目表漏换汇（见文件头注释），那种情况单独标出来。
   * 只要有一行查不到成本（无 product_id 或标准成本 ≤ 0），该单标 `partial`/`none`，
   * 毛利一律不给数 —— 拿 0 顶上去会算出虚高毛利。
   */
  const orderMargin = useMemo(() => {
    const rows = scopedOrders.map((o) => {
      const items = parseOrderItems(o.items);
      let cost = 0;
      let costed = 0;
      for (const it of items) {
        const std = it.product_id ? costs[it.product_id] : undefined;
        if (std != null && std > 0) {
          cost += (Number(it.qty) || 0) * std;
          costed += 1;
        }
      }
      /**
       * 「价格疑未换汇」检测（docs/146 §7）：
       * 外币单里，行单价与产品**人民币标价**一字不差 —— 这不是巧合，是开单时
       * 没做汇率换算（USD 价目表直接沿用了 CNY 报价数字）。此时收入按汇率折 CNY
       * 会被放大，毛利率自然虚高，跟赚多赚少无关。
       * 判据取宽松些（±0.5%），只要求过半行命中，避免尾差漏判。
       */
      let sameAsList = 0;
      let priceRows = 0;
      for (const it of items) {
        const list = it.product_id ? listPrices[it.product_id] : undefined;
        const px = Number(it.price) || 0;
        if (!list || list <= 0 || px <= 0) continue;
        priceRows += 1;
        if (Math.abs(px - list) / list <= 0.005) sameAsList += 1;
      }
      const foreign = (o.currency || 'CNY').toUpperCase() !== 'CNY';
      const unconverted = foreign && priceRows > 0 && sameAsList / priceRows >= 0.5;

      const amountCny = toCny(Number(o.total_amount ?? 0), o.currency || 'CNY');
      const complete = items.length > 0 && costed === items.length;
      return {
        order: o.order_no || o.id,
        customer: o.customer_name || '未命名客户',
        date: String(o.created_at ?? '').slice(0, 10),
        currency: (o.currency || 'CNY').toUpperCase(),
        amountCny,
        costCny: cost,
        complete,
        costed,
        lines: items.length,
        unconverted,
        margin: complete ? amountCny - cost : null,
        marginPct: complete && amountCny > 0 ? ((amountCny - cost) / amountCny) * 100 : null,
      };
    });
    return rows.sort((a, b) => b.amountCny - a.amountCny);
  }, [scopedOrders, costs, listPrices]);

  const orderTotals = useMemo(() => {
    const complete = orderMargin.filter((o) => o.complete);
    // 未换汇的单：数学算得出，但收入被汇率放大，算进去等于把假数当结论
    const usable = complete.filter((o) => !o.unconverted);
    const amount = orderMargin.reduce((s, o) => s + o.amountCny, 0);
    const cost = usable.reduce((s, o) => s + o.costCny, 0);
    const margin = usable.reduce((s, o) => s + (o.margin ?? 0), 0);
    const usableAmount = usable.reduce((s, o) => s + o.amountCny, 0);
    return {
      amount,
      cost,
      margin,
      marginPct: usableAmount > 0 ? (margin / usableAmount) * 100 : null,
      usableCount: usable.length,
      completeCount: complete.length,
      incompleteCount: orderMargin.length - complete.length,
      // 毛利率 >60% 基本不是"赚得多"，而是售价与成本不同量纲（docs/146 §7）
      highMarginCount: usable.filter((o) => (o.marginPct ?? 0) > 60).length,
      // 外币单行单价 == 产品人民币标价 → 价目表漏换汇，不是成本口径问题
      unconvertedCount: complete.filter((o) => o.unconverted).length,
    };
  }, [orderMargin]);

  /** 客户维度：收入（发票口径）+ 估算毛利（订单口径），两列不相减 */
  const customerMargin = useMemo(() => {
    const map = new Map<string, { margin: number | null; cost: number; amount: number }>();
    for (const o of orderMargin) {
      const cur = map.get(o.customer) ?? { margin: 0, cost: 0, amount: 0 };
      cur.amount += o.amountCny;
      if (o.complete && !o.unconverted) {
        cur.margin = (cur.margin ?? 0) + (o.margin ?? 0);
        cur.cost += o.costCny;
      } else {
        // 缺成本 or 未换汇 → 该客户整体不给毛利，避免把放大后的收入当毛利
        cur.margin = null;
      }
      map.set(o.customer, cur);
    }
    return map;
  }, [orderMargin]);

  /** 产品维度毛利（估算）：订单行 × 标准成本。未换汇的单整单排除，否则单价被高估 7 倍 */
  const byProduct = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; amountCny: number; costCny: number; complete: boolean }>();
    const skipped = new Set(orderMargin.filter((o) => o.unconverted).map((o) => o.order));
    for (const o of scopedOrders) {
      const key = o.order_no || o.id;
      if (skipped.has(key)) continue;
      const items = parseOrderItems(o.items);
      for (const it of items) {
        const qty = Number(it.qty) || 0;
        const lineCny = toCny(qty * (Number(it.price) || 0), o.currency || 'CNY');
        const std = it.product_id ? costs[it.product_id] : undefined;
        const cur =
          map.get(it.name) ?? { name: it.name, qty: 0, amountCny: 0, costCny: 0, complete: true };
        cur.qty += qty;
        cur.amountCny += lineCny;
        if (std != null && std > 0) cur.costCny += qty * std;
        else cur.complete = false;
        map.set(it.name, cur);
      }
    }
    return [...map.values()].sort((a, b) => b.amountCny - a.amountCny).slice(0, 8);
  }, [scopedOrders, costs, orderMargin]);


  /** 周期内发票（按开票日） */
  const scoped = useMemo(() => {
    const from = periodStart(period);
    return invoices.filter((inv) => {
      const d = String(inv.invoice_date ?? '').slice(0, 10);
      return d >= from && inv.status !== '已作废';
    });
  }, [invoices, period]);

  const revenueCny = useMemo(
    () => scoped.reduce((s, inv) => s + toCny(Number(inv.total_amount ?? 0), inv.currency), 0),
    [scoped],
  );

  /** 按客户汇总（收入降序） */
  const byCustomer = useMemo(() => {
    const map = new Map<string, { name: string; orders: Set<string>; revenue: number; invoices: number }>();
    for (const inv of scoped) {
      const name = inv.partner_name || '未命名客户';
      const cur = map.get(name) ?? { name, orders: new Set<string>(), revenue: 0, invoices: 0 };
      if (inv.order_id) cur.orders.add(inv.order_id);
      cur.revenue += toCny(Number(inv.total_amount ?? 0), inv.currency);
      cur.invoices += 1;
      map.set(name, cur);
    }
    return [...map.values()].sort((a, b) => b.revenue - a.revenue);
  }, [scoped]);

  /**
   * 近 3 个月收入趋势（发票口径，真实）。
   * 订单口径的月度毛利没有做：订单日期与开票月份不同源，叠在一张图里会误导。
   */
  const monthly = useMemo(() => {
    const now = new Date();
    const list: Array<{ month: string; revenue: number }> = [];
    for (let i = 2; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const revenue = invoices
        .filter((inv) => monthOf(inv.invoice_date) === key && inv.status !== '已作废')
        .reduce((s, inv) => s + toCny(Number(inv.total_amount ?? 0), inv.currency), 0);
      list.push({ month: key, revenue });
    }
    return list;
  }, [invoices]);

  /** 观察：从数据里直接数出来的事实，不做推断 */
  const observations = useMemo(() => {
    const out: string[] = [];
    if (byCustomer.length === 0) return out;
    const top = byCustomer[0];
    out.push(`收入最高：${top.name}，${moneyCny(top.revenue)}，占周期收入 ${Math.round((top.revenue / Math.max(revenueCny, 1)) * 100)}%`);
    const top3 = byCustomer.slice(0, 3).reduce((s, c) => s + c.revenue, 0);
    if (byCustomer.length > 3) {
      out.push(`前 3 名客户占 ${Math.round((top3 / Math.max(revenueCny, 1)) * 100)}%，集中度${top3 / Math.max(revenueCny, 1) > 0.7 ? '偏高，需关注单一客户依赖' : '在可控范围'}`);
    }
    const overdue = invoices.filter((i) => isOverdue(i));
    if (overdue.length > 0) {
      const amt = overdue.reduce((s, i) => s + toCny(outstanding(i), i.currency), 0);
      out.push(`有 ${overdue.length} 张发票逾期未收，合计 ${moneyCny(amt)}——收入已确认但现金没回来`);
    }
    const noOrder = scoped.filter((i) => !i.order_id).length;
    if (noOrder > 0) out.push(`${noOrder} 张发票没有关联销售订单，无法归到订单维度`);
    return out;
  }, [byCustomer, revenueCny, invoices, scoped]);

  const exportCsv = () => {
    downloadCsv(
      '客户收入',
      ['客户', '订单数', '发票数', '收入（折 CNY）', '估算毛利（订单口径）', '估算毛利率'],
      byCustomer.map((c) => {
        const cm = customerMargin.get(c.name);
        const margin = cm?.margin ?? null;
        const pct = margin != null && cm && cm.amount > 0 ? `${((margin / cm.amount) * 100).toFixed(1)}%` : '—';
        return [
          c.name,
          c.orders.size,
          c.invoices,
          Math.round(c.revenue),
          margin == null ? '—' : Math.round(margin),
          pct,
        ];
      }),
    );
  };

  // 顶栏「导出分析」接真实动作（页面内不再重复放按钮，与单证页同一条规矩）
  usePageActions('finance-profitability', { 'export-profitability': exportCsv });

  return (
    <PageBody>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
            FINANCE · PROFITABILITY
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-foreground">客户与订单盈利</h1>
          <p className="mt-1 text-[11px] text-muted-foreground">
            收入按发票（真值）；<strong className="text-foreground">毛利为订单口径的估算值</strong>
            ＝订单额 − Σ(行数量 × 产品标准成本)。标准成本取自 Odoo，不含运费/关税/退税，
            且是当前标准成本而非下单快照 —— 不能与左侧发票收入相减。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-[11px]"
            onClick={() => navigate('/finance')}
          >
            <ArrowDownLeft className="mr-1 size-3" /> 财务看板
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 text-[11px]"
            onClick={() => {
              void reload();
              setReloadTick((t) => t + 1);
            }}
          >
            <RefreshCw className={['size-3', loading ? 'animate-spin' : ''].join(' ')} />
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-muted-foreground">统计周期</span>
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {PERIODS.map((p) => {
            const active = p.key === period;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => setPeriod(p.key)}
                aria-current={active ? 'page' : undefined}
                className={[
                  'px-3 py-1.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground">
          按开票日统计 · 已排除作废发票
        </span>
      </div>

      <StatGrid>
        <Stat
          icon={TrendingUp}
          label="营业收入"
          value={revenueCny > 0 ? wan(revenueCny) : '—'}
          meta={`${scoped.length} 张发票`}
          tone="navy"
        />
        <Stat
          icon={Boxes}
          label="订单数"
          value={orderMargin.length}
          meta={
            orderMargin.length
              ? `${orderTotals.usableCount} 张可用于毛利 · ${orderTotals.incompleteCount} 张缺成本${
                  orderTotals.unconvertedCount > 0 ? ` · ${orderTotals.unconvertedCount} 张未换汇` : ''
                }`
              : '周期内无订单'
          }
          tone="bronze"
        />
        <Stat
          icon={Users}
          label="客户数"
          value={byCustomer.length}
          meta={byCustomer.length ? `单客户均 ${wan(revenueCny / byCustomer.length)}` : '—'}
          tone="green"
        />
        <Stat
          icon={Sparkles}
          label="估算毛利率"
          value={orderTotals.marginPct == null ? '—' : `${orderTotals.marginPct.toFixed(1)}%`}
          meta={
            orderTotals.marginPct == null
              ? orderLoading
                ? '成本加载中…'
                : '无可计价订单'
              : orderTotals.unconvertedCount > 0
                ? `只算 ${orderTotals.usableCount} 张 · ${orderTotals.unconvertedCount} 张未换汇不计入`
                : orderTotals.highMarginCount > 0
                  ? `估算毛利 ${wan(orderTotals.margin)} · ${orderTotals.highMarginCount} 张毛利率异常`
                  : `估算毛利 ${wan(orderTotals.margin)} · 按标准成本`
          }
          tone="amber"
        />
      </StatGrid>

      {error ? (
        <div className="rounded-xl border border-border/70 bg-card">
          <EmptyHint title="发票数据加载失败" hint={error} />
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在汇总收入…
        </div>
      ) : scoped.length === 0 && orderMargin.length === 0 ? (
        <div className="rounded-xl border border-border/70 bg-card">
          <EmptyHint
            title={`${PERIODS.find((p) => p.key === period)?.label}既没有开票记录，也没有订单`}
            hint="换个更长的周期，或在发票台账/订单中心确认本期是否已开票、有订单。"
            action={
              <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => setPeriod('year')}>
                切到本年
              </Button>
            }
          />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px] lg:items-start">
          <div className="flex flex-col gap-4">
            <Panel
              title="客户收入"
              subtitle="收入按发票；后两列是订单口径的估算毛利，两列不可相减"
              action={<span className="text-[11px] text-muted-foreground">{byCustomer.length} 位客户</span>}
            >
              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead>
                    <tr className="border-b border-border/60">
                      <th className={TH}>客户</th>
                      <th className={TH}>订单数</th>
                      <th className={TH}>发票数</th>
                      <th className={TH}>收入</th>
                      <th className={TH}>估算毛利</th>
                      <th className={TH}>估算毛利率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCustomer.map((c) => {
                      const cm = customerMargin.get(c.name);
                      const margin = cm?.margin ?? null;
                      const pct =
                        margin != null && cm && cm.amount > 0 ? (margin / cm.amount) * 100 : null;
                      return (
                        <tr key={c.name} className={TR}>
                          <td className={TD}>
                            <span className="block text-[13px] font-medium text-foreground">{c.name}</span>
                          </td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{c.orders.size}</td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{c.invoices}</td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{moneyCny(c.revenue)}</td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                            {margin == null ? '—' : moneyCny(margin)}
                          </td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                            {pct == null ? '—' : `${pct.toFixed(1)}%`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
                「收入」是发票口径，「估算毛利」是订单口径（订单额 − 标准成本），两者统计对象不同，
                <strong className="text-foreground">不能相减</strong>。客户名不做成链接：发票只带客户名称、没有 CRM
                客户 ID，按名字猜 id 会跳到错误的客户。
              </p>
            </Panel>

            <Panel
              title="订单毛利（估算）"
              subtitle="整表订单口径：订单额 − Σ(行数量 × 产品标准成本)"
              action={
                <span className="text-[11px] text-muted-foreground">
                  {orderTotals.completeCount}/{orderMargin.length} 张可计价
                  {orderTotals.unconvertedCount > 0
                    ? `，其中 ${orderTotals.unconvertedCount} 张未换汇`
                    : ''}
                </span>
              }
            >
              {orderLoading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> 正在取订单与标准成本…
                </div>
              ) : orderMargin.length === 0 ? (
                <EmptyHint
                  title={orderError ? '订单数据加载失败' : '周期内没有订单'}
                  hint={orderError || '换个更长的周期，或在订单中心确认本期是否有订单。'}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className={TABLE}>
                    <thead>
                      <tr className="border-b border-border/60">
                        <th className={TH}>订单</th>
                        <th className={TH}>客户</th>
                        <th className={TH}>日期</th>
                        <th className={TH}>订单额</th>
                        <th className={TH}>估算成本</th>
                        <th className={TH}>估算毛利</th>
                        <th className={TH}>毛利率</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderMargin.slice(0, 20).map((o) => (
                        <tr key={o.order} className={TR}>
                          <td className={TD}>
                            <span className="block text-[13px] font-medium text-foreground">{o.order}</span>
                          </td>
                          <td className={[TD, 'text-[13px]'].join(' ')}>{o.customer}</td>
                          <td className={[TD, 'text-[12px] text-muted-foreground'].join(' ')}>{o.date || '—'}</td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>{moneyCny(o.amountCny)}</td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                            {o.complete ? moneyCny(o.costCny) : '—'}
                          </td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                            {o.margin == null ? '—' : moneyCny(o.margin)}
                          </td>
                          <td className={[TD, 'text-[13px] tabular-nums'].join(' ')}>
                            {o.marginPct == null ? (
                              '—'
                            ) : (
                              <span
                                className={
                                  o.marginPct > 60 || o.unconverted
                                    ? 'font-medium text-amber-600'
                                    : o.marginPct < 0
                                      ? 'font-medium text-rose-600'
                                      : undefined
                                }
                                title={
                                  o.unconverted
                                    ? `这张单是 ${o.currency} 单，但行单价与产品人民币标价一致 —— 出口价目表大概率没做汇率换算，收入折 CNY 后会被放大。不是毛利高，先改价目表`
                                    : o.marginPct > 60
                                      ? '毛利率异常高：先核对这张单的价目表有没有换汇，再看产品标准成本是否只含材料'
                                      : undefined
                                }
                              >
                                {o.marginPct.toFixed(1)}%
                                {o.unconverted ? ' ⚠未换汇' : o.marginPct > 60 ? ' ⚠' : ''}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="border-t border-border/60 bg-secondary/50 px-5 py-2.5 text-[11px] text-muted-foreground">
                成本源：Odoo <code className="rounded bg-muted px-1">product.standard_price</code>
                {costSource === 'unavailable' ? '（读取失败，成本按不可用处理）' : ''}。
                一行缺成本即整单不给毛利（不拿 0 顶）；
                {orderTotals.incompleteCount > 0
                  ? `本周期 ${orderTotals.incompleteCount} 张订单因产品缺标准成本未计价。`
                  : '本周期订单全部可计价，但仍不含运费/关税/退税。'}
                {orderTotals.highMarginCount > 0
                  ? ` ${orderTotals.highMarginCount} 张毛利率高于 60%（标 ⚠）：这不是赚得多。`
                  : ''}
                {orderTotals.unconvertedCount > 0
                  ? `其中 ${orderTotals.unconvertedCount} 张标「⚠未换汇」——外币单的行单价与产品人民币标价一字不差，说明出口价目表沿用了人民币数字没做换算，收入折 CNY 后被放大，毛利率是算出来的假象。先修价目表再拿毛利率做判断。`
                  : orderTotals.highMarginCount > 0
                    ? '先核对订单价目表有没有换汇，再看产品标准成本是否只含材料。'
                    : ''}
              </p>
            </Panel>
          </div>

          <div className="flex flex-col gap-4">
            <Panel title="月度趋势" subtitle="近 3 个月已开票收入">
              <ul className="space-y-3 px-5 pb-4">
                {monthly.map((m) => (
                  <BarRow
                    key={m.month}
                    label={m.month}
                    value={m.revenue > 0 ? wan(m.revenue) : '—'}
                    pct={
                      m.revenue > 0
                        ? Math.round((m.revenue / Math.max(...monthly.map((x) => x.revenue), 1)) * 100)
                        : 0
                    }
                    tone="navy"
                  />
                ))}
              </ul>
            </Panel>

            <Panel
              title="产品毛利（估算）"
              subtitle={
                orderTotals.unconvertedCount > 0
                  ? '按订单行聚合，成本取产品标准成本；未换汇的单不计入'
                  : '按订单行聚合，成本取产品标准成本'
              }
            >
              {byProduct.length === 0 ? (
                <EmptyHint title="周期内没有订单行" hint="订单行带不出产品或没有订单时，这里无从聚合。" />
              ) : (
                <ul className="space-y-2.5 px-5 pb-4">
                  {byProduct.map((p) => {
                    const margin = p.complete ? p.amountCny - p.costCny : null;
                    const pct =
                      margin != null && p.amountCny > 0 ? (margin / p.amountCny) * 100 : null;
                    return (
                      <li key={p.name} className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[12px] text-foreground" title={p.name}>
                            {p.name}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            数量 {p.qty} · 销售额 {moneyCny(p.amountCny)}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-[12px] font-medium tabular-nums text-foreground">
                            {margin == null ? '—' : moneyCny(margin)}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {pct == null ? '缺成本' : `${pct.toFixed(1)}%`}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            <Panel title="观察" subtitle="从当前数据直接数出来的，不是推断">
              {observations.length === 0 ? (
                <EmptyHint title="暂无可观察项" hint="周期内没有收入数据。" />
              ) : (
                <ul className="space-y-2 px-5 pb-4 text-[11px] text-muted-foreground">
                  {observations.map((o) => (
                    <li key={o} className="flex gap-1.5">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-brand-500" />
                      <span>{o}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      )}
    </PageBody>
  );
}

export default ProfitabilityPage;
