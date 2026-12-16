// 投标作战台（海江，2026-12-14）
//
// ★ 导航结构严格照原型（doubao 原型 app_17kyr88y9t8）：
//   一级 = 应用：招投标 / 物料估量 / 知识库 —— 这三项由平台侧栏承担，
//        物料估量是 modules/MaterialsPage，知识库是 modules/knowledge。
//   二级 = 招投标应用内「投标工作流」六项，原文照搬：
//        工作台 → 商机雷达 → 招标解析 → 标书生成 → 查重与质检 → 项目台账
//   解析、编制、查重是**平级菜单**，不是项目详情里的步骤。上一版我把它们
//   压进「项目工作区 + 步骤条」，那是按自己的理解发明结构，原型没有这一层。
//
// ★ 数据口径：
//   1. 商机雷达是真数据真算分。线索来自 /leads-data.json（157 条，河北平台实采），
//      匹配分由页面里的规则引擎现算，每条都带 reasons——客户问「为什么这条 91 分」，
//      要能指到具体命中项，而不是甩一个黑盒数字。
//   2. 招标解析 / 标书生成 / 查重与质检三段，**没有后端就写「待执行」，不编数字**。
//      系统里没有一行 dxf 解析、OCR、文本相似度代码，所以这三页只搭形态：
//      节点、门槛、目录、质检项都从公告真实字段推导，凡是需要跑文件才有的值，
//      一律显示「待解析 / 待执行」并说明触发条件。
//   3. 平级菜单必须回答「在解析哪个标」，所以三页共用一个对象选择器；
//      没有立项项目就显示空态，不默认抓一条线索硬撑。
//   4. 项目台账的「认领」是本页内存态，刷新即回未认领。真排他绑定要
//      (project_key, bidder_org) 唯一索引，见《海江投标中台-实施方案》P0。
//
// ★ 视觉规范（2026-12-14 对齐 materials 页 .mat-lg 大档，见 docs/海江投标中台-UI规范对齐-20261214.md）：
//   本页挂在 ModulePageShell large 下，.mat-lg 会把语义档整体放大：
//     text-xs / text-[12px] / text-[13px] → 14px（正文）
//     text-[10px] / text-[11px]           → 12px（辅助、标签、注释）
//     tbody 内 text-[13px] → 15px（行标题）、text-[11px] → 13px（副行）
//   所以这里**只写语义档、不写死像素感受**：正文用 text-xs，辅助用 text-[11px]，
//   行标题用 text-[13px] font-semibold，KPI 用 <KpiGrid large>，表格用 <Table>。
//   内边距 16px、块间距 12px 与 materials 逐项一致（Computed Style 实测过）。

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileStack,
  FileText,
  Gauge,
  Layers,
  Loader2,
  MessageSquare,
  Pencil,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Target,
  X,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { withBasePath } from '@/utils/url';
import BidDocUpload from './BidDocUpload';
import ExpertAsk from './ExpertAsk';
import { FEATURE } from './feature-mask';
import { DraftFormattedView, countTodo, downloadDraftDoc } from './DraftFormat';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, KpiGrid, Table } from './ModuleUI';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';

/* ── 数据结构（与 leads-data.json 对齐）───────────────────────────────── */
type LeadRow = {
  id: string;
  title: string;
  url: string;
  region: string | null;
  purchaser: string | null;
  agency: string | null;
  budgetYuan: number | null;
  deadline: string | null;
  publishDate: string | null;
  round: number;
  projectKey: string;
  needsQual: boolean;
  daysLeft: number | null;
  isNew: boolean;
  hitKeyword?: string | null;
  /** 线索状态：new / ok / converted（已转项目）/ ignored */
  status?: string;
};

type Stats = {
  total: number;
  open: number;
  fresh: number | null;
  reTender: number;
  nearDeadline: number;
  needsQual: number;
  totalBudget: number;
  runCount: number;
  lastRunAt: string | null;
  lastRunError: string | null;
};

export type BidWarRoomProps = {
  leads: LeadRow[];
  stats: Stats | null;
  generatedAt?: string | null;
};

