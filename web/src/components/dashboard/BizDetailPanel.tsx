// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01（WorkHub 融合 M1·D 方案）
// 用途: 右侧「详情模式」面板 —— 点击对话内业务卡片后，现场拉取单据实时数据展示
// 设计: docs/workhub-integration/01-INTERACTION-SPEC.md §5（卡片=快照，详情=实时）
// 状态: detail 由 ChatView 全局持有（点击对话卡片 setDetail）→ 本组件纯受控渲染
// ──────────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import {
  getBizDetail, type BizDetail, type DetailKind,
} from '../../services/bizDetail';

/**
 * Odoo 计量单位 → 中文显示。
 * `Units` 是 Odoo 内置的通用单位（uom.uom id=1），语义就是「个/件」，
 * 但英文名对中文用户不友好（2026-10-17 用户提问「这个 units 是什么，是个吗」）。
 * 这里只做**显示层**映射，不动 Odoo 数据（后端 UOM_ALIAS 仍按 'Units' 查找）。
 */
const UOM_LABELS: Record<string, string> = {
  Units: '个',
  'Pack of 6': '包（6 个）',
  Days: '天',
  Hours: '小时',
  Minutes: '分钟',
  kg: '千克',
  g: '克',
  Ton: '吨',
  m: '米',
  mm: '毫米',
  L: '升',
  ml: '毫升',
  KWH: '千瓦时',
};
const uomLabel = (u?: string | null): string => (u ? UOM_LABELS[u] ?? u : '—');

