/**
 * 客户工作台 `/crm`（docs/137 第四轮：按原型 crmHomePage 的版式 + Semi 观感重做）
 *
 * 原型四段，顺序与栅格照抄：
 *   ① `.kpi-grid.eight` —— 8 张指标卡，每行 4 张、两行（见 CrmKpiStrip）
 *   ② `.two-col`        —— 左「客户阶段分布」（8 阶段）、右「客户来源」
 *   ③ `.two-col`        —— 左「今日待跟进」、右「团队动态」
 *
 * 与上一版的差别（用户反馈"全是线"）：
 *   - 指标不再是一条被 1px 竖线切开的横带，改成 8 张独立卡片（12px 圆角 + 阴影 + 图标芯片）；
 *   - 阶段分布从上版的一行 4 格扩到 8 格（原型的 8 阶段生命周期），格子里是带底色的次卡；
 *   - 左右两栏改为 1:1（原型 `.two-col`），不再是 2/3 + 1/3；
 *   - 删掉原型没有的「快捷入口」（阶段格与指标卡已经承载跳转，再加一块就是重复入口）。
 *
 * 数据仍全部来自 CrmPage 已加载的真实客户，不搬原型 `DB.xxx` 假数据；
 * 原型里没有数据源的（客户等级 A/B/C、AI 评分）不展示，也不编。
 */
import { AlertTriangle, ArrowRight, CalendarClock, Phone, Target } from 'lucide-react';
import { CrmKpiStrip } from './CrmKpiStrip';
import { BarRow, EmptyHint, PageBody, Panel, TONE_CYCLE, fmtWanShort, toneSolid } from './crm-ui';
import type { CrmPoolStats } from '@/stores/business';

export interface WorkbenchStageRow {
  key: string;
  label: string;
  count: number;
  /** 该阶段预算按成交概率加权后的金额（万元） */
  weightedWan: number;
  /** 该阶段是否已在 Odoo 里配置（未配置的阶段只展示 0，不可点） */
  configured: boolean;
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
  weightedWan: number;
  stageRows: WorkbenchStageRow[];
  sourceRows: WorkbenchSourceRow[];
  followUps: WorkbenchFollowUp[];
  activities: WorkbenchActivity[];
  /** 指标 / 阶段点击后的去向：'public' | 'all' 交给 CrmPage 决定 */
  onNavigate: (view: string) => void;
  onStageFilter: (stageLabel: string) => void;
  onOpenCustomer: (id: string) => void;
  onOpenPipeline: () => void;
  onOpenCustomers: () => void;
}

/** 卡片内的小标题动词（原型 `.btn.btn-sm` 的同构：无边框文字按钮） */
function TextAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {label}
      <ArrowRight className="size-3.5" aria-hidden />
    </button>
  );
}

export function CrmWorkbenchPage({
  stats,
  loading,
  weightedWan,
  stageRows,
  sourceRows,
  followUps,
  activities,
  onNavigate,
  onStageFilter,
  onOpenCustomer,
  onOpenPipeline,
  onOpenCustomers,
}: CrmWorkbenchPageProps) {
  const totalActive = stageRows.reduce((s, r) => s + r.count, 0);
  const weightedAll = stageRows.reduce((s, r) => s + r.weightedWan, 0);
  const overdue = stats?.overdueWarnings ?? 0;
  const configuredCount = stageRows.filter((r) => r.configured).length;

  return (
    <PageBody>
      {/* ① 8 项指标：四列两行 */}
      <CrmKpiStrip
        stats={stats}
        loading={loading}
        weightedWan={weightedWan}
        onNavigate={onNavigate}
      />

      {/* ② 左右两栏：阶段分布 | 客户来源 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="客户阶段分布"
          subtitle={`${stageRows.length} 阶段生命周期 · 数量与加权金额`}
          action={<TextAction label="商机管道" onClick={onOpenPipeline} />}
        >
          {stageRows.length === 0 ? (
            <EmptyHint
              title={loading ? '正在加载阶段分布…' : '还没有可统计的客户'}
              hint={loading ? undefined : '先建第一条客户档案，阶段分布就会按 Odoo 阶段自动汇总。'}
            />
          ) : (
            <div className="px-5 pb-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {stageRows.map((row) => {
                  const cell = (
                    <>
                      <span className="block truncate text-xs text-muted-foreground">
                        {row.label}
                      </span>
                      <span className="mt-1 block text-xl font-semibold leading-none tabular-nums text-foreground">
                        {row.count}
                      </span>
                      <span
                        className={[
                          'mt-1.5 block truncate text-xs',
                          row.configured ? 'text-accent-foreground' : 'text-muted-foreground',
                        ].join(' ')}
                      >
                        {row.configured ? `加权 ${fmtWanShort(row.weightedWan)}` : 'Odoo 未建此阶段'}
                      </span>
                    </>
                  );
                  const base = [
                    'rounded-lg border px-3 py-2.5 text-left transition-colors',
                    row.configured
                      ? 'border-border/70 bg-secondary/60 hover:border-input hover:bg-secondary'
                      : 'border-dashed border-border/70 bg-secondary/25',
                  ].join(' ');

                  return row.configured ? (
                    <button
                      key={row.key}
                      type="button"
                      onClick={() => onStageFilter(row.label)}
                      className={`${base} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                    >
                      {cell}
                    </button>
                  ) : (
                    <div key={row.key} className={base} aria-disabled="true">
                      {cell}
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 flex items-start gap-2 rounded-lg bg-accent px-3 py-2.5 text-xs text-accent-foreground">
                <Target className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <p>
                  {overdue > 0
                    ? `有 ${overdue} 位客户已超过计划跟进时间，建议先清理逾期再谈新增。`
                    : '没有逾期跟进的客户，节奏正常。' }
                  活跃客户 {totalActive} 位，加权预估 {fmtWanShort(weightedAll)}
                  {configuredCount < stageRows.length
                    ? `；其中 ${stageRows.length - configuredCount} 个阶段在 Odoo 尚未建立，先在 Odoo 补齐阶段后才会出现客户。`
                    : '。'}
                </p>
              </div>
            </div>
          )}
        </Panel>

        <Panel title="客户来源" subtitle="按客户档案的来源字段统计">
          {sourceRows.length === 0 ? (
            <EmptyHint title="暂无来源数据" hint="新建客户时填写「来源」，这里就能看出渠道结构。" />
          ) : (
            <ul className="space-y-3 px-5 pb-5">
              {sourceRows.map((row, i) => (
                <BarRow
                  key={row.label}
                  label={row.label}
                  value={`${row.count} 位 · ${row.pct}%`}
                  pct={row.pct}
                  tone={TONE_CYCLE[i % TONE_CYCLE.length]}
                />
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* ③ 左右两栏：今日待跟进 | 团队动态 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="今日待跟进"
          subtitle="按计划时间排序 · 含已逾期"
          action={<TextAction label="查看全部" onClick={onOpenCustomers} />}
        >
          {followUps.length === 0 ? (
            <EmptyHint
              title="近期没有计划中的跟进"
              hint="在客户 360 里填「下次跟进时间」，这里会按时间自动排出来。"
            />
          ) : (
            <ul className="px-3 pb-3">
              {followUps.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onOpenCustomer(item.id)}
                    className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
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
            <ul className="space-y-0 px-5 pb-4">
              {activities.map((item, i) => (
                <li key={item.id} className="flex items-start gap-2.5 py-2.5">
                  <span
                    className={[
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      toneSolid(TONE_CYCLE[i % TONE_CYCLE.length]),
                    ].join(' ')}
                    aria-hidden
                  />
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
    </PageBody>
  );
}
