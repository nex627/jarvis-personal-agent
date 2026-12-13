// 核算项目（海江演示，2026-12-10 v1）
//
// 与「标书线索」同壳同密度：ModulePageShell / KpiGrid / Card / Table 全部来自 ./ModuleUI，
// 交互组件来自 components/ui（Tabs / Sheet / DropdownMenu / Button），视觉零新造。
//
// ★ 信息结构照抄 LeadsPage v4 的两层结构（老牛「太乱」的教训不重踩）：
//   页头 + 内容（KPI → 筛选行 → 一张表）。解释性文字全收进脚注与抽屉。
//
// ★ 四档置信度（客户 2026-12-10 认可的推荐档位，详见需求文档 §2.5.1）：
//   clean_list 清单 ±10% 绿 / drawing 图纸 ±20% 琥珀 / old_drawing 老厂图纸 ±30% 深琥珀 /
//   count_only 照片只数数量 灰。低档行整行浅灰底 —— 防止有人拿"仅数量"去报价。
//
// ★ 场景两类（客户原话"收购业务就是 2"）：bid 卖设备（算成本）/ acquisition 收购（估含量）。
//   不是两套系统，一套含量模型两个方向。
//
// 数据：先用静态 JSON（web/public/materials-data.json），核心数字来自 9206 material
// 工具实测输出（pdc-bom.json 真实清单），不是拍脑袋造的。后续接 materials.db 时结构不变。
import { useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  ChevronRight,
  FileText,
  FileWarning,
  History,
  MoreHorizontal,
  Ruler,
  Search,
  ShieldCheck,
  Sigma,
  Pencil,
} from 'lucide-react';

import { withBasePath } from '@/utils/url';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, KpiGrid, ModulePageShell, Table, Tag } from './ModuleUI';
import type { ImportedBid } from './bidTransfer';
import NewProjectDialog, { type NewProjectInput } from './NewProjectDialog';
import DrawerUploadZone, { type UploadOutcome } from './DrawerUploadZone';

/* ── 数据类型（对应 materials-data.json）─────────────────────────────── */
type ConfKey = 'clean_list' | 'drawing' | 'old_drawing' | 'count_only';

type CopperItem = { spec: string; meters: number; kg: number; basis: string };

type DeviceRow = {
  id: string;
  name: string;
  size: string;
  qty: number;
  copper: CopperItem[];
  steelKg: number;
  steelBasis: string;
};

type VersionRow = {
  v: string;
  label: string;
  receivedAt: string;
  deviceCount: number;
  copperKg: number;
  steelKg: number;
  costYuan: number;
  diff?: string;
};

type MatProject = {
  id: string;
  name: string;
  customer: string;
  scene: 'bid' | 'acquisition';
  source: string;
  status: 'estimating' | 'pending_review' | 'reviewed';
  updatedAt: string;
  confidence: ConfKey;
  deviceCount: number;
  deviceMismatch: { drawing: number; photo: number } | null;
  copperKg: number | null;
  steelKg: number | null;
  costYuan: number | null;
  costBreakdown?: { material: number; component: number; labor: number };
  note: string;
  caveat: string | null;
  range?: { low: number; high: number };
  reviewedBy?: string;
  reviewedAt?: string;
  /** P4：从中标的标书线索带过来（演示版 = bid_<projectKey>） */
  bidProjectKey?: string;
  /** 图纸来源项目的资料清单（点开原文的演示铁律）：文件名/图号/版本/收到日期/查看链接 */
  drawings?: { name: string; drawingNo: string; version: string; receivedAt: string; url: string }[];
  versions: VersionRow[];
  devices: DeviceRow[];
};

type PriceTable = {
  version: string;
  updatedAt: string;
  disclaimer: string;
  materials: { name: string; price: string; basis: string }[];
  labor: { name: string; price: string; basis: string }[];
};

type Payload = {
  generatedAt: string;
  note: string;
  priceTable: PriceTable;
  stats: { pendingReview: number; active: number; reviewedAmount: number; avgConfidence: number };
  projects: MatProject[];
};

/* ── 置信度四档 ──────────────────────────────────────────────────────── */
const CONF: Record<ConfKey, { label: string; short: string; cls: string; rowCls?: string }> = {
  clean_list: { label: '≤10%（清单明确）', short: '≤10%', cls: 'bg-emerald-50 text-emerald-700' },
  drawing: { label: '≤20%（图纸推算）', short: '≤20%', cls: 'bg-amber-50 text-amber-700' },
  old_drawing: { label: '±30% 待现场核（老厂图纸）', short: '±30%', cls: 'bg-orange-100 text-orange-800' },
  count_only: { label: '仅数量（照片拍不到含量）', short: '仅数量', cls: 'bg-navy-900/[0.06] text-navy-900/60' },
};

/* 低置信度行整行浅灰底：防止有人拿"仅数量"的行去报价。 */
const CONF_ROW_DIM: Partial<Record<ConfKey, string>> = {
  old_drawing: 'bg-navy-900/[0.015]',
  count_only: 'bg-navy-900/[0.03]',
};

const STATUS: Record<MatProject['status'], string> = {
  estimating: 'AI 出数',
  pending_review: '待复核',
  reviewed: '已复核',
};

/* ── 系数库（§5.1 经验固化：经验是库里的一行记录，不在人脑里）───────────── */
type CoefRow = {
  value: number;
  source: string;      // 国标 / 厂内经验 / 同类项目
  setBy: string;       // 谁定的
  setAt: string;       // 何时定的
};

type CoefEdit = {
  coefKey: string;
  coefLabel: string;
  from: number;
  to: number;
  by: string;
  at: string;
  projectId: string;
};

/* 演示版三个系数（设计文档 §5.1：第一版只做三个，不贪多）。
   默认值 = 数据里算式实际用的值；改了之后只影响"逐项算式"的重算显示。 */
