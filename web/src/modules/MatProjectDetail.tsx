// 估量工作台：一个物料估量项目的全过程（资料 → 版本 → 构件 → 影像校验 → 参数 → 汇总）
//
// 为什么单开一个工作台，而不是把 6 个 tab 塞进 MatDrawer：
//   抽屉宽 480px，构件清单 8 列和航拍分区根本塞不下。两层分工清楚——
//   台账行尾的抽屉看"这个项目现在什么状态"，这里看"这个数是怎么算出来的"。
//
// ★ 演示态（2026-12-14 Q5 决策）：
//   本页的 AI 解析、影像识别、材质推断结果来自 materials-data.json 的静态数据，
//   不是真实的 dxf / 图像解析产物。每个 tab 底部都有声明，字段级有「推断」标记。
//   对外讲的时候不能把这里的东西说成"系统已经能自动解析图纸"。
//
// ★ 口径（不许改）：误差档位来自 mat-shared.ts 的 CONF/BAND，即客户 12-10 确认的
//   ±10 / ±20 / ±30。原型里的 ±5–8 / ±10–15 / ±6.1% 没有过磅数据支撑，一律不用。

import { Fragment, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardCheck, FileStack, FileText, Grid3x3, Image, LayoutDashboard, Sigma, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, Table, Tag } from './ModuleUI';
import { BAND, CAN_QUOTE, CONF } from './mat-shared';
import type { MatProject } from './MaterialsPage';
import { withBasePath } from '@/utils/url';
import { FEATURE } from './feature-mask';

/* 四个 tab（2026-12-14 拍板）：
   估量工作台 / 资料与图纸解析 / 影像校验 / 估量报告。
   由原先六块合并：资料+版本差异+构件清单 → 资料与图纸解析；参数库+汇总 → 估量报告。
   合并依据是「输入 → 校验 → 出数」：前三块都回答"图纸里解析出了什么"，
   后两块都回答"最后这个数是多少、凭什么"。 */
export type TabKey = 'workbench' | 'parse' | 'vision' | 'report';

export const TABS: { key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'workbench', label: '估量工作台', icon: LayoutDashboard },
  { key: 'parse', label: '资料识别与估量报告', icon: FileStack },
  { key: 'vision', label: '影像校验', icon: Image },
  { key: 'report', label: '估量报告', icon: Sigma },
];

const MATS = [
  { key: 'steelKg', label: '钢' },
  { key: 'copperKg', label: '铜' },
  { key: 'aluminumKg', label: '铝' },
  { key: 'stainlessKg', label: '不锈钢' },
] as const;

/** 字段级「推断」标（业务标记，不是演示标记）：材质/型号靠推断出来的行必须可识别 */
function Inferred() {
  return (
    <span className="ml-1.5 inline-flex rounded bg-navy-900/[0.05] px-1.5 py-[1px] align-middle text-[10px] text-navy-900/55">
      推断
    </span>
  );
}

const ton = (kg: number | null | undefined): string => {
  if (kg == null) return '未出数';
  const t = kg / 1000;
  if (t >= 1000) return `${Math.round(t).toLocaleString('zh-CN')} t`;
  /* 10 t 以下保留两位（推断出来的公斤级数字舍到 0.1 t 会让各项相加对不上合计） */
  return t >= 10 ? `${t.toFixed(0)} t` : `${t.toFixed(2)} t`;
};

/**
 * 估量详情页（整页，不再是右侧弹层）。
 *
 * 2026-12-14 结构拍板：物料估量 = 列表页 + 详情页，与招投标同构：
 *   列表：物料估量 ｜ 估量台账 · 历史项目
 *   详情：物料估量 ｜ ← 返回估量台账 ｜ 项目名 ｜ 估量工作台 · 资料与图纸解析 · 影像校验 · 估量报告
 * 做成整页而不是 Sheet 的原因：六个 tab 的信息量本来就塞不进抽屉，
 * 而且"列表 → 详情"是同一个应用的层级，不该伪装成浮层。
 */
