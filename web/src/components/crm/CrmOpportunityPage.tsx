/**
 * 商机管道 `/crm/opportunities`（docs/137 第三轮，对齐原型 oppPage）
 *
 * 原型：4 张 KPI（管道总金额 / 加权金额 / 本月预计成交 / 平均成交周期）
 *      + 看板 / 列表切换 + 筛选 + 可拖拽的阶段看板。
 *
 * 🔴 数据源必须与「客户列表」同源（Odoo 客户 + `crm.stage` 阶段表）。
 *    旧实现读 `/api/business/pipeline`（本机 SQLite 的 `crm_customers`），
 *    而客户列表早已切到 Odoo —— 两边不同源时看板会「明明有客户却一列空」。
 *    因此这里直接按 `customers` + `odooStages` 分列，拖拽写 `stage_id` 到客户阶段接口
 *    （实测：PATCH `/api/business/crm/customers/:id/stage` + `{ stage_id }` 会真实写 Odoo 阶段）。
 *
 * 金额：库里有客户 `budget_estimate`（预算区间），按「预算中值 × 成交概率」得到加权预估。
 * 原型的「本月预计成交 / 平均成交周期」没有对应数据源 → 换成真实的「停滞预警 / 高意向商机」。
 */
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CalendarClock, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/api/client';
import type { CrmCustomer, OdooStage } from '@/stores/business';
import { useCrmTopbarStore } from '@/stores/crm-topbar';
import { odooStageLabel } from '@/components/NeoCustomerTable';
import { Button } from '@/components/ui/button';
import { parseBudgetWan } from '@/utils/finance';
import { EmptyHint, PageBody, Panel, TABLE, TD, TH, TR } from './crm-ui';

/** 停滞口径与后端管道一致：14 天无动作 */
const STAGNANT_DAYS = 14;

export interface CrmOpportunityPageProps {
  customers: CrmCustomer[];
  stages: OdooStage[];
  /** 客户数据重载（拖拽改阶段后刷新） */
  onReload: () => void;
  onOpen: (c: CrmCustomer) => void;
  onNew: () => void;
}

function fmtWanShort(n: number) {
  if (n <= 0) return '—';
  if (n >= 10000) return `¥${(n / 10000).toFixed(2)}亿`;
  return `¥${Math.round(n).toLocaleString('zh-CN')}万`;
}

const isPrivate = (c: CrmCustomer) => (c.pool || 'private') !== 'public';

