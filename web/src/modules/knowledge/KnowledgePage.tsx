// 知识库 —— 2026-11-26 docs/201 §9「做减法」+ §10「UI 规范化」后定稿。
//
// 内容来源只有两个（§9）：
//   ① 知识条目 —— 人写的知识（标题/正文/版本/权限/人审），数据在 knowledge_items；
//   ② 文件     —— 上传的原始文档，由独立知识库服务 kb-web 切分建索引，本页只做列表与检索。
//
// 骨架一律走全站统一的 PageShell（§10）：一个 h1、页签进 tabs 槽、内容 pt-6、
// 列表是一张 table。改前是自建 sticky 顶栏（无 h1、14px 标题、卡片套卡片、两个搜索框），
// 与待办中心 / 自动化不是同一套语言。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useUiStyle } from '@/hooks/useUiStyle';
import {
  AlertTriangle,
  FileText,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api, apiFetch } from '@/api/client';
import { PageShell } from '@/components/layout/PageShell';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  KnowledgeStorageBanner,
  LocalKnowledgePanel,
  useLocalKnowledge,
} from './components/LocalKnowledge';
import { CloudKnowledgePanel } from './components/CloudKnowledgePanel';

// ---------- 文件（kb-web 文档列表 + 语义检索，取数逻辑未改动，只换展示） ----------

interface KbDoc {
  id: string;
  filename: string;
  chunks: number;
  added_at: string;
  business_line: string | null;
  tags: string[];
  credibility: string | null;
  title: string | null;
}

interface KbStats {
  ok: boolean;
  documents: number;
  chunks: number;
  business_lines: Record<string, number>;
}

interface KbHit {
  score: number;
  source: string;
  text: string;
  title: string | null;
  business_line: string | null;
}

const PAGE_SIZE = 20;

/** kb-web 的 credibility 是英文枚举，列表里直接显示英文与其它列的中文口径不一致。 */
const CREDIBILITY_LABEL: Record<string, string> = {
  official: '官方',
  dialogue: '对话沉淀',
  ai: 'AI 提炼',
  unknown: '未标注',
};

function credibilityLabel(v: string | null): string {
  if (!v || v === '?') return '—';
  return CREDIBILITY_LABEL[v] ?? v;
}

/** kb 接口的有界加载超时：kb-service 缺失时后端要等上游超时才回 502，
 * 不设上限会出现「永续 spinner」。4s 足够覆盖正常内网往返。 */
const KB_TIMEOUT_MS = 4000;

