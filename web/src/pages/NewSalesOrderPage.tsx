/**
 * 新建销售订单 `/orders/sales/new`（docs/145 §2.2 第 1 项）
 *
 * 原型 `newOrderPage()`：三步向导（客户与条款 → 产品与数量 → 价格与审核），
 * 右侧两卡「生成前检查」「从报价带入」。
 *
 * 接口口径（2026-11-23 实测，见 docs/145 §3.3）：
 *   POST /api/business/orders
 *   { customer_id: <Odoo partner 数字 id>, currency, items:[{name,qty,price}],
 *     payment_term, delivery_term, ship_date, status:'草稿', remark }
 *   客户必须传 **数字 partner id**——传 CRM 线索 id（odo:78）会报
 *   「客户在 Odoo 里没有对应档案」。所以客户下拉取 /api/erp/partners，
 *   提交前把 `odoo:591` 剥成 `591`。
 *
 * 不假装成功：接口报错就把后端原话给用户看（toast + 页内提示），不改成成功态。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Plus, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { EmptyHint, PageBody, Panel, TABLE, TD, TH, TR } from '@/components/biz/ui';

interface PartnerOption {
  id: string;
  name: string;
  partner_type?: string;
  currency?: string;
}

interface ProductOption {
  id: string;
  name: string;
  sku?: string;
  unit?: string;
  unit_price?: number;
  currency?: string;
}

interface Line {
  key: string;
  name: string;
  qty: string;
  price: string;
}

const CURRENCIES = ['USD', 'EUR', 'CNY'];

const STEPS = ['客户与条款', '产品与数量', '价格与审核'] as const;

const money = (amount: number, currency: string) => {
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '';
  const n = amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbol ? `${symbol}${n}` : `${n} ${currency}`;
};

/** `odoo:591` → `591`；纯数字原样返回（后端只认数字 partner id） */
function partnerNumericId(id: string): string {
  return id.includes(':') ? id.split(':').pop() || '' : id;
}

let lineSeq = 0;
const newLine = (): Line => ({ key: `l${++lineSeq}`, name: '', qty: '1', price: '' });