export function CrmOpportunityPage({ customers, stages, onReload, onOpen, onNew }: CrmOpportunityPageProps) {
  const search = useCrmTopbarStore((s) => s.search);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [stageFilter, setStageFilter] = useState('all');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [dragId, setDragId] = useState('');
  const [dragOver, setDragOver] = useState('');
  const [busy, setBusy] = useState(false);

  const active = useMemo(() => customers.filter((c) => isPrivate(c) && !c.deleted_at), [customers]);

  const columns = useMemo(
    () => stages.map((s) => ({ id: s.id, label: s.label, isWon: s.is_won })),
    [stages],
  );

  const cardWan = (c: CrmCustomer) =>
    parseBudgetWan(c.budget_estimate) * ((c.deal_probability ?? 0) / 100);

  const totalWan = active.reduce((s, c) => s + cardWan(c), 0);
  const highIntent = active.filter((c) => c.intent_level === '高').length;
  const stagnant = useMemo(() => {
    const cutoff = Date.now() - STAGNANT_DAYS * 86_400_000;
    return active.filter((c) => {
      const at = new Date(c.updated_at || 0).getTime();
      return Number.isFinite(at) && at <= cutoff;
    }).length;
  }, [active]);

  /** 负责人下拉只列真实存在的负责人 */
  const owners = useMemo(
    () => Array.from(new Set(active.map((c) => c.owner_name).filter(Boolean) as string[])).sort(),
    [active],
  );

  const q = search.trim().toLowerCase();
  const matches = (c: CrmCustomer) => {
    if (stageFilter !== 'all' && odooStageLabel(c) !== stageFilter) return false;
    if (ownerFilter !== 'all' && (c.owner_name || '') !== ownerFilter) return false;
    if (!q) return true;
    return [c.name, c.region, c.intent_product, c.contact_name, c.owner_name]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  };

  const filtered = active.filter(matches);

  /** 拖拽换阶段：pipeline 的 stage_id 由 Odoo 阶段表给，写回也是真实的 stage_id */
  const handleDrop = async (col: { id: number; label: string }) => {
    const id = dragId;
    setDragId('');
    setDragOver('');
    if (!id || busy) return;
    const card = active.find((c) => c.id === id);
    if (!card || card.odoo_stage_id === col.id) return;
    setBusy(true);
    try {
      await api.patch(`/api/business/crm/customers/${id}/stage`, { stage_id: col.id });
      toast.success(`「${card.name}」已进入「${col.label}」`);
      onReload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '阶段更新失败，请重试');
    }
    setBusy(false);
  };

  // 阶段表偶发晚到：先到就重排一次，避免看板长时间空白
  useEffect(() => {
    if (!columns.length && customers.length) onReload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns.length]);

  return (
    <PageBody>
      {/* KPI 横带 */}
      <section aria-label="商机管道指标">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4">
          <div className="bg-card px-4 py-4">
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <ArrowRight className="size-4" aria-hidden />
              活跃商机
            </span>
            <span className="mt-1 block text-xl font-semibold tabular-nums text-foreground">
              {active.length}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">私海客户全部计入管道</span>
          </div>
          <div className="bg-card px-4 py-4">
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <CalendarClock className="size-4" aria-hidden />
              加权预估金额
            </span>
            <span className="mt-1 block text-xl font-semibold tabular-nums text-foreground">
              {fmtWanShort(totalWan)}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">预算中值 × 成交概率</span>
          </div>
          <div className="bg-card px-4 py-4">
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <AlertTriangle className="size-4" aria-hidden />
              停滞预警
            </span>
            <span
              className={[
                'mt-1 block text-xl font-semibold tabular-nums',
                stagnant > 0 ? 'text-destructive' : 'text-foreground',
              ].join(' ')}
            >
              {stagnant}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              超过 {STAGNANT_DAYS} 天无动作
            </span>
          </div>
          <div className="bg-card px-4 py-4">
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <ArrowRight className="size-4" aria-hidden />
              高意向商机
            </span>
            <span className="mt-1 block text-xl font-semibold tabular-nums text-foreground">
              {highIntent}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">意向等级为「高」</span>
          </div>
        </div>
      </section>

      <Panel
        title="商机管道"
        subtitle="拖拽卡片换阶段，直接写回客户阶段并记录流转历史"
        action={
          <Button variant="ghost" size="sm" className="h-8 gap-1.5" onClick={onReload} disabled={busy}>
            <RefreshCw className="size-3.5" />
            刷新
          </Button>
        }
      >
        {/* 视图切换 + 筛选 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setView('board')}
              className={[
                'flex h-8 items-center rounded-md px-3 text-[13px] transition-colors',
                view === 'board'
                  ? 'bg-accent font-semibold text-accent-foreground'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              ].join(' ')}
            >
              看板
            </button>
            <button
              type="button"
              onClick={() => setView('list')}
              className={[
                'flex h-8 items-center gap-1 rounded-md px-3 text-[13px] transition-colors',
                view === 'list'
                  ? 'bg-accent font-semibold text-accent-foreground'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              ].join(' ')}
            >
              列表
              <span className="rounded-full bg-background/60 px-1.5 text-xs tabular-nums">
                {filtered.length}
              </span>
            </button>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="opp-stage">阶段</label>
            <select
              id="opp-stage"
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
            >
              <option value="all">全部阶段</option>
              {columns.map((s) => (
                <option key={s.id} value={s.label}>{s.label}</option>
              ))}
            </select>
            <label className="sr-only" htmlFor="opp-owner">负责人</label>
            <select
              id="opp-owner"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
            >
              <option value="all">全部负责人</option>
              {owners.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
            <Button
              variant="ghost"
              size="sm"
              className="h-8"
              onClick={() => {
                setStageFilter('all');
                setOwnerFilter('all');
                useCrmTopbarStore.getState().setSearch('');
              }}
            >
              重置
            </Button>
          </div>
        </div>

        {view === 'board' ? (
          <div className="flex gap-3 overflow-x-auto px-5 py-4">
            {columns.map((col) => {
              const items = filtered.filter((c) => odooStageLabel(c) === col.label);
              const sum = items.reduce((s, c) => s + cardWan(c), 0);
              const isOver = dragOver === col.label;
              return (
                <div
                  key={col.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(col.label);
                  }}
                  onDragLeave={() => setDragOver('')}
                  onDrop={() => void handleDrop(col)}
                  className={[
                    'flex w-56 shrink-0 flex-col rounded-lg border p-2 transition-colors',
                    isOver ? 'border-ring bg-secondary' : 'border-border bg-background',
                  ].join(' ')}
                >
                  <div className="flex items-center gap-1.5 px-1 pb-2">
                    <span className="size-1.5 rounded-full bg-foreground/40" aria-hidden />
                    <span className="truncate text-[13px] font-semibold text-foreground">
                      {col.label}
                    </span>
                    <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                      {items.length} · {fmtWanShort(sum)}
                    </span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {items.map((card) => {
                      const stale =
                        new Date(card.updated_at || 0).getTime() <=
                        Date.now() - STAGNANT_DAYS * 86_400_000;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          draggable
                          disabled={busy}
                          onDragStart={() => setDragId(card.id)}
                          onDragEnd={() => {
                            setDragId('');
                            setDragOver('');
                          }}
                          onClick={() => onOpen(card)}
                          className={[
                            'cursor-grab rounded-md border bg-card p-2.5 text-left transition-colors active:cursor-grabbing disabled:opacity-60',
                            dragId === card.id
                              ? 'border-ring opacity-50'
                              : stale
                                ? 'border-destructive/40 hover:border-ring'
                                : 'border-border hover:border-ring',
                          ].join(' ')}
                          title={stale ? `超过 ${STAGNANT_DAYS} 天无动作，拖拽可换阶段` : '拖拽换阶段，点击查看客户 360'}
                        >
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {card.name}
                            </span>
                            {stale && <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />}
                          </span>
                          <span className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span className="truncate">{card.owner_name || card.region || '—'}</span>
                            <span className="shrink-0 tabular-nums">{card.deal_probability ?? '—'}%</span>
                          </span>
                          <span className="mt-0.5 flex items-center justify-between gap-2 text-xs">
                            <span className="truncate text-muted-foreground">
                              {card.intent_product || card.contact_name || card.industry || '—'}
                            </span>
                            <span className="shrink-0 font-medium tabular-nums text-foreground">
                              {fmtWanShort(cardWan(card))}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                    {items.length === 0 && (
                      <div className="rounded-md border border-dashed border-border px-2 py-4 text-center text-xs text-muted-foreground">
                        拖拽客户到此阶段
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={onNew}
                      className="flex h-8 items-center justify-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                    >
                      <Plus className="size-3.5" />
                      添加商机
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead className="bg-secondary">
                <tr>
                  <th className={TH}>商机 / 客户</th>
                  <th className={TH}>阶段</th>
                  <th className={TH}>预算</th>
                  <th className={TH}>加权预估</th>
                  <th className={TH}>成交概率</th>
                  <th className={TH}>负责人</th>
                  <th className={TH}>最近更新</th>
                  <th className={`${TH} text-right`}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <EmptyHint
                        title={active.length === 0 ? '管道里还没有客户' : '没有匹配的商机'}
                        hint={
                          active.length === 0
                            ? '客户从公海被认领、或新建客户后，就会出现在对应阶段列。'
                            : '调整阶段或负责人筛选，或清空顶栏搜索。'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  filtered.map((card) => (
                    <tr
                      key={card.id}
                      className={`${TR} cursor-pointer`}
                      onClick={() => onOpen(card)}
                    >
                      <td className={TD}>
                        <span className="block max-w-[220px] truncate font-medium text-foreground">
                          {card.name}
                        </span>
                        <span className="mt-0.5 block max-w-[220px] truncate text-xs text-muted-foreground">
                          {card.id} · {card.region || '地区未填'}
                        </span>
                      </td>
                      <td className={TD}>
                        <span className="inline-flex rounded-full bg-secondary px-2 py-0.5 text-xs text-foreground">
                          {odooStageLabel(card)}
                        </span>
                      </td>
                      <td className={TD}>{card.budget_estimate || '—'}</td>
                      <td className={`${TD} tabular-nums`}>{fmtWanShort(cardWan(card))}</td>
                      <td className={`${TD} tabular-nums`}>{card.deal_probability ?? '—'}%</td>
                      <td className={TD}>
                        <span className="block max-w-[100px] truncate">
                          {card.owner_name || '未分配'}
                        </span>
                      </td>
                      <td className={TD}>
                        <span className="text-muted-foreground">
                          {(card.updated_at || '').slice(0, 10) || '—'}
                        </span>
                      </td>
                      <td className={`${TD} text-right`}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpen(card);
                          }}
                        >
                          打开
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 text-xs text-muted-foreground">
          <span>
            共 {active.length} 个商机 · 当前显示 {filtered.length} 个
          </span>
          <span>金额口径：客户预算中值 × 成交概率；看板与列表同源（Odoo 客户阶段）</span>
        </div>
      </Panel>
    </PageBody>
  );
}
