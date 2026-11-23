/**
 * 供应商 360 整页 `/erp/suppliers/:id`（docs/142 P1 第二项）
 *
 * 原型 `supplier360Page()` 的结构：
 *   entity-hero（建筑图标 / kicker / 名称 + 准入状态 + 等级）
 *   → tabbar 5 项（概览 / 产品与价格 / 采购与到货 / 质量表现 / 付款）
 *   → 左内容 + 右栏 4 卡（主联系人 / 合作表现 / 应付与账期 / 快捷操作）
 *
 * 与客户 360 保持同构：hero → 指标条 → 页签 → 左内容 + 右栏，
 * 两页的骨架、间距、空态文案风格一致，用户不用学第二种版式。
 *
 * 取舍（不编数）：
 *   - 原型有、我们没有的：供应商等级 A/B/C、准入状态、准时率、来料合格率、
 *     8D 关闭率、合作表现打分 → 对应位置显式标「未接入」，不填 0；
 *   - 质量表现 tab：系统里没有来料检验 / 8D 表 → 空态说明，不画假时间线；
 *   - 价格表的产品名：Odoo 价目接口只回 product_id（docs/143 §6.5），
 *     本地产品表有 500 条上限，匹配不到的行显示 SKU 缺失而不是编名字。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  ClipboardList,
  Coins,
  Factory,
  Mail,
  Phone,
  Plus,
  ShoppingCart,
  Truck,
  UserRound,
} from 'lucide-react';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyHint, PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';

interface Partner {
  id: string;
  name: string;
  partner_type: string;
  contact_name?: string;
  contact_phone?: string;
  contact_email?: string;
  address?: string;
  country?: string;
  tax_no?: string;
  currency: string;
  payment_terms?: string;
  bank_info?: string;
  notes?: string;
  tags: string[];
}

interface PurchaseLine {
  product_name?: string;
  spec?: string;
  qty?: number;
  received_qty?: number;
  unit?: string;
}

interface PurchaseOrder {
  id: string;
  order_no: string;
  partner_id: string;
  partner_name?: string;
  order_date: string;
  expected_date?: string;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
  lines?: PurchaseLine[];
}

interface Payment {
  id: string;
  direction: '收款' | '付款';
  partner_id?: string | null;
  partner_name?: string;
  purchase_no?: string | null;
  amount: number;
  currency: string;
  pay_date: string;
  method?: string;
  ref_no?: string;
}

interface SupplierPrice {
  id: string;
  partner_id?: string | null;
  product_id?: string | null;
  product_name?: string | null;
  product_sku?: string | null;
  sku?: string | null;
  spec_text?: string | null;
  currency: string;
  unit_price: number;
  valid_from?: string | null;
  valid_until?: string | null;
}

interface Product {
  id: string;
  sku: string;
  name: string;
  spec?: string;
}

type TabKey = 'overview' | 'prices' | 'purchases' | 'quality' | 'payments';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: '概览' },
  { key: 'prices', label: '产品与价格' },
  { key: 'purchases', label: '采购与到货' },
  { key: 'quality', label: '质量表现' },
  { key: 'payments', label: '付款' },
];

/** 后端采购单状态 → 原型语义（同 docs/142 §2，改后端之前先看那段） */
const PO_STATUS_LABEL: Record<string, string> = {
  草稿: '待审批',
  已确认: '待到货',
  已入库: '部分到货',
  已完成: '已完成',
  已取消: '已取消',
};

const PO_STATUS_CLS: Record<string, string> = {
  待审批: 'bg-warning-bg text-warning',
  待到货: 'bg-brand-100 text-brand-600',
  部分到货: 'bg-bronze-100 text-bronze-600',
  已完成: 'bg-success-bg text-success',
  已取消: 'bg-muted text-muted-foreground',
};

const TH = 'px-4 py-2 text-left text-[11px] font-medium text-muted-foreground';
const TD = 'px-4 py-2 text-sm text-foreground align-middle';

