/**
 * 新建询盘 `/orders/inquiries/new`（docs/145 §2.2 第 2 项）
 *
 * 原型 `newInquiryPage()`：一张表单卡分两段（客户与来源 / 需求与产品），
 * 顶部提示「提交后会同步生成采购待办」。我们**没有**采购协作模型，
 * 所以提示条改成真实口径：落 Odoo 草稿报价单 + 本地询盘状态机。
 *
 * 接口口径（2026-11-24 实测，见 docs/145 §3.4）：
 *   POST /api/business/inquiries
 *   { customer_id: <Odoo partner 数字 id>, title, items:[{name,qty,unit,price}],
 *     expected_qty, currency, source, remark, idempotency_key }
 *   ① 客户必须传 **数字 partner id**（platform-api 注释里的 `odo:<id>` 是过时的，
 *      实测报「客户在 Odoo 里没有对应档案」）；
 *   ② 后端只落 title / source / channel / expected_qty / currency / items / remark，
 *      原型的「联系人 / 负责人 / 优先级 / 要求交期 / 期望回复日期」**不落库**，
 *      所以不在表单里摆假输入框——右栏明确列出，可写进需求说明留痕。
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Info, Send } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { EmptyHint, PageBody, Panel } from '@/components/biz/ui';

interface PartnerOption {
  id: string;
  name: string;
  partner_type?: string;
}

interface ProductOption {
  id: string;
  name: string;
  sku?: string;
  unit_price?: number;
}

const CURRENCIES = ['USD', 'EUR', 'CNY'];
const SOURCES = ['阿里国际站', '官网询盘', '邮件', '社媒', '线下展会', '其它'];

const money = (amount: number, currency: string) => {
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '';
  const n = amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbol ? `${symbol}${n}` : `${n} ${currency}`;
};

/** `odoo:591` → `591`；后端只认数字 partner id */
function partnerNumericId(id: string): string {
  return id.includes(':') ? id.split(':').pop() || '' : id;
}

