/**
 * 客户公海 `/crm/pool`（docs/137 第三轮，对齐原型 publicPoolPage）
 *
 * 原型：4 张 KPI（可认领 / 本周已认领 / 即将回收 / 我的持有）+ 公海策略与持有量
 *      + 公海客户表（认领）+ 即将回收 / 自动回收记录两栏。
 *
 * 数据来源：`/api/business/pool/strategy`（真实策略与回收倒计时）+ 客户列表里的公海客户。
 * 原型「本周已认领」现有接口没有对应统计 → 不展示（不编数字）；
 * 原型「匹配度 %」也没有数据源 → 换成真实可得的「意向 / 成交概率」。
 */
import { useMemo, useState } from 'react';
import { Anchor, ArrowRight, Clock, ShieldCheck, TriangleAlert, Users } from 'lucide-react';
import type { CrmCustomer } from '@/stores/business';
import { Button } from '@/components/ui/button';
import { EmptyHint, PageBody, Panel, TABLE, TD, TH, TR } from './crm-ui';

interface RecycleRow {
  id: string;
  name: string;
  lifecycle_stage: string | null;
  owner_name: string | null;
  expected_recycle_at: string;
}

export interface PoolStrategyView {
  policy: {
    recycle_days: number;
    protection_days: number;
    max_holdings: number;
    claim_cooldown_days: number;
    auto_recycle_enabled: number;
  };
  holdings: number;
  pool_total: number;
  upcoming: RecycleRow[];
  overdue: RecycleRow[];
  auto_recycle_enabled: boolean;
}

export interface CrmPoolPageProps {
  customers: CrmCustomer[];
  loading: boolean;
  strategy: PoolStrategyView | null;
  myId?: string;
  onOpen: (c: CrmCustomer) => void;
  onClaim: (c: CrmCustomer) => void;
}

const poolOf = (c: CrmCustomer) => (c.pool || 'private') === 'public';

function daysLeft(iso: string) {
  const ms = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(ms)) return null;
  return Math.ceil(ms / 86_400_000);
}

function KpiCell({
  icon: Icon,
  label,
  value,
  meta,
  danger,
}: {
  icon: typeof Users;
  label: string;
  value: string;
  meta: string;
  danger?: boolean;
}) {
  return (
    <div className="bg-card px-4 py-4">
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Icon className="size-4 shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
      </span>
      <span
        className={[
          'mt-1 block text-xl font-semibold tabular-nums',
          danger ? 'text-destructive' : 'text-foreground',
        ].join(' ')}
      >
        {value}
      </span>
      <span className="mt-1 block truncate text-xs text-muted-foreground">{meta}</span>
    </div>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm font-medium tabular-nums text-foreground">{value}</p>
    </div>
  );
}

