// 标书线索（海江演示，2026-12-10 v4.1）
//
// 与「伙伴管理」「费用」「HR」同级：平台内页面，左侧主导航照常在。
//
// ★ 这一版只改**信息结构**，视觉一个像素都不新造。
//   壳与组件全部来自 ./ModuleUI（伙伴管理/费用/HR 共用的那一套），交互组件来自
//   components/ui（Tabs / Input / Button / DropdownMenu / Sheet）。
//   实测 /partners 与 /leads 的 computed style 逐项相同（顶栏 56px、h1 15px/600、
//   表头 11px/500 + 10/16 padding、单元格 12px、thead rgb(250,248,244)、卡片 14px 圆角）。
//   曾经试过照 CRM 那套 neo 密度（页头 24/28、h1 23px、表头 12/18、9px 圆角）——
//   那是平台里另一套更松的密度，模块页不跟它，跟了就是"又漂一套"。
//
// ★ 信息结构（老牛：「这个页面目前太乱」）：
//   v3 一屏并列七层同级信息（KPI×4 → 筛选条 → 8 列表 → 分页 → 轮次链大卡 → 采集日志卡 → 两行脚注），
//   三块卡片互相抢注意力。v4 只留两层：页头 + 内容（KPI → 筛选行 → 一张表）。
//     重招轮次链 → 行尾「查看招标轮次」打开右侧抽屉（Sheet），不占首屏
//     采集日志   → 页头「采集记录」打开右侧抽屉（Sheet），不占首屏
//   表格 8 列 → 7 列：招标人并入项目副行，剩余天数并入截止列，原文收进行尾 ⋯ 菜单。
//
// 数据不是造数：每天 08:30 由服务器上的 haijiang-leads-crawl.timer 采集河北
// 公共资源交易平台，落 sqlite 后导出静态 JSON，这里只负责渲染。
//   采集脚本：/opt/haijiang/crawl-daily.mjs
//   数据文件：web/dist/leads-data.json → 浏览器 fetch /base-test/leads-data.json
//   采集日志：/opt/haijiang/leads-crawl.log
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, FileSearch, MoreHorizontal, RefreshCw, RotateCcw, Search, Wallet } from 'lucide-react';

import { withBasePath } from '@/utils/url';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import BidDrawer, { type BidLead } from './BidDrawer';
import { Card, KpiGrid, ModulePageShell, Table, Tag } from './ModuleUI';

/* ── 数据类型（对应 crawl-daily.mjs 的导出结构）────────────────────────── */
type Lead = {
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
};

type RoundStep = {
  round: number;
  title: string;
  url: string;
  publishDate: string | null;
  budgetYuan: number | null;
  notices: number;
};

type Project = {
  projectKey: string;
  maxRound: number;
  minRound: number;
  count: number;
  rounds: RoundStep[];
  title: string;
  truncated: boolean;
};

type RunRow = {
  at: string;
  fetched: number;
  inserted: number;
  updated: number;
  changed: number;
  error: string | null;
};

/** 已登记标书：台账要能看出哪些项目"在写" —— 标书是线索的一个状态，不是另一份文档 */
type DocRow = {
  projectKey: string;
  bidderOrg: string;
  bidderLabel: string;
  status: string;
  at: string;
};

const DOC_STATUS: Record<string, string> = {
  drafting: '在写',
  checked: '已核',
  submitted: '已投',
  won: '中标',
  lost: '未中',
};

/** 常招单位聚合行：同一个招标人/代理机构名下归一，看"谁常年要配电箱" */
type UnitRow = {
  name: string;
  region: string;
  count: number;
  open: number;
  budget: number;
  lastPublish: string | null;
};

/** 两个聚合维度。默认招标人（客户原话）；代理机构更集中，现场切一下数字自己会说话。 */
type UnitDim = 'purchaser' | 'agency';
const UNIT_DIM_LABEL: Record<UnitDim, string> = { purchaser: '招标人', agency: '代理机构' };
const UNIT_LIMIT = 20;