const DEFAULT_COEFS: Record<string, CoefRow> = {
  copper_loss: { value: 1.0, source: '厂内经验', setBy: '张工', setAt: '2024-08' },
  steel_thick: { value: 2.0, source: '国标 GB/T 5585.1 柜体板厚', setBy: '系统', setAt: '2024-08' },
  labor_per_unit: { value: 320, source: '价表 2026-12-demo（装配调试含二次接线）', setBy: '系统', setAt: '2026-12-09' },
};

const COEF_LABEL: Record<string, string> = {
  copper_loss: '铜排下料损耗系数',
  steel_thick: '钢板厚度（mm）',
  labor_per_unit: '装配工时单价（元/台）',
};

const COEF_CLS = 'text-bronze-600 underline decoration-dotted underline-offset-2 hover:text-bronze-700';

/** 演示会话内的修改记录（谁/何时/从多少改到多少）。刷新保留（localStorage）。 */
const loadCoefEdits = (): CoefEdit[] => {
  try {
    return JSON.parse(localStorage.getItem('mat-coef-edits') || '[]') as CoefEdit[];
  } catch {
    return [];
  }
};

/** 演示版项目级状态覆盖（复核/回退），刷新保留。 */
const loadStatusOv = (): Record<string, { status: MatProject['status']; by?: string; at?: string }> => {
  try {
    return JSON.parse(localStorage.getItem('mat-status-ov') || '{}');
  } catch {
    return {};
  }
};

/** 标书转来的项目（P4 §七）：从 localStorage 读，接 materials.db 时换成 fetch。 */
const loadFromBids = (): ImportedBid[] => {
  try {
    return JSON.parse(localStorage.getItem('mat-from-bids') || '[]') as ImportedBid[];
  } catch {
    return [];
  }
};

const wan = (v: number | null): string => {
  if (v == null) return '—';
  return `${(v / 10000).toFixed(2)} 万`;
};

