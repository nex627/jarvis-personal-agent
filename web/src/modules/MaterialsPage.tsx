// 物料估量（海江演示，2026-12-10 v1；2026-12-14 更名并规范视觉）
//
// ★ 命名（2026-12-14 拍板）：主名「物料估量」，「核算」只作业务动词（新增核算 / 核算台账）。
//   理由：这页算的是图纸/照片推出的含量与成本估算（±10/20/30%），不是财务意义上的精准核算；
//   且「核算项目」会跟隔壁「项目台账」的"项目"抢词。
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
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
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
import { FEATURE } from './feature-mask';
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
import MatProjectDetail from './MatProjectDetail';
import { BAND, CONF, CONF_ROW_DIM, type ConfKey } from './mat-shared';

/* ── 数据类型（对应 materials-data.json）─────────────────────────────── */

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

export type MatProject = {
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
  /* ── 估算工作台（MatProjectDetail）用的扩展字段 ──
     全部 optional：现有 5 个真实项目没有这些字段，页面按"未提供"降级，
     不伪造数据。详见 docs/海江物料估量-演示原型规格-20261214.md §5 */
  /** 铝 / 不锈钢。null = 本版未统计（≠ 0 吨）；现有项目为 undefined，显示「未统计」 */
  aluminumKg?: number | null;
  stainlessKg?: number | null;
  /** 资料完整度 %（原型每个在估项目都有这一列） */
  completeness?: number;
  /** 综合折减系数乘积（锈蚀×损耗×不可拆×扣杂） */
  coefProduct?: number;
  /** 实测过磅总量（kg）。只有拆解过磅回填后才有值；null/undefined = 未回填 */
  actualKg?: number | null;
  files?: MatFile[];
  components?: MatComponent[];
  conflicts?: MatConflict[];
  zones?: MatZone[];
  nameplates?: MatNameplate[];
  params?: MatParam[];
  traces?: MatTrace[];
};

/* ── 估算工作台的明细结构（演示版静态；真实版接 materials.db） ──────────── */
export type MatFile = {
  name: string;
  version: string;
  kind: 'CAD' | 'PDF' | '扫描' | '航拍' | '照片' | '视频' | '台账';
  result: string;
  ok: boolean;
  /** 演示图片（航拍正射 / 现场照）在 public 下的路径；没有就是纯文字记录 */
  preview?: string;
  /** 2026-12-16 详情页上传后由核算专家识别回写的结果项 */
  items?: { label: string; count: number | null; confidence: number | null; basis: string }[];
  note?: string;
  at?: string;
  source?: string;
  /** 页面上传资料唯一标识（删除 / 评估用；内置演示资料没有） */
  id?: string;
  /** 页面上传后的评估状态：pending 待评估 / done 已评估 / failed 未识别（内置演示资料没有该字段） */
  state?: 'pending' | 'done' | 'failed';
  /** 上传时的原始文件名（同名不同内容会自动加序号保留两份，origName 记原名） */
  origName?: string;
};

export type MatComponent = {
  id: string;
  type: string;
  spec: string;
  qty: number;
  unit: string;
  origin: '图纸' | '影像' | '台账';
  drawingNo?: string;
  material: string;
  unitWeight: string;
  /** AI 推断出来的行（材质判定靠推断时置 true，页面加「推断」标记） */
  inferred?: boolean;
};

export type MatConflict = {
  id: string;
  kind: 'drawing_only' | 'site_only' | 'material_check';
  text: string;
  impact: string;
  resolved: boolean;
};

export type MatZone = { code: string; name: string; status: string; note?: string };

export type MatNameplate = { group: string; model: string; conf: number; basis: string; inferred?: boolean; photo?: string };

export type MatParam = {
  name: string;
  spec: string;
  steel: number;
  copper: number;
  alu: number;
  stainless: number;
  unitWeight: string;
  deviation: string;
};

export type MatTrace = { material: string; text: string; source: string };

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

/* 置信度四档与低置信度灰底：定义在 mat-shared.ts（唯一口径，工作台也用它） */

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


/* ── 接口（P0：估量项目落库）─────────────────────────────────────────────
   2026-12-14 前：数据只从 materials-data.json 只读，状态改在 useState / localStorage。
   现在：/mat-api/projects 读写，服务端算偏差与达标，前端只负责展示。 */
const MAT_API = '/mat-api';

async function matApi<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(withBasePath(`${MAT_API}${path}`), {
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    ...init,
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error || `HTTP ${r.status}`);
  return body as T;
}

type ApiMat = Partial<MatProject> & { id: string; name: string; updatedAt: string };