const SALE_STATE: Record<string, { t: string; c: string }> = {
  draft: { t: '待确认', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  sent: { t: '已报价', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  sale: { t: '已确认', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
  done: { t: '已完成', c: 'bg-muted text-muted-foreground' },
  cancel: { t: '已取消', c: 'bg-muted text-muted-foreground line-through' },
};
const MO_STATE: Record<string, { t: string; c: string }> = {
  draft: { t: '计划', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  confirmed: { t: '已确认', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  progress: { t: '进行中', c: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300' },
  to_close: { t: '待结项', c: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300' },
  done: { t: '完成', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
  cancel: { t: '已取消', c: 'bg-muted text-muted-foreground line-through' },
};
const PICK_STATE: Record<string, { t: string; c: string }> = {
  draft: { t: '待处理', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  assigned: { t: '已分配', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  waiting: { t: '待确认', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  done: { t: '完成', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
  cancel: { t: '已取消', c: 'bg-muted text-muted-foreground line-through' },
};
const KIND_TITLE: Record<string, string> = {
  sale: '销售订单', mo: '生产工单', picking: '调拨单',
  product: '物料档案', partner: '往来单位', bom: '物料清单', routing: '工艺路线',
  rfq: '询价单', po: '采购单', invoice: '发票',
  lead: '线索/商机', quote: '报价单', expense: '报销单', ticket: '售后工单',
  employee: '员工档案', leave: '请假单', qcorder: '质检单', qcline: '检验项',
};
const INV_STATE: Record<string, { t: string; c: string }> = {
  draft: { t: '草稿', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  posted: { t: '已过账', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  cancel: { t: '已作废', c: 'bg-muted text-muted-foreground line-through' },
};
const PAY_STATE: Record<string, string> = {
  not_paid: '未收款', partial: '部分收款', in_payment: '收款中', paid: '已结清',
  reversed: '已冲销', invoicing_legacy: '开票中',
};
const PO_STATE: Record<string, { t: string; c: string }> = {
  draft: { t: '询价中', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  sent: { t: '已发出', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  'to approve': { t: '待审批', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  purchase: { t: '已下单', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
  done: { t: '已完成', c: 'bg-muted text-muted-foreground' },
  cancel: { t: '已取消', c: 'bg-muted text-muted-foreground line-through' },
};
const money = (v: number, cur?: string | null) =>
  `${cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : ''}${Math.round(v).toLocaleString('zh-CN')}`;

function Badge({ state, map }: { state: string; map: Record<string, { t: string; c: string }> }) {
  const it = map[state] ?? { t: state, c: 'bg-muted text-muted-foreground' };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-medium ${it.c}`}>{it.t}</span>;
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-1 text-xs">
      <span className="shrink-0 text-muted-foreground">{k}</span>
      <span className="text-right font-medium">{v}</span>
    </div>
  );
}

const dt = (s: string | null | undefined) => (s ? s.slice(0, 16).replace('T', ' ') : '—');

/** 后端「按名字查不到主体」的几种说法（成品/单据）。仅用于判断要不要加附注。 */
const LIMITED_NAME_RE = /找不到成品|没有 BOM 编号|不存在/;

export function BizDetailPanel({
  kind, name, ref: bizRef, onBack,
}: { kind: DetailKind; name: string; ref?: string; onBack: () => void }) {
  const [data, setData] = useState<BizDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true); setErr(null); setData(null);
    getBizDetail(kind as DetailKind, name, bizRef)
      .then((d) => { if (alive) { setData(d); setLoading(false); } })
      .catch((e) => { if (alive) { setErr(e instanceof Error ? e.message : '加载失败'); setLoading(false); } });
    return () => { alive = false; };
  }, [kind, name, bizRef]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 头部（与看板/文件面板同款） */}
      <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2.5">
        <button
          onClick={onBack}
          className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          title="返回"
          aria-label="返回"
        >
          ←
        </button>
        <b className="flex-1 text-[13px] font-semibold">{KIND_TITLE[kind] ?? '详情'} · {name}</b>
        <span className="text-[11px] text-muted-foreground">实时</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {loading && (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-muted/40" />)}
          </div>
        )}
        {err && (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
            {/* 🔴 2026-10-25（D-043）：这里曾经把后端的「找不到成品」**改写成**
                「这张卡片是旧版本生成的，没有记录成品名」，等于把真实错误吞了。
                实测那次根本不是旧卡片 —— 是看板反代钉的库（odoo_demo）与智能体
                读写库（odoo）不一致，查什么都查不到。**错误的第一行必须是后端原话**，
                猜测只能作为附注，且只在有依据时出现。 */}
            <div className="break-words">{err}</div>
            {LIMITED_NAME_RE.test(err) && !/[\dA-Za-z]/.test(name) && (
              <div className="mt-1.5 text-[11px] opacity-80">
                卡片上只有「{name}」这类状态描述、没有成品名，无法定位到具体单据；
                重新生成卡片后再点详情。
              </div>
            )}
            <button className="mt-2 block text-[11px] underline" onClick={() => { setLoading(true); setErr(null); getBizDetail(kind as DetailKind, name).then(setData).catch((e) => setErr(e.message)).finally(() => setLoading(false)); }}>
              重试
            </button>
          </div>
        )}
        {data && data.kind === 'sale' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge state={data.state} map={SALE_STATE} />
              <span className="text-sm font-semibold">{data.customer ?? '—'}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="订单总额" v={<span className="text-teal-700 dark:text-teal-400">{money(data.amountTotal, data.currency)}</span>} />
              <Row k="未税额" v={money(data.amountUntaxed, data.currency)} />
              <Row k="下单时间" v={dt(data.dateOrder)} />
              <Row k="交货日期" v={dt(data.deliveryDate)} />
              {data.origin && <Row k="来源" v={data.origin} />}
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <div className="mb-2 text-[11px] text-muted-foreground">行项目（{data.lines.length}）</div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-left text-[10px] text-muted-foreground">
                    <th className="pb-1">产品</th><th className="pb-1 text-right">数量</th>
                    <th className="pb-1 text-right">单价</th><th className="pb-1 text-right">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l, i) => (
                    <tr key={i} className="border-b border-border/30 last:border-0">
                      <td className="max-w-[110px] truncate py-1.5">{l.product}</td>
                      <td className="py-1.5 text-right">{l.qty}</td>
                      <td className="py-1.5 text-right">{money(l.price, data.currency)}</td>
                      <td className="py-1.5 text-right">{money(l.subtotal, data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.pickings.length > 0 && (
              <div className="rounded-lg border border-border/70 p-3">
                <div className="mb-1.5 text-[11px] text-muted-foreground">发货调拨</div>
                {data.pickings.map((p) => (
                  <Row key={p.name} k={p.name} v={<Badge state={p.state} map={PICK_STATE} />} />
                ))}
              </div>
            )}
          </div>
        )}
        {data && data.kind === 'mo' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge state={data.state} map={MO_STATE} />
              <span className="text-sm font-semibold">{data.product ?? '—'}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="计划数量" v={`×${data.qtyPlanned}`} />
              <Row k="已生产" v={`×${data.qtyProducing}`} />
              <Row k="计划开始" v={dt(data.dateStart)} />
              <Row k="截止" v={dt(data.deadline)} />
              {data.origin && <Row k="来源订单" v={data.origin} />}
            </div>
            {data.components.length > 0 && (
              <div className="rounded-lg border border-border/70 p-3">
                <div className="mb-1.5 text-[11px] text-muted-foreground">物料清单（{data.components.length}）</div>
                {data.components.map((c, i) => (
                  <Row key={i} k={c.product} v={`×${c.qty}`} />
                ))}
              </div>
            )}
          </div>
        )}
        {data && data.kind === 'picking' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge state={data.state} map={PICK_STATE} />
              <span className="text-sm font-semibold">{data.type ?? '调拨单'}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="往来单位" v={data.partner ?? '—'} />
              <Row k="计划时间" v={dt(data.scheduled)} />
              <Row k="截止" v={dt(data.deadline)} />
              {data.origin && <Row k="来源订单" v={data.origin} />}
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <div className="mb-2 text-[11px] text-muted-foreground">明细（{data.lines.length}）</div>
              {data.lines.map((l, i) => (
                <Row key={i} k={l.product} v={`${l.done}/${l.qty}`} />
              ))}
            </div>
            {data.related.length > 0 && (
              <div className="rounded-lg border border-border/70 p-3">
                <div className="mb-1.5 text-[11px] text-muted-foreground">
                  同源单据（{data.related.length}）——一个订单拆了多张
                </div>
                {data.related.map((r) => (
                  <Row key={r.name} k={`${r.name} · ${r.type ?? '调拨'}`} v={<Badge state={r.state} map={PICK_STATE} />} />
                ))}
              </div>
            )}
          </div>
        )}
        {data && data.kind === 'product' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge
                state={data.archived ? 'cancel' : 'sale'}
                map={{ cancel: { t: '已停用', c: 'bg-muted text-muted-foreground line-through' }, sale: { t: '启用中', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' } }}
              />
              <span className="text-sm font-semibold">{data.name}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="内部料号" v={data.code ?? '—'} />
              <Row k="单位" v={uomLabel(data.uom)} />
              <Row k="分类" v={data.category ?? '—'} />
              <Row k="在手库存" v={<span className="text-teal-700 dark:text-teal-400">{data.onHand}</span>} />
              <Row k="销售价" v={money(data.listPrice)} />
              <Row k="成本价" v={money(data.standardPrice)} />
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <div className="mb-1.5 text-[11px] text-muted-foreground">物料清单（{data.boms.length}）</div>
              {data.boms.length === 0 && (
                <div className="py-1 text-xs text-amber-600 dark:text-amber-400">还没有 BOM —— 排产前需要先建</div>
              )}
              {data.boms.map((b) => (
                <Row
                  key={b.id}
                  k={`BOM #${b.id}${b.code ? ` · ${b.code}` : ''}`}
                  v={
                    <span className={b.active ? '' : 'text-muted-foreground line-through'}>
                      {b.operations > 0 ? `${b.operations} 道工序` : '无工序'}
                      {b.active ? '' : ' ·已停用'}
                    </span>
                  }
                />
              ))}
            </div>
          </div>
        )}
        {data && (data.kind === 'bom' || data.kind === 'routing') && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge
                state={data.active ? (data.capacityReady ? 'sale' : 'draft') : 'cancel'}
                map={{
                  sale: { t: '可排产', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
                  draft: { t: '缺工时', c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
                  cancel: { t: '已停用', c: 'bg-muted text-muted-foreground line-through' },
                }}
              />
              <span className="text-sm font-semibold">{data.product ?? '—'}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="BOM 编号" v={`#${data.id}${data.code ? ` · ${data.code}` : ''}`} />
              <Row k="基准数量" v={`×${data.qty}`} />
              <Row k="原料" v={`${data.lines.length} 项`} />
              <Row k="工序" v={`${data.operations.length} 道`} />
            </div>
            {data.lines.length > 0 && (
              <div className="rounded-lg border border-border/70 p-3">
                <div className="mb-1.5 text-[11px] text-muted-foreground">原料清单（{data.lines.length}）</div>
                {data.lines.map((l, i) => (
                  <Row key={i} k={l.product} v={`×${l.qty}${l.uom ? ` ${uomLabel(l.uom)}` : ''}`} />
                ))}
              </div>
            )}
            <div className="rounded-lg border border-border/70 p-3">
              <div className="mb-1.5 text-[11px] text-muted-foreground">工序与产能（{data.operations.length}）</div>
              {data.operations.length === 0 && (
                <div className="py-1 text-xs text-amber-600 dark:text-amber-400">没有工序 —— 排产会报「工艺数据不全」</div>
              )}
              {data.operations.map((o, i) => (
                <div key={i} className="flex items-baseline justify-between gap-2 py-1 text-xs">
                  <span className="shrink-0">
                    <span className="mr-1 text-muted-foreground">{o.seq}</span>
                    {o.name}
                  </span>
                  <span className={`text-right font-medium ${o.unitsPerHour ? '' : 'text-amber-600 dark:text-amber-400'}`}>
                    {o.unitsPerHour ? `${o.unitsPerHour} 件/小时` : '工时未录'}
                    <span className="ml-1 text-[10px] font-normal text-muted-foreground">{o.workcenter ?? ''}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        {data && (data.kind === 'rfq' || data.kind === 'po') && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge state={data.state} map={PO_STATE} />
              <span className="text-sm font-semibold">{data.vendor ?? '—'}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="未税金额" v={money(data.amountUntaxed, data.currency)} />
              <Row k="含税金额" v={<span className="text-teal-700 dark:text-teal-400">{money(data.amountTotal, data.currency)}</span>} />
              <Row k="下单时间" v={dt(data.dateOrder)} />
              <Row k="预计到货" v={dt(data.datePlanned)} />
              {data.receiptStatus && <Row k="收货状态" v={data.receiptStatus} />}
              {data.invoiceStatus && <Row k="开票状态" v={data.invoiceStatus} />}
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <div className="mb-2 text-[11px] text-muted-foreground">明细（{data.lines.length}）</div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-left text-[10px] text-muted-foreground">
                    <th className="pb-1">物料</th><th className="pb-1 text-right">订/收</th>
                    <th className="pb-1 text-right">单价</th><th className="pb-1 text-right">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l, i) => (
                    <tr key={i} className="border-b border-border/30 last:border-0">
                      <td className="max-w-[100px] truncate py-1.5">{l.product}</td>
                      <td className="py-1.5 text-right">{l.received}/{l.qty}</td>
                      <td className="py-1.5 text-right">{money(l.price, data.currency)}</td>
                      <td className="py-1.5 text-right">{money(l.subtotal, data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.pickings.length > 0 && (
              <div className="rounded-lg border border-border/70 p-3">
                <div className="mb-1.5 text-[11px] text-muted-foreground">收货单</div>
                {data.pickings.map((p) => (
                  <Row key={p.name} k={p.name} v={<Badge state={p.state} map={PICK_STATE} />} />
                ))}
              </div>
            )}
          </div>
        )}
        {data && data.kind === 'partner' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge
                state={data.archived ? 'cancel' : data.customer && data.supplier ? 'both' : data.customer ? 'sale' : 'draft'}
                map={{
                  cancel: { t: '已停用', c: 'bg-muted text-muted-foreground line-through' },
                  both: { t: '客户+供应商', c: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300' },
                  sale: { t: '客户', c: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
                  draft: { t: '供应商', c: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
                }}
              />
              <span className="text-sm font-semibold">{data.name}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="电话" v={data.phone ?? '—'} />
              <Row k="邮箱" v={data.email ?? '—'} />
              <Row k="税号" v={data.vat ?? '—'} />
              <Row k="地址" v={data.address ?? '—'} />
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="未结应收" v={<span className="text-teal-700 dark:text-teal-400">{money(data.receivable)}</span>} />
              <Row k="历史订单" v={`${data.orderCount} 张`} />
            </div>
          </div>
        )}
        {data && data.kind === 'invoice' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge state={data.state} map={INV_STATE} />
              <span className="text-sm font-semibold">{data.partner ?? '—'}</span>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <Row k="价税合计" v={<span className="text-teal-700 dark:text-teal-400">{money(data.amountTotal, data.currency)}</span>} />
              <Row k="未结金额" v={money(data.amountResidual, data.currency)} />
              <Row k="收款状态" v={PAY_STATE[data.paymentState ?? ''] ?? data.paymentState ?? '—'} />
              <Row k="开票日期" v={dt(data.invoiceDate)} />
              <Row k="到期日" v={dt(data.dueDate)} />
              {data.origin && <Row k="来源" v={data.origin} />}
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <div className="mb-2 text-[11px] text-muted-foreground">明细（{data.lines.length}）</div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-left text-[10px] text-muted-foreground">
                    <th className="pb-1">项目</th><th className="pb-1 text-right">数量</th>
                    <th className="pb-1 text-right">单价</th><th className="pb-1 text-right">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l, i) => (
                    <tr key={i} className="border-b border-border/30 last:border-0">
                      <td className="max-w-[100px] truncate py-1.5">{l.product}</td>
                      <td className="py-1.5 text-right">{l.qty}</td>
                      <td className="py-1.5 text-right">{money(l.price, data.currency)}</td>
                      <td className="py-1.5 text-right">{money(l.subtotal, data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
