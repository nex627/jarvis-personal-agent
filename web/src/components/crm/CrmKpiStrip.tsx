/**
 * 客户工作台 · 指标带（docs/137，对齐原型 crmHomePage 的 kpi-grid）
 *
 * 字段口径照原型 8 张 KPI；原型「加权预估金额」在现有数据源里没有对应字段，
 * 按「不造假数据」原则不展示，其余 7 项全部接 `crmStats` 真实统计。
 *
 * 视觉规范（docs/weave/70 §三 + docs/ui/UI-SPEC.md）：
 *   - §8.1：指标是**一条横带**（1px 竖分隔），不是一排独立卡片 —— 卡片化会让 KPI 变装饰；
 *   - 全站唯一强调色（§1.1）：这里**一处彩色都不用**，图标与标签一律中性色；
 *     唯一例外是「超时预警 > 0」用 `text-destructive`，那是**状态**不是装饰（§1.2）；
 *   - 只用语义 token，不写 #hex、不写 dark: 分支（靠 token 自动适配）；
 *   - 间距 4px 刻度，字号取六阶（12 / 14 / 20）。
 */
import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  Anchor,
  BadgeCheck,
  Clock,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { CrmPoolStats } from '@/stores/business';

export interface CrmKpiStripProps {
  stats: CrmPoolStats | null;
  loading?: boolean;
  /** 点击指标跳转：传目标视图 key（与 CrmPage 的 CrmView 对齐） */
  onNavigate: (view: string) => void;
}

interface KpiDef {
  label: string;
  value: number;
  meta: string;
  icon: LucideIcon;
  view: string;
  /** 仅「超时预警」用：数值 > 0 时以危险色表达状态 */
  status?: 'danger';
}

export function CrmKpiStrip({ stats, loading, onNavigate }: CrmKpiStripProps) {
  if (loading && !stats) {
    return (
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4 xl:grid-cols-7">
        {Array.from({ length: 7 }).map((_, i) => (
          <div key={i} className="h-24 animate-pulse bg-card" />
        ))}
      </div>
    );
  }
  if (!stats) return null;

  const kpis: KpiDef[] = [
    { label: '公海总数', value: stats.publicTotal, meta: '待认领的公海客户', icon: Anchor, view: 'public' },
    { label: '私海总数', value: stats.privateTotal, meta: '团队在跟进的客户', icon: Users, view: 'all' },
    { label: '新增线索', value: stats.newLeads, meta: '处于线索阶段的客户', icon: Sparkles, view: 'all' },
    { label: '待跟进', value: stats.pendingFollowUp, meta: '计划中尚未完成', icon: Clock, view: 'all' },
    { label: '高意向客户', value: stats.intentCustomers, meta: '意向等级为「高」', icon: TrendingUp, view: 'all' },
    { label: '成交客户', value: stats.wonCustomers, meta: '成交签约 + 落地续约', icon: BadgeCheck, view: 'all' },
    {
      label: '超时预警',
      value: stats.overdueWarnings,
      meta: '超过期限未跟进',
      icon: AlertTriangle,
      view: 'all',
      status: 'danger',
    },
  ];

  return (
    <section aria-label="客户工作台指标" data-kpi="crm-workbench">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-4 xl:grid-cols-7">
        {kpis.map((k) => {
          const Icon = k.icon;
          const danger = k.status === 'danger' && k.value > 0;
          return (
            <button
              key={k.label}
              type="button"
              onClick={() => onNavigate(k.view)}
              className="bg-card p-4 text-left transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <Icon className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{k.label}</span>
              </span>
              <span
                className={[
                  'mt-1 block text-xl font-semibold tabular-nums',
                  danger ? 'text-destructive' : 'text-foreground',
                ].join(' ')}
              >
                {k.value}
              </span>
              <span className="mt-1 block truncate text-xs text-muted-foreground">{k.meta}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