export function CrmPoolPage({ customers, loading, strategy, myId, onOpen, onClaim }: CrmPoolPageProps) {
  const [industry, setIndustry] = useState('all');
  const [source, setSource] = useState('all');

  const pool = useMemo(() => customers.filter(poolOf), [customers]);

  const industries = useMemo(
    () => Array.from(new Set(pool.map((c) => c.industry).filter(Boolean))).sort(),
    [pool],
  );
  const sources = useMemo(
    () => Array.from(new Set(pool.map((c) => c.source).filter(Boolean))).sort(),
    [pool],
  );

  const rows = useMemo(
    () =>
      pool.filter((c) => {
        if (industry !== 'all' && c.industry !== industry) return false;
        if (source !== 'all' && c.source !== source) return false;
        return true;
      }),
    [pool, industry, source],
  );

  const highIntent = pool.filter((c) => c.intent_level === '高').length;
  const policy = strategy?.policy;
  const maxHold = policy?.max_holdings ?? 0;
  const holdings = strategy?.holdings ?? customers.filter((c) => !poolOf(c) && c.owner_user_id === myId).length;
  const soon = strategy?.upcoming ?? [];
  const overdue = strategy?.overdue ?? [];

  return (
    <PageBody>
      {/* KPI：横带 + 1px 竖分隔（§8.1），不用卡片 */}
      <section aria-label="客户公海指标">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4">
          <KpiCell
            icon={Users}
            label="可认领客户"
            value={String(pool.length)}
            meta={`其中 ${highIntent} 位高意向`}
          />
          <KpiCell
            icon={Clock}
            label="即将回收"
            value={String(soon.length)}
            meta="7 天内到期（团队私海）"
            danger={soon.length > 0}
          />
          <KpiCell
            icon={ShieldCheck}
            label="我的持有"
            value={maxHold ? `${holdings} / ${maxHold}` : String(holdings)}
            meta={overdue.length ? `${overdue.length} 位已到期待回收` : '未超过持有上限'}
            danger={overdue.length > 0}
          />
          <KpiCell
            icon={Anchor}
            label="公海总数"
            value={String(strategy?.pool_total ?? pool.length)}
            meta="全员可认领"
          />
        </div>
      </section>

      {/* 公海策略与持有量：顶栏「公海规则」滚到这里 */}
      <Panel
        id="crm-pool-policy"
        title="公海策略与持有量"
        subtitle="自动回收、保护期与冷却规则（来自真实策略配置）"
        action={
          policy ? (
            <span
              className={[
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs',
                strategy?.auto_recycle_enabled
                  ? 'bg-secondary text-foreground'
                  : 'bg-secondary text-muted-foreground',
              ].join(' ')}
            >
              {strategy?.auto_recycle_enabled ? '自动回收已开启' : '自动回收已关闭'}
            </span>
          ) : null
        }
      >
        {!policy ? (
          <EmptyHint title={loading ? '正在读取公海策略…' : '未取到公海策略'} hint="刷新后重试；策略由后端的公海规则配置提供。" />
        ) : (
          <div className="grid grid-cols-2 gap-px bg-border md:grid-cols-3 xl:grid-cols-6">
            <InfoItem label="自动回收阈值" value={`${policy.recycle_days} 天未跟进`} />
            <InfoItem label="认领保护期" value={`${policy.protection_days} 天`} />
            <InfoItem label="单人持有上限" value={`${policy.max_holdings} 位`} />
            <InfoItem label="释放冷却" value={`${policy.claim_cooldown_days} 天`} />
            <InfoItem label="我的持有 / 上限" value={`${holdings} / ${policy.max_holdings}`} />
            <InfoItem label="公海总数" value={`${strategy?.pool_total ?? pool.length} 位`} />
          </div>
        )}
      </Panel>

      {/* 公海客户表 */}
      <Panel
        title="公海客户"
        subtitle="按最近更新时间排序 · 认领后进入我的私海并获得保护期"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="pool-industry">行业</label>
            <select
              id="pool-industry"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
            >
              <option value="all">全部行业</option>
              {industries.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <label className="sr-only" htmlFor="pool-source">来源</label>
            <select
              id="pool-source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
            >
              <option value="all">全部来源</option>
              {sources.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
        }
      >
        {rows.length === 0 ? (
          <EmptyHint
            title={loading ? '正在加载公海客户…' : pool.length === 0 ? '公海暂时没有客户' : '没有匹配的公海客户'}
            hint={
              loading
                ? undefined
                : pool.length === 0
                  ? '超过跟进期限未处理的客户会自动回到这里，也可以从客户列表手动释放。'
                  : '换个行业或来源筛选，或清空筛选条件。'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead className="bg-secondary">
                <tr>
                  <th className={TH}>客户</th>
                  <th className={TH}>行业 / 来源</th>
                  <th className={TH}>最近更新</th>
                  <th className={TH}>意向 / 概率</th>
                  <th className={TH}>上次负责人</th>
                  <th className={`${TH} text-right`}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className={TR}>
                    <td className={TD}>
                      <button
                        type="button"
                        onClick={() => onOpen(c)}
                        className="block max-w-[220px] truncate text-left font-medium text-foreground hover:underline"
                      >
                        {c.name}
                      </button>
                      <span className="mt-0.5 block max-w-[220px] truncate text-xs text-muted-foreground">
                        {c.id} · {c.contact_name || '未填联系人'}
                      </span>
                    </td>
                    <td className={TD}>
                      <span className="block max-w-[140px] truncate">{c.industry || '未填行业'}</span>
                      <span className="mt-0.5 block max-w-[140px] truncate text-xs text-muted-foreground">
                        {c.source || '来源未记录'}
                      </span>
                    </td>
                    <td className={TD}>
                      <span className="text-muted-foreground">
                        {c.updated_at ? c.updated_at.slice(0, 10) : '—'}
                      </span>
                    </td>
                    <td className={TD}>
                      <span className="inline-flex rounded-full bg-secondary px-2 py-0.5 text-xs text-foreground">
                        {c.intent_level ? `${c.intent_level}意向` : '未评估'}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        成交概率 {c.deal_probability ?? '—'}%
                      </span>
                    </td>
                    <td className={TD}>
                      <span className="block max-w-[100px] truncate text-muted-foreground">
                        {c.owner_name || '—'}
                      </span>
                    </td>
                    <td className={`${TD} text-right`}>
                      <Button
                        size="sm"
                        className="h-8 gap-1"
                        onClick={(e) => {
                          e.stopPropagation();
                          onClaim(c);
                        }}
                      >
                        认领
                        <ArrowRight className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3 text-xs text-muted-foreground">
          <span>公海 {pool.length} 位 · 当前显示 {rows.length} 位</span>
          <span>
            认领后进入「我的客户」
            {policy ? `，保护 ${policy.protection_days} 天` : ''}
          </span>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="即将回收" subtitle="7 天内自动回到公海（团队私海客户）">
          {soon.length === 0 ? (
            <EmptyHint title="暂无即将回收的客户" hint="跟进节奏正常时这里应该是空的。" />
          ) : (
            <ul>
              {soon.map((r, i) => {
                const d = daysLeft(r.expected_recycle_at);
                return (
                  <li key={r.id} className={i === 0 ? '' : 'border-t border-border'}>
                    <div className="flex items-center gap-3 px-5 py-3">
                      <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-foreground">{r.name}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {r.owner_name ? `${r.owner_name} · ` : ''}
                          {r.lifecycle_stage || '阶段未填'} · {r.expected_recycle_at.slice(0, 10)} 到期
                        </p>
                      </div>
                      <span className="shrink-0 text-xs tabular-nums text-foreground">
                        {d != null ? `${d} 天` : '—'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="已到期待回收" subtitle="超过跟进期限、应由公海规则回收的客户">
          {overdue.length === 0 ? (
            <EmptyHint title="没有逾期未回收的客户" hint="规则运行正常。" />
          ) : (
            <ul>
              {overdue.map((r, i) => (
                <li key={r.id} className={i === 0 ? '' : 'border-t border-border'}>
                  <div className="flex items-center gap-3 px-5 py-3">
                    <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-foreground">{r.name}</p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {r.owner_name ? `${r.owner_name} · ` : ''}
                        应于 {r.expected_recycle_at.slice(0, 10)} 回收
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-medium text-destructive">已逾期</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </PageBody>
  );
}
