/**
 * 新建报价 `/orders/quotes/new`（docs/145 §2.2 第 3 项）
 *
 * ⚠️ 与原型的关键差异（2026-11-24 实测，见 docs/145 §3.4）：
 *   后端**没有** `POST /api/business/quotations`（实测 404）。报价只能从询盘转：
 *   `POST /api/business/inquiries/{id}/convert-to-quotation`，
 *   且询盘状态必须允许流转到「已报价」——即必须是 **跟进中**。
 *   询盘状态机：新建 → 已分配 → 跟进中 → 已报价 → 已转订单。
 *   转报价**不新建 Odoo 单**：继承询盘那张草稿 sale.order（erp_id）。
 *
 * 所以本页是「从询盘生成报价」，不是凭空新建：
 *   选一条「跟进中」询盘 → 核对客户/币种 → 调明细价格 → 填有效期与汇率 → 提交。
 *   没有可转的询盘时，明确告诉你差在哪一跳，并给去询盘列表的入口。
 *
 * 转报价 body：{ currency, exchange_rate, total_amount, valid_until, items, remark, idempotency_key }
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Check, Info, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { EmptyHint, PageBody, Panel } from '@/components/biz/ui';

interface InquiryRow {
  id: string;
  inquiry_no?: string;
  title?: string;
  status?: string;
  customer_id?: string;
  customer_name?: string;
  currency?: string;
  expected_qty?: string;
  items?: unknown;
  remark?: string;
  voided_at?: string | null;
}

interface Line {
  key: string;
  name: string;
  qty: string;
  price: string;
}

const CURRENCIES = ['USD', 'EUR', 'CNY'];

const money = (amount: number, currency: string) => {
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '';
  const n = amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbol ? `${symbol}${n}` : `${n} ${currency}`;
};

let seq = 0;

/** 后端 items 是 JSON 字符串（历史行也可能是数组），解析失败就当空 */
function parseItems(raw: unknown): Array<{ name: string; qty: number; price: number }> {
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
      const row = (x ?? {}) as Record<string, unknown>;
      return {
        name: String(row.name ?? ''),
        qty: Number(row.qty ?? 0) || 0,
        price: Number(row.price ?? 0) || 0,
      };
    })
    .filter((x) => x.name);
}