function money(amount: number, currency?: string) {
  const cur = currency || 'CNY';
  const n = Number(amount || 0);
  return `${cur} ${n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

/** 多位小数单价：小于 10 保留 2 位，否则取整（价目表常见 5.05 / 10200） */
function price(v: number) {
  const n = Number(v || 0);
  return n < 10 ? n.toFixed(2) : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function Supplier360Page() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabKey>('overview');
  const [partner, setPartner] = useState<Partner | null>(null);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [pays, setPays] = useState<Payment[]>([]);
  const [prices, setPrices] = useState<SupplierPrice[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [pr, po, pa, sp, pd] = await Promise.allSettled([
      api.get<{ partners: Partner[] }>('/api/erp/partners'),
      api.get<{ purchase_orders: PurchaseOrder[] }>('/api/erp/purchase-orders'),
      api.get<{ payments: Payment[] }>('/api/erp/payments'),
      api.get<{ prices: SupplierPrice[] }>('/api/erp/supplier-prices'),
      api.get<{ products: Product[] }>('/api/erp/products'),
    ]);
    if (pr.status === 'fulfilled') {
      const found = pr.value.partners.find((p) => p.id === id) ?? null;
      setPartner(found);
      setFailed(!found);
    } else {
      setFailed(true);
    }
    if (po.status === 'fulfilled') setPos(po.value.purchase_orders.filter((p) => p.partner_id === id));
    if (pa.status === 'fulfilled')
      setPays(
        pa.value.payments.filter((p) => p.partner_id === id && p.direction === '付款'),
      );
    if (sp.status === 'fulfilled')
      setPrices(sp.value.prices.filter((p) => p.partner_id === id));
    if (pd.status === 'fulfilled') setProducts(pd.value.products);
    setLoading(false);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  /** 采购单：一行 = 一张单，附带收货进度 */
  const poRows = useMemo(
    () =>
      pos
        .map((p) => {
          const req = (p.lines || []).reduce((s, l) => s + Number(l.qty || 0), 0);
          const recv = (p.lines || []).reduce((s, l) => s + Number(l.received_qty || 0), 0);
          return { ...p, req, recv, pct: req > 0 ? Math.round((recv / req) * 100) : 0 };
        })
        .sort((a, b) => String(b.order_date).localeCompare(String(a.order_date))),
    [pos],
  );

  const priceRows = useMemo(
    () =>
      prices.map((p) => {
        const prod = p.product_id ? productById.get(p.product_id) : undefined;
        return {
          ...p,
          name: p.product_name || prod?.name || '',
          sku: p.product_sku || p.sku || prod?.sku || '',
        };
      }),
    [prices, productById],
  );

  /** 金额口径：多币种时**不合并**，按币种分组展示，避免把 EUR 和 CNY 相加 */
  const amountByCurrency = useMemo(() => {
    const map = new Map<string, number>();
    poRows.forEach((p) => {
      if (p.status === '已取消') return;
      map.set(p.currency || 'CNY', (map.get(p.currency || 'CNY') || 0) + Number(p.total_amount || 0));
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [poRows]);

  const unpaidByCurrency = useMemo(() => {
    const map = new Map<string, number>();
    poRows.forEach((p) => {
      if (p.status === '已取消') return;
      const left = Number(p.total_amount || 0) - Number(p.paid_amount || 0);
      if (left <= 0) return;
      map.set(p.currency || 'CNY', (map.get(p.currency || 'CNY') || 0) + left);
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [poRows]);

  const openPos = poRows.filter((p) => ['草稿', '已确认', '已入库'].includes(p.status));

  if (loading) {
    return <p className="px-6 py-16 text-center text-sm text-muted-foreground">加载中…</p>;
  }
  if (failed || !partner) {
    return (
      <div className="px-6 py-16 text-center">
        <p className="text-sm text-foreground">没有找到这个供应商</p>
        <p className="mt-1 text-xs text-muted-foreground">
          可能已被删除，或该编码不属于当前组织。
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/erp/suppliers')}>
          <ArrowLeft className="mr-1 size-3.5" /> 返回供应商列表
        </Button>
      </div>
    );
  }

  const p = partner;

  return (
    // 宽度走 PageBody（全宽 + 16/24 边距），与 ERP 其它页同一口径 —— 见 ui.tsx 注释
    <PageBody>
        {/* ── entity-hero ───────────────────────────────────────────── */}
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
            <Building2 className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              SUPPLIER 360 · {p.id} · 合作 {poRows.length} 单
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold text-foreground">{p.name}</h1>
              <Badge variant="outline" className="bg-secondary text-muted-foreground">
                {p.partner_type}
              </Badge>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              {[p.country, p.payment_terms, p.contact_name].filter(Boolean).join(' · ') || '档案待完善'}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => navigate('/erp/suppliers')}>
              <ArrowLeft className="mr-1 size-3.5" /> 返回列表
            </Button>
            <Button size="sm" onClick={() => navigate('/erp/purchases')}>
              <Plus className="mr-1 size-3.5" /> 新建采购单
            </Button>
          </div>
        </div>

        {/* ── 指标条 ─────────────────────────────────────────────────── */}
        <section aria-label="供应商指标">
          <StatGrid>
            <Stat
              icon={ShoppingCart}
              tone="navy"
              label="累计采购单"
              value={String(poRows.length)}
              meta={`在途 ${openPos.length} 单 · 已完成 ${poRows.filter((x) => x.status === '已完成').length} 单`}
            />
            <Stat
              icon={Coins}
              tone="bronze"
              label="采购金额"
              value={amountByCurrency.length ? money(amountByCurrency[0][1], amountByCurrency[0][0]) : '—'}
              meta={
                amountByCurrency.length > 1
                  ? `另有 ${amountByCurrency.length - 1} 种币种，未合并`
                  : '不含已取消'
              }
            />
            <Stat
              icon={Banknote}
              tone={unpaidByCurrency.length ? 'amber' : 'green'}
              label="待付余额"
              value={
                unpaidByCurrency.length ? money(unpaidByCurrency[0][1], unpaidByCurrency[0][0]) : '0'
              }
              meta={p.payment_terms ? `账期 ${p.payment_terms}` : '账期未填'}
            />
            <Stat
              icon={ClipboardList}
              tone="green"
              label="价目条目"
              value={String(prices.length)}
              meta={`覆盖 ${new Set(prices.map((x) => x.product_id).filter(Boolean)).size} 个产品`}
            />
          </StatGrid>
        </section>

        {/* ── 页签 ───────────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-center gap-1 border-b border-border/70 pb-2">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              aria-current={tab === t.key ? 'page' : undefined}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                tab === t.key
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1.9fr_1fr]">
          {/* ── 左：内容 ─────────────────────────────────────────────── */}
          <Panel>
            <div className="p-5">
              {tab === 'overview' && (
                <div className="space-y-5">
                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-foreground">基本信息</h3>
                    {/* 2026-11-23：随页面宽度统一（全宽）后，两列会把 8 个字段拉成
                        4 行、每行两端相隔半个屏。md 起改 4 列 —— 与客户 360 字段区
                        同构（CrmCustomer360Page 的 `grid-cols-2 md:grid-cols-4`）。 */}
                    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 md:grid-cols-4">
                      {[
                        ['供应商全称', p.name],
                        ['类型', p.partner_type],
                        ['国家 / 地区', p.country],
                        ['地址', p.address],
                        ['税号', p.tax_no],
                        ['结算币种', p.currency],
                        ['付款条件', p.payment_terms],
                        ['银行信息', p.bank_info],
                      ].map(([label, value]) => (
                        <div key={label as string}>
                          <dt className="text-[11px] text-muted-foreground">{label}</dt>
                          <dd className="mt-0.5 break-words text-xs text-foreground">
                            {(value as string)?.replace(/<[^>]*>/g, ' ').trim() || '—'}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>

                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-foreground">备注</h3>
                    {p.notes ? (
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                        {p.notes.replace(/<[^>]*>/g, ' ').replace(/[ \t]+/g, ' ').trim()}
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">未填写备注。</p>
                    )}
                  </div>

                  {p.tags.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold text-foreground">标签</h3>
                      <div className="flex flex-wrap gap-1.5">
                        {p.tags.map((t) => (
                          <span
                            key={t}
                            className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-dashed border-border/70 p-3">
                    <p className="text-xs text-foreground">供应商等级 / 准入状态 / 合作表现未接入</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      原型有 A/B/C 等级与准入状态（考察中 / 合格 / 暂停），并给出准时率、
                      来料合格率、价格竞争力三项打分。当前系统只存供应商主档，没有评级与
                      来料检验数据 —— 空着比编一个「A 级」更诚实。
                    </p>
                  </div>
                </div>
              )}

              {tab === 'prices' && (
                <div>
                  {priceRows.length === 0 ? (
                    <EmptyHint
                      title="还没有价目记录"
                      hint="价目在「采购与库存 → 产品与价格 → 供应商价格」里录入，录入时选这家供应商即可出现在这里。"
                      action={
                        <Button size="sm" variant="outline" onClick={() => navigate('/erp/products/prices')}>
                          去录入价目
                        </Button>
                      }
                    />
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/40">
                          <tr>
                            <th className={TH}>产品</th>
                            <th className={TH}>规格</th>
                            <th className={`${TH} text-right`}>采购价</th>
                            <th className={TH}>生效期</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {priceRows.map((r) => (
                            <tr key={r.id}>
                              <td className={TD}>
                                <div className="font-medium">{r.name || '—'}</div>
                                {r.sku && (
                                  <div className="font-mono text-[11px] text-muted-foreground">{r.sku}</div>
                                )}
                              </td>
                              <td className="max-w-[220px] truncate px-4 py-2 text-xs text-muted-foreground">
                                {(r.spec_text || '').replace(/<[^>]*>/g, ' ').trim() || '—'}
                              </td>
                              <td className={`${TD} text-right tabular-nums`}>
                                {r.currency} {price(r.unit_price)}
                              </td>
                              <td className="px-4 py-2 text-xs text-muted-foreground">
                                {r.valid_from || '即日'} ~ {r.valid_until || '长期'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {tab === 'purchases' && (
                <div>
                  {poRows.length === 0 ? (
                    <EmptyHint
                      title="还没有采购记录"
                      hint="从右上角「新建采购单」开始；单据建立后会自动出现在这里。"
                    />
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/40">
                          <tr>
                            <th className={TH}>采购单</th>
                            <th className={TH}>下单日</th>
                            <th className={`${TH} text-right`}>金额</th>
                            <th className={TH}>到货进度</th>
                            <th className={TH}>预计到货</th>
                            <th className={TH}>状态</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {poRows.map((r) => {
                            const label = PO_STATUS_LABEL[r.status] || r.status;
                            return (
                              <tr key={r.id}>
                                <td className={TD}>
                                  <div className="font-mono text-xs">{r.order_no || r.id}</div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {r.lines?.length || 0} 行
                                  </div>
                                </td>
                                <td className="px-4 py-2 text-xs text-muted-foreground">
                                  {r.order_date || '—'}
                                </td>
                                <td className={`${TD} text-right tabular-nums`}>
                                  {money(r.total_amount, r.currency)}
                                </td>
                                <td className="px-4 py-2">
                                  <div className="flex items-center gap-2">
                                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                                      <div
                                        className={`h-full rounded-full ${
                                          r.pct >= 100 ? 'bg-success' : 'bg-bronze-400'
                                        }`}
                                        style={{ width: `${Math.min(r.pct, 100)}%` }}
                                      />
                                    </div>
                                    <span className="text-[11px] tabular-nums text-muted-foreground">
                                      {r.pct}%
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {r.recv} / {r.req} 件
                                  </div>
                                </td>
                                <td className="px-4 py-2 text-xs text-muted-foreground">
                                  {r.expected_date || '—'}
                                </td>
                                <td className="px-4 py-2">
                                  <Badge variant="outline" className={PO_STATUS_CLS[label] || ''}>
                                    {label}
                                  </Badge>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {tab === 'quality' && (
                <div className="space-y-3">
                  <EmptyHint
                    title="质量表现未接入"
                    hint="原型在这里放来料合格率、退货/整改、8D 关闭率和质量记录时间线。系统里没有来料检验与 8D 表，所以不画空图表。"
                  />
                  <p className="px-5 pb-4 text-[11px] leading-relaxed text-muted-foreground">
                    要做这一块，前置是一张「来料检验单」（每批到货一条：批次、抽检数、不良数、
                    结论）和一张「整改单」（问题、责任人、关闭时间）。两者都没有落库，
                    任何图表都会是演示数据。
                  </p>
                </div>
              )}

              {tab === 'payments' && (
                <div>
                  {pays.length === 0 ? (
                    <EmptyHint
                      title="还没有付款记录"
                      hint="登记付款在「收付款管理」里做，选这家供应商后会自动归到这里。"
                      action={
                        <Button size="sm" variant="outline" onClick={() => navigate('/erp/payments')}>
                          去登记付款
                        </Button>
                      }
                    />
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-muted/40">
                          <tr>
                            <th className={TH}>付款日期</th>
                            <th className={`${TH} text-right`}>金额</th>
                            <th className={TH}>方式</th>
                            <th className={TH}>关联采购单</th>
                            <th className={TH}>凭证号</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {pays.map((r) => (
                            <tr key={r.id}>
                              <td className="px-4 py-2 text-xs text-foreground">{r.pay_date || '—'}</td>
                              <td className={`${TD} text-right tabular-nums`}>
                                {money(r.amount, r.currency)}
                              </td>
                              <td className="px-4 py-2 text-xs text-muted-foreground">
                                {r.method || '—'}
                              </td>
                              <td className="px-4 py-2 font-mono text-xs text-muted-foreground">
                                {r.purchase_no || '—'}
                              </td>
                              <td className="px-4 py-2 text-xs text-muted-foreground">
                                {r.ref_no || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </Panel>

          {/* ── 右栏 ─────────────────────────────────────────────────── */}
          <div className="flex flex-col gap-4">
            <Panel title="主联系人">
              <div className="space-y-2 px-5 pb-4">
                <div className="flex items-center gap-2">
                  <UserRound className="size-4 text-muted-foreground" />
                  <span className="text-sm text-foreground">{p.contact_name || '未填联系人'}</span>
                </div>
                {p.contact_phone && (
                  <a
                    href={`tel:${p.contact_phone}`}
                    className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Phone className="size-3.5" /> {p.contact_phone}
                  </a>
                )}
                {p.contact_email && (
                  <a
                    href={`mailto:${p.contact_email}`}
                    className="flex items-center gap-2 break-all text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Mail className="size-3.5" /> {p.contact_email}
                  </a>
                )}
              </div>
            </Panel>

            <Panel title="应付与账期">
              <div className="space-y-2.5 px-5 pb-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] text-muted-foreground">未付余额</span>
                  <span className="text-sm font-semibold tabular-nums text-foreground">
                    {unpaidByCurrency.length
                      ? money(unpaidByCurrency[0][1], unpaidByCurrency[0][0])
                      : '0'}
                  </span>
                </div>
                {unpaidByCurrency.length > 1 && (
                  <p className="text-[11px] text-muted-foreground">
                    另 {unpaidByCurrency.length - 1} 种币种未合并
                  </p>
                )}
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] text-muted-foreground">账期</span>
                  <span className="text-xs text-foreground">{p.payment_terms || '未填'}</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] text-muted-foreground">在途采购</span>
                  <span className="text-xs text-foreground">{openPos.length} 单</span>
                </div>
              </div>
            </Panel>

            <Panel title="快捷操作">
              <div className="flex flex-col gap-2 px-5 pb-4">
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-between"
                  onClick={() => navigate('/erp/purchases')}
                >
                  <span className="flex items-center gap-1.5">
                    <Truck className="size-3.5" /> 采购与到货
                  </span>
                  <ArrowUpRight className="size-3.5 opacity-60" />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-between"
                  onClick={() => navigate('/erp/products/prices')}
                >
                  <span className="flex items-center gap-1.5">
                    <Coins className="size-3.5" /> 供应商价格
                  </span>
                  <ArrowUpRight className="size-3.5 opacity-60" />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-between"
                  onClick={() => navigate('/erp/payments')}
                >
                  <span className="flex items-center gap-1.5">
                    <Banknote className="size-3.5" /> 收付款管理
                  </span>
                  <ArrowUpRight className="size-3.5 opacity-60" />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-between"
                  onClick={() => navigate('/erp/manufacturing')}
                >
                  <span className="flex items-center gap-1.5">
                    <Factory className="size-3.5" /> 生产工单
                  </span>
                  <ArrowUpRight className="size-3.5 opacity-60" />
                </Button>
              </div>
            </Panel>

            <Panel title="相关">
              <div className="px-5 pb-4 text-xs text-muted-foreground">
                该供应商的客户侧信息（如同时是客户）请到{' '}
                <Link to="/crm/customers" className="text-brand-600 hover:underline">
                  客户列表
                </Link>{' '}
                查看；本页只展示采购侧口径。
              </div>
            </Panel>
          </div>
        </div>
    </PageBody>
  );
}