function KnowledgeFilesSection() {
  const { uiStyle } = useUiStyle();
  const [stats, setStats] = useState<KbStats | null>(null);
  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [filterLine, setFilterLine] = useState('all');
  const [visible, setVisible] = useState(PAGE_SIZE);
  /** kb 服务不可用（超时 / 502）。置位后整个区块进入降级态，不再转圈。 */
  const [kbDown, setKbDown] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [hits, setHits] = useState<KbHit[]>([]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<KbStats>('/api/kb/stats', { timeoutMs: KB_TIMEOUT_MS })
      .then((d) => {
        if (!cancelled) setStats(d);
      })
      .catch(() => {
        if (!cancelled) setStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadDocs = useCallback(() => {
    setLoadingDocs(true);
    setRetrying(true);
    const params = new URLSearchParams();
    if (filterLine !== 'all') params.set('business_line', filterLine);
    const qs = params.toString();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), KB_TIMEOUT_MS);
    apiFetch<{ ok: boolean; docs: KbDoc[] }>(
      `/api/kb/documents${qs ? `?${qs}` : ''}`,
      { signal: controller.signal, timeoutMs: KB_TIMEOUT_MS },
    )
      .then((d) => {
        setDocs(d.docs || []);
        setVisible(PAGE_SIZE);
        setKbDown(false); // 恢复：可能是服务刚启动
      })
      .catch(() => {
        setDocs([]);
        // 超时 / 5xx / 网络失败 → 降级态（不再永续转圈）
        setKbDown(true);
      })
      .finally(() => {
        window.clearTimeout(timer);
        setLoadingDocs(false);
        setRetrying(false);
      });
  }, [filterLine]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  const businessLines = useMemo(
    () =>
      stats?.business_lines
        ? Object.entries(stats.business_lines)
            .filter(([name]) => name !== '未分类')
            .sort((a, b) => b[1] - a[1])
        : [],
    [stats],
  );

  const handleSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearched(true);
    try {
      const params = new URLSearchParams({ q, top_k: '6' });
      if (filterLine !== 'all') params.set('business_line', filterLine);
      const d = await api.get<{ ok: boolean; hits?: KbHit[] }>(
        `/api/kb/search?${params.toString()}`,
      );
      setHits(d.hits || []);
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  };

  const clearSearch = () => {
    setQuery('');
    setSearched(false);
    setHits([]);
  };

  const countText = searched
    ? searching
      ? '检索中…'
      : `命中 ${hits.length} 条`
    : stats
      ? `${stats.documents} 篇 · ${stats.chunks} 片段`
      : loadingDocs
        ? '加载中…'
        : '—';

  return (
    <div className="space-y-3">
      {/* 服务降级：一行提示，不铺成一张卡 */}
      {kbDown && (
        <div
          role="alert"
          data-kb-state="down"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400"
        >
          <AlertTriangle className="size-3.5 shrink-0" />
          <span className="min-w-0">文件服务暂不可达，条目页不受影响</span>
          <Button
            size="sm"
            variant="outline"
            disabled={retrying}
            onClick={loadDocs}
            className="ml-auto h-7 border-amber-300 bg-white/80 text-[11px] text-amber-800 hover:bg-white dark:border-amber-500/40 dark:bg-transparent dark:text-amber-400"
          >
            {retrying && <Loader2 className="mr-1 size-3 animate-spin" />}
            重试一次
          </Button>
        </div>
      )}

      {/* 工具行：计数 + 一个搜索框 + 业务线筛选 + 刷新。不再有第二张「检索卡片」。 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{countText}</span>
        <div className="relative ml-auto w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
            placeholder="检索文件内容，如 信用证审单"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Select value={filterLine} onValueChange={setFilterLine}>
          <SelectTrigger className="h-8 w-[132px] text-xs">
            <SelectValue placeholder="业务线" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部业务线</SelectItem>
            {businessLines.map(([name, count]) => (
              <SelectItem key={name} value={name}>
                {name}（{count}）
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          onClick={loadDocs}
          disabled={retrying}
        >
          <RefreshCw className={`size-3.5 ${retrying ? 'animate-spin' : ''}`} />
          <span className="ml-1 hidden sm:inline">刷新</span>
        </Button>
      </div>

      {searched && (
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span>「{query.trim()}」的检索结果</span>
          <button
            type="button"
            onClick={clearSearch}
            className="underline underline-offset-2 hover:text-foreground"
          >
            清除
          </button>
        </div>
      )}

      {/* 列表：一张表。搜索态换列，不另铺卡片 */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[820px] text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            {searched ? (
              <tr>
                <th className="w-20 px-3 py-2.5 text-left">相关度</th>
                <th className="px-3 py-2.5 text-left">标题</th>
                <th className="w-32 px-3 py-2.5 text-left">业务线</th>
                <th className="px-3 py-2.5 text-left">摘要</th>
              </tr>
            ) : (
              <tr>
                <th className="px-3 py-2.5 text-left">文件名</th>
                <th className="w-32 px-3 py-2.5 text-left">业务线</th>
                <th className="w-20 px-3 py-2.5 text-right">片段</th>
                <th className="w-28 px-3 py-2.5 text-left">入库日期</th>
                <th className="w-24 px-3 py-2.5 text-left">可信度</th>
                <th className="w-40 px-3 py-2.5 text-left">标签</th>
              </tr>
            )}
          </thead>
          <tbody className="divide-y divide-border">
            {loadingDocs && docs.length === 0 ? (
              <tr>
                <td colSpan={searched ? 4 : 6} className="py-12 text-center">
                  <Loader2 className="mx-auto size-5 animate-spin text-primary" />
                </td>
              </tr>
            ) : searched ? (
              hits.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-0">
                    <EmptyState
                      variant={uiStyle === 'neo' ? undefined : 'classic'}
                      icon={Search}
                      title={searching ? '正在检索…' : '没有找到相关内容'}
                      description="换个关键词，或把业务线切回「全部业务线」再试一次。"
                      action={
                        <Button size="sm" variant="outline" onClick={clearSearch}>
                          清除检索
                        </Button>
                      }
                    />
                  </td>
                </tr>
              ) : (
                hits.map((h, i) => (
                  <tr key={`${h.source}-${i}`} className="hover:bg-muted/30">
                    <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                      {h.score.toFixed(2)}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-foreground">
                      {h.title || h.source}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {h.business_line || '—'}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      <span className="line-clamp-2 leading-5">{h.text}</span>
                    </td>
                  </tr>
                ))
              )
            ) : docs.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-0">
                  <EmptyState
                    variant={uiStyle === 'neo' ? undefined : 'classic'}
                    icon={FileText}
                    title={filterLine === 'all' ? '知识库还没有文件' : '这条业务线还没有文件'}
                    description="上传的 PDF / Word / Markdown / TXT / CSV 会自动切分建索引，之后就能在这里检索，并作为 AI 回答的依据被引用。"
                    action={
                      filterLine === 'all' ? undefined : (
                        <Button size="sm" variant="outline" onClick={() => setFilterLine('all')}>
                          查看全部业务线
                        </Button>
                      )
                    }
                  />
                </td>
              </tr>
            ) : (
              docs.slice(0, visible).map((d) => (
                <tr key={d.id} className="hover:bg-muted/30">
                  <td className="px-3 py-2.5">
                    <div className="max-w-[420px] truncate font-medium text-foreground">
                      {d.title || d.filename}
                    </div>
                    {d.title && d.title !== d.filename && (
                      <div className="max-w-[420px] truncate text-[11px] text-muted-foreground">
                        {d.filename}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">
                    {d.business_line || '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-muted-foreground tabular-nums">
                    {d.chunks}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                    {d.added_at?.slice(0, 10) || '—'}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">
                    {credibilityLabel(d.credibility)}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">
                    {d.tags?.length ? d.tags.slice(0, 2).join(' · ') : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        {!searched && docs.length > visible && (
          <div className="border-t border-border px-3 py-2 text-center">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setVisible((v) => v + PAGE_SIZE)}
            >
              加载更多（剩余 {docs.length - visible} 篇）
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- 页面 ----------

export function KnowledgePage() {
  const { uiStyle } = useUiStyle();
  const localKnowledge = useLocalKnowledge();
  const [searchParams, setSearchParams] = useSearchParams();

  // 页签直接由 URL 决定（刷新 / 分享 / 回退都成立）。
  // 老链接兜底：templates / materials / works / drafts / relations 已下线，
  // proposals 已移出本页，一律落到「知识条目」，不留空白页。
  const rawTab = searchParams.get('tab');
  const tab = rawTab === 'files' ? 'files' : 'entries';
  const setTab = (next: string) => {
    setSearchParams(next === 'entries' ? {} : { tab: next }, { replace: true });
  };

  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'knowledge' : undefined}>
      <PageShell
        title="知识库"
        subtitle="条目是人写的结论，文件是上传的原文"
        tabs={
          // 一行页签，与待办中心 / 自动化同一形态（下划线、12px）
          <div
            data-kb-views
            className="flex flex-wrap items-center gap-1 border-b border-border"
          >
            {[
              { key: 'entries', label: '知识条目' },
              { key: 'files', label: '文件' },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                aria-current={tab === item.key ? 'page' : undefined}
                className={`border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                  tab === item.key
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        }
      >
        {tab === 'entries' ? (
          <div className="space-y-3">
            {/* 存储形态提示：本地库 ready 时才出一行；纯网页下不再解释「你没装什么」 */}
            <KnowledgeStorageBanner state={localKnowledge} />
            {localKnowledge.ready ? (
              <LocalKnowledgePanel onChanged={localKnowledge.refresh} />
            ) : (
              <CloudKnowledgePanel onChanged={localKnowledge.refresh} />
            )}
          </div>
        ) : (
          <KnowledgeFilesSection />
        )}
      </PageShell>
    </div>
  );
}
