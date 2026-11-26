// CRM 客户管理 — 适配制造企业长周期交易的客户 360° 全景档案。
// 视图分层：
//   顶部：生命周期管线（线索→触达→意向→方案→洽谈→试点→落地→续约）
//   主体：客户卡片列表（意向等级/成交概率/逾期预警）
//   详情抽屉：工商背调 / 决策链 / 沟通纪要时序 / 关联方案 / 需求卡点 / 竞品
// AI 联动：背调补全 / 跟进纪要 / 意向评估 / 跟进预警 —— 全部经 agent-bridge
// 复用工作台 sendMessage 通道，不引入新执行路径。
// 权限：member（示例）只读样板数据；admin 可增删改。

import { useEffect, useMemo, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { NeoToolbar } from '../components/common/NeoToolbar';
import { NeoCustomerTable, type CustomerAction } from '../components/NeoCustomerTable';
import { CrmWorkbenchPage } from '../components/crm/CrmWorkbenchPage';
import { CrmCustomerListPage } from '../components/crm/CrmCustomerListPage';
import { CrmPoolPage } from '../components/crm/CrmPoolPage';
import { CrmOpportunityPage } from '../components/crm/CrmOpportunityPage';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useCrmTopbarStore, type CrmPageKey } from '../stores/crm-topbar';
import {
  Building2,
  CalendarClock,
  Sparkles,
  MessageSquareText,
  Search,
  Plus,
  Pencil,
  Trash2,
  BadgeCheck,
  Radio,
  ClipboardCheck,
  Handshake,
  Landmark,
  Network,
  History,
  AlertTriangle,
  Swords,
  Target,
  Radar,
  BellRing,
  ChevronRight,
  X,
  FileCheck2,
  Coins,
  ClipboardList,
  FileText,
  ShoppingCart,
  Mail,
  Bot,
  RefreshCw,
  ArrowLeftRight,
  Upload,
  Check,
  Send,
  Copy,
  MessageCircle,
  BrainCircuit,
} from 'lucide-react';

import {
  useBusinessStore,
  COMPANY_TYPES,
  INDUSTRIES,
  LIFECYCLE_STAGES,
  type CrmCustomer,
  type OdooStage,
} from '../stores/business';
import { parseBudgetWan } from '../utils/finance';
import {
  printQuotation,
  exportQuotationCsv,
} from '../utils/quotation-print';
import { sendOneToOneEmail } from '../services/email-business';
import { useCountUp } from '../hooks/useCountUp';
import {
  Layers,
  Waves,
  Anchor,
  ChevronDown,
  UserRoundPlus,
  MessageSquarePlus,
  RotateCcw,
  UserRound,
  Ship,
} from 'lucide-react';
import { useAuthStore } from '../stores/auth';
import { api } from '../api/client';
import { CustomsLeadsPanel } from '../components/customs/CustomsLeadsPanel';
import {
  invokeDigitalEmployee,
  customerContext,
  taskKindLabel,
} from '../utils/agent-bridge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const STAGE_BADGE: Record<string, string> = {
  初步接触: 'bg-slate-100 text-slate-700',
  需求确认: 'bg-sky-100 text-sky-700',
  方案报价: 'bg-amber-100 text-amber-700',
  商务谈判: 'bg-violet-100 text-violet-700',
  成交签约: 'bg-emerald-100 text-emerald-700',
  搁置流失: 'bg-muted text-muted-foreground',
};

const INTENT_BADGE: Record<string, string> = {
  高: 'bg-emerald-100 text-emerald-700',
  中: 'bg-amber-100 text-amber-700',
  低: 'bg-slate-100 text-slate-600',
};

/** 跟进任务（crm_follow_ups） */
interface FollowUpItem {
  id: string;
  customer_id: string;
  customer_name?: string | null;
  title: string;
  due_at: string | null;
  status: string;
  remark?: string | null;
}

/** 今日跟进看板汇总（未完成跟进任务的今日/逾期口径） */
interface FollowUpBoardData {
  dueToday: number;
  overdue: number;
  openTotal: number;
  items: FollowUpItem[];
}

/** 公海策略可视化（/api/business/crm/pool/strategy） */
interface PoolStrategy {
  policy: {
    recycle_days: number;
    protection_days: number;
    max_holdings: number;
    claim_cooldown_days: number;
    auto_recycle_enabled: number;
  };
  holdings: number;
  pool_total: number;
  upcoming: {
    id: string;
    name: string;
    lifecycle_stage: string | null;
    owner_name: string | null;
    expected_recycle_at: string;
  }[];
  overdue: {
    id: string;
    name: string;
    lifecycle_stage: string | null;
    owner_name: string | null;
    expected_recycle_at: string;
  }[];
  auto_recycle_enabled: boolean;
}

/** 客户 360 聚合时间线事件（timeline360） */
interface Timeline360Event {
  id: string;
  kind: string;
  summary: string;
  detail: string | null;
  amount: number | null;
  currency: string | null;
  status: string | null;
  at: string;
}

/**
 * 海关侧画像（GET /api/data/customers/:id/customs）。
 * 命中带近 12 个月汇总；未命中同样 200（`matched:false`），不是错误。
 */
interface CrmCustomsMatch {
  matched: boolean;
  reason?: string;
  matchedBy?: 'name_exact' | 'name_partial' | 'domain';
  profile?: { id: string };
  summary?: {
    windowMonths: number;
    shipments: number;
    amountUsd: number;
    supplierCount: number;
    topHs6: Array<{ hs6: string; amountUsd: number; shipments: number }>;
    lastSeen: string | null;
  };
  candidates?: Array<{ id: string; buyerName: string }>;
}

/** 时间线事件图标映射（kind → lucide 图标） */
function timelineIcon(kind: string): typeof Target {
  if (kind === 'follow_up') return ClipboardList;
  if (kind === 'inquiry') return Search;
  if (kind === 'quotation' || kind === 'crm_quotation') return FileText;
  if (kind === 'order' || kind === 'crm_order') return ShoppingCart;
  if (kind === 'payment') return Coins;
  if (kind === 'mail' || kind === 'crm_email') return Mail;
  if (kind === 'crm_automation') return Bot;
  if (kind === 'crm_stage') return RefreshCw;
  if (kind === 'crm_ownership') return ArrowLeftRight;
  if (kind === 'crm_import') return Upload;
  return UserRound;
}

const todayLocal = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/* ── CRM 专属视觉（与交易驾驶舱一致的暖工业风） ── */

/** 生命周期 8 阶段主题色（暖金递深 → 落地青铜 → 成交藏蓝收尾，全页仅 navy/bronze 体系） */
const STAGE_COLORS = [
  '#e8d9b4', // 线索
  '#dfcaa0', // 触达
  '#d5b98a', // 意向
  '#cba876', // 方案
  '#c2955c', // 洽谈
  '#b8884a', // 试点
  '#a1743a', // 落地
  '#1e3a5f', // 续约 / 成交（藏蓝收尾，替代原青绿）
];
/** 归属人识别色（按 owner_user_id 稳定取色，行内徽章与筛选条同色；只取 navy/bronze 阶） */
const OWNER_PALETTE = [
  '#1e3a5f',
  '#a1743a',
  '#2c4d78',
  '#8a5f2e',
  '#5f81ad',
  '#c99b5f',
];
function ownerColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return OWNER_PALETTE[h % OWNER_PALETTE.length];
}

const CRM_KEYFRAMES = `
@keyframes crmCardIn { from { opacity: 0; translate: 0 10px; } to { opacity: 1; translate: 0 0; } }
@keyframes crmBarIn { from { opacity: 0; } to { opacity: 1; } }
`;

// ── 跟进/逾期口径（与后端 business.ts 的 isWonCustomer/isOverdueCustomer 一致）──
// 已成交（落地/续约/成交签约）与搁置流失的客户不再计入跟进与逾期预警。
const isWonCustomer = (c: Pick<CrmCustomer, 'lifecycle_stage' | 'stage'>) =>
  ['落地', '续约'].includes(c.lifecycle_stage || '') || c.stage === '成交签约';
const isWonOrClosed = (c: Pick<CrmCustomer, 'lifecycle_stage' | 'stage'>) =>
  isWonCustomer(c) || c.stage === '搁置流失';

/**
 * 私海口径（2026-11-05 回归 Odoo 语义）：**只看归属**。
 * 公海 = Odoo 侧无负责人；私海 = 有负责人。成交与否是「阶段」维度，
 * 由列表的阶段列表达（新建/已评估/提案/赢得），不再混进私海判定。
 *
 * 上午曾写成「私海 = 有负责人 且 未成交」，那是把两个维度耦在一起；
 * 按 Odoo 的实际行为（成交后负责人不变，商机仍在「我的」里、只是落在赢得列），
 * 这里恢复纯归属语义。
 */
const isActivePrivate = (c: Pick<CrmCustomer, 'pool'>) =>
  (c.pool || 'private') === 'private';

const LIFECYCLE_8 = [
  '线索',
  '初步接触',
  '需求确认',
  '方案报价',
  '商务谈判',
  '成交签约',
  '落地/续约',
  '搁置流失',
];

/** 列表展示用的阶段名：优先 Odoo 中文名，缺省回落到引擎阶段值。 */
const stageLabelOf = (
  c: Pick<CrmCustomer, 'stage_label' | 'odoo_stage_label' | 'odoo_stage_name' | 'stage'>,
) => c.stage_label || c.odoo_stage_label || c.odoo_stage_name || c.stage || '未设置';

/**
 * Odoo 阶段配色。阶段名由 Odoo 提供（线上是业务话术：初步接触/需求确认/方案报价/商务谈判/成交签约）。
 * 未登记的阶段落默认中性色，不假装认识它 —— 以后 Odoo 里加了新阶段，页面也不会崩。
 */
const ODOO_STAGE_BADGE: Record<string, string> = {
  初步接触: 'bg-slate-100 text-slate-700',
  需求确认: 'bg-sky-100 text-sky-700',
  方案报价: 'bg-amber-100 text-amber-700',
  商务谈判: 'bg-violet-100 text-violet-700',
  成交签约: 'bg-emerald-100 text-emerald-700',
};

/** 图表空态占位：淡色坐标轴骨架 + 居中提示，避免整块大白板 */
function ChartSkeleton({ hint }: { hint: string }) {
  return (
    <div className="mt-2.5 rounded-lg border border-dashed border-[#e8dfcf] bg-[#fcfaf5] px-3 py-4">
      <div className="space-y-2 opacity-55" aria-hidden="true">
        {[42, 66, 50, 78].map((w, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="h-1.5 w-8 shrink-0 rounded-full bg-[#eee5d5]" />
            <span
              className="h-1.5 rounded-full bg-[#f1e9db]"
              style={{ width: `${w}%` }}
            />
          </div>
        ))}
      </div>
      <p className="mt-2.5 text-center text-[11px] text-[#9a8f7b]">{hint}</p>
    </div>
  );
}

/** 滚动数值展示：fmt 接收滚动中的数字 */
function RollNum({
  value,
  fmt,
  className,
}: {
  value: number;
  fmt: (n: number) => string;
  className?: string;
}) {
  const n = useCountUp(value);
  return <span className={`tabular-nums ${className ?? ''}`}>{fmt(n)}</span>;
}

