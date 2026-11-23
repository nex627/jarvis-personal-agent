/**
 * 采购单详情整页 `/erp/purchases/:id`（docs/142 P1 第三项）
 *
 * 原型 `purchaseDetailPage()` 的结构：
 *   entity-hero（图标 / kicker「PURCHASE ORDER · 单号 · 供应商」/ 金额 + 状态 + 关联订单）
 *   → 左栏：采购明细（按行跟踪到货）→ 付款计划 → 到货与操作记录
 *   → 右栏：供应商 / 关联销售订单 / 采购备注 / 收货检查
 *
 * 取舍（不编数，与供应商 360 同一口径）：
 *   - 原型的「付款计划」是按 30%/70% 手工维护的分期表；后端采购单只有
 *     `paid_amount` 一个字段，没有分期节点 → 付款区显示已付/未付 + 显式
 *     「分期付款计划未接入」，不编两行假分期；
 *   - 原型的「到货与操作记录」时间线依赖逐条操作日志，系统只回 `updated_at`
 *     → 时间线空态说明，只显示最后更新时间；
 *   - 原型的「关联销售订单」卡：Odoo 采购单接口没有带回 origin（来源销售单），
 *     该卡在拿不到来源时不渲染，不显示一张永远「—」的卡；
 *   - 「收货检查」是四项固定清单，按行到货情况推导第一项的勾选态，其余保持
 *     待办（这是展示口径，不是质检记录）。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Banknote,
  Building2,
  CheckCircle2,
  ClipboardList,
  Circle,
  ShoppingCart,
  Truck,
  Wallet,
} from 'lucide-react';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyHint, PageBody, Panel, Stat, StatGrid, TABLE, TD, TH, TR } from '@/components/biz/ui';

interface PurchaseLine {
  id?: string;
  product_id?: string | null;
  product_name?: string;
  spec_text?: string;
  qty: number;
  received_qty?: number;
  unit?: string;
  unit_price: number;
  amount: number;
}

interface PurchaseOrder {
  id: string;
  owner_user_id: string;
  order_no: string;
  partner_id: string;
  partner_name?: string;
  order_date: string;
  expected_date?: string;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
  notes?: string;
  tags: string[];
  pool: 'public' | 'private';
  lines?: PurchaseLine[];
  updated_at: string;
}

interface Partner {
  id: string;
  name: string;
  contact_name?: string;
  contact_phone?: string;
  contact_email?: string;
  city?: string;
  country?: string;
  payment_terms?: string;
}

/** 状态展示口径与采购列表一致（ErpPage PO_STATUS_LABEL） */
const PO_STATUS_LABEL: Record<string, string> = {
  草稿: '待审批',
  已确认: '待到货',
  已入库: '部分到货',
  已完成: '已完成',
  已取消: '已取消',
};

const PO_STATUS_BADGE: Record<string, string> = {
  草稿: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  已确认: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  已入库: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  已完成: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  已取消: 'bg-muted text-muted-foreground',
};

