// 招投标（海江，2026-12-14）
//
// ★ 信息结构：一级 = 平台侧栏应用；二级 = 本页左侧「投标工作流」六项平级菜单
//   （工作台 / 商机雷达 / 招标解析 / 标书生成 / 查重与质检 / 项目台账）。
//   本页只做三件事：加载采集数据、挂载投标工作流、提供「立即采集 / 采集记录」。
//   原始线索台账（全量表格 + 轮次链 + 筛选聚合）已按要求去掉，不再有入口。
//   结构口径见 docs/海江投标中台-信息结构-20261214.md。
//
// 数据不是造数：每天 08:30 由采集脚本抓取河北公共资源交易平台，落库后导出静态 JSON，
// 本页只渲染。采集脚本 /opt/haijiang/crawl-daily.mjs；数据文件 web/dist/leads-data.json。
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

import { withBasePath } from '@/utils/url';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import BidWarRoom, { apiJson, toProject, type ApiProject, type Project as BidProject } from './BidWarRoom';
import { ModulePageShell } from './ModuleUI';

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

type RunRow = {
  at: string;
  fetched: number;
  inserted: number;
  updated: number;
  changed: number;
  error: string | null;
};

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
  projects: unknown[];
  runs: RunRow[];
};

const p2 = (n: number) => String(n).padStart(2, '0');

function fmtDateTime(s: string | null): string {
  if (!s) return '—';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '—';
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

export default function LeadsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runsOpen, setRunsOpen] = useState(false);
  const [bidProjects, setBidProjects] = useState<BidProject[]>([]);
  const [projectsError, setProjectsError] = useState<string | null>(null);

  /* 采集状态：running 时按钮禁点、每 2 秒轮询一次 */
  const [crawl, setCrawl] = useState<{ running: boolean; elapsedSec: number; progress: string } | null>(null);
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

  /* 项目来自服务端（P0）。此前是本地 useState，刷新即空——这就是"前端假成功"的根。
     失败时保留空列表并提示，不退回假数据。 */
  useEffect(() => {
    let alive = true;
    apiJson<{ rows: ApiProject[] }>('/projects')
      .then((d) => {
        if (!alive) return;
        setBidProjects((d.rows ?? []).map(toProject));
      })
      .catch((e: Error) => {
        if (alive) setProjectsError(`读取项目失败：${e.message}`);
      });
    return () => {
      alive = false;
    };
  }, []);

  /* 进页面先问一次有没有在跑：别人点了采集、或自己刷新了页面，都要能接上 */
  useEffect(() => {
    fetch(withBasePath('/hj-api/crawl'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { running: boolean; elapsedSec: number; progress: string } | null) => {
        if (j?.running) setCrawl({ running: true, elapsedSec: j.elapsedSec, progress: j.progress });
      })
      .catch(() => {
        /* 采集状态拿不到不影响页面 */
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
            /** 2 = 被重入挡回，本次没采（★ 2026-12-14 新增，此前它和 0 一样被当成成功） */
            exitCode?: number | null;
            skipped?: boolean;
            lastRun: {
              fetched: number;
              inserted: number;
              updated: number;
              changed: number;
              at: string;
              endedAt?: string | null;
            } | null;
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
            /* 完成判定不能只看 error：被重入挡回（exitCode=2）时 error 有值但数据没动，
               上次异常退出（endedAt=null）时更没有"完成"可言。三种情况分开说。 */
            if (j.skipped || j.exitCode === 2) {
              setCrawlNote('本次未执行：已有采集在跑（或刚结束未释放锁），稍后重试');
            } else if (j.error) {
              setCrawlNote(`采集未完成：${j.error}`);
            } else if (!lr) {
              setCrawlNote('采集未产出记录，请查看采集记录确认');
            } else if (lr.endedAt == null) {
              setCrawlNote('采集未正常结束（记录无结束时间），请查看采集记录');
            } else if ((lr.fetched ?? 0) === 0) {
              setCrawlNote('采集已结束，但本次没有抓到新公告（源站可能无更新）');
            } else {
              setCrawlNote(
                `采集完成 · 抓取 ${lr.fetched} 条，新增 ${lr.inserted}，更新 ${lr.updated}${lr.changed ? `，变更 ${lr.changed}` : ''}`,
              );
            }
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

  const generated = fmtDateTime(data?.generatedAt ?? data?.stats.lastRunAt ?? null);

  return (
    /* noHeader：本页自带顶部导航条（招投标 ｜ 工作台/商机雷达/项目台账），
       操作按钮已并入那条导航的右端，不再另起一条页头 —— 否则页面顶部是两条横条。 */
    <ModulePageShell large noHeader title="招投标">
      {/* 采集状态条：不让「立即采集」变成点了没反应的假按钮 */}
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

      {projectsError && (
        <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {projectsError}
        </div>
      )}

      {/* 信息结构：一级是平台应用，二级是本页左侧「投标工作流」六项，中间没有第三层 */}
      <BidWarRoom
        leads={data?.leads ?? []}
        stats={data?.stats ?? null}
        generatedAt={data?.generatedAt ?? null}
        projects={bidProjects}
        onProjects={setBidProjects}
        onLeadsRefresh={(leads) => setData((prev) => (prev ? { ...prev, leads } : prev))}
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
      />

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
    </ModulePageShell>
  );
}