/** 服务端行 → 页面对象。缺字段就缺着，不补假值 */
function toMat(row: ApiMat): MatProject {
  return {
    id: row.id,
    name: row.name,
    customer: row.customer ?? '',
    scene: (row.scene as MatProject['scene']) ?? 'bid',
    source: row.source ?? '',
    status: (row.status as MatProject['status']) ?? 'estimating',
    updatedAt: row.updatedAt,
    confidence: (row.confidence as MatProject['confidence']) ?? 'clean_list',
    deviceCount: row.deviceCount ?? 0,
    deviceMismatch: row.deviceMismatch ?? null,
    copperKg: row.copperKg ?? null,
    steelKg: row.steelKg ?? null,
    costYuan: row.costYuan ?? null,
    costBreakdown: row.costBreakdown,
    note: row.note ?? '',
    caveat: row.caveat ?? null,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    bidProjectKey: row.bidProjectKey,
    versions: row.versions ?? [],
    devices: row.devices ?? [],
    aluminumKg: row.aluminumKg ?? null,
    stainlessKg: row.stainlessKg ?? null,
    actualKg: row.actualKg ?? null,
    completeness: row.completeness,
    coefProduct: row.coefProduct,
    files: row.files,
    components: row.components,
    conflicts: row.conflicts,
    zones: row.zones,
    nameplates: row.nameplates,
    params: row.params,
    traces: row.traces,
  };
}