/* ── 格式化 ──────────────────────────────────────────────────────────── */
const money = (v: number | null): string => {
  if (v == null) return '—';
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`;
  if (v >= 1e4) return `${Math.round(v / 1e4).toLocaleString('zh-CN')} 万`;
  return `${v.toLocaleString('zh-CN')} 元`;
};

const shortDate = (s: string | null): string => (s ? s.slice(5, 16) : '—');

const leftText = (d: number | null): string => {
  if (d == null) return '截止未披露';
  if (d < 0) return '已截止';
  if (d === 0) return '今天截止';
  return `剩 ${d} 天`;
};

/* ── 规则打分引擎 ────────────────────────────────────────────────────── */
//
// 基线 50 分，命中加分、踩雷减分，钳制 0–100。
// ≥80 高匹配 / <80 低匹配；已过期（过报名截止）单独归「已过期」筛选，不按分档展示。
// 高/中/低「意向」是人工标记口径，留二期；当前所有标签只描述规则匹配结果。
//
// 为什么是规则不是模型：客户会问「凭什么这条 91」，规则能答「命中 3 个行业词 +15、
// 雄安重点区域 +15、三次重招 +6、常招单位 +8」，模型答不出可核对的依据。
type RuleKey =
  | 'keyword'
  | 'region'
  | 'budget'
  | 'qual'
  | 'deadline'
  | 'retender'
  | 'frequent'
  | 'expired';

type RuleDef = {
  key: RuleKey;
  label: string;
  weight: number;
  desc: string;
  on: boolean;
};

/** 8 条默认规则。weight 是「单次命中」的分值，不是上限。 */
export const DEFAULT_RULES: RuleDef[] = [
  { key: 'keyword', label: '行业词命中', weight: 8, desc: '公告标题/关键词命中我方主营设备词，每命中 1 个 +8，上限 +24', on: true },
  { key: 'region', label: '重点区域', weight: 15, desc: '落在已备案的投标区域（河北全省 + 雄安）', on: true },
  { key: 'budget', label: '预算区间', weight: 10, desc: '预算落在 200 万–5000 万的可承接区间', on: true },
  { key: 'qual', label: '设资质门槛', weight: -12, desc: '公告要求专项资质，我方可投性待核（资质库未接入，先按减分处理）', on: true },
  { key: 'deadline', label: '临期预警', weight: -8, desc: '剩余 ≤3 天，备标时间不足', on: true },
  { key: 'retender', label: '重招加分', weight: 6, desc: '第 2 轮及以上，前次未成交，中标概率相对高', on: true },
  { key: 'frequent', label: '常招单位', weight: 8, desc: '同一招标人在库内 ≥2 条公告，属长期客户', on: true },
  { key: 'expired', label: '已过期', weight: -60, desc: '过报名截止日，匹配分扣 60；列表归入「已过期」筛选，不参与高/低匹配', on: true },
];

/** 我方主营设备词（可配，先取平台已采的这批命中词） */
const CORE_KEYWORDS = ['配电箱', '环网柜', '开关柜', '变压器', '电缆', '母线', '成套设备', '电力'];
const KEY_REGIONS = ['雄安', '保定', '石家庄', '沧州', '唐山', '廊坊'];
const BUDGET_MIN = 2_000_000;
const BUDGET_MAX = 50_000_000;

type Reason = { label: string; delta: number; detail: string };

type Scored = {
  lead: LeadRow;
  score: number;
  reasons: Reason[];
  band: 'high' | 'low';
};

const bandOf = (s: number): Scored['band'] => (s >= 80 ? 'high' : 'low');

const BAND_META: Record<Scored['band'], { label: string; cls: string; dot: string }> = {
  high: { label: '高匹配', cls: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  low: { label: '低匹配', cls: 'bg-amber-50 text-amber-700', dot: 'bg-amber-500' },
};

/** 已过期不按匹配档展示：过报名截止日就是已过期（仅作复盘样本） */
const EXPIRED_META: { label: string; cls: string; dot: string } = {
  label: '已过期',
  cls: 'bg-rose-50 text-rose-700',
  dot: 'bg-rose-400',
};

function scoreLead(lead: LeadRow, rules: RuleDef[], purchaserCount: Map<string, number>): Scored {
  const on = new Map(rules.filter((r) => r.on).map((r) => [r.key, r.weight]));
  let score = 50;
  const reasons: Reason[] = [];

  const push = (label: string, detail: string, delta: number) => {
    score += delta;
    reasons.push({ label, delta, detail });
  };

  // 1 行业词：标题 + hitKeyword 双通道去重
  const w = on.get('keyword');
  if (w) {
    const bag = `${lead.title} ${lead.hitKeyword ?? ''}`;
    const hits = CORE_KEYWORDS.filter((k) => bag.includes(k));
    if (hits.length) {
      const d = Math.min(hits.length * w, 24);
      push(hits.length > 1 ? `行业词 ×${hits.length}` : '行业词', hits.join('、'), d);
    }
  }

  // 2 区域
  const wRegion = on.get('region');
  if (wRegion && lead.region && KEY_REGIONS.some((r) => lead.region!.includes(r))) {
    push('重点区域', lead.region, wRegion);
  }

  // 3 预算区间
  const wBudget = on.get('budget');
  if (wBudget && lead.budgetYuan != null) {
    if (lead.budgetYuan >= BUDGET_MIN && lead.budgetYuan <= BUDGET_MAX) {
      push('预算可承接', money(lead.budgetYuan), wBudget);
    }
  }

  // 4 资质门槛（负分：不是不能投，是「要先核」）
  const wQual = on.get('qual');
  if (wQual && lead.needsQual) {
    push('设资质门槛', '公告要求专项资质，需核我方证书', wQual);
  }

  // 5 临期
  const wDeadline = on.get('deadline');
  if (wDeadline && lead.daysLeft != null && lead.daysLeft >= 0 && lead.daysLeft <= 3) {
    push('临期', leftText(lead.daysLeft), wDeadline);
  }

  // 6 重招
  const wRetender = on.get('retender');
  if (wRetender && lead.round >= 2) {
    push('重招', `第 ${lead.round} 轮`, wRetender);
  }

  // 7 常招单位
  const wFreq = on.get('frequent');
  const cnt = lead.purchaser ? purchaserCount.get(lead.purchaser) ?? 0 : 0;
  if (wFreq && cnt >= 2) {
    push('常招单位', `库内 ${cnt} 条公告`, wFreq);
  }

  // 8 已截止
  const wExp = on.get('expired');
  if (wExp && lead.daysLeft != null && lead.daysLeft < 0) {
    push('已截止', shortDate(lead.deadline), wExp);
  }

  const clamped = Math.max(0, Math.min(100, score));
  return { lead, score: clamped, reasons: reasons.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)), band: bandOf(clamped) };
}

/* ── 通用小件 ────────────────────────────────────────────────────────── */
// 说明条：正文档 14px（mat-lg 映射后），内边距 12/16 与物料页脚注同节律
function SectionNote({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-navy-900/[0.10] bg-[#FAF8F4] px-4 py-3 text-xs leading-relaxed text-navy-900/75">
      {icon && <span className="mt-0.5 flex-none text-navy-900/45">{icon}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

// 未执行 / 待解析 的状态胶囊：12px 档，不抢正文
function Pending({ text }: { text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-navy-900/[0.05] px-2.5 py-1 text-[11px] font-medium text-navy-900/55">
      <span className="h-1.5 w-1.5 rounded-full bg-navy-900/25" />
      {text}
    </span>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="mt-1.5 truncate text-[15px] font-semibold leading-none text-navy-900">{value}</div>
      {sub && <div className="mt-1.5 truncate text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

/* ── 主组件 ──────────────────────────────────────────────────────────── */
/* ── 二级导航：照原型「投标工作流」六项，标签原文照搬 ──────────────────
   工作台 / 商机雷达 / 招标解析 / 标书生成 / 查重与质检 / 项目台账。
   一级的应用切换（招投标 / 物料估量 / 知识库）由平台侧栏承担，这里不再造一层。 */
/* ── 导航结构（2026-12-14 20:1x 修正为三级）─────────────────────────────
   一级：平台侧栏应用（招投标 / 物料估量 / 知识库）
   二级：本应用左侧菜单，只有三项属于"应用级"：工作台 / 商机雷达 / 项目台账
   三级：招标解析 / 标书生成 / 查重与质检 是**某个项目**的操作，
        从项目台账（或商机转项目）进入项目页才出现；项目页左上角有返回按钮，
        页内三 tab 平级切换。之前把这三项摆成二级菜单，导致"没选项目也能点进来"，
        语义是错的。 */
type Section = 'workbench' | 'radar' | 'projects' | 'project';

const SECTIONS: { key: Section; label: string; icon: ReactNode }[] = [
  { key: 'workbench', label: '工作台', icon: <Gauge className="h-4 w-4" /> },
  { key: 'radar', label: '商机雷达', icon: <Target className="h-4 w-4" /> },
  { key: 'projects', label: '项目台账', icon: <Layers className="h-4 w-4" /> },
];

/** 项目页内的三 tab（三级）：标书生成页只用于看/改已保存的正文，写标书与对话修改都跳标书专家对话页 */
type ProjectTab = 'parse' | 'draft' | 'check';

const PROJECT_TABS: { key: ProjectTab; label: string; icon: ReactNode }[] = [
  { key: 'parse', label: '招标解析', icon: <FileText className="h-4 w-4" /> },
  { key: 'draft', label: '标书生成', icon: <Pencil className="h-4 w-4" /> },
  { key: 'check', label: '查重与质检', icon: <ClipboardCheck className="h-4 w-4" /> },
];

/* ── 项目：承载招投标业务字段的对象（原型台账的七列就靠它）────────────── */
export type ProjectStatus = 'claimed' | 'drafting' | 'checking' | 'final' | 'submitted';

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  claimed: '已认领',
  drafting: '编标中',
  checking: '查重待过',
  final: '已定稿',
  submitted: '已投标',
};

export type Project = {
  id: string;
  /** 投标主体，HJ-A/B/C。真持久化前先固定 HJ-A */
  org: string;
  owner: string;
  status: ProjectStatus;
  /** 立项时的分数与依据快照——立项后线索变了也不影响当时的判断 */
  scored: Scored;
  createdAt: string;
  result: 'pending' | 'won' | 'lost';
  /** 标书目录里已写完的章号（一 / 二 / …）。驱动「编标中 → 查重待过」 */
  doneSections?: string[];
  /** 质检清单里已勾过的条目。驱动「查重待过 → 已定稿」 */
  doneChecks?: string[];
  /** 已生成骨架的章号（与「成稿」doneSections 区分） */
  generatedSections?: string[];
  /** 骨架生成时间 */
  generatedAt?: string | null;
  /** 标书正文（整篇，AI 初稿；2026-12-16） */
  draftText?: string | null;
  /** 正文生成状态：idle / generating / done / failed */
  draftStatus?: string;
  draftAt?: string | null;
  draftError?: string | null;
  /** 状态最后变更时间，台账上显示「停留多久」 */
  movedAt?: string;
  /** 乐观锁版本号（EX-04：提交变更时带回服务端校验，过期则 409 冲突） */
  version?: number;
  /** 结果来源：auto 自动回采 / manual 人工填写（人工优先） */
  resultSource?: string;
};


/* ── 接口（P0：项目落库）────────────────────────────────────────────────
   2026-12-14 前这些操作只是 setState，刷新即丢；现在一律走服务端。
   失败要能看见：抛错 → 页面 toast，不改本地状态（不做"假成功"）。 */
/* base 前缀必须随构建走（线上部署在 /base-test/ 下）：写死 /hj-api 会打到根路径，
   被 nginx 回退成 HTML，前端 r.json() 解析失败 → d.project 为 undefined → 读 .id 报错。 */
const API = '/hj-api'; // 拼接时统一走 withBasePath，见 apiJson

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(withBasePath(`${API}${path}`), {
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    ...init,
  });
  /* 先读文本再解析：不是 JSON 时（比如 nginx 回退成 HTML）要给出能看懂的错，
     不能让 r.json() 静默变成 {}，否则上层 toProject(undefined) 抛 "reading 'id'"，
     排查会绕远路。 */
  const text = await r.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(
      r.ok
        ? `响应不是 JSON（可能是路由没有转发到接口）：${text.slice(0, 40).replace(/\s+/g, ' ')}`
        : `HTTP ${r.status}`,
    );
  }
  if (!r.ok && r.status !== 409) {
    throw new Error((body as { error?: string }).error || `HTTP ${r.status}`);
  }
  return body as T;
}

/** 服务端项目 → 前端 Project。scored 用立项快照重建，不依赖当前线索 */
function toProject(row: ApiProject): Project {
  return {
    id: row.id,
    org: row.bidderOrg || 'HJ-A',
    owner: row.owner || '未分配',
    status: row.status as ProjectStatus,
    result: row.result as Project['result'],
    createdAt: row.createdAt,
    movedAt: row.movedAt ?? undefined,
    doneSections: row.doneSections ?? [],
    doneChecks: row.doneChecks ?? [],
    generatedSections: row.generatedSections ?? [],
    generatedAt: row.generatedAt ?? null,
    draftText: row.draftText ?? null,
    draftStatus: row.draftStatus ?? 'idle',
    draftAt: row.draftAt ?? null,
    draftError: row.draftError ?? null,
    version: row.version ?? 1,
    resultSource: row.resultSource ?? '',
    scored: {
      lead: {
        id: row.leadId,
        title: row.title,
        url: '',
        region: row.region ?? null,
        purchaser: row.purchaser ?? null,
        agency: null,
        budgetYuan: row.budgetYuan ?? null,
        deadline: row.deadline ?? null,
        publishDate: null,
        round: row.round ?? 1,
        projectKey: row.projectKey,
        needsQual: false,
        daysLeft: null,
        isNew: false,
      },
      score: row.matchScore ?? 0,
      // 旧数据里存过 'mid'（原中意向档）：并入低匹配，不再出现三档
      band: row.matchBand === 'high' ? 'high' : 'low',
      reasons: (row.matchReasons ?? []) as Scored['reasons'],
    },
  };
}

type ApiProject = {
  id: string;
  projectKey: string;
  leadId: string;
  title: string;
  purchaser: string | null;
  region: string | null;
  budgetYuan: number | null;
  deadline: string | null;
  round: number | null;
  matchScore: number | null;
  matchBand: string | null;
  matchReasons: { label: string; delta: number; detail: string }[] | null;
  owner: string | null;
  bidderOrg: string;
  status: string;
  result: string;
  createdAt: string;
  movedAt: string | null;
  doneSections: string[] | null;
  doneChecks: string[] | null;
  generatedSections: string[] | null;
  generatedAt: string | null;
  draftText?: string | null;
  draftStatus?: string | null;
  draftAt?: string | null;
  draftError?: string | null;
  version?: number;
  resultSource?: string | null;
};

export { apiJson, toProject };
export type { ApiProject };

export type BidWarRoomPropsEx = BidWarRoomProps & {
  /** 导航条右端的页面动作（立即采集 / 采集记录）：页头已取消，按钮并入这条导航 */
  actions?: ReactNode;
  /** 立项列表由页面层持有，页面切换不丢 */
  projects: Project[];
  onProjects: (next: Project[]) => void;
  /** 转项目/转回商机后，用最新 leads-data.json 的线索列表覆盖当前数据（状态徽标随之更新） */
  onLeadsRefresh?: (leads: LeadRow[]) => void;
};

export default function BidWarRoom({ leads, stats, generatedAt, projects, onProjects, actions, onLeadsRefresh }: BidWarRoomPropsEx) {
  /* ★ 2026-12-14（NAV-03 / NAV-06）：二级/三级位置写进 URL。
     此前只改 useState —— 刷新回默认页、浏览器回退直接跳出应用（实测退到 /chat）。
     现在 ?tab=radar&project=bp_xxx，刷新与前进后退都落在原位。 */
  const [params, setParams] = useSearchParams();
  const urlTab = (params.get('tab') || 'workbench') as Section;
  const urlProject = params.get('project');
  const section: Section = urlTab;
  const setSection = (next: Section, projectId?: string | null) => {
    const p = new URLSearchParams(params);
    p.set('tab', next);
    const pid = projectId !== undefined ? projectId : next === 'project' ? urlProject : null;
    if (pid) p.set('project', pid);
    else p.delete('project');
    setParams(p, { replace: false });
  };
  const [rules, setRules] = useState<RuleDef[]>(DEFAULT_RULES);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [q, setQ] = useState('');
  const [bandFilter, setBandFilter] = useState<'all' | Scored['band'] | 'expired'>('all');
  /** 当前进入的项目：以 URL 的 project 参数为准（刷新/回退都能还原） */
  const subjectId = urlProject;
  /** 项目页内当前 tab（三级页内切换，不是二级菜单） */
  const rawTab = params.get('ptab');
  const projectTab: ProjectTab = rawTab === 'draft' || rawTab === 'check' ? rawTab : 'parse';
  const setProjectTab = (t: ProjectTab) => {
    const p = new URLSearchParams(params);
    p.set('ptab', t);
    setParams(p);
  };

  /** 进项目页：设置对象 + 切到指定 tab（一次 setParams 同时写 project 与 ptab，避免先后两次 set 互相覆盖） */
  const openProject = (id: string, tab: ProjectTab = 'parse') => {
    const p = new URLSearchParams(params);
    p.set('tab', 'project');
    p.set('project', id);
    p.set('ptab', tab);
    setParams(p, { replace: false });
    // 顺带取挂接的估量结果（估量 → 投标的数据回流）
    fetch(withBasePath(`${API}/projects/${encodeURIComponent(id)}/estimation`), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { estimation: null }))
      .then((j: { estimation: typeof est }) => setEst(j.estimation ?? null))
      .catch(() => setEst(null));
  };

  const purchaserCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of leads) if (l.purchaser) m.set(l.purchaser, (m.get(l.purchaser) ?? 0) + 1);
    return m;
  }, [leads]);

  const scored = useMemo(
    () => leads.map((l) => scoreLead(l, rules, purchaserCount)).sort((a, b) => b.score - a.score),
    [leads, rules, purchaserCount],
  );

  /** 线索是否已转项目：以库里线索状态 converted 为准（转项目写 converted、转回商机恢复 ok） */
  const isConverted = useCallback((s: Scored) => s.lead.status === 'converted', []);
  const convertedRows = useMemo(() => scored.filter((s) => isConverted(s)), [scored, isConverted]);
  const liveRows = useMemo(() => scored.filter((s) => !isConverted(s)), [scored, isConverted]);

  /** 可投商机：未过期 且 未转项目（转项目后从可投里消失，KPI 也不计入） */
  const openRows = useMemo(
    () => liveRows.filter((s) => !(s.lead.daysLeft != null && s.lead.daysLeft < 0)),
    [liveRows],
  );

  /** 已过期：过报名截止日（daysLeft < 0），单独一个筛选，不再混进低匹配（已转项目的过期商机不算可投） */
  const expiredRows = useMemo(
    () => liveRows.filter((s) => s.lead.daysLeft != null && s.lead.daysLeft < 0),
    [liveRows],
  );

  const radarRows = useMemo(() => {
    const kw = q.trim();
    /* 高/低匹配只看可投（未过期且未转项目）；已过期、已转项目单独筛选，不按分档 */
    const base =
      bandFilter === 'expired'
        ? expiredRows
        : bandFilter === 'all'
          ? openRows
          : openRows.filter((s) => s.band === bandFilter);
    if (!kw) return base;
    return base.filter((s) =>
      `${s.lead.title} ${s.lead.purchaser ?? ''} ${s.lead.agency ?? ''} ${s.lead.region ?? ''}`.includes(kw),
    );
  }, [openRows, expiredRows, convertedRows, q, bandFilter]);

  const kpi = useMemo(
    () => ({
      high: openRows.filter((s) => s.band === 'high').length,
      low: openRows.filter((s) => s.band === 'low').length,
      expired: expiredRows.length,
      near: openRows.filter((s) => s.lead.daysLeft != null && s.lead.daysLeft <= 7).length,
      converted: convertedRows.length,
    }),
    [openRows, expiredRows, convertedRows],
  );

  /* 当前对象：只有从台账/商机显式进入才有。没有就是空态——
     三级页面不允许"没选项目也能看解析"。 */
  const subject = projects.find((p) => p.id === subjectId) ?? null;

  /** 接口失败统一提示：不静默、不改本地状态 */
  const [err, setErr] = useState<string | null>(null);
  const navigate = useNavigate();
  /** 项目页内「写标书」：直接跳标书专家对话页（带预填提示词），页内不再生成正文 */
  const [jumpBusy, setJumpBusy] = useState<string | null>(null);
  const jumpProjectChat = async (task: 'draft' | 'revise' | 'dup') => {
    if (!subject) return;
    // 查重不再进对话：直接切到「查重与质检」页，页内点「开始查重」
    if (task === 'dup') { setProjectTab('check'); return; }
    setJumpBusy(task);
    setErr(null);
    try {
      await openExpertChat(navigate, task, subject.id, subject.scored.lead.title);
    } catch (e) {
      setErr(`跳转智能体对话失败：${(e as Error).message}`);
    } finally {
      setJumpBusy(null);
    }
  };
  /** INT-01：本项目挂接的估量结果（没挂就是 null，不显示空壳） */
  const [est, setEst] = useState<{ matProjectId: string; totalKg: number | null; copperKg: number | null; steelKg: number | null; costYuan: number | null; confidence: string | null; at: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 商机雷达/工作台点标题 → 右侧滑出商机详情（不改 URL；转项目在详情里可做） */
  const [leadDetail, setLeadDetail] = useState<Scored | null>(null);

  /** 转项目/转回商机后重新导出 leads-data.json，让商机雷达立刻看到状态变化（失败不阻断） */
  const refreshLeadsAfterStatus = () => {
    fetch(withBasePath('/hj-api/leads-refresh'), { method: 'POST' })
      .then(() => fetch(withBasePath(`/leads-data.json?t=${Date.now()}`), { cache: 'no-store' }))
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j && Array.isArray(j.leads)) onLeadsRefresh?.(j.leads);
      })
      .catch(() => {});
  };

  /* 商机 → 项目。同一线索只立一个项目：服务端 ux_bid_project_active 兜底，
     已存在时返回 409 + 已有 id，这里直接跳过去。 */
  const convert = async (s: Scored) => {
    const exist = projects.find((p) => p.scored.lead.id === s.lead.id);
    if (exist) {
      openProject(exist.id, 'parse');
      return;
    }
    try {
      const d = await apiJson<{ created: boolean; id: string; project: ApiProject; error?: string }>('/projects', {
        method: 'POST',
        body: JSON.stringify({
          leadId: s.lead.id,
          projectKey: s.lead.projectKey,
          title: s.lead.title,
          purchaser: s.lead.purchaser,
          region: s.lead.region,
          budgetYuan: s.lead.budgetYuan,
          deadline: s.lead.deadline,
          round: s.lead.round,
          matchScore: s.score,
          matchBand: s.band,
          matchReasons: s.reasons,
          owner: '当前账号',
          bidderOrg: 'HJ-A',
        }),
      });
      const p = toProject(d.project);
      onProjects(d.created ? [p, ...projects] : [p, ...projects.filter((x) => x.id !== p.id)]);
      setErr(null);
      // 同一项目不能多次投标：服务端拦下重复立项时说明原因，并直接打开原项目
      if (d.error) {
        openProject(p.id, 'parse');
        setNotice(d.error);
      } else {
        // 转项目成功：改的是商机状态（线索标 converted），该项目从商机雷达的可投列表里消失；去项目台账继续，或台账行末「转回商机」
        setNotice('已转为项目：这条商机已从商机雷达移出，可在「项目台账」查看；如需取消，在台账行末点「转回商机」。');
        refreshLeadsAfterStatus();
      }
    } catch (e) {
      setErr(`立项失败：${(e as Error).message}`);
    }
  };

  /* 状态与进度的每一次变更都写库；成功后用服务端返回覆盖本地，保证两边一致。
     失败：提示 + 本地不动（不出现"界面改了、库里没有"）。 */
  /** EX-04 乐观锁：变更带回当前 version；服务端发现过期回 409 + 最新项目快照，
      这里提示冲突并把本地刷新为服务端最新值，避免两人互相静默覆盖。 */
  const patchProject = async (id: string, patch: Partial<Project>): Promise<boolean> => {
    const body: Record<string, unknown> = {};
    if (patch.status) body.status = patch.status;
    if (patch.result) body.result = patch.result;
    if (patch.owner) body.owner = patch.owner;
    if (patch.doneSections) body.doneSections = patch.doneSections;
    if (patch.doneChecks) body.doneChecks = patch.doneChecks;
    /* 白名单漏一个字段就是静默失败：点了没反应还不报错。
       generatedSections/generatedAt 之前漏了，生成按钮因此「点得动但没效果」。 */
    if (patch.generatedSections) body.generatedSections = patch.generatedSections;
    if (patch.generatedAt) body.generatedAt = patch.generatedAt;
    if (patch.draftText !== undefined) body.draftText = patch.draftText;
    const cur = projects.find((p) => p.id === id);
    if (cur?.version != null) body.version = cur.version;
    try {
      const d = await apiJson<{ project: ApiProject; conflict?: boolean; currentVersion?: number; error?: string; archived?: { assetId: string; title: string } | null }>(
        `/projects/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(body) },
      );
      if (d.conflict) {
        if (d.project) {
          const fresh = toProject(d.project);
          onProjects(projects.map((p) => (p.id === id ? fresh : p)));
        }
        setErr(`版本冲突：${d.error || `项目已被他人修改（当前 v${d.currentVersion ?? '?'}）`}。已刷新为最新版本，请确认后再改。`);
        return false;
      }
      const next = toProject(d.project);
      onProjects(projects.map((p) => (p.id === id ? next : p)));
      setErr(null);
      if (d.archived?.assetId) setNotice(`已标记中标：标书已自动归档进知识库「历史中标标书」（${d.archived.title}），可在素材库引用。`);
      return true;
    } catch (e) {
      setErr(`保存失败：${(e as Error).message}`);
      return false;
    }
  };

  /** 回滚等后端直接改库的动作后，重新拉一次项目快照（含新 version） */
  const reloadProject = async (id: string) => {
    try {
      const d = await apiJson<{ project: ApiProject }>(`/projects/${encodeURIComponent(id)}`);
      if (d.project) {
        const fresh = toProject(d.project);
        onProjects(projects.map((p) => (p.id === id ? fresh : p)));
      }
    } catch (e) {
      setErr(`刷新项目失败：${(e as Error).message}`);
    }
  };

  /** 台账操作前确认项目仍在投：若该项目已被转回商机（线索已不在 converted），自动重新转项目（幂等），
      返回生效中的项目；已转回/重建失败时抛错给出原因，不静默继续 */
  const ensureProjectLive = async (p: Project): Promise<Project | null> => {
    const cur = projects.find((x) => x.id === p.id);
    if (!cur) throw new Error('项目已不在台账中，请刷新页面');
    try {
      const lr = await fetch(withBasePath(`/leads-data.json?t=${Date.now()}`), { cache: 'no-store' });
      if (lr.ok) {
        const lj = await lr.json();
        const lead = (lj.leads || []).find((x: { id?: string }) => x.id === p.scored.lead.id);
        if (lead && lead.status === 'converted') return cur; // 线索已是在投项目，直接继续
      }
    } catch { /* 读不到线索状态时继续按库里的项目状态判断 */ }
    // 线索不是 converted：可能是项目已转回商机，或数据没刷新——按 lead 重新立项目
    const cr = await fetch(withBasePath('/hj-api/projects'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        leadId: p.scored.lead.id,
        projectKey: p.scored.lead.projectKey,
        title: p.scored.lead.title,
        purchaser: p.scored.lead.purchaser ?? undefined,
        region: p.scored.lead.region ?? undefined,
        budgetYuan: p.scored.lead.budgetYuan ?? undefined,
        deadline: p.scored.lead.deadline ?? undefined,
        round: p.scored.lead.round,
        matchScore: p.scored.score,
        matchBand: p.scored.band,
        matchReasons: p.scored.reasons,
        owner: '当前账号',
        bidderOrg: p.org,
      }),
    });
    const cj = await cr.json().catch(() => ({}));
    if (!cr.ok && cr.status !== 409) throw new Error(cj.error || `HTTP ${cr.status}`);
    const np = cj.project ? toProject(cj.project as ApiProject) : null;
    if (np) onProjects([np, ...projects.filter((x) => x.id !== p.id && x.id !== np.id)]);
    refreshLeadsAfterStatus();
    return np || cur;
  };

  /** 项目转回商机（2026-12-16）：后端把项目标 abandoned、线索状态恢复 ok；
      默认跳回商机雷达（项目页顶部按钮）；stay=true 时留在当前页（项目台账行末按钮，仅移除该行 + 刷新线索状态） */
  const [backBusy, setBackBusy] = useState(false);
  const backToLead = async (id: string, opts?: { stay?: boolean }) => {
    setBackBusy(true);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(id)}/back-to-lead`), { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      onProjects(projects.filter((p) => p.id !== id));
      refreshLeadsAfterStatus();
      if (!opts?.stay) setSection('radar');
      setNotice(j.message || '已转回商机，可在商机雷达重新转项目');
      setErr(null);
    } catch (e) {
      setErr(`转回商机失败：${(e as Error).message}`);
    } finally {
      setBackBusy(false);
    }
  };

  /** 标书正文保存（人工修改后落库）：失败要抛给调用方，不能当作已保存 */
  const saveDraft = async (id: string, text: string) => {
    const ok = await patchProject(id, { draftText: text });
    if (!ok) throw new Error('写入未成功（见页面顶部提示）');
  };

  /** 送去查重：进入「查重与质检」，正文已落库会自动带入待查框 */
  const goCheck = (id: string) => {
    const cur = projects.find((p) => p.id === id);
    if (cur && (cur.status === 'claimed' || cur.status === 'drafting')) patchProject(id, { status: 'checking' });
    setProjectTab('check');
  };

  /** 查重质检：清单勾选。16 项全过 → 已定稿；退回则回到查重待过 */
  const setDoneChecks = (id: string, done: string[]) => {
    const total = QC_ITEMS.reduce((n, g) => n + g.items.length, 0);
    const all = done.length >= total;
    const cur = projects.find((p) => p.id === id);
    if (!cur) return;
    patchProject(id, {
      doneChecks: done,
      status: all ? 'final' : cur.status === 'final' ? 'checking' : cur.status,
    });
  };

  /** 台账手动推进 / 回退一格：给不走自动判定的情况留出口 */
  const stepStatus = (id: string, dir: 1 | -1) => {
    const order: ProjectStatus[] = ['claimed', 'drafting', 'checking', 'final', 'submitted'];
    const cur = projects.find((p) => p.id === id);
    if (!cur) return;
    const i = order.indexOf(cur.status);
    const next = order[Math.max(0, Math.min(order.length - 1, i + dir))];
    if (next !== cur.status) patchProject(id, { status: next });
  };

  /* ── 渲染：顶部横向导航（对齐平台 /crm 的 BusinessSubNav 形态）────────
     ★ 全程只有一条导航条（h-14 贴顶，标签 h-8 px-3 13px）：
       二级：招投标 ｜ 工作台 / 商机雷达 / 项目台账
       三级：招投标 ｜ ← 返回项目台账 ｜ 项目名 ｜ 招标解析 / 标书生成 / 查重与质检 ｜ 状态
     不再额外起第二排 tab —— 层级靠"返回按钮 + 项目名"表达，不靠多一条横条。 */
  const inProject = section === 'project' && !!subject;

  return (
    <div>
      {/* 顶部导航条：sticky h-14，规格与 BusinessSubNav 一致 */}
      <nav className="sticky top-0 z-20 -mx-4 mb-4 flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card px-5 lg:-mx-6 lg:px-6">
        <span className="shrink-0 text-sm font-semibold text-foreground">招投标</span>
        <span aria-hidden className="h-5 w-px shrink-0 bg-border" />

        {inProject ? (
          <>
            <button
              type="button"
              onClick={() => setSection('projects')}
              className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回项目台账
            </button>
            <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
            {/* 项目名不进顶栏（2026-12-15 老牛）：顶栏只表达「在哪一层」，
                项目名在页面正文的对象条里已经有了，重复一遍会把 tab 挤到右边。 */}
            {/* 三级 tab 就在同一条导航里，不再另起一排 */}
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {PROJECT_TABS.map((t) => {
                const active = projectTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setProjectTab(t.key)}
                    aria-current={active ? 'page' : undefined}
                    className={[
                      'flex h-8 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-[13px] transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-accent font-semibold text-accent-foreground'
                        : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                    ].join(' ')}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-3">
              <span
                className={cn(
                  'whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium',
                  PROJECT_STATUS_CLS[subject!.status],
                )}
              >
                {PROJECT_STATUS_LABEL[subject!.status]}
              </span>
              {/* 已有标书 -> 查看标书（切到标书生成页看全文）；没有 -> 写标书（跳标书专家对话页） */}
              {subject!.draftText && subject!.draftText.trim().length ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setProjectTab('draft')}
                  title="查看已保存的标书正文（可编辑、导出 Word、跟智能体对话修改）"
                >
                  查看标书
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={jumpBusy != null}
                  onClick={() => void jumpProjectChat('draft')}
                  title="带着提示词跳到标书专家对话页写标书（整篇，可多轮修改；写完由智能体保存回项目台账并落文件）"
                >
                  {jumpBusy === 'draft' ? '跳转中…' : '写标书'}
                </Button>
              )}
              {/* 项目转回商机：项目标记 abandoned、线索状态恢复 ok（商机雷达可再次转项目） */}
              <Button
                variant="outline"
                size="sm"
                disabled={subject!.status === 'submitted' || backBusy}
                onClick={() => void backToLead(subject!.id)}
                title={subject!.status === 'submitted' ? '已投标的项目不能转回商机' : '把项目转回商机：项目标记为已放弃，商机雷达可以再次转项目'}
              >
                {backBusy ? '处理中…' : '转回商机'}
              </Button>
              {/* INT-02：拆除/资产处置类项目一键建估量项目，项目信息带过去 */}
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  const l = subject!.scored.lead;
                  try {
                    const r = await fetch(withBasePath('/mat-api/projects'), {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({
                        name: `${l.title}（估量）`,
                        customer: l.purchaser ?? '',
                        scene: 'bid',
                        source: '待传',
                        confidence: 'clean_list',
                        deviceCount: 0,
                        bidProjectId: subject!.id,
                        note: `从投标项目转入：${l.title}`,
                      }),
                    });
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                    setErr(null);
                    setNotice('已创建估量项目，去「物料估量 → 估量台账」上传清单/图纸后出数。');
                  } catch (e) {
                    setErr(`转估量失败：${(e as Error).message}`);
                  }
                }}
              >
                转估量
              </Button>
              {/* 立即采集 / 采集记录 是一级（线索层）的动作，项目页不该出现：
                  进了具体项目，用户要的是解析/编标/质检，不是再去抓线索。 */}
            </div>
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {SECTIONS.map((t) => {
                const active = section === t.key;
                const badge = t.key === 'radar' ? kpi.high : t.key === 'projects' ? projects.length : 0;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setSection(t.key)}
                    aria-current={active ? 'page' : undefined}
                    className={[
                      'flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13px] transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-accent font-semibold text-accent-foreground'
                        : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                    ].join(' ')}
                  >
                    {t.label}
                    {badge > 0 && (
                      <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] tabular-nums">
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-3">
              {generatedAt && (
                <span className="hidden text-[11px] text-muted-foreground xl:block">
                  线索库更新于 {shortDate(generatedAt)} · 共 {stats?.total ?? leads.length} 条 · 未截止 {stats?.open ?? '—'} 条
                </span>
              )}
              {actions}
            </div>
          </>
        )}
      </nav>

      {notice && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/[0.05] px-3 py-2 text-xs text-primary">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" className="flex-none text-[11px] underline" onClick={() => setNotice(null)}>
            知道了
          </button>
        </div>
      )}

      {/* 接口失败提示：写库没成功就直说，不假装成功 */}
      {err && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1 truncate">{err}</span>
          <button type="button" className="flex-none text-[11px] underline" onClick={() => setErr(null)}>
            知道了
          </button>
        </div>
      )}

      {/* 项目对象条：三级页面才有，一眼看到在弄哪个标 */}
      {inProject && (
        <div className="mb-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold leading-snug text-foreground">{subject!.scored.lead.title}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <span>{subject!.scored.lead.purchaser ?? '招标人未公示'}</span>
                <span className="tabular-nums">预算 {money(subject!.scored.lead.budgetYuan)}</span>
                <span className="tabular-nums">
                  截止 {subject!.scored.lead.deadline ? shortDate(subject!.scored.lead.deadline) : '公告未列明'}
                </span>
                <span className="tabular-nums">{leftText(subject!.scored.lead.daysLeft)}</span>
                <span>
                  {subject!.org} · {subject!.owner}
                </span>
                {est && (
                  <span className="rounded-full bg-primary/[0.08] px-2 py-0.5 font-medium text-primary">
                    已挂估量 · {est.totalKg == null ? '未出数' : `${(est.totalKg / 1000).toLocaleString('zh-CN')} t`}
                    {est.costYuan != null ? ` · 成本 ${(est.costYuan / 10000).toFixed(2)} 万` : ''}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {!inProject && section === 'workbench' && (
        <WorkbenchTab
          kpi={kpi}
          openRows={openRows}
          projects={projects}
          onGoRadar={() => setSection('radar')}
          onGoProjects={() => setSection('projects')}
          onConvert={convert}
          onOpenProject={(id) => openProject(id, 'parse')}
          onOpenLead={setLeadDetail}
        />
      )}

      {!inProject && section === 'radar' && (
        <RadarTab
          rows={radarRows}
          kpi={kpi}
          q={q}
          onQ={setQ}
          band={bandFilter}
          onBand={setBandFilter}
          rules={rules}
          rulesOpen={rulesOpen}
          onRulesOpen={setRulesOpen}
          onRules={setRules}
          onConvert={convert}
          onOpenLead={setLeadDetail}
        />
      )}

      {!inProject && section === 'projects' && (
        <ProjectsSection
          projects={projects}
          onOpen={(id) => openProject(id, 'parse')}
          onGoRadar={() => setSection('radar')}
          onStep={stepStatus}
          onResult={(id, result) => patchProject(id, { result })}
          onBackToLead={(id) => void backToLead(id, { stay: true })}
          onReconvert={ensureProjectLive}
        />
      )}

      {inProject && projectTab === 'parse' && <ParseTab picked={subject!.scored} projectId={subject!.id} />}
      {/* 标书生成页：看/改已保存正文；写标书与对话修改都跳标书专家对话页 */}
      {inProject && projectTab === 'draft' && (
        <DraftTab
          projectId={subject!.id}
          projectVersion={subject!.version ?? 1}
          title={subject!.scored.lead.title}
          onReload={() => void reloadProject(subject!.id)}
          onGoCheck={() => goCheck(subject!.id)}
          onGoChat={() => void jumpProjectChat('revise')}
          chatBusy={jumpBusy === 'revise'}
          draftText={subject!.draftText ?? null}
          draftAt={subject!.draftAt ?? null}
          onSave={(t) => saveDraft(subject!.id, t)}
        />
      )}
      {inProject && projectTab === 'check' && (
        <CheckTab
          projectId={subject!.id}
          draftText={subject!.draftText ?? null}
          status={subject!.status}
          doneChecks={subject!.doneChecks ?? []}
          onDoneChecks={(d) => setDoneChecks(subject!.id, d)}
          onSubmit={() => patchProject(subject!.id, { status: 'submitted' })}
          onGoDraft={() => setProjectTab('draft')}
          onError={setErr}
        />
      )}

      {/* 商机详情：商机列表/工作台点标题滑出，右侧面板；不改 URL */}
      <LeadDetailSheet
        lead={leadDetail}
        onClose={() => setLeadDetail(null)}
        onConvert={(s) => { void convert(s); }}
        onOpenProject={(id) => { setLeadDetail(null); openProject(id, 'parse'); }}
        projectIdOf={(leadId) => projects.find((p) => p.scored.lead.id === leadId)?.id}
      />
    </div>
  );
}

/* 说明：原先的 SubjectBar（顶栏对象选择器）与 NoSubject（空态卡）已删除。
   三级结构下，进入项目页本身就带对象，不再需要在下拉里"选一个标注"；
   没有项目时也不会走到解析页——二级菜单里已经没有这三项。 */

/* ── 工作台：KPI + 待处理 + 投标节奏（原型首页）────────────────────── */
function WorkbenchTab({
  kpi,
  openRows,
  projects,
  onGoRadar,
  onGoProjects,
  onConvert,
  onOpenProject,
  onOpenLead,
}: {
  kpi: { high: number; low: number; expired: number; near: number; converted: number };
  openRows: Scored[];
  projects: Project[];
  onGoRadar: () => void;
  onGoProjects: () => void;
  /** 项目跟进里点一行 → 进三级项目页 */
  onOpenProject: (id: string) => void;
  onConvert: (s: Scored) => void;
  /** 今日待办点标题 → 打开商机详情抽屉 */
  onOpenLead: (s: Scored) => void;
}) {
  const todo = useMemo(
    () => openRows.filter((s) => (s.lead.daysLeft != null && s.lead.daysLeft <= 7) || s.band === 'high').slice(0, 6),
    [openRows],
  );

  const pipe = [
    { key: 'unclaimed', label: '待认领', n: Math.max(0, openRows.length - projects.length) },
    { key: 'claimed', label: '已认领', n: projects.filter((p) => p.status === 'claimed').length },
    { key: 'drafting', label: '编标中', n: projects.filter((p) => p.status === 'drafting').length },
    { key: 'checking', label: '查重待过', n: projects.filter((p) => p.status === 'checking').length },
    { key: 'done', label: '已定稿', n: projects.filter((p) => p.status === 'final' || p.status === 'submitted').length },
  ];

  /* 本周节奏：按报名截止日落在周几分布。真数据算的，不是画上去的。 */
  const week = useMemo(() => {
    const labels = ['周一', '周二', '周三', '周四', '周五'];
    const counts = [0, 0, 0, 0, 0];
    for (const s of openRows) {
      if (!s.lead.deadline) continue;
      const wd = new Date(s.lead.deadline).getDay();
      if (wd >= 1 && wd <= 5) counts[wd - 1] += 1;
    }
    const max = Math.max(1, ...counts);
    const peakIdx = counts.indexOf(Math.max(...counts));
    return {
      list: labels.map((label, i) => ({ label, n: counts[i], isPeak: counts[i] === Math.max(...counts) && counts[i] > 0 })),
      max,
      peak: counts[peakIdx] > 0 ? { label: labels[peakIdx], n: counts[peakIdx] } : null,
    };
  }, [openRows]);

  return (
    <div>
      <KpiGrid
        large
        items={[
          { label: '高匹配商机', value: String(kpi.high), meta: '匹配分 ≥80，可优先跟进', icon: <Target className="h-3.5 w-3.5" />, tone: 'green' },
          { label: '7 天内截止', value: String(kpi.near), meta: '本周必须决策', icon: <CalendarClock className="h-3.5 w-3.5" />, tone: 'amber' },
          { label: '在投项目', value: String(projects.length), meta: '已立项进入流程', icon: <Layers className="h-3.5 w-3.5" />, tone: 'blue' },
          { label: '在库商机', value: String(openRows.length), meta: '未截止，含高/低匹配', icon: <FileStack className="h-3.5 w-3.5" />, tone: 'purple' },
        ]}
      />

      {/* items-start：左右两栏各自按内容高度收口，左栏不被右栏拉出底部空白 */}
      <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[1.5fr_1fr]">
        <Card title="今日待办" right={<button type="button" onClick={onGoRadar} className="text-xs font-medium text-primary hover:underline">去商机列表</button>}>
          <div className="divide-y divide-navy-900/[0.05]">
            {todo.map((s) => (
              <div key={s.lead.id} className="flex items-center gap-3.5 px-4 py-3.5">
                <span
                  className={cn(
                    'flex h-9 w-9 flex-none items-center justify-center rounded-lg text-xs font-bold tabular-nums',
                    BAND_META[s.band].cls,
                  )}
                >
                  {s.score}
                </span>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onOpenLead(s)}
                    title={`${s.lead.title}（点击查看商机详情）`}
                    className="block w-full truncate text-left text-[13px] font-semibold text-navy-900 hover:text-primary hover:underline"
                  >
                    {s.lead.title}
                  </button>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span className={cn(s.lead.daysLeft != null && s.lead.daysLeft <= 3 ? 'font-medium text-rose-600' : '')}>
                      {leftText(s.lead.daysLeft)}
                    </span>
                    <span>·</span>
                    <span className="truncate">{s.lead.purchaser ?? '—'}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onConvert(s)}
                  className="flex-none text-xs font-medium text-primary hover:underline"
                >
                  转项目
                </button>
              </div>
            ))}
            {todo.length === 0 && (
              <div className="px-4 py-14 text-center text-xs text-muted-foreground">今天没有临期或高匹配的商机。</div>
            )}
          </div>
        </Card>

        <div className="space-y-3">
          <Card
            title="本周投标节奏"
            right={<span className="text-[11px] text-muted-foreground">按报名截止分布</span>}
          >
            <div className="px-4 py-4">
              <div className="flex h-[112px] items-end gap-3">
                {week.list.map((d) => (
                  <div key={d.label} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
                    <span className="text-[11px] tabular-nums text-navy-900/55">{d.n > 0 ? d.n : ''}</span>
                    <div
                      className={cn(
                        'mx-auto w-full max-w-[44px] rounded-t',
                        d.isPeak ? 'bg-primary' : 'bg-navy-900/[0.14]',
                      )}
                      style={{ height: `${Math.max(4, (d.n / week.max) * 72)}px` }}
                    />
                    <span className="text-[11px] text-muted-foreground">{d.label}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-muted-foreground">
                {week.peak
                  ? `${week.peak.label}为峰值（${week.peak.n} 个项目在这天报名截止），编标工作量要提前排。`
                  : '本周没有报名截止的项目。'}
              </div>
            </div>
          </Card>

          <Card title="投标管道" right={<button type="button" onClick={onGoProjects} className="text-xs font-medium text-primary hover:underline">项目台账</button>}>
            <div className="px-4 py-4">
              <div className="space-y-3">
                {pipe.map((p) => (
                  <div key={p.key} className="flex items-center gap-3">
                    <span className="w-16 flex-none text-[11px] text-muted-foreground">{p.label}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-navy-900/[0.06]">
                      <div
                        className="h-full rounded-full bg-primary/70"
                        style={{ width: `${Math.min(100, (p.n / Math.max(1, openRows.length)) * 100)}%` }}
                      />
                    </div>
                    <span className="w-8 flex-none text-right text-xs font-medium tabular-nums text-navy-900">{p.n}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-muted-foreground">
                项目从「商机 → 转项目」进来，之后才走解析、编制、查重、定稿。
              </div>
            </div>
          </Card>

          {/* 项目跟进：把"卡在哪一步"直接摆到工作台，不用去台账翻 */}
          <Card
            title="项目跟进"
            right={<span className="text-[11px] text-muted-foreground">{projects.length} 个</span>}
          >
            <div className="divide-y divide-navy-900/[0.05]">
              {projects.slice(0, 5).map((p) => {
                const cols = DRAFT_OUTLINE.length;
                const got = (p.doneSections ?? []).length;
                const qc = (p.doneChecks ?? []).length;
                const qcTotal = QC_ITEMS.reduce((s, g) => s + g.items.length, 0);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onOpenProject(p.id)}
                    className="flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-[#FAF8F4]"
                  >
                    <span className={cn('mt-0.5 flex-none rounded-full px-2 py-0.5 text-[11px] font-medium', PROJECT_STATUS_CLS[p.status])}>
                      {PROJECT_STATUS_LABEL[p.status]}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-navy-900" title={p.scored.lead.title}>
                        {p.scored.lead.title}
                      </div>
                      <div className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                        {FEATURE.bidQcChecklist ? `标书 ${got}/${cols} 章 · 质检 ${qc}/${qcTotal} 项 · ${leftText(p.scored.lead.daysLeft)}` : leftText(p.scored.lead.daysLeft)}
                      </div>
                    </div>
                  </button>
                );
              })}
              {projects.length === 0 && (
                <div className="px-4 py-10 text-center text-xs text-muted-foreground">
                  还没有在投项目。去商机雷达挑一条「转项目」。
                </div>
              )}
            </div>
          </Card>

          <Card title="采集状态">
            <div className="px-4 py-4 text-xs leading-relaxed text-muted-foreground">
              {generatedLabel(openRows)}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function generatedLabel(rows: Scored[]) {
  const re = rows.filter((s) => s.lead.round >= 2).length;
  return `在库 ${rows.length} 条未截止商机，其中重招 ${re} 条。过期公告不进在库，留在复盘样本里；采集停更时这里的数字就停在最后一次导出。`;
}

/* ── 商机雷达 ────────────────────────────────────────────────────────── */
function RadarTab({
  rows,
  kpi,
  q,
  onQ,
  band,
  onBand,
  rules,
  rulesOpen,
  onRulesOpen,
  onRules,
  onConvert,
  onOpenLead,
}: {
  rows: Scored[];
  kpi: { high: number; low: number; expired: number; near: number; converted: number };
  q: string;
  onQ: (v: string) => void;
  band: 'all' | Scored['band'] | 'expired';
  onBand: (v: 'all' | Scored['band'] | 'expired') => void;
  rules: RuleDef[];
  rulesOpen: boolean;
  onRulesOpen: (v: boolean) => void;
  onRules: (r: RuleDef[]) => void;
  onConvert: (s: Scored) => void;
  /** 点卡片标题 → 打开商机详情抽屉 */
  onOpenLead: (s: Scored) => void;
}) {
  return (
    <div>
      <KpiGrid
        large
        items={[
          { label: '高匹配', value: String(kpi.high), meta: '匹配分 ≥80，优先跟进', icon: <Target className="h-3.5 w-3.5" />, tone: 'green' },
          { label: '低匹配', value: String(kpi.low), meta: '匹配分 <80，需人工判断', icon: <Gauge className="h-3.5 w-3.5" />, tone: 'amber' },
          { label: '已过期', value: String(kpi.expired), meta: '过报名截止，仅作复盘', icon: <AlertTriangle className="h-3.5 w-3.5" />, tone: 'blue' },
          { label: '7 天内截止', value: String(kpi.near), meta: '本周必须决策', icon: <CalendarClock className="h-3.5 w-3.5" />, tone: 'purple' },
        ]}
      />

      {/* 筛选一行完成，不新起第二排（materials 页同款节律：Tabs + 动作 + 搜索） */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs value={band} onValueChange={(v) => onBand(v as 'all' | Scored['band'] | 'expired')}>
          <TabsList>
            <TabsTrigger value="all" className="text-xs">全部</TabsTrigger>
            <TabsTrigger value="high" className="text-xs">高匹配</TabsTrigger>
            <TabsTrigger value="low" className="text-xs">低匹配</TabsTrigger>
            <TabsTrigger value="expired" className="text-xs">已过期</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="relative ml-auto">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => onQ(e.target.value)} placeholder="搜项目、招标人、区域" className="h-8 w-[240px] pl-8 text-xs" />
        </div>

        <Button variant="outline" size="sm" onClick={() => onRulesOpen(!rulesOpen)}>
          <SlidersHorizontal className="h-3.5 w-3.5" />
          打分规则
          <span className="ml-0.5 text-[11px] text-muted-foreground">{rules.filter((r) => r.on).length}/{rules.length}</span>
        </Button>
      </div>

      {rulesOpen && <RulePanel rules={rules} onChange={onRules} onClose={() => onRulesOpen(false)} />}

      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] text-muted-foreground">
            {band === 'expired'
              ? `已过期商机 ${rows.length} 条（过报名截止，仅作复盘样本）`
              : `可投商机 ${rows.length} 条（已排除 ${kpi.expired} 条已过期、${kpi.converted} 条已转项目）`}
          </span>
          <span className="text-[11px] text-muted-foreground">按匹配分排序</span>
        </div>

        {rows.map((s) => {
          const overdue = s.lead.daysLeft != null && s.lead.daysLeft < 0;
          const b = overdue ? EXPIRED_META : BAND_META[s.band];
          const near3 = s.lead.daysLeft != null && s.lead.daysLeft >= 0 && s.lead.daysLeft <= 3;
          return (
            <div
              key={s.lead.id}
              className="rounded-xl border border-navy-900/[0.08] bg-white p-4 shadow-sm transition hover:border-navy-900/20"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', b.cls)}>{b.label}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {[s.lead.region, s.lead.agency].filter(Boolean).join(' · ') || '来源未标'}
                    </span>
                    {s.lead.round >= 2 && (
                      <span className="whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                        第 {s.lead.round} 轮
                      </span>
                    )}
                    {s.lead.isNew && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">新</span>
                    )}
                    {s.lead.needsQual && (
                      <span
                        title="公告设了专项资格条件：按「设资质门槛」规则减分；我方证书是否满足需对照知识库证照人工核验"
                        className="rounded-full bg-navy-900/[0.05] px-2 py-0.5 text-[11px] text-navy-900/60"
                      >
                        设资质门槛
                      </span>
                    )}

                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenLead(s)}
                    title={`${s.lead.title}（点击查看商机详情）`}
                    className="mt-2 line-clamp-2 text-left text-[13px] font-semibold leading-snug text-navy-900 hover:text-primary hover:underline"
                  >
                    {s.lead.title}
                  </button>

                  <div className="mt-2.5 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
                    <span>预算 <b className="font-semibold tabular-nums text-navy-900">{money(s.lead.budgetYuan)}</b></span>
                    <span>
                      报名截止{' '}
                      <span className="tabular-nums text-navy-900/80">{s.lead.deadline ? shortDate(s.lead.deadline) : '公告未列明'}</span>
                    </span>
                    {s.lead.purchaser && <span className="min-w-0 truncate">招标人 {s.lead.purchaser}</span>}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="mr-0.5 text-[11px] text-muted-foreground">匹配理由</span>
                    {s.reasons.length === 0 && <span className="text-[11px] text-muted-foreground">仅基线分，无规则命中</span>}
                    {s.reasons.slice(0, 4).map((r, i) => (
                      <span
                        key={`${r.label}-${i}`}
                        title={r.detail}
                        className={cn(
                          'inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium',
                          r.delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700',
                        )}
                      >
                        {r.label}
                        <span className="tabular-nums opacity-70">{r.delta > 0 ? '+' : ''}{r.delta}</span>
                      </span>
                    ))}
                    {s.reasons.length > 4 && (
                      <span className="text-[11px] text-muted-foreground">+{s.reasons.length - 4}</span>
                    )}
                  </div>
                  {s.lead.needsQual && (
                    <div className="mt-2 rounded-md bg-navy-900/[0.03] px-2.5 py-1.5 text-[11px] leading-relaxed text-navy-900/60">
                      <b className="font-medium text-navy-900/75">为何标「设资质门槛」并减分</b>：
                      公告要求专项资质/资格条件，按规则「设资质门槛」权重{' '}
                      {rules.find((r) => r.key === 'qual')?.weight ?? -12} 分扣减（规则开关可在右上「打分规则」调）。
                      证书是否满足需对照知识库证照人工核验；本卡不替代资格预审。
                    </div>
                  )}
                </div>

                <div className="flex flex-none items-center gap-4 whitespace-nowrap sm:w-[132px] sm:flex-col sm:items-end sm:gap-2">
                  <div className="text-right">
                    <span className={cn('inline-flex items-baseline gap-0.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[22px] font-bold leading-none tabular-nums', b.cls)}>
                      {s.score}
                      <span className="text-[11px] font-normal opacity-70">分</span>
                    </span>
                    <div className="mt-1.5 whitespace-nowrap text-[11px] text-muted-foreground">匹配度</div>
                  </div>
                  <div className={cn('text-xs tabular-nums', near3 ? 'font-medium text-rose-600' : 'text-muted-foreground')}>
                    {leftText(s.lead.daysLeft)}
                  </div>
                  {overdue ? (
                    <span className="text-[11px] text-muted-foreground">已过期 · 仅作复盘</span>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => onConvert(s)}>
                      转项目
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {rows.length === 0 && (
          <div className="rounded-xl border border-navy-900/[0.08] bg-white px-4 py-16 text-center text-xs text-muted-foreground">
            {band === 'expired' ? '当前没有已过期的商机。' : '当前筛选下没有可投商机。清掉筛选或换关键词再看。'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── 商机详情抽屉（2026-12-16）────────────────────────────────────────
   商机雷达/工作台点标题滑出：把这条公告的全部信息（招标人/预算/截止/匹配依据/原文链接）
   集中在一处；能做的动作也放这里（转项目 / 已转项目的进入项目）。不改 URL。 */
function LeadDetailSheet({
  lead,
  onClose,
  onConvert,
  onOpenProject,
  projectIdOf,
}: {
  lead: Scored | null;
  onClose: () => void;
  onConvert: (s: Scored) => void;
  onOpenProject: (id: string) => void;
  projectIdOf: (leadId: string) => string | undefined;
}) {
  const s = lead;
  const pid = s ? projectIdOf(s.lead.id) : undefined;
  const overdue = !!s && s.lead.daysLeft != null && s.lead.daysLeft < 0;
  return (
    <Sheet open={!!s} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent className="mat-lg-pop w-full overflow-y-auto sm:max-w-md">
        {s && (
          <>
            <SheetHeader>
              <SheetTitle className="text-[15px] leading-snug">{s.lead.title}</SheetTitle>
              <SheetDescription className="text-[11px] leading-relaxed">
                {[s.lead.region, s.lead.agency].filter(Boolean).join(' · ') || '来源未标'}
                {s.lead.round >= 2 ? ` · 第 ${s.lead.round} 轮` : ''}
                {s.lead.isNew ? ' · 新' : ''}
              </SheetDescription>
            </SheetHeader>
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">匹配分</div>
                  <div className="mt-1 text-[15px] font-bold tabular-nums text-navy-900">
                    {s.score}
                    <span className="ml-1 text-[11px] font-normal text-muted-foreground">{s.band === 'high' ? '高匹配' : '低匹配'}</span>
                  </div>
                </div>
                <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">剩余时间</div>
                  <div className="mt-1 text-[15px] font-bold tabular-nums text-navy-900">{leftText(s.lead.daysLeft)}</div>
                </div>
                <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">预算</div>
                  <div className="mt-1 text-xs font-semibold tabular-nums text-navy-900">{money(s.lead.budgetYuan)}</div>
                </div>
                <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">报名截止</div>
                  <div className="mt-1 text-xs tabular-nums text-navy-900">{s.lead.deadline ? shortDate(s.lead.deadline) : '公告未列明'}</div>
                </div>
              </div>

              <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2 text-xs">
                <div className="text-[11px] text-muted-foreground">招标人</div>
                <div className="mt-1 text-navy-900">{s.lead.purchaser ?? '未公示'}</div>
              </div>

              <div>
                <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">匹配依据</div>
                {s.reasons.length === 0 ? (
                  <div className="text-[11px] text-muted-foreground">仅基线分，无规则命中。</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {s.reasons.map((r, i) => (
                      <span
                        key={`${r.label}-${i}`}
                        title={r.detail}
                        className={cn(
                          'inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium',
                          r.delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700',
                        )}
                      >
                        {r.label}
                        <span className="tabular-nums opacity-70">{r.delta > 0 ? '+' : ''}{r.delta}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {s.lead.url && (
                <a
                  href={s.lead.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-block text-xs font-medium text-primary hover:underline"
                >
                  查看公告原文
                </a>
              )}

              <div className="flex items-center gap-2 border-t border-navy-900/[0.06] pt-3">
                {overdue ? (
                  <span className="text-[11px] text-muted-foreground">已过期 · 仅作复盘，不能转项目</span>
                ) : pid ? (
                  <Button size="sm" variant="outline" onClick={() => onOpenProject(pid)}>
                    进入项目
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => onConvert(s)}>
                    转项目
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/* 规则面板：开关 + 权重 + 说明。改完即时重算，不用重跑采集。 */
function RulePanel({ rules, onChange, onClose }: { rules: RuleDef[]; onChange: (r: RuleDef[]) => void; onClose: () => void }) {
  const set = (key: RuleKey, patch: Partial<RuleDef>) =>
    onChange(rules.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-navy-900/[0.10] bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-navy-900/[0.06] px-4 py-3">
        <div className="text-[13px] font-semibold text-navy-900">
          匹配规则
          <span className="ml-2 text-[11px] font-normal text-muted-foreground">基线 50 分，命中加减，钳制 0–100</span>
        </div>
        <button type="button" onClick={onClose} className="text-muted-foreground hover:text-navy-900" aria-label="收起规则">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="divide-y divide-navy-900/[0.05]">
        {rules.map((r) => (
          <div key={r.key} className="flex items-start gap-3.5 px-4 py-3">
            <button
              type="button"
              onClick={() => set(r.key, { on: !r.on })}
              className={cn(
                'mt-0.5 h-5 w-9 flex-none rounded-full transition',
                r.on ? 'bg-emerald-500' : 'bg-navy-900/20',
              )}
              aria-label={r.on ? '关闭规则' : '开启规则'}
            >
              <span className={cn('block h-4 w-4 rounded-full bg-white shadow-sm transition', r.on ? 'translate-x-[18px]' : 'translate-x-0.5')} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={cn('text-xs font-medium', r.on ? 'text-navy-900' : 'text-navy-900/40')}>{r.label}</span>
                <span className={cn('text-[11px] tabular-nums', r.weight > 0 ? 'text-emerald-700' : 'text-rose-700')}>
                  {r.weight > 0 ? '+' : ''}{r.weight}
                </span>
              </div>
              <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{r.desc}</div>
            </div>
            <input
              type="number"
              value={r.weight}
              onChange={(e) => set(r.key, { weight: Number(e.target.value) || 0 })}
              className="h-8 w-16 flex-none rounded-lg border border-navy-900/[0.12] px-2 text-right text-xs tabular-nums text-navy-900"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Tab 2 招标解析 ──────────────────────────────────────────────────── */
function ParseTab({ picked, projectId }: { picked: Scored | null; projectId?: string }) {
  // 结构化解析结果（BID-T01~T05）：来自 /hj-api/projects/:id/parse 落库结果
  type ParsedScoring = { dim: string; item: string; weight: string | null; material: string | null };
  type ParsedBlocker = { title: string; detail: string };
  type ParseState = {
    status: 'pending' | 'parsing' | 'done' | 'failed';
    engine?: string | null;
    goNoGo?: string | null;
    parsedAt?: string | null;
    error?: string | null;
    scoring?: ParsedScoring[] | null;
    blockers?: ParsedBlocker[] | null;
    reminders?: string[] | null;
    summary?: string | null;
  };
  const [parse, setParse] = useState<ParseState | null>(null);
  const [docCount, setDocCount] = useState<number | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseErr, setParseErr] = useState<string | null>(null);

  const refreshParse = useCallback(async () => {
    if (!projectId) return;
    try {
      const [pj, dl] = await Promise.all([
        fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}`), { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null)),
        fetch(withBasePath(`/hj-api/documents/list?projectId=${encodeURIComponent(projectId)}`), { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null)),
      ]);
      if (pj?.project?.parse) setParse(pj.project.parse as ParseState);
      if (dl) setDocCount((dl.rows ?? []).length);
    } catch {
      /* 读取失败保留现状，不弹错 */
    }
  }, [projectId]);

  useEffect(() => {
    void refreshParse();
  }, [refreshParse]);

  const runParse = async () => {
    if (!projectId) return;
    setParsing(true);
    setParseErr(null);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/parse`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      if (d.parse) setParse(d.parse as ParseState);
    } catch (e) {
      setParseErr((e as Error).message);
      void refreshParse();
    } finally {
      setParsing(false);
    }
  };

  if (!picked) {
    return (
      <Card title="招标解析">
        <div className="px-4 py-16 text-center text-xs text-muted-foreground">
          先回商机雷达选一条线索。
        </div>
      </Card>
    );
  }

  const l = picked.lead;
  const parseDone = parse?.status === 'done';
  const scoringRows = parseDone && Array.isArray(parse?.scoring) ? parse.scoring : [];
  const blockers = parseDone && Array.isArray(parse?.blockers) ? parse.blockers : [];
  const reminders = parseDone && Array.isArray(parse?.reminders) ? parse.reminders : [];

  /* Go/No-Go 三态：通过 / 待确认 / 未披露。
     两态（通过-不通过）会把「公告没写」和「条件不符」混成一件事，
     也会把「没有资质门槛」这种好事标成警告——所以拆三态。 */
  type Tri = 'ok' | 'warn' | 'na';
  const hasDeadline = l.deadline != null;
  const expired = l.daysLeft != null && l.daysLeft < 0;

  const checks: { st: Tri; label: string; detail: string }[] = [
    {
      st: !hasDeadline || l.daysLeft == null ? 'na' : expired ? 'warn' : 'ok',
      label: '报名截止',
      detail:
        !hasDeadline || l.daysLeft == null
          ? '公告未列明截止时间，需查招标文件'
          : `${shortDate(l.deadline)}（${leftText(l.daysLeft)}）`,
    },
    {
      st: l.budgetYuan == null ? 'na' : l.budgetYuan >= BUDGET_MIN ? 'ok' : 'warn',
      label: '预算规模',
      detail: l.budgetYuan == null ? '公告未披露限价，需查招标文件' : money(l.budgetYuan),
    },
    {
      st: l.needsQual ? 'warn' : 'ok',
      label: '资质门槛',
      detail: l.needsQual ? '公告设了资格条件，需核我方证书是否满足' : '公告未见专项资质要求',
    },
    {
      st: l.round >= 2 ? 'ok' : 'na',
      label: '招标轮次',
      detail: l.round >= 2 ? `第 ${l.round} 轮，前次未成交` : '首次招标，无前次参考价',
    },
  ];

  const blocked = expired;
  const warnN = checks.filter((c) => c.st === 'warn').length;
  const naN = checks.filter((c) => c.st === 'na').length;
  const verdict = blocked
    ? { text: '不可投', cls: 'bg-rose-50 text-rose-700', note: '报名已截止，只作复盘样本' }
    : warnN === 0 && naN === 0
      ? { text: '建议投', cls: 'bg-emerald-50 text-emerald-700', note: '公告字段显示可承接，正文解析后确认废标项' }
      : naN > 0 && warnN === 0
        ? { text: '待核', cls: 'bg-amber-50 text-amber-700', note: `${naN} 项公告未披露，需查招标文件补全` }
        : { text: '待核', cls: 'bg-amber-50 text-amber-700', note: `${warnN} 项条件需确认，正文解析后再定` };

  const triIcon = (st: Tri) =>
    st === 'ok' ? (
      <CheckCircle2 className="mt-0.5 h-4 w-4 flex-none text-emerald-600" />
    ) : st === 'warn' ? (
      <AlertTriangle className="mt-0.5 h-4 w-4 flex-none text-amber-600" />
    ) : (
      <span className="mt-1 h-3.5 w-3.5 flex-none rounded-full border border-navy-900/25" />
    );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[1.55fr_1fr]">
        <div className="min-w-0 space-y-3">
          <Card title="解析对象">
            <div className="px-4 py-4">
              <div className="text-[13px] font-semibold leading-relaxed text-navy-900">{l.title}</div>
              <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1"><Building2 className="h-3.5 w-3.5" />{l.purchaser ?? '—'}</span>
                <span>代理：{l.agency ?? '—'}</span>
                <span>区域：{l.region ?? '—'}</span>
                <span>发布：{shortDate(l.publishDate)}</span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4 border-t border-navy-900/[0.06] pt-4 sm:grid-cols-4">
                <Metric label="预算限价" value={money(l.budgetYuan)} sub="公告披露值" />
                <Metric label="截止时间" value={hasDeadline ? shortDate(l.deadline) : '未披露'} sub={hasDeadline ? leftText(l.daysLeft) : '需查招标文件'} />
                <Metric label="招标轮次" value={`第 ${l.round} 轮`} sub={l.round >= 2 ? '前次未成交' : '首次'} />
                <Metric label="匹配分" value={String(picked.score)} sub={BAND_META[picked.band].label} />
              </div>
            </div>
          </Card>

          <Card title="Go / No-Go 初判" right={<span className="text-[11px] text-muted-foreground">基于公告字段，4 项</span>}>
            <div className="px-4 py-4">
              <div className={cn('mb-4 inline-flex flex-wrap items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold', verdict.cls)}>
                <ShieldAlert className="h-4 w-4" />
                {verdict.text}
                <span className="font-normal opacity-80">{verdict.note}</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {checks.map((c) => (
                  <div key={c.label} className="flex items-start gap-2.5 rounded-lg border border-navy-900/[0.08] px-3.5 py-3">
                    {triIcon(c.st)}
                    <div className="min-w-0">
                      <div className={cn('text-xs font-medium', c.st === 'na' ? 'text-navy-900/65' : 'text-navy-900')}>{c.label}</div>
                      <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{c.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />通过</span>
                <span className="inline-flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5 text-amber-600" />需确认</span>
                <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-full border border-navy-900/25" />未披露</span>
              </div>
            </div>
          </Card>
        </div>

        <div className="min-w-0 space-y-3">
          <Card title="关键节点">
            <div className="px-4 py-4">
              <ol className="relative space-y-4 border-l border-navy-900/[0.10] pl-4">
                {[
                  { label: '公告发布', at: shortDate(l.publishDate), done: true },
                  { label: '报名 / 文件获取截止', at: hasDeadline ? shortDate(l.deadline) : '公告未列明', done: false },
                  { label: '开标', at: '公告未列明', done: false },
                  { label: '中标公示', at: '未开始', done: false },
                ].map((s) => (
                  <li key={s.label} className="relative">
                    <span
                      className={cn(
                        'absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white',
                        s.done ? 'bg-emerald-500' : 'bg-navy-900/20',
                      )}
                    />
                    <div className="text-xs font-medium text-navy-900">{s.label}</div>
                    <div className="mt-1 text-[11px] tabular-nums text-muted-foreground">{s.at}</div>
                  </li>
                ))}
              </ol>
              <div className="mt-4 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-muted-foreground">
                开标时间、保证金截止常只写在招标文件正文，公告外框没有。
              </div>
            </div>
          </Card>

          <Card title="匹配依据">
            <div className="px-4 py-4">
              {picked.reasons.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">只拿到基线分，没有命中规则。</div>
              ) : (
                <ul className="space-y-3">
                  {picked.reasons.map((r, i) => (
                    <li key={`${r.label}-${i}`} className="flex items-start gap-2.5 text-xs">
                      <span
                        className={cn(
                          'mt-px inline-flex w-10 flex-none justify-center rounded px-1 py-0.5 text-[11px] font-semibold tabular-nums',
                          r.delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700',
                        )}
                      >
                        {r.delta > 0 ? '+' : ''}{r.delta}
                      </span>
                      <div className="min-w-0 leading-relaxed">
                        <span className="font-medium text-navy-900">{r.label}</span>
                        <span className="ml-1.5 text-muted-foreground">{r.detail}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </div>
      </div>

      {projectId && <BidDocUpload projectId={projectId} onChanged={() => void refreshParse()} />}

      <Card
        title="评分点拆解"
        right={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[11px] font-medium',
                parseDone
                  ? 'bg-emerald-50 text-emerald-700'
                  : parse?.status === 'failed'
                    ? 'bg-rose-50 text-rose-700'
                    : parsing || parse?.status === 'parsing'
                      ? 'bg-blue-50 text-blue-700'
                      : 'bg-amber-50 text-amber-700',
              )}
            >
              {parseDone
                ? `已解析${parse?.parsedAt ? ` · ${String(parse.parsedAt).slice(0, 10)}` : ''}`
                : parse?.status === 'failed'
                  ? '解析失败'
                  : parsing || parse?.status === 'parsing'
                    ? '专家解析中…'
                    : '待解析'}
            </span>
            {projectId && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void runParse()}
                disabled={parsing || docCount === 0}
                title={docCount === 0 ? '先上传招标文件（支持 .txt，以及 .docx/.pdf 本地提取文本）再解析' : undefined}
              >
                {parsing ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="mr-1 h-3.5 w-3.5" />
                )}
                {parsing ? '专家解析中…（可能 30–60 秒）' : '解析招标文件'}
              </Button>
            )}
          </div>
        }
      >
        <div className="px-4 pt-4">
          <SectionNote icon={<FileText className="h-4 w-4" />}>
            评分权重、否决项（废标红线）、格式与暗标要求都写在招标文件正文里，公告只有外框。
            点「解析招标文件」后，标书专家读取已上传文件并按固定结构返回（落库，刷新保留）；
            原文没写权重就留空标「原文未写」，不编造。结果仅为抽取辅助，<b className="font-medium text-navy-900/70">以文件原文为准</b>。
            <br />
            <span className="text-amber-700">注意：.txt 直接读取；.docx/.pdf 先做本地文本提取（PERF-01，Flate 内容流/OOXML）；扫描件或 CID 字体 PDF 提取不到可读文本时会如实提示并退回专家读文件，不编造。</span>
          </SectionNote>
          {docCount === 0 && (
            <div className="mt-2 text-[11px] text-amber-700">尚未上传招标文件：先在上方「招标文件」区上传后再点解析。</div>
          )}
          {parseErr && (
            <div className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-800">
              解析失败：{parseErr}（未写入旧结果，页面保持如实状态）
            </div>
          )}
          {parseDone && parse?.summary && (
            <div className="mt-3 rounded-lg border border-navy-900/[0.08] bg-[#FAF8F4] px-3.5 py-3 text-[12px] leading-relaxed text-navy-900/85">
              <span className="mr-1.5 font-medium">解析摘要</span>
              {parse.summary}
              {parse.goNoGo && (
                <span className="ml-2 inline-flex rounded-full bg-navy-900/[0.06] px-2 py-0.5 text-[11px] font-medium text-navy-900/75">
                  专家初判：{parse.goNoGo}
                </span>
              )}
            </div>
          )}
          <ExpertAsk
            projectId={projectId}
            label="请标书专家解析这份招标文件"
            prompt="请读取我上传的招标文件，抽取评分点、各项权重、响应要求与需要提供的证明材料。如果文件里没有明确写权重，就如实说没有，不要编造。"
          />
        </div>
        <Table heads={['评审维度', '评分要素', '权重', '响应材料']}>
          {scoringRows.length > 0 ? (
            scoringRows.map((r, i) => (
              <tr key={`${r.dim}-${i}`}>
                <td className="whitespace-nowrap px-4 py-2.5 font-medium text-navy-900">{r.dim || '—'}</td>
                <td className="px-4 py-2.5 text-navy-900/80">{r.item || '—'}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  {r.weight ? (
                    <span className="font-medium tabular-nums text-navy-900">{r.weight}</span>
                  ) : (
                    <Pending text="原文未写" />
                  )}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">{r.material || '—'}</td>
              </tr>
            ))
          ) : parseDone ? (
            <tr>
              <td colSpan={4} className="px-4 py-6 text-center text-[11px] text-muted-foreground">
                文件正文未找到明确评分表，未编造权重；请核对原文或向专家追问。
              </td>
            </tr>
          ) : (
            [
              { dim: '商务部分', items: '企业资质、类似业绩、财务指标、信用记录', mat: '营业执照、资质证书、业绩合同、审计报告' },
              { dim: '技术部分', items: '技术方案、设备参数响应、供货与施工组织、售后', mat: '技术方案、参数偏离表、服务承诺函' },
              { dim: '价格部分', items: '投标报价、分项报价合理性、评审价修正', mat: '开标一览表、分项报价表' },
              { dim: '资格条件', items: '独立法人、无重大违法记录、专项资质、联合体限制', mat: '资格声明、承诺函、证书扫描件' },
            ].map((r) => (
              <tr key={r.dim}>
                <td className="whitespace-nowrap px-4 py-2.5 font-medium text-navy-900">{r.dim}</td>
                <td className="px-4 py-2.5 text-navy-900/80">{r.items}</td>
                <td className="whitespace-nowrap px-4 py-2.5"><Pending text="待解析" /></td>
                <td className="px-4 py-2.5 text-muted-foreground">{r.mat}</td>
              </tr>
            ))
          )}
        </Table>
      </Card>

      {projectId && (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <Card
            title="否决项（废标红线）"
            right={<span className="text-[11px] text-muted-foreground">{parseDone ? `${blockers.length} 条` : '待解析'}</span>}
          >
            <div className="px-4 py-4">
              {!parseDone ? (
                <div className="text-[11px] leading-relaxed text-muted-foreground">
                  <Pending text={parse?.status === 'failed' ? '解析失败' : '待解析'} />
                  <span className="ml-2">解析招标文件后，这里列出原文明确的否决/废标条款；未解析前不编造。</span>
                </div>
              ) : blockers.length === 0 ? (
                <div className="text-[11px] leading-relaxed text-muted-foreground">
                  本次解析未发现明确写出的否决项条款；仍请人工核对文件原文。
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {blockers.map((b, i) => (
                    <li key={`${b.title}-${i}`} className="flex items-start gap-2.5 rounded-lg border border-rose-100 bg-rose-50/50 px-3 py-2.5">
                      <AlertTriangle className="mt-0.5 h-4 w-4 flex-none text-rose-600" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-navy-900">{b.title || '否决项'}</div>
                        {b.detail && <div className="mt-1 text-[11px] leading-relaxed text-navy-900/70">{b.detail}</div>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card
            title="关键提醒"
            right={<span className="text-[11px] text-muted-foreground">{parseDone ? `${reminders.length} 条` : '待解析'}</span>}
          >
            <div className="px-4 py-4">
              {!parseDone ? (
                <div className="text-[11px] leading-relaxed text-muted-foreground">
                  <Pending text={parse?.status === 'failed' ? '解析失败' : '待解析'} />
                  <span className="ml-2">解析后列出保证金、开标时间、格式/暗标等原文提醒；未解析前不编造。</span>
                </div>
              ) : reminders.length === 0 ? (
                <div className="text-[11px] leading-relaxed text-muted-foreground">
                  本次解析未抽取到额外提醒；以文件原文与公告为准。
                </div>
              ) : (
                <ul className="list-disc space-y-1.5 pl-4 text-[12px] leading-relaxed text-navy-900/80">
                  {reminders.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

/* ── Tab 3 标书生成 ──────────────────────────────────────────────────── */
const DRAFT_OUTLINE: { no: string; title: string; bind: string; from: string }[] = [
  { no: '一', title: '投标函及投标函附录', bind: '形式性要求', from: '固定模板 + 项目字段自动填' },
  { no: '二', title: '法定代表人身份证明 / 授权委托书', bind: '形式性要求', from: '固定模板 + 人事档案' },
  { no: '三', title: '资格证明材料', bind: '资格条件', from: '企业资质库（营业执照、资质证书、体系认证）' },
  { no: '四', title: '商务部分', bind: '商务评分', from: '类似业绩库 + 财务指标' },
  { no: '五', title: '技术方案', bind: '技术评分', from: '历史方案库改写（按招标技术要求定向）' },
  { no: '六', title: '分项报价表', bind: '价格评分', from: '报价模板 + 成本测算' },
  { no: '七', title: '服务承诺 / 售后服务方案', bind: '技术评分', from: '服务模板库' },
];

function DraftTab({
  projectId,
  projectVersion,
  title,
  onReload,
  onGoCheck,
  onGoChat,
  chatBusy,
  draftText,
  draftAt,
  onSave,
}: {
  projectId: string;
  projectVersion: number;
  title: string;
  onReload: () => void;
  onGoCheck: () => void;
  onGoChat: () => void;
  chatBusy: boolean;
  draftText: string | null;
  draftAt: string | null;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(draftText ?? '');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  /** 阅读视图：默认排版预览（仿标书纸面），可切到编辑正文 */
  const [view, setView] = useState<'preview' | 'edit'>('preview');

  /* 服务端正文更新（智能体从对话页写回 / 手改保存后）：没有未保存修改时才覆盖编辑区，
     避免把用户正在改的内容冲掉。 */
  useEffect(() => {
    if (dirty) return;
    setText(draftText ?? '');
  }, [draftText, dirty]);

  const save = async (): Promise<boolean> => {
    setSaving(true);
    setMsg(null);
    try {
      await onSave(text);
      setDirty(false);
      setSavedAt(new Date().toISOString());
      setMsg('已保存修改');
      return true;
    } catch (e) {
      setMsg(`保存失败：${(e as Error).message}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const chars = text.replace(/\s/g, '').length;
  const todoCount = countTodo(text);

  const sideOn = FEATURE.bidRefsPanel || FEATURE.bidVersionsPanel;
  return (
    <div className={cn('grid grid-cols-1 gap-3', sideOn && 'xl:grid-cols-[minmax(0,1fr)_264px]')}>
      <div className="min-w-0 space-y-3">
        <Card
          title="标书正文（整篇）"
          right={
            <div className="flex items-center gap-2">
              {text.trim() ? (
                <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700">已保存正文 · 可复核</span>
              ) : (
                <Pending text="还没有正文" />
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={chatBusy}
                onClick={onGoChat}
                title="带着修改提示词跳到标书专家对话页，在对话里改完由智能体覆盖保存回这里"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {chatBusy ? '跳转中…' : '跟智能体对话修改'}
              </Button>
            </div>
          }
        >
          <div className="px-4 py-4">
            <div className="rounded-lg border border-navy-900/[0.08] px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
              本页展示项目台账里已保存的标书正文全文，可直接手改保存或送查重；写标书、按意见多轮修改都在标书专家对话页完成，智能体改完会自动保存回这里（并落到项目文件夹）。
            </div>

            {!text.trim() ? (
              <div className="mt-4 rounded-xl border border-dashed border-navy-900/15 px-4 py-10 text-center">
                <FileText className="mx-auto h-6 w-6 text-navy-900/25" />
                <div className="mt-3 text-[13px] font-medium text-navy-900/70">还没有标书正文</div>
                <div className="mx-auto mt-2 max-w-[460px] text-[11px] leading-relaxed text-muted-foreground">
                  点下面按钮带着提示词跳到标书专家对话页，把招标文件与知识库素材交给它整篇成稿；写完由智能体自动保存回项目台账，回到本页即可查看全文。
                </div>
                <div className="mt-4">
                  <Button size="sm" disabled={chatBusy} onClick={onGoChat}>
                    <Sparkles className="h-3.5 w-3.5" />
                    {chatBusy ? '跳转中…' : '去对话写标书'}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {/* 排版预览 / 编辑正文 切换 + 导出 Word：正文以库里的 draft_text 为准，预览只排版不改字 */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg border border-navy-900/[0.12] bg-white p-0.5" role="group" aria-label="正文视图切换">
                    <button
                      type="button"
                      aria-pressed={view === 'preview'}
                      onClick={() => setView('preview')}
                      className={cn(
                        'rounded-md px-3 py-1 text-[12px] font-medium transition',
                        view === 'preview' ? 'bg-navy-900 text-white' : 'text-muted-foreground hover:text-navy-900',
                      )}
                    >
                      排版预览
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === 'edit'}
                      onClick={() => setView('edit')}
                      className={cn(
                        'rounded-md px-3 py-1 text-[12px] font-medium transition',
                        view === 'edit' ? 'bg-navy-900 text-white' : 'text-muted-foreground hover:text-navy-900',
                      )}
                    >
                      编辑正文
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {todoCount > 0 && (
                      <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700">待补 {todoCount} 处</span>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => downloadDraftDoc(title, text)}
                      title="按当前正文导出 Word 文档（.doc），可在 Word / WPS 里继续排版、盖章"
                    >
                      <Download className="h-3.5 w-3.5" />
                      导出 Word
                    </Button>
                  </div>
                </div>

                {view === 'preview' ? (
                  <DraftFormattedView text={text} />
                ) : (
                  <textarea
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value);
                      setDirty(true);
                      setMsg(null);
                    }}
                    rows={26}
                    aria-label="标书正文"
                    className="mt-4 w-full resize-y rounded-lg border border-navy-900/[0.12] bg-white px-3.5 py-3 text-[13px] leading-7 text-navy-900 outline-none focus:border-primary/50"
                  />
                )}
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <Button size="sm" disabled={saving || !dirty} onClick={() => void save()}>
                    {saving ? '保存中…' : dirty ? '保存修改' : '已保存'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={chatBusy}
                    onClick={onGoChat}
                    title="带着修改提示词跳到标书专家对话页，在对话里改完由智能体覆盖保存回这里"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    {chatBusy ? '跳转中…' : '跟智能体对话修改'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={() => {
                      void (async () => {
                        if (dirty && !(await save())) return;
                        onGoCheck();
                      })();
                    }}
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    保存并送查重
                  </Button>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {chars} 字{draftAt ? ` · 更新于 ${draftAt.slice(0, 16).replace('T', ' ')}` : ''}
                    {savedAt ? ` · 已保存 ${savedAt.slice(11, 16)}` : ''}
                  </span>
                  {msg && <span className="text-[11px] text-primary">{msg}</span>}
                </div>
              </>
            )}
          </div>
        </Card>
      </div>

      {/* 已屏蔽（FEATURE.bidRefsPanel / bidVersionsPanel，改回 true 即恢复） */}
      {sideOn && (
        <div className="min-w-0 space-y-3">
          {FEATURE.bidRefsPanel && <RefsPanel projectId={projectId} chapterNo="全文" chapterTitle="标书正文" onErr={(m) => setMsg(m)} />}
          {FEATURE.bidVersionsPanel && <VersionsPanel projectId={projectId} projectVersion={projectVersion} onReload={onReload} onErr={(m) => setMsg(m)} />}
        </div>
      )}
    </div>
  );
}


/* ── BID-D02 引用素材面板：章 ↔ 知识库素材，引用记录落库并同步知识库计数 ── */
type RefRow = { id: string; chapterNo?: string | null; assetId: string; assetTitle?: string | null; category?: string | null; createdAt?: string };
type KbAssetLite = { id: string; title: string; category?: string | null; summary?: string | null };

function RefsPanel({ projectId, chapterNo, chapterTitle, onErr }: { projectId: string; chapterNo: string; chapterTitle: string; onErr: (m: string) => void }) {
  const [rows, setRows] = useState<RefRow[]>([]);
  const [assets, setAssets] = useState<KbAssetLite[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r1, r2] = await Promise.all([
        fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/refs`), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { rows: [] })),
        fetch(withBasePath('/mat-api/kb/search?kind=bid_material'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : { assets: [] })),
      ]);
      setRows(r1.rows ?? []);
      setAssets(r2.assets ?? []);
    } catch {
      /* 读取失败保留现状 */
    } finally {
      setLoaded(true);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    const a = assets.find((x) => x.id === pick);
    if (!a) return;
    setBusy(true);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/refs`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assetId: a.id, chapterNo, assetTitle: a.title, category: a.category ?? null }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setPick('');
      await load();
    } catch (e) {
      onErr(`引用素材失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row: RefRow) => {
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/refs`), {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refId: row.id }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${r.status}`);
      }
      await load();
    } catch (e) {
      onErr(`取消引用失败：${(e as Error).message}`);
    }
  };

  const chapRefs = rows.filter((r) => r.chapterNo === chapterNo);
  const otherRefs = rows.filter((r) => r.chapterNo !== chapterNo);

  return (
    <Card title="引用素材" right={<span className="text-[11px] tabular-nums text-muted-foreground">已引用 {rows.length} 条</span>}>
      <div className="px-4 py-4">
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          引用记录按章落库（D02），同时回写知识库被引用次数；投标正文可按引用追溯到具体素材。
        </div>

        {/* 当前章已引用 */}
        <div className="mt-3">
          <div className="text-[11px] font-medium text-navy-900/75">第 {chapterNo} 章「{chapterTitle}」引用</div>
          {chapRefs.length === 0 ? (
            <div className="mt-1.5 text-[11px] text-muted-foreground">本章还没有引用素材。</div>
          ) : (
            <ul className="mt-1.5 space-y-1.5">
              {chapRefs.map((r) => (
                <li key={r.id} className="flex items-start gap-2 rounded-lg border border-navy-900/[0.07] px-2.5 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-medium text-navy-900" title={r.assetTitle ?? ''}>{r.assetTitle || r.assetId}</div>
                    <div className="mt-0.5 text-[10px] text-muted-foreground">{r.category || '未分类'}</div>
                  </div>
                  <button type="button" onClick={() => void remove(r)} className="flex-none text-[11px] text-muted-foreground hover:text-destructive" aria-label={`取消引用 ${r.assetTitle ?? ''}`}>
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 添加引用 */}
        <div className="mt-4 border-t border-navy-900/[0.06] pt-3">
          <div className="text-[11px] font-medium text-navy-900/75">从知识库选素材引用到本章</div>
          {assets.length === 0 ? (
            <div className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              {loaded ? '素材库还没有可引用的 bid_material 条目——不拿假素材凑数，请先到知识库入库。' : '读取素材库…'}
            </div>
          ) : (
            <>
              <select
                value={pick}
                onChange={(e) => setPick(e.target.value)}
                className="mt-2 h-8 w-full rounded-md border border-navy-900/[0.12] bg-white px-2 text-[11px] text-navy-900/80"
                aria-label="选择要引用的知识库素材"
              >
                <option value="">选择素材（{assets.length} 份可用）</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}{a.category ? ` · ${a.category}` : ''}
                  </option>
                ))}
              </select>
              <Button variant="outline" size="sm" className="mt-2 w-full" disabled={!pick || busy} onClick={() => void add()}>
                {busy ? '引用中…' : `引用到第 ${chapterNo} 章`}
              </Button>
            </>
          )}
        </div>

        {/* 其它章引用 */}
        {otherRefs.length > 0 && (
          <div className="mt-4 border-t border-navy-900/[0.06] pt-3">
            <div className="text-[11px] font-medium text-navy-900/75">其他章引用（{otherRefs.length}）</div>
            <ul className="mt-1.5 space-y-1">
              {otherRefs.map((r) => (
                <li key={r.id} className="flex items-center gap-2 text-[11px] text-navy-900/70">
                  <span className="flex-none rounded bg-navy-900/[0.05] px-1.5 py-0.5 text-[10px]">第 {r.chapterNo || '—'} 章</span>
                  <span className="min-w-0 flex-1 truncate" title={r.assetTitle ?? ''}>{r.assetTitle || r.assetId}</span>
                  <button type="button" onClick={() => void remove(r)} className="flex-none text-[10px] text-muted-foreground hover:text-destructive">移除</button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-4 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-muted-foreground">
          素材来源在平台知识库模块，不在本页重复建一份。
        </div>
      </div>
    </Card>
  );
}

/* ── BID-D05 版本区：保存快照 / 列表 / 回滚（乐观锁冲突提示）────────── */
type VerRow = { id: string; versionNo: number; label: string; createdAt: string; createdBy?: string };

function VersionsPanel({ projectId, projectVersion, onReload, onErr }: { projectId: string; projectVersion: number; onReload: () => void; onErr: (m: string) => void }) {
  const [rows, setRows] = useState<VerRow[]>([]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/versions`), { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        setRows(j.rows ?? []);
      }
    } catch {
      /* 保留现状 */
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/versions`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: label.trim() || undefined }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setLabel('');
      await load();
      onReload();
    } catch (e) {
      onErr(`保存版本失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const rollback = async (v: VerRow) => {
    setBusy(true);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(v.id)}/rollback`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version: projectVersion }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409) {
        onErr(j.error || '版本冲突：项目已被他人修改，已刷新为最新版本，请确认后再回滚');
        onReload();
        return;
      }
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      await load();
      onReload();
    } catch (e) {
      onErr(`回滚失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="版本" right={<span className="text-[11px] tabular-nums text-muted-foreground">{rows.length} 个快照</span>}>
      <div className="px-4 py-4">
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          保存当前章节进度/骨架/引用快照，可回滚到任一版本（回滚同样受乐观锁保护）。
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="版本备注，如：初稿" className="h-8 flex-1 text-[11px]" aria-label="版本备注" />
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void save()}>
            {busy ? '处理中…' : '保存版本'}
          </Button>
        </div>
        {rows.length === 0 ? (
          <div className="mt-3 text-[11px] text-muted-foreground">还没有版本快照。</div>
        ) : (
          <ul className="mt-3 space-y-1.5">
            {rows.map((v) => (
              <li key={v.id} className="flex items-center gap-2 rounded-lg border border-navy-900/[0.07] px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-medium text-navy-900">v{v.versionNo} · {v.label}</div>
                  <div className="mt-0.5 text-[10px] tabular-nums text-muted-foreground">{(v.createdAt || '').slice(0, 16).replace('T', ' ')}</div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void rollback(v)}
                  className="flex-none text-[11px] font-medium text-primary hover:underline disabled:opacity-40"
                >
                  回滚到此版
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/* ── Tab 4 查重质检 ──────────────────────────────────────────────────── */
const QC_ITEMS = [
  { group: '形式性', items: ['投标函是否签字盖章', '法人/授权人身份证明齐全', '投标保证金凭证', '文件密封与份数符合要求'] },
  { group: '资格性', items: ['资质证书在有效期内', '业绩合同满足数量与金额门槛', '无重大违法记录声明', '联合体协议（如适用）'] },
  { group: '响应性', items: ['技术参数逐条响应、无负偏离', '交付周期满足要求', '报价合计与分项一致', '大写金额与小写一致'] },
  { group: '格式与暗标', items: ['暗标段落无公司标识/页眉页脚', '字体字号行距符合格式要求', '目录页码与正文一致', '图片无本单位水印'] },
];

function CheckTab({
  projectId,
  draftText,
  status,
  doneChecks,
  onDoneChecks,
  onSubmit,
  onGoDraft,
  onError,
}: {
  projectId: string;
  /** 本项目已生成的标书正文（整篇）：自动带进待查框 */
  draftText: string | null;
  status: ProjectStatus;
  doneChecks: string[];
  onDoneChecks: (d: string[]) => void;
  onSubmit: () => void;
  onGoDraft: () => void;
  /** 拦截提示（过期证照等）要显示在页面层，所以由父组件给 setter */
  onError: (msg: string) => void;
}) {
  const TOTAL = QC_ITEMS.reduce((n, g) => n + g.items.length, 0);
  const n = doneChecks.length;
  const allPass = n >= TOTAL;
  const toggle = (it: string) => onDoneChecks(doneChecks.includes(it) ? doneChecks.filter((x) => x !== it) : [...doneChecks, it]);

  /* ── BID-C01~C04 确定性查重 + EX-05 改写降重 ─────────────────────── */
  type DupPara = { idx: number; text: string; sim: number; semantic?: number; risk: string; matched?: string | { id?: string; title?: string } | null; note?: string };
  type DupResult = {
    overall: number;
    riskLevel: string;
    highCount: number;
    midCount: number;
    lowCount: number;
    dims: { text: number; semantic: number; table: number | null; image: number | null };
    dimNotes?: Record<string, string>;
    paragraphs: DupPara[];
    stripped?: { paragraphs: number; chars: number };
    corpusSize?: number;
    blocked?: boolean;
    blockedReason?: string | null;
  };
  const [dupText, setDupText] = useState('');
  /* 标书生成页「保存并送查重」过来时自动带入已生成的正文；用户手动改过就不覆盖 */
  useEffect(() => {
    if (draftText && draftText.trim().length >= 30) setDupText((prev) => (prev.trim() ? prev : draftText));
  }, [draftText]);
  const [dup, setDup] = useState<DupResult | null>(null);
  const [dupBusy, setDupBusy] = useState(false);
  const [dupErr, setDupErr] = useState<string | null>(null);
  const [dupState, setDupState] = useState<{ blocked: boolean; rewriteAttempts: number }>({ blocked: false, rewriteAttempts: 0 });
  const [rewBusy, setRewBusy] = useState<number | null>(null);
  const [rewOut, setRewOut] = useState<Record<number, { rewritten: string; message: string; stillHigh: boolean; blocked: boolean; simBefore: number; simAfter: number; attempts: number }>>({});

  /* ── 同一项目只能投一次：主校验（客户原始需求「内部查重」硬规则，与立项拦截同一口径） ── */
  type UniqInfo = {
    ok: boolean;
    projectKey?: string;
    title?: string;
    status?: string;
    createdAt?: string;
    others?: { id: string; title: string; status: string; createdAt?: string }[];
  };
  const [uniq, setUniq] = useState<UniqInfo | null>(null);
  const [uniqErr, setUniqErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUniq(null);
    setUniqErr(null);
    fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/uniqueness`), { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        if (alive) setUniq(j as UniqInfo);
      })
      .catch((e) => {
        if (alive) setUniqErr((e as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [projectId]);
  const dupProjects = uniq?.others ?? [];

  const loadDupState = useCallback(async () => {
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/dup-state`), { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        setDupState({ blocked: !!j.blocked, rewriteAttempts: Number(j.rewriteAttempts) || 0 });
      }
    } catch {
      /* 保留现状 */
    }
  }, [projectId]);

  useEffect(() => {
    void loadDupState();
  }, [loadDupState]);

  const runDup = async () => {
    setDupBusy(true);
    setDupErr(null);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/dup-check`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: dupText }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setDup(j as DupResult);
      setRewOut({});
      await loadDupState();
    } catch (e) {
      setDupErr((e as Error).message);
    } finally {
      setDupBusy(false);
    }
  };

  const rewritePara = async (p: DupPara) => {
    setRewBusy(p.idx);
    try {
      const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/dup-rewrite`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: p.text }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setRewOut((prev) => ({
        ...prev,
        [p.idx]: { rewritten: j.rewritten || '', message: j.message || '', stillHigh: !!j.stillHigh, blocked: !!j.blocked, simBefore: Number(j.simBefore) || 0, simAfter: Number(j.simAfter) || 0, attempts: Number(j.attempts) || 0 },
      }));
      setDupState({ blocked: !!j.blocked, rewriteAttempts: Number(j.attempts) || 0 });
    } catch (e) {
      onError(`改写失败：${(e as Error).message}`);
    } finally {
      setRewBusy(null);
    }
  };

  const riskBadge = (lv: string) =>
    lv === 'high'
      ? 'bg-rose-50 text-rose-700'
      : lv === 'mid'
        ? 'bg-amber-50 text-amber-700'
        : lv === 'low'
          ? 'bg-emerald-50 text-emerald-700'
          : 'bg-navy-900/[0.05] text-navy-900/60';
  const riskLabel = (lv: string) => (lv === 'high' ? '高风险' : lv === 'mid' ? '中风险' : lv === 'low' ? '低风险' : '已剔除');
  const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[1.55fr_1fr]">
      <div className="min-w-0 space-y-3">
        {/* 主校验：同一个项目只能投一次（硬规则，来自客户原始需求「内部查重」） */}
        <Card
          title="同一项目不能重复投"
          right={
            uniq ? (
              dupProjects.length === 0 ? (
                <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700">通过 · 未重复立项</span>
              ) : (
                <span className="rounded-full bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700">重复 · 同项目 {dupProjects.length} 个</span>
              )
            ) : uniqErr ? (
              <span className="rounded-full bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700">校验失败</span>
            ) : (
              <Pending text="校验中" />
            )
          }
        >
          <div className="px-4 py-4">
            {uniq ? (
              <>
                <div
                  className={cn(
                    'rounded-lg border px-4 py-3 text-xs leading-relaxed',
                    dupProjects.length === 0
                      ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
                      : 'border-rose-300 bg-rose-50 text-rose-800',
                  )}
                >
                  {dupProjects.length === 0 ? (
                    <>
                      <b className="font-semibold">校验通过：</b>库里只有当前这一个在投项目，可以正常投标。
                    </>
                  ) : (
                    <>
                      <b className="font-semibold">发现重复：</b>库里还有 {dupProjects.length} 个同一招标项目的在投项目。同一个项目不能多次投标，请只保留一个（其余请标记为已放弃或合并处理）。
                    </>
                  )}
                </div>

                {dupProjects.length > 0 && (
                  <div className="mt-3 divide-y divide-navy-900/[0.06] rounded-lg border border-rose-200">
                    {dupProjects.map((p) => (
                      <div key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                        <span className="min-w-0 flex-1 truncate font-medium text-navy-900">{p.title}</span>
                        <span className="text-[11px] text-muted-foreground">{p.id}</span>
                        <span className="text-[11px] text-muted-foreground">
                          {p.createdAt ? p.createdAt.slice(0, 10) : ''}
                        </span>
                        <button
                          type="button"
                          className="text-[11px] font-medium text-primary hover:underline"
                          onClick={() => {
                            const u = new URL(window.location.href);
                            u.searchParams.set('project', p.id);
                            u.searchParams.set('ptab', 'check');
                            window.location.href = u.toString();
                          }}
                        >
                          打开
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-3 grid grid-cols-1 gap-2 text-[11px] leading-relaxed text-muted-foreground sm:grid-cols-2">
                  <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                    <span className="text-navy-900/60">招标项目标识：</span>
                    <span className="break-all text-navy-900/80">{uniq.projectKey || '—'}</span>
                  </div>
                  <div className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                    <span className="text-navy-900/60">本项目立项时间：</span>
                    <span className="tabular-nums text-navy-900/80">{(uniq.createdAt || '').slice(0, 10) || '—'}</span>
                  </div>
                </div>
                <div className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  判定口径：去掉轮次（第二次 / 重新招标）和公告类型（变更 / 更正 / 澄清）字样后比较项目标识，不同标段视为不同项目；已放弃的项目不占位。
                  转项目 / 立项时系统已按同一口径拦截重复（409），本卡是对已立项项目的实时复核。
                </div>
              </>
            ) : uniqErr ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
                唯一性校验失败：{uniqErr}
              </div>
            ) : (
              <div className="text-xs text-muted-foreground">正在校验是否重复立项…</div>
            )}
          </div>
        </Card>

        <Card
          title="文本雷同自查（辅助）"
          right={
            <div className="flex items-center gap-2">
              {dup ? (
                <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', riskBadge(dup.riskLevel))}>{riskLabel(dup.riskLevel)}</span>
              ) : (
                <Pending text="未执行" />
              )}
              <Button size="sm" disabled={dupBusy} onClick={() => void runDup()}>
                {dupBusy ? '查重中…' : '开始查重'}
              </Button>
            </div>
          }
        >
          <div className="px-4 py-4">
            <div className="flex flex-wrap items-center gap-5">
              <div
                className={cn(
                  'flex h-24 w-24 flex-none flex-col items-center justify-center rounded-full border-[8px]',
                  dup ? (dup.riskLevel === 'high' ? 'border-rose-200' : dup.riskLevel === 'mid' ? 'border-amber-200' : 'border-emerald-200') : 'border-navy-900/[0.07]',
                )}
              >
                {dup ? (
                  <>
                    <span className="text-lg font-bold tabular-nums text-navy-900">{Math.round(dup.overall * 100)}%</span>
                    <span className="text-[10px] text-muted-foreground">总相似度</span>
                  </>
                ) : (
                  <span className="text-xs font-medium text-navy-900/40">未执行</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-relaxed text-muted-foreground">
                  {dup
                    ? `比对完成：高风险 ${dup.highCount} 段 / 中风险 ${dup.midCount} 段 / 低风险 ${dup.lowCount} 段；逐段命中见下方「逐段比对结果」。`
                    : '辅助自查：粘贴标书正文后点「开始查重」，比对本公司历史标书/知识库素材 + 在库其它投标项目正文（不比同行公开标书）；数字来自确定性文本比对（不依赖模型），可复算、可追溯跟哪份素材像。'}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {[
                    { k: '文字', v: dup?.dims.text, note: dup?.dimNotes?.text },
                    { k: '语义', v: dup?.dims.semantic, note: dup?.dimNotes?.semantic },
                    { k: '表格', v: dup?.dims.table, note: dup?.dimNotes?.table },
                    { k: '图片', v: dup?.dims.image, note: dup?.dimNotes?.image },
                  ].map((d) => (
                    <div key={d.k} className="rounded-lg border border-navy-900/[0.08] px-3 py-2.5" title={d.note || ''}>
                      <div className="text-[11px] text-muted-foreground">{d.k}</div>
                      <div className="mt-1 text-xs tabular-nums text-navy-900/80">
                        {!dup ? <span className="text-navy-900/45">待比对</span> : d.v == null ? '未比对' : pct(d.v)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* 待查正文（粘贴或留空用引用素材正文） */}
            <div className="mt-4">
              <textarea
                value={dupText}
                onChange={(e) => setDupText(e.target.value)}
                rows={4}
                placeholder="在此粘贴标书正文（每段一行，≥30 字）；已生成标书正文时自动带入；留空则用本项目已引用的素材正文比对"
                aria-label="待查重标书正文"
                className="w-full rounded-lg border border-navy-900/[0.12] bg-white px-3 py-2 text-xs leading-relaxed text-navy-900 outline-none focus:border-primary/50"
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <span className="text-[11px] text-muted-foreground">
                  口径：单段相似度 ≥70% 高风险（评标常见否决线），40–70% 中风险建议改写，＜40% 低风险属通用话术。
                </span>
              </div>
              {dupErr && <div className="mt-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">{dupErr}</div>}
              {dupState.blocked && (
                <div className="mt-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-700">
                  <b className="font-semibold">禁止定稿</b>：有高风险段落改写 {dupState.rewriteAttempts} 次后相似度仍 ≥70%（EX-05）。请人工实质重写该段或替换素材来源，再重新查重。
                </div>
              )}
            </div>
          </div>
        </Card>

        {dup && (
          <Card title="逐段比对结果" right={<span className="text-[11px] tabular-nums text-muted-foreground">{dup.paragraphs.length} 段</span>}>
            <div className="divide-y divide-navy-900/[0.05]">
              {dup.paragraphs.length === 0 && (
                <div className="px-4 py-4 text-[11px] text-muted-foreground">正文中没有 ≥12 字的段落可比对。</div>
              )}
              {dup.paragraphs.map((p) => {
                const ro = rewOut[p.idx];
                const rv = ro ? (ro.stillHigh ? 'high' : ro.simAfter >= 0.4 ? 'mid' : 'low') : p.risk;
                return (
                  <div key={p.idx} className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] tabular-nums text-muted-foreground">第 {p.idx} 段</span>
                      <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums', riskBadge(rv))}>
                        {riskLabel(rv)} · {Math.round(p.sim * 100)}%
                      </span>
                      {(() => { const mt = typeof p.matched === 'string' ? p.matched : p.matched?.title; return mt ? <span className="text-[11px] text-navy-900/60">似「{mt}」</span> : null; })()}
                      {p.note && <span className="text-[11px] text-navy-900/50">{p.note}</span>}
                      {(p.risk === 'high' || p.risk === 'mid') && (
                        <button
                          type="button"
                          disabled={rewBusy === p.idx}
                          onClick={() => void rewritePara(p)}
                          className="ml-auto flex-none text-[11px] font-medium text-primary hover:underline disabled:opacity-40"
                        >
                          {rewBusy === p.idx ? '改写中…' : '改写此段'}
                        </button>
                      )}
                    </div>
                    <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-navy-900/65">{p.text}</div>
                    {ro && (
                      <div className={cn('mt-2 rounded-lg border px-3 py-2 text-[11px] leading-relaxed', ro.blocked ? 'border-rose-300 bg-rose-50 text-rose-700' : ro.stillHigh ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800')}>
                        <div className="font-medium">{ro.message}</div>
                        <div className="mt-1 text-navy-900/70">改写后：{ro.rewritten}</div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
        )}

        {/* 已屏蔽：质检 16 项清单（FEATURE.bidQcChecklist 改回 true 即恢复） */}
        {FEATURE.bidQcChecklist && (
        <Card
          title="质检清单"
          right={
            <span className={cn('text-[11px] tabular-nums', allPass ? 'font-medium text-emerald-700' : 'text-muted-foreground')}>
              {n}/{TOTAL} 已核 · 4 组
            </span>
          }
        >
          <div className="grid grid-cols-1 divide-y divide-navy-900/[0.05] sm:grid-cols-2 sm:divide-y-0">
            {QC_ITEMS.map((g) => (
              <div key={g.group} className="px-4 py-4">
                <div className="mb-2.5 flex items-center gap-2">
                  <ClipboardCheck className="h-4 w-4 text-navy-900/45" />
                  <span className="text-[13px] font-semibold text-navy-900">{g.group}</span>
                  <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
                    {g.items.filter((i) => doneChecks.includes(i)).length}/{g.items.length}
                  </span>
                </div>
                <ul className="space-y-2">
                  {g.items.map((it) => {
                    const ok = doneChecks.includes(it);
                    return (
                      <li key={it}>
                        <button
                          type="button"
                          onClick={() => toggle(it)}
                          className="flex w-full items-start gap-2.5 text-left text-xs leading-relaxed"
                        >
                          <span
                            className={cn(
                              'mt-[3px] flex h-3.5 w-3.5 flex-none items-center justify-center rounded-[4px] border transition',
                              ok ? 'border-primary bg-primary text-white' : 'border-navy-900/20 hover:border-navy-900/40',
                            )}
                          >
                            {ok && <CheckCircle2 className="h-3 w-3" />}
                          </span>
                          <span className={cn('min-w-0', ok ? 'text-navy-900/45 line-through decoration-navy-900/20' : 'text-navy-900/75')}>
                            {it}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-navy-900/[0.06] px-4 py-3">
            {allPass ? (
              status === 'submitted' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-700">
                  <CheckCircle2 className="h-4 w-4" />
                  已标记为「已投标」
                </span>
              ) : (
                <>
                  {/* KB-07：引用过期证照禁止提交。校验在点击时做，不预先拦截——
                      没有引用证照的项目不受影响。 */}
                  <Button
                    size="sm"
                    onClick={async () => {
                      try {
                        // EX-05：改写 3 次仍超阈值禁止定稿
                        if (dupState.blocked) {
                          onError(`查重未通过：有高风险段落改写 ${dupState.rewriteAttempts} 次后相似度仍 ≥70%，按规则禁止定稿；请人工重写该段后再试。`);
                          return;
                        }
                        // INT-03：按本项目「引用的证照」实时校验（不是全库一刀切）
                        const [cr, rr] = await Promise.all([
                          fetch(withBasePath('/mat-api/kb/certificates'), { cache: 'no-store' }),
                          fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/refs`), { cache: 'no-store' }),
                        ]);
                        const cj = await cr.json();
                        const certs = (cj.rows ?? []) as { id: string; level: string; title: string }[];
                        const refRows = rr.ok ? ((await rr.json()).rows ?? []) : [];
                        const refIds = new Set((refRows as { assetId: string }[]).map((x) => x.assetId));
                        const usedCerts = certs.filter((c) => refIds.has(c.id));
                        const expired = usedCerts.filter((c) => c.level === 'expired');
                        if (expired.length > 0) {
                          onError(
                            `本项目引用的 ${expired.length} 张证照已过期（${expired.map((c) => c.title).join('、')}），按规则禁止定稿；请先续证或移除该引用。`,
                          );
                          return;
                        }
                        onSubmit();
                      } catch (e) {
                        onError(`证照校验失败：${(e as Error).message}`);
                      }
                    }}
                  >
                    全部通过，标记已投标
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                  <span className="text-[11px] text-muted-foreground">
                    提交前实时校验：本项目的引用证照 + 查重阻断状态
                  </span>
                </>
              )
            ) : (
              <>
                <span className="text-[11px] text-muted-foreground">
                  还差 {TOTAL - n} 项；逐项核过打勾，勾满自动进「已定稿」
                </span>
                {doneChecks.length === 0 && (
                  <Button variant="outline" size="sm" onClick={onGoDraft}>
                    先去标书生成
                  </Button>
                )}
              </>
            )}
            <span className="text-[11px] text-muted-foreground">
              提交前实时校验：本项目引用的证照效期 + 查重阻断状态（INT-03）
            </span>
          </div>
        </Card>
        )}
      </div>

      {/* 右侧栏（2026-12-16：查重范围按需求挪到页面右侧；窄栏单列排） */}
      <div className="min-w-0 space-y-3">
        <Card title="查重范围" right={<span className="text-[11px] text-muted-foreground">{dup ? `比对 ${dup.paragraphs.length} 段 · 素材 ${dup.corpusSize ?? 0} 份` : '待执行'}</span>}>
          <div className="px-4 py-4">
            <SectionNote icon={<ShieldAlert className="h-4 w-4" />}>
              内部查重：只比对本公司自己的东西——<b className="font-semibold">历史标书/素材库 + 在库其它投标项目正文</b>，不比同行公开标书。
              查的是文本雷同，防自家撞稿被评标判废标；另有一条硬规则：<b className="font-semibold">同一个招标项目只能投一次</b>（立项时已拦重复）。
            </SectionNote>
            <div className="grid grid-cols-1 gap-2">
              {[
                { t: '历史标书/素材库比对', d: dup ? `已比对知识库 bid_material 素材正文（字符 5-gram Jaccard）` : '与知识库历史中标标书/技术方案等素材正文逐段比对' },
                { t: '按投标项目互查', d: dup ? `比对样本共 ${dup.corpusSize ?? 0} 份，含在库其它投标项目的标书正文（不含本项目自己）` : '在库其它投标项目的标书正文一起参与比对；同一项目不能重复立项投标' },
                { t: '剔除招标文件原文', d: dup ? `已剥离招标原文 ${dup.stripped?.paragraphs ?? 0} 段 / ${dup.stripped?.chars ?? 0} 字（不计入相似度）` : '先剥离招标文件自带的标准文字，避免误判' },
                { t: '表格与图片', d: dup ? '表格按文字口径同算；图片未提供附件，未比对（不编造）' : '表格按文字口径同算；图片需附件，当前不编造图片相似度' },
              ].map((x) => (
                <div key={x.t} className="rounded-lg border border-navy-900/[0.08] px-3 py-2.5">
                  <div className="text-xs font-medium text-navy-900">{x.t}</div>
                  <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{x.d}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 rounded-lg border border-navy-900/[0.10] bg-navy-900/[0.02] px-3 py-2.5 text-[11px] leading-relaxed text-navy-900/70">
              {dup ? (
                <>
                  <b className="font-semibold">已执行确定性查重</b>：{dup.blockedReason ? dup.blockedReason : `无阻断项，风险等级 ${riskLabel(dup.riskLevel)}。`}
                  结果由字符 n-gram 与同义词归一确定性计算，可复算；不承诺与评标系统算法一致。
                </>
              ) : (
                <>
                  <b className="font-semibold">尚未执行查重。</b>
                  把标书正文粘贴到左侧「文本雷同自查」卡的文本框后点「开始查重」，
                  就能得到逐段相似度、跟哪份素材像、以及可一键改写的高风险段落。
                </>
              )}
            </div>
          </div>
        </Card>

        <Card title="分级口径">
          <div className="px-4 py-4">
            <ul className="space-y-3">
              {[
                { lv: '高风险', cls: 'bg-rose-50 text-rose-700', d: '整段雷同或参数表照抄，评标易判无效，必须改写' },
                { lv: '中风险', cls: 'bg-amber-50 text-amber-700', d: '连续句子相似，建议改写并核对是否偏离评分响应' },
                { lv: '低风险', cls: 'bg-emerald-50 text-emerald-700', d: '通用话术与标准表述，行业普遍相同，可保留' },
              ].map((x) => (
                <li key={x.lv} className="flex items-start gap-2.5">
                  <span className={cn('mt-px flex-none rounded px-2 py-0.5 text-[11px] font-semibold', x.cls)}>{x.lv}</span>
                  <span className="text-xs leading-relaxed text-muted-foreground">{x.d}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-muted-foreground">
              各地评标系统算法不公开，本系统只做前置自查，不承诺与评标结果一致。
            </div>
          </div>
        </Card>

        {/* 已屏蔽：「当前项目」小卡（原展示质检进度；随质检清单一并屏蔽） */}
      </div>
    </div>
  );
}

/* ── 项目台账：列照原型七列（项目 / 预算 / 状态 / 截止 / 得分 / 负责人 / 结果）── */
const PROJECT_STATUS_CLS: Record<ProjectStatus, string> = {
  claimed: 'bg-navy-900/[0.05] text-navy-900/70',
  drafting: 'bg-blue-50 text-blue-700',
  checking: 'bg-amber-50 text-amber-700',
  final: 'bg-emerald-50 text-emerald-700',
  submitted: 'bg-violet-50 text-violet-700',
};

const RESULT_LABEL: Record<Project['result'], string> = {
  pending: '待定标',
  won: '已中标',
  lost: '未中标',
};

/* 2026-12-16：写标书 / 查重 统一跳当前账号的标书专家对话页（带预填提示词，不自动发送）。
   入口动作：① 找到当前账号的标书专家会话 → ② 把本项目招标文件与知识库自有素材同步进会话工作区
   → ③ 跳 /chat/<folder>?ask=<提示词>（输入框预填，用户可改再发送）。
   写完由智能体调 bid.save_draft 回写项目台账并落文件（查重不再走对话，改在「查重与质检」页内执行）。 */
async function openExpertChat(
  nav: (to: string) => void,
  task: 'draft' | 'revise',
  projectId: string,
  title: string,
): Promise<void> {
  const gr = await fetch(withBasePath('/api/groups'), { cache: 'no-store' });
  if (!gr.ok) throw new Error(`读取智能体会话失败（HTTP ${gr.status}）`);
  const gj = (await gr.json().catch(() => ({}))) as { groups?: Record<string, { folder?: string; agent_profile_id?: string }> };
  const hit = Object.values(gj.groups || {}).find((g) => g && (/::staff-bid$/.test(String(g.agent_profile_id || '')) || /标书专家/.test(String((g as { name?: string }).name || ''))));
  if (!hit?.folder) throw new Error('当前账号下没有「标书专家」会话，请先用该账号在对话页与标书专家建一个会话');
  const sr = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(projectId)}/sync-workspace`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ folder: hit.folder }),
  });
  const sj = await sr.json().catch(() => ({}));
  if (!sr.ok) throw new Error(sj.error || `同步招标文件失败（HTTP ${sr.status}）`);
  const files = Array.isArray(sj.files) && sj.files.length ? sj.files.join('、') : '（尚未上传招标文件）';
  const mats = Number(sj.materials) || 0;
  const draftFile = typeof sj.draftFile === 'string' ? sj.draftFile : '';
  const prompt = task === 'draft'
    ? `请为投标项目「${title}」（项目ID：${projectId}）撰写一份完整的投标文件正文：整篇成稿，不要拆成提纲或按章节拼凑；我后续会继续提修改意见，请在同一会话里接着改。\n\n资料：本会话工作区里已放入本项目招标文件（${files}）和《投标人自有资料.md》（${mats} 份知识库自有素材）；只依据这些资料与平台已有信息，资料不足处写【待补：具体缺什么】，不得编造资质、业绩、证书编号、报价等事实。\n\n写完必须调用工具 bid.save_draft（projectId="${projectId}"，text=完整正文）把正文保存回项目台账（数据库）并落成文件；我提出修改后再调用 bid.save_draft 覆盖保存。`
    : `请对投标项目「${title}」（项目ID：${projectId}）已保存的标书正文继续修改（可多轮，在同一会话里接着改）。\n\n资料：本会话工作区里已放入本项目招标文件（${files}）、《投标人自有资料.md》（${mats} 份知识库自有素材）${draftFile ? `，以及当前已保存的标书正文《${draftFile}》（请先读取它，在其基础上改）` : '；项目台账里还没有已保存的标书正文，若工作区里也没有正文，请按现有资料整篇写一份'}；只依据这些资料与平台已有信息，资料不足处写【待补：具体缺什么】，不得编造资质、业绩、证书编号、报价等事实。\n\n我的修改意见：请把要改的内容写在这里（例如：补充/重写某一部分、调整篇幅或语气、改写高风险段落、把全文【待补】汇总成清单等）。\n\n改完必须调用工具 bid.save_draft（projectId="${projectId}"，text=完整正文）把最新正文覆盖保存回项目台账（数据库）并落成文件。`;
  nav(`/chat/${encodeURIComponent(hit.folder)}?ask=${encodeURIComponent(prompt)}`);
}

function ProjectsSection({
  projects,
  onOpen,
  onGoRadar,
  onStep,
  onResult,
  onBackToLead,
  onReconvert,
}: {
  projects: Project[];
  onOpen: (id: string, tab?: ProjectTab) => void;
  onGoRadar: () => void;
  onStep: (id: string, dir: 1 | -1) => void;
  onResult: (id: string, result: Project['result']) => void;
  /** 项目台账行末「转回商机」：项目标 abandoned、线索恢复 ok（商机雷达可重新转项目） */
  onBackToLead: (id: string) => void;
  /** 台账操作（写标书/查重）前发现项目的 lead 不在 converted：自动重新转项目，返回生效中的项目 */
  onReconvert: (p: Project) => Promise<Project | null>;
}) {
  const byStatus = (k: ProjectStatus) => projects.filter((p) => p.status === k).length;
  const ORDER: ProjectStatus[] = ['claimed', 'drafting', 'checking', 'final', 'submitted'];
  const nextOf = (k: ProjectStatus) => ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(k) + 1)];

  const navigate = useNavigate();
  const [chatBusy, setChatBusy] = useState<string | null>(null);
  const [chatErr, setChatErr] = useState<string | null>(null);
  const goExpertChat = async (task: 'draft', p: Project) => {
    const key = `${task}:${p.id}`;
    setChatBusy(key);
    setChatErr(null);
    try {
      // 项目可能已被转回商机（库里标 abandoned）：先自动重新转项目，拿到生效中的项目再跳对话
      const live = await onReconvert(p);
      const pid = live?.id || p.id;
      await openExpertChat(navigate, task, pid, p.scored.lead.title);
    } catch (e) {
      setChatErr((e as Error).message);
    } finally {
      setChatBusy(null);
    }
  };
  /* BID-P03：AI 预估得分（解析评分项 × 引用素材覆盖度，接口算好带依据） */
  const [forecasts, setForecasts] = useState<Record<string, { parseDone: boolean; totalWeight: number; estimated: number; items: number }>>({});
  const idsKey = projects.map((p) => p.id).join(',');
  useEffect(() => {
    let alive = true;
    const ids = idsKey ? idsKey.split(',') : [];
    (async () => {
      const next: Record<string, { parseDone: boolean; totalWeight: number; estimated: number; items: number }> = {};
      for (const id of ids.slice(0, 30)) {
        try {
          const r = await fetch(withBasePath(`/hj-api/projects/${encodeURIComponent(id)}/score-forecast`), { cache: 'no-store' });
          if (!r.ok) continue;
          const j = await r.json();
          next[id] = { parseDone: !!j.parseDone, totalWeight: Number(j.totalWeight) || 0, estimated: Number(j.estimated) || 0, items: (j.items ?? []).length };
        } catch {
          /* 单个项目失败不影响其它行 */
        }
      }
      if (alive) setForecasts(next);
    })();
    return () => {
      alive = false;
    };
  }, [idsKey]);

  return (
    <div>
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {(['claimed', 'drafting', 'checking', 'final', 'submitted'] as ProjectStatus[]).map((k) => (
          <div key={k} className="rounded-xl border border-navy-900/[0.08] bg-white p-4 shadow-sm">
            <div className="text-[11px] font-medium text-muted-foreground">{PROJECT_STATUS_LABEL[k]}</div>
            <div className="mt-2 text-[26px] font-bold leading-none tabular-nums text-navy-900">{byStatus(k)}</div>
          </div>
        ))}
      </div>

      {chatErr && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] leading-relaxed text-destructive">
          跳转智能体对话失败：{chatErr}
        </div>
      )}

      <Card
        title="投标项目台账"
        right={
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">{projects.length} 个在投项目</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                window.location.href = withBasePath('/hj-api/projects-export.csv');
              }}
            >
              <Download className="h-3.5 w-3.5" />
              导出台账 CSV
            </Button>
          </div>
        }
      >
        <Table heads={['项目', '预算', '状态', '截止', 'AI 匹配 / 100', '负责人', '结果', '']}>

          {projects.map((p) => {
            const l = p.scored.lead;
            return (
              <tr key={p.id} className="hover:bg-[#FAF8F4]">
                <td className="max-w-[360px] px-4 py-2.5">
                  <div className="line-clamp-2 text-[13px] font-semibold leading-snug text-navy-900" title={l.title}>{l.title}</div>
                  <div className="mt-1 truncate text-[11px] text-muted-foreground">
                    {l.purchaser ?? '—'} · {l.region ?? '—'} · {p.org}
                  </div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-navy-900/80">{money(l.budgetYuan)}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className={cn('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium', PROJECT_STATUS_CLS[p.status])}>
                      {PROJECT_STATUS_LABEL[p.status]}
                    </span>
                    {/* 行内推进：不走自动判定的情况（线下编标、外部查重）留手动出口 */}
                    {p.status !== 'submitted' && (
                      <button
                        type="button"
                        onClick={() => onStep(p.id, 1)}
                        title={`推进到「${PROJECT_STATUS_LABEL[nextOf(p.status)]}」`}
                        className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-primary hover:underline"
                      >
                        <ChevronRight className="h-3 w-3" />
                        {PROJECT_STATUS_LABEL[nextOf(p.status)]}
                      </button>
                    )}
                  </div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-navy-900/80">
                  {l.deadline ? shortDate(l.deadline) : '未披露'}
                  <div className="mt-0.5 text-[11px] text-muted-foreground">{l.deadline ? leftText(l.daysLeft) : '需查招标文件'}</div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <span className={cn('inline-flex h-8 min-w-[40px] items-center justify-center rounded-lg px-2 text-xs font-bold tabular-nums', BAND_META[p.scored.band].cls)}>
                    {p.scored.score}
                  </span>
                  {(() => {
                    const f = forecasts[p.id];
                    if (!f) return <div className="mt-1 text-[10px] text-muted-foreground">预估读取中…</div>;
                    return f.parseDone && f.totalWeight > 0 ? (
                      <div className="mt-1 text-[10px] tabular-nums text-muted-foreground" title="按解析出的评分项权重 × 引用素材覆盖度估算">
                        预估 {f.estimated}/{f.totalWeight} 分
                      </div>
                    ) : (
                      <div className="mt-1 text-[10px] text-muted-foreground" title="需先在招标解析中解析出评分表">预估待解析</div>
                    );
                  })()}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-navy-900/75">{p.owner}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  {p.status === 'submitted' ? (
                    <select
                      value={p.result}
                      onChange={(e) => onResult(p.id, e.target.value as Project['result'])}
                      className="h-7 rounded-md border border-navy-900/[0.12] bg-white px-1.5 text-[11px] text-navy-900/80"
                      aria-label="投标结果"
                    >
                      <option value="pending">待定标</option>
                      <option value="won">已中标</option>
                      <option value="lost">未中标</option>
                    </select>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">{RESULT_LABEL[p.result]}</span>
                  )}
                  {p.result !== 'pending' && (
                    <div className="mt-1 text-[10px] text-muted-foreground">
                      {p.resultSource === 'auto' ? '自动回采（人工改动优先）' : p.resultSource === 'manual' ? '人工录入' : ''}
                    </div>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                  <div className="flex items-center justify-end gap-2.5">
                    {(() => {
                      const hasDraft = !!(p.draftText && p.draftText.trim().length);
                      return hasDraft ? (
                        <button
                          type="button"
                          onClick={() => onOpen(p.id, 'draft')}
                          title="打开项目页查看已保存的标书正文（可编辑、导出 Word、跟智能体对话修改）"
                          className="text-xs font-medium text-primary hover:underline"
                        >
                          查看标书
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={chatBusy != null}
                          onClick={() => void goExpertChat('draft', p)}
                          title="带着提示词跳到标书专家对话页写标书（整篇，可多轮修改；写完由智能体保存回项目台账并落文件）"
                          className="text-xs font-medium text-primary hover:underline disabled:opacity-50"
                        >
                          {chatBusy === `draft:${p.id}` ? '跳转中…' : '写标书'}
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => onOpen(p.id, 'check')}
                      title="打开「查重与质检」页：页内点「开始查重」得出结果（不再跳转智能体对话）"
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      查重
                    </button>
                    {p.status !== 'submitted' ? (
                      <button
                        type="button"
                        onClick={() => onBackToLead(p.id)}
                        title="转回商机：项目标记为已放弃、商机恢复可投，可在商机雷达重新转项目"
                        className="text-xs font-medium text-navy-900/50 hover:text-primary hover:underline"
                      >
                        转回商机
                      </button>
                    ) : (
                      <span className="text-xs text-navy-900/25" title="已投标的项目不能转回商机">转回商机</span>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpen(p.id)}
                      className="inline-flex items-center gap-0.5 text-xs font-medium text-navy-900/60 hover:text-primary hover:underline"
                    >
                      进入解析
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
          {projects.length === 0 && (
            <tr>
              <td colSpan={8} className="px-4 py-16 text-center">
                <div className="text-xs text-muted-foreground">还没有在投项目。项目只能从商机转进来——</div>
                <Button variant="outline" size="sm" className="mt-4" onClick={onGoRadar}>
                  去商机雷达挑一条
                </Button>
              </td>
            </tr>
          )}
        </Table>
        <div className="border-t border-navy-900/[0.06] px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
          <b className="font-medium text-navy-900/75">AI 匹配 / 100</b> 是立项快照分（行业 / 区域 / 预算 / 资质命中，可追溯到具体规则）；
          其下 <b className="font-medium text-navy-900/75">预估得分</b> = 解析出的评分项权重 × 已引用素材覆盖度（只统计有依据的项，未解析显示「待解析」，不拿匹配分冒充）。
          结果列支持<b className="font-medium text-navy-900/75">自动回采</b>（自动写入不覆盖人工改动），标记「已中标」后标书自动归档进知识库「历史中标标书」并可被后续项目引用。
        </div>
      </Card>
    </div>
  );
}