export default function MatProjectDetail({
  project,
  tab,
  onChanged,
}: {
  project: MatProject;
  tab: TabKey;
  /** 调用了服务端变更（冲突确认等）后通知列表刷新 */
  onChanged?: () => void;
}) {
  const band = BAND[project.confidence];
  const conf = CONF[project.confidence];
  const quote = CAN_QUOTE[project.confidence];
  const files = project.files ?? [];
  const components = project.components ?? [];
  const conflicts = project.conflicts ?? [];
  const zones = project.zones ?? [];
  const nameplates = project.nameplates ?? [];
  const params = project.params ?? [];
  const traces = project.traces ?? [];
  const openConflicts = conflicts.filter((c) => !c.resolved);
  const totalKg = MATS.reduce((s, m) => s + (project[m.key] ?? 0), 0);

  const range = (kg: number) => {
    if (band == null) return null;
    return [Math.round(kg * (1 - band)), Math.round(kg * (1 + band))];
  };

  return (
    <div>
      {/* 导航由 MaterialsPage 统一渲染（页面只能有一条横条），这里只出内容 */}
      {/* 对象条：客户 / 来源 / 四项关键指标，一屏回答"这个数能不能用" */}
      <div className="mb-3 rounded-xl border border-navy-900/[0.08] bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold leading-snug text-navy-900">{project.name}</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span>{project.customer}</span>
              {/* 已屏蔽：来源文案（FEATURE.matSourceVersionCols 改回 true 即恢复） */}
              {FEATURE.matSourceVersionCols && <span>{project.source}</span>}
              <span className="tabular-nums">更新 {project.updatedAt}</span>
              {project.bidProjectKey && (
                /* NAV-04：跨应用反向跳转 —— 从投标转来的项目，一键回招投标台账 */
                <a href="/leads" className="font-medium text-primary hover:underline">
                  来自投标项目 · 回招投标 →
                </a>
              )}
            </div>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 items-stretch gap-3 border-t border-navy-900/[0.06] pt-3 sm:grid-cols-4">
          <div>
            <div className="text-[11px] font-medium text-muted-foreground">资料完整度</div>
            <div className="mt-1.5 text-[22px] font-bold leading-none tabular-nums text-navy-900">
              {project.completeness == null ? '—' : `${project.completeness}%`}
            </div>
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {project.completeness == null ? '未统计' : '资料齐全度'}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-muted-foreground">置信度档位</div>
            <div className="mt-2">
              <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${conf.cls}`}>
                {conf.label}
              </span>
            </div>
            <div className="mt-1.5 text-[11px] text-muted-foreground">{conf.short}</div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-muted-foreground">预估金属总量</div>
            <div className="mt-1.5 text-[22px] font-bold leading-none tabular-nums text-navy-900">
              {totalKg > 0 ? ton(totalKg) : '—'}
            </div>
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {totalKg > 0 ? '铜 + 钢 + 铝 + 不锈钢' : '未出数'}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-muted-foreground">能不能报价</div>
            <div className={`mt-1.5 text-[17px] font-semibold leading-tight ${quote ? 'text-emerald-700' : 'text-orange-800'}`}>
              {quote ? '可报价' : '不可报价'}
            </div>
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {quote ? `误差 ±${band == null ? '—' : (band * 100).toFixed(0)}%，可作前置报价` : '缺含量或超 ±30%'}
            </div>
          </div>
        </div>
      </div>

      {/* 内容：tab。2026-12-16 起「资料与图纸解析」与「估量报告」合成一个页签，单列自上而下：
          上传资料 → 资料清单 → 估量报告（不再左右分栏；解析完直接往下看报告）。
          FEATURE.matMergeParseReport 改回 false 即恢复两个独立 tab。 */}
      <div className="space-y-3">
        {tab === 'workbench' && FEATURE.matWorkbenchTab && (
          <WorkbenchSummary project={project} totalKg={totalKg} band={band} files={files} components={components} zones={zones} conflicts={conflicts} />
        )}
        {(tab === 'parse' || tab === 'report') && FEATURE.matMergeParseReport && (
          <>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-navy-900/[0.08] bg-[#FAF8F4]/60 px-3 py-2">
              <span className="text-[11px] font-medium text-navy-900/55">本页顺序</span>
              {[
                { id: 'mat-upload', label: '上传资料' },
                { id: 'mat-files', label: '资料清单' },
                { id: 'mat-report', label: '估量报告' },
              ].map((a, i) => (
                <Fragment key={a.id}>
                  {i > 0 && <span className="text-navy-900/25">→</span>}
                  <button
                    type="button"
                    onClick={() => document.getElementById(a.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                    className="rounded-md px-2 py-0.5 text-[11px] font-medium text-navy-900/70 transition-colors hover:bg-navy-900/[0.05] hover:text-navy-900"
                  >
                    {a.label}
                  </button>
                </Fragment>
              ))}
            </div>
            <div className="min-w-0 space-y-3">
              <TabFiles project={project} files={files} onChanged={onChanged} />
            </div>
            <div id="mat-report" className="scroll-mt-4 min-w-0 space-y-3 pt-1">
              <div className="flex items-center gap-2 pt-1">
                <span className="h-4 w-[3px] rounded bg-navy-900/40" />
                <span className="text-[13px] font-semibold text-navy-900">估量报告</span>
                <span className="h-px flex-1 bg-navy-900/[0.08]" />
              </div>
              <TabReport project={project} traces={traces} band={band} range={range} totalKg={totalKg} onChanged={onChanged} />
              <TabParams project={project} params={params} />
            </div>
          </>
        )}
        {tab === 'parse' && !FEATURE.matMergeParseReport && (
          <>
            <TabFiles project={project} files={files} onChanged={onChanged} />
            {/* 已屏蔽（FEATURE.matVersionsCard / matComponentsCard 改回 true 即恢复）：
                早期图纸解析链路的「图纸版本」「构件清单」，方案A上传后没有数据来源，新项目是空态 */}
            {FEATURE.matVersionsCard && <TabVersions project={project} />}
            {FEATURE.matComponentsCard && <TabComponents project={project} components={components} />}
          </>
        )}
        {tab === 'vision' && (
          <TabVision projectId={project.id} zones={zones} nameplates={nameplates} conflicts={conflicts} openCount={openConflicts.length} files={files} onChanged={onChanged} />
        )}
        {tab === 'report' && !FEATURE.matMergeParseReport && (
          <>
            <TabReport project={project} traces={traces} band={band} range={range} totalKg={totalKg} onChanged={onChanged} />
            <TabParams project={project} params={params} />
          </>
        )}
      </div>

      <div className="mt-3 border-t border-navy-900/[0.06] pt-3 text-[11px] leading-relaxed text-navy-900/45">
        误差档位沿用 2026-12-10 确认口径（±10 / ±20 / ±30），未经实物过磅校准，不作为结算依据；
        材质带「推断」标记的构件，建议现场拆机核验后再进报价。
      </div>
    </div>
  );
}

/* 估量工作台：这一页回答"这个项目现在到哪一步、下一步做什么"。
   不放新指标，只把已有的四路输入（资料 / 构件 / 影像 / 冲突）并排摊开。 */
function WorkbenchSummary({
  project,
  totalKg,
  band,
  files,
  components,
  zones,
  conflicts,
}: {
  project: MatProject;
  totalKg: number;
  band: number | null;
  files: NonNullable<MatProject['files']>;
  components: NonNullable<MatProject['components']>;
  zones: NonNullable<MatProject['zones']>;
  conflicts: NonNullable<MatProject['conflicts']>;
}) {
  const okFiles = files.filter((f) => f.ok).length;
  const openConf = conflicts.filter((c) => !c.resolved).length;
  const fromVision = components.filter((c) => c.origin === '影像').length;
  const inferred = components.filter((c) => c.inferred).length;

  const steps = [
    {
      icon: Grid3x3,
      title: '估量进度',
      num: `${components.length}`,
      unit: '条构件',
      note: `全量 ${project.deviceCount.toLocaleString('zh-CN')} 台设备`,
    },
    {
      icon: FileStack,
      title: '资料识别',
      num: `${okFiles}/${files.length || 0}`,
      unit: '份已识别',
      note: files.length === 0 ? '还没有登记资料' : files.length - okFiles > 0 ? `${files.length - okFiles} 份待补` : '资料齐全',
    },
    {
      icon: Image,
      title: '影像校验',
      num: `${zones.length}`,
      unit: '个分区',
      note: fromVision > 0 ? `${fromVision} 条构件来自影像` : '未使用影像来源',
    },
    {
      icon: ClipboardCheck,
      title: '待核事项',
      num: `${openConf}`,
      unit: '项冲突',
      note: inferred > 0 ? `${inferred} 条材质靠推断` : '无推断项',
    },
  ];

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {steps.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.title} className="rounded-xl border border-navy-900/[0.08] bg-white px-4 py-3 shadow-sm">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Icon className="h-3.5 w-3.5" />
                {s.title}
              </div>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span className="text-[22px] font-bold leading-none tabular-nums text-navy-900">{s.num}</span>
                <span className="text-[11px] text-muted-foreground">{s.unit}</span>
              </div>
              <div className="mt-1.5 text-[11px] text-muted-foreground">{s.note}</div>
            </div>
          );
        })}
      </div>

      <Card title="估量结论" right={<span className="text-[11px] text-muted-foreground">按当前资料形态</span>}>
        <div className="space-y-3 px-4 py-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <span className="text-muted-foreground">
              预估金属总量 <b className="text-[15px] font-semibold tabular-nums text-navy-900">{totalKg > 0 ? ton(totalKg) : '未出数'}</b>
            </span>
            {band != null && totalKg > 0 && (
              <span className="text-muted-foreground">
                区间{' '}
                <b className="tabular-nums text-navy-900">
                  {ton(Math.round(totalKg * (1 - band)))} – {ton(Math.round(totalKg * (1 + band)))}
                </b>
              </span>
            )}
            <span className="text-muted-foreground">
              估算成本 <b className="tabular-nums text-navy-900">{project.costYuan == null ? '未出数' : `${(project.costYuan / 10000).toFixed(2)} 万`}</b>
            </span>
          </div>
          <div className="rounded-lg border border-navy-900/[0.08] bg-[#FAF8F4] px-4 py-3 text-[11px] leading-relaxed text-navy-900/70">
            {project.note || '暂无说明。'}
            {project.caveat && <span className="ml-1 text-orange-800">⚠ {project.caveat}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>下一步：</span>
            {okFiles < files.length && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">补传资料</span>}
            {openConf > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">处理 {openConf} 项冲突</span>}
            {inferred > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">拆机核验 {inferred} 条材质</span>}
            {okFiles === files.length && openConf === 0 && inferred === 0 && (
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">资料已齐，可出报告</span>
            )}
          </div>
        </div>
      </Card>
    </>
  );
}

/* ── tab1 资料 ─────────────────────────────────────────────────────────── */
function TabFiles({ project, files, onChanged }: { project: MatProject; files: NonNullable<MatProject['files']>; onChanged?: () => void }) {
  /* 2026-12-16 第二版：上传只登记（可多次累加），点「开始评估」把清单当前待评估资料一次交核算专家；
     可删除页面上传行、可重新评估；结果逐份回写资料清单 */
  const [upBusy, setUpBusy] = useState(false);
  const [upErr, setUpErr] = useState<string | null>(null);
  const [upRes, setUpRes] = useState<{ added: number } | null>(null);
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalErr, setEvalErr] = useState<string | null>(null);
  const [delBusy, setDelBusy] = useState<string | null>(null);
  /* 资料清单逐份展开：展开后看核算专家的识别项、置信度、依据与缺口（不另开一块重复展示） */
  const [openFile, setOpenFile] = useState<string | null>(null);
  /* 缩略图点开看大图 */
  const [zoom, setZoom] = useState<{ src: string; name: string } | null>(null);
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoom(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);
  /** 资料清单缩略图：有 preview 的显示图片（点开看大图），非图片 / 无图显示占位图标 */
  const thumbOf = (f: { name: string; preview?: string }) => {
    const src = f.preview ? withBasePath(f.preview) : '';
    if (src) {
      return (
        <button
          type="button"
          onClick={() => setZoom({ src, name: f.name })}
          title="点击看大图"
          className="group block h-11 w-16 overflow-hidden rounded-md border border-navy-900/[0.10] bg-navy-900/[0.03]"
        >
          <img src={src} alt={f.name} loading="lazy" className="h-full w-full object-cover transition group-hover:scale-[1.04]" />
        </button>
      );
    }
    return (
      <span className="flex h-11 w-16 items-center justify-center rounded-md border border-dashed border-navy-900/[0.12] bg-navy-900/[0.02] text-navy-900/30" title="该资料无图片预览">
        <FileText className="h-4 w-4" />
      </span>
    );
  };
  const upRef = useRef<HTMLInputElement | null>(null);
  /** 资料清单里每行的评估状态：页面上传行按 state；内置演示资料没有 state，按 ok 推断 */
  const stateOf = (f: { ok: boolean; state?: 'pending' | 'done' | 'failed' }) => f.state ?? (f.ok ? 'done' : 'failed');
  const ups = files.filter((f) => f.source === '页面上传');
  const pendingCount = ups.filter((f) => stateOf(f) !== 'done').length;
  const okCount = files.filter((f) => f.ok).length;
  const gaps = files.filter((f) => !f.ok && stateOf(f) !== 'pending');
  /* EST-D05 图纸质量兜底：服务端按文件质量判定是否拒绝出量（不靠前端猜） */
  const [quality, setQuality] = useState<{ canEstimate: boolean; verdict: string; checks: { key: string; name: string; ok: boolean; level?: string; detail: string }[] } | null>(null);
  /* PERF-02 批量解析图纸（DXF）：多选 → 一次请求 → 图层/实体/块参照统计 */
  type DxfRow = { name: string; ok: boolean; size?: number; layers?: number; entities?: number; inserts?: number; note?: string };
  const [dxfBusy, setDxfBusy] = useState(false);
  const [dxfRes, setDxfRes] = useState<{ summary: string; elapsedMs: number; rows: DxfRow[] } | null>(null);
  const [dxfErr, setDxfErr] = useState<string | null>(null);
  const readB64 = (f: File) =>
    new Promise<string>((resolve, reject) => {
      const rd = new FileReader();
      rd.onload = () => resolve(String(rd.result));
      rd.onerror = () => reject(new Error('读取文件失败'));
      rd.readAsDataURL(f);
    });
  const parseDxfs = async (list: FileList | null) => {
    if (!list || !list.length) return;
    setDxfBusy(true);
    setDxfErr(null);
    try {
      const files = await Promise.all(Array.from(list).map(async (f) => ({ name: f.name, dataBase64: await readB64(f) })));
      const r = await fetch(withBasePath('/mat-api/drawings/parse'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setDxfRes(j);
    } catch (e) {
      setDxfErr((e as Error).message);
    } finally {
      setDxfBusy(false);
    }
  };
  useEffect(() => {
    let alive = true;
    fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/quality`), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive && j && j.canEstimate != null) setQuality(j);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [project.id]);
  const doUpload = async (list: FileList | null) => {
    if (!list || !list.length) return;
    const picked = Array.from(list);
    setUpBusy(true);
    setUpErr(null);
    setUpRes(null);
    setEvalErr(null);
    try {
      const payload = await Promise.all(
        picked.map(async (f) => ({ name: f.name, mime: f.type, dataBase64: await readB64(f) })),
      );
      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/uploads`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files: payload }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setUpRes({ added: Number(j.added) || picked.length });
      onChanged?.();
    } catch (e) {
      setUpErr((e as Error).message);
    } finally {
      setUpBusy(false);
    }
  };
  /** 开始评估：all=false 只评估待评估/未识别的那几份；all=true 把当前清单全部上传资料重新评估 */
  const doEvaluate = async (all: boolean) => {
    setEvalBusy(true);
    setEvalErr(null);
    try {
      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/uploads/evaluate`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(all ? { all: true } : {}),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      onChanged?.();
      if (!all) { /* 评估后清掉“已登记待评估”提示 */ setUpRes(null); }
    } catch (e) {
      setEvalErr((e as Error).message);
    } finally {
      setEvalBusy(false);
    }
  };
  const doDelete = async (fid: string) => {
    setDelBusy(fid);
    setEvalErr(null);
    try {
      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/uploads/${encodeURIComponent(fid)}`), { method: 'DELETE' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      if (openFile === fid) setOpenFile(null);
      onChanged?.();
    } catch (e) {
      setEvalErr((e as Error).message);
    } finally {
      setDelBusy(null);
    }
  };
  const uploadCard = (
    <Card title="上传资料 / 现场照片" right={<span className="text-[11px] text-muted-foreground">上传只登记 · 在下方「资料清单」点「开始识别」统一识别</span>}>
      <div className="space-y-2.5 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className={`inline-flex h-8 cursor-pointer items-center rounded-md border border-navy-900/[0.12] bg-white px-3 text-[12px] font-medium text-navy-900/80 hover:bg-navy-900/[0.03] ${upBusy ? 'pointer-events-none opacity-60' : ''}`}>
            {upBusy ? '上传中…' : '选择文件上传'}
            <input
              ref={upRef}
              type="file"
              multiple
              accept=".csv,.tsv,.txt,.dxf,.png,.jpg,.jpeg,.webp"
              className="hidden"
              disabled={upBusy}
              onChange={(e) => {
                const picked = e.target.files;
                void doUpload(picked);
                e.target.value = '';
              }}
            />
          </label>
          <span className="text-[11px] text-muted-foreground">
            图片 png/jpg/webp（单张 ≤4MB）· 清单台账 csv/tsv/txt · DXF（ASCII）；资料清单最多保留 6 份上传资料，超出请先删除
          </span>
        </div>
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          上传不马上识别，只登记、落盘并生成缩略图；可多次上传累加。点下方资料清单的「开始识别」，把当前待识别资料一次性交给核算专家（图片数设备、认铭牌/柜号，不推金属重量），结果逐份写回资料清单。同名同内容覆盖原条，同名不同内容自动加序号保留两份。
        </div>
        {upErr && <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">{upErr}</div>}
        {upRes && (
          <div className="rounded-lg border border-emerald-200/70 bg-emerald-50/40 px-3 py-2 text-[11px] leading-relaxed text-navy-900/80">
            已登记 {upRes.added} 份（待识别）。请在下方「资料清单」点「开始识别」一起识别。
          </div>
        )}
      </div>
    </Card>
  );
  if (files.length === 0) {
    return (
      <>
        <div id="mat-upload" className="scroll-mt-4 space-y-3">{uploadCard}</div>
        <div id="mat-files" className="scroll-mt-4">
        <Card title="资料清单">
          <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">
            这个项目还没登记资料。从上方上传图片或清单/台账/图纸后，这里会出现每份资料的识别结果。
          </div>
        </Card>
        </div>
      </>
    );
  }
  return (
    <>
      <div id="mat-upload" className="scroll-mt-4 space-y-3">
        {uploadCard}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg bg-navy-900/[0.03] px-3 py-2 text-[11px] text-navy-900/70">
        <span>
          资料完整度 <b className="text-navy-900">{project.completeness ?? '—'}%</b>
        </span>
        <span>
          已识别 <b className="text-navy-900">{okCount}/{files.length}</b> 份
        </span>
        {pendingCount > 0 && <span className="text-amber-700">{pendingCount} 份待识别</span>}
        {gaps.length > 0 && <span className="text-orange-800">{gaps.length} 项待补</span>}
      </div>
      <div id="mat-files" className="scroll-mt-4">
      <Card
        title="资料清单"
        right={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="hidden text-[11px] text-muted-foreground sm:inline">点行展开识别明细</span>
            <Button size="sm" disabled={evalBusy || pendingCount === 0} onClick={() => void doEvaluate(false)}>
              {evalBusy ? '识别中…' : `开始识别${pendingCount ? `（${pendingCount} 份）` : ''}`}
            </Button>
            <Button variant="outline" size="sm" disabled={evalBusy || ups.length === 0} onClick={() => void doEvaluate(true)}>
              重新识别
            </Button>
          </div>
        }
      >
        {evalBusy && (
          <div className="whitespace-normal border-b border-navy-900/[0.06] bg-amber-50/60 px-4 py-2 text-[11px] leading-relaxed text-amber-800">
            核算专家正在识别当前待评估资料…（最多 6 份一起识别，约 30–90 秒；可稍候，完成后自动刷新）
          </div>
        )}
        {evalErr && (
          <div className="whitespace-normal border-b border-destructive/20 bg-destructive/5 px-4 py-2 text-[11px] leading-relaxed text-destructive">{evalErr}</div>
        )}
        <Table heads={['缩略图', '文件', '版本', '类型', 'AI 识别结果', '状态', '操作']}>
          {files.map((f) => {
            const st = stateOf(f);
            const detail = !!(f.items?.length || f.note);
            const fid = f.id || f.name;
            const open = openFile === fid;
            const deletable = f.source === '页面上传' && !!f.id;
            return (
              <Fragment key={fid}>
                <tr className={st === 'failed' ? 'bg-amber-50/40' : ''}>
                  <td className="px-4 py-2">{thumbOf(f)}</td>
                  <td className="px-4 py-2.5 text-[12px] text-navy-900">
                    {detail ? (
                      <button
                        type="button"
                        onClick={() => setOpenFile(open ? null : fid)}
                        aria-expanded={open}
                        className="flex items-center gap-1 text-left hover:text-primary"
                      >
                        {open ? <ChevronDown className="h-3.5 w-3.5 flex-none text-navy-900/50" /> : <ChevronRight className="h-3.5 w-3.5 flex-none text-navy-900/50" />}
                        <span>{f.name}</span>
                      </button>
                    ) : (
                      f.name
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-navy-900/60">{f.version}</td>
                  <td className="px-4 py-2.5"><Tag text={f.kind} /></td>
                  <td className={`px-4 py-2.5 text-[12px] ${st === 'pending' ? 'text-navy-900/50' : 'text-navy-900/75'}`}>
                    {f.result}
                  </td>
                  <td className="px-4 py-2.5">
                    {st === 'pending' ? (
                      <span className="text-[11px] text-amber-700">待识别</span>
                    ) : st === 'done' ? (
                      <span className="text-[11px] text-emerald-700">已识别</span>
                    ) : (
                      <span className="text-[11px] text-orange-800">{f.source === '页面上传' ? '未识别' : '待补'}</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {deletable ? (
                      <button
                        type="button"
                        disabled={delBusy === f.id || evalBusy}
                        onClick={() => void doDelete(f.id!)}
                        className="text-[11px] text-navy-900/45 hover:text-destructive disabled:opacity-40"
                      >
                        {delBusy === f.id ? '删除中…' : '删除'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-navy-900/25">—</span>
                    )}
                  </td>
                </tr>
                {open && detail && (
                  <tr className="bg-[#FAF8F4]/60">
                    <td colSpan={7} className="px-4 py-3">
                      {!!f.items?.length && (
                        <ul className="space-y-1.5">
                          {f.items.slice(0, 30).map((it, i) => (
                            <li key={i} className="text-[11px] leading-relaxed text-navy-900/75">
                              <b className="font-medium text-navy-900/90">{it.label || '识别项'}</b>
                              {it.count != null ? ` × ${it.count}` : ''}
                              {it.confidence != null ? ` · 置信度 ${(it.confidence * 100).toFixed(0)}%` : ''}
                              {it.basis ? ` · ${it.basis}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                      {f.note && <div className="mt-1.5 text-[11px] leading-relaxed text-orange-800">缺口：{f.note}</div>}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </Table>
      </Card>
      </div>
      {/* 已屏蔽：批量解析图纸（DXF）——旧原型，结果不写回；上传统一走「上传资料 / 现场照片」一个入口。
          FEATURE.matDxfBatchCard 改回 true 即恢复。 */}
      {FEATURE.matDxfBatchCard && (
      <Card
        title="批量解析图纸（DXF）"
        right={
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">多选一次解析 · 本地读取图层/实体，不依赖引擎</span>
            <label className="inline-flex h-7 cursor-pointer items-center rounded-md border border-navy-900/[0.12] bg-white px-2.5 text-[11px] font-medium text-navy-900/75 hover:bg-navy-900/[0.03]">
              {dxfBusy ? '解析中…' : '选择 DXF 文件'}
              <input
                type="file"
                multiple
                accept=".dxf"
                className="hidden"
                disabled={dxfBusy}
                onChange={(e) => {
                  const picked = e.target.files;
                  void parseDxfs(picked);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        }
      >
        <div className="px-4 py-3">
          {dxfErr && <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">解析失败：{dxfErr}</div>}
          {!dxfRes && !dxfErr && (
            <div className="text-[11px] leading-relaxed text-muted-foreground">
              可一次选择多份 .dxf（ASCII），服务端逐份统计图层数、实体数、块参照与文字条数；二进制 DXF 如实提示不支持。
            </div>
          )}
          {dxfRes && (
            <>
              <div className="text-[12px] font-medium text-navy-900">{dxfRes.summary}</div>
              <Table heads={['文件', '大小', '图层', '实体', '块参照', '结果说明']}>
                {dxfRes.rows.map((r) => (
                  <tr key={r.name} className={r.ok ? '' : 'bg-amber-50/40'}>
                    <td className="px-4 py-2 text-[12px] text-navy-900">{r.name}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-[11px] tabular-nums text-navy-900/60">{r.size == null ? '—' : `${(r.size / 1024).toFixed(1)} KB`}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-[12px] tabular-nums text-navy-900/75">{r.layers ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-[12px] tabular-nums text-navy-900/75">{r.entities ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-[12px] tabular-nums text-navy-900/75">{r.inserts ?? '—'}</td>
                    <td className="px-4 py-2 text-[11px] text-navy-900/60">{r.note}</td>
                  </tr>
                ))}
              </Table>
            </>
          )}
        </div>
      </Card>
      )}

      {/* 已屏蔽：图纸质量兜底（FEATURE.matQualityCard 改回 true 即恢复） */}
      {FEATURE.matQualityCard && quality && (
        <Card
          title="图纸质量兜底"
          right={
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${quality.canEstimate ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
              {quality.canEstimate ? '通过' : '拒绝出量 · 转人工'}
            </span>
          }
        >
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-navy-900">{quality.verdict}</div>
            <ul className="mt-2 space-y-1.5">
              {quality.checks.map((c) => (
                <li key={c.key} className="flex items-start gap-2 text-[11px] leading-relaxed">
                  <span className={`mt-1.5 h-1.5 w-1.5 flex-none rounded-full ${c.ok ? 'bg-emerald-600' : 'bg-rose-600'}`} />
                  <span className="text-navy-900/70">
                    <b className="font-medium text-navy-900/85">{c.name}</b>：{c.detail}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </Card>
      )}
      {gaps.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
          缺口提示：{gaps.map((g) => g.name).join('、')} —— 补齐后误差带可收窄，缺铭牌特写时铝/铜占比按同类均值推断。
        </div>
      )}
      {zoom && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-navy-900/60 p-6"
          onClick={() => setZoom(null)}
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
        >
          <div className="max-h-[92vh] max-w-[92vw] overflow-hidden rounded-xl bg-white p-3 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between gap-4 px-1">
              <span className="truncate text-[12px] font-medium text-navy-900">{zoom.name}</span>
              <button
                type="button"
                onClick={() => setZoom(null)}
                aria-label="关闭"
                className="rounded p-1 text-navy-900/60 hover:bg-navy-900/[0.05]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img src={zoom.src} alt={zoom.name} className="max-h-[78vh] max-w-full rounded-lg object-contain" />
          </div>
        </div>
      )}
    </>
  );
}

/* ── tab2 版本差异 ─────────────────────────────────────────────────────── */
function TabVersions({ project }: { project: MatProject }) {
  const versions = project.versions ?? [];
  const changes = (project.conflicts ?? []).filter((c) => c.kind !== 'material_check');
  if (versions.length === 0) {
    return (
      <Card title="图纸版本">
        <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">还没有图纸版本记录。</div>
      </Card>
    );
  }
  const latest = versions[versions.length - 1];
  return (
    <>
      <Card
        title="图纸版本"
        right={<span className="text-[11px] text-muted-foreground">最新 {latest.v} · {latest.label}</span>}
      >
        <Table heads={['版本', '类型', '收到', '设备数', '铜', '钢', '差异']}>
          {versions.map((v) => (
            <tr key={v.v}>
              <td className="px-4 py-2.5 text-[12px] font-medium text-navy-900">{v.v}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/70">{v.label}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/60">{v.receivedAt}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{v.deviceCount.toLocaleString('zh-CN')}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{ton(v.copperKg)}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{ton(v.steelKg)}</td>
              <td className="px-4 py-2.5 text-[11px] text-navy-900/55">{v.diff ?? '—'}</td>
            </tr>
          ))}
        </Table>
      </Card>
      {changes.length > 0 && (
        <Card title="变更明细" right={<><span className="text-[11px] text-muted-foreground">图纸 vs 现场</span></>}>
          <Table heads={['类型', '变更内容', '处理结果']}>
            {changes.map((c) => (
              <tr key={c.id}>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <Tag text={c.kind === 'site_only' ? '现场新增' : '图纸有·现场无'} warn={!c.resolved} />
                </td>
                <td className="px-4 py-2.5 text-[12px] leading-relaxed text-navy-900/80">{c.text}</td>
                <td className="px-4 py-2.5 text-[11px] leading-relaxed text-navy-900/60">{c.impact}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <p className="text-[11px] leading-relaxed text-navy-900/50">
        纸质手改、无版本号的图纸会标记为「无版本依据」，需人工确认后才并入构件清单。
      </p>
    </>
  );
}

/* ── tab3 构件清单 ─────────────────────────────────────────────────────── */
function TabComponents({ project, components }: { project: MatProject; components: NonNullable<MatProject['components']> }) {
  const [origin, setOrigin] = useState<'all' | '图纸' | '影像' | '台账'>('all');
  const rows = origin === 'all' ? components : components.filter((c) => c.origin === origin);
  if (components.length === 0) {
    return (
      <Card title="构件清单">
        <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">还没有构件清单。解析图纸后会在这里逐条列出。</div>
      </Card>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* 来源筛选：与顶部导航同一套标签规格（h-8 / px-3 / 13px），选中用 accent 底 */}
        <div className="flex items-center gap-1 rounded-lg border border-navy-900/[0.10] bg-white p-1">
          {(['all', '图纸', '影像', '台账'] as const).map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => setOrigin(o)}
              aria-pressed={origin === o}
              className={[
                'flex h-7 items-center rounded-md px-2.5 text-[12px] transition-colors',
                origin === o
                  ? 'bg-accent font-semibold text-accent-foreground'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              ].join(' ')}
            >
              {o === 'all' ? '全部来源' : o}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-muted-foreground">
            共 {project.deviceCount.toLocaleString('zh-CN')} 条 · 展示前 {rows.length} 条
          </span>
          <a
            href={withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/components/export.csv`)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-navy-900/[0.12] bg-white px-2.5 text-[11px] font-medium text-navy-900/75 hover:bg-navy-900/[0.03]"
          >
            导出构件清单 CSV（千条级）
          </a>
        </div>
      </div>
      <Card title="构件清单">
        <Table heads={['类型', '规格 / 型号', '数量', '来源', '图号', '材质判定', '参考单重']}>
          {rows.map((c) => (
            <tr key={c.id}>
              <td className="px-4 py-2.5 text-[12px] font-medium text-navy-900">{c.type}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/70">{c.spec}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-[12px] text-navy-900/75">
                {c.qty.toLocaleString('zh-CN')} {c.unit}
              </td>
              <td className="px-4 py-2.5">
                <Tag text={c.origin} warn={c.origin === '影像'} />
              </td>
              <td className="px-4 py-2.5 font-mono text-[11px] text-navy-900/50">{c.drawingNo ?? '—'}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">
                {c.material}
                {c.inferred && <Inferred />}
              </td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/65">{c.unitWeight}</td>
            </tr>
          ))}
        </Table>
      </Card>
      <p className="text-[11px] leading-relaxed text-navy-900/50">
        来源为「影像」的行是 AI 从照片编号推断的，没有图号可溯源；材质带「推断」标记的需现场拆机核验后才能进报价。
      </p>
    </>
  );
}

/* ── tab4 影像校验 ─────────────────────────────────────────────────────── */
function TabVision({
  projectId,
  zones,
  nameplates,
  conflicts,
  openCount,
  files,
  onChanged,
}: {
  projectId: string;
  onChanged?: () => void;
  zones: NonNullable<MatProject['zones']>;
  nameplates: NonNullable<MatProject['nameplates']>;
  conflicts: NonNullable<MatProject['conflicts']>;
  openCount: number;
  /** 资料清单：带 preview 的项（航拍图/铭牌照）在这里显示缩略图 */
  files: NonNullable<MatProject['files']>;
}) {
  const groups = [
    { kind: 'drawing_only' as const, label: '图纸有 · 现场无' },
    { kind: 'site_only' as const, label: '现场新增 · 图纸未更新' },
    { kind: 'material_check' as const, label: '材质需拆机核验' },
  ];
  /* EST-C04 冲突取值依据 + 确认计入（服务端会按影响文本把对应材质 kg 加到项目主数并留痕） */
  const [basis, setBasis] = useState<Record<string, string>>({});
  const [resolvedLocal, setResolvedLocal] = useState<Record<string, { basis: string; added?: { material: string; kg: number } | null; at: string }>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const resolve = async (cid: string) => {
    setBusyId(cid);
    try {
      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(projectId)}/conflicts/${encodeURIComponent(cid)}/resolve`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ basis: (basis[cid] || '').trim() || '客户现场确认计入' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setResolvedLocal((prev) => ({
        ...prev,
        [cid]: { basis: j.resolved?.basis || basis[cid] || '客户现场确认计入', added: j.resolved?.added ?? null, at: new Date().toISOString() },
      }));
      onChanged?.();
    } catch (e) {
      setResolvedLocal((prev) => ({ ...prev, [cid]: { basis: `失败：${(e as Error).message}`, added: null, at: new Date().toISOString() } }));
    } finally {
      setBusyId(null);
    }
  };
  if (zones.length === 0 && nameplates.length === 0 && conflicts.length === 0) {
    return (
      <Card title="影像校验">
        <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">
          这个项目没有影像资料。上传航拍、现场照片或巡检录像后可以跑双源校验。
        </div>
      </Card>
    );
  }
  return (
    <>
      {zones.length > 0 && (
        <Card title="航拍分区" right={<><span className="text-[11px] text-muted-foreground">按平面坐标落入区块</span></>}>
          {(() => {
            const aeroSrc = files.find((f) => /航拍/.test(f.name) && f.preview)?.preview;
            const photoSrc = files.find((f) => /现场照片|照片/.test(f.name) && f.preview)?.preview;
            if (!aeroSrc && !photoSrc) return null;
            return (
              <div className="grid gap-2 px-3 pt-3 sm:grid-cols-2">
                {aeroSrc && (
                  <figure className="overflow-hidden rounded-lg border border-navy-900/[0.08]">
                    <img src={withBasePath(aeroSrc)} alt="航拍正射影像" className="h-[168px] w-full object-cover" />
                    <figcaption className="bg-[#FAF8F4] px-3 py-1.5 text-[11px] text-muted-foreground">航拍正射影像 · 用于配准分区</figcaption>
                  </figure>
                )}
                {photoSrc && (
                  <figure className="overflow-hidden rounded-lg border border-navy-900/[0.08]">
                    <img src={withBasePath(photoSrc)} alt="现场照片" className="h-[168px] w-full object-cover" />
                    <figcaption className="bg-[#FAF8F4] px-3 py-1.5 text-[11px] text-muted-foreground">现场照片 · 设备清点</figcaption>
                  </figure>
                )}
              </div>
            );
          })()}
          <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3">
            {zones.map((z) => (
              <div key={z.code} className="rounded-lg border border-navy-900/[0.08] px-3 py-2">
                <div className="text-[12px] font-medium text-navy-900">
                  {z.code} 区 · {z.name}
                </div>
                <div className={`mt-0.5 text-[11px] ${z.status === '已配准' ? 'text-emerald-700' : 'text-orange-800'}`}>
                  {z.status}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {nameplates.length > 0 && (
        <Card title="铭牌与设备型号识别" right={<><span className="text-[11px] text-muted-foreground">置信度低于 0.6 按同类均值推断</span></>}>
          {(() => {
            const npSrc = nameplates.find((n) => n.photo)?.photo;
            if (!npSrc) return null;
            return (
              <figure className="mx-3 mt-3 overflow-hidden rounded-lg border border-navy-900/[0.08] sm:float-left sm:mr-3 sm:w-[220px]">
                <img src={withBasePath(npSrc)} alt="电机铭牌" className="h-[150px] w-full object-cover" />
                <figcaption className="bg-[#FAF8F4] px-3 py-1.5 text-[11px] text-muted-foreground">电机铭牌 · Y2-280M-4</figcaption>
              </figure>
            );
          })()}
          <Table heads={['设备分组', '识别型号', '置信度', '依据']}>
            {nameplates.map((n) => (
              <tr key={n.group}>
                <td className="px-4 py-2.5 text-[12px] text-navy-900">{n.group}</td>
                <td className="px-4 py-2.5 text-[12px] text-navy-900/75">
                  {n.model}
                  {n.inferred && <Inferred />}
                </td>
                <td className="px-4 py-2.5">
                  <span className={`text-[12px] font-medium ${(n.conf ?? 1) < 0.6 ? 'text-orange-800' : 'text-navy-900'}`}>
                    {n.conf == null ? '—' : Number(n.conf).toFixed(2)}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-[11px] text-navy-900/60">{n.basis}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      {conflicts.length > 0 && (
        <Card
          title="冲突清单"
          right={
            <>
              <span className={`text-[11px] ${openCount > 0 ? 'text-orange-800' : 'text-emerald-700'}`}>
                {openCount} 项待处理 / 共 {conflicts.length} 项
              </span>
            </>
          }
        >
          <div className="divide-y divide-navy-900/[0.05]">
            {groups.map((g) => {
              const items = conflicts.filter((c) => c.kind === g.kind);
              if (items.length === 0) return null;
              return (
                <div key={g.kind} className="px-4 py-3">
                  <div className="mb-1.5 text-[11px] font-medium text-navy-900/60">
                    {g.label}（{items.length}）
                  </div>
                  <ul className="space-y-1.5">
                    {items.map((c) => {
                      const ext = c as typeof c & { basis?: string; resolvedAt?: string };
                      const loc = resolvedLocal[c.id];
                      const isResolved = c.resolved || !!loc;
                      const shownBasis = loc?.basis || ext.basis || '';
                      return (
                        <li key={c.id} className="text-[12px] leading-relaxed">
                          <div className="flex gap-2">
                            <span className={`mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full ${isResolved ? 'bg-emerald-600' : 'bg-orange-500'}`} />
                            <span className="min-w-0 flex-1 text-navy-900/80">
                              {c.text}
                              <span className="ml-1 text-[11px] text-navy-900/45">{c.impact}</span>
                            </span>
                          </div>
                          {isResolved ? (
                            <div className="ml-3.5 mt-1 text-[11px] text-emerald-800">
                              取值依据：{shownBasis || '—'}
                              {loc?.added ? ` · 已计入${loc.added.material} ${loc.added.kg} kg` : ''}
                              {ext.resolvedAt ? ` · ${ext.resolvedAt.slice(0, 16).replace('T', ' ')}` : ''}
                            </div>
                          ) : (
                            <div className="ml-3.5 mt-1.5 flex flex-wrap items-center gap-1.5">
                              <input
                                value={basis[c.id] ?? ''}
                                onChange={(e) => setBasis((prev) => ({ ...prev, [c.id]: e.target.value }))}
                                placeholder="填写取值依据（如：客户现场确认计入 / 以新版图纸为准）"
                                className="h-7 min-w-[200px] flex-1 rounded border border-navy-900/[0.12] px-2 text-[11px]"
                              />
                              <button
                                type="button"
                                disabled={busyId === c.id}
                                onClick={() => void resolve(c.id)}
                                className="h-7 flex-none rounded bg-primary px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                              >
                                {busyId === c.id ? '确认中…' : '确认并计入主数'}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </>
  );
}

/* ── tab5 参数库 ───────────────────────────────────────────────────────── */
const COEF_ITEMS = [
  { key: 'rust', label: '锈蚀折减', value: 0.92 },
  { key: 'tear', label: '拆解损耗', value: 0.96 },
  { key: 'fixed', label: '不可拆部分扣除', value: 0.98 },
  { key: 'mix', label: '混料扣杂', value: 0.97 },
];

function TabParams({ project, params }: { project: MatProject; params: NonNullable<MatProject['params']> }) {
  const product = COEF_ITEMS.reduce((s, c) => s * c.value, 1);
  if (params.length === 0) {
    return (
      <Card title="材质构成参数库">
        <div className="px-4 py-6 text-center text-[12px] text-muted-foreground">
          这个项目的材质参数还没入库。参数库按设备类型沉淀，第一个项目录入后同类可复用。
        </div>
      </Card>
    );
  }
  return (
    <>
      <Card title="材质构成参数库" right={<><span className="text-[11px] text-muted-foreground">老师傅经验结构化</span></>}>
        <Table heads={['设备 / 构件', '规格', '钢 %', '铜 %', '铝 %', '不锈钢 %', '单重基准', '历史偏差']}>
          {params.map((p) => {
              const num1 = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(1));
              return (
            <tr key={p.name}>
              <td className="px-4 py-2.5 text-[12px] font-medium text-navy-900">{p.name}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/65">{p.spec ?? '—'}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{num1(p.steel)}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{num1(p.copper)}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{num1(p.alu)}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/75">{num1(p.stainless)}</td>
              <td className="px-4 py-2.5 text-[12px] text-navy-900/65">{p.unitWeight ?? '—'}</td>
              <td className="px-4 py-2.5 text-[11px] text-navy-900/55">{p.deviation ?? '—'}</td>
            </tr>
              );
            })}
        </Table>
      </Card>

      <Card title="折减系数" right={<span className="text-[11px] text-muted-foreground">影响最终净金属量</span>}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-2 px-4 py-3 sm:grid-cols-5">
          {COEF_ITEMS.map((c) => (
            <div key={c.key}>
              <div className="text-[11px] text-muted-foreground">{c.label}</div>
              <div className="font-mono text-[14px] text-navy-900">{c.value.toFixed(2)}</div>
            </div>
          ))}
          <div>
            <div className="text-[11px] text-muted-foreground">综合系数</div>
            <div className="font-mono text-[14px] font-medium text-bronze-700">{product.toFixed(3)}</div>
          </div>
        </div>
        <div className="border-t border-navy-900/[0.05] px-4 py-2 text-[11px] leading-relaxed text-navy-900/50">
          系数默认取海江历史项目实测校准值，可按项目特性调整；调整留痕，用于误差追溯。
          {project.coefProduct != null && (
            <> 本项目数据里记录的综合系数为 {project.coefProduct.toFixed(3)}，与分项乘积一致。</>
          )}
        </div>
      </Card>
    </>
  );
}

/* ── tab6 汇总 ─────────────────────────────────────────────────────────── */
function TabReport({
  project,
  traces,
  band,
  range,
  totalKg,
  onChanged,
}: {
  project: MatProject;
  traces: NonNullable<MatProject['traces']>;
  band: number | null;
  range: (kg: number) => number[] | null;
  totalKg: number;
  onChanged?: () => void;
}) {
  const conf = CONF[project.confidence];
  /* EST-R04 待确认清单 / EST-R05 估算表预览 */
  type ConfirmItem = { id: string; kind: string; source: string; text: string; impact: string; suggestion: string };
  const [confirm, setConfirm] = useState<{ count: number; items: ConfirmItem[]; generatedAt: string } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmErr, setConfirmErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ text: string; error?: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const isReviewed = project.status === 'reviewed';
  /** 四项金属量是否至少有一项出了数：全空时合计行不能显示 0.0 t，要显示「未出数」 */
  const hasAny = MATS.some((m) => project[m.key] != null);
  /** 溯源里带「按知识库参数推断」→ 报告顶部标「推断」 */
  const inferred = traces.some((t) => /推断/.test(String(t.source || '')));

  const loadConfirm = async () => {
    if (confirm) {
      setConfirm(null);
      return;
    }
    setConfirmBusy(true);
    setConfirmErr(null);
    try {
      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/confirm-list`), { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setConfirm(j);
      onChanged?.();
    } catch (e) {
      setConfirmErr((e as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const openPreview = async () => {
    setPreviewBusy(true);
    try {
      const r = await fetch(withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/export.csv`), { cache: 'no-store' });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${r.status}`);
      }
      setPreview({ text: await r.text() });
    } catch (e) {
      setPreview({ text: '', error: (e as Error).message });
    } finally {
      setPreviewBusy(false);
    }
  };
  return (
    <>
      <Card
        title="物料预估汇总"
        right={
          <span className="text-[11px] text-muted-foreground">
            {band == null ? '无误差带（仅数量）' : `按 ±${(band * 100).toFixed(0)}% 计`}
          </span>
        }
      >
        {inferred && (
          <div className="mx-4 mb-3 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
            <b>推断</b>：本报告含「按知识库参数推断」的金属量——由铭牌/照片识别型号与数量，匹配知识库材质占比与单重折算（总重以铭牌优先）；
            误差带 ±20%，请以现场核对与拆解过磅为准。逐条出处见下方「溯源明细」。
          </div>
        )}
        <Table heads={['材质', '预估净重', '区间下限', '区间上限', '占比']}>
          {MATS.map((m) => {
            const v = project[m.key];
            const r = v == null ? null : range(v);
            const pct = v != null && totalKg > 0 ? (v / totalKg) * 100 : null;
            return (
              <tr key={m.key}>
                <td className="px-4 py-2.5 text-[12px] font-medium text-navy-900">{m.label}</td>
                <td className="px-4 py-2.5 text-[12px] text-navy-900/85">{ton(v)}</td>
                <td className="px-4 py-2.5 text-[12px] text-navy-900/55">{r ? ton(r[0]) : '—'}</td>
                <td className="px-4 py-2.5 text-[12px] text-navy-900/55">{r ? ton(r[1]) : '—'}</td>
                <td className="px-4 py-2.5 text-[12px] text-navy-900/55">{pct == null ? '—' : `${pct.toFixed(1)}%`}</td>
              </tr>
            );
          })}
          <tr className="bg-navy-900/[0.03]">
            <td className="px-4 py-2.5 text-[12px] font-medium text-navy-900">合计</td>
            <td className="px-4 py-2.5 text-[12px] font-medium text-navy-900">{hasAny ? ton(totalKg) : '未出数'}</td>
            <td className="px-4 py-2.5 text-[12px] text-navy-900/55">{hasAny && range(totalKg) ? ton(range(totalKg)![0]) : '—'}</td>
            <td className="px-4 py-2.5 text-[12px] text-navy-900/55">{hasAny && range(totalKg) ? ton(range(totalKg)![1]) : '—'}</td>
            <td className="px-4 py-2.5 text-[12px] text-navy-900/55">{hasAny ? '100%' : '—'}</td>
          </tr>
        </Table>
      </Card>

      <div className="rounded-lg border border-navy-900/[0.08] bg-[#FAF8F4] px-3 py-2 text-[11px] leading-relaxed text-navy-900/70">
        误差口径：<b>{conf.label}</b>
        {band != null && <> · 整体误差带 ±{(band * 100).toFixed(0)}%，指总金属量预估偏差，不承诺单台设备精确值</>}
        。最终结算以拆解过磅为准，本报告用于报价阶段前置预估。
        {!CAN_QUOTE[project.confidence] && <span className="text-orange-800"> 当前档位不可用于报价。</span>}
      </div>

      {traces.length > 0 && (
        <Card title="溯源明细" right={<><span className="text-[11px] text-muted-foreground">每条预估可回溯到图纸 / 影像 / 参数条目</span></>}>
          <ul className="divide-y divide-navy-900/[0.05]">
            {traces.map((t, i) => (
              <li key={i} className="px-4 py-3">
                <div className="flex items-start gap-2">
                  <Tag text={t.material} />
                  <p className="text-[12px] leading-relaxed text-navy-900/85">{t.text}</p>
                </div>
                <p className="mt-1 pl-1 text-[11px] leading-relaxed text-navy-900/50">{t.source}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={confirmBusy} onClick={() => void loadConfirm()}>
          {confirmBusy ? '生成中…' : confirm ? '收起待确认清单' : '待确认清单'}
        </Button>
        <Button size="sm" variant="outline" disabled={previewBusy} onClick={() => void openPreview()}>
          {previewBusy ? '生成中…' : '出估算表（预览）'}
        </Button>
        <a
          href={withBasePath(`/mat-api/projects/${encodeURIComponent(project.id)}/export.csv`)}
          className="inline-flex h-8 items-center rounded-md border border-navy-900/[0.12] bg-white px-3 text-[12px] font-medium text-navy-900/75 hover:bg-navy-900/[0.03]"
        >
          下载估算表 CSV
        </a>
        <span className="text-[11px] text-navy-900/45">
          预览与下载同一份 CSV；{isReviewed ? '已复核，可对外报价' : '未复核预览带水印，仅在内部核对使用'}。
        </span>
      </div>

      {confirmErr && <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">待确认清单读取失败：{confirmErr}</div>}

      {confirm && (
        <Card title="待确认清单（EST-R04）" right={<span className="text-[11px] text-muted-foreground">{confirm.count} 项未决 · 均未计入主数</span>}>
          {confirm.items.length === 0 ? (
            <div className="px-4 py-4 text-[12px] text-muted-foreground">没有待确认项：冲突、低置信铭牌、扫描手改件都已有结论。</div>
          ) : (
            <ul className="divide-y divide-navy-900/[0.05]">
              {confirm.items.map((it) => (
                <li key={it.id} className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag text={it.kind === 'conflict' ? '冲突未决' : it.kind === 'nameplate' ? '铭牌低置信' : '扫描/手改'} warn />
                    <span className="text-[12px] text-navy-900/85">{it.text}</span>
                  </div>
                  <div className="mt-1 text-[11px] leading-relaxed text-navy-900/55">
                    影响：{it.impact} · 处理建议：{it.suggestion}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="border-t border-navy-900/[0.06] px-4 py-2 text-[11px] text-muted-foreground">
            待确认项不计入汇总金属量；确认处理后再看主数变化。
          </div>
        </Card>
      )}

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" role="dialog" aria-label="估算表预览">
          <div className="relative flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-xl">
            <div className="flex flex-none items-center justify-between border-b border-navy-900/[0.08] px-4 py-3">
              <div>
                <div className="text-[13px] font-semibold text-navy-900">估算表预览 · {project.name}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{isReviewed ? '已复核' : '未复核 · 带水印预览，仅供内部核对'}</div>
              </div>
              <button type="button" onClick={() => setPreview(null)} className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-navy-900/[0.05]">关闭</button>
            </div>
            <div className="relative min-h-0 flex-1 overflow-auto p-4">
              {preview.error ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">预览失败：{preview.error}</div>
              ) : (
                <>
                  {!isReviewed && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
                      <span className="-rotate-[24deg] select-none text-[42px] font-bold tracking-widest text-rose-500/15">未复核 · 仅供内部核对</span>
                    </div>
                  )}
                  <pre className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-navy-900/85">{preview.text.replace(/^\uFEFF/, '')}</pre>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