export default function NewInquiryPage() {
  const navigate = useNavigate();

  const [partners, setPartners] = useState<PartnerOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [customerId, setCustomerId] = useState('');
  const [source, setSource] = useState('阿里国际站');
  const [currency, setCurrency] = useState('USD');
  const [product, setProduct] = useState('');
  const [spec, setSpec] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [remark, setRemark] = useState('');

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
        setPartners((partnerRes.partners ?? []).filter((p) => !p.partner_type || p.partner_type.includes('客户')));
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

  const title = useMemo(
    () => [product.trim(), spec.trim()].filter(Boolean).join(' · '),
    [product, spec],
  );
  const qtyNum = Number(qty || 0);
  const priceNum = Number(price || 0);
  const amount = qtyNum * priceNum;
  const selectedCustomer = partners.find((p) => p.id === customerId);

  const pickProduct = (productId: string) => {
    const found = products.find((p) => p.id === productId);
    if (!found) return;
    setProduct(found.name);
    if (found.unit_price != null) setPrice(String(found.unit_price));
  };

  const submit = async () => {
    const partnerId = partnerNumericId(customerId);
    if (!partnerId) {
      toast.error('请先选择客户');
      return;
    }
    if (!title) {
      toast.error('请填写产品名称');
      return;
    }
    if (!(qtyNum > 0)) {
      toast.error('数量必须大于 0');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ inquiry?: { id?: string; inquiry_no?: string } }>(
        '/api/business/inquiries',
        {
          customer_id: Number(partnerId) || partnerId,
          title,
          items: [
            {
              name: title,
              qty: qtyNum,
              unit: '件',
              price: Number.isFinite(priceNum) ? priceNum : 0,
            },
          ],
          expected_qty: String(qtyNum),
          currency,
          source,
          remark: remark.trim() || undefined,
          idempotency_key: crypto.randomUUID(),
        },
      );
      const inq = res.inquiry;
      toast.success(`已生成询盘 ${inq?.inquiry_no ?? ''}`.trim());
      if (inq?.id) navigate(`/orders/inquiries/${inq.id}`);
      else navigate('/orders/inquiries');
    } catch (err) {
      // 后端原话优先：例如「客户在 Odoo 里没有对应档案」「至少要有一行明细」
      toast.error((err as { message?: string })?.message || '新建询盘失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageBody maxWidth="wide">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            ORDERS · NEW INQUIRY
          </div>
          <h1 className="mt-1 text-xl font-semibold text-foreground">新建询盘</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            客户询价单先落询盘，不直接建订单；推进到「跟进中」后可转报价。
          </p>
        </div>
        <Button variant="outline" size="sm" asChild>
          <Link to="/orders/inquiries">
            <ArrowLeft className="mr-1 size-3.5" /> 返回询盘列表
          </Link>
        </Button>
      </div>

      <div className="mb-4 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2 text-[11px] text-sky-900">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <div>
          保存后会在 Odoo 生成一张<b>草稿报价单</b>承载明细，本地同时落一条询盘（状态「新建」）。
          转报价要走完 <b>新建 → 已分配 → 跟进中</b> 才会解锁，不是一步到位。
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Panel>
          <div className="space-y-5 p-4">
            {loading ? (
              <p className="text-xs text-muted-foreground">客户与产品加载中…</p>
            ) : partners.length === 0 ? (
              <EmptyHint
                title="没有可用的 Odoo 客户档案"
                hint="询盘要落 Odoo 草稿报价单，客户必须先在 Odoo 有档案（CRM 线索不够）。先在采购与库存 → 供应商/客户里建一个。"
              />
            ) : (
              <>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">客户与来源</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    客户来自 Odoo 客户档案，选项已按你的数据范围过滤。
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <Label className="text-xs">客户 *</Label>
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
                      <Label className="text-xs">询盘来源</Label>
                      <select
                        className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                        value={source}
                        onChange={(e) => setSource(e.target.value)}
                      >
                        {SOURCES.map((s) => (
                          <option key={s}>{s}</option>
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
                  </div>
                </div>

                <div className="border-t border-border/60 pt-4">
                  <h3 className="text-sm font-semibold text-foreground">需求与产品</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    询盘标题取「产品 · 规格」，明细行直接落到草稿报价单。
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs">从产品库带入</Label>
                      <select
                        className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                        value=""
                        onChange={(e) => pickProduct(e.target.value)}
                      >
                        <option value="">选择产品…</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {p.sku ? ` · ${p.sku}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">产品名称 *</Label>
                      <Input
                        className="mt-1 h-9"
                        value={product}
                        onChange={(e) => setProduct(e.target.value)}
                        placeholder="例如：美标对焊法兰"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Label className="text-xs">规格</Label>
                      <Input
                        className="mt-1 h-9"
                        value={spec}
                        onChange={(e) => setSpec(e.target.value)}
                        placeholder="材质、尺寸或图纸号，例如 SCH80 24″ · ASTM A234 WPB"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">数量 *</Label>
                      <Input
                        className="mt-1 h-9"
                        type="number"
                        min="0"
                        value={qty}
                        onChange={(e) => setQty(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label className="text-xs">目标单价</Label>
                      <Input
                        className="mt-1 h-9"
                        type="number"
                        min="0"
                        step="0.01"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        placeholder="可选"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Label className="text-xs">需求说明</Label>
                      <textarea
                        className="mt-1 min-h-[72px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        value={remark}
                        onChange={(e) => setRemark(e.target.value)}
                        placeholder="终端市场、认证要求、包装或交期约束；原型里的优先级/交期/期望回复日期也写在这里"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
                  <div className="text-xs text-muted-foreground">
                    预计金额{' '}
                    <b className="text-sm text-foreground">{amount > 0 ? money(amount, currency) : '—'}</b>
                    <span className="ml-1">（数量 × 目标单价，仅供参考）</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" asChild>
                      <Link to="/orders/inquiries">取消</Link>
                    </Button>
                    <Button size="sm" onClick={submit} disabled={saving}>
                      <Send className="mr-1 size-3.5" />
                      {saving ? '正在保存…' : '保存询盘'}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </Panel>

        <div className="space-y-3">
          <Panel>
            <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
              <Check className="size-4 text-primary" />
              <b className="text-xs text-foreground">保存前检查</b>
            </div>
            <div className="space-y-2 p-3 text-[11px]">
              {[
                { ok: Boolean(customerId), text: `客户：${selectedCustomer?.name ?? '未选择'}` },
                { ok: Boolean(title), text: title ? `标题：${title}` : '标题：待填产品名' },
                { ok: qtyNum > 0, text: `数量：${qtyNum > 0 ? qtyNum : '待填'}` },
                { ok: priceNum > 0, text: priceNum > 0 ? `目标单价 ${money(priceNum, currency)}` : '目标单价未填（允许）' },
              ].map((item) => (
                <div key={item.text} className="flex items-start gap-1.5">
                  <Check
                    className={`mt-0.5 size-3 ${item.ok ? 'text-emerald-600' : 'text-muted-foreground/50'}`}
                  />
                  <span className={item.ok ? 'text-foreground' : 'text-muted-foreground'}>{item.text}</span>
                </div>
              ))}
            </div>
          </Panel>

          <Panel>
            <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
              <Info className="size-4 text-amber-600" />
              <b className="text-xs text-foreground">原型有、接口暂不落库</b>
            </div>
            <div className="space-y-1.5 p-3 text-[11px] leading-relaxed text-muted-foreground">
              <div>联系人 · 负责人 · 优先级 · 要求交期 · 期望回复日期</div>
              <div>
                后端 <code className="rounded bg-muted px-1">POST /api/business/inquiries</code>{' '}
                只写标题/来源/数量/币种/明细/备注，上述字段存不下来。想留痕就写进「需求说明」，别指望列表里能看到。
              </div>
            </div>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