export default function NewQuotationPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [inquiries, setInquiries] = useState<InquiryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [inquiryId, setInquiryId] = useState(params.get('inquiry') || '');
  const [currency, setCurrency] = useState('USD');
  const [validUntil, setValidUntil] = useState('');
  const [exchangeRate, setExchangeRate] = useState('');
  const [remark, setRemark] = useState('');
  const [lines, setLines] = useState<Line[]>([]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const res = await api.get<{ inquiries?: InquiryRow[] }>('/api/business/inquiries');
        if (!alive) return;
        const rows = (res.inquiries ?? []).filter((r) => !r.voided_at && r.status !== '已作废');
        setInquiries(rows);
        const pre = rows.find((r) => r.id === (params.get('inquiry') || ''));
        if (pre) applyInquiry(pre);
      } catch (err) {
        if (alive) toast.error(`询盘加载失败：${(err as Error).message}`);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // 只在首屏拉一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const convertible = useMemo(() => inquiries.filter((r) => r.status === '跟进中'), [inquiries]);
  const blocked = useMemo(
    () => inquiries.filter((r) => r.status === '新建' || r.status === '已分配'),
    [inquiries],
  );
  const selected = inquiries.find((r) => r.id === inquiryId);

  function applyInquiry(row: InquiryRow) {
    setInquiryId(row.id);
    setCurrency(row.currency || 'USD');
    setRemark('');
    const parsed = parseItems(row.items);
    if (parsed.length) {
      setLines(parsed.map((p) => ({ key: `l${++seq}`, name: p.name, qty: String(p.qty), price: String(p.price) })));
    } else {
      setLines([
        { key: `l${++seq}`, name: row.title || '', qty: row.expected_qty || '1', price: '' },
      ]);
    }
  }

  const total = useMemo(
    () => lines.reduce((sum, l) => sum + Number(l.qty || 0) * Number(l.price || 0), 0),
    [lines],
  );

  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = async () => {
    if (!inquiryId) {
      toast.error('请选择要转报价的询盘');
      return;
    }
    const valid = lines.filter((l) => l.name.trim() && Number(l.qty) > 0);
    if (!valid.length) {
      toast.error('至少需要一行有效明细（品名 + 数量）');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ quotation?: { id?: string; quotation_no?: string } }>(
        `/api/business/inquiries/${encodeURIComponent(inquiryId)}/convert-to-quotation`,
        {
          currency,
          exchange_rate: Number(exchangeRate) > 0 ? Number(exchangeRate) : undefined,
          total_amount: total,
          valid_until: validUntil || undefined,
          items: valid.map((l) => ({
            name: l.name.trim(),
            qty: Number(l.qty),
            price: Number(l.price) || 0,
          })),
          remark: remark.trim() || undefined,
          idempotency_key: crypto.randomUUID(),
        },
      );
      const q = res.quotation;
      toast.success(`已生成报价 ${q?.quotation_no ?? ''}`.trim());
      if (q?.id) navigate(`/orders/quotes/${q.id}`);
      else navigate('/orders/quotes');
    } catch (err) {
      // 后端原话优先：「询盘状态不允许转报价（当前「新建」，需为「跟进中」）」
      toast.error((err as { message?: string })?.message || '转报价失败');
      // 状态被别处改过时刷新列表，避免对着旧状态反复点
      try {
        const res = await api.get<{ inquiries?: InquiryRow[] }>('/api/business/inquiries');
        setInquiries((res.inquiries ?? []).filter((r) => !r.voided_at && r.status !== '已作废'));
      } catch {
        /* 刷新失败不覆盖主错误 */
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageBody maxWidth="wide">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            ORDERS · NEW QUOTATION
          </div>
          <h1 className="mt-1 text-xl font-semibold text-foreground">新建报价</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            报价从「跟进中」的询盘转出，复用询盘那张 Odoo 草稿单，不另开新单据。
          </p>
        </div>
        <Button variant="outline" size="sm" asChild>
          <Link to="/orders/quotes">
            <ArrowLeft className="mr-1 size-3.5" /> 返回报价列表
          </Link>
        </Button>
      </div>

      <div className="mb-4 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2 text-[11px] text-sky-900">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <div>
          后端不提供「凭空新建报价」的接口。报价只能由询盘转出，且询盘须处于
          <b> 跟进中 </b>（状态链：新建 → 已分配 → 跟进中 → 已报价 → 已转订单）。
        </div>
      </div>

      {loading ? (
        <Panel>
          <p className="p-4 text-xs text-muted-foreground">询盘加载中…</p>
        </Panel>
      ) : convertible.length === 0 ? (
        <Panel>
          <div className="p-4">
            <EmptyHint
              title="当前没有可转报价的询盘"
              hint="转报价要求询盘状态为「跟进中」。新建的询盘要先推进两跳：新建 → 已分配 → 跟进中。"
            />
            {blocked.length > 0 && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-900">
                <AlertTriangle className="mr-1 inline size-3.5" />
                还有 {blocked.length} 条询盘停在「新建 / 已分配」，先到询盘列表把它们推进到「跟进中」。
              </div>
            )}
            <div className="mt-3 flex gap-2">
              <Button size="sm" variant="outline" asChild>
                <Link to="/orders/inquiries">去询盘列表</Link>
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link to="/orders/inquiries/new">新建询盘</Link>
              </Button>
            </div>
          </div>
        </Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <Panel>
            <div className="space-y-5 p-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">客户与条款</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  选定询盘后自动带出客户、币种与明细行。
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Label className="text-xs">关联询盘 *</Label>
                    <select
                      className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      value={inquiryId}
                      onChange={(e) => {
                        const row = inquiries.find((r) => r.id === e.target.value);
                        if (row) applyInquiry(row);
                        else {
                          setInquiryId('');
                          setLines([]);
                        }
                      }}
                    >
                      <option value="">请选择跟进中的询盘</option>
                      {convertible.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.inquiry_no || r.id.slice(0, 8)} · {r.customer_name || r.customer_id || '无客户'} ·{' '}
                          {r.title || '无标题'}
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
                    <Label className="text-xs">有效期至</Label>
                    <Input
                      type="date"
                      className="mt-1 h-9"
                      value={validUntil}
                      onChange={(e) => setValidUntil(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label className="text-xs">汇率（折人民币）</Label>
                    <Input
                      className="mt-1 h-9"
                      type="number"
                      min="0"
                      step="0.0001"
                      value={exchangeRate}
                      onChange={(e) => setExchangeRate(e.target.value)}
                      placeholder="留空按 1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">备注</Label>
                    <Input
                      className="mt-1 h-9"
                      value={remark}
                      onChange={(e) => setRemark(e.target.value)}
                      placeholder="可选：报价前提、附注"
                    />
                  </div>
                </div>
              </div>

              <div className="border-t border-border/60 pt-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">产品与价格</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      明细来自询盘草稿单，可在此调整数量与报价后重算总额。
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setLines((prev) => [...prev, { key: `l${++seq}`, name: '', qty: '1', price: '' }])}
                  >
                    添加一行
                  </Button>
                </div>

                <div className="mt-3 space-y-2">
                  {lines.map((line) => (
                    <div
                      key={line.key}
                      className="grid gap-2 rounded-lg border border-border/60 p-2 sm:grid-cols-[minmax(0,1fr)_80px_100px_90px_28px]"
                    >
                      <div>
                        <Label className="text-[10px] text-muted-foreground">产品 / 规格</Label>
                        <Input
                          className="mt-0.5 h-8 text-xs"
                          value={line.name}
                          onChange={(e) => setLine(line.key, { name: e.target.value })}
                          placeholder="产品名称"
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
                        <Label className="text-[10px] text-muted-foreground">报价</Label>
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

                <div className="mt-3 flex justify-end gap-6 border-t border-border/60 pt-3 text-sm">
                  <span className="text-muted-foreground">报价总额</span>
                  <b className="text-base">{money(total, currency)}</b>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-border/60 pt-3">
                <Button variant="outline" size="sm" asChild>
                  <Link to="/orders/quotes">取消</Link>
                </Button>
                <Button size="sm" onClick={submit} disabled={saving || !inquiryId}>
                  <Check className="mr-1 size-3.5" />
                  {saving ? '正在生成…' : '生成报价'}
                </Button>
              </div>
            </div>
          </Panel>

          <div className="space-y-3">
            <Panel>
              <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
                <Check className="size-4 text-primary" />
                <b className="text-xs text-foreground">生成前检查</b>
              </div>
              <div className="space-y-2 p-3 text-[11px]">
                {[
                  { ok: Boolean(inquiryId), text: inquiryId ? `询盘：${selected?.inquiry_no ?? inquiryId.slice(0, 8)}` : '询盘未选择' },
                  { ok: Boolean(selected?.customer_name || selected?.customer_id), text: `客户：${selected?.customer_name || selected?.customer_id || '—'}` },
                  { ok: lines.some((l) => l.name.trim() && Number(l.qty) > 0), text: `有效明细 ${lines.filter((l) => l.name.trim() && Number(l.qty) > 0).length} 行` },
                  { ok: total > 0, text: `报价总额 ${total > 0 ? money(total, currency) : '0（需填价格）'}` },
                ].map((item) => (
                  <div key={item.text} className="flex items-start gap-1.5">
                    <Check className={`mt-0.5 size-3 ${item.ok ? 'text-emerald-600' : 'text-muted-foreground/50'}`} />
                    <span className={item.ok ? 'text-foreground' : 'text-muted-foreground'}>{item.text}</span>
                  </div>
                ))}
              </div>
            </Panel>

            <Panel>
              <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
                <Info className="size-4 text-amber-600" />
                <b className="text-xs text-foreground">成本与毛利</b>
              </div>
              <div className="p-3 text-[11px] leading-relaxed text-muted-foreground">
                估算成本与毛利率当前无数据源，报价详情里显示 <code className="rounded bg-muted px-1">—</code>，
                不写 0 也不编造。等订单成本回填后自动生效。
              </div>
            </Panel>
          </div>
        </div>
      )}
    </PageBody>
  );
}
