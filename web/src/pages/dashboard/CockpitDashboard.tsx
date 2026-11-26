/**
 * 经营看板 C 方案（T18）：全宽 + KPI 带 + dnd-kit 拖拽网格 + SSE 实时。
 *
 *   布局持久化：localStorage（即时）+ /api/business/cockpit/layout KV（跨设备）双写。
 *   10 卡片：cockpit/owner 4 KPI + funnel/orders/mail/automation/alerts/overview 6 主卡。
 *   自定义布局模式：进入后可拖拽/显隐/重置。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  rectSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Settings2, Eye, EyeOff, RotateCcw, X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/layout/PageShell';
import { Button } from '@/components/ui/button';
import { api } from '../../api/client';

// ── 布局模型 ─────────────────────────────────────────────────────────────────

export interface CardLayoutItem {
  key: string;
  visible: boolean;
  span: 3 | 4 | 6 | 12;
}

export interface CockpitLayout {
  cards: CardLayoutItem[];
}

/** 默认 10 卡（顺序即默认排布；span 按 12 列） */
export const DEFAULT_LAYOUT: CockpitLayout = {
  cards: [
    { key: 'funnel', visible: true, span: 4 },
    { key: 'receivable', visible: true, span: 4 },
    { key: 'ai-tasks', visible: true, span: 4 },
    { key: 'mail', visible: true, span: 6 },
    { key: 'alerts', visible: true, span: 6 },
    { key: 'orders-aging', visible: true, span: 6 },
    { key: 'automation', visible: true, span: 6 },
  ],
};

const LS_KEY = 'cockpit-layout';

/** 布局读取：localStorage 优先，服务端 KV 兜底合并（新增卡片补默认位） */
export function loadLayout(local: string | null, remote: CockpitLayout | null): CockpitLayout {
  let base: CockpitLayout | null = null;
  if (local) {
    try { base = JSON.parse(local) as CockpitLayout; } catch { /* 损坏忽略 */ }
  }
  if (!base && remote) base = remote;
  if (!base) return DEFAULT_LAYOUT;
  // 合并新增卡片（版本升级时）
  const known = new Set(base.cards.map((c) => c.key));
  for (const d of DEFAULT_LAYOUT.cards) {
    if (!known.has(d.key)) base.cards.push({ ...d });
  }
  base.cards = base.cards.filter((c) => DEFAULT_LAYOUT.cards.some((d) => d.key === c.key));
  return base;
}

/** KPI 计算口径（T18 测试直证用）：open_rate 类比率统一一位小数百分比 */
export function calcOpenRate(opened: number, sent: number): number {
  return sent > 0 ? Math.round((opened / sent) * 1000) / 10 : 0;
}

// ── 数据抓取 ─────────────────────────────────────────────────────────────────

interface CockpitData {
  funnel?: Record<string, unknown>;
  orders?: Record<string, unknown>;
  mail?: Record<string, unknown>;
  automation?: Record<string, unknown>;
  overview?: Record<string, unknown>;
  alerts?: Record<string, unknown>;
  owner?: Record<string, unknown>;
}

function useCockpitData(): { data: CockpitData | null; loading: boolean; lastUpdated: number | null; refresh: () => void } {
  const [data, setData] = useState<CockpitData | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const reloadTick = useRef(0);

  const refresh = useCallback(() => {
    reloadTick.current += 1;
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      setLoading(true);
      const keys: Array<keyof CockpitData> = ['funnel', 'orders', 'mail', 'automation', 'overview', 'alerts', 'owner'];
      const results = await Promise.all(
        keys.map((k) => api.get<Record<string, unknown>>(`/api/business/cockpit/${k}`).catch(() => null)),
      );
      if (!alive) return;
      const merged: CockpitData = {};
      keys.forEach((k, i) => { if (results[i]) merged[k] = results[i] as Record<string, unknown>; });
      setData(merged);
      setLastUpdated(Date.now());
      setLoading(false);
    })();
    return () => { alive = false; };
  }, [reloadTick.current]);

  return { data, loading, lastUpdated, refresh };
}