export default function MaterialsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'lowconf' | 'mismatch' | 'reviewed'>('all');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [priceOpen, setPriceOpen] = useState(false);
  /** 抽屉里正在看的版本（默认最新一版） */
  const [verIdx, setVerIdx] = useState(0);
  /** 估算表预览弹窗（P3 水印导出） */
  const [exportProject, setExportProject] = useState<MatProject | null>(null);
  /** 演示版系数库状态 + 修改记录（§5.1） */
  const [coefs, setCoefs] = useState<Record<string, CoefRow>>(() => ({ ...DEFAULT_COEFS }));
  const [coefEdits, setCoefEdits] = useState<CoefEdit[]>(() => loadCoefEdits());
  /** 演示版状态机覆盖（复核/退回），刷新保留 */
  const [statusOv, setStatusOv] = useState(() => loadStatusOv());
  /** 标书转来的项目（P4）。storage 事件监听：在标书页点「转入核算」，回到本页即时出现。 */
  const [fromBids, setFromBids] = useState<ImportedBid[]>(() => loadFromBids());
  /** 新增核算向导（方案 A：两步 Dialog，资料归属由项目锚定） */
  const [newOpen, setNewOpen] = useState(false);
  /** 会话内手动创建的项目（演示版不持久化；接 materials.db 后是真 INSERT） */
  const [manualProjects, setManualProjects] = useState<MatProject[]>([]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'mat-from-bids' || e.key === null) setFromBids(loadFromBids());
    };
    window.addEventListener('storage', onStorage);
    // 同页签内 storage 事件不触发（两个模块是两个路由页，一般跨页；轮询兜底同页场景）
    const t = window.setInterval(() => setFromBids((cur) => {
      const next = loadFromBids();
      return next.length === cur.length ? cur : next;
    }), 2000);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.clearInterval(t);
    };
  }, []);

  useEffect(() => {
    fetch(withBasePath('/materials-data.json'), { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<Payload>;
      })
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  /* 状态覆盖合入项目列表（不污染原始数据；演示版刷新保留在 localStorage）。
     注意字段映射：覆盖里存 by/at，项目字段是 reviewedBy/reviewedAt。
     P4：标书转来的项目（mat-from-bids）追加进台账，带 bidProjectKey 来源与「源：投标」标记。 */
  const projects = useMemo(() => {
    const L = data?.projects ?? [];
    const base = L.map((x) => {
      const ov = statusOv[x.id];
      if (!ov) return x;
      return { ...x, status: ov.status, reviewedBy: ov.by, reviewedAt: ov.at };
    });
    // 会话内手动新建的（向导创建）
    const withManual = [...base, ...manualProjects];
    const existIds = new Set(withManual.map((x) => x.id));
    const bidRows: MatProject[] = fromBids
      .filter((b) => !existIds.has(b.id))
      .map((b) => ({
        id: b.id,
        name: b.name,
        customer: b.customer,
        scene: 'bid' as const,
        source: '清单',
        status: 'estimating' as const,
        updatedAt: b.importedAt,
        confidence: 'clean_list' as const,
        deviceCount: 0,
        deviceMismatch: null,
        copperKg: null,
        steelKg: null,
        costYuan: null,
        note: `从标书线索转入（${b.bidderOrg}）。待资料（配置清单/图纸）到位后 AI 出数。`,
        caveat: null,
        versions: [],
        devices: [],
        bidProjectKey: b.bidProjectKey,
      }));
    return [...withManual, ...bidRows];
  }, [data, statusOv, fromBids, manualProjects]);

  /** 向导回调：只建项目行（单步）。资料在抽屉里传（22:05 老牛：新建和上传不该分两个页面）。 */
  const handleCreateProject = (input: NewProjectInput) => {
    const p2 = (n: number) => String(n).padStart(2, '0');
    const d = new Date();
    const id = `mat_manual_${Date.now().toString(36)}`;
    const np: MatProject = {
      id,
      name: input.name,
      customer: input.customer || '（手动新建）',
      scene: input.scene,
      source: '待传',
      status: 'estimating',
      updatedAt: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`,
      confidence: 'clean_list',
      deviceCount: 0,
      deviceMismatch: null,
      copperKg: null,
      steelKg: null,
      costYuan: null,
      note: '项目已建。在下方「上传资料」区传清单/照片/图纸，AI 按资料形态自动选档核算。',
      caveat: null,
      versions: [],
      devices: [],
    };
    setManualProjects((arr) => [...arr, np]);
    setOpenId(id); // 打开抽屉，引导用户在抽屉里传资料
  };

  /** 抽屉上传回调：把 AI 出数/照片口径回填到项目行（22:05 流程改动） */
  const handleUploadOutcome = (projectId: string, o: UploadOutcome) => {
    const p2 = (n: number) => String(n).padStart(2, '0');
    const d = new Date();
    const at = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
    setManualProjects((arr) =>
      arr.map((x) => {
        if (x.id !== projectId) return x;
        if (o.kind === 'estimate') {
          return {
            ...x,
            source: '清单',
            status: 'pending_review' as const,
            updatedAt: at,
            confidence: 'clean_list' as const,
            deviceCount: o.est.bom.deviceCount,
            copperKg: o.est.weight.copperKg,
            steelKg: o.est.weight.steelKgEstimate,
            costYuan: o.est.cost.total ?? null,
            costBreakdown: o.est.cost.breakdown as MatProject['costBreakdown'],
            note: `抽屉上传 · 清单全链核算（extract_bom → calc_weight → cost_estimate，${o.est.bom.deviceCount} 台）`,
            caveat: o.est.weight.caveat ?? null,
          };
        }
        if (o.kind === 'photo') {
          return {
            ...x,
            source: '照片',
            status: 'estimating' as const,
            updatedAt: at,
            confidence: 'count_only' as const,
            note: o.note,
          };
        }
        return { ...x, updatedAt: at, note: o.note };
      }),
    );
  };

  /* KPI 从项目实时聚合，复核/退回后数字跟着变 —— 状态机是活的，不是摆设 */
  const stats = useMemo(() => {
    const L = projects;
    const reviewed = L.filter((x) => x.status === 'reviewed');
    return {
      pendingReview: L.filter((x) => x.status === 'pending_review').length,
      active: L.filter((x) => x.status !== 'reviewed').length,
      reviewedAmount: reviewed.reduce((s, x) => s + (x.costYuan ?? 0), 0),
      avgConfidence: data?.stats.avgConfidence ?? 0,
    };
  }, [projects, data]);

  const open = useMemo(() => projects.find((p) => p.id === openId) ?? null, [projects, openId]);
  useEffect(() => {
    // 打开新项目时版本重置到最新一版；没版本的项目用不到这个值
    setVerIdx(0);
  }, [openId]);

  const counts = useMemo(() => {
    const L = projects;
    return {
      all: L.length,
      pending: L.filter((x) => x.status === 'pending_review').length,
      lowconf: L.filter((x) => x.confidence === 'count_only' || x.confidence === 'old_drawing').length,
      mismatch: L.filter((x) => x.deviceMismatch).length,
      reviewed: L.filter((x) => x.status === 'reviewed').length,
    };
  }, [projects]);

  const list = useMemo(() => {
    let L = projects;
    if (filter === 'pending') L = L.filter((x) => x.status === 'pending_review');
    if (filter === 'lowconf') L = L.filter((x) => x.confidence === 'count_only' || x.confidence === 'old_drawing');
    if (filter === 'mismatch') L = L.filter((x) => !!x.deviceMismatch);
    if (filter === 'reviewed') L = L.filter((x) => x.status === 'reviewed');
    const q = query.trim().toLowerCase();
    if (q) L = L.filter((x) => [x.name, x.customer, x.source].join(' ').toLowerCase().includes(q));
    return [...L].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }, [projects, filter, query]);

  return (
    <ModulePageShell
      large
      title="核算项目"
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setPriceOpen(true)}>
            <Ruler className="mr-1 h-3.5 w-3.5" />
            价格表
          </Button>
          <Button size="sm" onClick={() => setNewOpen(true)}>
            <Sigma className="mr-1 h-3.5 w-3.5" />
            新增核算
          </Button>
        </div>
      }
    >
      {error && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          读取 materials-data.json 失败：{error}
        </div>
      )}

      <KpiGrid
        large
        items={[
          {
            label: '待复核',
            value: data ? String(stats.pendingReview) : '–',
            meta: '等着人签字',
            icon: <FileWarning className="h-3.5 w-3.5" />,
            tone: 'amber',
          },
          {
            label: '在估项目',
            value: data ? String(stats.active) : '–',
            meta: '含未完成资料',
            icon: <Calculator className="h-3.5 w-3.5" />,
            tone: 'blue',
          },
          {
            label: '已复核金额',
            value: data ? wan(stats.reviewedAmount) : '–',
            meta: '可对外报价',
            icon: <ShieldCheck className="h-3.5 w-3.5" />,
            tone: 'green',
          },
          {
            label: '平均置信度',
            value: data ? `≤${Math.round(stats.avgConfidence * 100)}%` : '–',
            meta: '按项目加权 · 四档口径',
            icon: <Sigma className="h-3.5 w-3.5" />,
            tone: 'purple',
          },
        ]}
      />

      {/* 筛选一行完成，不新起第二排（"太乱"教训） */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
          <TabsList>
            {(
              [
                { key: 'all', label: '全部' },
                { key: 'pending', label: '待复核' },
                { key: 'lowconf', label: '低置信度' },
                { key: 'mismatch', label: '图纸与现场不符' },
                { key: 'reviewed', label: '已复核' },
              ] as const
            ).map((f) => (
              // padding 放宽在 globals.css .mat-lg 里按 [data-slot="tabs-trigger"] 统一做
              <TabsTrigger key={f.key} value={f.key} className="text-xs">
                {f.label}
                <span className="ml-1.5 text-[11px] tabular-nums opacity-70">{data ? counts[f.key] : '–'}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="relative ml-auto">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜项目、客户、来源"
            className="h-8 w-[220px] pl-8 text-xs"
          />
        </div>
      </div>

      <Card title="核算台账">
        <Table heads={['项目 / 客户', '来源', '版本', '设备', '铜 / 钢', '估算成本', '置信度', '']}>
          {list.map((x) => {
            const conf = CONF[x.confidence];
            const latestVer = x.versions.length ? x.versions[x.versions.length - 1] : null;
            return (
              <tr key={x.id} className={cn('hover:bg-[#FAF8F4]', CONF_ROW_DIM[x.confidence])}>
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => setOpenId(x.id)}
                    className="line-clamp-2 text-left text-[13px] font-semibold text-navy-900 hover:underline"
                  >
                    {x.name}
                  </button>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate">{x.customer}</span>
                    {x.scene === 'acquisition' && (
                      <span className="flex-none rounded-full bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700">
                        收购粗筛
                      </span>
                    )}
                    {/* P4：从标书线索转来的行 —— 两个模块是一条业务走到底的证据 */}
                    {x.bidProjectKey && (
                      <span
                        className="flex-none rounded-full bg-primary/[0.10] px-1.5 py-0.5 text-[10px] font-medium text-primary"
                        title={`来自标书线索 ${x.bidProjectKey}`}
                      >
                        源：投标
                      </span>
                    )}
                  </div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <Tag text={x.source} />
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{latestVer ? latestVer.v : '—'}</td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {x.deviceMismatch ? (
                    <span className="font-semibold text-amber-700" title={`图纸 ${x.deviceMismatch.drawing} 台，现场照片 ${x.deviceMismatch.photo} 台`}>
                      {x.deviceMismatch.drawing} / {x.deviceMismatch.photo}
                    </span>
                  ) : (
                    `${x.deviceCount} 台`
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {x.copperKg == null ? '—' : `${x.copperKg.toFixed(1)} / ${x.steelKg == null ? '—' : x.steelKg.toFixed(1)} kg`}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {x.costYuan == null ? (
                    <span className="text-muted-foreground">{x.range ? `${wan(x.range.low)}–${wan(x.range.high)}` : '—'}</span>
                  ) : (
                    wan(x.costYuan)
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <span className={cn('inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium', conf.cls)}>
                    {conf.short}
                  </span>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                  <span
                    className={cn(
                      'mr-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
                      x.status === 'reviewed'
                        ? 'bg-emerald-50 text-emerald-700'
                        : x.status === 'pending_review'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-blue-50 text-blue-600',
                    )}
                  >
                    {STATUS[x.status]}
                  </span>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`${x.name}的操作`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setOpenId(x.id)}>打开核算</DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => setExportProject(x)}
                        disabled={x.costYuan == null}
                      >
                        出估算表（未复核带水印）
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => void navigator.clipboard?.writeText(JSON.stringify({ name: x.name, copperKg: x.copperKg, steelKg: x.steelKg, costYuan: x.costYuan }, null, 2))}
                      >
                        复制数据
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            );
          })}
        </Table>

        {!list.length && (
          <div className="px-4 py-11 text-center text-xs text-muted-foreground">
            <b className="mb-1 block text-[13px] text-foreground">{data ? '没有符合条件的项目' : '正在读取数据…'}</b>
            {data ? '换个筛选条件，或清空搜索词试试' : ''}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-navy-900/[0.05] px-4 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
          <span className="tabular-nums">共 {list.length} 个项目 · 按更新时间倒序</span>
          <span className="text-navy-900/30">|</span>
          <span>低置信度行带灰底：照片只能数数量、老图纸报量级，<b className="font-medium text-navy-900/70">不能拿去报价</b></span>
          <span className="text-navy-900/30">|</span>
          <span>设备列 5 / 6 表示 图纸 5 台 vs 现场 6 台</span>
        </div>
      </Card>

      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        误差是跟老师傅的估算对齐在一个区间内（清单 ±10% / 图纸 ±20% / 老图纸 ±30% 报量级），不是跟实物过磅比；
        首批项目拆完过磅后会重新校准。置信度档位按资料形态推算，<b className="font-medium text-navy-900/70">不是实测值</b> ——
        没有真值之前，工具自己会带"实物误差未验证"的说明。
      </p>

      {/* 核算抽屉：版本切换 → 状态条 → 设备逐项算式 → 合计警示 → 操作 */}
      <MatDrawer
        p={open}
        verIdx={verIdx}
        onVerIdx={setVerIdx}
        onClose={() => setOpenId(null)}
        coefs={coefs}
        coefEdits={coefEdits}
        onEditCoef={(key, to) => {
          if (!open) return;
          const prev = coefs[key];
          const rec: CoefEdit = {
            coefKey: key,
            coefLabel: COEF_LABEL[key],
            from: prev.value,
            to,
            by: '王工（演示登录）',
            at: new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
            projectId: open.id,
          };
          const nextCoefs = { ...coefs, [key]: { ...prev, value: to, source: prev.source, setBy: '王工（演示登录）', setAt: '刚刚调整' } };
          setCoefs(nextCoefs);
          const nextEdits = [rec, ...coefEdits];
          setCoefEdits(nextEdits);
          try {
            localStorage.setItem('mat-coef-edits', JSON.stringify(nextEdits));
          } catch { /* 演示版：隐私模式等场景忽略 */ }
        }}
        onReview={(reviewer) => {
          if (!data || !open) return;
          // 演示：状态机 待复核→已复核（接 materials.db 时改为 POST）。复核人必填，落记录。
          const ov = { ...statusOv, [open.id]: { status: 'reviewed' as const, by: reviewer, at: new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) } };
          setStatusOv(ov);
          try {
            localStorage.setItem('mat-status-ov', JSON.stringify(ov));
          } catch { /* 同上 */ }
        }}
        onReject={(reason, reviewer) => {
          if (!data || !open) return;
          // 演示：退回重算（填原因）。接 materials.db 时同 POST。
          const ov = { ...statusOv, [open.id]: { status: 'estimating' as const, by: reviewer, at: new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) + ` · 退回：${reason}` } };
          setStatusOv(ov);
          try {
            localStorage.setItem('mat-status-ov', JSON.stringify(ov));
          } catch { /* 同上 */ }
        }}
        onExport={() => {
          if (!open) return;
          setExportProject(open);
        }}
        onUploadOutcome={handleUploadOutcome}
      />

      {/* 出估算表预览（P3：未复核带水印，导出物自己带"不可对外"字样） */}
      <ExportPreviewDialog p={exportProject} coefs={coefs} onClose={() => setExportProject(null)} />

      {/* 新增核算向导（方案 A）：先建项目锚定归属，AI 在背后核算回填 */}
      <NewProjectDialog open={newOpen} onClose={() => setNewOpen(false)} onCreate={handleCreateProject} />

      {/* 价格表抽屉：客户一定会问"铜价哪来的"，答案要能一秒点开 */}
      <Sheet open={priceOpen} onOpenChange={setPriceOpen}>
        <SheetContent className="mat-lg-pop w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle className="text-[15px]">价格表</SheetTitle>
            <SheetDescription className="text-[11px] leading-relaxed">
              版本 {data?.priceTable.version ?? '—'} · 更新于 {data?.priceTable.updatedAt ?? '—'}。
              每个数字可追溯：抽屉里每项算式都带 priceBasis 与这里的版本号。
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-2">
            <Table heads={['项目', '单价', '依据']}>
              {(data?.priceTable.materials ?? []).map((m) => (
                <tr key={m.name}>
                  <td className="whitespace-nowrap px-4 py-2.5 font-medium text-navy-900">{m.name}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{m.price}</td>
                  <td className="px-4 py-2.5 text-[11px] text-muted-foreground">{m.basis}</td>
                </tr>
              ))}
              {(data?.priceTable.labor ?? []).map((m) => (
                <tr key={m.name}>
                  <td className="whitespace-nowrap px-4 py-2.5 font-medium text-navy-900">{m.name}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{m.price}</td>
                  <td className="px-4 py-2.5 text-[11px] text-muted-foreground">{m.basis}</td>
                </tr>
              ))}
            </Table>
          </div>
          <div className="px-4 pb-4 text-[11px] leading-relaxed text-muted-foreground">
            {data?.priceTable.disclaimer ?? '演示参考价，非正式报价。'}
          </div>
        </SheetContent>
      </Sheet>
    </ModulePageShell>
  );
}

/* ── 核算抽屉（768px，和 BidDrawer 同宽同结构）────────────────────────── */
function MatDrawer({
  p,
  verIdx,
  onVerIdx,
  onClose,
  coefs,
  coefEdits,
  onEditCoef,
  onReview,
  onReject,
  onExport,
  onUploadOutcome,
}: {
  p: MatProject | null;
  verIdx: number;
  onVerIdx: (i: number) => void;
  onClose: () => void;
  coefs: Record<string, CoefRow>;
  coefEdits: CoefEdit[];
  onEditCoef: (key: string, to: number) => void;
  onReview: (reviewer: string) => void;
  onReject: (reason: string, reviewer: string) => void;
  onExport: () => void;
  /** 抽屉里上传资料的回调：AI 出数/照片口径回填项目行（22:05 流程改动） */
  onUploadOutcome: (projectId: string, o: UploadOutcome) => void;
}) {
  const cur = p && p.versions.length ? p.versions[Math.min(verIdx, p.versions.length - 1)] : null;
  const open = !!p;

  // 复核 / 退回 两个小对话框（P3 状态机：复核必填人，退回必填原因）
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewer, setReviewer] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  // 抽屉内「上传资料」折叠区（22:05 流程改动：上传随项目，不锁在向导里）
  const [uploadOpen, setUploadOpen] = useState(false);
  useEffect(() => {
    // 每次打开新项目时收起上传区；「待传」的项目自动展开引导
    setUploadOpen(p?.source === '待传');
  }, [p?.id, p?.source]);

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) { onClose(); setReviewOpen(false); setRejectOpen(false); } }}>
      {/* SheetContent 默认 data-[side=right]:sm:max-w-sm，必须用同一变体前缀覆盖成 3xl */}
      <SheetContent className="mat-lg-pop flex w-full flex-col gap-0 data-[side=right]:sm:max-w-3xl">
        <SheetHeader className="flex-none">
          <SheetTitle className="pr-8 text-[15px] leading-snug">{p?.name ?? ''}</SheetTitle>
          <SheetDescription className="text-[11px] leading-relaxed">
            {[p?.customer, p?.source ? `${p.source} ${cur?.v ?? ''}` : null, p?.updatedAt ? `${p.updatedAt} 更新` : null]
              .filter(Boolean)
              .join(' · ') || '—'}
          </SheetDescription>
        </SheetHeader>

        {/* ⓪ 资料区：图纸来源的项目显示收到的图纸，可点开原文（演示铁律：可信度全靠点开原文）。
            算式里「依据：图纸标注」的"图纸"就是这个——不是口说，是可查的文件。 */}
        {p && p.drawings && p.drawings.length > 0 && (
          <div className="flex flex-none flex-wrap items-center gap-2 border-b border-navy-900/[0.06] px-4 py-3">
            <span className="text-[11px] font-medium text-muted-foreground">资料</span>
            {p.drawings.map((d) => (
              <a
                key={d.drawingNo}
                href={withBasePath(d.url)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-navy-900/[0.10] bg-white px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50"
                title={`${d.name} · ${d.drawingNo}`}
              >
                <FileText className="h-3.5 w-3.5 flex-none" />
                {d.name}（{d.drawingNo} · {d.version} · {d.receivedAt} 收到）
              </a>
            ))}
          </div>
        )}

        {/* ⓪′ 上传资料区（22:05 流程改动）：任何项目随时可传，在哪个抽屉传就属于哪个项目。
            「待传」状态的项目自动展开；传完清单出真数 / 传照片记口径，行状态跟着变。 */}
        {p && (
          <div className="flex-none border-b border-navy-900/[0.06] px-4 py-3">
            <button
              type="button"
              onClick={() => setUploadOpen((v) => !v)}
              className="flex w-full items-center gap-2 text-left"
              data-upload-toggle={p.id}
            >
              <span className="text-[11px] font-medium text-muted-foreground">上传资料</span>
              <span className="text-[10px] text-muted-foreground/70">
                {p.source === '待传' ? '· 本项目还没有资料，传清单/照片/图纸' : '· 补传资料会按新资料重算'}
              </span>
              <ChevronRight className={cn('ml-auto h-3.5 w-3.5 text-muted-foreground transition-transform', uploadOpen && 'rotate-90')} />
            </button>
            {uploadOpen && (
              <div className="mt-2.5">
                <DrawerUploadZone
                  projectId={p.id}
                  onOutcome={(o) => onUploadOutcome(p.id, o)}
                />
              </div>
            )}
          </div>
        )}

        {/* ① 版本切换：切换时显示差值。没有版本的项目（照片/老图纸）不渲染这段 */}
        {p && p.versions.length > 1 && (
          <div className="flex flex-none items-center gap-2 border-b border-navy-900/[0.06] px-4 pb-3">
            <span className="text-[11px] text-muted-foreground">版本</span>
            <div className="flex items-center gap-1">
              {p.versions.map((v, i) => (
                <Button key={v.v} size="xs" variant={i === verIdx ? 'default' : 'outline'} onClick={() => onVerIdx(i)}>
                  {v.v} {v.label}
                </Button>
              ))}
            </div>
            {cur?.diff && <span className="ml-auto text-[11px] text-amber-700">{cur.diff}</span>}
          </div>
        )}

        {/* ② 状态条：AI 出数 → 待复核 → 已复核。未复核不能对外报价。 */}
        {p && (
          <div className="flex-none px-4 pt-3">
            <div
              className={cn(
                'flex items-center gap-2 rounded-lg px-3 py-2 text-xs',
                p.status === 'reviewed'
                  ? 'border border-emerald-600/25 bg-emerald-50 text-emerald-800'
                  : p.status === 'pending_review'
                    ? 'border border-amber-600/25 bg-amber-50 text-amber-800'
                    : 'border border-blue-600/25 bg-blue-50 text-blue-800',
              )}
            >
              {p.status === 'reviewed' ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 flex-none" />
                  <span>
                    已复核（{p.reviewedBy ?? ''} · {p.reviewedAt ?? ''}）· 可对外报价
                  </span>
                </>
              ) : p.status === 'pending_review' ? (
                <>
                  <FileWarning className="h-3.5 w-3.5 flex-none" />
                  <span>
                    <b className="font-semibold">待复核</b> · AI 已出数，等人签字后才能对外报价
                  </span>
                </>
              ) : (
                <>
                  <Calculator className="h-3.5 w-3.5 flex-none" />
                  <span>
                    <b className="font-semibold">AI 出数中</b> · 资料不全也能先估，补资料后自动重算
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {/* ③ 设备逐项算式（演示版：只有主案例带逐项数据）；「依据」可点开系数卡（§5.1） */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
          {p && p.devices.length > 0 && (
            <>
              <div className="mb-2 flex items-baseline gap-3 pt-3">
                <span className="text-[13px] font-semibold text-navy-900">设备清单</span>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {cur ? `${p.devices.length} 类样例（全量 ${cur.deviceCount} 台）` : `${p.deviceCount} 台`}
                  {p.copperKg != null ? ` · 铜 ${p.copperKg.toFixed(2)}kg` : ''}
                  {p.steelKg != null ? ` · 钢 ${p.steelKg.toFixed(2)}kg` : ''}
                </span>
                <span className="ml-auto text-[11px] text-muted-foreground">逐项可追溯</span>
              </div>

              <div className="divide-y divide-navy-900/[0.05]">
                {p.devices.map((d) => (
                  <div key={d.id} className="py-2.5" data-device={d.id}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex rounded-full bg-navy-900/[0.05] px-2 py-0.5 text-[11px] font-medium text-navy-900/75">
                        {d.id}
                      </span>
                      <span className="text-xs font-semibold text-navy-900">
                        {d.name} {d.size} × {d.qty}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1">
                      {d.copper.map((c) => {
                        // 数据里的 kg 是按默认系数算的：用【默认系数】还原理论值，再乘【当前系数】
                        const theoreticalKg = c.kg / DEFAULT_COEFS.copper_loss.value;
                        const withLoss = theoreticalKg * coefs.copper_loss.value;
                        const edited = coefs.copper_loss.value !== DEFAULT_COEFS.copper_loss.value;
                        return (
                          <p key={c.spec} className="mat-body text-[11px] leading-relaxed text-muted-foreground">
                            铜 <span className="text-navy-900">{c.spec.replace('TMY-', '')}</span> × {c.meters} 米 ={' '}
                            <b className="font-semibold text-navy-900">{withLoss.toFixed(2)}kg</b>
                            {edited && <span className="ml-1 rounded bg-orange-100 px-1 text-[10px] font-medium text-orange-800">改</span>}
                            <CoefBasis
                              coefKey="copper_loss"
                              coefs={coefs}
                              coefEdits={coefEdits}
                              extra={c.basis}
                              onEdit={onEditCoef}
                              desc="国标 GB/T 5585.1：宽×厚×米数×8.9/1000；下料再加损耗系数。"
                            />
                          </p>
                        );
                      })}
                      <p className="mat-body text-[11px] leading-relaxed text-muted-foreground">
                        钢 六面展开 × {coefs.steel_thick.value.toFixed(1)}mm ={' '}
                        <b className="font-semibold text-navy-900">{((d.steelKg / 2.0) * coefs.steel_thick.value).toFixed(2)}kg</b>
                        <CoefBasis
                          coefKey="steel_thick"
                          coefs={coefs}
                          coefEdits={coefEdits}
                          extra={d.steelBasis}
                          onEdit={onEditCoef}
                          desc="六面展开面积 × 板厚 × 7.85。板厚改了这里跟着重算。"
                        />
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">（演示数据只展开 2 台逐项算式，docx 估算表里是全量）</p>
            </>
          )}

          {p && p.devices.length === 0 && (
            <div className="py-8 text-center text-xs leading-relaxed text-muted-foreground">
              <b className="mb-1 block text-[13px] text-foreground">{p.note}</b>
              {p.caveat}
            </div>
          )}

          {/* ④ 现场与图纸不符提示（有 mismatch 才渲染） */}
          {p?.deviceMismatch && (
            <div className="mt-3 rounded-lg border border-amber-600/25 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
              <b className="font-semibold">图纸与现场不符</b>：图纸 {p.deviceMismatch.drawing} 台，现场照片{' '}
              {p.deviceMismatch.photo} 台。差异行需现场核实后再定稿。
            </div>
          )}
        </div>

        {/* ⑤ 合计 + 警示 + 操作 */}
        {p && (
          <div className="flex-none border-t border-navy-900/[0.06] px-4 py-3">
            {(cur || p.costYuan != null) && (
              <div className="mb-2 text-xs">
                <span className="font-semibold text-navy-900">合计 </span>
                {cur ? (
                  <>
                    材料 {wan(p.costBreakdown?.material ?? null)} + 元器件 {wan(p.costBreakdown?.component ?? null)} +
                    工时 {wan(p.costBreakdown?.labor ?? null)} ={' '}
                    <b className="font-semibold text-navy-900">{wan(cur.costYuan)}</b>
                  </>
                ) : p.costYuan != null ? (
                  /* 无版本链但有钱（向导清单通道）：直接给总数与铜钢，别落"照片/老图纸"文案 */
                  <>
                    铜 {p.copperKg?.toFixed(2) ?? '—'}kg · 钢 {p.steelKg?.toFixed(2) ?? '—'}kg ·{' '}
                    <b className="font-semibold text-navy-900">{wan(p.costYuan)}</b>
                  </>
                ) : (
                  <span className="text-muted-foreground">不承诺含量（照片）/ 报量级（老图纸），见上方说明</span>
                )}
                <span
                  className={cn(
                    'ml-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium',
                    CONF[p.confidence].cls,
                  )}
                >
                  {CONF[p.confidence].label}
                </span>
              </div>
            )}
            {p.caveat && (
              <div className="mb-2 rounded-lg border border-amber-600/25 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800">
                ⚠ {p.caveat}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] leading-relaxed text-muted-foreground">
                出估算表（xlsx/docx）未复核时自动带「内部估算，未复核」水印。
              </span>
              {p.status !== 'reviewed' ? (
                <div className="ml-auto flex flex-none items-center gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => { setRejectReason(''); setRejectOpen(true); }}>
                    退回重算
                  </Button>
                  <Button size="sm" variant="outline" onClick={onExport}>
                    出估算表
                  </Button>
                  <Button size="sm" onClick={() => { setReviewer(''); setReviewOpen(true); }}>
                    <ChevronRight className="mr-1 h-3.5 w-3.5" />
                    复核通过，可对外
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" className="ml-auto flex-none" onClick={onExport}>
                  出估算表（已复核）
                </Button>
              )}
            </div>
          </div>
        )}

        {/* 复核对话框：复核人必填 —— "算错了谁负责？这张表上有签字的人。" */}
        <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
          <DialogContent className="mat-lg-pop sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="text-[15px]">复核确认</DialogTitle>
              <DialogDescription className="text-[11px] leading-relaxed">
                通过后状态变为「已复核 · 可对外报价」，估算表水印自动去掉。
                复核记录（谁/何时）落在台账里。
              </DialogDescription>
            </DialogHeader>
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              复核人（必填，落责任）
              <Input value={reviewer} onChange={(e) => setReviewer(e.target.value)} placeholder="如：张工" className="h-8 text-xs" />
            </label>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setReviewOpen(false)}>取消</Button>
              <Button
                size="sm"
                disabled={!reviewer.trim()}
                onClick={() => {
                  onReview(reviewer.trim());
                  setReviewOpen(false);
                }}
              >
                签字通过
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* 退回对话框：原因必填 —— 退回不是打回去了事，AI 要知道改什么 */}
        <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
          <DialogContent className="mat-lg-pop sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="text-[15px]">退回重算</DialogTitle>
              <DialogDescription className="text-[11px] leading-relaxed">
                填退回原因（如：D3 柜母排规格与图纸不符），AI 重算后重新走「待复核」。
              </DialogDescription>
            </DialogHeader>
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              退回原因（必填）
              <Input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="退回原因" className="h-8 text-xs" />
            </label>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setRejectOpen(false)}>取消</Button>
              <Button
                size="sm"
                variant="outline"
                className="border-destructive/40 text-destructive hover:bg-destructive/10"
                disabled={!rejectReason.trim()}
                onClick={() => {
                  onReject(rejectReason.trim(), reviewer || '王工');
                  setRejectOpen(false);
                }}
              >
                确认退回
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}

/* ── 「依据」可点开系数卡（§5.1 经验固化）───────────────────────────────
   点开显示：系数当前值 / 来源 / 谁在何时设定；可改，改了记 谁/何时/从多少到多少。
   "经验是库里的一行记录，不在老师傅脑子里。" */
function CoefBasis({
  coefKey,
  coefs,
  coefEdits,
  extra,
  desc,
  onEdit,
}: {
  coefKey: string;
  coefs: Record<string, CoefRow>;
  coefEdits: CoefEdit[];
  extra?: string;
  desc: string;
  onEdit: (key: string, to: number) => void;
}) {
  const c = coefs[coefKey];
  const [draft, setDraft] = useState(String(c.value));
  const [openState, setOpenState] = useState(false);
  const history = coefEdits.filter((e) => e.coefKey === coefKey);

  return (
    <Popover open={openState} onOpenChange={(v) => { setOpenState(v); if (v) setDraft(String(c.value)); }}>
      <PopoverTrigger asChild>
        <button type="button" className={cn('ml-1.5 inline-flex items-center gap-0.5 align-baseline', COEF_CLS)} data-coef={coefKey}>
          依据：{extra}
          <Pencil className="h-2.5 w-2.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="mat-lg-pop w-80 text-xs" data-coef-card={coefKey}>
        <div className="text-[13px] font-semibold text-navy-900">{COEF_LABEL[coefKey]}</div>
        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{desc}</p>
        <div className="mt-2 space-y-1 rounded-md bg-navy-900/[0.03] px-2.5 py-2 text-[11px] leading-relaxed">
          <div>
            当前值 <b className="font-semibold text-navy-900">{c.value}</b>
            <span className="ml-2 text-muted-foreground">来源：{c.source}</span>
          </div>
          <div className="text-muted-foreground">
            设定：{c.setBy} · {c.setAt}
          </div>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} className="h-7 w-24 text-xs" />
          <Button
            size="xs"
            disabled={draft === String(c.value) || !draft.trim() || Number.isNaN(Number(draft))}
            onClick={() => {
              const to = Number(draft);
              if (!Number.isNaN(to)) {
                onEdit(coefKey, to);
                setOpenState(false);
              }
            }}
          >
            保存调整
          </Button>
          <span className="text-[10px] text-muted-foreground">改了逐项算式立即重算</span>
        </div>
        {history.length > 0 && (
          <div className="mt-2 border-t border-navy-900/[0.06] pt-2">
            <div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-navy-900/70">
              <History className="h-3 w-3" /> 调整记录
            </div>
            <div className="space-y-0.5">
              {history.map((e, i) => (
                <p key={i} className="text-[11px] tabular-nums text-muted-foreground">
                  {e.at} · {e.by}：{e.from} → <b className="text-navy-900">{e.to}</b>
                </p>
              ))}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/* ── 出估算表预览（P3 §5.3：未复核带水印 —— 不禁止导出，让导出物自己带字）── */
function ExportPreviewDialog({ p, coefs, onClose }: { p: MatProject | null; coefs: Record<string, CoefRow>; onClose: () => void }) {
  const reviewed = p?.status === 'reviewed';
  return (
    <Dialog open={!!p} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="mat-lg-pop sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-[15px]">估算表预览（docx 生成样式的演示）</DialogTitle>
          <DialogDescription className="text-[11px] leading-relaxed">
            {reviewed
              ? `已复核（${p?.reviewedBy ?? ''} · ${p?.reviewedAt ?? ''}）—— 正常版式，可对外。`
              : '未复核 —— 每页带「内部估算，未复核」水印。我不做成禁止导出：禁止一定有人绕过去；让导出物自己带着字，谁拿出去的一目了然。'}
          </DialogDescription>
        </DialogHeader>
        {p && (
          <div className="relative overflow-hidden rounded-lg border border-navy-900/[0.10] bg-white p-5 text-xs">
            {/* 水印层 */}
            {!reviewed && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
                <div className="rotate-[-18deg] text-[34px] font-bold leading-relaxed tracking-widest text-destructive/[0.13] select-none">
                  内部估算 · 未复核
                </div>
              </div>
            )}
            <div className="mb-1 text-[15px] font-semibold text-navy-900">{p.name} · 设备含量与成本估算表</div>
            <div className="mb-3 text-[11px] text-muted-foreground">
              {p.customer} · {p.source} · 置信度 {CONF[p.confidence].label} · 价表 {coefs.labor_per_unit.source.includes('2026-12') ? '2026-12-demo' : ''}
            </div>
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-navy-900/[0.12] text-left text-muted-foreground">
                  <th className="py-1.5 pr-3 font-medium">设备</th>
                  <th className="py-1.5 pr-3 font-medium">数量</th>
                  <th className="py-1.5 pr-3 font-medium">铜（kg）</th>
                  <th className="py-1.5 pr-3 font-medium">钢（kg）</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {p.devices.length > 0 ? (
                  p.devices.map((d) => (
                    <tr key={d.id} className="border-b border-navy-900/[0.06]">
                      <td className="py-1.5 pr-3">{d.name} {d.size}</td>
                      <td className="py-1.5 pr-3">{d.qty}</td>
                      <td className="py-1.5 pr-3">
                        {d.copper.reduce((s, c) => s + (c.kg / DEFAULT_COEFS.copper_loss.value) * coefs.copper_loss.value, 0).toFixed(2)}
                      </td>
                      <td className="py-1.5 pr-3">{((d.steelKg / 2.0) * coefs.steel_thick.value).toFixed(2)}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="py-2 text-muted-foreground">
                      全量 {p.deviceCount} 台明细见正式估算表（演示预览只展开带逐项算式的样例）
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <div className="mt-3 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
              <p>
                铜排下料损耗系数 {coefs.copper_loss.value}（{coefs.copper_loss.source} · {coefs.copper_loss.setBy} 设定）；
                板厚 {coefs.steel_thick.value}mm。
                <b className="font-medium text-navy-900/70">每个数字可追溯到系数与价表版本。</b>
              </p>
              {p.caveat && <p>⚠ {p.caveat}</p>}
            </div>
            {reviewed && (
              <div className="mt-3 border-t border-navy-900/[0.06] pt-2 text-[11px] text-emerald-700">
                复核人：{p.reviewedBy} · {p.reviewedAt}
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onClose}>关闭预览</Button>
          <Button size="sm" disabled title="演示版：正式 docx 导出待接 materials.db">
            下载 docx
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
