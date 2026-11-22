/**
 * 客户工作台 KPI 条（docs/137 第一轮，对齐原型 crmHomePage）
 *
 * 字段口径完全照原型《业务经营工作台》的 8 张 KPI，值接真实 crmStats，
 * 不搬原型 DB.xxx 假数据。原型「加权预估金额」在现有数据源里没有对应字段，
 * 为守住「不造假数据」原则不展示该项（保留其余 7 项，均为真实统计）。
 *
 * 每张 KPI 可点击跳转到对应 CRM 视图（原型 KPI navPath 语义）。
 */
import { Anchor, Users, Sparkles, Clock, BadgeCheck, AlertTriangle, TrendingUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CrmPoolStats } from '../../stores/business';

export interface CrmKpiStripProps {
  stats: CrmPoolStats | null;
  loading?: boolean;
  /** 点击 KPI 跳转：传目标视图 key（与 CrmPage 的 CrmView 对齐） */
  onNavigate: (view: 'public' | 'all' | 'customs' | string) => void;
}

type Tone = 'default' | 'blue' | 'green' | 'amber' | 'red' | 'purple';

interface KpiDef {
  label: string;
  value: number;
  meta: string;
  icon: LucideIcon;
  tone: Tone;
  view: string;
}

const TONE_CLASS: Record<Tone, string> = {
  default: 'text-foreground',
  blue: 'text-sky-600 dark:text-sky-400',
  green: 'text-emerald-600 dark:text-emerald-400',
  amber: 'text-amber-600 dark:text-amber-500',
  red: 'text-red-600 dark:text-red-400',
  purple: 'text-violet-600 dark:text-violet-400',
};

export function CrmKpiStrip({ stats, loading, onNavigate }: CrmKpiStripProps) {
  if (loading && !stats) {
    return (
      <div className="grid grid-cols-2 gap-3 px-4 pt-4 lg:grid-cols-4 lg:px-6">
        {Array.from({ length: 7 }).map((_, i) => (
          <div
            key={i}
            className="h-24 animate-pulse rounded-xl border border-border bg-secondary/40"
          />
        ))}
      </div>
    );
  }
  if (!stats) return null;

  const kpis: KpiDef[] = [
    {
      label: '公海总数',
      value: stats.publicTotal,
      meta: '待认领的公海客户',
      icon: Anchor,
      tone: 'default',
      view: 'public',
    },
    {
      label: '私海总数',
      value: stats.privateTotal,
      meta: '团队在跟进的客户',
      icon: Users,
      tone: 'blue',
      view: 'all',
    },
    {
      label: '新增线索',
      value: stats.newLeads,
      meta: '处于线索阶段的客户',
      icon: Sparkles,
      tone: 'purple',
      view: 'all',
    },
    {
      label: '待跟进',
      value: stats.pendingFollowUp,
      meta: '计划中尚未完成的跟进',
      icon: Clock,
      tone: 'default',
      view: 'all',
    },
    {
      label: '高意向客户',
      value: stats.intentCustomers,
      meta: '意向等级为高',
      icon: TrendingUp,
      tone: 'amber',
      view: 'all',
    },
    {
      label: '成交客户',
      value: stats.wonCustomers,
      meta: '已成交签约',
      icon: BadgeCheck,
      tone: 'green',
      view: 'all',
    },
    {
      label: '超时预警',
      value: stats.overdueWarnings,
      meta: '超过期限未跟进',
      icon: AlertTriangle,
      tone: 'red',
      view: 'all',
    },
  ];

  return (
    <section className="px-4 pt-4 lg:px-6" data-kpi="crm-workbench">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.label}
              type="button"
              onClick={() => onNavigate(k.view)}
              className="group rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-secondary/40"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {k.label}
                </span>
                <Icon className={`size-4 ${TONE_CLASS[k.tone]}`} strokeWidth={1.8} />
              </div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {k.value}
              </div>
              <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                {k.meta}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
