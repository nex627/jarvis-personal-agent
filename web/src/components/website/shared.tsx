// 独立站驾驶舱的共享展示件与格式化工具。
//
// 统一视觉口径（对齐 FinancePage）：rounded-xl border bg-card、
// 标签 text-xs、数字 tabular-nums。这里只放无状态的展示组件与纯函数，
// 不发起任何请求，避免各页签重复实现同一种小卡片。
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import type { GeoCitation, SiteProfile } from './types';

/** 指标卡：label + 主数值 + 一行说明。value 为 null 时由调用方传「未接入」。 */
export interface MetricCardProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** good=正向强调，warn=需要关注，default=常规 */
  tone?: 'default' | 'good' | 'warn';
  onClick?: () => void;
  icon?: ReactNode;
}

export function MetricCard({ label, value, hint, tone = 'default', onClick, icon }: MetricCardProps) {
  const toneCls =
    tone === 'warn' ? 'text-amber-600' : tone === 'good' ? 'text-emerald-600' : 'text-foreground';
  const body = (
    <>
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        {icon}
        {label}
      </p>
      <p className={cn('mt-1 text-2xl font-semibold tabular-nums', toneCls)}>{value}</p>
      {hint ? <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p> : null}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="rounded-xl border bg-card px-4 py-3 text-left transition-colors hover:border-foreground/20 hover:bg-muted/40"
      >
        {body}
      </button>
    );
  }
  return <div className="rounded-xl border bg-card px-4 py-3">{body}</div>;
}

/** 区块卡：标题行（可带图标与右侧动作）+ 内容。 */
export interface PanelProps {
  title: string;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function Panel({ title, icon, action, children, className, bodyClassName }: PanelProps) {
  return (
    <section className={cn('rounded-xl border bg-card', className)}>
      <div className="flex items-center gap-1.5 border-b px-4 py-2.5">
        {icon ? <span className="text-muted-foreground">{icon}</span> : null}
        <h3 className="text-sm font-semibold">{title}</h3>
        {action ? <div className="ml-auto flex items-center gap-1.5">{action}</div> : null}
      </div>
      <div className={cn('px-4 py-3', bodyClassName)}>{children}</div>
    </section>
  );
}

/** 空态：一句主文案 + 一句说明。 */
export function EmptyHint({ text, hint }: { text: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-dashed px-4 py-8 text-center">
      <p className="text-xs text-muted-foreground">{text}</p>
      {hint ? <p className="mt-1 text-[11px] text-muted-foreground/80">{hint}</p> : null}
    </div>
  );
}

/** 小状态胶囊。 */
export function Pill({
  children,
  tone = 'muted',
  className,
}: {
  children: ReactNode;
  tone?: 'muted' | 'good' | 'warn' | 'bad' | 'info' | 'brand';
  className?: string;
}) {
  const tones: Record<string, string> = {
    muted: 'bg-muted text-muted-foreground ring-border',
    good: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    warn: 'bg-amber-50 text-amber-700 ring-amber-200',
    bad: 'bg-red-50 text-red-700 ring-red-200',
    info: 'bg-sky-50 text-sky-700 ring-sky-200',
    brand: 'bg-primary/10 text-primary ring-primary/20',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** 整数展示：null/undefined → 「—」，绝不显示假 0。 */
export function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return value.toLocaleString('zh-CN');
}

/**
 * 百分比展示（后端口径 0–100，如 rate / geo_citation_rate / avg_ctr）。
 * null → 「未接入」，不拿 0 冒充。
 */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '未接入';
  return `${value.toFixed(1)}%`;
}

/**
 * 小数比率展示（0–1 口径，如关键词台账里存的 ctr）。
 * null → 「—」。
 */
export function formatRatio(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

/** 日期：YYYY-MM-DD。 */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 日期时间：YYYY-MM-DD HH:mm。 */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 站点档案的语言字段归一化：JSON 数组文本、数组、逗号字符串都转成「、」连接。 */
export function profileLanguages(profile: SiteProfile | null): string {
  if (!profile) return '—';
  const list = parseLanguages(profile.languages);
  return list.length > 0 ? list.join('、') : '—';
}

/**
 * 语言字段 → 字符串数组。
 *
 * 后端存的是 JSON 数组文本（如 `["en","ru"]`），但历史数据或人工写入可能是
 * 逗号分隔字符串，因此按「JSON 优先、逗号兜底」解析。
 */
export function parseLanguages(value: string | string[] | null | undefined): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
  }
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
          .map((item) => item.trim());
      }
    } catch {
      // 不是合法 JSON，落到逗号解析
    }
  }
  return text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 统一错误文案：ApiError 是 {status,message} 结构，普通 Error 取 message。 */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/** 站点上线状态标签。 */
export const SITE_STATUS_LABELS: Record<string, string> = {
  planning: '规划中',
  building: '建设中',
  live: '已上线',
};

/** 平台标签。 */
export const PLATFORM_LABELS: Record<string, string> = {
  wordpress: 'WordPress',
  shopify: 'Shopify',
  custom: '自建站',
  unknown: '未确认',
};

/** GSC / GA4 接入状态标签。 */
export const CONNECTION_LABELS: Record<string, string> = {
  not_connected: '未接入',
  connected: '已接入',
  imported: 'CSV 导入',
};

