/**
 * 客户工作台 `/crm`（docs/137 第三轮，对齐原型 crmHomePage）
 *
 * 原型四段：指标带（8 张 KPI）· 客户阶段分布（阶段漏斗 + 加权）· 客户来源（占比条）
 *          · 今日待跟进 + 团队动态（两栏列表）。
 *
 * 数据全部来自 CrmPage 已加载的真实客户数据（docs/137 拍板 Q4：字段按原型取，
 * 值接真实数据源，不搬原型 `DB.xxx` 假数据）。因此：
 *   - 「本周建议」「3 个高意向仍在比价」这类原型里的结论句 **不照抄**，改为按真实数字生成；
 *   - 原型没有的字段（AI 评分、客户等级 A/B/C）不展示，不编造。
 */
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Phone,
  Target,
  Users,
} from 'lucide-react';
import { CrmKpiStrip } from './CrmKpiStrip';
import { EmptyHint, PageBody, Panel } from './crm-ui';
import type { CrmPoolStats } from '@/stores/business';

export interface WorkbenchStageRow {
  key: string;
  label: string;
  count: number;
  /** 该阶段预算按成交概率加权后的金额（万元） */
  weightedWan: number;
}

export interface WorkbenchSourceRow {
  label: string;
  count: number;
  pct: number;
}

export interface WorkbenchFollowUp {
  id: string;
  name: string;
  contact: string;
  stage: string;
  when: string;
  overdue: boolean;
}

export interface WorkbenchActivity {
  id: string;
  title: string;
  meta: string;
}

export interface CrmWorkbenchPageProps {
  stats: CrmPoolStats | null;
  loading: boolean;
  stageRows: WorkbenchStageRow[];
  sourceRows: WorkbenchSourceRow[];
  followUps: WorkbenchFollowUp[];
  activities: WorkbenchActivity[];
  /** 指标 / 阶段点击后的去向：'public' | 'all' 交给 CrmPage 决定 */
  onNavigate: (view: string) => void;
  onStageFilter: (stageLabel: string) => void;
  onOpenCustomer: (id: string) => void;
  onOpenPipeline: () => void;
  onOpenPool: () => void;
  onOpenCustomers: () => void;
}

