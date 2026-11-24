/**
 * 询价协作（`/erp/collabs`）—— 对齐原型 `collabListPage`
 *
 * ## 原型是什么
 *
 * 原型里这是采购板块第 2 个标签，是一条内部协作链：
 * 销售发起询价（客户要什么 / 多少 / 目标售价 / 要求交期）→ 采购找供应商出 N 个方案
 * → 销售确认方案 → 生成对外报价。列表 10 列 + 4 个视图标签（带计数）+ 4 格 KPI。
 *
 * ## 我们有什么
 *
 * **没有协作单模型**：库里没有 `sourcing_collabs` 表，也没有「采购方案 / 供应商报价回传」
 * 这条路（`src/routes` 全库 grep 无 collab）。所以本页数据取**询盘**——
 * 一条还没报价的询盘，本质就是「需要采购去核成本、找供应商」的那张需求单。
 *
 * 由此三条必须写在页面上的事实（不做假动作）：
 *
 *   1. 「方案」列恒显示「待采购」：没有采购方案模型，不编「N 个方案」；
 *   2. 「采购」「要求交期」列显示 `—`：询盘没这两个字段（`trade.ts` INSERT 白名单里没有）；
 *   3. 三档漏斗由询盘状态推导，不是采购协作状态：
 *        待采购报价 = 新建 / 已分配 / 跟进中
 *        待销售确认 = 已报价（报价已出、还没转订单）
 *        已完成     = 已转订单
 *      「已丢失」不进任何一档，页脚单独说明条数，不藏。
 *
 * 「打开」跳**询盘详情**（`/orders/inquiries/:id`）：协作单就是那张询盘，
 * 不另造第二份详情页（造了就会两处数据打架）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  EmptyHint,
  Panel,
  Stat,
  StatGrid,
  TABLE,
  TD,
  TH,
  TR,
} from '@/components/biz/ui';
import { api } from '../api/client';

// ---------------------------------------------------------------------------
// 类型与口径映射
// ---------------------------------------------------------------------------

/** 询盘行（`GET /api/business/inquiries`，只取本页要用的字段） */
interface Inquiry {
  id: string;
  inquiry_no?: string;
  customer_name?: string;
  title?: string;
  expected_qty?: string;
  currency?: string;
  total_amount?: number;
  /** 后端返回 JSON 字符串，也可能已经是数组（本地库与 Odoo 派生两种来源） */
  items?: string | LineItem[] | null;
  status?: string;
  owner_name?: string;
  created_at?: string;
  valid_until?: string;
  erp_id?: string;
}

interface LineItem {
  name?: string;
  qty?: string | number;
  price?: string | number;
  unit?: string;
  spec?: string;
}

/** 漏斗三档 —— 标签文字取原型 `collabListPage` 的 view-tabs */
const STAGES = ['待报价', '待确认', '已完成'] as const;
type Stage = (typeof STAGES)[number];

/** 询盘状态 → 协作档位。返回 null = 不属于任何一档（已丢失） */
function stageOf(status: string | undefined): Stage | null {
  switch (status) {
    case '新建':
    case '已分配':
    case '跟进中':
      return '待报价';
    case '已报价':
      return '待确认';
    case '已转订单':
      return '已完成';
    default:
      return null;
  }
}

/** 状态胶囊配色。只覆盖询盘可能出现的 5 个状态，其余走中性灰。 */
const STATUS_CLS: Record<string, string> = {
  新建: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
  已分配: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  跟进中: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已报价: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  已转订单: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已丢失: 'bg-slate-500/10 text-slate-400 line-through dark:text-slate-500',
};

const CUR_SIGN: Record<string, string> = {
  CNY: '¥',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
};