/** 关键词覆盖状态标签与配色。 */
export const COVERAGE_META: Record<string, { label: string; tone: 'muted' | 'warn' | 'good' }> = {
  none: { label: '未覆盖', tone: 'muted' },
  planned: { label: '已排期', tone: 'warn' },
  live: { label: '已上线', tone: 'good' },
};

/** Brief 状态标签。 */
export const BRIEF_STATUS_LABELS: Record<string, string> = {
  backlog: '待立项',
  assigned: '已派活',
  drafting: '撰写中',
  review: '待审',
  approved: '已批准',
  published: '已上线',
  recheck: '待复查',
  canceled: '已取消',
};

/**
 * 优先级口径：1 高 / 2 中 / 3 低（后端库内存整数，ORDER BY 依赖数字）。
 * 选项 value 用字符串以适配原生 select，提交时由调用方 Number(...)。
 */
export const PRIORITY_OPTIONS: ReadonlyArray<{ value: '1' | '2' | '3'; label: string }> = [
  { value: '1', label: '高' },
  { value: '2', label: '中' },
  { value: '3', label: '低' },
];

/**
 * 优先级归一化成数字。
 *
 * 后端对外可能序列化成 'high'|'medium'|'low'（并附 priority_value 整数），
 * 也可能直接给数字；读取时统一收敛成 1/2/3，避免表单 select 匹配不上。
 */
export function normalizePriority(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = value.trim().toLowerCase();
  if (text === 'high') return 1;
  if (text === 'medium') return 2;
  if (text === 'low') return 3;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : null;
}

/** 优先级 → 中文标签；绝不把 high/medium/low 直接显示给用户。 */
export function priorityLabel(priority: number | string | null | undefined): string {
  const value = normalizePriority(priority);
  if (value === null) return '—';
  if (value === 1) return '高';
  if (value === 2) return '中';
  if (value === 3) return '低';
  return String(value);
}

/** 优先级 → 胶囊色调。 */
export function priorityTone(priority: number | string | null | undefined): 'bad' | 'warn' | 'muted' {
  const value = normalizePriority(priority);
  if (value === 1) return 'bad';
  if (value === 2) return 'warn';
  return 'muted';
}

/** 意图标签。 */
export const INTENT_LABELS: Record<string, string> = {
  commercial: '商业',
  transactional: '交易',
  informational: '信息',
  comparison: '对比',
  navigational: '导航',
};

/** GEO 问题的采购阶段标签（认知 → 比较 → 验证 → 交易）。 */
export const STAGE_LABELS: Record<string, string> = {
  awareness: '认知期',
  comparison: '比较期',
  verification: '验证期',
  transaction: '交易期',
};

/** schema 类型标签。 */
export const SCHEMA_TYPES: Array<{ value: string; label: string }> = [
  { value: 'Product', label: 'Product（产品）' },
  { value: 'FAQPage', label: 'FAQPage（问答）' },
  { value: 'Article', label: 'Article（文章）' },
  { value: 'HowTo', label: 'HowTo（教程）' },
  { value: 'Organization', label: 'Organization（公司）' },
];

/** 表格通用外壳：窄屏横向滚动，宽屏铺满。 */
export function TableScroll({ children }: { children: ReactNode }) {
  return <div className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">{children}</div>;
}

/**
 * 抽查记录是否被 AI 引擎提及品牌。
 *
 * 契约主字段是 brand_mentioned(0/1)；后端同时给 mentioned 布尔别名，
 * 这里以主字段为准，别名只兜底（防止老数据/老版本只给别名）。
 */
export function citationMentioned(citation: GeoCitation): boolean {
  const flag: unknown = citation.brand_mentioned;
  if (flag === 1 || flag === true) return true;
  if (flag === 0 || flag === false) return false;
  const alias: unknown = citation.mentioned;
  return alias === true || alias === 1;
}

/** 抽查记录对应的问题文案。 */
export function citationPromptText(citation: GeoCitation): string {
  const text = typeof citation.prompt === 'string' ? citation.prompt.trim() : '';
  return text || '未记录问题';
}

/** 抽查时间（后端可能给 checked_at 或 created_at）。 */
export function citationTime(citation: GeoCitation): string | null {
  return citation.checked_at ?? citation.created_at ?? null;
}

/** 引用页面地址（主字段 cited_url，兼容 url 别名）。 */
export function citationUrl(citation: GeoCitation): string | null {
  return citation.cited_url ?? citation.url ?? null;
}

/**
 * 出现的竞品，统一成可展示的字符串。
 *
 * 契约是数组；后端出参目前还给逗号串（`competitors: 'A, B'`）与
 * competitors_list 别名，因此按「数组 → 字符串 → 别名」依次兜底。
 */
export function citationCompetitors(citation: GeoCitation): string | null {
  const raw: unknown = citation.competitors;
  if (Array.isArray(raw)) {
    const list = raw
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim());
    if (list.length > 0) return list.join('、');
  } else if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  const alias = citation.competitors_list ?? [];
  return alias.length > 0 ? alias.join('、') : null;
}

/** 证据 / 备注（主字段 notes，兼容 note 别名）。 */
export function citationNote(citation: GeoCitation): string | null {
  return citation.notes ?? citation.note ?? null;
}