function fmtWanShort(n: number) {
  if (n <= 0) return '—';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}亿`;
  return `${Math.round(n).toLocaleString('zh-CN')}万`;
}

export function CrmWorkbenchPage({
  stats,
  loading,
  stageRows,
  sourceRows,
  followUps,
  activities,
  onNavigate,
  onStageFilter,
  onOpenCustomer,
  onOpenPipeline,
  onOpenPool,
  onOpenCustomers,
}: CrmWorkbenchPageProps) {
  const totalActive = stageRows.reduce((s, r) => s + r.count, 0);
  const weightedAll = stageRows.reduce((s, r) => s + r.weightedWan, 0);
  const overdue = stats?.overdueWarnings ?? 0;

  return (
    <PageBody>
      <CrmKpiStrip stats={stats} loading={loading} onNavigate={onNavigate} />

      <div className="grid gap-4 lg:grid-cols-3">
        {/* 客户阶段分布：原型是 8 段漏斗；这里按 Odoo 真实阶段（4 档）展示，点击即筛 */}
        <Panel
          className="lg:col-span-2"
          title="客户阶段分布"
          subtitle={`${
            stageRows.length || 0
          } 个阶段 · 活跃客户 ${totalActive} 位 · 加权预估 ${fmtWanShort(weightedAll)}`}
          action={
            <button
              type="button"
              onClick={onOpenPipeline}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent-foreground hover:underline"
            >
              商机管道
              <ArrowRight className="size-3.5" aria-hidden />
            </button>
          }
        >
          {stageRows.length === 0 ? (
            <EmptyHint
              title={loading ? '正在加载阶段分布…' : '还没有可统计的客户'}
              hint={loading ? undefined : '先建第一条客户档案，阶段分布就会按 Odoo 阶段自动汇总。'}
            />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-px bg-border sm:grid-cols-4">
                {stageRows.map((row) => (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => onStageFilter(row.label)}
                    className="bg-card px-4 py-3 text-left transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="block truncate text-xs text-muted-foreground">
                      {row.label}
                    </span>
                    <span className="mt-1 block text-xl font-semibold tabular-nums text-foreground">
                      {row.count}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      加权 {fmtWanShort(row.weightedWan)}
                    </span>
                  </button>
                ))}
              </div>
              <div className="flex items-start gap-2 border-t border-border px-5 py-3 text-xs text-muted-foreground">
                <Target className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <p>
                  {overdue > 0
                    ? `有 ${overdue} 位客户已超过计划跟进时间，建议先清理逾期再谈新增。`
                    : '没有逾期跟进的客户，节奏正常。阶段数字来自 Odoo 真实阶段，点击任一段可直接筛客户。'}
                </p>
              </div>
            </>
          )}
        </Panel>

        {/* 客户来源：按真实 source 字段聚合；没有来源记录的归入「未记录」 */}
        <Panel title="客户来源" subtitle="按客户档案的来源字段统计">
          {sourceRows.length === 0 ? (
            <EmptyHint title="暂无来源数据" hint="新建客户时填写「来源」，这里就能看出渠道结构。" />
          ) : (
            <ul className="space-y-3 px-5 py-4">
              {sourceRows.map((row) => (
                <li key={row.label}>
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="truncate text-foreground">{row.label}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {row.count} 位 · {row.pct}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full bg-foreground/70"
                      style={{ width: `${Math.max(row.pct, 2)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="今日待跟进"
          subtitle="按计划时间排序 · 含已逾期"
          action={
            <button
              type="button"
              onClick={onOpenCustomers}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent-foreground hover:underline"
            >
              查看全部
              <ArrowRight className="size-3.5" aria-hidden />
            </button>
          }
        >
          {followUps.length === 0 ? (
            <EmptyHint
              title="近期没有计划中的跟进"
              hint="在客户 360 里填「下次跟进时间」，这里会按时间自动排出来。"
            />
          ) : (
            <ul>
              {followUps.map((item, i) => (
                <li key={item.id} className={i === 0 ? '' : 'border-t border-border'}>
                  <button
                    type="button"
                    onClick={() => onOpenCustomer(item.id)}
                    className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground">
                      {item.overdue ? (
                        <AlertTriangle className="size-4" aria-hidden />
                      ) : (
                        <CalendarClock className="size-4" aria-hidden />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {item.name}
                        </span>
                        <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
                          {item.stage}
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                        <Phone className="size-3 shrink-0" aria-hidden />
                        {item.contact || '未填联系人'}
                      </span>
                    </span>
                    <span
                      className={[
                        'shrink-0 text-xs tabular-nums',
                        item.overdue ? 'font-medium text-destructive' : 'text-muted-foreground',
                      ].join(' ')}
                    >
                      {item.when}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="团队动态" subtitle="最近更新的客户档案">
          {activities.length === 0 ? (
            <EmptyHint title="还没有动态" hint="客户资料有更新后，这里会按时间列出变化。" />
          ) : (
            <ul>
              {activities.map((item, i) => (
                <li
                  key={item.id}
                  className={[
                    'flex items-start gap-2.5 px-5 py-3',
                    i === 0 ? '' : 'border-t border-border',
                  ].join(' ')}
                >
                  <Users className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0">
                    <p className="text-sm text-foreground">{item.title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{item.meta}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="快捷入口" subtitle="从这一屏直接去最常用的位置">
        <div className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3">
          {[
            { label: '客户列表', run: onOpenCustomers, icon: Users },
            { label: '客户公海', run: onOpenPool, icon: Target },
            { label: '商机管道', run: onOpenPipeline, icon: ArrowRight },
          ].map(({ label, run, icon: Icon }) => (
            <button
              key={label}
              type="button"
              onClick={run}
              className="flex items-center gap-2 bg-card px-5 py-4 text-sm text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon className="size-4 text-muted-foreground" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </Panel>
    </PageBody>
  );
}

/** 供 CrmPage 复用的金额格式化（避免两处口径不一致） */
export { fmtWanShort };