export default function MaterialsPage() {
  const [data, setData] = useState<Payload | null>(null);
  /** 服务端项目列表（P0）：台账/历史都读它 */
  const [serverProjects, setServerProjects] = useState<MatProject[]>([]);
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
  /** 标书转来的项目（P4）。storage 事件监听：在标书页点「转入核算」，回到本页即时出现。 */
  const [fromBids, setFromBids] = useState<ImportedBid[]>(() => loadFromBids());
  /** 新增核算向导（方案 A：两步 Dialog，资料归属由项目锚定） */
  const [newOpen, setNewOpen] = useState(false);
  /* 视图位置写进 URL（NAV-03/06）：此前只在 useState 里，刷新回列表、回退跳出应用。 */
  const [params, setParams] = useSearchParams();
  const detailId = params.get('project');
  /** 打开 / 关闭详情。带 tab 时一次写全：
      连续调 setDetailId 再 setDetailTab 会各自基于旧 params 构造，后者覆盖前者。
      实测症状：点「打开估量详情」后 URL 只剩 ?ptab=workbench，project 丢了，页面不动。 */
  const setDetailId = (id: string | null, tab?: 'workbench' | 'parse' | 'vision' | 'report') => {
    const p = new URLSearchParams(params);
    if (id) {
      p.set('project', id);
      p.set('ptab', tab ?? (FEATURE.matMergeParseReport && !FEATURE.matWorkbenchTab ? 'parse' : 'workbench'));
    } else {
      p.delete('project');
      p.delete('ptab');
    }
    setParams(p);
  };
  /* 详情页当前 tab（四选一），同样跟 URL 走；
     ·「影像校验」「估量工作台」已屏蔽时，回落到默认页签（合并后 =「解析与估量报告」）
     ·「解析与报告」合并时，旧的 ?ptab=report 链接落到合并页签
     · 默认页签：合并后为 parse，否则为 workbench */
  const defaultDetailTab: 'workbench' | 'parse' = FEATURE.matMergeParseReport && !FEATURE.matWorkbenchTab ? 'parse' : 'workbench';
  const rawDetailTab = ((params.get('ptab') as 'workbench' | 'parse' | 'vision' | 'report') || defaultDetailTab);
  let detailTab: 'workbench' | 'parse' | 'vision' | 'report' = rawDetailTab;
  if (!FEATURE.matVisionTab && detailTab === 'vision') detailTab = defaultDetailTab;
  if (!FEATURE.matWorkbenchTab && detailTab === 'workbench') detailTab = defaultDetailTab;
  if (FEATURE.matMergeParseReport && detailTab === 'report') detailTab = 'parse';
  const setDetailTab = (t: 'workbench' | 'parse' | 'vision' | 'report') => {
    const p = new URLSearchParams(params);
    p.set('ptab', t);
    setParams(p);
  };
  /** 列表页视图：估量台账 / 历史项目（也写 URL） */
  const listView = ((params.get('view') as 'ledger' | 'history') || 'ledger');
  const setListView = (v: 'ledger' | 'history') => {
    const p = new URLSearchParams(params);
    p.set('view', v);
    setParams(p);
  };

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

  /* 项目与价表来自后端（P0）；价表仍走 materials-data.json 的静态内容，
     因为 mat-api /price 转发的是 MCP 实时价，演示环境未接通。 */
  const refreshProjects = useCallback(() => {
    return matApi<{ rows: ApiMat[] }>('/projects')
      .then((d) => {
        setServerProjects((d.rows ?? []).map(toMat));
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    void refreshProjects();
    fetch(withBasePath('/materials-data.json'), { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Payload>) : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => setData({ ...j, projects: [] }))
      .catch((e: Error) => setError(e.message));
  }, [refreshProjects]);

  /* 项目 = 服务端列表 + 标书转入的待建档（bids 导入还没落库的那几条）。
     状态覆盖（localStorage）已废弃：复核结果现在写库，刷新不会再丢。 */
  const projects = useMemo(() => {
    const existIds = new Set(serverProjects.map((x) => x.id));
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
    return [...serverProjects, ...bidRows];
  }, [serverProjects, fromBids]);

  /* URL 只有 ptab 没有 project（手动输入 /materials?ptab=workbench、旧书签或丢了参数的链接）时：
     自动打开最近更新的项目，避免停在列表像「估量详情打不开」。
     正常带 project 参数时不动；列表里点项目走的还是 setDetailId。 */
  useEffect(() => {
    if (detailId || !params.has('ptab') || !projects.length) return;
    setDetailId(projects[0].id, detailTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailId, params, projects, detailTab]);

  /** 向导回调：建项目行（落库）。资料在抽屉里传（老牛：新建和上传不该分两个页面）。 */
  const handleCreateProject = async (input: NewProjectInput) => {
    try {
      const d = await matApi<{ id: string; project: ApiMat }>('/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: input.name,
          customer: input.customer || '（手动新建）',
          scene: input.scene,
          source: '待传',
          confidence: 'clean_list',
          deviceCount: 0,
        }),
      });
      await refreshProjects();
      setOpenId(d.id); // 打开抽屉，引导上传资料
      setError(null);
    } catch (e) {
      setError(`新建失败：${(e as Error).message}`);
    }
  };

  /** 抽屉上传回调：把 AI 出数/照片口径回填到项目行（22:05 流程改动） */
  /** 上传回调 → 写库。清单通道出真实铜钢铝；照片通道只记「仅数量」档，不出含量。 */
  const handleUploadOutcome = async (projectId: string, o: UploadOutcome) => {
    try {
      if (o.kind === 'estimate') {
        const dc = o.est.bom.deviceCount ?? o.est.bom.devices?.length ?? 0;
        const ch = o.est.channel === 'devices' ? '设备台账通道（台数×单重×材质占比直算）' : '清单全链核算（extract_bom → calc_weight → cost_estimate）';
        const body: Record<string, unknown> = {
          status: 'pending_review',
          confidence: 'clean_list',
          copperKg: o.est.weight.copperKg,
          steelKg: o.est.weight.steelKgEstimate,
          costYuan: o.est.cost.total ?? null,
          note: `抽屉上传 · ${ch}，${dc} 台`,
        };
        if (o.est.weight.aluminumKg != null) body.aluminumKg = o.est.weight.aluminumKg;
        if (o.est.weight.stainlessKg != null) body.stainlessKg = o.est.weight.stainlessKg;
        await matApi(`/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) });
      }
      await refreshProjects();
    } catch (e) {
      setError(`回填失败：${(e as Error).message}`);
    }
  };

  /* ★ 唯一口径（2026-12-14 修正）：KPI 与筛选标签读同一份 counts。
     此前两处各算一套（KPI「在估 5」排除已复核，筛选「全部 9」含已复核），
     并排放着必然显得对不上 —— 不是算错，是名字没说清"全部"含不含已归档。 */
  const counts = useMemo(() => {
    const L = projects;
    const reviewed = L.filter((x) => x.status === 'reviewed');
    return {
      all: L.length,
      evaluating: L.filter((x) => x.status !== 'reviewed').length,
      pending: L.filter((x) => x.status === 'pending_review').length,
      lowconf: L.filter((x) => x.confidence === 'count_only' || x.confidence === 'old_drawing').length,
      mismatch: L.filter((x) => x.deviceMismatch).length,
      reviewed: reviewed.length,
      reviewedAmount: reviewed.reduce((s2, x) => s2 + (x.costYuan ?? 0), 0),
    };
  }, [projects]);

  /* KPI 从项目实时聚合，复核/退回后数字跟着变 —— 状态机是活的，不是摆设 */
  const stats = useMemo(() => {
    return {
      pendingReview: counts.pending,
      active: counts.evaluating,
      reviewedAmount: counts.reviewedAmount,
      avgConfidence: data?.stats.avgConfidence ?? 0,
    };
  }, [projects, data, counts]);

  const open = useMemo(() => projects.find((p) => p.id === openId) ?? null, [projects, openId]);
  /** 当前详情页的项目（detailId 有值时整页显示详情，列表让位） */
  const detail = useMemo(() => projects.find((p) => p.id === detailId) ?? null, [projects, detailId]);
  useEffect(() => {
    // 打开新项目时版本重置到最新一版；没版本的项目用不到这个值
    setVerIdx(0);
  }, [openId]);


  const list = useMemo(() => {
    /* 历史项目 = 已复核归档。与「估量台账」共用一张表，只是口径不同：
       台账看全部在估的，历史看签过字的（可对外报价的那些）。 */
    let L = listView === 'history' ? projects.filter((x) => x.status === 'reviewed') : projects;
    if (filter === 'pending') L = L.filter((x) => x.status === 'pending_review');
    if (filter === 'lowconf') L = L.filter((x) => x.confidence === 'count_only' || x.confidence === 'old_drawing');
    if (filter === 'mismatch') L = L.filter((x) => !!x.deviceMismatch);
    if (filter === 'reviewed') L = L.filter((x) => x.status === 'reviewed');
    const q = query.trim().toLowerCase();
    if (q) L = L.filter((x) => [x.name, x.customer, x.source].join(' ').toLowerCase().includes(q));
    return [...L].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }, [projects, filter, query, listView]);

  /* 顶部导航条：与招投标同一条形态（h-14 贴顶、标签 h-8 px-3 13px）。
     列表态：物料估量 ｜ 估量台账 · 历史项目 …… 价格表 / 新增核算
     详情态：物料估量 ｜ ← 返回估量台账 ｜ 项目名 ｜ 估量工作台 · 资料与图纸解析 · 影像校验 · 估量报告
     —— 全程只有一条横条，详情不是浮层。 */
  const navCls = 'sticky top-0 z-20 -mx-4 mb-4 flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card px-5 lg:-mx-6 lg:px-6';
  const tabCls = (active: boolean) =>
    [
      'flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13px] transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      active
        ? 'bg-accent font-semibold text-accent-foreground'
        : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
    ].join(' ');
  const historyCount = projects.filter((x) => x.status === 'reviewed').length;

  return (
    <ModulePageShell large noHeader title="物料估量">
      <nav className={navCls}>
        <span className="shrink-0 text-sm font-semibold text-foreground">物料估量</span>
        <span aria-hidden className="h-5 w-px shrink-0 bg-border" />

        {detail ? (
          <>
            <button
              type="button"
              onClick={() => setDetailId(null)}
              className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回估量台账
            </button>
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {(
                [
                  { key: 'workbench', label: '估量工作台' },
                  { key: 'parse', label: FEATURE.matMergeParseReport ? '资料识别与估量报告' : '资料识别' },
                  { key: 'vision', label: '影像校验' },
                  { key: 'report', label: '估量报告' },
                ] as const
              )
                /* 已屏蔽：「影像校验」（FEATURE.matVisionTab）、「估量工作台」（FEATURE.matWorkbenchTab），改回 true 即恢复；
                   合并时隐藏独立的「估量报告」（FEATURE.matMergeParseReport 改回 false 即恢复两个 tab） */
                .filter((t) => (FEATURE.matVisionTab || t.key !== 'vision')
                  && (FEATURE.matWorkbenchTab || t.key !== 'workbench')
                  && !(FEATURE.matMergeParseReport && t.key === 'report'))
                .map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setDetailTab(t.key)}
                  aria-current={detailTab === t.key ? 'page' : undefined}
                  className={tabCls(detailTab === t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {detail.bidProjectKey && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    try {
                      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(detail.id)}/sync-bid`), { method: 'POST' });
                      const j = await r.json();
                      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
                      setError(null);
                      alert(
                        `已同步至投标项目：${(Number(j.totalKg) / 1000).toLocaleString('zh-CN')} t` +
                          (j.bidStatus === 'computed' ? '；投标项目状态已变为「已核算」，可据此报价并继续写标书' : ''),
                      );
                    } catch (e) {
                      setError(`同步失败：${(e as Error).message}`);
                    }
                  }}
                  disabled={detail.copperKg == null && detail.steelKg == null}
                >
                  同步至投标
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => setExportProject(detail)} disabled={detail.costYuan == null}>
                出估算表
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setListView('ledger')}
                aria-current={listView === 'ledger' ? 'page' : undefined}
                className={tabCls(listView === 'ledger')}
              >
                估量台账
                {data && (
                  <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] tabular-nums">
                    {projects.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setListView('history')}
                aria-current={listView === 'history' ? 'page' : undefined}
                className={tabCls(listView === 'history')}
              >
                历史项目
                {data && (
                  <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] tabular-nums">
                    {historyCount}
                  </span>
                )}
              </button>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setPriceOpen(true)}>
                <Ruler className="mr-1 h-3.5 w-3.5" />
                价格表
              </Button>
              <Button size="sm" onClick={() => setNewOpen(true)}>
                <Sigma className="mr-1 h-3.5 w-3.5" />
                新增核算
              </Button>
            </div>
          </>
        )}
      </nav>

      {/* 详情态：整页内容，列表让位 */}
      {detail && (
        <MatProjectDetail project={detail} tab={detailTab} onChanged={() => void refreshProjects()} />
      )}

      {!detail && (
        <>
      {error && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          读取 materials-data.json 失败：{error}
        </div>
      )}

      {listView === 'ledger' && (
      <KpiGrid
        large
        /* 已屏蔽：「平均置信度」KPI（静态 16%，无实时计算）—— FEATURE.matConfidenceKpi */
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
            meta: `全部 ${counts.all} − 已复核 ${counts.reviewed}`,
            icon: <Calculator className="h-3.5 w-3.5" />,
            tone: 'blue',
          },
          {
            label: '已复核金额',
            value: data ? wan(stats.reviewedAmount) : '–',
            meta: `${counts.reviewed} 个项目 · 可对外报价`,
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
        ].filter((it) => FEATURE.matConfidenceKpi || it.label !== '平均置信度')}
      />
      )}

      {/* 筛选一行完成，不新起第二排（"太乱"教训） */}
      {listView === 'ledger' && (
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
          <TabsList>
            {(
              [
                /* 口径写进标签：全部含已归档 / 在估是排除已复核的那部分 */
                { key: 'all', label: '全部项目' },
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
      )}

      {listView === 'ledger' && (
      <Card title="估量台账">
        {/* 已屏蔽：「来源」「版本」两列（FEATURE.matSourceVersionCols 改回 true 即恢复） */}
        <Table heads={['项目 / 客户', ...(FEATURE.matSourceVersionCols ? ['来源', '版本'] : []), '设备', '铜 / 钢', '估算成本', '置信度', '']}>
          {list.map((x) => {
            const conf = CONF[x.confidence];
            const latestVer = x.versions.length ? x.versions[x.versions.length - 1] : null;
            return (
              <tr key={x.id} className={cn('hover:bg-[#FAF8F4]', CONF_ROW_DIM[x.confidence])}>
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => setDetailId(x.id, 'workbench')}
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
                {FEATURE.matSourceVersionCols && (
                  <>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <Tag text={x.source} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{latestVer ? latestVer.v : '—'}</td>
                  </>
                )}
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
                      <DropdownMenuItem
                        onSelect={() => setDetailId(x.id, 'workbench')}
                      >
                        打开估量详情
                      </DropdownMenuItem>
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
      )}

      {/* 历史项目（原型 #mat-history）：不是"筛出已复核"，而是预估 vs 实测的校准视图 ——
          这张表存在的意义是回答"我们估得准不准"，并给参数库提供校准依据。
          没有实测过磅数据的项目一律显示「未回填」，不编偏差。 */}
      {listView === 'history' && (
        <HistoryView
          projects={projects}
          onOpen={(id) => setDetailId(id, 'workbench')}
          onWeigh={async (id, kg, operator) => {
            try {
              await matApi(`/projects/${encodeURIComponent(id)}/measurements`, {
                method: 'POST',
                body: JSON.stringify({ actualKg: kg, operator, weighedAt: new Date().toISOString().slice(0, 10) }),
              });
              await refreshProjects();
            } catch (e) {
              setError(`回填失败：${(e as Error).message}`);
            }
          }}
        />
      )}

      {listView === 'ledger' && (
        <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
          误差是跟老师傅的估算对齐在一个区间内（清单 ±10% / 图纸 ±20% / 老图纸 ±30% 报量级），不是跟实物过磅比；
          首批项目拆完过磅后会重新校准。置信度档位按资料形态推算，<b className="font-medium text-navy-900/70">不是实测值</b> ——
          没有真值之前，工具自己会带"实物误差未验证"的说明。
        </p>
      )}

      </>
      )}

      {/* 核算抽屉：版本切换 → 状态条 → 设备逐项算式 → 合计警示 → 操作 */}
      <MatDrawer
        p={open}
        verIdx={verIdx}
        onVerIdx={setVerIdx}
        onClose={() => setOpenId(null)}
        onOpenDetail={() => { if (open) { setDetailId(open.id); setOpenId(null); } }}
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
          if (!open) return;
          // 复核结论写库（reviewed_by / reviewed_at 由服务端记），刷新不再丢
          matApi(`/projects/${encodeURIComponent(open.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'reviewed', by: reviewer }),
          })
            .then(() => refreshProjects())
            .catch((e: Error) => setError(`复核失败：${e.message}`));
        }}
        onReject={(reason, reviewer) => {
          if (!open) return;
          matApi(`/projects/${encodeURIComponent(open.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'estimating', by: reviewer, note: `退回重算：${reason}（${reviewer}）` }),
          })
            .then(() => refreshProjects())
            .catch((e: Error) => setError(`退回失败：${e.message}`));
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

/* ── 历史项目：预估 vs 实测校准（原型 #mat-history）──────────────────────
   这张表的用处不是"看历史"，是回答两件事：
     ① 我们估得准不准（偏差 vs 误差带）；
     ② 不准的那几次，参数库怎么改的（校准动作）。
   没有实测过磅数据的项目一律「未回填」——不拿预估值自比自，那等于自证。 */
function HistoryView({
  projects,
  onOpen,
  onWeigh,
}: {
  projects: MatProject[];
  onOpen: (id: string) => void;
  /** 回填过磅（kg）：写 mat_measurements，汇总写回项目 */
  onWeigh: (id: string, kg: number, operator: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [kgInput, setKgInput] = useState('');
  /* 只认已复核/已归档过的项目做校准样本；在估的不算历史 */
  const rows = projects
    .filter((x) => x.status === 'reviewed')
    .slice()
    .sort((a, b) => String(b.reviewedAt ?? b.updatedAt).localeCompare(String(a.reviewedAt ?? a.updatedAt)));

  /* 偏差 = (预估 − 实测) / 实测。没有实测值不计算 */
  const calc = (p: MatProject) => {
    const est = p.copperKg || p.steelKg ? (p.copperKg ?? 0) + (p.steelKg ?? 0) + (p.aluminumKg ?? 0) + (p.stainlessKg ?? 0) : null;
    const actual = p.actualKg ?? null;
    const dev = est != null && actual != null && actual > 0 ? (est - actual) / actual : null;
    const conf = CONF[p.confidence];
    const band = BAND[p.confidence];
    /* 达标判定：偏差绝对值落在该档误差带内即达标 */
    const ok = dev != null && band != null ? Math.abs(dev) <= band : null;
    return { est, actual, dev, ok, conf, band };
  };

  const withActual = rows.map((p) => ({ p, ...calc(p) })).filter((x) => x.dev != null);
  const avgDev = withActual.length
    ? withActual.reduce((s, x) => s + Math.abs(x.dev as number), 0) / withActual.length
    : null;

  /* EST-H03 超差归因：服务端 /history 给出主要偏差材质 + 规则 + 建议动作 */
  type Attr = { material: string; text: string; rule: string; action: string };
  const [attrs, setAttrs] = useState<Record<string, Attr>>({});
  const [measured, setMeasured] = useState<Record<string, number>>({});
  useEffect(() => {
    fetch(withBasePath(`${MAT_API}/history`), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j?.rows) return;
        const a: Record<string, Attr> = {};
        const m: Record<string, number> = {};
        for (const row of j.rows as { id: string; attribution?: Attr | null; measuredCount?: number }[]) {
          if (row.attribution) a[row.id] = row.attribution;
          if (row.measuredCount != null) m[row.id] = row.measuredCount;
        }
        setAttrs(a);
        setMeasured(m);
      })
      .catch(() => {});
  }, []);

  /* EST-H02 参数变更记录：/kb/param-changes（改参数留痕，可追溯） */
  type ParamChg = { id: string; paramName: string; field: string; oldValue: string | null; newValue: string | null; by: string; at: string };
  const [pchanges, setPchanges] = useState<ParamChg[] | null>(null);
  const [pchgErr, setPchgErr] = useState<string | null>(null);
  useEffect(() => {
    fetch(withBasePath(`${MAT_API}/kb/param-changes?limit=30`), { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error((r.status === 403 ? '当前角色无权查看材质参数变更' : `HTTP ${r.status}`));
        return r.json();
      })
      .then((j) => setPchanges(j.rows ?? []))
      .catch((e) => setPchgErr((e as Error).message));
  }, []);

  return (
    <div className="space-y-3">
      <KpiGrid
        large
        items={[
          {
            label: '校准样本',
            value: String(withActual.length),
            meta: `已归档 ${rows.length} 个 · 有过磅数据才计入`,
            icon: <History className="h-3.5 w-3.5" />,
            tone: 'blue',
          },
          {
            label: '平均偏差',
            value: avgDev == null ? '—' : `±${(avgDev * 100).toFixed(1)}%`,
            meta: avgDev == null ? '还没有过磅回填' : '按样本绝对偏差均值',
            icon: <Sigma className="h-3.5 w-3.5" />,
            tone: 'amber',
          },
          {
            label: '达标项目',
            value: String(withActual.filter((x) => x.ok).length),
            meta: '偏差落在该档误差带内',
            icon: <ShieldCheck className="h-3.5 w-3.5" />,
            tone: 'green',
          },
          {
            label: '待回填实测',
            value: String(rows.length - withActual.length),
            meta: '缺过磅数据，暂不进校准',
            icon: <FileWarning className="h-3.5 w-3.5" />,
            tone: 'purple',
          },
        ]}
      />

      <Card
        title="预估 vs 实测"
        right={<span className="text-[11px] text-muted-foreground">用于校准参数库与误差基准</span>}
      >
        <Table heads={['项目', '资料完整度', '预估金属量', '实测过磅', '偏差', '判定', '校准动作']}>
          {rows.map((p) => {
            const c = calc(p);
            return (
              <tr key={p.id} className="hover:bg-[#FAF8F4]">
                <td className="max-w-[300px] px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => onOpen(p.id)}
                    className="line-clamp-1 text-left text-[13px] font-semibold text-navy-900 hover:underline"
                  >
                    {p.name}
                  </button>
                  <div className="mt-1 truncate text-[11px] text-muted-foreground">{p.customer}</div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {p.completeness == null ? '—' : `${p.completeness}%`}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{c.est == null ? '—' : `${(c.est / 1000).toLocaleString('zh-CN')} t`}</td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {editing === p.id ? (
                    <span className="inline-flex items-center gap-1">
                      <input
                        autoFocus
                        value={kgInput}
                        onChange={(e) => setKgInput(e.target.value)}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter') {
                            const kg = Number(kgInput);
                            if (kg > 0) await onWeigh(p.id, kg, '当前账号');
                            setEditing(null);
                            setKgInput('');
                          }
                          if (e.key === 'Escape') setEditing(null);
                        }}
                        placeholder="kg"
                        className="h-7 w-[90px] rounded border border-navy-900/[0.15] px-1.5 text-[12px] tabular-nums"
                      />
                      <button
                        type="button"
                        className="text-[11px] text-primary hover:underline"
                        onClick={async () => {
                          const kg = Number(kgInput);
                          if (kg > 0) await onWeigh(p.id, kg, '当前账号');
                          setEditing(null);
                          setKgInput('');
                        }}
                      >
                        保存
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(p.id);
                        setKgInput('');
                      }}
                      className="hover:underline"
                      title="点击回填过磅实测值（kg）"
                    >
                      {c.actual == null ? (
                        <span className="text-muted-foreground">未回填 · 点击录入</span>
                      ) : (
                        `${(c.actual / 1000).toLocaleString('zh-CN')} t`
                      )}
                    </button>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {c.dev == null ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <span className={c.ok ? 'text-emerald-700' : 'text-orange-800'}>
                      {c.dev > 0 ? '+' : ''}
                      {(c.dev * 100).toFixed(1)}%
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  {c.dev == null ? (
                    /* 分清两种"没法判"：缺实测 → 待回填；缺预估（仅数量档）→ 无预估可比 */
                    <span className="text-[11px] text-muted-foreground">
                      {c.actual == null ? '待回填' : '无预估可比'}
                    </span>
                  ) : c.ok ? (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">达标</span>
                  ) : (
                    <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-orange-800">超差</span>
                  )}
                  {measured[p.id] != null && measured[p.id] > 1 && (
                    <div className="mt-1 text-[10px] text-muted-foreground">过磅记录 {measured[p.id]} 条</div>
                  )}
                </td>
                <td className="max-w-[260px] px-4 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                  {c.dev == null
                    ? c.actual == null
                      ? '待回填过磅数据后再校准'
                      : '该档只出数量，没有预估值可校准'
                    : c.ok
                      ? '参数库无需调整'
                      : attrs[p.id]
                        ? (
                          <div>
                            <div className="font-medium text-orange-800">超差归因：{attrs[p.id].text}</div>
                            <div className="mt-0.5">触发规则：{attrs[p.id].rule}</div>
                            <div className="mt-0.5">建议：{attrs[p.id].action}</div>
                          </div>
                        )
                        : '已记录超差，需复核该类型参数'}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="px-4 py-14 text-center text-xs text-muted-foreground">
                还没有归档项目。项目复核通过并完成过磅回填后，会出现在这里。
              </td>
            </tr>
          )}
        </Table>
        <div className="border-t border-navy-900/[0.06] px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
          偏差 =（预估 − 实测）/ 实测；判定标准为该档误差带（清单 ±10% / 图纸 ±20% / 老图纸 ±30%）。
          <b className="font-medium text-navy-900/75">没有过磅数据就不算偏差</b>——预估值自己跟自己比没有意义。
        </div>
      </Card>

      <Card title="误差收敛" right={<span className="text-[11px] text-muted-foreground">按校准样本批次</span>}>
        <div className="px-4 py-4">
          {withActual.length === 0 ? (
            <div className="text-[11px] leading-relaxed text-muted-foreground">
              还没有可用于收敛分析的样本。每完成一个项目并回填过磅数据，这里会显示偏差随批次的变化。
            </div>
          ) : (
            <>
              {/* EST-H04：柱高按「|偏差| ÷ 该项目误差带」归一（满格 100px = 该档误差带 100%），
                  与表格同一份 dev/band 计算，达标柱不高于满格线、超差柱溢出满格线 */}
              <div className="relative flex h-[132px] items-end gap-3 border-b border-navy-900/[0.12] pb-0.5">
                <div className="pointer-events-none absolute inset-x-0 bottom-[100px] border-t border-dashed border-emerald-600/40" />
                <span className="pointer-events-none absolute right-0 bottom-[102px] text-[10px] text-emerald-700">满格 = 该档误差带</span>
                {withActual.map((x) => {
                  const bandPct = ((x.band ?? 0.1) * 100) || 10;
                  const devPct = Math.abs((x.dev as number) * 100);
                  const h = Math.max(6, Math.min(118, (devPct / bandPct) * 100));
                  return (
                    <div key={x.p.id} className="flex min-w-0 flex-1 flex-col items-center gap-1.5" title={`${x.p.name} · 偏差 ${devPct.toFixed(1)}%（±${bandPct.toFixed(0)}%）`}>
                      <span className={cn('text-[11px] tabular-nums', x.ok ? 'text-emerald-700' : 'text-amber-700')}>
                        {devPct.toFixed(1)}% / ±{bandPct.toFixed(0)}%
                      </span>
                      <div
                        className={cn('mx-auto w-full max-w-[48px] rounded-t', x.ok ? 'bg-primary' : 'bg-amber-500')}
                        style={{ height: `${h}px` }}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="mt-1 flex gap-3">
                {withActual.map((x) => (
                  <span key={x.p.id} className="min-w-0 flex-1 truncate text-center text-[10px] text-muted-foreground" title={x.p.name}>
                    {x.p.customer}
                  </span>
                ))}
              </div>
              <div className="mt-3 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-muted-foreground">
                柱高 = |偏差| ÷ 该项目误差带 × 100px（与表格偏差同源）；绿色为落在误差带内的样本（柱高 ≤ 满格线），琥珀色为超差样本（柱高溢过满格线），需复核该类型参数后再用于同类项目报价。
              </div>
            </>
          )}
        </div>
      </Card>

      <Card title="参数变更记录（EST-H02）" right={<span className="text-[11px] text-muted-foreground">改参数自动留痕</span>}>
        {pchgErr ? (
          <div className="px-4 py-3 text-[11px] text-destructive">读取失败：{pchgErr}</div>
        ) : pchanges == null ? (
          <div className="px-4 py-3 text-[11px] text-muted-foreground">读取参数变更记录…</div>
        ) : pchanges.length === 0 ? (
          <div className="px-4 py-3 text-[11px] text-muted-foreground">还没有参数变更记录；在知识库改材质参数占比后会自动记录旧值/新值/操作人。</div>
        ) : (
          <Table heads={['时间', '参数', '字段', '旧值 → 新值', '操作人']}>
            {pchanges.map((c) => (
              <tr key={c.id}>
                <td className="whitespace-nowrap px-4 py-2 text-[11px] tabular-nums text-navy-900/60">{c.at.slice(0, 16).replace('T', ' ')}</td>
                <td className="px-4 py-2 text-[12px] font-medium text-navy-900">{c.paramName}</td>
                <td className="px-4 py-2 text-[11px] text-navy-900/70">{c.field}</td>
                <td className="px-4 py-2 text-[11px] tabular-nums text-navy-900/75">{c.oldValue ?? '—'} → {c.newValue ?? '—'}</td>
                <td className="px-4 py-2 text-[11px] text-navy-900/60">{c.by}</td>
              </tr>
            ))}
          </Table>
        )}
        <div className="border-t border-navy-900/[0.06] px-4 py-2 text-[11px] leading-relaxed text-muted-foreground">
          改参数会按新占比联动重算在估项目（KB-05），每条变更旧值/新值/操作人留痕，可追溯误差来源。
        </div>
      </Card>
    </div>
  );
}

/* ── 核算抽屉（768px，和 BidDrawer 同宽同结构）────────────────────────── */
function MatDrawer({
  p,
  verIdx,
  onVerIdx,
  onClose,
  onOpenDetail,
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
  /** 打开全宽估算工作台（资料/构件/影像校验/汇总都在那边，抽屉塞不下） */
  onOpenDetail: () => void;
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
            {[p?.customer, FEATURE.matSourceVersionCols && p?.source ? `${p.source} ${cur?.v ?? ''}` : null, p?.updatedAt ? `${p.updatedAt} 更新` : null]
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
                {p.source === '待传' ? `· 本项目还没有资料，传${FEATURE.matPhotoChannel ? '清单/照片/图纸' : '清单/图纸'}` : '· 补传资料会按新资料重算'}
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

        {/* ① 版本切换：已屏蔽（FEATURE.matSourceVersionCols 改回 true 即恢复） */}
        {FEATURE.matSourceVersionCols && p && p.versions.length > 1 && (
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
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-bronze-600/25 bg-bronze-600/[0.04] px-3 py-2">
              <span className="flex-1 text-[11px] leading-relaxed text-navy-900/65">
                资料清单、图纸版本差异、构件逐条、影像校验、材质参数与分材质汇总，在工作台里一次看完。
              </span>
              <Button
                size="sm"
                variant="outline"
                className="flex-none"
                onClick={() => {
                  /* 先关抽屉再开工作台。两个 Sheet 同时 open 会并排铺成两块，
                     宽屏下工作台被挤到 384px、tab 还被挤出视口——必须顺序切换。 */
                  onClose();
                  window.setTimeout(onOpenDetail, 0);
                }}
              >
                完整估量报告
              </Button>
            </div>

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
          {FEATURE.matWordExport && (
            <Button size="sm" disabled title="演示版：正式 docx 导出待接 materials.db">
              下载 docx
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