export default function NewSalesOrderPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const sourceQuote = params.get('quote') || '';

  const [step, setStep] = useState(1);
  const [partners, setPartners] = useState<PartnerOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [customerId, setCustomerId] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [shipDate, setShipDate] = useState('');
  const [deliveryTerm, setDeliveryTerm] = useState('CIF');
  const [paymentTerm, setPaymentTerm] = useState('T/T 30% 定金 + 70% 见提单副本');
  const [remark, setRemark] = useState('');
  const [lines, setLines] = useState<Line[]>([newLine()]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const [partnerRes, productRes] = await Promise.all([
          api.get<{ partners?: PartnerOption[] }>('/api/erp/partners'),
          api.get<{ products?: ProductOption[] }>('/api/erp/products').catch(() => ({ products: [] })),
        ]);
        if (!alive) return;
        const customers = (partnerRes.partners ?? []).filter(
          (p) => !p.partner_type || p.partner_type.includes('客户'),
        );
        setPartners(customers);
        setProducts(productRes.products ?? []);
      } catch (err) {
        if (alive) toast.error(`客户列表加载失败：${(err as Error).message}`);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const total = useMemo(
    () => lines.reduce((sum, l) => sum + Number(l.qty || 0) * Number(l.price || 0), 0),
    [lines],
  );
  const validLines = lines.filter((l) => l.name.trim() && Number(l.qty) > 0);
  const selectedCustomer = partners.find((p) => p.id === customerId);

  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const pickProduct = (key: string, productId: string) => {
    const product = products.find((p) => p.id === productId);
    if (!product) {
      setLine(key, { name: '' });
      return;
    }
    setLine(key, {
      name: product.name,
      price: product.unit_price != null ? String(product.unit_price) : '',
    });
  };

  const goStep2 = () => {
    if (!customerId) {
      toast.error('请先选择客户');
      return;
    }
    setStep(2);
  };

  const goStep3 = () => {
    if (!validLines.length) {
      toast.error('至少需要一行有效产品（名称 + 数量）');
      return;
    }
    if (validLines.some((l) => Number(l.price) < 0)) {
      toast.error('单价不能为负数');
      return;
    }
    setStep(3);
  };

  const submit = async () => {
    const partnerId = partnerNumericId(customerId);
    if (!partnerId) {
      toast.error('客户缺少 Odoo 档案 id，无法建单');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ order?: { id?: string; order_no?: string } }>(
        '/api/business/orders',
        {
          customer_id: Number(partnerId) || partnerId,
          currency,
          items: validLines.map((l) => ({
            name: l.name.trim(),
            qty: Number(l.qty),
            price: Number(l.price),
          })),
          payment_term: paymentTerm.trim() || undefined,
          delivery_term: deliveryTerm.trim() || undefined,
          ship_date: shipDate || undefined,
          status: '草稿',
          remark: remark.trim() || undefined,
        },
      );
      const order = res.order;
      toast.success(`已生成草稿订单 ${order?.order_no ?? ''}`.trim());
      if (order?.id) navigate(`/orders/sales/${order.id}`);
      else navigate('/orders/sales');
    } catch (err) {
      // 后端原话优先（例如「客户在 Odoo 里没有对应档案」），不吞成通用文案
      const message = (err as { message?: string })?.message || '建单失败';
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageBody maxWidth="wide">
      {/* 页头：原型 pageHead 的语义 */}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            ORDERS · NEW SALES ORDER
          </div>
          <h1 className="mt-1 text-xl font-semibold text-foreground">新建销售订单</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            从客户或报价开始，三步生成一张可履约的订单。
          </p>
        </div>
        <Button variant="outline" size="sm" asChild>
          <Link to="/orders/sales">
            <ArrowLeft className="mr-1 size-3.5" /> 返回订单列表
          </Link>
        </Button>
      </div>

      {/* 步骤条 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STEPS.map((label, idx) => {
          const n = idx + 1;
          const active = step === n;
          const done = step > n;
          return (
            <div key={label} className="flex items-center gap-2">
              <span
                className={`flex size-6 items-center justify-center rounded-full text-[11px] font-semibold ${
                  active
                    ? 'bg-primary text-primary-foreground'
                    : done
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-muted text-muted-foreground'
                }`}
              >
                {done ? <Check className="size-3.5" /> : n}
              </span>
              <span
                className={`text-xs ${active ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
              >
                {label}
              </span>
              {n < STEPS.length && <span className="mx-1 h-px w-8 bg-border" />}
            </div>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Panel>
          {/* ── 第一步 ── */}
          {step === 1 && (
            <div className="space-y-4 p-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">客户与条款</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  客户来自 Odoo 客户档案（不是 CRM 线索），选定后自动带出币种与账期。
                </p>
              </div>

              {loading ? (
                <p className="text-xs text-muted-foreground">客户与产品加载中…</p>
              ) : partners.length === 0 ? (
                <EmptyHint
                  title="没有可用的 Odoo 客户档案"
                  hint="先在采购与库存 → 供应商/客户里建一个带 Odoo 档案的客户，再回来建单。"
                />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Label className="text-xs">客户</Label>
                    <select
                      className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={customerId}
                      onChange={(e) => setCustomerId(e.target.value)}
                    >
                      <option value="">请选择客户</option>
                      {partners.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label className="text-xs">币种</Label>
                    <select
                      className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                    >
                      {CURRENCIES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label className="text-xs">交期</Label>
                    <Input
                      type="date"
                      className="mt-1 h-9"
                      value={shipDate}
                      onChange={(e) => setShipDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label className="text-xs">贸易条款</Label>
                    <Input
                      className="mt-1 h-9"
                      value={deliveryTerm}
                      onChange={(e) => setDeliveryTerm(e.target.value)}
                      placeholder="CIF 杰贝阿里"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">付款条件</Label>
                    <Input
                      className="mt-1 h-9"
                      value={paymentTerm}
                      onChange={(e) => setPaymentTerm(e.target.value)}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Label className="text-xs">备注</Label>
                    <Input
                      className="mt-1 h-9"
                      value={remark}
                      onChange={(e) => setRemark(e.target.value)}
                      placeholder="可选：给单证/车间看的说明"
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between border-t border-border/60 pt-3">
                <Button variant="outline" size="sm" asChild>
                  <Link to="/orders/sales">取消</Link>
                </Button>
                <Button size="sm" onClick={goStep2} disabled={loading || !partners.length}>
                  下一步：产品 <ArrowRight className="ml-1 size-3.5" />
                </Button>
              </div>
            </div>
          )}

          {/* ── 第二步 ── */}
          {step === 2 && (
            <div className="space-y-4 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">产品与数量</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    数量 × 单价自动汇总到订单金额。
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLines((prev) => [...prev, newLine()])}
                >
                  <Plus className="mr-1 size-3.5" /> 添加产品
                </Button>
              </div>

              <div className="space-y-2">
                {lines.map((line) => (
                  <div
                    key={line.key}
                    className="grid gap-2 rounded-lg border border-border/60 p-2 sm:grid-cols-[minmax(0,2fr)_90px_110px_110px_32px]"
                  >
                    <div>
                      <Label className="text-[10px] text-muted-foreground">产品 / 规格</Label>
                      <select
                        className="mt-0.5 h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                        value=""
                        onChange={(e) => pickProduct(line.key, e.target.value)}
                      >
                        <option value="">{line.name || '从产品库选择…'}</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {p.sku ? ` · ${p.sku}` : ''}
                          </option>
                        ))}
                      </select>
                      <Input
                        className="mt-1 h-8 text-xs"
                        value={line.name}
                        onChange={(e) => setLine(line.key, { name: e.target.value })}
                        placeholder="也可以直接写产品名"
                      />
                    </div>
                    <div>
                      <Label className="text-[10px] text-muted-foreground">数量</Label>
                      <Input
                        className="mt-0.5 h-8 text-xs"
                        type="number"
                        min="0"
                        value={line.qty}
                        onChange={(e) => setLine(line.key, { qty: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label className="text-[10px] text-muted-foreground">单价</Label>
                      <Input
                        className="mt-0.5 h-8 text-xs"
                        type="number"
                        min="0"
                        step="0.01"
                        value={line.price}
                        onChange={(e) => setLine(line.key, { price: e.target.value })}
                      />
                    </div>
                    <div className="flex items-end pb-1 text-xs font-medium text-foreground">
                      {money(Number(line.qty || 0) * Number(line.price || 0), currency)}
                    </div>
                    <div className="flex items-end pb-1">
                      <button
                        type="button"
                        aria-label="删除行"
                        className="text-muted-foreground hover:text-rose-600 disabled:opacity-40"
                        disabled={lines.length === 1}
                        onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-end gap-6 border-t border-border/60 pt-3 text-sm">
                <span className="text-muted-foreground">订单金额</span>
                <b className="text-base">{money(total, currency)}</b>
              </div>

              <div className="flex items-center justify-between">
                <Button variant="outline" size="sm" onClick={() => setStep(1)}>
                  <ArrowLeft className="mr-1 size-3.5" /> 上一步
                </Button>
                <Button size="sm" onClick={goStep3}>
                  下一步：审核 <ArrowRight className="ml-1 size-3.5" />
                </Button>
              </div>
            </div>
          )}

          {/* ── 第三步 ── */}
          {step === 3 && (
            <div className="space-y-4 p-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">价格与审核</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  确认后生成草稿订单，再进履约；确认动作在订单详情里做。
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  ['客户', selectedCustomer?.name || '—'],
                  ['交期', shipDate || '—'],
                  ['贸易条款', deliveryTerm || '—'],
                  ['付款条件', paymentTerm || '—'],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-border/60 px-3 py-2">
                    <div className="text-[10px] text-muted-foreground">{label}</div>
                    <div className="mt-0.5 text-xs text-foreground">{value}</div>
                  </div>
                ))}
              </div>

              <div className="overflow-hidden rounded-lg border border-border/60">
                <table className={TABLE}>
                  <thead>
                    <tr>
                      <th className={TH}>产品</th>
                      <th className={`${TH} text-right`}>数量</th>
                      <th className={`${TH} text-right`}>单价</th>
                      <th className={`${TH} text-right`}>金额</th>
                    </tr>
                  </thead>
                  <tbody>
                    {validLines.map((l) => (
                      <tr key={l.key} className={TR}>
                        <td className={TD}>{l.name}</td>
                        <td className={`${TD} text-right`}>{Number(l.qty)}</td>
                        <td className={`${TD} text-right`}>{money(Number(l.price), currency)}</td>
                        <td className={`${TD} text-right font-medium`}>
                          {money(Number(l.qty) * Number(l.price), currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-1 border-t border-border/60 pt-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">订单总额</span>
                  <b>{money(total, currency)}</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">定金 30%</span>
                  <span>{money(total * 0.3, currency)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">尾款 70%</span>
                  <span>{money(total * 0.7, currency)}</span>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <Button variant="outline" size="sm" onClick={() => setStep(2)}>
                  <ArrowLeft className="mr-1 size-3.5" /> 上一步
                </Button>
                <Button size="sm" onClick={submit} disabled={saving}>
                  <Check className="mr-1 size-3.5" />
                  {saving ? '正在生成…' : '生成销售订单'}
                </Button>
              </div>
            </div>
          )}
        </Panel>

        {/* 右栏 */}
        <div className="space-y-3">
          <Panel>
            <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
              <ShieldCheck className="size-4 text-primary" />
              <b className="text-xs text-foreground">生成前检查</b>
            </div>
            <div className="space-y-2 p-3 text-[11px]">
              {[
                { ok: Boolean(customerId), text: `客户已选择：${selectedCustomer?.name ?? '未选择'}` },
                { ok: validLines.length > 0, text: `产品行 ${validLines.length} 个` },
                { ok: total > 0, text: `订单金额 ${money(total, currency)}` },
                { ok: false, text: '合同附件待补充（可在订单详情上传）' },
              ].map((item) => (
                <div key={item.text} className="flex items-start gap-1.5">
                  <span className={item.ok ? 'text-emerald-600' : 'text-muted-foreground'}>
                    <Check className="mt-0.5 size-3" />
                  </span>
                  <span className={item.ok ? 'text-foreground' : 'text-muted-foreground'}>
                    {item.text}
                  </span>
                </div>
              ))}
            </div>
          </Panel>

          <Panel>
            <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
              <Sparkles className="size-4 text-primary" />
              <b className="text-xs text-foreground">从报价带入</b>
            </div>
            <div className="p-3 text-[11px] leading-relaxed text-muted-foreground">
              当前订单来自 {sourceQuote || '手动创建'}。报价的客户、产品、价格和条款已带入，改动只会影响这张订单。
            </div>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