// ── SSE 实时（30s 聚合推送 + 断线降级 30s 轮询 + 不可见暂停） ─────────────────

function useCockpitStream(onMetrics: (data: Record<string, unknown>) => void): { live: boolean } {
  const [live, setLive] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let es: EventSource | null = null;
    let fallbackPoll: ReturnType<typeof setInterval> | null = null;
    let disposed = false;

    const startPolling = () => {
      if (fallbackPoll || disposed) return;
      fallbackPoll = setInterval(() => {
        if (document.visibilityState === 'visible') onMetrics({});
      }, 30_000);
    };

    const connect = () => {
      if (disposed) return;
      try {
        es = new EventSource('/api/business/cockpit/stream');
        es.addEventListener('metrics', (e) => {
          setLive(true);
          try { onMetrics(JSON.parse((e as MessageEvent).data)); } catch { /* 忽略坏帧 */ }
        });
        es.onopen = () => setLive(true);
        es.onerror = () => {
          setLive(false);
          es?.close();
          es = null;
          startPolling();
        };
      } catch {
        startPolling();
      }
    };

    connect();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        es?.close();
        es = null;
      } else if (!es && !disposed) {
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      es?.close();
      if (fallbackPoll) clearInterval(fallbackPoll);
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { live };
}

// ── 拖拽卡片壳 ───────────────────────────────────────────────────────────────