/** 金额：符号 + 千分位。`—` 用于「没有价格」而不是 `0`。 */
function money(n: number | null | undefined, currency: string): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const sign = CUR_SIGN[currency] ?? (currency ? `${currency} ` : '');
  return `${sign}${n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

/** items 宽容解析：字符串 / 数组 / 空都接，坏数据当作空行而不是抛错 */
function parseItems(raw: Inquiry['items']): LineItem[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function numOf(v: string | number | undefined): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 一行协作单（= 一条询盘换视角） */
interface CollabRow {
  /** 协作单号：用询盘号，不另编号（另编一套会和询盘对不上） */
  no: string;
  inquiryId: string;
  createdAt: string;
  customer: string;
  product: string;
  qty: string;
  unit: string;
  spec: string;
  target: number | null;
  currency: string;
  delivery: string;
  sales: string;
  status: string;
  stage: Stage | null;
  lineCount: number;
}

function toRow(q: Inquiry): CollabRow {
  const items = parseItems(q.items);
  const first = items[0];
  const product = (q.title || first?.name || '').trim();
  // 目标售价取第一行单价：多行时页面上标「N 行明细」，不假装只有一个价
  const target = numOf(first?.price);
  return {
    no: q.inquiry_no || q.id,
    // 询盘详情的路由参数就是列表那条的 `id`（形如 `so:159` / `INQ-2611-0002`），
    // 与 OrderCenterPage 列表「详情」入口完全同款，不自造第二套 id。
    inquiryId: q.id,
    createdAt: String(q.created_at ?? '').slice(0, 10),
    customer: q.customer_name || '未命名客户',
    product: product || '—',
    qty: q.expected_qty ? String(q.expected_qty) : first?.qty != null ? String(first.qty) : '',
    unit: first?.unit || '',
    spec: first?.spec || '',
    target,
    currency: q.currency || 'CNY',
    // 询盘没有「要求交期」字段（trade.ts 的 INSERT 白名单里没有），如实留空
    delivery: '',
    sales: q.owner_name || '',
    status: q.status || '新建',
    stage: stageOf(q.status),
    lineCount: items.length,
  };
}

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------

export default function SourcingCollabPage() {
  const [rows, setRows] = useState<CollabRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | Stage>('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ inquiries?: Inquiry[] }>(
        '/api/business/inquiries?limit=200',
      );
      setRows((res.inquiries ?? []).map(toRow));
    } catch (err) {
      setError(err instanceof Error ? err.message : '询盘加载失败');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const out: Record<string, number> = { all: rows.length };
    for (const s of STAGES) out[s] = 0;
    for (const r of rows) if (r.stage) out[r.stage] = (out[r.stage] ?? 0) + 1;
    return out;
  }, [rows]);

  /** 不属于任何一档的（已丢失）—— 页脚要说出来，不能让它悄悄消失 */
  const unstageCount = useMemo(
    () => rows.filter((r) => r.stage == null).length,
    [rows],
  );

  const visible = useMemo(() => {
    const base = filter === 'all' ? rows : rows.filter((r) => r.stage === filter);
    return [...base].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }, [rows, filter]);

  return (
    <div data-neo-page="erp" className="p-4 space-y-4">
      {/* 口径说明：把「这页不是原型那条完整协作链」写在最上面，别让人对着空列猜 */}
      <div className="flex gap-2 rounded-xl border border-border/70 bg-secondary/50 px-4 py-2.5 text-[12px] text-muted-foreground">
        <Info className="mt-px size-3.5 shrink-0" />
        <span>
          本页按原型版式落地，数据取<b className="text-foreground">询盘</b>——
          一条还没报价的询盘就是待采购核价的需求单。
          <b className="text-foreground">采购方案、供应商、采购成本尚未建模</b>
          ，对应列如实显示「待采购」或 <code className="text-[11px]">—</code>，
          不用假数据填满。
        </span>
      </div>

      <StatGrid>
        <Stat
          icon={Clock}
          label="待采购报价"
          value={counts['待报价'] ?? 0}
          meta={`${counts['待报价'] ?? 0} 条询盘还没转报价`}
          tone="amber"
          onClick={() => setFilter('待报价')}
        />
        <Stat
          icon={RefreshCw}
          label="待销售确认"
          value={counts['待确认'] ?? 0}
          meta="报价已出，等转订单"
          tone="navy"
          onClick={() => setFilter('待确认')}
        />
        <Stat
          icon={CheckCircle2}
          label="已完成"
          value={counts['已完成'] ?? 0}
          meta="已转销售订单"
          tone="green"
          onClick={() => setFilter('已完成')}
        />
        {/* 原型第 4 格是「成本隔离 / 成本可见」。本页确实不展示采购成本，
            所以「已隔离」是事实；但要说清成本口径在哪，免得以为系统没有成本。 */}
        <Stat
          icon={ShieldCheck}
          label="成本隔离"
          value="已隔离"
          meta="本页不展示采购成本，成本口径见盈利页"
          tone="bronze"
        />
      </StatGrid>

      <Panel
        title="询价协作"
        subtitle="按询盘派生 · 点「打开」进询盘详情推进状态"
      >
        {/* 视图标签（原型 `.view-tabs`）：全部 / 待报价 / 待确认 / 已完成，带计数 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-5 pb-2.5">
          <div className="inline-flex flex-wrap overflow-hidden rounded-lg border border-border">
            {(['all', ...STAGES] as const).map((key) => {
              const label = key === 'all' ? '全部' : key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  aria-pressed={filter === key}
                  className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    filter === key
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                  <span className="ml-1 opacity-60">{counts[key] ?? 0}</span>
                </button>
              );
            })}
          </div>
          <span className="ml-auto text-[11px] text-muted-foreground">
            销售看售价与交期，采购看成本与供应商
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-[11px]"
            onClick={() => void load()}
          >
            {loading ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            刷新
          </Button>
        </div>

        {error && (
          <div role="alert" className="mx-5 mt-3 rounded-lg bg-error-bg px-3 py-2 text-xs text-error">
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 px-5 py-14 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在加载询盘…
          </div>
        ) : visible.length === 0 ? (
          <EmptyHint
            title={filter === 'all' ? '还没有询价协作' : `没有处于「${filter}」的协作单`}
            hint={
              filter === 'all'
                ? '销售在询盘列表新建需求后，这里会按询盘出现；采购方案功能待开发。'
                : '切换上方标签看其它阶段。'
            }
            action={
              filter === 'all' ? (
                <Button asChild size="sm" variant="outline">
                  <Link to="/orders/inquiries">去询盘列表</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead>
                <tr className="border-b border-border/70">
                  <th className={TH}>协作单</th>
                  <th className={TH}>客户</th>
                  <th className={TH}>需求</th>
                  <th className={`${TH} text-right`}>目标售价</th>
                  <th className={TH}>要求交期</th>
                  <th className={TH}>方案</th>
                  <th className={TH}>销售</th>
                  <th className={TH}>采购</th>
                  <th className={TH}>状态</th>
                  <th className={TH} />
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.no} className={TR}>
                    <td className={TD}>
                      <span className="font-medium tabular-nums">{r.no}</span>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {r.createdAt || '—'}
                      </div>
                    </td>
                    <td className={TD}>{r.customer}</td>
                    <td className={TD}>
                      <div className="text-[13px]">{r.product}</div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {[
                          r.qty ? `${r.qty}${r.unit ? ` ${r.unit}` : ''}` : null,
                          r.spec || null,
                          r.lineCount > 1 ? `${r.lineCount} 行明细` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>
                      {r.target == null ? (
                        <span className="text-muted-foreground">待确认</span>
                      ) : (
                        money(r.target, r.currency)
                      )}
                    </td>
                    {/* 询盘没有「要求交期」字段 —— 留 — 而不是拿 valid_until 冒充
                        （valid_until 是报价有效期，不是客户要求的到货日） */}
                    <td className={`${TD} text-muted-foreground`}>{r.delivery || '—'}</td>
                    <td className={TD}>
                      <span className="text-[11px] text-muted-foreground">待采购</span>
                    </td>
                    <td className={`${TD} text-[13px]`}>{r.sales || '—'}</td>
                    <td className={`${TD} text-muted-foreground`}>—</td>
                    <td className={TD}>
                      <span
                        className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          STATUS_CLS[r.status] ?? 'bg-secondary text-muted-foreground'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className={TD}>
                      <Button asChild size="sm" variant="outline" className="h-7 text-[11px]">
                        <Link to={`/orders/inquiries/${r.inquiryId}`}>打开</Link>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-5 py-2.5 text-[11px] text-muted-foreground">
          <span>
            {visible.length} 条协作单 · 当前范围 {rows.length} 条
            {unstageCount > 0 ? `（另有 ${unstageCount} 条已丢失，不进三档漏斗）` : ''}
          </span>
          <span>供应商与采购成本已隐藏</span>
        </div>
      </Panel>
    </div>
  );
}