/** 紧凑 AI 动作小按钮（背调/纪要/方案…） */
function AiChip({
  icon: Icon,
  title,
  onClick,
  disabled,
}: {
  icon: typeof Radar;
  title: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-[#e8dfcf] bg-white text-[#8a5f2e] transition-colors hover:border-[#c9974f]/60 hover:bg-[#faf5ea] disabled:opacity-50"
    >
      <Icon className="size-3.5" />
    </button>
  );
}

/** 指标看板卡片定义 */
interface MetricDef {
  icon: typeof Anchor;
  label: string;
  value: number;
  fmt: (n: number) => string;
  sub: string;
  accent?: boolean;
  warn?: boolean;
}

type AgentKind =
  | 'followup-notes'
  | 'solution-draft'
  | 'sales-script'
  | 'quote-draft'
  | 'customer-research'
  | 'intent-assess';

interface CustomerForm {
  name: string;
  company_type: string;
  industry: string;
  region: string;
  contact_name: string;
  contact_title: string;
  contact_phone: string;
  source: string;
  /**
   * Odoo 阶段 id（`crm.stage.id`）。
   * 🔴 2026-11-05：原来这里是两个字符串字段（stage 存 Odoo 名、lifecycle_stage 存引擎名），
   *    保存时后端优先取 lifecycle_stage ⇒ 选「跟进阶段」被覆盖成 stage_id=1。
   *    现在只保留一个 stageId，提交时带上 `stage_id`，由后端精确写 crm.stage_id。
   */
  stageId: number | null;
  intent_product: string;
  budget_estimate: string;
  key_requirements: string;
  follow_up_records: string;
  next_follow_up_at: string;
  tags: string;
  business_profile: string;
  risk_notes_360: string;
  competitor_info: string;
  intent_level: string;
  deal_probability: number;
}

/**
 * CRM 一级视图（2026-11-05 重构，去掉阶段聚合层）。
 *
 * 🔴 改前 7 项混了三个维度：归属（我的客户/客户公海）、阶段聚合（商机跟进/成交档案）、
 *    全集（全部客户）。「商机跟进 + 成交档案」不是独立客户集合，而是把五个阶段从中切一刀：
 *    实测 7+1+3+0+1 = 12 = 全部客户，等于同一批数据两套切法。
 *    现在改成五个阶段各自成一级入口，聚合层删除。
 *
 * `stage:<Odoo 阶段中文名>` 是动态 key —— 阶段表由 Odoo 提供（`odooStages`），不写死数组，
 * 这样 Odoo 改名/增删一档，导航自动跟着变，不会出现"页面认识 5 档、实际有 6 档"的错位。
 */
type CrmStageView = `stage:${string}`;
type CrmView = 'all' | 'public' | 'customs' | CrmStageView;

/** 阶段视图 ↔ 阶段名 互转（前缀 `stage:`，避免和 all/public 撞名） */
const STAGE_VIEW_PREFIX = 'stage:';
const stageViewOf = (label: string): CrmStageView => `${STAGE_VIEW_PREFIX}${label}`;
const isStageView = (v: CrmView): v is CrmStageView => v.startsWith(STAGE_VIEW_PREFIX);
const stageLabelOfView = (v: CrmStageView): string => v.slice(STAGE_VIEW_PREFIX.length);

/** 一级导航的分组：归属类与阶段类在视觉上必须分开，否则又回到「混合显示」 */
type CrmNavGroup = 'root' | 'stage' | 'tail';

interface CrmNavItem {
  key: CrmView;
  label: string;
  description: string;
  icon: typeof Building2;
  group: CrmNavGroup;
  /** 成交档：视觉上要与其它四档区分（实心色 + 对勾） */
  won?: boolean;
}

/** 固定项（不含阶段）。阶段项由 `buildCrmNavItems` 从 Odoo 阶段表拼进来。 */
const CRM_FIXED_VIEWS: CrmNavItem[] = [
  {
    key: 'all',
    label: '我的客户',
    // 2026-11-05 二次调整（老牛）：取消「客户总览」，并把原「全部客户」收窄为「我负责的客户」。
    // 理由：他的实际视野就是自己跟的客户 + 公海 + 五个阶段，不需要"全公司所有客户"这种维度。
    description: '我负责的客户（私海）',
    icon: Layers,
    group: 'root',
  },
  {
    key: 'public',
    label: '客户公海',
    description: '待认领与待分配线索',
    icon: Waves,
    group: 'root',
  },
  {
    key: 'customs',
    label: '海关线索',
    description: '来自本机海关数据文件夹 · 仅本人可见',
    icon: Ship,
    group: 'tail',
  },
];

/** 阶段项图标按顺序取，纯装饰；不够就循环复用 */
const STAGE_ICONS = [Radio, ClipboardCheck, FileText, Handshake, BadgeCheck];

/**
 * 拼一级导航：固定项 + 五阶段。
 *
 * 🔴 阶段顺序**不能在前端排**：`OdooStage` 只有 id/name/label/is_won，没有 sequence。
 *    顺序由后端保证 —— `src/services/crm-odoo.ts:120` 的查询写死了
 *    `order: 'sequence asc, id asc'`，且 Odoo 的 id 是 1,2,3,7,4（商务谈判 id=7、sequence=4），
 *    所以**按 id 排是错的**，前端直接沿用后端顺序即可。
 */
function buildCrmNavItems(stages: OdooStage[]): CrmNavItem[] {
  const stageItems: CrmNavItem[] = stages.map((s, i) => {
    const label = s.label || s.name;
    return {
      key: stageViewOf(label),
      label,
      description: s.is_won
        ? `${label} · 已成交客户档案`
        : `${label} · 该阶段的在跟客户`,
      icon: STAGE_ICONS[i % STAGE_ICONS.length],
      group: 'stage' as CrmNavGroup,
      won: s.is_won === true,
    };
  });
  return [
    ...CRM_FIXED_VIEWS.filter((v) => v.group === 'root'),
    ...stageItems,
    ...CRM_FIXED_VIEWS.filter((v) => v.group === 'tail'),
  ];
}

const CRM_GROUP_TITLE: Record<CrmNavGroup, string | null> = {
  root: null,
  stage: '跟进阶段',
  tail: null,
};

const EMPTY_FORM: CustomerForm = {
  name: '',
  company_type: '其他',
  industry: '',
  region: '',
  contact_name: '',
  contact_title: '',
  contact_phone: '',
  source: '',
  stageId: null,
  intent_product: 'AI智能体部署',
  budget_estimate: '',
  key_requirements: '',
  follow_up_records: '',
  next_follow_up_at: '',
  tags: '',
  business_profile: '',
  risk_notes_360: '',
  competitor_info: '',
  intent_level: '中',
  deal_probability: 50,
};

/**
 * 经典版左侧视图导航：视图即入口，右侧内容随之切换（骨架与 ERP 侧栏一致）。
 *
 * 2026-11-05：改为按 `group` 渲染分组标题（root → 「跟进阶段」→ tail）。
 * 分组标题是这次改造的关键 —— 只把三项换成五项、不加分组，视觉上仍然是
 * 「归属 / 阶段 / 全集」一锅粥，等于没解决「混合显示」。
 */
function CrmSideNav({
  view,
  items,
  counts,
  trashed,
  onSelect,
  onToggleTrash,
}: {
  view: CrmView;
  items: CrmNavItem[];
  counts: Record<string, number>;
  trashed: boolean;
  onSelect: (view: CrmView) => void;
  onToggleTrash: () => void;
}) {
  return (
    <nav
      aria-label="CRM 客户视图"
      className="w-full shrink-0 rounded-xl border border-[#e8dfcf] bg-white p-2 lg:sticky lg:top-[79px] lg:w-56"
    >
      <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-[#9a8f7b]">
        客户视图
      </div>
      <div className="space-y-0.5">
        {items.map((item, idx) => {
          const Icon = item.icon;
          const isActive = !trashed && item.key === view;
          const groupTitle = CRM_GROUP_TITLE[item.group];
          // 分组标题只在每组第一条前出现一次
          const showTitle = !!groupTitle && items[idx - 1]?.group !== item.group;
          return (
            <div key={item.key}>
              {showTitle && (
                <div className="mt-2 px-2.5 pb-1 pt-2 text-[10.5px] font-medium tracking-wide text-[#9a8f7b]/90 first:mt-0">
                  {groupTitle}
                </div>
              )}
              <button
                type="button"
                onClick={() => onSelect(item.key)}
                aria-current={isActive ? 'page' : undefined}
                title={item.description}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                  isActive
                    ? 'bg-[#faf5ea] font-semibold text-[#a1743a] shadow-[inset_0_0_0_1px_rgba(201,151,79,0.45)]'
                    : 'text-[#4e463b] hover:bg-[#faf8f2] hover:text-[#a1743a]'
                }`}
              >
                <span
                  className={`grid size-6 shrink-0 place-items-center rounded-md ${
                    isActive
                      ? 'bg-[#a1743a] text-white'
                      : item.won
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-[#f3eadc] text-[#a1743a]'
                  }`}
                >
                  <Icon className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {/* 每项都带计数（原「客户总览」不需要计数，但该入口已取消） */}
                {!(item.key === 'customs' && counts[item.key] === 0) && (
                  <em
                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] not-italic tabular-nums ${
                      isActive
                        ? 'bg-white text-[#8a5f2e]'
                        : 'bg-[#f1eadf] text-[#8a6336]'
                    }`}
                  >
                    {trashed ? '—' : (counts[item.key] ?? 0)}
                  </em>
                )}
              </button>
            </div>
          );
        })}
      </div>
      <div className="mt-2 border-t border-[#e8dfcf]/70 pt-1.5">
        <button
          type="button"
          onClick={onToggleTrash}
          aria-pressed={trashed}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
            trashed
              ? 'bg-red-50 font-semibold text-red-600 shadow-[inset_0_0_0_1px_rgba(220,38,38,0.25)]'
              : 'text-[#9a8f7b] hover:bg-[#faf8f2] hover:text-[#4e463b]'
          }`}
        >
          <span
            className={`grid size-6 shrink-0 place-items-center rounded-md ${
              trashed ? 'bg-red-100 text-red-600' : 'bg-[#f3eadc] text-[#9a8f7b]'
            }`}
          >
            <Trash2 className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {trashed ? '返回客户列表' : '回收站'}
          </span>
        </button>
      </div>
      <p className="mt-2 border-t border-[#e8dfcf]/70 px-2.5 pb-1 pt-2 text-[10.5px] leading-relaxed text-[#9a8f7b]">
        {trashed
          ? '回收站仅显示已删除客户，可逐个恢复。'
          : (items.find((v) => v.key === view)?.description ?? '')}
      </p>
    </nav>
  );
}

/**
 * 客户总览：资产结构 + 待办预警 + 最近动态，一屏看完（原经典版首页）。
 *
 * 🔴 2026-11-05：老牛取消了这个入口，渲染处已删除。组件**故意保留并 export**：
 *    ① 它是完整的分析视图（指标卡/分布图/待办看板），删了要重写几百行；
 *    ② export 同时满足 `noUnusedLocals`，不必为了让 tsc 过而乱加忽略。
 *    要恢复：在 return 里加回
 *    `{!isNeo && !trashed && <CrmOverview customers={customers} metrics={crmMetricDefs}
 *      isAdmin={isAdmin} lifecycleCounts={lifecycleCounts} ownerSummaries={ownerSummaries}
 *      overdueCount={overdueCount} followUpBoard={followUpBoard} poolStrategy={poolStrategy}
 *      onOpenCustomer={setDetail} onGotoView={switchCrmView} onOpenStage={...}
 *      onCreate={openCreate} onRefresh={() => void loadCustomers()} />}`
 *    并给 CrmView 加回 `'overview'`。
 */
export function CrmOverview({
  customers,
  metrics,
  isAdmin,
  lifecycleCounts,
  ownerSummaries,
  overdueCount,
  followUpBoard,
  poolStrategy,
  onOpenCustomer,
  onGotoView,
  onOpenStage,
  onCreate,
  onRefresh,
}: {
  customers: CrmCustomer[];
  metrics: MetricDef[];
  isAdmin: boolean;
  lifecycleCounts: Record<string, number>;
  ownerSummaries: Array<{ id: string; name: string; count: number }>;
  overdueCount: number;
  followUpBoard: FollowUpBoardData | null;
  poolStrategy: PoolStrategy | null;
  onOpenCustomer: (c: CrmCustomer) => void;
  onGotoView: (view: CrmView) => void;
  onOpenStage: (stage: string) => void;
  /** 空态引导：走既有「新增客户」入口 */
  onCreate: () => void;
  /** 空态次要动作：重新拉取客户列表 */
  onRefresh: () => void;
}) {
  /** 停滞商机与管道看板同源（/api/business/crm/pipeline 的 14 天口径） */
  const [stagnant, setStagnant] = useState<{
    count: number;
    days: number;
  } | null>(null);

  useEffect(() => {
    api
      .get<{ stagnant_count: number; stagnant_days: number }>(
        '/api/business/crm/pipeline',
      )
      .then((d) =>
        setStagnant({ count: d.stagnant_count, days: d.stagnant_days }),
      )
      .catch(() => setStagnant(null));
  }, []);

  const total = customers.length;
  const publicCount = customers.filter(
    (c) => (c.pool || 'private') === 'public',
  ).length;
  // 私海 = 在跟客户（已成交/搁置流失不计）；成交数单独统计，口径不重叠
  const privateCount = customers.filter(isActivePrivate).length;
  const wonCount = customers.filter(isWonOrClosed).length;
  const noContactCount = customers.filter((c) => !c.contact_name).length;
  const newIn7 = customers.filter((c) => {
    const t = Date.parse(c.created_at || '');
    return !!t && Date.now() - t <= 7 * 86_400_000;
  }).length;

  /** 分桶 Top N：按字段取值计数，空值归入「未填写」 */
  const bucketTop = (pick: (c: CrmCustomer) => string, limit: number) => {
    const map = new Map<string, number>();
    customers.forEach((c) => {
      const key = (pick(c) || '').trim() || '未填写';
      map.set(key, (map.get(key) || 0) + 1);
    });
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([label, count]) => ({ label, count }));
  };
  const regionRows = bucketTop((c) => c.region, 6);
  const industryRows = bucketTop((c) => c.industry, 3);
  const recentRows = [...customers]
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
    .slice(0, 6);

  const maxOwner = ownerSummaries[0]?.count || 1;
  const maxRegion = regionRows[0]?.count || 1;

  const card = 'rounded-xl border border-[#e8dfcf] bg-white p-3.5';
  const cardHead = 'flex items-center gap-1.5 text-xs font-bold text-[#3d3427]';
  const barTrack = 'h-1.5 flex-1 overflow-hidden rounded-full bg-[#f3eadc]';

  /** 需要关注：计数为 0 的项不占位置 */
  const attentionRows = [
    {
      key: 'overdue',
      icon: BellRing,
      label: '跟进计划已逾期',
      desc: '下次跟进时间已过',
      n: overdueCount,
      view: 'all' as CrmView,
      warn: true,
    },
    {
      key: 'task',
      icon: CalendarClock,
      label: '今日待跟进任务',
      desc: followUpBoard?.overdue
        ? `其中已逾期 ${followUpBoard.overdue} 项`
        : '按计划联系客户',
      n: followUpBoard?.dueToday || 0,
      view: 'all' as CrmView,
      warn: true,
    },
    {
      key: 'stagnant',
      icon: AlertTriangle,
      label: `商机停滞超 ${stagnant?.days ?? 14} 天`,
      desc: '私海商机长期无动作',
      n: stagnant?.count || 0,
      // 2026-11-05：原指向已删除的「商机跟进」聚合视图。
      // 停滞预警不再有自己的入口，改为回到全部客户由用户自行筛阶段
      // （这条告警本身只是计数提醒，不承担"只看停滞的"能力）。
      view: 'all' as CrmView,
      warn: true,
    },
    {
      key: 'recycle',
      icon: Anchor,
      label: '公海待到期待回收',
      desc: '已过回收日仍无人推进',
      n: poolStrategy?.overdue.length || 0,
      view: 'public' as CrmView,
      warn: true,
    },
    {
      key: 'contact',
      icon: UserRound,
      label: '缺联系人信息',
      desc: '档案里没有联系人姓名',
      n: noContactCount,
      view: 'all' as CrmView,
      warn: false,
    },
  ].filter((r) => r.n > 0);

  return (
    <div className="space-y-4">
      {/* 经营指标 ×8 —— 0 值时降低视觉权重，并给出「客户总数」口径说明 */}
      <section className="rounded-xl border border-[#e8dfcf] bg-white p-3">
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs font-bold text-[#3d3427]">经营指标</span>
          <span className="text-[10.5px] text-[#9a8f7b]">
            公海 / 私海 · 金额按成交概率加权
          </span>
          <span className="ml-auto flex items-center gap-1 text-[10.5px] text-[#9a8f7b]">
            {total === 0 ? (
              <>
                <span className="tabular-nums">客户总数 0</span>
                <span className="text-[#c9bda4]">·</span>
                <span>尚未录入客户，先建第一条</span>
              </>
            ) : (
              <span className="tabular-nums">客户总数 {total}</span>
            )}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 2xl:grid-cols-8">
          {metrics.map((m, i) => {
            const isZero = m.value === 0;
            return (
              <div
                key={m.label}
                className={`rounded-xl border p-3 transition-all duration-300 hover:-translate-y-0.5 ${
                  isZero
                    ? 'border-[#ece5d7] bg-[#fdfbf6] hover:border-[#c9974f]/40'
                    : 'border-[#e8dfcf] bg-white hover:border-[#c9974f]/60 hover:shadow-[0_6px_18px_rgba(161,116,58,0.14)]'
                }`}
                style={{
                  animation: 'crmCardIn 0.5s ease both',
                  animationDelay: `${i * 60}ms`,
                }}
              >
                <div className="flex items-center justify-between">
                  <m.icon
                    className={`size-4 ${isZero ? 'text-[#c3b7a2]' : 'text-[#a1743a]'}`}
                  />
                  {m.warn && (
                    <span className="relative flex size-2">
                      <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-500/60" />
                      <span className="relative inline-flex size-2 rounded-full bg-amber-500" />
                    </span>
                  )}
                </div>
                <div
                  className={`mt-1.5 text-[20px] leading-none tabular-nums ${
                    isZero
                      ? 'font-medium text-[#b6ab97]'
                      : m.warn
                        ? 'font-bold text-amber-600'
                        : m.accent
                          ? 'font-bold text-[#8a5f2e]'
                          : 'font-bold text-[#a1743a]'
                  }`}
                >
                  <RollNum value={m.value} fmt={m.fmt} />
                </div>
                <div
                  className={`mt-1.5 text-[11px] font-medium ${isZero ? 'text-[#867c6c]' : 'text-[#3d3427]'}`}
                >
                  {m.label}
                </div>
                <div className="text-[9.5px] text-[#9a8f7b]">{m.sub}</div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 零客户空态引导：不遮挡左侧视图菜单与上方 KPI */}
      {total === 0 && (
        <section className="rounded-xl border border-dashed border-[#d9ccb6] bg-[#fcfaf4] px-5 py-6">
          <div className="flex flex-col items-center gap-3 text-center sm:flex-row sm:items-start sm:text-left">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-[#e8dfcf] bg-white text-[#a1743a]">
              <Building2 className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#3d3427]">
                还没有客户档案
              </p>
              <p className="mt-1 text-xs leading-5 text-[#8a8175]">
                客户是公海/私海、生命周期、地区与跟进计划的唯一数据源。建好第一条客户，这一页的指标、分布图和待办提醒就会自动开始统计。
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
              <Button size="sm" onClick={onCreate}>
                <Plus className="size-4" />
                新建客户
              </Button>
              <Button size="sm" variant="outline" onClick={onRefresh}>
                <RotateCcw className="size-4" />
                刷新数据
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* 资产结构：生命周期 / 归属（资产） / 地区 */}
      <div className="grid gap-3 lg:grid-cols-3">
        <section className={card}>
          <div className={cardHead}>
            <Target className="size-3.5 text-[#a1743a]" />
            生命周期分布
            <span className="ml-auto text-[10px] font-normal text-[#9a8f7b]">
              点击进列表
            </span>
          </div>
          {total === 0 ? (
            <ChartSkeleton hint="暂无客户，录入后按阶段自动统计" />
          ) : (
          <ul className="mt-2.5 space-y-1.5">
            {LIFECYCLE_STAGES.map((s, i) => {
              const n = lifecycleCounts[s] || 0;
              const pct = total ? (n / total) * 100 : 0;
              return (
                <li key={s}>
                  <button
                    type="button"
                    onClick={() => onOpenStage(s)}
                    title={`查看「${s}」的 ${n} 个客户`}
                    className="flex w-full items-center gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-[#faf8f2]"
                  >
                    <span className="w-10 shrink-0 text-[11px] text-[#4e463b]">
                      {s}
                    </span>
                    <span className={barTrack}>
                      <span
                        className="block h-full rounded-full"
                        style={{
                          width: `${n > 0 ? Math.max(pct, 3) : 0}%`,
                          background: STAGE_COLORS[i],
                        }}
                      />
                    </span>
                    <span className="w-16 shrink-0 text-right text-[11px] tabular-nums text-[#8a5f2e]">
                      {n}
                      <span className="ml-1 text-[9.5px] text-[#9a8f7b]">
                        {pct.toFixed(0)}%
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          )}
          <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-[#e8dfcf]/70 pt-2 text-[10.5px] text-[#9a8f7b]">
            <span>私海 {privateCount}</span>
            <span>公海 {publicCount}</span>
            <span>近 7 天新增 {newIn7}</span>
          </div>
        </section>

        <section className={card}>
          <div className={cardHead}>
            <UserRound className="size-3.5 text-[#a1743a]" />
            {isAdmin && ownerSummaries.length > 0 ? '归属分布' : '资产结构'}
            <span className="ml-auto text-[10px] font-normal text-[#9a8f7b]">
              {isAdmin && ownerSummaries.length > 0
                ? `共 ${ownerSummaries.length} 人`
                : '公海 / 私海'}
            </span>
          </div>
          {total === 0 ? (
            <ChartSkeleton hint="暂无客户，私海 / 公海结构会在这里呈现" />
          ) : isAdmin && ownerSummaries.length > 0 ? (
            <ul className="mt-2.5 space-y-1.5">
              {ownerSummaries.slice(0, 6).map((o) => (
                <li key={o.id} className="flex items-center gap-2">
                  <span
                    className="w-16 shrink-0 truncate text-[11px] text-[#4e463b]"
                    title={o.name}
                  >
                    {o.name}
                  </span>
                  <span className={barTrack}>
                    <span
                      className="block h-full rounded-full"
                      style={{
                        width: `${(o.count / maxOwner) * 100}%`,
                        background: ownerColor(o.id),
                      }}
                    />
                  </span>
                  <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-[#8a5f2e]">
                    {o.count}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-3 space-y-2.5">
              {[
                { label: '我的私海', n: privateCount, color: '#1e3a5f' },
                { label: '公海可认领', n: publicCount, color: '#c9974f' },
                { label: '已成交', n: wonCount, color: '#5b6b4a' },
              ].map((row) => (
                <div key={row.label} className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px] text-[#4e463b]">
                    {row.label}
                  </span>
                  <span className={barTrack}>
                    <span
                      className="block h-full rounded-full"
                      style={{
                        width: `${total ? (row.n / total) * 100 : 0}%`,
                        background: row.color,
                      }}
                    />
                  </span>
                  <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-[#8a5f2e]">
                    {row.n}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-[#e8dfcf]/70 pt-2 text-[10.5px] text-[#9a8f7b]">
            <span>缺联系人 {noContactCount}</span>
            {poolStrategy && <span>公海共 {poolStrategy.pool_total}</span>}
          </div>
        </section>

        <section className={card}>
          <div className={cardHead}>
            <Radar className="size-3.5 text-[#a1743a]" />
            地区分布
            <span className="ml-auto text-[10px] font-normal text-[#9a8f7b]">
              Top 6
            </span>
          </div>
          {total === 0 ? (
            <ChartSkeleton hint="暂无地区数据，客户录入地区后自动归集" />
          ) : (
            <ul className="mt-2.5 space-y-1.5">
              {regionRows.map((r) => (
                <li key={r.label} className="flex items-center gap-2">
                  <span
                    className="w-16 shrink-0 truncate text-[11px] text-[#4e463b]"
                    title={r.label}
                  >
                    {r.label}
                  </span>
                  <span className={barTrack}>
                    <span
                      className="block h-full rounded-full bg-[#c9974f]"
                      style={{ width: `${(r.count / maxRegion) * 100}%` }}
                    />
                  </span>
                  <span className="w-8 shrink-0 text-right text-[11px] tabular-nums text-[#8a5f2e]">
                    {r.count}
                  </span>
                </li>
              ))}
              {regionRows.length === 0 && (
                <li className="text-[11px] text-[#9a8f7b]">暂无地区数据</li>
              )}
            </ul>
          )}
          {industryRows.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[#e8dfcf]/70 pt-2">
              <span className="text-[10.5px] text-[#9a8f7b]">行业</span>
              {industryRows.map((r) => (
                <span
                  key={r.label}
                  className="max-w-full truncate rounded-full bg-[#f3eadc] px-2 py-0.5 text-[10px] text-[#8a5f2e]"
                  title={r.label}
                >
                  {r.label} {r.count}
                </span>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 需要关注 + 最近新增 */}
      <div className="grid gap-3 xl:grid-cols-2">
        <section className={card}>
          <div className={cardHead}>
            <AlertTriangle className="size-3.5 text-amber-500" />
            需要关注
          </div>
          {attentionRows.length === 0 ? (
            <p className="mt-2 text-[11px] text-[#4a7c59]">
              {total === 0
                ? '尚无客户，跟进提醒会在建立客户档案与跟进计划后出现。'
                : '暂无逾期、停滞与待回收，客户跟进节奏正常。'}
            </p>
          ) : (
            <ul className="mt-2 space-y-1">
              {attentionRows.map((r) => {
                const Icon = r.icon;
                return (
                  <li key={r.key}>
                    <button
                      type="button"
                      onClick={() => onGotoView(r.view)}
                      className="flex w-full items-center gap-2 rounded-lg border border-[#e8dfcf] px-2.5 py-1.5 text-left transition-colors hover:border-[#c9974f]/60 hover:bg-[#faf8f2]"
                    >
                      <Icon
                        className={`size-3.5 shrink-0 ${
                          r.warn ? 'text-amber-500' : 'text-[#a1743a]'
                        }`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11.5px] font-medium text-[#3d3427]">
                          {r.label}
                        </span>
                        <span className="block truncate text-[10px] text-[#9a8f7b]">
                          {r.desc}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                          r.warn
                            ? 'bg-amber-50 text-amber-600'
                            : 'bg-[#f3eadc] text-[#8a5f2e]'
                        }`}
                      >
                        {r.n}
                      </span>
                      <ChevronRight className="size-3.5 shrink-0 text-[#c9974f]" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className={card}>
          <div className={cardHead}>
            <Sparkles className="size-3.5 text-[#a1743a]" />
            最近新增客户
            <span className="ml-auto text-[10px] font-normal text-[#9a8f7b]">
              近 7 天 {newIn7} 家
            </span>
          </div>
          <ul className="mt-2 space-y-0.5">
            {recentRows.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => onOpenCustomer(c)}
                  title="查看客户 360° 全景档案"
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#faf8f2]"
                >
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={{
                      background:
                        STAGE_COLORS[
                          Math.max(
                            0,
                            (LIFECYCLE_STAGES as readonly string[]).indexOf(
                              c.lifecycle_stage || '线索',
                            ),
                          )
                        ],
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-[#3d3427]">
                    {c.name}
                  </span>
                  {c.region && (
                    <span className="shrink-0 text-[10px] text-[#9a8f7b]">
                      {c.region}
                    </span>
                  )}
                  {c.source && (
                    <span
                      className="max-w-[88px] shrink-0 truncate rounded-full bg-[#f3eadc] px-1.5 py-0.5 text-[9.5px] text-[#8a5f2e]"
                      title={c.source}
                    >
                      {c.source}
                    </span>
                  )}
                  <span className="shrink-0 text-[10px] tabular-nums text-[#9a8f7b]">
                    {(c.created_at || '').slice(0, 10)}
                  </span>
                </button>
              </li>
            ))}
            {recentRows.length === 0 && (
              <li className="px-2.5 py-1">
                <div className="rounded-lg border border-dashed border-[#e8dfcf] bg-[#fcfaf5] px-3 py-3 text-center">
                  <p className="text-[11px] text-[#9a8f7b]">
                    暂无客户档案 · 新建后这里显示最近新增
                  </p>
                  <button
                    type="button"
                    onClick={onCreate}
                    className="mt-1.5 text-[11px] font-medium text-[#1e3a5f] transition-colors hover:text-[#a1743a]"
                  >
                    去新建客户
                  </button>
                </div>
              </li>
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}

export function CrmPage() {
  const { uiStyle } = useUiStyle();
  const isNeo = uiStyle === 'neo';
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { pathname, state: navState } = useLocation();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const myId = useAuthStore((s) => s.user?.id);
  /** 可编辑某客户：管理员任意；员工仅自己的客户 */
  const canEditCustomer = (
    c: Pick<CrmCustomer, 'owner_user_id'> | null | undefined,
  ) => !!c && (isAdmin || c.owner_user_id === myId);
  const {
    customers,
    crmStats,
    odooStages,
    customersLoading,
    loadCustomers,
    claimCustomer,
    releaseCustomer,
    assignCustomer,
    createCustomer,
    updateCustomer,
    deleteCustomer,
    restoreCustomer,
    proposals,
    loadProposals,
    projects,
    loadProjects,
  } = useBusinessStore();

  const [query, setQuery] = useState('');
  /**
   * 默认视图（2026-11-05 二次调整）。
   * 「客户总览」已取消，默认落到「我的客户」（`all` = 我负责的私海客户）——
   * 这是业务上真正每天要看的入口。阶段项是动态的，初始化时 `odooStages` 还没回来，
   * 所以不能把默认值设成某个 `stage:` key。
   */
  const [crmView, setCrmView] = useState<CrmView>('all');
  // 阶段筛选已取消（2026-11-05 二次调整）：一级导航即阶段，不再有第二个阶段入口
  const [lifecycleFilter, setLifecycleFilter] = useState<string>('all');
  const [poolFilter, setPoolFilter] = useState<'all' | 'public' | 'private'>(
    'all',
  );
  const [ownerFilter, setOwnerFilter] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CrmCustomer | null>(null);
  const [form, setForm] = useState<CustomerForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
  /** 360° 详情抽屉 */
  const [detail, setDetail] = useState<CrmCustomer | null>(null);
  /** 海关线索待确认数（本机库，由 CustomsLeadsPanel 回传；null = 还没读到） */
  const [customsPending, setCustomsPending] = useState<number | null>(null);
  const selectedCustomerId = searchParams.get('customer');
  useEffect(() => {
    if (!isNeo || !selectedCustomerId) return;
    const customer = customers.find((c) => c.id === selectedCustomerId);
    if (customer) setDetail(customer);
  }, [isNeo, selectedCustomerId, customers]);
  /** 转移目标选择弹窗 */
  const [assignTarget, setAssignTarget] = useState<CrmCustomer | null>(null);
  /** 批量转移（客户列表勾选后触发）：待转移的客户 id */
  const [bulkTarget, setBulkTarget] = useState<string[] | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [userOptions, setUserOptions] = useState<
    { id: string; username: string; role: string }[]
  >([]);
  /** 回收站视图：仅显示软删客户 */
  const [trashed, setTrashed] = useState(false);
  /** 今日跟进看板（跟进任务汇总 + 待办列表） */
  const [followUpBoard, setFollowUpBoard] =
    useState<FollowUpBoardData | null>(null);
  /** 商机管道看板 / 公海策略（批三）。?view=kanban 可直达看板（二级 tab 商机管道入口，docs/137） */
  const [viewMode, setViewMode] = useState<'list' | 'kanban'>(
    pathname === '/crm/opportunities' || searchParams.get('view') === 'kanban' ? 'kanban' : 'list',
  );
  const [poolStrategy, setPoolStrategy] = useState<PoolStrategy | null>(null);
  /**
   * 【docs/137 第二轮】原型四个标签 = 四个独立 URL 页面：
   *   /crm 工作台 · /crm/customers 客户列表 · /crm/pool 客户公海 · /crm/opportunities 商机管道
   * 四路由都渲染本组件，按 pathname 派生视图；仅在路径变化时同步，不干扰页面内部 tab 手动切换。
   */
  /**
   * 【第三轮】当前 CRM 页面 key：决定渲染哪一页主体，也决定悬浮栏右侧的操作集合
   * （工作台 新建客户/导入 · 客户列表 导入/导出/新建客户 · 公海 公海规则 · 商机 新建商机）。
   */
  const crmPage: CrmPageKey = pathname.startsWith('/crm/customers')
    ? 'customers'
    : pathname === '/crm/pool'
      ? 'pool'
      : pathname === '/crm/opportunities'
        ? 'opportunities'
        : 'workbench';
  useEffect(() => {
    if (pathname === '/crm/pool') {
      setCrmView('public');
      setViewMode('list');
    } else if (pathname === '/crm/opportunities') {
      setViewMode('kanban');
    } else if (pathname === '/crm/customers') {
      setCrmView('all');
      setViewMode('list');
    } else {
      setCrmView('all');
      setViewMode('list');
    }
  }, [pathname]);

  /**
   * 【docs/145 §2.0】原型把「新建客户」做成独立 URL（`/crm/customers/new`，
   * 函数 `newCustomerPage`）。我们的新建客户是一个 Dialog，没有独立页 ——
   * 所以这条 URL 走 `<Navigate state={{ newCustomer: true }}>` 回到列表页，
   * 由这里把表单打开。做完关掉就停在列表，不留一个假的 /new 页。
   */
  useEffect(() => {
    if ((navState as { newCustomer?: boolean } | null)?.newCustomer) {
      setEditing(null);
      setForm(EMPTY_FORM);
      setDialogOpen(true);
    }
  }, [navState]);

  const loadFollowUpBoard = useMemo(() => {
    return () => {
      api
        .get<{ due_today: number; overdue: number; open_total: number }>(
          '/api/business/follow-ups/summary',
        )
        .then((s) =>
          api
            .get<{ follow_ups: FollowUpItem[] }>(
              '/api/business/follow-ups?limit=50',
            )
            .then((d) =>
              setFollowUpBoard({
                dueToday: s.due_today,
                overdue: s.overdue,
                openTotal: s.open_total,
                items: d.follow_ups || [],
              }),
            ),
        )
        .catch(() => {});
    };
  }, []);

  useEffect(() => {
    loadFollowUpBoard();
  }, [loadFollowUpBoard]);

  useEffect(() => {
    api
      .get<PoolStrategy>('/api/business/crm/pool/strategy')
      .then((d) => setPoolStrategy(d))
      .catch(() => {});
  }, []);

  const completeFollowUp = async (id: string) => {
    try {
      await api.post(`/api/business/follow-ups/${id}/complete`, {});
      toast.success('已完成跟进');
      loadFollowUpBoard();
    } catch {
      toast.error('操作失败');
    }
  };

  const toggleTrash = () => {
    const next = !trashed;
    setTrashed(next);
    if (next) {
      // 「客户总览」已取消，回收站不再需要切回某个视图；只清筛选条件。
      if (isNeo) setOwnerFilter('');
      setPoolFilter('all');
      setLifecycleFilter('all');
    }
    loadCustomers({ trashed: next });
  };

  const handleRestore = async (c: CrmCustomer) => {
    const ok = await restoreCustomer(c.id);
    if (ok) {
      toast.success(`「${c.name}」已恢复`);
      // 回收站视图下必须带着 trashed 参数重载，否则恢复的那条仍留在列表里
      void loadCustomers(trashed ? { trashed: true } : undefined);
    } else toast.error('恢复失败');
  };

  // admin 打开转移弹窗（单个 / 批量）时拉取用户列表
  useEffect(() => {
    if ((!assignTarget && !bulkTarget) || userOptions.length > 0) return;
    api
      .get<{ users: { id: string; username: string; role: string }[] }>(
        '/api/admin/users?pageSize=100',
      )
      .then((d) => setUserOptions(d.users || []))
      .catch(() => toast.error('用户列表加载失败'));
  }, [assignTarget, bulkTarget, userOptions.length]);

  useEffect(() => {
    loadCustomers();
    loadProposals();
    loadProjects();
  }, [loadCustomers, loadProposals, loadProjects]);

  /**
   * 阶段下拉选项已随「全部阶段」筛选一起删除（2026-11-05 二次调整）。
   * 一级导航本身就是阶段，再摆一个阶段下拉是同一维度的两套入口。
   * 如需恢复：`odooStages.map(s => s.name)` 即可，兜底逻辑见 git 历史。
   */

  const filtered = useMemo(() => {
    return customers.filter((c) => {
      // 「我的客户」= 我负责的私海客户（2026-11-05 二次调整）。
      // 原「全部客户」不再保留全集视图 —— 老牛的实际视野就是自己跟的客户 + 公海 + 五阶段。
      // 判定沿用原 `mine` 视图口径：归属是 private 且负责人是我。
      if (
        crmView === 'all' &&
        (!isActivePrivate(c) || c.owner_user_id !== myId)
      )
        return false;
      if (crmView === 'public' && (c.pool || 'private') !== 'public')
        return false;
      // 阶段视图（2026-11-05）：按 Odoo 阶段名精确匹配。
      // 用 `stageLabelOf` 而不是 `lifecycle_stage` —— 后者是引擎的 7 档模型，
      // 其中「已开发/洽谈/续约」永远为 0，拿它当五阶段口径迟早对不上。
      if (isStageView(crmView) && stageLabelOf(c) !== stageLabelOfView(crmView))
        return false;
      // 私海胶囊同样按"在跟"口径：已成交不再混在私海里
      if (poolFilter === 'private' && !isActivePrivate(c)) return false;
      if (poolFilter === 'public' && (c.pool || 'private') !== 'public')
        return false;
      if (ownerFilter && c.owner_user_id !== ownerFilter) return false;
      // 🔴 2026-11-25（docs/172）：原来比的是 `c.lifecycle_stage`，而该字段装的是
      //   **Odoo 阶段名**（新建/已评估/提案/赢得），筛选条给的却是引擎 7 档名
      //   （线索/已开发/…）。两者永不相等 ⇒ 点任何阶段都得到空列表。
      //   改成和上面阶段视图同一口径（`stageLabelOf`）。
      if (lifecycleFilter !== 'all' && stageLabelOf(c) !== lifecycleFilter)
        return false;
      if (!query.trim()) return true;
      const q = query.trim().toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        (c.contact_name || '').toLowerCase().includes(q) ||
        (c.industry || '').toLowerCase().includes(q) ||
        (c.region || '').toLowerCase().includes(q)
      );
    });
  }, [
    customers,
    crmView,
    myId,
    query,
    lifecycleFilter,
    poolFilter,
    ownerFilter,
  ]);

  /**
   * 一级导航计数（2026-11-05 改口径）。
   *
   * `Record<string, number>` 而不是 `Record<CrmView, number>`：阶段 key 是动态的
   * （`stage:<Odoo 阶段名>`），无法用字面量对象穷尽。代价是丢了一点类型安全，
   * 但换来「Odoo 加一档阶段，导航和计数自动跟上」。
   *
   * 🔴 阶段计数**按 `stageLabelOf`**（Odoo 阶段名）算，不能再借 lifecycle_stage 中转 ——
   *    引擎那 7 档里「已开发/洽谈/续约」永远是 0，两边只是恰好 1:1 映射。
   */
  const crmViewCounts = useMemo(() => {
    const counts: Record<string, number> = {
      // 「我的客户」= 我负责的私海客户，与 filtered 里的判定保持一致
      all: customers.filter(
        (c) => isActivePrivate(c) && c.owner_user_id === myId,
      ).length,
      public: customers.filter((c) => (c.pool || 'private') === 'public').length,
      // 海关线索的待确认数来自本机库（面板加载后回传）；未知时按 0 处理，不编造
      customs: customsPending ?? 0,
    };
    for (const c of customers) {
      const k = stageViewOf(stageLabelOf(c));
      counts[k] = (counts[k] || 0) + 1;
    }
    return counts;
  }, [customers, myId, customsPending]);

  const switchCrmView = (view: CrmView) => {
    setCrmView(view);
    setQuery('');
    setLifecycleFilter('all');
    setPoolFilter('all');
    setOwnerFilter('');
    if (trashed) {
      setTrashed(false);
      void loadCustomers();
    }
  };

  /** 一级导航全量项（固定项 + 五阶段），Neo 顶部 Tab 与经典版侧栏共用同一份 */
  const crmNavItems = useMemo(() => buildCrmNavItems(odooStages), [odooStages]);

  /** 当前视图的展示名（含动态阶段项，不能只查固定项表） */
  const currentViewLabel = useMemo(() => {
    const hit = crmNavItems.find((v) => v.key === crmView);
    if (hit) return hit.label;
    // 阶段表还没加载完时，从 key 里还原名字，避免顶部标签空白
    return isStageView(crmView) ? stageLabelOfView(crmView) : '客户';
  }, [crmNavItems, crmView]);

  /**
   * Neo 顶部视图 Tab。与左侧导航同一份顺序（固定项 → 五阶段 → 海关线索）。
   * 「海关线索」本机待确认数未知时不留一个假 0。
   *
   * `group` 交给 NeoToolbar 渲染竖分隔 + 组标题：9 个 tab 并排时不分组，
   * 归属类和阶段类又糊成一排，「混合显示」等于没解决。
   */
  const crmToolbarItems = useMemo(
    () =>
      crmNavItems
        // 【docs/137 第二轮】「客户公海」已上移到悬浮栏作为独立页面（/crm/pool），
        // 页面内工具栏不再重复一项，避免 URL 与高亮不同步。
        .filter((item) => !(isNeo && item.key === 'public'))
        .map((item) => {
          const unknown = item.key === 'customs' && (customsPending ?? 0) === 0;
          return {
            ...item,
            count: unknown ? undefined : crmViewCounts[item.key],
            group: CRM_GROUP_TITLE[item.group] ?? undefined,
          };
        }),
    [crmNavItems, crmViewCounts, customsPending, isNeo],
  );

  /** 归属人汇总（admin 视角：按人分桶，配合归属筛选条） */
  const ownerSummaries = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    customers.forEach((c) => {
      if (!c.owner_user_id) return;
      const cur = map.get(c.owner_user_id);
      if (cur) cur.count += 1;
      else
        map.set(c.owner_user_id, {
          id: c.owner_user_id,
          name: c.owner_name || '未知',
          count: 1,
        });
    });
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [customers]);

  const overdueCount = useMemo(
    () =>
      customers.filter(
        (c) =>
          !!c.next_follow_up_at &&
          new Date(c.next_follow_up_at) < new Date() &&
          !isWonOrClosed(c),
      ).length,
    [customers],
  );


  /* ───── 工作台（`/crm`）派生数据：阶段分布 / 客户来源 / 今日待跟进 / 团队动态 ─────
   * 原型是假数据常量，这里一律从真实 `customers` 聚合；没有数据源的字段不展示。 */
  const workbenchStageRows = useMemo(() => {
    // 原型 `STAGE_ORDER` 的 8 阶段生命周期，是业务口径；本组织 Odoo 目前只建了 4 个。
    // 未配置的阶段照样占位（显示 0 + 虚线框 +「Odoo 未建此阶段」），
    // 不把它们悄悄删掉 —— 否则"8 阶段生命周期"这件事在界面上就消失了。
    const configured = new Set(odooStages.map((s) => s.label));
    const extra = Array.from(new Set(customers.map((c) => stageLabelOf(c)))).filter(
      (label) => !LIFECYCLE_8.includes(label),
    );
    const labels = [...LIFECYCLE_8, ...extra];
    return labels.map((label) => {
      const rows = customers.filter((c) => stageLabelOf(c) === label);
      return {
        key: label,
        label,
        count: rows.length,
        weightedWan: rows.reduce(
          (s, c) =>
            s + parseBudgetWan(c.budget_estimate) * ((c.deal_probability ?? 0) / 100),
          0,
        ),
        configured: configured.has(label),
      };
    });
  }, [odooStages, customers]);

  /** 全量客户加权预估金额（万元）：工作台第 3 张 KPI，与阶段格同口径 */
  const workbenchWeightedWan = useMemo(
    () =>
      customers.reduce(
        (s, c) => s + parseBudgetWan(c.budget_estimate) * ((c.deal_probability ?? 0) / 100),
        0,
      ),
    [customers],
  );

  const workbenchSourceRows = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of customers) {
      const key = (c.source || '').trim() || '未记录';
      map.set(key, (map.get(key) || 0) + 1);
    }
    const total = customers.length || 1;
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, count]) => ({
        label,
        count,
        pct: Math.round((count / total) * 100),
      }));
  }, [customers]);

  const workbenchFollowUps = useMemo(() => {
    const now = Date.now();
    const horizon = now + 3 * 86_400_000;
    return customers
      .filter(
        (c) =>
          isActivePrivate(c) &&
          !!c.next_follow_up_at &&
          !isWonOrClosed(c) &&
          new Date(c.next_follow_up_at).getTime() <= horizon,
      )
      .sort((a, b) => a.next_follow_up_at.localeCompare(b.next_follow_up_at))
      .slice(0, 5)
      .map((c) => {
        const at = new Date(c.next_follow_up_at);
        const overdue = at.getTime() < now;
        const days = Math.max(1, Math.ceil((now - at.getTime()) / 86_400_000));
        return {
          id: c.id,
          name: c.name,
          contact: c.contact_name || c.contact_phone || '',
          stage: stageLabelOf(c),
          when: overdue
            ? `逾期 ${days} 天`
            : `${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`,
          overdue,
        };
      });
  }, [customers]);

  const workbenchActivities = useMemo(
    () =>
      customers
        .filter((c) => !c.deleted_at)
        .slice()
        .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
        .slice(0, 5)
        .map((c) => ({
          id: c.id,
          title: `${c.owner_name || '系统'} · 「${c.name}」`,
          meta: `${stageLabelOf(c)} · ${(c.updated_at || '').slice(0, 16).replace('T', ' ') || '时间未记录'}`,
        })),
    [customers],
  );

  /** 客户列表：团队私海条数（回收站未加载时不编 0） */
  const teamCustomerCount = useMemo(
    () => customers.filter((c) => isActivePrivate(c)).length,
    [customers],
  );


  /**
   * 阶段名清单（Odoo 提供，动态）。
   *
   * 🔴 2026-11-25（docs/172）：下面「阶段分布条 / 阶段筛选条 / 客户卡色条」原来遍历
   *   引擎 7 档常量 `LIFECYCLE_STAGES`（线索/已开发/意向/方案/洽谈/落地/续约），
   *   但客户身上的 `lifecycle_stage` 装的是 Odoo 阶段名（新建/已评估/提案/赢得），
   *   于是三处同时失灵：分布条恒空、筛选条 7 个计数全 0 且点了空列表、色条恒第 1 色。
   *   `LIFECYCLE_STAGES` 仍被未渲染的 `CrmOverview` 引用（文档 24 决定保留），
   *   所以常量本身不删，此页改用 Odoo 阶段名。
   */
  const stageNames = useMemo(() => odooStages.map((s) => s.label), [odooStages]);

  /** 阶段分布统计（按 Odoo 阶段名，与筛选/导航同口径） */
  const lifecycleCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const st of odooStages) counts[st.label] = 0;
    for (const c of customers) {
      const stage = stageLabelOf(c);
      counts[stage] = (counts[stage] || 0) + 1;
    }
    return counts;
  }, [customers, odooStages]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (c: CrmCustomer) => {
    setEditing(c);
    setForm({
      name: c.name,
      company_type: c.company_type || '其他',
      industry: c.industry || '',
      region: c.region || '',
      contact_name: c.contact_name || '',
      contact_title: c.contact_title || '',
      contact_phone: c.contact_phone || '',
      source: c.source || '',
      stageId: c.odoo_stage_id ?? null,
      intent_product: c.intent_product || 'AI智能体部署',
      budget_estimate: c.budget_estimate || '',
      key_requirements: c.key_requirements || '',
      follow_up_records: c.follow_up_records || '',
      next_follow_up_at: (c.next_follow_up_at || '').slice(0, 10),
      tags: (c.tags || []).join('、'),
      business_profile: c.business_profile || '',
      risk_notes_360: c.risk_notes_360 || '',
      competitor_info: c.competitor_info || '',
      intent_level: c.intent_level || '中',
      deal_probability: c.deal_probability ?? 50,
    });
    setDialogOpen(true);
  };

  /**
   * 【docs/137 第二轮 + 第三轮】把悬浮栏（BusinessSubNav）的操作注册进来。
   *
   * 按钮渲染在 AppLayout 的全局悬浮栏里，行为函数属于本页（懒加载、进 /crm 才挂载），
   * 两层不在同一组件树，用 store 做跨层级桥接：**按当前页面注册**、切页/卸载清空。
   * 悬浮栏右侧的按钮随页面变化（工作台 / 客户列表 / 公海 / 商机各一套），
   * 因此依赖必须是 `crmPage`：换页要换成另一套 handler。
   * 导出时从 store 现取客户数据，避免闭包里的旧快照。
   */
  useEffect(() => {
    const exportCsv = () => {
      const rows = useBusinessStore.getState().customers;
      if (!rows.length) {
        toast.info('当前没有可导出的客户');
        return;
      }
      const head = ['客户名称', '联系人', '电话', '行业', '地区', '阶段', '意向等级', '成交概率', '公海/私海'];
      const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const body = rows.map((c) =>
        [
          c.name,
          c.contact_name,
          c.contact_phone,
          c.industry,
          c.region,
          c.stage,
          c.intent_level ?? '',
          c.deal_probability ?? '',
          c.pool === 'public' ? '公海' : '私海',
        ]
          .map(cell)
          .join(','),
      );
      const csv = `\uFEFF${[head.join(','), ...body].join('\n')}`;
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `客户列表-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`已导出 ${rows.length} 位客户`);
    };

    useCrmTopbarStore.getState().register(crmPage, {
      onNewCustomer: () => {
        setEditing(null);
        setForm(EMPTY_FORM);
        setDialogOpen(true);
      },
      onExport: exportCsv,
      // 公海规则：策略卡就在公海页顶部，已在本页则滚过去，否则先切页
      onPoolRules: () => {
        if (crmPage === 'pool') {
          document.getElementById('crm-pool-policy')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          navigate('/crm/pool');
        }
      },
      // 导入 / 新建商机：现有系统没有对应能力，交给悬浮栏的占位提示（不注册 handler）
    });
    return () => useCrmTopbarStore.getState().clear();
  }, [crmPage, navigate]);

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error('请填写客户名称');
      return;
    }    setSaving(true);
    const payload = {
      ...form,
      next_follow_up_at: form.next_follow_up_at || '',
      tags: form.tags
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const result = editing
      ? await updateCustomer(editing.id, payload)
      : await createCustomer(payload);
    setSaving(false);
    if (result) {
      // 阶段单独走 `/stage` 端点：那条路径按 crm.stage 表精确写 stage_id，
      // 不会被引擎生命周期映射绕过去（历史事故：选「商务谈判」被写成 stage_id=1）。
      if (form.stageId != null && form.stageId !== editing?.odoo_stage_id) {
        try {
          await api.patch(`/api/business/crm/customers/${result.id}/stage`, {
            stage_id: form.stageId,
          });
        } catch (err) {
          toast.error(
            `客户已保存，但阶段没改成功：${err instanceof Error ? err.message : '未知错误'}`,
          );
        }
      }
      toast.success(editing ? '客户信息已更新' : '客户已创建');
      setDialogOpen(false);
      void loadCustomers();
    } else {
      toast.error('保存失败（仅本人客户或管理员可编辑）');
    }
  };

  const handleDelete = async (c: CrmCustomer) => {
    if (!confirm(`确定删除客户「${c.name}」？`)) return;
    const ok = await deleteCustomer(c.id);
    if (ok) toast.success('客户已删除');
    else toast.error('删除失败（仅本人客户或管理员可删除）');
  };

  /**
   * 切换到指定 Odoo 阶段（详情抽屉 / 推进按钮 / 行内菜单都走这里）。
   *
   * 🔴 2026-11-05：原来这里调 `updateCustomer({ lifecycle_stage })`，
   *    传的是引擎生命周期值（线索/意向/…），而页面显示的是 Odoo 阶段名
   *    （初步接触/需求确认/…）。两者对不上 ⇒ 后端映射落进 default 分支
   *    被静默写成 stage_id=1，接口照样返回 200，用户以为改成功了。
   *    现在直接 PATCH `{ stage_id }`，由后端按 crm.stage 表精确写入。
   */
  const [stageSaving, setStageSaving] = useState(false);
  const setStageFor = async (c: CrmCustomer, stageId: number) => {
    if (stageSaving) return;
    const target = odooStages.find((s) => s.id === stageId);
    if (!target || c.odoo_stage_id === stageId) return;
    setStageSaving(true);
    try {
      const res = await api.patch<{
        customer?: CrmCustomer;
        stage?: { stage_name: string; is_won: boolean };
      }>(`/api/business/crm/customers/${c.id}/stage`, { stage_id: stageId });
      toast.success(`「${c.name}」已切换到「${target.label}」`);
      // 列表与抽屉都要刷新：阶段变了会影响筛选结果和统计数字
      void loadCustomers();
      if (detail?.id === c.id) {
        setDetail(res.customer ?? { ...c, odoo_stage_id: stageId, stage_label: target.label });
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : '阶段更新失败，请重试',
      );
    } finally {
      setStageSaving(false);
    }
  };

  /** 360° 明细补录（决策链 / 沟通纪要）：保存到客户档案并同步抽屉与列表 */
  const savePatch = async (
    patch: Partial<Pick<CrmCustomer, 'decision_chain' | 'comm_records'>>,
  ) => {
    if (!detail) return false;
    const updated = await updateCustomer(detail.id, patch);
    if (updated) {
      setDetail(updated);
      void loadCustomers();
      toast.success('已保存到客户档案');
      return true;
    }
    toast.error('保存失败');
    return false;
  };

  /** 认领公海客户 → 进入自己私海 */
  const handleClaim = async (c: CrmCustomer) => {
    const ok = await claimCustomer(c.id);
    if (ok) {
      toast.success(`已认领「${c.name}」，客户进入你的私海`);
      loadCustomers();
    } else toast.error('认领失败（客户可能已被他人认领）');
  };

  /** 释放客户回公海 */
  const handleRelease = async (c: CrmCustomer) => {
    if (!confirm(`确定将「${c.name}」释放回公海？释放后全员可认领`)) return;
    const ok = await releaseCustomer(c.id);
    if (ok) {
      toast.success(`「${c.name}」已释放回公海`);
      loadCustomers();
      if (detail?.id === c.id) setDetail(null);
    } else toast.error('释放失败');
  };

  /** admin：转移客户给其他用户（弹窗选择目标） */
  const handleAssign = async (c: CrmCustomer) => {
    setAssignTarget(c);
  };

  const confirmAssign = async (userId: string, username: string) => {
    if (!assignTarget) return;
    const ok = await assignCustomer(assignTarget.id, userId);
    if (ok) {
      toast.success(`「${assignTarget.name}」已转移给 ${username}`);
      loadCustomers();
    } else toast.error('转移失败（目标用户不存在）');
    setAssignTarget(null);
  };

  /** 批量转移：逐条调 assign（接口是单客户口径），全部成功才报"已转移" */
  const confirmBulkAssign = async (userId: string, username: string) => {
    if (!bulkTarget?.length || bulkBusy) return;
    setBulkBusy(true);
    let done = 0;
    for (const id of bulkTarget) {
      // eslint-disable-next-line no-await-in-loop
      if (await assignCustomer(id, userId)) done += 1;
    }
    setBulkBusy(false);
    const total = bulkTarget.length;
    setBulkTarget(null);
    if (done === total) toast.success(`已把 ${done} 位客户转移给 ${username}`);
    else toast.error(`转移完成 ${done}/${total} 位，其余失败（可能已被他人认领）`);
    loadCustomers();
  };

  const handleAgent = async (c: CrmCustomer, kind: AgentKind) => {
    setAgentBusy(true);
    toast.info('正在唤起数字员工…');
    const ok = await invokeDigitalEmployee(kind, customerContext(c), {
      title: taskKindLabel(kind),
      subtitle: `客户：${c.name}${c.region ? ` · ${c.region}` : ''}`,
    });
    setAgentBusy(false);
    if (ok) {
      toast.success('已提交给数字员工，请在工作台查看进度');
      navigate('/chat');
    } else {
      toast.error('唤起失败：未找到可用工作台');
    }
  };

  const fieldCls = 'space-y-1.5';

  // 海关线索（T41）：与客户列表完全不同的数据源（本机加密库），单独一段渲染，
  // 避免把客户区的筛选/管线/看板逻辑套在它身上。Tab 条与左侧导航复用同一份 crmNavItems，
  // 所以切回客户视图的行为与原来一致。
  if (crmView === 'customs') {
    return (
      <div data-neo-page="crm" data-crm-view="customs" className="min-h-full bg-background">
        <style>{CRM_KEYFRAMES}</style>
        {isNeo ? (
          <header className="nb-crm-header">
            <div className="nb-page-title">
              <div>
                <h1>CRM系统</h1>
                <p>来自本机海关数据文件夹的线索 · 仅本人可见</p>
              </div>
            </div>
            <NeoToolbar
              label="CRM主视图"
              items={crmToolbarItems}
              value="customs"
              onChange={(key) => switchCrmView(key as CrmView)}
            />
          </header>
        ) : (
          <header className="sticky top-0 z-20 border-b border-[#e8dfcf] bg-[#faf8f2]/95 px-4 py-3 backdrop-blur lg:px-6">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Ship className="size-4 text-[#a1743a]" />
                  <span className="text-sm font-semibold text-foreground">CRM系统 · 海关线索</span>
                </div>
                <p className="mt-0.5 hidden text-[10.5px] text-[#9a8f7b] sm:block">
                  本机海关数据文件夹 · 明细不上云 · 仅本人可见
                </p>
              </div>
            </div>
          </header>
        )}
        <div className={isNeo ? 'contents' : 'px-4 py-4 lg:px-6'}>
          <div className={isNeo ? 'contents' : 'flex flex-col gap-4 lg:flex-row lg:items-start'}>
            {!isNeo && (
              <CrmSideNav
                view={crmView}
                items={crmNavItems}
                counts={crmViewCounts}
                trashed={trashed}
                onSelect={switchCrmView}
                onToggleTrash={toggleTrash}
              />
            )}
            <div className={isNeo ? 'contents' : 'min-w-0 flex-1 space-y-4'}>
              <CustomsLeadsPanel onPendingCountChange={setCustomsPending} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-neo-page="crm" className="min-h-full bg-background">
      <style>{CRM_KEYFRAMES}</style>
      {/* 【第三轮】Neo 四页各自成页，主体分别渲染；顶栏动作（新建/导入/导出/公海规则/新建商机）
          由 BusinessSubNav 按当前 URL 决定，页面内不再重复摆标题与主按钮。 */}
      {isNeo && crmPage === 'workbench' && (
        <CrmWorkbenchPage
          stats={crmStats}
          loading={customersLoading}
          weightedWan={workbenchWeightedWan}
          stageRows={workbenchStageRows}
          sourceRows={workbenchSourceRows}
          followUps={workbenchFollowUps}
          activities={workbenchActivities}
          onNavigate={(v) => navigate(v === 'public' ? '/crm/pool' : '/crm/customers')}
          onStageFilter={(label) => navigate(`/crm/customers?stage=${encodeURIComponent(label)}`)}
          onOpenCustomer={(id) => {
            const target = customers.find((c) => c.id === id);
            if (target) setDetail(target);
            else toast.info('该客户档案尚未加载，请到客户列表打开');
          }}
          onOpenPipeline={() => navigate('/crm/opportunities')}
          onOpenCustomers={() => navigate('/crm/customers')}
        />
      )}
      {isNeo && crmPage === 'customers' && (
        <CrmCustomerListPage
          customers={customers}
          loading={customersLoading}
          trashed={trashed}
          isAdmin={isAdmin}
          myId={myId}
          stages={odooStages}
          mineCount={crmViewCounts.all ?? 0}
          teamCount={teamCustomerCount}
          recycleCount={trashed ? customers.length : null}
          initialStage={searchParams.get('stage') ?? undefined}
          onOpen={setDetail}
          actionsFor={(c) => {
            const actions: CustomerAction[] = [];
            if ((c.pool || 'private') === 'public') {
              actions.push({ label: '认领到我的私海', run: () => handleClaim(c) });
            } else {
              actions.push({ label: '释放回公海', run: () => handleRelease(c) });
              if (isAdmin) actions.push({ label: '转移客户', run: () => handleAssign(c) });
            }
            for (const [kind, label] of [
              ['customer-research', 'AI 客户背调'],
              ['followup-notes', 'AI 跟进纪要'],
              ['intent-assess', 'AI 意向评估'],
              ['solution-draft', 'AI 起草方案'],
              ...(isAdmin ? [['quote-draft', 'AI 起草报价']] : []),
            ] as [string, string][]) {
              actions.push({ label, run: () => handleAgent(c, kind as AgentKind) });
            }
            if (canEditCustomer(c)) {
              actions.push({ label: '编辑客户', run: () => openEdit(c) });
              actions.push({ label: '删除客户', danger: true, run: () => handleDelete(c) });
            }
            return actions;
          }}
          onCreate={openCreate}
          onImport={() => toast.info('客户导入功能正在建设中，后续版本开放')}
          onExport={() => useCrmTopbarStore.getState().onExport?.()}
          onTrashChange={(next) => {
            if (next !== trashed) toggleTrash();
          }}
          onRestore={handleRestore}
          onBulkTransfer={(ids) => setBulkTarget(ids)}
          onSwitchCustoms={() => switchCrmView('customs')}
        />
      )}
      {isNeo && crmPage === 'pool' && (
        <CrmPoolPage
          customers={customers}
          loading={customersLoading}
          strategy={poolStrategy}
          myId={myId}
          onOpen={setDetail}
          onClaim={handleClaim}
        />
      )}
      {isNeo && crmPage === 'opportunities' && (
        <CrmOpportunityPage
          customers={customers}
          stages={odooStages}
          onReload={() => void loadCustomers()}
          onOpen={setDetail}
          onNew={() => toast.info('新建商机：现有系统暂无商机主档，后续版本开放')}
        />
      )}
      {!isNeo && <header className="sticky top-0 z-20 border-b border-[#e8dfcf] bg-[#faf8f2]/95 px-4 py-3 backdrop-blur lg:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Building2 className="size-4 text-[#a1743a]" />
              <span className="text-sm font-semibold text-foreground">
                CRM系统
              </span>
              {!isAdmin && (
                <Badge
                  variant="outline"
                  className="text-[10px] text-muted-foreground"
                >
                  员工模式 · 可管理我的客户
                </Badge>
              )}
            </div>
            <p className="mt-0.5 hidden text-[10.5px] text-[#9a8f7b] sm:block">
              长周期制造客户资产 · 公海 / 私海 · AI 协同跟进
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!trashed && (
              <div className="relative w-44 md:w-56">
                <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索客户/联系人/行业"
                  className="h-9 pl-8"
                />
              </div>
            )}
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-4" />
              新增客户
            </Button>
          </div>
        </div>
      </header>}

      {/* 经典版左右分栏：左侧视图导航 + 右侧内容。
          Neo 版两层容器都用 contents（display:contents），保持原有整宽布局不变。 */}
      <div className={isNeo ? 'contents' : 'px-4 py-4 lg:px-6'}>
        <div
          className={
            isNeo ? 'contents' : 'flex flex-col gap-4 lg:flex-row lg:items-start'
          }
        >
          {!isNeo && (
            <CrmSideNav
              view={crmView}
              items={crmNavItems}
              counts={crmViewCounts}
              trashed={trashed}
              onSelect={switchCrmView}
              onToggleTrash={toggleTrash}
            />
          )}
          <div className={isNeo ? 'contents' : 'min-w-0 flex-1 space-y-4'}>
      {/* 今日跟进提醒条（跟进任务：今日/逾期） */}
      {!isNeo && followUpBoard &&
        (followUpBoard.dueToday > 0 || followUpBoard.overdue > 0) && (
          <section className={isNeo ? 'px-4 pt-4 lg:px-6' : ''}>
            <div
              className={`rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30`}
            >
              <div className="flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-300">
                <BellRing className="size-4 shrink-0" />
                <span>
                  今日待跟进 {followUpBoard.dueToday} 项
                  {followUpBoard.overdue > 0
                    ? ` · 逾期 ${followUpBoard.overdue} 项`
                    : ''}
                  <span className="ml-2 font-normal text-amber-700/80 dark:text-amber-300/80">
                    （共 {followUpBoard.openTotal} 项未完成）
                  </span>
                </span>
              </div>
              <div className="mt-2 space-y-1.5">
                {followUpBoard.items
                  .filter(
                    (t) =>
                      t.due_at !== null &&
                      t.due_at <= todayLocal() &&
                      t.status === '待跟进',
                  )
                  .slice(0, 5)
                  .map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center gap-2 rounded-lg bg-white/70 px-2.5 py-1.5 text-xs dark:bg-white/5"
                    >
                      <span className="truncate font-medium text-foreground">
                        {t.customer_name || '客户'}
                      </span>
                      <span className="truncate text-muted-foreground">
                        {t.title}
                      </span>
                      <span
                        className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                          t.due_at && t.due_at < todayLocal()
                            ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300'
                        }`}
                      >
                        {t.due_at === todayLocal() ? '今天' : t.due_at}
                      </span>
                      <button
                        onClick={() => completeFollowUp(t.id)}
                        className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        完成
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          </section>
        )}

      {/* 生命周期管线：分布条（回收站隐藏）。
          Neo 版收在「客户概况与筛选」里；经典版常驻（原「客户总览」已取消，不再有条件判断）。 */}
      {!isNeo && !trashed && (
        <section className={isNeo ? 'px-4 pt-3 lg:px-6' : ''}>
          <div
            className={`rounded-2xl border border-[#e2d8cc] bg-[#fffdf8] p-4 shadow-[0_2px_18px_rgba(120,100,60,0.08)]`}
          >
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              <Target className="size-3.5 text-[#a1743a]" />
              <span className="text-xs font-semibold text-[#3d3427]">
                客户生命周期管线
              </span>
              <span className="hidden text-[10px] text-[#9a8f7b] md:inline">
                长周期交易八阶段 · 点击阶段可筛选
              </span>
              {/* 经典版当前视图（视图切换在左侧导航） */}
              {!isNeo && (
                <span className="rounded-full bg-[#f0ead9] px-2 py-0.5 text-[11px] font-medium text-[#8a5f2e]">
                  {trashed ? '回收站' : currentViewLabel}
                </span>
              )}
              {/* 公海/私海切换（Neo 版保留；经典版由左侧导航承载） */}
              {isNeo && (
              <div className="ml-1 flex items-center gap-1 rounded-lg border border-[#e8dfcf] bg-white p-0.5">
                {(
                  [
                    { key: 'all', label: '全部' },
                    { key: 'public', label: '公海' },
                    { key: 'private', label: '私海' },
                    { key: 'trash', label: '回收站' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.key}
                    onClick={() => {
                      if (p.key === 'trash') {
                        toggleTrash();
                      } else if (trashed) {
                        toggleTrash();
                        setPoolFilter(p.key);
                      } else {
                        setPoolFilter(p.key);
                      }
                    }}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
                      (p.key === 'trash' ? trashed : poolFilter === p.key)
                        ? 'border border-[#c9974f]/50 bg-[#faf5ea] font-medium text-[#a1743a]'
                        : 'border border-transparent text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {p.key === 'public' && <Anchor className="size-3" />}
                    {p.key === 'trash' && <Trash2 className="size-3" />}
                    {p.label}
                  </button>
                ))}
              </div>
              )}
              {/* 列表 / 商机管道看板切换（批三） */}
              <div className="flex items-center gap-1 rounded-lg border border-[#e8dfcf] bg-white p-0.5">
                <button
                  onClick={() => setViewMode('list')}
                  className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
                    viewMode === 'list'
                      ? 'border border-[#c9974f]/50 bg-[#faf5ea] font-medium text-[#a1743a]'
                      : 'border border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  列表
                </button>
                <button
                  onClick={() => setViewMode('kanban')}
                  className={`rounded-md px-2 py-1 text-[11px] transition-colors ${
                    viewMode === 'kanban'
                      ? 'border border-[#c9974f]/50 bg-[#faf5ea] font-medium text-[#a1743a]'
                      : 'border border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  管道看板
                </button>
              </div>
              <span className="ml-auto flex flex-wrap items-center gap-2 text-[10.5px] text-[#9a8f7b]">
                共 {filtered.length} 个客户
                {!trashed && overdueCount > 0 && (
                  <span className="flex items-center gap-1 font-medium text-amber-600">
                    <BellRing className="size-3" />
                    {overdueCount} 个跟进已逾期
                  </span>
                )}
              </span>
            </div>

            {/* 阶段分布条（非零阶段按比例铺开） */}
            <div className="flex h-7 w-full overflow-hidden rounded-full border border-[#e8dfcf] bg-[#f0ead9]">
              {stageNames.map((s, i) => {
                const n = lifecycleCounts[s] || 0;
                if (n === 0) return null;
                const total = customers.length || 1;
                const pct = (n / total) * 100;
                const active = lifecycleFilter === s;
                return (
                  <button
                    key={s}
                    type="button"
                    title={`${s}：${n} 个客户（点击筛选）`}
                    onClick={() => setLifecycleFilter(s)}
                    className="relative h-full cursor-pointer transition-[filter,box-shadow] duration-200 hover:brightness-95"
                    style={{
                      width: `${pct}%`,
                      background: STAGE_COLORS[i],
                      boxShadow: active
                        ? 'inset 0 0 0 2px #8a5f2e, inset 0 0 0 3.5px #fffdf8'
                        : undefined,
                      animation: 'crmBarIn 0.4s ease both',
                      animationDelay: `${i * 40}ms`,
                    }}
                  >
                    {pct >= 7 && (
                      <span
                        className={`absolute inset-0 flex items-center justify-center text-[11px] font-bold tabular-nums ${
                          i >= 6 ? 'text-white' : 'text-[#6b4a24]'
                        }`}
                      >
                        {s} {n}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* 阶段筛选 chips */}
            <div className="mt-2.5 flex items-center gap-1 overflow-x-auto pb-1">
              <button
                onClick={() => setLifecycleFilter('all')}
                className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                  lifecycleFilter === 'all'
                    ? 'border-[#c9974f] bg-[#a1743a] text-white shadow-[0_2px_8px_rgba(161,116,58,0.3)]'
                    : 'border-[#e8dfcf] bg-white text-[#9a8f7b] hover:text-[#3d3427]'
                }`}
              >
                全部 {customers.length}
              </button>
              {stageNames.map((s, i) => (
                <div key={s} className="flex shrink-0 items-center">
                  {i > 0 && (
                    <ChevronRight className="size-3 text-[#c9974f]/50" />
                  )}
                  <button
                    onClick={() => setLifecycleFilter(s)}
                    className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                      lifecycleFilter === s
                        ? 'border-[#c9974f] bg-[#a1743a] text-white shadow-[0_2px_8px_rgba(161,116,58,0.3)]'
                        : lifecycleCounts[s] > 0
                          ? 'border-[#e8dfcf] bg-white text-[#3d3427]/80 hover:border-[#c9974f]/60 hover:text-[#a1743a]'
                          : 'border-[#e8dfcf]/60 bg-white/60 text-[#9a8f7b]/60'
                    }`}
                    title={`筛选「${s}」阶段客户`}
                  >
                    {s}
                    <span
                      className="rounded-full px-1.5 text-[10px]"
                      style={{
                        background:
                          lifecycleFilter === s ? '#ffffff26' : '#f0ead9',
                        color: lifecycleFilter === s ? '#fff' : '#8a5f2e',
                      }}
                    >
                      {lifecycleCounts[s] || 0}
                    </span>
                  </button>
                </div>
              ))}
            </div>

            {/* 归属人筛选（admin：谁名下的客户一眼可分、一点可筛） */}
            {isAdmin && ownerSummaries.length > 0 && !trashed && (
              <div className="mt-2 flex items-center gap-1 overflow-x-auto pb-1">
                <span className="mr-1 shrink-0 text-[11px] text-[#9a8f7b]">
                  归属
                </span>
                <button
                  onClick={() => setOwnerFilter('')}
                  className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                    ownerFilter === ''
                      ? 'border-[#c9974f] bg-[#a1743a] text-white shadow-[0_2px_8px_rgba(161,116,58,0.3)]'
                      : 'border-[#e8dfcf] bg-white text-[#9a8f7b] hover:text-[#3d3427]'
                  }`}
                >
                  全部人
                  <span
                    className="rounded-full px-1.5 text-[10px]"
                    style={{
                      background: ownerFilter === '' ? '#ffffff26' : '#f0ead9',
                      color: ownerFilter === '' ? '#fff' : '#8a5f2e',
                    }}
                  >
                    {customers.length}
                  </span>
                </button>
                {ownerSummaries.map((o) => (
                  <button
                    key={o.id}
                    onClick={() =>
                      setOwnerFilter(o.id === ownerFilter ? '' : o.id)
                    }
                    className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                      ownerFilter === o.id
                        ? 'border-[#c9974f] bg-[#a1743a] text-white shadow-[0_2px_8px_rgba(161,116,58,0.3)]'
                        : 'border-[#e8dfcf] bg-white text-[#3d3427]/80 hover:border-[#c9974f]/60 hover:text-[#a1743a]'
                    }`}
                    title={`只看 ${o.name} 名下的客户`}
                  >
                    <span
                      className="size-1.5 rounded-full"
                      style={{ background: ownerColor(o.id) }}
                    />
                    {o.name}
                    <span
                      className="rounded-full px-1.5 text-[10px]"
                      style={{
                        background:
                          ownerFilter === o.id ? '#ffffff26' : '#f0ead9',
                        color: ownerFilter === o.id ? '#fff' : '#8a5f2e',
                      }}
                    >
                      {o.count}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* 公海策略可视化（批三）：仅公海视图展示 */}
      {!isNeo && crmView === 'public' && !trashed && viewMode === 'list' && poolStrategy && (
          <section className={isNeo ? 'px-4 lg:px-6' : ''}>
            <div
              className={`rounded-xl border border-[#e8dfcf] bg-white p-3.5`}
            >
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="flex items-center gap-1 text-xs font-bold text-foreground">
                  <Anchor className="size-3.5 text-[#a1743a]" />
                  公海策略
                </span>
                <span className="rounded-full bg-[#f0ead9] px-2 py-0.5 text-[#8a5f2e]">
                  回收 {poolStrategy.policy.recycle_days} 天
                </span>
                <span className="rounded-full bg-[#f0ead9] px-2 py-0.5 text-[#8a5f2e]">
                  保护期 {poolStrategy.policy.protection_days} 天
                </span>
                <span className="rounded-full bg-[#f0ead9] px-2 py-0.5 text-[#8a5f2e]">
                  持有上限 {poolStrategy.policy.max_holdings}
                </span>
                <span className="rounded-full bg-[#f0ead9] px-2 py-0.5 text-[#8a5f2e]">
                  认领冷却 {poolStrategy.policy.claim_cooldown_days} 天
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 ${
                    poolStrategy.auto_recycle_enabled
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  自动回收{poolStrategy.auto_recycle_enabled ? '已开启' : '已关闭'}
                </span>
                <span className="text-[#9a8f7b]">
                  我的私海持有 {poolStrategy.holdings}/{poolStrategy.policy.max_holdings} · 公海共{' '}
                  {poolStrategy.pool_total} 个
                </span>
              </div>
              {(poolStrategy.overdue.length > 0 ||
                poolStrategy.upcoming.length > 0) && (
                <div className="mt-2.5 grid gap-2 md:grid-cols-2">
                  <div className="rounded-lg border border-red-200 bg-red-50/60 p-2.5">
                    <p className="text-[11px] font-semibold text-red-700">
                      已到期待回收（{poolStrategy.overdue.length}）
                    </p>
                    <ul className="mt-1 space-y-0.5 text-[10.5px] text-red-600/90">
                      {poolStrategy.overdue.slice(0, 5).map((r) => (
                        <li key={r.id} className="truncate">
                          {r.name}
                          {r.owner_name ? ` · ${r.owner_name}` : ''} · 应于{' '}
                          {r.expected_recycle_at.slice(0, 10)} 回收
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-2.5">
                    <p className="text-[11px] font-semibold text-amber-700">
                      7 天内即将回收（{poolStrategy.upcoming.length}）
                    </p>
                    <ul className="mt-1 space-y-0.5 text-[10.5px] text-amber-700/90">
                      {poolStrategy.upcoming.slice(0, 5).map((r) => (
                        <li key={r.id} className="truncate">
                          {r.name}
                          {r.owner_name ? ` · ${r.owner_name}` : ''} ·{' '}
                          {r.expected_recycle_at.slice(0, 10)} 回收
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

      {/* 「客户总览」入口已取消（2026-11-05 二次调整）。
          `CrmOverview` 组件本身保留未删 —— 它被 `export` 标记以避免 noUnusedLocals 报错，
          将来要恢复只需在这里加回一段渲染即可（props 见下方 git 历史）。 */}

      {/* 客户卡片列表（经典版主体；Neo 四页见上面的独立组件） */}
      {!isNeo && (
      <div>
        <div className={`space-y-2.5`}>
          {!isNeo && trashed && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50/70 px-3 py-2 text-[11.5px] text-red-700">
              <Trash2 className="size-3.5 shrink-0" />
              回收站：当前只显示已删除客户，恢复后回到原视图。
              <button
                type="button"
                onClick={toggleTrash}
                className="ml-auto rounded-md border border-red-300 px-2 py-0.5 transition-colors hover:bg-white"
              >
                返回客户列表
              </button>
            </div>
          )}
          {viewMode === 'kanban' && !trashed ? (
            <PipelineBoard
              onOpen={(id) => {
                const target = customers.find((x) => x.id === id);
                if (target) setDetail(target);
                else toast.error('请先在列表视图加载该客户档案');
              }}
            />
          ) : isNeo ? <NeoCustomerTable customers={filtered} loading={customersLoading} publicView={crmView === 'public' || poolFilter === 'public'} onOpen={setDetail} busy={agentBusy || stageSaving} stages={odooStages} onSetStage={setStageFor} canEdit={(c) => canEditCustomer(c)} actions={(c) => {
            if (trashed) return [{ label: '恢复客户', run: () => handleRestore(c) }];
            const actions: CustomerAction[] = [];
            if ((c.pool || 'private') === 'public') actions.push({ label: '认领到我的私海', run: () => handleClaim(c) });
            else {
              actions.push({ label: '释放回公海', run: () => handleRelease(c) });
              if (isAdmin) actions.push({ label: '转移客户', run: () => handleAssign(c) });
            }
            for (const [kind, label] of [['customer-research', 'AI 客户背调'], ['followup-notes', 'AI 跟进纪要'], ['intent-assess', 'AI 意向评估'], ['solution-draft', 'AI 起草方案'], ...(isAdmin ? [['quote-draft', 'AI 起草报价']] : [])]) actions.push({ label, run: () => handleAgent(c, kind as AgentKind) });
            if (canEditCustomer(c)) actions.push({ label: '编辑客户', run: () => openEdit(c) }, { label: '删除客户', danger: true, run: () => handleDelete(c) });
            return actions;
          }} /> : (
            <>
              {customersLoading && customers.length === 0 && (
            <div className="rounded-xl border border-[#e8dfcf] bg-[#fffdf8] p-8 text-center text-sm text-[#9a8f7b]">
              正在加载客户数据…
            </div>
          )}
          {!customersLoading && filtered.length === 0 && (
            <div className="rounded-xl border border-dashed border-[#d9ccb6] bg-[#fcfaf4] p-8 text-center">
              <p className="text-sm text-[#8a8175]">
                {customers.length === 0
                  ? '还没有客户档案，先建第一条客户开始沉淀资产。'
                  : '当前筛选条件下暂无客户'}
              </p>
              {customers.length === 0 && (
                <Button size="sm" className="mt-3" onClick={openCreate}>
                  <Plus className="size-4" />
                  新建客户
                </Button>
              )}
            </div>
          )}
          {filtered.map((c) => {
            const isOverdue =
              !!c.next_follow_up_at &&
              new Date(c.next_follow_up_at) < new Date() &&
              !isWonOrClosed(c);
            const li = Math.max(0, stageNames.indexOf(stageLabelOf(c)));
            return (
              <div
                key={c.id}
                data-crm-client
                className={`relative overflow-hidden rounded-xl border bg-white pl-5 pr-4 transition-all duration-300 hover:-translate-y-px hover:shadow-[0_6px_18px_rgba(120,100,60,0.12)] ${
                  isOverdue ? 'border-amber-300/80' : 'border-[#e8dfcf]'
                }`}
              >
                {/* 生命周期阶段色签 */}
                <span
                  className="absolute bottom-3 left-[7px] top-3 w-[3px] rounded-full"
                  style={{
                    background: STAGE_COLORS[li],
                    boxShadow: isOverdue
                      ? '0 0 8px rgba(245,158,11,0.6)'
                      : undefined,
                  }}
                />
                <div className="flex flex-wrap items-start gap-3 py-3">
                  <button
                    className="min-w-0 flex-1 text-left"
                    onClick={() => setDetail(c)}
                    title="查看客户 360° 全景档案"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground hover:text-[#a1743a]">
                        {c.name}
                      </span>
                      {(c.pool || 'private') === 'public' ? (
                        <Badge
                          variant="outline"
                          className="border-[#c9974f]/50 bg-[#faf5ea] text-[10px] text-[#a1743a]"
                        >
                          <Anchor className="mr-0.5 size-2.5" />
                          公海
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-[#1e3a5f]/25 bg-[#1e3a5f]/[0.06] text-[10px] text-[#1e3a5f]"
                        >
                          私海
                        </Badge>
                      )}
                      {isAdmin && c.owner_name && (
                        <span
                          className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                          style={{
                            background: `${ownerColor(c.owner_user_id)}1f`,
                            color: ownerColor(c.owner_user_id),
                          }}
                          title="客户归属人"
                        >
                          <span
                            className="size-1.5 rounded-full"
                            style={{ background: ownerColor(c.owner_user_id) }}
                          />
                          {c.owner_name}
                        </span>
                      )}
                      <Badge
                        variant="secondary"
                        className={ODOO_STAGE_BADGE[stageLabelOf(c)] || ''}
                      >
                        {stageLabelOf(c)}
                      </Badge>
                      {/* 归属不明：Odoo 有负责人但映射表里没有这个 uid，单标出来 */}
                      {c.owner_unmapped && (
                        <Badge
                          variant="outline"
                          className="text-[10px] text-amber-700"
                          title="Odoo 里有负责人，但本系统未建立该账号映射"
                        >
                          归属不明
                        </Badge>
                      )}
                      {/*
                        2026-11-05：原来这里还有一个「生命周期 · 线索/落地」胶囊。
                        它和上面的阶段徽标说的是同一件事（都是 Odoo 阶段派生出来的），
                        两个并排等于让用户看到两套话术（Odoo 叫「提案」、这里叫「方案」）。
                        按 C 方案只保留一个 —— 阶段列，显示 Odoo 真名。
                      */}
                      {c.company_type === '规上制造' && (
                        <Badge
                          variant="secondary"
                          className="gap-1 bg-[#faf5ea] text-[#a1743a]"
                        >
                          <BadgeCheck className="size-3" />
                          规上制造
                        </Badge>
                      )}
                      {c.intent_level && (
                        <Badge
                          variant="secondary"
                          className={INTENT_BADGE[c.intent_level] || ''}
                        >
                          意向·{c.intent_level}
                        </Badge>
                      )}
                      {(c.tags || []).map((t) => (
                        <Badge
                          key={t}
                          variant="outline"
                          className="font-normal"
                        >
                          {t}
                        </Badge>
                      ))}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>{c.industry || '行业未知'}</span>
                      <span>{c.region || '地区未知'}</span>
                      <span>
                        {c.contact_name || '联系人未知'}
                        {c.contact_title ? `（${c.contact_title}）` : ''}
                      </span>
                      <span>预算：{c.budget_estimate || '待确认'}</span>
                      {typeof c.deal_probability === 'number' && (
                        <span className="font-medium text-[#1e3a5f]">
                          成交概率 {c.deal_probability}%
                        </span>
                      )}
                      {c.next_follow_up_at && (
                        <span
                          className={
                            isOverdue ? 'font-medium text-amber-600' : ''
                          }
                        >
                          <CalendarClock className="mr-1 inline size-3" />
                          下次跟进 {c.next_follow_up_at.slice(0, 10)}
                          {isOverdue ? '（已逾期）' : ''}
                        </span>
                      )}
                    </div>
                    {isNeo && <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                      <span>来源：{c.source || '未记录'}</span>
                      <span>入表时间：{c.created_at ? new Date(c.created_at).toLocaleString('zh-CN', { hour12: false }) : '未记录'}</span>
                    </div>}
                    {c.key_requirements && (
                      <p className="mt-1.5 line-clamp-1 text-xs leading-5 text-[#6d6353]">
                        需求：{c.key_requirements}
                      </p>
                    )}
                  </button>
                  <div data-crm-actions className="flex flex-wrap items-center gap-1.5">
                    {trashed ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[#1e3a5f]/30 text-[#1e3a5f] hover:bg-[#1e3a5f]/[0.06]"
                        disabled={agentBusy}
                        onClick={() => handleRestore(c)}
                        title="将客户恢复到原归属（公海/私海状态不变）"
                      >
                        <RotateCcw className="size-3.5" />
                        恢复
                      </Button>
                    ) : (
                      <>
                        {/* 公海/私海操作 */}
                        {(c.pool || 'private') === 'public' ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-[#c9974f]/60 text-[#a1743a] hover:bg-[#faf5ea]"
                            disabled={agentBusy}
                            onClick={() => handleClaim(c)}
                            title="认领此客户进入我的私海"
                          >
                            <Anchor className="size-3.5" />
                            认领
                          </Button>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={agentBusy}
                              onClick={() => handleRelease(c)}
                              title="释放回公海，全员可认领"
                            >
                              <Waves className="size-3.5" />
                              释放
                            </Button>
                            {isAdmin && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={agentBusy}
                                onClick={() => handleAssign(c)}
                                title="转移给其他员工（私海）"
                              >
                                转移
                              </Button>
                            )}
                          </>
                        )}
                        {/* AI 协作动作（新版折叠，经典保留原按钮） */}
                        {isNeo ? <details data-crm-ai><summary>AI协助</summary><div>
                          {([
                            ['customer-research', '客户背调'], ['followup-notes', '跟进纪要'],
                            ['intent-assess', '意向评估'], ['solution-draft', '起草方案'],
                            ...(isAdmin ? [['quote-draft', '起草报价']] : []),
                          ]).map(([kind, label]) => <Button key={kind} size="sm" variant="ghost" disabled={agentBusy} onClick={() => handleAgent(c, kind as AgentKind)}>{label}</Button>)}
                        </div></details> : <>
                        <AiChip
                          icon={Radar}
                          title="AI 背调 · 自动补全工商信息"
                          onClick={() => handleAgent(c, 'customer-research')}
                          disabled={agentBusy}
                        />
                        <AiChip
                          icon={MessageSquareText}
                          title="跟进纪要 · AI 生成沟通记录"
                          onClick={() => handleAgent(c, 'followup-notes')}
                          disabled={agentBusy}
                        />
                        <AiChip
                          icon={Target}
                          title="意向评估 · AI 评估意向与概率"
                          onClick={() => handleAgent(c, 'intent-assess')}
                          disabled={agentBusy}
                        />
                        <AiChip
                          icon={Sparkles}
                          title="方案 · AI 起草客户方案"
                          onClick={() => handleAgent(c, 'solution-draft')}
                          disabled={agentBusy}
                        />
                        {isAdmin && (
                          <AiChip
                            icon={FileCheck2}
                            title="报价 · AI 起草方案报价"
                            onClick={() => handleAgent(c, 'quote-draft')}
                            disabled={agentBusy}
                          />
                        )}
                        </>}
                        {canEditCustomer(c) && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => openEdit(c)}
                              title="编辑"
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-destructive hover:text-destructive"
                              onClick={() => handleDelete(c)}
                              title="删除"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
            </>
          )}
        </div>
      </div>
      )}

          </div>
        </div>
      </div>

      {/* ───── 转移客户弹窗（admin） ───── */}
      <Dialog
        open={!!assignTarget}
        onOpenChange={(o) => !o && setAssignTarget(null)}
      >
        <DialogContent className="max-h-[70vh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>转移客户：{assignTarget?.name}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            选择目标员工，客户将转入其私海
          </p>
          <div className="space-y-1">
            {userOptions.length === 0 && (
              <p className="py-4 text-center text-xs text-muted-foreground">
                正在加载用户列表…
              </p>
            )}
            {userOptions.map((u) => (
              <button
                key={u.id}
                onClick={() => confirmAssign(u.id, u.username)}
                className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-sm transition-colors hover:border-ring hover:bg-bronze-50/50"
              >
                <span className="font-medium text-foreground">
                  {u.username}
                </span>
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {u.role === 'admin' ? '管理员' : '员工'}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* ───── 批量转移客户弹窗（管理员，客户列表勾选后触发） ───── */}
      <Dialog open={!!bulkTarget} onOpenChange={(o) => !o && !bulkBusy && setBulkTarget(null)}>
        <DialogContent className="max-h-[70vh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>批量转移 {bulkTarget?.length ?? 0} 位客户</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            选目标员工后，这些客户会逐条转入其私海；历史跟进记录与商机保留。
          </p>
          <div className="space-y-1">
            {userOptions.length === 0 && (
              <p className="py-4 text-center text-xs text-muted-foreground">正在加载用户列表…</p>
            )}
            {userOptions.map((u) => (
              <button
                key={u.id}
                disabled={bulkBusy}
                onClick={() => confirmBulkAssign(u.id, u.username)}
                className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-sm transition-colors hover:border-ring hover:bg-secondary disabled:opacity-50"
              >
                <span className="font-medium text-foreground">{u.username}</span>
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {u.role === 'admin' ? '管理员' : '员工'}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* ───── 360° 详情抽屉 ───── */}
      {detail && (
        <Customer360Drawer
          customer={detail}
          proposals={proposals}
          projects={projects}
          canEdit={canEditCustomer(detail) && !trashed}
          agentBusy={agentBusy}
          onClose={() => setDetail(null)}
          onAgent={handleAgent}
          odooStages={odooStages}
          onSetStage={setStageFor}
          stageSaving={stageSaving}
          onSavePatch={savePatch}
          onEdit={(c) => {
            setDetail(null);
            openEdit(c);
          }}
        />
      )}

      {/* ───── 新增/编辑弹窗 ───── */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? '编辑客户' : '新增客户'}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={fieldCls}>
              <Label>客户名称 *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如：石家庄XX机械制造有限公司"
              />
            </div>
            <div className={fieldCls}>
              <Label>企业类型</Label>
              <Select
                value={form.company_type}
                onValueChange={(v) => setForm({ ...form, company_type: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COMPANY_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>所属行业</Label>
              <Input
                value={form.industry}
                onChange={(e) => setForm({ ...form, industry: e.target.value })}
                placeholder="如：通用设备制造"
                list="crm-industries"
              />
              <datalist id="crm-industries">
                {INDUSTRIES.map((i) => (
                  <option key={i} value={i} />
                ))}
              </datalist>
            </div>
            <div className={fieldCls}>
              <Label>所在地</Label>
              <Input
                value={form.region}
                onChange={(e) => setForm({ ...form, region: e.target.value })}
                placeholder="如：河北省石家庄市"
              />
            </div>
            <div className={fieldCls}>
              <Label>联系人</Label>
              <Input
                value={form.contact_name}
                onChange={(e) =>
                  setForm({ ...form, contact_name: e.target.value })
                }
              />
            </div>
            <div className={fieldCls}>
              <Label>职务</Label>
              <Input
                value={form.contact_title}
                onChange={(e) =>
                  setForm({ ...form, contact_title: e.target.value })
                }
              />
            </div>
            <div className={fieldCls}>
              <Label>联系方式</Label>
              <Input
                value={form.contact_phone}
                onChange={(e) =>
                  setForm({ ...form, contact_phone: e.target.value })
                }
              />
            </div>
            <div className={fieldCls}>
              <Label>客户来源</Label>
              <Input
                value={form.source}
                onChange={(e) => setForm({ ...form, source: e.target.value })}
                placeholder="如：展会获客"
              />
            </div>
            <div className={fieldCls}>
              <Label>业务阶段</Label>
              {/*
                🔴 2026-11-05：原来这里有两个下拉 ——「跟进阶段」用 Odoo 阶段名，
                「生命周期阶段」用引擎 7 档；保存时后端优先取 lifecycle_stage，
                所以选「跟进阶段」等于白选（还会被静默写成 stage_id=1）。
                现在只留一个，值就是 Odoo stage_id，直接写 crm.stage_id。
              */}
              <Select
                value={form.stageId != null ? String(form.stageId) : ''}
                onValueChange={(v) => setForm({ ...form, stageId: Number(v) })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择阶段" />
                </SelectTrigger>
                <SelectContent>
                  {odooStages.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>意向等级</Label>
              <Select
                value={form.intent_level}
                onValueChange={(v) => setForm({ ...form, intent_level: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="高">高</SelectItem>
                  <SelectItem value="中">中</SelectItem>
                  <SelectItem value="低">低</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>成交概率（%）</Label>
              <Input
                type="number"
                min={0}
                max={100}
                value={form.deal_probability}
                onChange={(e) =>
                  setForm({ ...form, deal_probability: Number(e.target.value) })
                }
              />
            </div>
            <div className={fieldCls}>
              <Label>预算预估</Label>
              <Input
                value={form.budget_estimate}
                onChange={(e) =>
                  setForm({ ...form, budget_estimate: e.target.value })
                }
                placeholder="如：50-80万"
              />
            </div>
            <div className={fieldCls}>
              <Label>下次跟进时间</Label>
              <Input
                type="date"
                value={form.next_follow_up_at}
                onChange={(e) =>
                  setForm({ ...form, next_follow_up_at: e.target.value })
                }
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>标签（逗号分隔）</Label>
              <Input
                value={form.tags}
                onChange={(e) => setForm({ ...form, tags: e.target.value })}
                placeholder="如：高意向、规上制造"
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>工商背调信息</Label>
              <Textarea
                rows={2}
                value={form.business_profile}
                onChange={(e) =>
                  setForm({ ...form, business_profile: e.target.value })
                }
                placeholder="注册资本 | 成立年限 | 员工规模 | 主营业务 | 年营收（可由 AI 背调自动补全）"
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>关键需求</Label>
              <Textarea
                rows={3}
                value={form.key_requirements}
                onChange={(e) =>
                  setForm({ ...form, key_requirements: e.target.value })
                }
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>需求卡点 / 风险备注</Label>
              <Textarea
                rows={2}
                value={form.risk_notes_360}
                onChange={(e) =>
                  setForm({ ...form, risk_notes_360: e.target.value })
                }
                placeholder="决策链分歧、付款条款、数据安全顾虑等"
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>竞品信息</Label>
              <Textarea
                rows={2}
                value={form.competitor_info}
                onChange={(e) =>
                  setForm({ ...form, competitor_info: e.target.value })
                }
                placeholder="竞争对手方案差异、报价对比、客户态度"
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>跟进记录</Label>
              <Textarea
                rows={4}
                value={form.follow_up_records}
                onChange={(e) =>
                  setForm({ ...form, follow_up_records: e.target.value })
                }
                placeholder="按日期记录每次沟通要点"
              />
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ═══════════ 商机管道看板（批三）═══════════

interface PipelineCard {
  id: string;
  name: string;
  region: string | null;
  lifecycle_stage: string | null;
  intent_level: string | null;
  deal_probability: number | null;
  intent_product: string | null;
  updated_at: string;
  last_event_at: string | null;
  stagnant: boolean;
}

interface PipelineData {
  stages: { stage: string; customers: PipelineCard[] }[];
  stagnant_count: number;
  stagnant_days: number;
}

/** 拖拽改阶段的商机管道看板：7 段生命周期分列，停滞卡片亮红点 */
function PipelineBoard({ onOpen }: { onOpen: (id: string) => void }) {
  const [data, setData] = useState<PipelineData | null>(null);
  const [dragId, setDragId] = useState('');
  const [dragOver, setDragOver] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    api
      .get<PipelineData>('/api/business/crm/pipeline')
      .then((d) => setData(d))
      .catch(() =>
        toast.error('管道数据加载失败，请刷新重试'),
      );
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDrop = async (stage: string) => {
    const id = dragId;
    setDragId('');
    setDragOver('');
    if (!id || busy) return;
    const card = data?.stages
      .flatMap((s) => s.customers)
      .find((c) => c.id === id);
    if (!card || card.lifecycle_stage === stage) return;
    setBusy(true);
    try {
      await api.patch(`/api/business/crm/customers/${id}/stage`, { stage });
      toast.success(`「${card.name}」阶段已更新：${stage}`);
      load();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : '阶段更新失败，请重试',
      );
    }
    setBusy(false);
  };

  if (!data) {
    return (
      <div className="rounded-xl border border-[#e8dfcf] bg-[#fffdf8] p-8 text-center text-sm text-[#9a8f7b]">
        正在加载商机管道…
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 text-[11px] text-[#9a8f7b]">
        <span>拖拽客户卡片到目标阶段即可流转（写入阶段历史与时间线）</span>
        {data.stagnant_count > 0 && (
          <span className="flex items-center gap-1 font-medium text-red-600">
            <span className="size-2 rounded-full bg-red-500" />
            {data.stagnant_count} 个商机超过 {data.stagnant_days} 天无动作
          </span>
        )}
        <button
          onClick={load}
          className="ml-auto flex items-center gap-1 hover:text-[#a1743a]"
        >
          <RefreshCw className="size-3" />
          刷新
        </button>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-2">
        {data.stages.map((col, ci) => {
          const stagnantInCol = col.customers.filter((c) => c.stagnant).length;
          return (
            <div
              key={col.stage}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(col.stage);
              }}
              onDragLeave={() => setDragOver('')}
              onDrop={() => void handleDrop(col.stage)}
              className={`flex w-52 shrink-0 flex-col rounded-xl border p-2 transition-colors ${
                dragOver === col.stage
                  ? 'border-[#c9974f] bg-[#faf5ea]'
                  : 'border-[#e8dfcf] bg-[#fcfbf8]'
              }`}
            >
              <div className="flex items-center gap-1.5 px-1 pb-2">
                <span
                  className="size-2 rounded-full"
                  style={{ background: STAGE_COLORS[ci] }}
                />
                <span className="text-xs font-semibold text-foreground">
                  {col.stage}
                </span>
                <span className="rounded-full bg-[#f0ead9] px-1.5 text-[10px] text-[#8a5f2e]">
                  {col.customers.length}
                </span>
                {stagnantInCol > 0 && (
                  <span
                    className="ml-auto size-1.5 rounded-full bg-red-500"
                    title={`${stagnantInCol} 个停滞`}
                  />
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                {col.customers.map((card) => (
                  <button
                    key={card.id}
                    draggable
                    onDragStart={() => setDragId(card.id)}
                    onDragEnd={() => {
                      setDragId('');
                      setDragOver('');
                    }}
                    onClick={() => onOpen(card.id)}
                    className={`cursor-grab rounded-lg border bg-white p-2 text-left active:cursor-grabbing ${
                      dragId === card.id
                        ? 'border-[#c9974f] opacity-50'
                        : card.stagnant
                          ? 'border-red-200 hover:border-[#c9974f]'
                          : 'border-[#e8dfcf] hover:border-[#c9974f]'
                    }`}
                    title={
                      card.stagnant
                        ? `已超过 ${data.stagnant_days} 天无动作，点击查看 360 档案`
                        : '拖拽流转阶段，点击查看 360 档案'
                    }
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {card.name}
                      </span>
                      {card.stagnant && (
                        <span
                          className="size-1.5 shrink-0 rounded-full bg-red-500"
                          title="停滞预警"
                        />
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {card.region && (
                        <span className="text-[10px] text-[#9a8f7b]">
                          {card.region}
                        </span>
                      )}
                      {card.intent_level && (
                        <span
                          className={`rounded px-1 text-[9px] ${INTENT_BADGE[card.intent_level] || 'bg-muted text-muted-foreground'}`}
                        >
                          {card.intent_level}意向
                        </span>
                      )}
                      {card.deal_probability != null && (
                        <span className="ml-auto text-[10px] tabular-nums text-[#8a5f2e]">
                          {card.deal_probability}%
                        </span>
                      )}
                    </div>
                    {card.intent_product && (
                      <p className="mt-0.5 truncate text-[10px] text-[#9a8f7b]">
                        {card.intent_product}
                      </p>
                    )}
                  </button>
                ))}
                {col.customers.length === 0 && (
                  <div className="rounded-lg border border-dashed border-[#e8dfcf] p-3 text-center text-[10px] text-[#a99b89]">
                    拖拽客户到此
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ═══════════ 客户 360° 详情抽屉 ═══════════

/** 可折叠档案区块（默认生命周期展开，其余首屏收起） */
function DrawerSection({
  icon: Icon,
  title,
  extra,
  defaultOpen = false,
  children,
}: {
  icon: typeof Target;
  title: string;
  extra?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rounded-xl border border-border bg-card">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
        aria-expanded={open}
      >
        <Icon className="size-3.5 text-primary" />
        <span className="text-xs font-semibold text-foreground">{title}</span>
        {extra}
        <ChevronDown
          className={`ml-auto size-4 text-muted-foreground transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>
      {open && (
        <div className="border-t border-border/60 px-3 py-3">{children}</div>
      )}
    </section>
  );
}

function Customer360Drawer({
  customer: c,
  proposals,
  projects,
  canEdit,
  agentBusy,
  onClose,
  onAgent,
  odooStages,
  onSetStage,
  stageSaving,
  onSavePatch,
  onEdit,
}: {
  customer: CrmCustomer;
  proposals: {
    id: string;
    name: string;
    version: string;
    related_customer_id: string | null;
  }[];
  projects: {
    id: string;
    name: string;
    customer_id: string | null;
    status: string;
  }[];
  canEdit: boolean;
  agentBusy: boolean;
  /** Odoo 阶段清单（阶段链渲染 + 「推进」目标都用它） */
  odooStages: OdooStage[];
  onClose: () => void;
  onAgent: (c: CrmCustomer, kind: AgentKind) => void;
  /** 切到指定 Odoo 阶段（stage_id）—— 详情抽屉里的阶段链就调它 */
  onSetStage: (c: CrmCustomer, stageId: number) => void;
  stageSaving: boolean;
  onSavePatch: (
    patch: Partial<Pick<CrmCustomer, 'decision_chain' | 'comm_records'>>,
  ) => Promise<boolean>;
  onEdit: (c: CrmCustomer) => void;
}) {
  const relatedProposals = proposals.filter(
    (p) => p.related_customer_id === c.id,
  );
  const relatedProjects = projects.filter((p) => p.customer_id === c.id);
  // 「推进」= Odoo 阶段链上的下一档（不跳档、不越界）
  const curStageIdx = odooStages.findIndex((s) => s.id === c.odoo_stage_id);
  const nextStage =
    curStageIdx >= 0 && curStageIdx < odooStages.length - 1
      ? odooStages[curStageIdx + 1]
      : null;
  // 决策链 / 纪要的手动补录表单（仅可编辑客户显示）
  const [chainForm, setChainForm] = useState<{
    name: string;
    role: string;
    attitude: string;
  } | null>(null);
  const [recordForm, setRecordForm] = useState<{
    date: string;
    channel: string;
    summary: string;
  } | null>(null);
  const [patchBusy, setPatchBusy] = useState(false);
  // ── WhatsApp 沟通记录 Dialog（E 包：替换原 window.prompt，支持多行输入）──
  const [waOpen, setWaOpen] = useState(false);
  const [waText, setWaText] = useState('');
  const [waBusy, setWaBusy] = useState(false);

  // 客户维度业务数据：聚合时间线 / 跟进任务 / 联系人（进抽屉即拉取）
  const [timeline, setTimeline] = useState<Timeline360Event[] | null>(null);
  const [followUps, setFollowUps] = useState<FollowUpItem[] | null>(null);
  const [contacts, setContacts] = useState<
    | {
        id: string;
        name: string;
        title?: string | null;
        email?: string | null;
        phone?: string | null;
        is_primary?: number;
      }[]
    | null
  >(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [taskBusy, setTaskBusy] = useState(false);

  // 海关侧画像：进抽屉即拉一次，供「海关采购记录」卡片与 AI 提示词共用。
  // undefined = 加载中，null = 拉取失败（卡片降级为不可用，不影响其它区块）。
  const [customs, setCustoms] = useState<CrmCustomsMatch | null | undefined>(
    undefined,
  );

  useEffect(() => {
    let cancelled = false;
    setCustoms(undefined);
    api
      .get<CrmCustomsMatch>(`/api/data/customers/${c.id}/customs`)
      .then((data) => {
        if (!cancelled) setCustoms(data);
      })
      .catch(() => {
        if (!cancelled) setCustoms(null);
      });
    return () => {
      cancelled = true;
    };
  }, [c.id]);

  const loadCustomerBiz = useMemo(
    () => () => {
      api
        .get<{ events: Timeline360Event[] }>(
          `/api/business/crm/customers/${c.id}/timeline360?limit=60`,
        )
        .then((d) => setTimeline(d.events || []))
        .catch(() => setTimeline([]));
      api
        .get<{ follow_ups: FollowUpItem[] }>(
          `/api/business/follow-ups?customer_id=${c.id}&limit=20`,
        )
        .then((d) => setFollowUps(d.follow_ups || []))
        .catch(() => setFollowUps([]));
      api
        .get<{
          contacts: {
            id: string;
            name: string;
            title?: string | null;
            email?: string | null;
            phone?: string | null;
            is_primary?: number;
          }[];
        }>(`/api/business/crm/customers/${c.id}/contacts`)
        .then((d) => setContacts(d.contacts || []))
        .catch(() => setContacts([]));
    },
    [c.id],
  );

  useEffect(() => {
    setTimeline(null);
    setFollowUps(null);
    setContacts(null);
    setTaskTitle('');
    setTaskDue('');
    loadCustomerBiz();
  }, [loadCustomerBiz]);

  const addFollowUp = async () => {
    if (!taskTitle.trim() || taskBusy) return;
    setTaskBusy(true);
    try {
      await api.post('/api/business/follow-ups', {
        customer_id: c.id,
        title: taskTitle.trim(),
        due_at: taskDue || null,
      });
      toast.success('已创建跟进任务');
      setTaskTitle('');
      setTaskDue('');
      loadCustomerBiz();
    } catch {
      toast.error('创建失败');
    }
    setTaskBusy(false);
  };

  const doneFollowUp = async (id: string) => {
    try {
      await api.post(`/api/business/follow-ups/${id}/complete`, {});
      loadCustomerBiz();
    } catch {
      toast.error('操作失败');
    }
  };

  // 报价单打印 / 导出（取该客户主要联系人邮箱作买方抬头）
  const primaryContact = contacts?.find((p) => p.is_primary) || contacts?.[0];
  /**
   * 收件邮箱：优先联系人，**回落客户自身的 email**。
   * 兜底的必要性：Odoo 现有数据里没有「联系人」这一层（子联系人 0 条），
   * 邮箱直接挂在公司 partner 上。只认 primaryContact 会让发信入口在
   * contacts 拉取失败/为空时整块不可用。
   */
  const contactEmail = primaryContact?.email || c.email || '';
  const [printBusy, setPrintBusy] = useState(false);
  const handlePrintQuotation = async (qid: string) => {
    if (printBusy) return;
    setPrintBusy(true);
    try {
      await printQuotation(qid, {
        customerName: c.name,
        customerCountry: c.region,
        contactName: c.contact_name,
        contactTitle: c.contact_title,
        contactEmail: contactEmail || null,
        contactPhone: primaryContact?.phone || null,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '打开打印窗口失败');
    }
    setPrintBusy(false);
  };
  const handleExportQuotation = async (qid: string) => {
    try {
      await exportQuotationCsv(qid, c.name);
      toast.success('CSV 已下载');
    } catch {
      toast.error('导出失败');
    }
  };

  // ── 一对一邮件（批二触达闭环）：从抽屉直接单封发送并归档时间线 ──
  const [mailAccounts, setMailAccounts] = useState<
    { id: string; address: string }[] | null
  >(null);
  const [mailForm, setMailForm] = useState({
    account_id: '',
    subject: '',
    body: '',
  });
  const [mailBusy, setMailBusy] = useState(false);
  useEffect(() => {
    api
      .get<{ accounts: { id: string; email_address: string }[] }>(
        '/api/business/mail/accounts',
      )
      .then((d) =>
        setMailAccounts(
          (d.accounts || []).map((a) => ({
            id: a.id,
            address: a.email_address,
          })),
        ),
      )
      .catch(() => setMailAccounts([]));
  }, []);
  const sendMail = async () => {
    if (mailBusy) return;
    if (!mailForm.subject.trim() || !mailForm.body.trim()) {
      toast.error('请填写主题与正文');
      return;
    }
    setMailBusy(true);
    try {
      const r = await sendOneToOneEmail({
        customerId: c.id,
        contactId: primaryContact?.id,
        subject: mailForm.subject.trim(),
        body: mailForm.body,
        accountId: mailForm.account_id || undefined,
      });
      toast.success(
        r.trackingEnabled
          ? '邮件已发送（已启用打开追踪），并归档到客户时间线'
          : '邮件已发送，并归档到客户时间线',
      );
      setMailForm({ account_id: '', subject: '', body: '' });
      loadCustomerBiz();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : '发送失败，请检查发件邮箱账户',
      );
    }
    setMailBusy(false);
  };

  // ── WhatsApp 轻集成：一键跳转 wa.me + 手动记录沟通 ──
  const waPhone = (primaryContact?.phone || c.contact_phone || '').replace(
    /[^0-9]/g,
    '',
  );
  /** Dialog 的「确定」：写入客户时间线（逻辑与原 prompt 版一致） */
  const recordWhatsApp = async () => {
    if (!waText.trim()) return;
    setWaBusy(true);
    try {
      await api.post(`/api/business/crm/customers/${c.id}/timeline`, {
        event_type: 'note',
        summary: `WhatsApp 沟通：${waText.trim()}`,
      });
      toast.success('已记录到客户时间线');
      setWaOpen(false);
      setWaText('');
      loadCustomerBiz();
    } catch {
      toast.error('记录失败');
    } finally {
      setWaBusy(false);
    }
  };

  // ── AI 客户背调（轻版）：生成结构化背调提示词，一键复制给数字员工 ──
  const buildResearchPrompt = () =>
    [
      `请对以下外贸客户做背调，并输出结构化简报（公司实力 / 主营产品 / 目标市场 / 采购行为线索 / 风险点 / 建议切入话术）：`,
      `客户名称：${c.name}`,
      c.region ? `国家/地区：${c.region}` : '',
      c.industry ? `行业：${c.industry}` : '',
      c.company_type ? `类型：${c.company_type}` : '',
      c.contact_name
        ? `联系人：${c.contact_name}${c.contact_title ? `（${c.contact_title}）` : ''}`
        : '',
      c.intent_product ? `意向产品：${c.intent_product}` : '',
      c.key_requirements ? `已知需求：${c.key_requirements}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  // 海关线索提示词：本地库命中时把结构化数据直接拼进去（Agent 不必空口检索），
  // 未命中/加载失败则保持原来的「去检索」文案。
  const buildCustomsPrompt = () => {
    const s = customs?.matched ? customs.summary : null;
    const hs = (s?.topHs6 ?? []).map((h) => h.hs6).join(' / ');
    const by = customs?.matchedBy === 'domain' ? '域名' : '公司名归一';
    return [
      s
        ? '请基于下列**已入库的海关采购数据**，补充检索并输出结构化线索报告（采购品类与规模 / 采购频率 / 现有供应商结构 / 供应商切换与新买家信号 / 可切入点）：'
        : '请检索以下客户的海关数据线索（公开贸易数据/采购记录/供应商切换信号），输出结构化线索报告（近期采购品类 / 采购频率与规模 / 现有供应商区域 / 可切入点）：',
      `客户名称：${c.name}`,
      c.region ? `国家/地区：${c.region}` : '',
      c.industry ? `行业：${c.industry}` : '',
      c.intent_product ? `关注品类：${c.intent_product}` : '',
      s ? `—— 本地海关数据（近 ${s.windowMonths} 个月，按${by}匹配）——` : '',
      s
        ? `采购金额：$${Math.round(s.amountUsd).toLocaleString('en-US')} / 成交 ${s.shipments} 单 / 供应商 ${s.supplierCount} 家`
        : '',
      s && hs ? `主要 HS：${hs}` : '',
      s?.lastSeen ? `最后船期：${s.lastSeen}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  };
  const [copied, setCopied] = useState(false);
  const [researchTab, setResearchTab] = useState<'research' | 'customs'>(
    'research',
  );
  const copyPrompt = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success('提示词已复制，可粘贴到数字员工对话发起检索');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('复制失败，请手动选择文本');
    }
  };

  const submitChain = async () => {
    if (!chainForm || !chainForm.name.trim() || patchBusy) return;
    setPatchBusy(true);
    const ok = await onSavePatch({
      decision_chain: [
        ...(c.decision_chain || []),
        {
          name: chainForm.name.trim(),
          role: chainForm.role.trim() || '未知',
          attitude: chainForm.attitude.trim() || '待定',
        },
      ],
    });
    setPatchBusy(false);
    if (ok) {
      setChainForm(null);
    }
  };

  const submitRecord = async () => {
    if (!recordForm || !recordForm.summary.trim() || patchBusy) return;
    setPatchBusy(true);
    const ok = await onSavePatch({
      comm_records: [
        ...(c.comm_records || []),
        {
          date: recordForm.date || new Date().toISOString().slice(0, 10),
          channel: recordForm.channel.trim() || '电话',
          summary: recordForm.summary.trim(),
        },
      ],
    });
    setPatchBusy(false);
    if (ok) {
      setRecordForm(null);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/25"
        onClick={onClose}
        aria-hidden
      />
      <aside
        className="fixed right-0 top-0 z-50 flex h-full w-full max-w-xl flex-col border-l border-border bg-background shadow-2xl"
        role="dialog"
        aria-label={`客户360档案：${c.name}`}
      >
        {/* 抽屉头 */}
        <div className="flex items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-foreground">
                {c.name}
              </span>
              {(c.pool || 'private') === 'public' ? (
                <Badge
                  variant="outline"
                  className="border-bronze-300 bg-bronze-50 text-[10px] text-bronze-700"
                >
                  <Anchor className="mr-0.5 size-2.5" />
                  公海
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-primary/20 bg-brand-50 text-[10px] text-primary"
                >
                  私海
                </Badge>
              )}
              <Badge variant="secondary" className={STAGE_BADGE[c.stage] || ''}>
                {c.stage}
              </Badge>
              {c.intent_level && (
                <Badge
                  variant="secondary"
                  className={INTENT_BADGE[c.intent_level] || ''}
                >
                  意向·{c.intent_level}
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {c.industry} · {c.region} · {c.contact_name}
              {c.contact_title ? `（${c.contact_title}）` : ''}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {/* 业务阶段（Odoo crm.stage）：可点击直接切换 */}
          <DrawerSection
            icon={Target}
            title="业务阶段"
            defaultOpen
            extra={
              typeof c.deal_probability === 'number' ? (
                <span className="ml-2 text-xs text-primary">
                  成交概率 {c.deal_probability}%
                </span>
              ) : undefined
            }
          >
            {/* 阶段链：点击任一阶段即切换（与 Odoo 看板一致，不另造阶段） */}
            <div className="flex flex-wrap items-center gap-1">
              {odooStages.map((st) => {
                const active = c.odoo_stage_id === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    disabled={!canEdit || stageSaving}
                    onClick={() => onSetStage(c, st.id)}
                    title={
                      !canEdit
                        ? '无权修改该客户'
                        : active
                          ? `当前阶段：${st.label}`
                          : `切换到「${st.label}」`
                    }
                    className={`rounded px-2 py-1 text-[11px] transition-colors disabled:cursor-not-allowed ${
                      active
                        ? st.is_won
                          ? 'bg-emerald-600 font-medium text-white'
                          : 'bg-[#c9974f] font-medium text-white'
                        : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {st.label}
                  </button>
                );
              })}
              {!odooStages.length && (
                <span className="text-xs text-muted-foreground">阶段加载中…</span>
              )}
              {stageSaving && (
                <span className="text-[11px] text-muted-foreground">保存中…</span>
              )}
            </div>
            {/* 阶段流转时序 */}
            {(c.stage_history || []).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {c.stage_history!.slice(-4).map((h, i) => (
                  <span
                    key={i}
                    className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  >
                    {h.stage} · {(h.at || '').slice(5, 10)}
                  </span>
                ))}
              </div>
            )}
            {canEdit && nextStage && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2 h-7 text-xs"
                disabled={stageSaving}
                onClick={() => onSetStage(c, nextStage.id)}
              >
                推进至「{nextStage.label}」
              </Button>
            )}
          </DrawerSection>

          {/* 海关采购记录（R1-a 数据底座）：命中显示近 12 月汇总，未命中走虚线空态 */}
          <DrawerSection
            icon={Ship}
            title="海关采购记录"
            defaultOpen
            extra={
              customs?.matched && customs.summary ? (
                <span className="ml-2 text-[10px] text-muted-foreground">
                  近 {customs.summary.windowMonths} 个月 {customs.summary.shipments} 单
                </span>
              ) : undefined
            }
          >
            {customs === undefined ? (
              <p className="text-xs text-muted-foreground">加载中…</p>
            ) : customs === null ? (
              <p className="text-xs text-muted-foreground">
                海关数据接口暂不可用，稍后再试。
              </p>
            ) : customs.matched && customs.summary ? (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {[
                    {
                      label: '采购金额',
                      value: `$${Math.round(customs.summary.amountUsd).toLocaleString('en-US')}`,
                    },
                    { label: '单量', value: `${customs.summary.shipments}` },
                    { label: '供应商', value: `${customs.summary.supplierCount}` },
                    {
                      label: '最后船期',
                      value: customs.summary.lastSeen?.slice(0, 10) ?? '—',
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-lg border border-border bg-card px-2 py-1.5"
                    >
                      <div className="text-[10px] text-muted-foreground">{item.label}</div>
                      <div
                        className="mt-0.5 truncate text-[11px] font-semibold leading-tight tabular-nums text-[#1e3a5f]"
                        title={item.value}
                      >
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-foreground">主要 HS</span>
                  {customs.summary.topHs6.slice(0, 3).map((hs) => (
                    <span
                      key={hs.hs6}
                      className="rounded bg-[#1e3a5f]/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-[#1e3a5f]"
                      title={`${hs.hs6} · ${hs.shipments} 单`}
                    >
                      {hs.hs6}
                    </span>
                  ))}
                  <span className="ml-auto text-[10px] text-muted-foreground">
                    匹配方式：{customs.matchedBy === 'domain' ? '域名' : '公司名归一'}
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  完整记录整理中（海关数据将以本地资料形态接入）
                </span>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-border bg-card px-3 py-3 text-center">
                <p className="text-[11px] text-muted-foreground">
                  本地库暂无该客户的海关记录
                  {customs.reason === 'ambiguous' && customs.candidates?.length
                    ? `（有 ${customs.candidates.length} 个同名候选，可人工确认）`
                    : ''}
                </p>
                <span className="mt-1.5 inline-block text-[11px] text-muted-foreground">
                  海关数据将以本地资料形态接入，暂不支持在页内查询
                </span>
              </div>
            )}
          </DrawerSection>

          {/* 业务往来时间线（询盘/报价/订单/回款/邮件/任务/记录 聚合） */}
          <DrawerSection
            icon={History}
            title="业务往来时间线"
            defaultOpen
            extra={
              <span className="ml-2 text-[10px] text-muted-foreground">
                {timeline ? `${timeline.length} 条` : ''}
              </span>
            }
          >
            {timeline === null ? (
              <p className="text-xs text-muted-foreground">加载中…</p>
            ) : timeline.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无业务往来记录</p>
            ) : (
              <ol className="relative max-h-72 space-y-2 overflow-y-auto border-l border-border pl-3">
                {timeline.map((e) => {
                  const TlIcon = timelineIcon(e.kind);
                  return (
                    <li
                      key={`${e.kind}-${e.id}`}
                      className="relative"
                    >
                      <span className="absolute -left-[17px] top-1 size-2 rounded-full bg-ring" />
                      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                        <TlIcon className="size-3" />
                        <span>{(e.at || '').slice(0, 10)}</span>
                        {e.status && (
                          <span className="rounded bg-muted px-1 py-0.5">
                            {e.status}
                          </span>
                        )}
                        {typeof e.amount === 'number' && (
                          <span className="ml-auto font-medium text-foreground">
                            {e.currency || 'USD'} {e.amount.toLocaleString()}
                          </span>
                        )}
                      </div>
                      <p className="text-xs leading-5 text-foreground/85">
                        {e.summary}
                        {e.detail ? ` · ${e.detail}` : ''}
                      </p>
                      {e.kind === 'quotation' && (
                        <div className="mt-1 flex gap-1.5">
                          <button
                            onClick={() => handlePrintQuotation(e.id)}
                            className="rounded-md border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            打印报价单（PDF）
                          </button>
                          <button
                            onClick={() => handleExportQuotation(e.id)}
                            className="rounded-md border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            导出 CSV
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </DrawerSection>

          {/* 跟进任务（本客户） */}
          <DrawerSection
            icon={ClipboardList}
            title="跟进任务"
            defaultOpen
            extra={
              <span className="ml-2 text-[10px] text-muted-foreground">
                {followUps
                  ? `${followUps.filter((t) => t.status === '待跟进').length} 项待跟进`
                  : ''}
              </span>
            }
          >
            {followUps === null ? (
              <p className="text-xs text-muted-foreground">加载中…</p>
            ) : (
              <>
                {followUps.filter((t) => t.status === '待跟进').length ===
                0 ? (
                  <p className="text-xs text-muted-foreground">
                    暂无待跟进任务
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {followUps
                      .filter((t) => t.status === '待跟进')
                      .map((t) => (
                        <li
                          key={t.id}
                          className="flex items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs"
                        >
                          <span className="truncate text-foreground">
                            {t.title}
                          </span>
                          {t.due_at && (
                            <span
                              className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                                t.due_at < todayLocal()
                                  ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                  : 'bg-brand-100 text-primary'
                              }`}
                            >
                              {t.due_at === todayLocal() ? '今天' : t.due_at}
                            </span>
                          )}
                          <button
                            onClick={() => doneFollowUp(t.id)}
                            className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                            aria-label="完成任务"
                          >
                            <Check className="size-3" />
                          </button>
                        </li>
                      ))}
                  </ul>
                )}
                {canEdit && (
                  <div className="mt-2 flex gap-1.5">
                    <Input
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') addFollowUp();
                      }}
                      placeholder="下一步跟进动作（如：发报价单）"
                      className="h-7 flex-1 text-xs"
                    />
                    <Input
                      type="date"
                      value={taskDue}
                      onChange={(e) => setTaskDue(e.target.value)}
                      className="h-7 w-36 text-xs"
                    />
                    <Button
                      size="sm"
                      className="h-7 shrink-0 text-xs"
                      disabled={taskBusy || !taskTitle.trim()}
                      onClick={addFollowUp}
                    >
                      添加
                    </Button>
                  </div>
                )}
              </>
            )}
          </DrawerSection>

          {/* 联系人 */}
          <DrawerSection
            icon={UserRound}
            title="联系人"
            extra={
              <span className="ml-2 text-[10px] text-muted-foreground">
                {contacts ? `${contacts.length} 人` : ''}
              </span>
            }
          >
            {contacts === null ? (
              <p className="text-xs text-muted-foreground">加载中…</p>
            ) : contacts.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无联系人</p>
            ) : (
              <ul className="space-y-1.5">
                {contacts.map((p) => (
                  <li
                    key={p.id}
                    className="flex flex-wrap items-center gap-x-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium text-foreground">
                      {p.name}
                      {p.is_primary ? (
                        <span className="ml-1 rounded bg-brand-100 px-1 text-[10px] text-primary">
                          主要
                        </span>
                      ) : null}
                    </span>
                    {p.title && (
                      <span className="text-[11px] text-muted-foreground">
                        {p.title}
                      </span>
                    )}
                    {(p.email || p.phone) && (
                      <span className="ml-auto text-[11px] text-muted-foreground">
                        {[p.email, p.phone].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </DrawerSection>

          {/* 一对一邮件（批二触达闭环） */}
          <DrawerSection
            icon={Send}
            title="发邮件"
            extra={
              <span className="ml-2 text-[10px] text-muted-foreground">
                {contactEmail
                  ? `至 ${contactEmail}`
                  : '主要联系人无邮箱'}
              </span>
            }
          >
            {contactEmail ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <select
                    value={mailForm.account_id}
                    onChange={(e) =>
                      setMailForm({ ...mailForm, account_id: e.target.value })
                    }
                    className="h-8 flex-1 rounded-lg border border-border bg-muted/30 px-2 text-xs outline-none"
                    aria-label="选择发件邮箱"
                  >
                    <option value="">
                      {mailAccounts === null
                        ? '加载发件邮箱…'
                        : mailAccounts.length === 0
                          ? '⚠ 尚未配置发件邮箱（邮件页 → 管理邮箱）'
                          : '默认发件邮箱（第一个启用账户）'}
                    </option>
                    {(mailAccounts || []).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.address}
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  value={mailForm.subject}
                  onChange={(e) =>
                    setMailForm({ ...mailForm, subject: e.target.value })
                  }
                  placeholder="邮件主题"
                  className="h-8 text-xs"
                />
                <Textarea
                  value={mailForm.body}
                  onChange={(e) =>
                    setMailForm({ ...mailForm, body: e.target.value })
                  }
                  rows={4}
                  placeholder="邮件正文…"
                  className="text-xs"
                />
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-muted-foreground">
                    发送后自动归档到客户时间线
                  </span>
                  <Button
                    size="sm"
                    className="h-7 px-3 text-[11px]"
                    disabled={mailBusy}
                    onClick={() => void sendMail()}
                  >
                    <Send className="mr-1 size-3" />
                    {mailBusy ? '发送中…' : '发送'}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                该客户主要联系人没有邮箱，请先在联系人中补充。
              </p>
            )}
          </DrawerSection>

          {/* WhatsApp 轻集成 */}
          <DrawerSection icon={MessageCircle} title="WhatsApp / 社媒">
            <div className="flex flex-wrap items-center gap-2">
              {waPhone ? (
                <>
                  <a
                    href={`https://wa.me/${waPhone}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[11px] font-semibold text-white hover:bg-emerald-700"
                  >
                    <MessageCircle className="size-3" />
                    发起 WhatsApp 沟通
                  </a>
                  <span className="text-[10px] text-muted-foreground">
                    +{waPhone}
                  </span>
                </>
              ) : (
                <span className="text-xs text-muted-foreground">
                  联系人未填手机号，无法生成 WhatsApp 链接。
                </span>
              )}
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-7 px-2 text-[11px]"
                onClick={() => {
                  setWaText('');
                  setWaOpen(true);
                }}
              >
                <MessageSquarePlus className="mr-1 size-3" />
                记录沟通
              </Button>
            </div>
          </DrawerSection>

          {/* AI 客户背调（轻版） */}
          <DrawerSection icon={BrainCircuit} title="AI 客户背调 / 海关数据">
            <div className="space-y-2">
              <p className="text-[11px] text-muted-foreground">
                生成结构化提示词，复制后发给数字员工执行联网背调或海关数据线索检索。
              </p>
              <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-2 text-[10px] leading-relaxed text-muted-foreground">
                {researchTab === 'research'
                  ? buildResearchPrompt()
                  : buildCustomsPrompt()}
              </pre>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-3 text-[11px]"
                  onClick={() => void copyPrompt(researchTab === 'research' ? buildResearchPrompt() : buildCustomsPrompt())}
                >
                  {copied ? (
                    <Check className="mr-1 size-3" />
                  ) : (
                    <Copy className="mr-1 size-3" />
                  )}
                  {copied ? '已复制' : '复制提示词'}
                </Button>
                <div className="flex items-center gap-1 rounded-lg border border-border p-0.5">
                  <button
                    onClick={() => setResearchTab('research')}
                    className={`rounded-md px-2 py-0.5 text-[10px] ${
                      researchTab === 'research'
                        ? 'bg-[#faf5ea] font-medium text-[#a1743a]'
                        : 'text-muted-foreground'
                    }`}
                  >
                    客户背调
                  </button>
                  <button
                    onClick={() => setResearchTab('customs')}
                    className={`rounded-md px-2 py-0.5 text-[10px] ${
                      researchTab === 'customs'
                        ? 'bg-[#faf5ea] font-medium text-[#a1743a]'
                        : 'text-muted-foreground'
                    }`}
                  >
                    海关数据
                  </button>
                </div>
              </div>
            </div>
          </DrawerSection>

          {/* 工商背调 */}
          <DrawerSection icon={Landmark} title="企业工商背调">
            <Button
              size="sm"
              variant="ghost"
              className="mb-1.5 h-6 px-2 text-[11px]"
              disabled={agentBusy}
              onClick={() => onAgent(c, 'customer-research')}
            >
              <Radar className="mr-1 size-3" />
              AI 补全
            </Button>
            <p className="text-xs leading-5 text-foreground/85">
              {c.business_profile || '暂无背调信息，点击「AI 补全」自动生成'}
            </p>
          </DrawerSection>

          {/* 组织决策链 */}
          <DrawerSection
            icon={Network}
            title="组织决策链"
            extra={
              <span className="ml-2 text-[10px] text-muted-foreground">
                {c.decision_chain?.length || 0} 位关键人
              </span>
            }
          >
            {(c.decision_chain || []).length === 0 ? (
              <p className="text-xs text-muted-foreground">决策链未摸排</p>
            ) : (
              <ul className="space-y-1.5">
                {c.decision_chain!.map((n, i) => (
                  <li
                    key={i}
                    className="flex items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5"
                  >
                    <span className="text-xs font-medium text-foreground">
                      {n.name}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {n.role}
                    </span>
                    <span
                      className={`ml-auto rounded px-1.5 py-0.5 text-[10px] ${
                        n.attitude.includes('支持') ||
                        n.attitude.includes('认可') ||
                        n.attitude.includes('满意') ||
                        n.attitude.includes('同意')
                          ? 'bg-emerald-100 text-emerald-700'
                          : n.attitude.includes('谨慎') ||
                              n.attitude.includes('分歧') ||
                              n.attitude.includes('待')
                            ? 'bg-amber-100 text-amber-700'
                            : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {n.attitude}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  disabled={patchBusy}
                  onClick={() =>
                    setChainForm({ name: '', role: '', attitude: '待定' })
                  }
                >
                  <UserRoundPlus className="mr-1 size-3" />
                  添加关键人
                </Button>
                {chainForm && (
                  <div className="mt-1.5 space-y-1.5 rounded-lg border border-border bg-muted/30 p-2">
                    <Input
                      value={chainForm.name}
                      onChange={(e) =>
                        setChainForm({ ...chainForm, name: e.target.value })
                      }
                      placeholder="姓名"
                      className="h-7 text-xs"
                    />
                    <Input
                      value={chainForm.role}
                      onChange={(e) =>
                        setChainForm({ ...chainForm, role: e.target.value })
                      }
                      placeholder="职务（如：总经理）"
                      className="h-7 text-xs"
                    />
                    <div className="flex items-center gap-1">
                      {['支持', '谨慎', '待定'].map((a) => (
                        <button
                          key={a}
                          type="button"
                          onClick={() =>
                            setChainForm({ ...chainForm, attitude: a })
                          }
                          className={`rounded-md px-2 py-1 text-[10px] ${
                            chainForm.attitude === a
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-muted text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {a}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        className="h-7 flex-1 text-xs"
                        disabled={patchBusy || !chainForm.name.trim()}
                        onClick={submitChain}
                      >
                        保存
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setChainForm(null)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </DrawerSection>

          {/* 沟通纪要时序 */}
          <DrawerSection icon={History} title="沟通纪要时序">
            <Button
              size="sm"
              variant="ghost"
              className="mb-1.5 h-6 px-2 text-[11px]"
              disabled={agentBusy}
              onClick={() => onAgent(c, 'followup-notes')}
            >
              <MessageSquareText className="mr-1 size-3" />
              AI 生成纪要
            </Button>
            {(c.comm_records || []).length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无沟通记录</p>
            ) : (
              <ol className="relative space-y-2 border-l border-border pl-3">
                {c.comm_records!.map((r, i) => (
                  <li key={i} className="relative">
                    <span className="absolute -left-[17px] top-1 size-2 rounded-full bg-ring" />
                    <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span>{r.date || '日期未知'}</span>
                      <span>{r.channel}</span>
                    </div>
                    <p className="text-xs leading-5 text-foreground/85">
                      {r.summary}
                    </p>
                  </li>
                ))}
              </ol>
            )}
            {canEdit && (
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  disabled={patchBusy}
                  onClick={() =>
                    setRecordForm({
                      date: new Date().toISOString().slice(0, 10),
                      channel: '',
                      summary: '',
                    })
                  }
                >
                  <MessageSquarePlus className="mr-1 size-3" />
                  手动补录
                </Button>
                {recordForm && (
                  <div className="mt-1.5 space-y-1.5 rounded-lg border border-border bg-muted/30 p-2">
                    <div className="flex flex-wrap gap-1.5">
                      <Input
                        type="date"
                        value={recordForm.date}
                        onChange={(e) =>
                          setRecordForm({ ...recordForm, date: e.target.value })
                        }
                        className="h-7 w-36 text-xs"
                      />
                      <Input
                        value={recordForm.channel}
                        onChange={(e) =>
                          setRecordForm({
                            ...recordForm,
                            channel: e.target.value,
                          })
                        }
                        placeholder="渠道（如：电话）"
                        className="h-7 min-w-28 flex-1 text-xs"
                      />
                    </div>
                    <Textarea
                      value={recordForm.summary}
                      onChange={(e) =>
                        setRecordForm({
                          ...recordForm,
                          summary: e.target.value,
                        })
                      }
                      placeholder="沟通内容摘要"
                      className="min-h-16 text-xs"
                    />
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        className="h-7 flex-1 text-xs"
                        disabled={patchBusy || !recordForm.summary.trim()}
                        onClick={submitRecord}
                      >
                        保存
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setRecordForm(null)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </DrawerSection>

          {/* 配套方案与项目 */}
          <DrawerSection icon={FileCheck2} title="配套方案与项目">
            {relatedProjects.length === 0 && relatedProposals.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无关联方案/项目</p>
            ) : (
              <div className="space-y-1.5">
                {relatedProjects.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs"
                  >
                    <span className="text-foreground">{p.name}</span>
                    <span className="ml-auto text-[10px] text-muted-foreground">
                      项目 · {p.status}
                    </span>
                  </div>
                ))}
                {relatedProposals.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs"
                  >
                    <span className="text-foreground">{p.name}</span>
                    <span className="ml-auto text-[10px] text-muted-foreground">
                      方案 · {p.version}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </DrawerSection>

          {/* 需求卡点 + 竞品 */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <DrawerSection icon={AlertTriangle} title="需求卡点">
              <p className="text-xs leading-5 text-foreground/80">
                {c.risk_notes_360 || '暂无'}
              </p>
            </DrawerSection>
            <DrawerSection icon={Swords} title="竞品信息">
              <p className="text-xs leading-5 text-foreground/80">
                {c.competitor_info || '暂无'}
              </p>
            </DrawerSection>
          </section>

          {/* 跟进预警 */}
          {c.next_follow_up_at &&
            new Date(c.next_follow_up_at) < new Date() &&
            !isWonOrClosed(c) && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
                <BellRing className="size-4 shrink-0 text-amber-600" />
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  跟进预警：下次跟进时间 {c.next_follow_up_at.slice(0, 10)}{' '}
                  已逾期， 建议立即安排触达（AI 可一键生成跟进纪要补录）
                </p>
              </div>
            )}
        </div>

        {/* 抽屉底：编辑入口（本人或管理员） */}
        {canEdit && (
          <div className="border-t border-border p-3">
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              onClick={() => onEdit(c)}
            >
              <Pencil className="mr-1 size-3.5" />
              编辑客户资料
            </Button>
          </div>
        )}
      </aside>

      {/* WhatsApp 沟通记录（E 包：替代 window.prompt，多行输入） */}
      <Dialog open={waOpen} onOpenChange={(open) => !open && setWaOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>记录 WhatsApp 沟通</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            记录本次沟通要点，确认后写入客户时间线（{c.name}）。
          </p>
          <Textarea
            rows={4}
            value={waText}
            onChange={(e) => setWaText(e.target.value)}
            placeholder="例：确认了 DN50 对焊法兰年用量约 2 万件，目标价 FOB $12.5，下月初寄样"
            autoFocus
          />
          <div className="mt-1 flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={waBusy}
              onClick={() => setWaOpen(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={waBusy || !waText.trim()}
              onClick={() => void recordWhatsApp()}
            >
              {waBusy ? '保存中…' : '确定'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