function fmtMoney(n: number | undefined, currency: string) {
  return `${(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

/** Odoo 富文本剥壳 + 「false」空值处理（与 ErpPage cleanNote 同口径） */
function plain(note?: string | null): string {
  const s = String(note ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  return !s || s === 'false' || s === 'False' ? '' : s;
}

/** `[ELPF-DN600] 椭圆法兰 DN600 厚34` → 规格 / 名称（与列表同口径） */
function splitProduct(raw?: string): { spec: string; name: string } {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(String(raw ?? '').trim());
  if (m) return { spec: m[1], name: m[2] || m[1] };
  return { spec: '', name: String(raw ?? '').trim() || '—' };
}

export default function PurchaseOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [po, setPo] = useState<PurchaseOrder | null>(null);
  const [partner, setPartner] = useState<Partner | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadErr('');
    void (async () => {
      try {
        const res = await api.get<{ purchase_order: PurchaseOrder }>(
          `/api/erp/purchase-orders/${encodeURIComponent(String(id))}`,
        );
        if (!alive) return;
        setPo(res.purchase_order ?? null);
        // 供应商卡：拿 partner 明细（联系方式），失败不阻塞主内容
        try {
          const pr = await api.get<{ partners: Partner[] }>('/api/erp/partners');
          if (!alive) return;
          setPartner(
            (pr.partners ?? []).find((x) => x.id === res.purchase_order?.partner_id) ?? null,
          );
        } catch {
          /* 供应商卡降级为仅名称 */
        }
      } catch (err) {
        if (alive) setLoadErr(err instanceof Error ? err.message : '加载失败');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  const lines = po?.lines ?? [];
  /** 到货行数：received_qty >= qty 算完成 */
  const doneLines = useMemo(
    () => lines.filter((l) => (l.received_qty ?? 0) >= (l.qty || 0)).length,
    [lines],
  );
  const totalQty = useMemo(() => lines.reduce((s, l) => s + (l.qty || 0), 0), [lines]);
  const receivedQty = useMemo(
    () => lines.reduce((s, l) => s + Math.min(l.received_qty ?? 0, l.qty || 0), 0),
    [lines],
  );
  const unpaid = Math.max(0, (po?.total_amount ?? 0) - (po?.paid_amount ?? 0));
  const lastUpdate = String(po?.updated_at ?? '').slice(0, 10);

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">
          正在加载采购单…
        </div>
      </PageBody>
    );
  }
  if (loadErr || !po) {
    // 后端 404 明确说「不存在」时按「没找到」口径展示，不放大成加载故障
    const notFound = !po || /不存在/.test(loadErr);
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">
            {notFound ? '没有找到这张采购单' : `采购单加载失败：${loadErr}`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            它可能已被删除，或链接里的编号不正确。
          </p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/erp/purchases')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回采购列表
          </Button>
        </div>
      </PageBody>
    );
  }

  const note = plain(po.notes);
  const statusLabel = PO_STATUS_LABEL[po.status] ?? po.status;

  return (
    <PageBody>
      {/* ── entity-hero ─────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
          <ShoppingCart className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            PURCHASE ORDER · {po.order_no} · {po.partner_name}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">
              {fmtMoney(po.total_amount, po.currency)}
            </h1>
            <Badge variant="outline" className={PO_STATUS_BADGE[po.status]}>
              {statusLabel}
            </Badge>
            <Badge variant="outline" className="bg-secondary text-muted-foreground">
              {po.pool === 'public' ? '公海' : '私海'}
            </Badge>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {[
              po.expected_date ? `预计到货 ${po.expected_date}` : '预计到货未填',
              `下单 ${String(po.order_date).slice(0, 10)}`,
              `已到货 ${doneLines} / ${lines.length} 行`,
            ].join(' · ')}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate('/erp/purchases')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回采购列表
          </Button>
        </div>
      </div>

      {/* ── 指标条 ───────────────────────────────────────────────────── */}
      <section aria-label="采购单指标">
        <StatGrid>
          <Stat
            icon={ClipboardList}
            tone="navy"
            label="采购金额"
            value={fmtMoney(po.total_amount, po.currency)}
            meta={`${lines.length} 行 · 共 ${totalQty.toLocaleString('en-US')} 件`}
          />
          <Stat
            icon={Truck}
            tone={doneLines === lines.length && lines.length > 0 ? 'green' : 'amber'}
            label="到货进度"
            value={
              totalQty > 0
                ? `${Math.round((receivedQty / totalQty) * 100)}%`
                : '—'
            }
            meta={`已收 ${receivedQty.toLocaleString('en-US')} / ${totalQty.toLocaleString('en-US')} 件`}
          />
          <Stat
            icon={Wallet}
            tone={unpaid > 0 ? 'amber' : 'green'}
            label="未付余额"
            value={fmtMoney(unpaid, po.currency)}
            meta={`已付 ${fmtMoney(po.paid_amount, po.currency)}`}
          />
          <Stat
            icon={Banknote}
            tone="bronze"
            label="最后更新"
            value={lastUpdate || '—'}
            meta="到货与付款会回写这张单"
          />
        </StatGrid>
      </section>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        {/* ── 左栏 ────────────────────────────────────────────────────── */}
        <div className="space-y-4 xl:col-span-2">
          <Panel title="采购明细" subtitle="到货数量按行跟踪" className="overflow-hidden">
            {lines.length === 0 ? (
              <EmptyHint title="这张采购单还没有行项目" hint="Odoo 侧可能未保存明细行。" />
            ) : (
              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead>
                    <tr className={TR}>
                      <th className={TH}>产品</th>
                      <th className={TH}>规格</th>
                      <th className={`${TH} text-right`}>数量</th>
                      <th className={`${TH} text-right`}>已到货</th>
                      <th className={`${TH} text-right`}>单价</th>
                      <th className={`${TH} text-right`}>金额</th>
                      <th className={TH}>到货状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => {
                      const { spec, name } = splitProduct(l.product_name);
                      const recv = l.received_qty ?? 0;
                      const st =
                        recv >= (l.qty || 0) ? '已到货' : recv > 0 ? '部分到货' : '待收货';
                      const stBadge =
                        st === '已到货'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                          : st === '部分到货'
                            ? 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
                      return (
                        <tr key={l.id ?? `${l.product_id}-${l.qty}`} className={TR}>
                          <td className={`${TD} font-medium`}>{name}</td>
                          <td className={TD}>
                            <span className="block max-w-[220px] truncate text-muted-foreground" title={spec}>
                              {spec || '—'}
                            </span>
                          </td>
                          <td className={`${TD} text-right`}>
                            {l.qty.toLocaleString('en-US')} {l.unit || ''}
                          </td>
                          <td className={`${TD} text-right`}>{recv.toLocaleString('en-US')}</td>
                          <td className={`${TD} text-right`}>{fmtMoney(l.unit_price, po.currency)}</td>
                          <td className={`${TD} text-right font-medium`}>{fmtMoney(l.amount, po.currency)}</td>
                          <td className={TD}>
                            <Badge variant="outline" className={stBadge}>
                              {st}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border">
                      <td className={`${TD} text-right font-medium`} colSpan={5}>
                        采购合计
                      </td>
                      <td className={`${TD} text-right font-semibold`}>
                        {fmtMoney(po.total_amount, po.currency)}
                      </td>
                      <td className={TD} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="付款情况" subtitle="分期付款计划未接入，先按整单已付口径显示">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-border bg-secondary/40 p-3">
                <p className="text-[11px] text-muted-foreground">订单金额</p>
                <p className="mt-1 text-sm font-semibold text-foreground">
                  {fmtMoney(po.total_amount, po.currency)}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-secondary/40 p-3">
                <p className="text-[11px] text-muted-foreground">已付</p>
                <p className="mt-1 text-sm font-semibold text-foreground">
                  {fmtMoney(po.paid_amount, po.currency)}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-secondary/40 p-3">
                <p className="text-[11px] text-muted-foreground">未付</p>
                <p className="mt-1 text-sm font-semibold text-foreground">
                  {fmtMoney(unpaid, po.currency)}
                </p>
              </div>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              供应商账期的分期付款计划（如 30% 定金 / 70% 尾款）还没有数据模型，接入后这里会展开成逐节点表。
            </p>
          </Panel>

          <Panel title="到货与操作记录" subtitle="采购单全生命周期">
            <EmptyHint
              title="暂无操作日志"
              hint={`系统只记录最后更新时间（${lastUpdate || '—'}）。到货登记、付款登记的历史在接入操作日志后展示。`}
            />
          </Panel>
        </div>

        {/* ── 右栏 ────────────────────────────────────────────────────── */}
        <div className="space-y-4">
          <Panel title="供应商" subtitle="档案与联系方式">
            {po.partner_id ? (
              <>
                <div className="flex items-center gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-600">
                    <Building2 className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <Link
                      to={`/erp/suppliers/${encodeURIComponent(po.partner_id)}`}
                      className="block truncate text-sm font-medium text-foreground hover:underline"
                    >
                      {partner?.name ?? po.partner_name ?? po.partner_id}
                    </Link>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {[partner?.contact_name, partner?.country || partner?.city]
                        .filter(Boolean)
                        .join(' · ') || '档案待完善'}
                    </p>
                  </div>
                </div>
                {partner?.contact_phone || partner?.contact_email ? (
                  <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                    {partner?.contact_phone ? <p>电话 {partner.contact_phone}</p> : null}
                    {partner?.contact_email ? <p>邮箱 {partner.contact_email}</p> : null}
                  </div>
                ) : null}
                <Button variant="outline" size="sm" className="mt-3 w-full" asChild>
                  <Link to={`/erp/suppliers/${encodeURIComponent(po.partner_id)}`}>
                    打开供应商 360
                  </Link>
                </Button>
              </>
            ) : (
              <EmptyHint title="未关联供应商" hint="这张采购单没有供应商档案。" />
            )}
          </Panel>

          <Panel title="采购备注" subtitle="来源：Odoo 采购单备注">
            {note ? (
              <p className="text-xs leading-relaxed text-foreground">{note}</p>
            ) : (
              <EmptyHint title="没有备注" hint="这张采购单在 Odoo 侧没有填写备注。" />
            )}
          </Panel>

          <Panel title="收货检查" subtitle="按到货情况推导的展示口径">
            <ul className="space-y-2.5">
              {[
                {
                  label: '数量与采购单一致',
                  done: doneLines === lines.length && lines.length > 0,
                },
                { label: '外观与尺寸抽检', done: false },
                { label: '材质证书随货归档', done: false },
                { label: '入库批次已登记', done: false },
              ].map((item) => (
                <li key={item.label} className="flex items-start gap-2 text-xs">
                  {item.done ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                  ) : (
                    <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/50" />
                  )}
                  <span className={item.done ? 'text-foreground' : 'text-muted-foreground'}>
                    {item.label}
                    {item.label === '数量与采购单一致' && lines.length > 0
                      ? `（${doneLines}/${lines.length} 行到齐）`
                      : ''}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[11px] text-muted-foreground">
              质检记录（首件检验、8D 报告）未接入，以上仅按到货数量推导。
            </p>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