type Payload = {
  generatedAt: string;
  windowDays: number;
  coverage: string;
  stats: {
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
  leads: Lead[];
  projects: Project[];
  runs: RunRow[];
};

/* ── 格式化 ──────────────────────────────────────────────────────────── */
const p2 = (n: number) => String(n).padStart(2, '0');

function fmtDateTime(s: string | null): string {
  if (!s) return '—';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '—';
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function fmtShort(s: string | null): string {
  if (!s) return '—';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '—';
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function money(v: number | null): string {
  if (v == null || v === 0) return '—';
  return `${(v / 10000).toFixed(2)} 万`;
}

function yi(v: number): string {
  return `${(v / 100000000).toFixed(2)} 亿`;
}

/* 剩余天数只做文字，不再给三种颜色（v3 的 DaysCell 三色数字是"乱"的一部分） */
function leftText(d: number | null): string {
  if (d == null) return '未公示截止时间';
  if (d < 0) return '已截止';
  if (d === 0) return '今天截止';
  return `剩 ${d} 天`;
}

/* ── 筛选口径 ──────────────────────────────────────────────────────────── */
/* unit 不是"过滤条件"，是换一个聚合口径（按招标人/代理机构归并）。
   放在同一排 Tabs 里、不新起一排，是为了不加层 —— 页面永远四层。 */
type FilterKey = 'all' | 'open' | 'soon' | 're' | 'device' | 'unit';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '可投' },
  { key: 'soon', label: '7 天内截止' },
  { key: 're', label: '重招' },
  { key: 'device', label: '设备类' },
  { key: 'unit', label: '常招单位' },
];

function matches(x: Lead, f: FilterKey, q: string): boolean {
  if (f === 'open' && !(x.daysLeft != null && x.daysLeft >= 0)) return false;
  if (f === 'soon' && !(x.daysLeft != null && x.daysLeft >= 0 && x.daysLeft <= 7)) return false;
  if (f === 're' && x.round < 2) return false;
  if (f === 'device' && x.needsQual) return false;
  if (q) {
    const hay = [x.title, x.purchaser, x.agency, x.region].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

const PER_PAGE = 20;

export default function LeadsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  /** 常招单位按哪个维度归并（招标人 / 代理机构） */
  const [unitDim, setUnitDim] = useState<UnitDim>('purchaser');
  const [runsOpen, setRunsOpen] = useState(false);
  /** 打开某个项目的招标轮次抽屉（null = 关闭） */
  const [chainKey, setChainKey] = useState<string | null>(null);
  /** 准备投标抽屉：承载"线索 → 标书"的那一步（null = 关闭） */
  const [bidLead, setBidLead] = useState<BidLead | null>(null);
  /** projectKey → 该项目的标书登记（在写/已核/已投） */
  const [docs, setDocs] = useState<Record<string, DocRow>>({});

  /* 采集状态：running 时按钮禁点、每 2 秒轮询一次 */
  const [crawl, setCrawl] = useState<{ running: boolean; elapsedSec: number; progress: string } | null>(
    null,
  );
  const [crawlNote, setCrawlNote] = useState<string | null>(null);

  /* 抽成函数：首屏加载与「立即采集完成后」都要用它，逻辑只写一份 */
  const loadLeads = useCallback(() => {
    // 带时间戳绕开浏览器缓存：演示时要看到「刚刚采到的」，不是昨天的快照
    return fetch(withBasePath(`/leads-data.json?t=${Date.now()}`), { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<Payload>;
      })
      .then((j) => {
        setData(j);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    void loadLeads();
  }, [loadLeads]);

  /* 标书登记：一次拉全，projectKey → 在写/已投。抽屉关掉时重拉一次，
     因为「生成标书初稿」会在后端登记，台账要立刻看见状态变化。 */
  useEffect(() => {
    let alive = true;
    fetch(withBasePath('/hj-api/documents'), { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ rows: DocRow[] }>) : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => {
        if (!alive) return;
        const m: Record<string, DocRow> = {};
        for (const row of j.rows ?? []) if (!m[row.projectKey]) m[row.projectKey] = row;
        setDocs(m);
      })
      .catch(() => {
        /* 标书状态拿不到不影响台账本身，静默降级：不显示标记 */
      });
    return () => {
      alive = false;
    };
  }, [bidLead]);

  /* 进页面先问一次有没有在跑：别人点了采集、或自己刷新了页面，都要能接上 */
  useEffect(() => {
    fetch(withBasePath('/hj-api/crawl'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { running: boolean; elapsedSec: number; progress: string } | null) => {
        if (j?.running) setCrawl({ running: true, elapsedSec: j.elapsedSec, progress: j.progress });
      })
      .catch(() => {
        /* 采集状态拿不到不影响台账 */
      });
  }, []);

  /* 采集中：每 2 秒问一次进度。采完自动重新拉数据 —— 这是按钮的意义所在。 */
  useEffect(() => {
    if (!crawl?.running) return;
    let alive = true;
    const t = window.setInterval(() => {
      fetch(withBasePath('/hj-api/crawl'), { cache: 'no-store' })
        .then((r) => r.json())
        .then(
          (j: {
            running: boolean;
            elapsedSec: number;
            progress: string;
            error: string | null;
            lastRun: { fetched: number; inserted: number; updated: number; changed: number; at: string } | null;
          }) => {
            if (!alive) return;
            if (j.running) {
              // 取较大值：服务器 elapsedSec 与本地秒表谁更靠前用谁，秒数不回退
              setCrawl((c) => ({
                running: true,
                elapsedSec: Math.max(j.elapsedSec, c?.elapsedSec ?? 0),
                progress: j.progress,
              }));
              return;
            }
            setCrawl(null);
            const lr = j.lastRun;
            setCrawlNote(
              j.error
                ? `采集未完成：${j.error}`
                : lr
                  ? `采集完成 · 抓取 ${lr.fetched} 条，新增 ${lr.inserted}，更新 ${lr.updated}${lr.changed ? `，变更 ${lr.changed}` : ''}`
                  : '采集完成',
            );
            void loadLeads();
          },
        )
        .catch(() => {
          if (alive) setCrawl(null);
        });
    }, 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [crawl?.running, loadLeads]);

  /* 秒表：轮询 2 秒一次，光靠轮询的 elapsedSec 会让按钮上的秒数"卡住两秒再跳"。
     本地每秒 +1，轮询只做校准（取较大值，不回退）。 */
  useEffect(() => {
    if (!crawl?.running) return;
    const t = window.setInterval(() => {
      setCrawl((c) => (c?.running ? { ...c, elapsedSec: c.elapsedSec + 1 } : c));
    }, 1000);
    return () => window.clearInterval(t);
  }, [crawl?.running]);

  const startCrawl = () => {
    if (crawl?.running) return;
    setCrawlNote(null);
    setCrawl({ running: true, elapsedSec: 0, progress: '启动中…' });
    fetch(withBasePath('/hj-api/crawl'), { method: 'POST' })
      .then((r) => r.json())
      .then((j: { started: boolean; running: boolean; elapsedSec: number; progress: string; reason?: string }) => {
        if (!j.started && j.reason === 'running') {
          setCrawlNote('已在采集中，请稍候');
          return;
        }
        setCrawl({
          running: true,
          elapsedSec: Math.max(j.elapsedSec || 0, 0),
          progress: j.progress || '启动中…',
        });
      })
      .catch((e: Error) => {
        setCrawl(null);
        setCrawlNote(`无法启动采集：${e.message}`);
      });
  };

  const q = query.trim().toLowerCase();

  const counts = useMemo(() => {
    const L = data?.leads ?? [];
    return {
      all: L.length,
      open: L.filter((x) => x.daysLeft != null && x.daysLeft >= 0).length,
      soon: L.filter((x) => x.daysLeft != null && x.daysLeft >= 0 && x.daysLeft <= 7).length,
      re: L.filter((x) => x.round >= 2).length,
      device: L.filter((x) => !x.needsQual).length,
    };
  }, [data]);

  /* 常招单位聚合：157 条散在 71 个招标人身上，Top1 只有 4 条 —— 所以这不是"排行榜"，
     是"客户视图"。代理机构那边集中得多（Top1 10 条），现场切过去数字自己会说话。
     招标人未公示的公告不计入，缺口要在脚注里说清楚，不能现场编。 */
  const agg = useMemo(() => {
    const L = data?.leads ?? [];
    const m = new Map<string, UnitRow & { regions: Record<string, number> }>();
    let missing = 0;
    for (const x of L) {
      const name = String((unitDim === 'purchaser' ? x.purchaser : x.agency) ?? '').trim();
      if (!name) {
        missing += 1;
        continue;
      }
      let u = m.get(name);
      if (!u) {
        u = { name, region: '—', count: 0, open: 0, budget: 0, lastPublish: null, regions: {} };
        m.set(name, u);
      }
      u.count += 1;
      if (x.daysLeft != null && x.daysLeft >= 0) u.open += 1;
      if (x.budgetYuan) u.budget += x.budgetYuan;
      if (x.publishDate && (!u.lastPublish || x.publishDate > u.lastPublish)) u.lastPublish = x.publishDate;
      const r = (x.region || '—').trim();
      u.regions[r] = (u.regions[r] || 0) + 1;
    }
    const all: UnitRow[] = [...m.values()]
      .map((u) => {
        let region = '—';
        let best = -1;
        for (const [k, v] of Object.entries(u.regions)) {
          if (v > best) {
            best = v;
            region = k;
          }
        }
        return { name: u.name, region, count: u.count, open: u.open, budget: u.budget, lastPublish: u.lastPublish };
      })
      .sort((a, b) => b.count - a.count || String(b.lastPublish ?? '').localeCompare(String(a.lastPublish ?? '')));
    const rows = q ? all.filter((u) => u.name.toLowerCase().includes(q)) : all;
    return { all, rows, distinct: all.length, missing, total: L.length };
  }, [data, unitDim, q]);

  const list = useMemo(() => {
    const L = (data?.leads ?? []).filter((x) => matches(x, filter, q));
    // 未截止按截止升序在前；已截止 / 无截止在后（和页面上的「临期在前」一致）
    return L.sort((a, b) => {
      const av = a.daysLeft;
      const bv = b.daysLeft;
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av < 0 && bv >= 0) return 1;
      if (bv < 0 && av >= 0) return -1;
      return av - bv;
    });
  }, [data, filter, q]);

  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const cur = Math.min(page, pages);
  const slice = list.slice((cur - 1) * PER_PAGE, cur * PER_PAGE);

  /** 项目聚合：lead.projectKey 与 projects[].projectKey 同源，直接建索引 */
  const projByKey = useMemo(() => {
    const m = new Map<string, Project>();
    for (const p of data?.projects ?? []) m.set(p.projectKey, p);
    return m;
  }, [data]);

  const chain = chainKey ? projByKey.get(chainKey) ?? null : null;
  const chainLead = useMemo(
    () => (chainKey ? (data?.leads ?? []).find((x) => x.projectKey === chainKey) ?? null : null),
    [data, chainKey],
  );

  const reset = (f: FilterKey) => {
    setFilter(f);
    setPage(1);
  };

  const generated = fmtDateTime(data?.generatedAt ?? data?.stats.lastRunAt ?? null);

  return (
    <ModulePageShell
      // 2026-12-11 字级对齐 materials 新档（老牛 12-10 拍板方案 A：materials 先行，其他页跟进）
      large
      title="标书线索"
      actions={
        <div className="flex items-center gap-2">
          {/* 立即采集：与定时任务跑同一个脚本。异步 + 轮询，因为全量一次要 21 秒，
              同步等会撞 nginx 超时；异步还能让客户看见"正在抓哪个关键词"。 */}
          <Button variant="outline" size="sm" onClick={startCrawl} disabled={!!crawl?.running}>
            <RefreshCw className={`mr-1 h-3.5 w-3.5 ${crawl?.running ? 'animate-spin' : ''}`} />
            {crawl?.running ? `采集中 ${crawl.elapsedSec}s` : '立即采集'}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setRunsOpen(true)}>
            采集记录{data ? `（${data.stats.runCount}）` : ''}
          </Button>
        </div>
      }
    >
      {crawl?.running && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/[0.05] px-3 py-2 text-xs text-primary">
          <RefreshCw className="h-3.5 w-3.5 flex-none animate-spin" />
          <span className="min-w-0 truncate">
            <b className="font-semibold">正在采集</b>
            <span className="ml-1.5 tabular-nums text-primary/70">{crawl.elapsedSec}s</span>
            <span className="ml-2 text-primary/80">{crawl.progress || '启动中…'}</span>
          </span>
        </div>
      )}

      {crawlNote && !crawl?.running && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-navy-900/[0.10] bg-navy-900/[0.03] px-3 py-2 text-xs text-navy-900/80">
          <span className="min-w-0 flex-1 truncate">{crawlNote}</span>
          <button
            type="button"
            className="flex-none text-[11px] text-muted-foreground hover:underline"
            onClick={() => setCrawlNote(null)}
          >
            知道了
          </button>
        </div>
      )}

      {error && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          读取 leads-data.json 失败：{error}
        </div>
      )}

      {data?.stats.lastRunError && (
        <div className="mb-3 rounded-lg border border-amber-600/25 bg-amber-50 px-3 py-2 text-xs text-amber-700">
          <b className="font-semibold">最近一次采集有异常</b>（{fmtDateTime(data.stats.lastRunAt)}）：
          {String(data.stats.lastRunError).slice(0, 120)}。以下为上次成功采集的数据。
        </div>
      )}

      <KpiGrid
        large
        items={[
          {
            label: '未截止可投',
            value: data ? String(data.stats.open) : '–',
            meta: '仍在投标期内',
            icon: <FileSearch className="h-3.5 w-3.5" />,
            tone: 'green',
          },
          {
            label: '7 天内截止',
            value: data ? String(data.stats.nearDeadline) : '–',
            meta: '本周要决策',
            icon: <Clock className="h-3.5 w-3.5" />,
            tone: 'amber',
          },
          {
            label: '重招项目',
            value: data ? String(data.projects.length || counts.re) : '–',
            meta: data ? `${counts.re} 条公告，前次未成交` : '第 2 次及以上',
            icon: <RotateCcw className="h-3.5 w-3.5" />,
            tone: 'blue',
          },
          {
            label: '合计限价',
            value: data ? yi(data.stats.totalBudget) : '–',
            meta: '在库线索预算合计',
            icon: <Wallet className="h-3.5 w-3.5" />,
            tone: 'purple',
          },
        ]}
      />

      {/* 一行完成筛选与搜索：平台 Tabs 组件（不是自写胶囊） */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs value={filter} onValueChange={(v) => reset(v as FilterKey)}>
          <TabsList>
            {FILTERS.map((f) => (
              <TabsTrigger key={f.key} value={f.key} className="text-xs">
                {f.label}
                <span className="ml-1.5 text-[11px] tabular-nums opacity-70">
                  {data ? (f.key === 'unit' ? agg.distinct : counts[f.key as Exclude<FilterKey, 'unit'>]) : '–'}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="relative ml-auto">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder={filter === 'unit' ? `搜${UNIT_DIM_LABEL[unitDim]}名称` : '搜项目、招标人、代理'}
            className="h-8 w-[220px] pl-8 text-xs"
          />
        </div>
      </div>

      {filter === 'unit' ? (
        <Card
          title={`常招单位（按${UNIT_DIM_LABEL[unitDim]}聚合）`}
          right={
            <div className="flex flex-none items-center gap-3 text-[11px]">
              {(Object.keys(UNIT_DIM_LABEL) as UnitDim[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setUnitDim(k)}
                  className={cn(
                    'transition-colors',
                    unitDim === k ? 'font-medium text-navy-900' : 'text-muted-foreground hover:text-navy-900',
                  )}
                >
                  按{UNIT_DIM_LABEL[k]}
                </button>
              ))}
            </div>
          }
        >
          <Table heads={['单位', '地区', '公告数', '其中可投', '累计限价', '最近发布']}>
            {agg.rows.slice(0, UNIT_LIMIT).map((u) => (
              <tr key={u.name} className="hover:bg-[#FAF8F4]">
                <td className="px-4 py-2.5">
                  {/* 点单位名 = 回到台账并筛出这家：谁在招 → 招了什么，一条路走完 */}
                  <button
                    type="button"
                    onClick={() => {
                      setQuery(u.name);
                      setFilter('all');
                      setPage(1);
                    }}
                    className="line-clamp-2 text-left text-[13px] font-semibold text-navy-900 hover:underline"
                  >
                    {u.name}
                  </button>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">{u.region}</td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{u.count}</td>
                {/* 发得勤但 0 条可投 = 你插不进去，这比"公告数"更接近动作 */}
                <td className={cn('whitespace-nowrap px-4 py-2.5 tabular-nums', !u.open && 'text-muted-foreground')}>
                  {u.open}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                  {u.budget ? (u.budget >= 100000000 ? yi(u.budget) : money(u.budget)) : '—'}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{fmtShort(u.lastPublish)}</td>
              </tr>
            ))}
          </Table>

          {!agg.rows.length && (
            <div className="px-4 py-11 text-center text-xs text-muted-foreground">
              <b className="mb-1 block text-[13px] text-foreground">
                {data ? `没有匹配的${UNIT_DIM_LABEL[unitDim]}` : '正在读取采集数据…'}
              </b>
              {data ? '清空搜索词试试，或切到「按招标人 / 按代理机构」看另一维度' : ''}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-navy-900/[0.05] px-4 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <span className="tabular-nums">
              共 {agg.distinct} 个{UNIT_DIM_LABEL[unitDim]} · 按公告数排序
              {agg.rows.length > UNIT_LIMIT ? `，显示前 ${UNIT_LIMIT} 家` : ''}
            </span>
            <span className="text-navy-900/30">|</span>
            <span className="tabular-nums">
              {agg.missing} / {agg.total} 条公告未公示{UNIT_DIM_LABEL[unitDim]}，未计入
            </span>
            <span className="text-navy-900/30">|</span>
            <span>点单位名可看它发了哪些公告</span>
          </div>
        </Card>
      ) : (
        <Card title="线索台账">
        <Table heads={['项目 / 招标人', '地区', '预算 / 限价', '投标截止', '轮次', '资质门槛', '']}>
          {slice.map((x) => {
            const p = projByKey.get(x.projectKey);
            return (
              <tr key={x.id} className="hover:bg-[#FAF8F4]">
                <td className="px-4 py-2.5">
                  <div className="flex items-start gap-1.5">
                    <a
                      href={x.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="line-clamp-2 min-w-0 text-[13px] font-semibold text-navy-900 hover:underline"
                    >
                      {x.title}
                    </a>
                    {/* 标书是线索的状态：在写/已投的标记就长在项目名旁边，不另开一列 */}
                    {docs[x.projectKey] && (
                      <span className="mt-0.5 flex-none rounded-full bg-primary/[0.10] px-1.5 py-0.5 text-[10px] font-medium text-primary">
                        {DOC_STATUS[docs[x.projectKey].status] || '在写'}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate text-[11px] text-muted-foreground" title={[x.purchaser, x.agency].filter(Boolean).join(' · ')}>
                    {[x.purchaser, x.agency].filter(Boolean).join(' · ') || '招标人未公示'}
                  </div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">{x.region || '—'}</td>
                <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{money(x.budgetYuan)}</td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <div className="tabular-nums">{fmtShort(x.deadline)}</div>
                  <div className="mt-1 text-[11px] text-muted-foreground">{leftText(x.daysLeft)}</div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <Tag text={x.round >= 2 ? `第 ${x.round} 次` : '首次'} warn={x.round >= 2} />
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <Tag text={x.needsQual ? '需施工资质' : '设备类'} warn={x.needsQual} />
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`${x.title}的操作`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setBidLead(x)}>准备投标</DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <a href={x.url} target="_blank" rel="noopener noreferrer">
                          打开原文
                        </a>
                      </DropdownMenuItem>
                      {p && p.maxRound >= 2 && (
                        <DropdownMenuItem onSelect={() => setChainKey(x.projectKey)}>
                          查看招标轮次（共 {p.maxRound} 轮）
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(x.title)}>
                        复制项目名称
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(x.url)}>
                        复制原文链接
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            );
          })}
        </Table>

        {!slice.length && (
          <div className="px-4 py-11 text-center text-xs text-muted-foreground">
            <b className="mb-1 block text-[13px] text-foreground">
              {data ? '没有符合条件的线索' : '正在读取采集数据…'}
            </b>
            {data ? '换个筛选条件，或清空搜索词试试' : ''}
          </div>
        )}

        <div className="flex items-center gap-2 border-t border-navy-900/[0.05] px-4 py-2.5">
          <span className="mr-auto text-[11px] text-muted-foreground tabular-nums">
            {data ? `共 ${list.length} 条 · 按截止时间升序，临期在前` : '加载中…'}
            {list.length > PER_PAGE && ` · 当前 ${(cur - 1) * PER_PAGE + 1}–${Math.min(cur * PER_PAGE, list.length)}`}
          </span>
          {list.length > PER_PAGE && (
            <>
              <Button variant="ghost" size="xs" disabled={cur === 1} onClick={() => setPage(cur - 1)}>
                上一页
              </Button>
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {cur} / {pages}
              </span>
              <Button variant="ghost" size="xs" disabled={cur === pages} onClick={() => setPage(cur + 1)}>
                下一页
              </Button>
            </>
          )}
        </div>
      </Card>
      )}

      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        数据来源：{data?.coverage ?? '河北公共资源交易平台'}，近 {data?.windowDays ?? 90} 天发布；
        每天 08:30 自动采集，无需人工触发。字段缺失显示为 —，不做推测；
        「需施工资质」由正文关键词标记，投标前须核对招标文件。
      </p>

      {/* 采集记录：证明「每天 08:30 自己跑」的证据，收进右侧抽屉，不占首屏 */}
      <Sheet open={runsOpen} onOpenChange={setRunsOpen}>
        <SheetContent className="mat-lg-pop w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle className="text-[15px]">采集记录</SheetTitle>
            <SheetDescription className="text-[11px] leading-relaxed">
              每天 08:30 由服务器定时任务触发，无需人工操作。共 {data?.stats.runCount ?? 0} 次，最近 {generated}。
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-2">
            {(data?.runs ?? []).map((r, i) => (
              <div key={`${r.at}-${i}`} className="flex items-start gap-2.5 border-t border-navy-900/[0.06] py-2.5 text-xs first:border-t-0">
                <span
                  className={[
                    'mt-1.5 h-1.5 w-1.5 flex-none rounded-full',
                    r.error ? 'bg-red-500' : 'bg-emerald-500',
                  ].join(' ')}
                />
                <div className="min-w-0">
                  <div className="tabular-nums text-foreground">{fmtDateTime(r.at)}</div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    抓取 {r.fetched ?? 0} 条 · 新增 {r.inserted ?? 0} · 更新 {r.updated ?? 0}
                    {r.changed ? ` · 变更 ${r.changed}` : ''}
                    {r.error ? ` · ${String(r.error).slice(0, 80)}` : ''}
                  </div>
                </div>
              </div>
            ))}
            {!data?.runs.length && <p className="py-2 text-xs text-muted-foreground">暂无运行记录</p>}
          </div>
          <div className="px-4 pb-4 text-[11px] leading-relaxed text-muted-foreground">
            数据来源：{data?.coverage ?? '河北公共资源交易平台'}，近 {data?.windowDays ?? 90} 天发布。
            口径：只收配电类关键词命中且带投标截止时间的公告，同项目多次公告按正文「第 N 次」归轮次。
          </div>
        </SheetContent>
      </Sheet>

      {/* 招标轮次链：同一项目招了几次 —— 单次爬虫给不了的信息，只能存下来才看得见 */}
      <Sheet open={!!chain} onOpenChange={(v) => !v && setChainKey(null)}>
        <SheetContent className="mat-lg-pop w-full sm:max-w-lg">
          <SheetHeader>
            <SheetTitle className="text-[15px] leading-snug">{chain?.title ?? '招标轮次'}</SheetTitle>
            <SheetDescription className="text-[11px] leading-relaxed">
              {chain
                ? `共 ${chain.maxRound} 轮 · ${[chainLead?.region, chainLead?.purchaser].filter(Boolean).join(' · ') || '招标人未公示'}`
                : ''}
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-2">
            {(chain?.rounds ?? []).map((r, i) => {
              const last = i === (chain?.rounds.length ?? 0) - 1;
              return (
                <div key={r.round} className="flex gap-3 border-t border-navy-900/[0.06] py-3 first:border-t-0">
                  <Tag text={r.round > 1 ? `第 ${r.round} 次` : '首次'} warn={last && r.round > 1} />
                  <div className="min-w-0 flex-1">
                    <a
                      href={r.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-xs font-semibold leading-snug text-navy-900 hover:underline"
                    >
                      {r.title}
                    </a>
                    <div className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                      {r.publishDate || '—'}
                      {r.notices > 1 ? ` · ${r.notices} 个标段` : ''}
                      {r.budgetYuan ? ` · ${(r.budgetYuan / 10000).toFixed(2)} 万` : ' · 预算未公开'}
                    </div>
                  </div>
                </div>
              );
            })}
            {chain?.truncated && (
              <p className="border-t border-navy-900/[0.06] pt-2 text-[11px] leading-relaxed text-muted-foreground">
                前 {chain.minRound - 1} 轮不在近 {data?.windowDays ?? 90} 天窗口内，未收录。
              </p>
            )}
          </div>
          <div className="px-4 pb-4 text-[11px] leading-relaxed text-muted-foreground">
            招到第二轮以上，通常意味着前一次响应不足或资格门槛过高。
            <b className="text-foreground">投标前直接问代理机构上次流标原因</b>——这比读十遍招标文件更有用。
          </div>
        </SheetContent>
      </Sheet>

      {/* 准备投标：线索 → 标书的那一步。
          不是「标书管理」独立页 —— 标书是线索的一个状态，入口就应该在行上。 */}
      <BidDrawer lead={bidLead} onClose={() => setBidLead(null)} />
    </ModulePageShell>
  );
}
