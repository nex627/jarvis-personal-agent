/**
 * 客户工作台 · 指标区（对齐原型 `crmHomePage` 的 `.kpi-grid.eight`）
 *
 * 原型是 **8 张卡 · 每行 4 张 · 两行**（`.kpi-grid.eight{grid-template-columns:repeat(4,1fr)}`），
 * 字段顺序也照原型：公海 → 私海 → 加权预估 → 新增线索 → 高意向 → 待跟进 → 成交 → 超时预警。
 *
 * 视觉（docs/ui/UI-SPEC.md）：
 *   - §6 卡片：12px 圆角 + `--shadow-card` 分层，卡片之间是 12px 间距（不是 1px 分隔线）；
 *   - §1.1 唯一强调色：图标芯片统一 `--accent` 浅底，**不按指标换色**；
 *     只有「超时预警 > 0」用 `--destructive`，那是状态不是装饰；
 *   - 数值 20px / 标签 13px / 脚注 12px，全部落在六阶字号内。
 */
import {
  AlertTriangle,
  Anchor,
  BadgeCheck,
  Clock,
  Sparkles,
  Target,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CrmPoolStats } from '@/stores/business';
import { Stat, StatGrid, fmtWanShort, type StatTone } from './crm-ui';

export interface CrmKpiStripProps {
  stats: CrmPoolStats | null;
  loading?: boolean;
  /** 全量客户按成交概率加权的预估金额（万元） */
  weightedWan?: number;
  /** 点击指标跳转：传目标视图 key（'public' 走公海页，其余走客户列表） */
  onNavigate: (view: string) => void;
}

interface KpiDef {
  label: string;
  value: string;
  meta: string;
  icon: LucideIcon;
  view: string;
  tone: StatTone;
}

export function CrmKpiStrip({ stats, loading, weightedWan = 0, onNavigate }: CrmKpiStripProps) {
  if (loading && !stats) {
    return (
      <StatGrid>
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-[104px] animate-pulse rounded-xl bg-secondary/70" />
        ))}
      </StatGrid>
    );
  }
  if (!stats) return null;

  const kpis: KpiDef[] = [
    {
      label: '公海总数',
      value: String(stats.publicTotal),
      meta: '待认领的公海客户',
      icon: Anchor,
      view: 'public',
      tone: 'bronze',
    },
    {
      label: '私海总数',
      value: String(stats.privateTotal),
      meta: '团队在跟进的客户',
      icon: Users,
      view: 'all',
      tone: 'navy',
    },
    {
      label: '加权预估金额',
      value: fmtWanShort(weightedWan),
      meta: '预算中值 × 成交概率',
      icon: Target,
      view: 'all',
      tone: 'green',
    },
    {
      label: '新增线索',
      value: String(stats.newLeads),
      meta: '处于线索阶段的客户',
      icon: Sparkles,
      view: 'all',
      tone: 'amber',
    },
    {
      label: '高意向客户',
      value: String(stats.intentCustomers),
      meta: '意向等级为「高」',
      icon: TrendingUp,
      view: 'all',
      tone: 'navy',
    },
    {
      label: '待跟进',
      value: String(stats.pendingFollowUp),
      meta: stats.overdueWarnings > 0 ? `${stats.overdueWarnings} 个已超时` : '暂无超时跟进',
      icon: Clock,
      view: 'all',
      tone: 'bronze',
    },
    {
      label: '成交客户',
      value: String(stats.wonCustomers),
      meta: '成交签约 + 落地续约',
      icon: BadgeCheck,
      view: 'all',
      tone: 'green',
    },
    {
      label: '超时预警',
      value: String(stats.overdueWarnings),
      meta: '超过期限未跟进',
      icon: AlertTriangle,
      view: 'all',
      tone: 'red',
    },
  ];

  return (
    <section aria-label="客户工作台指标" data-kpi="crm-workbench">
      <StatGrid>
        {kpis.map((k) => (
          <Stat
            key={k.label}
            icon={k.icon}
            label={k.label}
            value={k.value}
            meta={k.meta}
            tone={k.tone}
            onClick={() => onNavigate(k.view)}
          />
        ))}
      </StatGrid>
    </section>
  );
}