function SortableCard({
  id,
  span,
  title,
  customizing,
  onHide,
  children,
}: {
  id: string;
  span: number;
  title: string;
  customizing: boolean;
  onHide?: () => void;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    gridColumn: `span ${span} / span ${span}`,
    opacity: isDragging ? 0.6 : 1,
    zIndex: isDragging ? 20 : undefined,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="rounded-2xl border border-[#e4dacc] bg-white p-4 shadow-[0_1px_2px_rgba(60,45,30,0.04)] dark:border-border dark:bg-card motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-500"
    >
      <div className="mb-3 flex items-center gap-2">
        {customizing && (
          <button
            type="button"
            className="cursor-grab text-muted-foreground hover:text-foreground"
            aria-label={`拖拽排序：${title}`}
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-4" />
          </button>
        )}
        <h3 className="flex-1 text-sm font-semibold text-foreground">{title}</h3>
        {customizing && onHide && (
          <button type="button" onClick={onHide} className="text-muted-foreground hover:text-destructive" aria-label={`隐藏：${title}`}>
            <EyeOff className="size-4" />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

// ── 主组件 ───────────────────────────────────────────────────────────────────

export default function CockpitDashboard() {
  const { data, loading, lastUpdated } = useCockpitData();
  const { live } = useCockpitStream(() => undefined);
  const [layout, setLayout] = useState<CockpitLayout>(DEFAULT_LAYOUT);
  const [customizing, setCustomizing] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // 布局加载：localStorage → 服务端 KV 兜底
  useEffect(() => {
    void (async () => {
      let remote: CockpitLayout | null = null;
      try {
        const res = await api.get<{ layout: CockpitLayout | null }>('/api/business/cockpit/layout');
        remote = res.layout;
      } catch { /* 离线容错 */ }
      setLayout(loadLayout(localStorage.getItem(LS_KEY), remote));
      setHydrated(true);
    })();
  }, []);

  // 布局双写：localStorage 即时 + 服务端 KV
  const persist = useCallback((next: CockpitLayout) => {
    setLayout(next);
    try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch { /* 隐私模式 */ }
    void api.put('/api/business/cockpit/layout', { layout: next }).catch(() => undefined);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = layout.cards.findIndex((c) => c.key === active.id);
    const newIndex = layout.cards.findIndex((c) => c.key === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    persist({ cards: arrayMove(layout.cards, oldIndex, newIndex) });
  };

  const visibleCards = useMemo(() => layout.cards.filter((c) => c.visible), [layout]);

  const secondsAgo = lastUpdated ? Math.max(0, Math.round((Date.now() - lastUpdated) / 1000)) : null;

  return (
    <PageShell title="经营看板" maxWidth="full" subtitle="多平台业务驾驶舱 · 实时聚合">
      {/* 顶栏：数据时效 + 自定义布局开关 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
          <span className={`inline-block size-1.5 rounded-full ${live ? 'animate-pulse bg-emerald-500' : 'bg-slate-400'}`} />
          {live ? '实时' : secondsAgo !== null ? `最后更新 ${secondsAgo} 秒前` : '加载中…'}
        </span>
        <div className="ml-auto flex gap-2">
          {customizing ? (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => { persist(DEFAULT_LAYOUT); toast.success('已重置默认布局'); }}
              >
                <RotateCcw className="mr-1 size-3.5" /> 重置默认
              </Button>
              <Button size="sm" onClick={() => { setCustomizing(false); toast.success('布局已保存'); }}>
                <X className="mr-1 size-3.5" /> 完成自定义
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setCustomizing(true)}>
              <Settings2 className="mr-1 size-3.5" /> 自定义布局
            </Button>
          )}
        </div>
      </div>

      {/* KPI 带（owner 数据 4 卡；占位由 cockpit/owner 渲染） */}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {kpiCards(data?.owner).map(({ label, value, hint }) => (
          <div key={label} className="rounded-2xl border border-[#e4dacc] bg-white p-4 dark:border-border dark:bg-card">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-2xl font-bold text-foreground">
              {loading ? <Loader2 className="size-5 animate-spin text-muted-foreground" /> : value}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p>
          </div>
        ))}
        {/* 【T19⑤】GLM 配额卡（最紧急窗口百分比；点击跳积分中心） */}
        <button
          type="button"
          onClick={() => { window.location.hash = ''; window.location.href = '/credits'; }}
          className="rounded-2xl border border-[#e4dacc] bg-white p-4 text-left transition-colors hover:bg-muted/40 dark:border-border dark:bg-card"
        >
          <p className="text-xs text-muted-foreground">GLM 配额</p>
          <div className="mt-1 text-sm font-semibold text-foreground"><QuotaMini /></div>
        </button>
      </div>

      {/* 拖拽网格（12 列） */}
      {hydrated && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={visibleCards.map((c) => c.key)} strategy={rectSortingStrategy}>
            <div className="grid grid-cols-12 gap-4">
              {visibleCards.map((card) => (
                <SortableCard
                  key={card.key}
                  id={card.key}
                  span={card.span}
                  title={CARD_TITLES[card.key] ?? card.key}
                  customizing={customizing}
                  onHide={() => persist({ cards: layout.cards.map((c) => (c.key === card.key ? { ...c, visible: false } : c)) })}
                >
                  <CardBody cardKey={card.key} data={data} />
                </SortableCard>
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {/* 自定义模式：隐藏卡片恢复区 */}
      {customizing && layout.cards.some((c) => !c.visible) && (
        <div className="mt-4 rounded-xl border border-dashed border-border p-3">
          <p className="mb-2 text-xs text-muted-foreground">已隐藏卡片（点击恢复）：</p>
          <div className="flex flex-wrap gap-2">
            {layout.cards.filter((c) => !c.visible).map((c) => (
              <Button
                key={c.key}
                size="sm"
                variant="outline"
                onClick={() => persist({ cards: layout.cards.map((x) => (x.key === c.key ? { ...x, visible: true } : x)) })}
              >
                <Eye className="mr-1 size-3.5" /> {CARD_TITLES[c.key] ?? c.key}
              </Button>
            ))}
          </div>
        </div>
      )}
    </PageShell>
  );
}

const CARD_TITLES: Record<string, string> = {
  funnel: '外贸漏斗',
  receivable: '应收账龄',
  // 🔴 2026-11-25（docs/170）：这张卡渲染的是 /cockpit/overview 的 cards（客户/询盘/
  //   订单/回款/邮件/自动化/待办），原标题「AI 任务统计（7 日）」与内容不符 ——
  //   会让人以为询盘 0 是「AI 任务数」，实际是询盘数。标题按内容改正。
  'ai-tasks': '核心指标',
  mail: '邮件营销',
  alerts: '预警提醒',
  'orders-aging': '执行中订单/延误',
  automation: '自动化执行统计',
};

/** 金额格式化（多币种不合并，按币种各显示一条） */
function fmtMoney(amount: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(amount);
}

/** 空态 */
function Empty({ text = '暂无数据' }: { text?: string }) {
  return <p className="py-6 text-center text-xs text-muted-foreground">{text}</p>;
}

/** 卡片小标题 */
function SubTitle({ children }: { children: React.ReactNode }) {
  return <p className="mb-1 mt-2 text-[10.5px] font-medium text-muted-foreground first:mt-0">{children}</p>;
}

/** 进度条（漏斗/状态分布共用） */
function Bar({ ratio, tone = '#93622d' }: { ratio: number; tone?: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.max(2, Math.round(ratio * 100))}%`, background: tone }}
      />
    </div>
  );
}

/**
 * 卡片内容渲染。
 *
 * 之前的实现是「把 payload 的 key/value 逐条列出来」的占位版——所以页面上能看到
 * `by_status`、`drill_down`、`[{"stage":...}]` 这种原始数据。2026-10-25 按各卡真实
 * 结构（GET /api/business/cockpit/:key）逐个补成可读视图。
 */
function CardBody({ cardKey, data }: { cardKey: string; data: CockpitData | null }) {
  const source = CARD_SOURCE[cardKey] ?? '';
  const payload = data?.[source as keyof CockpitData] as Record<string, unknown> | undefined;
  if (!payload) return <Empty />;

  // ── 外贸漏斗 ──
  if (cardKey === 'funnel') {
    const stages = (payload.stages ?? []) as Array<{ stage: string; count: number; drill_down?: string }>;
    if (!stages.length) return <Empty />;
    const max = Math.max(1, ...stages.map((x) => x.count));
    return (
      <div className="space-y-2">
        {stages.map((st) => (
          <a
            key={st.stage}
            href={st.drill_down ?? '#'}
            className="block rounded-md px-1 py-0.5 transition-colors hover:bg-muted/60"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{st.stage}</span>
              <span className="font-semibold text-foreground">{st.count}</span>
            </div>
            <div className="mt-1">
              <Bar ratio={st.count / max} />
            </div>
          </a>
        ))}
      </div>
    );
  }

  // ── 应收账龄（逾期应收明细）──
  if (cardKey === 'receivable') {
    const rows = (payload.overdue_receivables ?? []) as Array<{
      order_no?: string;
      /** docs/170：应收明细已改发票源，主键显示发票号 */
      invoice_no?: string;
      partner_name?: string;
      amount?: number;
      currency?: string;
      due_date?: string;
    }>;
    if (!rows.length) return <Empty text="没有逾期应收" />;
    const today = Date.now();
    return (
      <div className="space-y-1.5">
        {rows.slice(0, 6).map((r, i) => {
          const overdueDays = r.due_date
            ? Math.max(0, Math.floor((today - new Date(r.due_date).getTime()) / 86400000))
            : 0;
          return (
            <div key={`${r.invoice_no ?? r.order_no ?? i}`} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate text-muted-foreground" title={r.partner_name ?? ''}>
                {r.invoice_no ?? r.order_no ?? '—'}
              </span>
              <span className="shrink-0 font-medium text-foreground">
                {r.currency ?? ''} {fmtMoney(Number(r.amount ?? 0))}
              </span>
              <span className="shrink-0 rounded bg-red-50 px-1 text-[10px] text-red-600 dark:bg-red-950/40 dark:text-red-400">
                逾期 {overdueDays} 天
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  // ── AI 任务统计 / 核心指标 ──
  if (cardKey === 'ai-tasks') {
    const cards = (payload.cards ?? []) as Array<{
      key?: string;
      label: string;
      value: number;
      drill_down?: string;
    }>;
    if (!cards.length) return <Empty />;
    return (
      <div className="grid grid-cols-2 gap-2">
        {cards.slice(0, 8).map((c) => (
          <a
            key={c.key ?? c.label}
            href={c.drill_down ?? '#'}
            className="rounded-lg border border-border/60 px-2 py-1.5 transition-colors hover:bg-muted/50"
          >
            <p className="truncate text-[10.5px] text-muted-foreground">{c.label}</p>
            <p className="text-lg font-bold leading-6 text-foreground">{c.value}</p>
          </a>
        ))}
      </div>
    );
  }

  // ── 邮件营销 ──
  if (cardKey === 'mail') {
    const campaigns = (payload.top_campaigns ?? []) as Array<{
      name: string;
      status: string;
      total_recipients: number;
      sent_count: number;
      failed_count: number;
    }>;
    const opens = Number(payload.opens ?? 0);
    const clicks = Number(payload.clicks ?? 0);
    const tracking = Boolean(payload.tracking_base_url_set);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">近 7 日打开 / 点击</span>
          <span className="font-medium text-foreground">
            {opens} / {clicks}
          </span>
        </div>
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">打开追踪</span>
          <span className={tracking ? 'text-emerald-600' : 'text-amber-600'}>
            {tracking ? '已启用' : '未配置'}
          </span>
        </div>
        {campaigns.length === 0 ? (
          <Empty text="还没有邮件活动" />
        ) : (
          <>
            <SubTitle>最近活动</SubTitle>
            {campaigns.slice(0, 3).map((c) => (
              <div key={c.name} className="text-xs">
                <p className="truncate text-foreground" title={c.name}>
                  {c.name}
                </p>
                <p className="text-[10.5px] text-muted-foreground">
                  {c.status} · 收件人 {c.total_recipients} · 已发 {c.sent_count}
                  {c.failed_count > 0 ? ` · 失败 ${c.failed_count}` : ''}
                </p>
              </div>
            ))}
          </>
        )}
      </div>
    );
  }

  // ── 预警提醒 ──
  if (cardKey === 'alerts') {
    const groups: Array<[string, number]> = [
      ['跟进逾期', ((payload.due_followups ?? []) as unknown[]).length],
      ['报价将过期', ((payload.expiring_quotations ?? []) as unknown[]).length],
      ['订单延误', ((payload.delayed_orders ?? []) as unknown[]).length],
      ['应收逾期', ((payload.overdue_receivables ?? []) as unknown[]).length],
      ['任务逾期', ((payload.overdue_follow_up_tasks ?? []) as unknown[]).length],
      ['自动化失败', ((payload.failed_automation_runs ?? []) as unknown[]).length],
    ];
    const total = groups.reduce((sum, [, n]) => sum + n, 0);
    return (
      <div className="space-y-1.5">
        {total === 0 ? <Empty text="没有需要处理的预警" /> : null}
        {groups
          .filter(([, n]) => n > 0)
          .map(([label, n]) => (
            <div key={label} className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{label}</span>
              <span className="rounded bg-amber-50 px-1.5 text-[11px] font-semibold text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">
                {n}
              </span>
            </div>
          ))}
      </div>
    );
  }

  // ── 执行中订单 / 延误 ──
  if (cardKey === 'orders-aging') {
    const byStatus = (payload.by_status ?? []) as Array<{
      status: string;
      currency: string;
      n: number;
      amount: number;
    }>;
    const delayed = (payload.delayed_orders ?? []) as Array<{ order_no?: string; status?: string }>;
    if (!byStatus.length && !delayed.length) return <Empty />;
    // 同一状态可能多币种，按状态聚合笔数、金额分币种列出
    const merged = new Map<string, { n: number; money: Map<string, number> }>();
    for (const row of byStatus) {
      const cur = merged.get(row.status) ?? { n: 0, money: new Map<string, number>() };
      cur.n += row.n;
      cur.money.set(row.currency, (cur.money.get(row.currency) ?? 0) + row.amount);
      merged.set(row.status, cur);
    }
    return (
      <div className="space-y-1.5">
        {[...merged.entries()].map(([status, v]) => (
          <div key={status} className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-muted-foreground">
              {status} <span className="text-foreground/70">{v.n} 单</span>
            </span>
            <span className="shrink-0 font-medium text-foreground">
              {[...v.money.entries()].map(([cur, amt]) => `${cur} ${fmtMoney(amt)}`).join(' · ')}
            </span>
          </div>
        ))}
        {delayed.length > 0 && (
          <>
            <SubTitle>已延误</SubTitle>
            {delayed.slice(0, 3).map((d, i) => (
              <div key={d.order_no ?? i} className="flex items-center justify-between text-xs">
                <span className="truncate text-muted-foreground">{d.order_no ?? '—'}</span>
                <span className="shrink-0 rounded bg-red-50 px-1 text-[10px] text-red-600 dark:bg-red-950/40 dark:text-red-400">
                  {d.status ?? '延误'}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
    );
  }

  // ── 自动化执行统计 ──
  if (cardKey === 'automation') {
    const byStatus = (payload.by_status ?? []) as Array<{ status?: string; n?: number }>;
    const runs = (payload.recent_runs ?? []) as unknown[];
    if (!byStatus.length && !runs.length) return <Empty text="还没有自动化运行记录" />;
    return (
      <div className="space-y-1.5">
        {byStatus.map((r, i) => (
          <div key={r.status ?? i} className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">{r.status ?? '—'}</span>
            <span className="font-medium text-foreground">{r.n ?? 0}</span>
          </div>
        ))}
        {runs.length > 0 && <p className="text-[11px] text-muted-foreground">最近运行 {runs.length} 次</p>}
      </div>
    );
  }

  return <Empty />;
}

/** KPI 带取值：按 cockpit/owner 的真实嵌套结构（today/money/delivery） */
function kpiCards(owner: Record<string, unknown> | undefined): Array<{
  label: string;
  value: string;
  hint: string;
}> {
  const today = (owner?.today ?? {}) as Record<string, number>;
  const money = (owner?.money ?? {}) as Record<string, Array<{ currency: string; n: number; amount: number }>>;
  const delivery = (owner?.delivery ?? {}) as Record<string, number>;

  const receivables = money.receivable_all ?? [];
  const receivableCount = receivables.reduce((sum, r) => sum + (r.n ?? 0), 0);
  const receivableAmount = receivables
    .map((r) => `${r.currency} ${fmtMoney(r.amount ?? 0)}`)
    .join(' · ');

  const pending = (today.campaigns_pending_approval ?? 0) + (today.grants_pending_approval ?? 0);

  return [
    {
      label: '今日待跟进',
      value: String(today.followups_due_today ?? 0),
      hint: `逾期 ${today.followups_overdue ?? 0}`,
    },
    {
      label: '待收款',
      value: String(receivableCount),
      hint: receivableAmount || '无未收款项',
    },
    {
      label: '执行中订单',
      value: String(delivery.orders_open ?? 0),
      hint: `延误 ${delivery.orders_delayed ?? 0}`,
    },
    {
      label: '待审批',
      value: String(pending),
      hint: `报价将过期 ${today.quotations_expiring_3d ?? 0}`,
    },
  ];
}

const CARD_SOURCE: Record<string, string> = {
  funnel: 'funnel',
  receivable: 'orders',
  'ai-tasks': 'overview',
  mail: 'mail',
  alerts: 'alerts',
  'orders-aging': 'orders',
  automation: 'automation',
};

/** KPI 带内的 GLM 配额迷你卡：最紧急窗口百分比 + 色点（403/未配置 显示 —） */
function QuotaMini() {
  const [state, setState] = useState<string>('—');
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/credits/quota-status', { headers: { accept: 'application/json' } });
        if (!res.ok) return;
        const body = (await res.json()) as { configured?: boolean; quota?: { fiveHour?: { percent?: number }; weekly?: { percent?: number } } | null };
        if (!body.configured) { setState('未配置'); return; }
        const h = body.quota?.fiveHour?.percent ?? 0;
        const w = body.quota?.weekly?.percent ?? 0;
        const urgent = Math.max(h, w);
        setState(`${urgent}%${urgent >= 90 ? ' 🔴' : urgent >= 80 ? ' 🟡' : ''}`);
      } catch { /* 静默 */ }
    })();
  }, []);
  return <span>{state}</span>;
}
