// 关键词页签：SEO / GEO 关键词台账。
//
// 这里管「有哪些词、覆盖到哪一步、指标是多少」，不管内容怎么写。
// 指标来源两条：CSV 批量导入（GSC / Ahrefs / Semrush 导出）与手填。
// 所有数值字段允许为空——空就是没数据，显示「—」而不是 0。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  Loader2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '../../api/client';
import {
  COVERAGE_META,
  EmptyHint,
  INTENT_LABELS,
  PRIORITY_OPTIONS,
  Pill,
  TableScroll,
  apiErrorMessage,
  formatDate,
  formatInt,
  formatRatio,
  normalizePriority,
  priorityLabel,
  priorityTone,
} from './shared';
import type { KeywordCluster, KeywordCoverage, KeywordEngine, SiteKeyword } from './types';

const BASE = '/api/business/website';

/** 关键词页签入参。 */
export interface KeywordsTabProps {
  /** 关键词增删改后刷新概览 KPI。 */
  onChanged: () => Promise<void>;
}

/** CSV 表头别名 → 后端字段名。 */
const CSV_HEADER_ALIASES: Record<string, string> = {
  keyword: 'keyword',
  keywords: 'keyword',
  query: 'keyword',
  volume: 'monthly_volume',
  monthly_volume: 'monthly_volume',
  search_volume: 'monthly_volume',
  searches: 'monthly_volume',
  difficulty: 'difficulty',
  kd: 'difficulty',
  rank: 'current_rank',
  position: 'current_rank',
  current_rank: 'current_rank',
  url: 'ranking_url',
  ranking_url: 'ranking_url',
  page: 'ranking_url',
  clicks: 'clicks_28d',
  clicks_28d: 'clicks_28d',
  impressions: 'impressions_28d',
  impressions_28d: 'impressions_28d',
  ctr: 'ctr',
  cluster: 'cluster',
  intent: 'intent',
  market: 'target_market',
  target_market: 'target_market',
  country: 'target_market',
};

/** 示例 CSV：明确是示例数据，避免被当成真实指标。 */
const SAMPLE_CSV = [
  'keyword,volume,difficulty,rank,url,clicks,impressions,ctr,cluster,intent,market',
  'carbon steel flange manufacturer,720,38,14,https://example.com/carbon-steel-flange,12,860,1.4%,flange,commercial,US',
  'slip on flange dimensions,1300,25,8,https://example.com/slip-on-flange,48,2100,2.3%,flange,informational,DE',
  'how to choose pipe fitting supplier,90,12,,,0,0,,pipe-fitting,commercial,RU',
].join('\n');

/** 解析结果。 */
interface ParsedCsv {
  rows: Array<Record<string, unknown>>;
  skipped: number;
  headerError: string | null;
  preview: string[];
}

/** 拆分一行 CSV，支持双引号包裹与转义。 */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (ch === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** 数值解析：允许 "1,200"、"$12"、"1.4%" 这类脏数据；空值返回 null。 */
function parseCsvNumber(raw: string, isRatio = false): number | null {
  const text = raw.replace(/[,\s$€¥]/g, '');
  if (!text) return null;
  const isPercent = text.endsWith('%');
  const numeric = Number.parseFloat(isPercent ? text.slice(0, -1) : text);
  if (!Number.isFinite(numeric)) return null;
  if (isPercent || isRatio) return numeric / 100;
  return numeric;
}

/** 解析整段 CSV 文本。 */
function parseCsv(text: string): ParsedCsv {
  const empty: ParsedCsv = { rows: [], skipped: 0, headerError: null, preview: [] };
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) {
    return { ...empty, headerError: '至少需要一行表头 + 一行数据' };
  }

  const headerCells = splitCsvLine(lines[0]);
  const fields = headerCells.map((cell) => CSV_HEADER_ALIASES[cell.toLowerCase()] ?? '');
  if (!fields.includes('keyword')) {
    return { ...empty, headerError: '表头里没有 keyword 列，无法识别关键词' };
  }

  const rows: Array<Record<string, unknown>> = [];
  const preview: string[] = [];
  let skipped = 0;

  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const row: Record<string, unknown> = {};
    fields.forEach((field, index) => {
      if (!field) return;
      const raw = cells[index] ?? '';
      if (!raw) return;
      if (field === 'keyword' || field === 'cluster' || field === 'intent' || field === 'target_market' || field === 'ranking_url') {
        row[field] = raw;
        return;
      }
      const numeric = parseCsvNumber(raw, field === 'ctr');
      if (numeric !== null) row[field] = numeric;
    });

    const keyword = typeof row.keyword === 'string' ? row.keyword.trim() : '';
    if (!keyword) {
      skipped += 1;
      continue;
    }
    row.keyword = keyword;
    rows.push(row);
    if (preview.length < 5) preview.push(keyword);
  }

  return { rows, skipped, headerError: null, preview };
}

/** 字符串转数字：空字符串 → null，非法 → null。 */
function toNumberOrNull(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : null;
}

/** 编辑弹窗草稿。 */
interface KeywordEditDraft {
  current_rank: string;
  ranking_url: string;
  clicks_28d: string;
  impressions_28d: string;
  ctr: string;
  coverage: KeywordCoverage;
  cluster: string;
  priority: string;
}

/** 新增关键词草稿。 */
interface KeywordCreateDraft {
  keyword: string;
  engine: KeywordEngine;
  target_market: string;
  language: string;
  cluster: string;
  intent: string;
  monthly_volume: string;
  difficulty: string;
  /** 1 高 / 2 中 / 3 低，select 用字符串承载 */
  priority: string;
}

const EMPTY_CREATE_DRAFT: KeywordCreateDraft = {
  keyword: '',
  engine: 'seo',
  target_market: '',
  language: 'en',
  cluster: '',
  intent: '',
  monthly_volume: '',
  difficulty: '',
  priority: '2',
};

export function KeywordsTab({ onChanged }: KeywordsTabProps) {
  const [keywords, setKeywords] = useState<SiteKeyword[]>([]);
  const [clusters, setClusters] = useState<KeywordCluster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [clusterFilter, setClusterFilter] = useState('');
  const [coverageFilter, setCoverageFilter] = useState('');
  const [engineFilter, setEngineFilter] = useState<'' | KeywordEngine>('');

  // 新增
  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState<KeywordCreateDraft>(EMPTY_CREATE_DRAFT);
  const [creating, setCreating] = useState(false);

  // 编辑
  const [editTarget, setEditTarget] = useState<SiteKeyword | null>(null);
  const [editDraft, setEditDraft] = useState<KeywordEditDraft>({
    current_rank: '',
    ranking_url: '',
    clicks_28d: '',
    impressions_28d: '',
    ctr: '',
    coverage: 'none',
    cluster: '',
    priority: '',
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // 导入
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importEngine, setImportEngine] = useState<KeywordEngine>('seo');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    created: number;
    updated: number;
    skipped: number;
    errors: string[];
  } | null>(null);

  // 删除
  const [deleteTarget, setDeleteTarget] = useState<SiteKeyword | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [briefingId, setBriefingId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (engineFilter) params.set('engine', engineFilter);
    if (coverageFilter) params.set('coverage', coverageFilter);
    if (clusterFilter) params.set('cluster', clusterFilter);
    if (debouncedSearch.trim()) params.set('q', debouncedSearch.trim());
    const query = params.toString();
    try {
      const data = await api.get<{ keywords: SiteKeyword[]; clusters: KeywordCluster[] }>(
        `${BASE}/keywords${query ? `?${query}` : ''}`,
      );
      // 后端可能把 priority 序列化成 high/medium/low 并附 priority_value；
      // 统一收敛成 1/2/3，编辑弹窗的 select 才能正确回显。
      setKeywords(
        (data.keywords ?? []).map((keyword) => ({
          ...keyword,
          priority: normalizePriority(keyword.priority_value ?? keyword.priority),
        })),
      );
      setClusters(data.clusters ?? []);
    } catch (err) {
      setError(apiErrorMessage(err, '关键词台账加载失败'));
    } finally {
      setLoading(false);
    }
  }, [engineFilter, coverageFilter, clusterFilter, debouncedSearch]);

  useEffect(() => {
    void load();
  }, [load]);

  const parsed = useMemo(() => parseCsv(importText), [importText]);

  const openEdit = (keyword: SiteKeyword) => {
    setEditTarget(keyword);
    setEditDraft({
      current_rank: keyword.current_rank === null ? '' : String(keyword.current_rank),
      ranking_url: keyword.ranking_url ?? '',
      clicks_28d: keyword.clicks_28d === null ? '' : String(keyword.clicks_28d),
      impressions_28d: keyword.impressions_28d === null ? '' : String(keyword.impressions_28d),
      ctr: keyword.ctr === null ? '' : String(keyword.ctr),
      coverage: keyword.coverage ?? 'none',
      cluster: keyword.cluster ?? '',
      priority: normalizePriority(keyword.priority)?.toString() ?? '',
    });
  };

  const submitCreate = async () => {
    if (!createDraft.keyword.trim()) {
      toast.error('请填写关键词');
      return;
    }
    setCreating(true);
    try {
      await api.post(`${BASE}/keywords`, {
        keyword: createDraft.keyword.trim(),
        engine: createDraft.engine,
        target_market: createDraft.target_market.trim() || undefined,
        language: createDraft.language.trim() || 'en',
        cluster: createDraft.cluster.trim() || undefined,
        intent: createDraft.intent || undefined,
        monthly_volume: toNumberOrNull(createDraft.monthly_volume),
        difficulty: toNumberOrNull(createDraft.difficulty),
        priority: createDraft.priority ? Number(createDraft.priority) : undefined,
      });
      toast.success('关键词已加入台账');
      setCreateOpen(false);
      setCreateDraft(EMPTY_CREATE_DRAFT);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '添加失败'));
    } finally {
      setCreating(false);
    }
  };

  const submitEdit = async () => {
    if (!editTarget) return;
    setSavingEdit(true);
    try {
      await api.patch(`${BASE}/keywords/${editTarget.id}`, {
        current_rank: toNumberOrNull(editDraft.current_rank),
        ranking_url: editDraft.ranking_url.trim() || null,
        clicks_28d: toNumberOrNull(editDraft.clicks_28d),
        impressions_28d: toNumberOrNull(editDraft.impressions_28d),
        ctr: toNumberOrNull(editDraft.ctr),
        coverage: editDraft.coverage,
        cluster: editDraft.cluster.trim() || null,
        priority: editDraft.priority ? Number(editDraft.priority) : null,
      });
      toast.success('指标已更新');
      setEditTarget(null);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '更新失败'));
    } finally {
      setSavingEdit(false);
    }
  };

  const submitImport = async () => {
    if (parsed.headerError) {
      toast.error(parsed.headerError);
      return;
    }
    if (parsed.rows.length === 0) {
      toast.error('没有可导入的有效行');
      return;
    }
    setImporting(true);
    try {
      const result = await api.post<{
        created: number;
        updated: number;
        skipped: number;
        errors: string[];
      }>(`${BASE}/keywords/import`, { engine: importEngine, rows: parsed.rows });
      setImportResult({
        created: result.created ?? 0,
        updated: result.updated ?? 0,
        skipped: result.skipped ?? 0,
        errors: result.errors ?? [],
      });
      toast.success(`导入完成：新增 ${result.created ?? 0}，更新 ${result.updated ?? 0}`);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '导入失败'));
    } finally {
      setImporting(false);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`${BASE}/keywords/${deleteTarget.id}`);
      toast.success(`已删除关键词「${deleteTarget.keyword}」`);
      setDeleteTarget(null);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  const createBrief = async (keyword: SiteKeyword) => {
    setBriefingId(keyword.id);
    try {
      await api.post(`${BASE}/briefs`, {
        keyword_id: keyword.id,
        primary_keyword: keyword.keyword,
        title: keyword.keyword,
        intent: keyword.intent ?? undefined,
      });
      toast.success(`已为「${keyword.keyword}」生成 Brief，去内容流水线派活`);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '生成 Brief 失败'));
    } finally {
      setBriefingId(null);
    }
  };

  return (
    <div className="space-y-3">
      {/* 工具条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 w-56 pl-7 text-xs"
            placeholder="搜索关键词"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <select
          aria-label="按簇筛选"
          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
          value={clusterFilter}
          onChange={(event) => setClusterFilter(event.target.value)}
        >
          <option value="">全部簇</option>
          {clusters.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}（{item.count}）
            </option>
          ))}
        </select>
        <select
          aria-label="按覆盖状态筛选"
          className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
          value={coverageFilter}
          onChange={(event) => setCoverageFilter(event.target.value)}
        >
          <option value="">全部覆盖状态</option>
          <option value="none">未覆盖</option>
          <option value="planned">已排期</option>
          <option value="live">已上线</option>
        </select>
        <div className="flex overflow-hidden rounded-lg border border-input">
          {(
            [
              ['', '全部'],
              ['seo', 'SEO'],
              ['geo', 'GEO'],
            ] as Array<['' | KeywordEngine, string]>
          ).map(([value, label]) => (
            <button
              key={label}
              type="button"
              onClick={() => setEngineFilter(value)}
              className={`px-2.5 py-1.5 text-xs transition-colors ${
                engineFilter === value
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
            <Upload className="size-3.5" />
            导入 CSV
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />
            添加关键词
          </Button>
        </div>
      </div>

      {/* 簇概览 chips */}
      {clusters.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {clusters.map((item) => {
            const active = clusterFilter === item.name;
            return (
              <button
                key={item.name}
                type="button"
                onClick={() => setClusterFilter(active ? '' : item.name)}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                  active
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:bg-muted'
                }`}
              >
                <span className="font-medium">{item.name}</span>
                <span className="tabular-nums">{item.count} 词</span>
                <span className="text-muted-foreground/70">
                  #{item.avg_rank === null ? '—' : item.avg_rank.toFixed(1)}
                </span>
                <span className="text-muted-foreground/70">{formatInt(item.clicks)} 点击</span>
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <p>{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}

      {/* 台账表 */}
      <div className="rounded-xl border bg-card">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在加载关键词台账…
          </div>
        ) : keywords.length === 0 ? (
          <div className="p-4">
            <EmptyHint
              text="还没有关键词"
              hint="可以导入 GSC/Ahrefs 导出的 CSV，或让建站专家先出一轮关键词规划。"
            />
          </div>
        ) : (
          <TableScroll>
            <table className="w-full min-w-[1120px] text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="px-4 py-2 font-medium">关键词</th>
                  <th className="px-2 py-2 font-medium">簇</th>
                  <th className="px-2 py-2 font-medium">意图</th>
                  <th className="px-2 py-2 font-medium">市场</th>
                  <th className="px-2 py-2 text-right font-medium">月搜索量</th>
                  <th className="px-2 py-2 text-right font-medium">难度</th>
                  <th className="w-16 px-2 py-2 font-medium">优先级</th>
                  <th className="px-2 py-2 text-right font-medium">排名</th>
                  <th className="px-2 py-2 text-right font-medium">点击 / 展现</th>
                  <th className="w-24 px-2 py-2 font-medium">覆盖</th>
                  {/* 原型 websiteKeywordsPage 有落地页/负责人列（docs/145 §2.0 #8） */}
                  <th className="px-2 py-2 font-medium">落地页</th>
                  <th className="px-2 py-2 font-medium">负责人</th>
                  <th className="px-4 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {keywords.map((keyword) => {
                  const coverage = COVERAGE_META[keyword.coverage ?? 'none'] ?? COVERAGE_META.none;
                  return (
                    <tr key={keyword.id} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-1.5">
                          <Pill tone={keyword.engine === 'geo' ? 'brand' : 'info'}>
                            {keyword.engine === 'geo' ? 'GEO' : 'SEO'}
                          </Pill>
                          <span className="min-w-0 max-w-[280px] truncate" title={keyword.keyword}>
                            {keyword.keyword}
                          </span>
                        </div>
                        {keyword.ranking_url && (
                          <a
                            href={keyword.ranking_url}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 block max-w-[280px] truncate text-[10px] text-primary hover:underline"
                          >
                            {keyword.ranking_url}
                          </a>
                        )}
                      </td>
                      <td className="px-2 py-2 text-muted-foreground">{keyword.cluster || '—'}</td>
                      <td className="px-2 py-2 text-muted-foreground">
                        {keyword.intent ? INTENT_LABELS[keyword.intent] ?? keyword.intent : '—'}
                      </td>
                      <td className="px-2 py-2 text-muted-foreground">
                        {keyword.target_market || '—'}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {formatInt(keyword.monthly_volume)}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {formatInt(keyword.difficulty)}
                      </td>
                      <td className="w-16 whitespace-nowrap px-2 py-2">
                        {keyword.priority === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <Pill tone={priorityTone(keyword.priority)}>
                            {priorityLabel(keyword.priority)}
                          </Pill>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {keyword.current_rank === null ? '—' : `#${keyword.current_rank}`}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums text-muted-foreground">
                        {formatInt(keyword.clicks_28d)} / {formatInt(keyword.impressions_28d)}
                        <span className="ml-1 text-[10px]">
                          ({formatRatio(keyword.ctr)})
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2">
                        <Pill tone={coverage.tone}>{coverage.label}</Pill>
                        {keyword.last_checked_at && (
                          <p className="mt-0.5 text-[10px] text-muted-foreground">
                            {formatDate(keyword.last_checked_at)}
                          </p>
                        )}
                      </td>
                      {/* 落地页：ranking_url 真值；负责人：模型无字段 → 占位 */}
                      <td className="max-w-[160px] truncate px-2 py-2 text-xs text-muted-foreground" title={keyword.ranking_url || undefined}>
                        {keyword.ranking_url || '—'}
                      </td>
                      <td className="px-2 py-2 text-muted-foreground">—</td>
                      <td className="px-4 py-2">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => openEdit(keyword)}
                            title="编辑指标"
                          >
                            <Pencil className="size-3" />
                            编辑指标
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={briefingId === keyword.id}
                            onClick={() => void createBrief(keyword)}
                            title="生成 Brief"
                          >
                            {briefingId === keyword.id ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Sparkles className="size-3" />
                            )}
                            生成 Brief
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            className="text-muted-foreground hover:text-red-600"
                            onClick={() => setDeleteTarget(keyword)}
                            aria-label="删除关键词"
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        )}
      </div>

      <p className="text-[11px] leading-4 text-muted-foreground">
        指标口径：点击/展现/CTR 为近 28 天；排名与搜索量为最近一次采集或导入值。
        未填即「—」，不代表为 0。GSC 接入前用 CSV 导入（GSC 导出列名可直接识别）。
      </p>

      {/* 添加关键词 */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>添加关键词</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-keyword">
                关键词
              </label>
              <Input
                id="kw-keyword"
                placeholder="如 carbon steel flange manufacturer"
                value={createDraft.keyword}
                onChange={(event) =>
                  setCreateDraft((draft) => ({ ...draft, keyword: event.target.value }))
                }
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-engine">
                  引擎
                </label>
                <select
                  id="kw-engine"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={createDraft.engine}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({
                      ...draft,
                      engine: event.target.value as KeywordEngine,
                    }))
                  }
                >
                  <option value="seo">SEO（Google 搜索）</option>
                  <option value="geo">GEO（AI 引擎问题）</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-intent">
                  意图
                </label>
                <select
                  id="kw-intent"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={createDraft.intent}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, intent: event.target.value }))
                  }
                >
                  <option value="">未指定</option>
                  <option value="commercial">商业</option>
                  <option value="transactional">交易</option>
                  <option value="informational">信息</option>
                  <option value="comparison">对比</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-priority">
                  优先级
                </label>
                <select
                  id="kw-priority"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={createDraft.priority}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, priority: event.target.value }))
                  }
                >
                  {PRIORITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-market">
                  目标市场
                </label>
                <Input
                  id="kw-market"
                  placeholder="如 US / DE / RU"
                  value={createDraft.target_market}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, target_market: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-language">
                  语言
                </label>
                <Input
                  id="kw-language"
                  placeholder="如 en"
                  value={createDraft.language}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, language: event.target.value }))
                  }
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-cluster">
                  簇
                </label>
                <Input
                  id="kw-cluster"
                  placeholder="如 flange"
                  value={createDraft.cluster}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, cluster: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-volume">
                  月搜索量
                </label>
                <Input
                  id="kw-volume"
                  inputMode="numeric"
                  placeholder="如 720"
                  value={createDraft.monthly_volume}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, monthly_volume: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="kw-difficulty">
                  难度
                </label>
                <Input
                  id="kw-difficulty"
                  inputMode="numeric"
                  placeholder="0–100"
                  value={createDraft.difficulty}
                  onChange={(event) =>
                    setCreateDraft((draft) => ({ ...draft, difficulty: event.target.value }))
                  }
                />
              </div>
            </div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button disabled={creating} onClick={() => void submitCreate()}>
              {creating && <Loader2 className="size-3.5 animate-spin" />}
              加入台账
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 编辑指标 */}
      <Dialog open={editTarget !== null} onOpenChange={(open) => !open && setEditTarget(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>编辑指标 · {editTarget?.keyword ?? ''}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-rank">
                  当前排名
                </label>
                <Input
                  id="edit-rank"
                  inputMode="numeric"
                  placeholder="如 14"
                  value={editDraft.current_rank}
                  onChange={(event) =>
                    setEditDraft((draft) => ({ ...draft, current_rank: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-cluster">
                  簇
                </label>
                <Input
                  id="edit-cluster"
                  placeholder="如 flange"
                  value={editDraft.cluster}
                  onChange={(event) =>
                    setEditDraft((draft) => ({ ...draft, cluster: event.target.value }))
                  }
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-url">
                排名页面 URL
              </label>
              <Input
                id="edit-url"
                placeholder="https://…"
                value={editDraft.ranking_url}
                onChange={(event) =>
                  setEditDraft((draft) => ({ ...draft, ranking_url: event.target.value }))
                }
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-clicks">
                  28 天点击
                </label>
                <Input
                  id="edit-clicks"
                  inputMode="numeric"
                  value={editDraft.clicks_28d}
                  onChange={(event) =>
                    setEditDraft((draft) => ({ ...draft, clicks_28d: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-impr">
                  28 天展现
                </label>
                <Input
                  id="edit-impr"
                  inputMode="numeric"
                  value={editDraft.impressions_28d}
                  onChange={(event) =>
                    setEditDraft((draft) => ({ ...draft, impressions_28d: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-ctr">
                  CTR
                </label>
                <Input
                  id="edit-ctr"
                  placeholder="如 0.014"
                  value={editDraft.ctr}
                  onChange={(event) =>
                    setEditDraft((draft) => ({ ...draft, ctr: event.target.value }))
                  }
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-coverage">
                  覆盖状态
                </label>
                <select
                  id="edit-coverage"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={editDraft.coverage}
                  onChange={(event) =>
                    setEditDraft((draft) => ({
                      ...draft,
                      coverage: event.target.value as KeywordCoverage,
                    }))
                  }
                >
                  <option value="none">未覆盖</option>
                  <option value="planned">已排期</option>
                  <option value="live">已上线</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="edit-priority">
                  优先级
                </label>
                <select
                  id="edit-priority"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={editDraft.priority}
                  onChange={(event) =>
                    setEditDraft((draft) => ({ ...draft, priority: event.target.value }))
                  }
                >
                  <option value="">未指定</option>
                  {PRIORITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              CTR 用小数（1.4% 填 0.014）；留空表示该项暂无数据。
            </p>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditTarget(null)}>
              取消
            </Button>
            <Button disabled={savingEdit} onClick={() => void submitEdit()}>
              {savingEdit && <Loader2 className="size-3.5 animate-spin" />}
              保存
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 导入 CSV */}
      <Dialog
        open={importOpen}
        onOpenChange={(open) => {
          setImportOpen(open);
          if (!open) setImportResult(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>导入关键词 CSV</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">引擎</span>
              <select
                aria-label="导入引擎"
                className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                value={importEngine}
                onChange={(event) => setImportEngine(event.target.value as KeywordEngine)}
              >
                <option value="seo">SEO</option>
                <option value="geo">GEO</option>
              </select>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setImportText(SAMPLE_CSV);
                  setImportResult(null);
                }}
              >
                <Download className="size-3" />
                填入示例
              </Button>
              <span className="text-[11px] text-muted-foreground">
                示例仅供格式参考，不是真实指标
              </span>
            </div>
            <Textarea
              rows={9}
              spellCheck={false}
              className="font-mono text-[11px]"
              placeholder={
                'keyword,volume,difficulty,rank,url,clicks,impressions,ctr,cluster,intent,market\n' +
                'carbon steel flange manufacturer,720,38,14,https://example.com/flange,12,860,1.4%,flange,commercial,US'
              }
              value={importText}
              onChange={(event) => {
                setImportText(event.target.value);
                setImportResult(null);
              }}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span>
                可识别表头：keyword / volume / difficulty / rank / url / clicks / impressions /
                ctr / cluster / intent / market
              </span>
            </div>
            {importText.trim() && (
              <div className="rounded-lg border bg-muted/30 px-3 py-2 text-[11px]">
                {parsed.headerError ? (
                  <p className="text-red-600">{parsed.headerError}</p>
                ) : (
                  <>
                    <p>
                      解析 <span className="font-semibold tabular-nums">{parsed.rows.length}</span> 行
                      可导入，跳过{' '}
                      <span className="font-semibold tabular-nums">{parsed.skipped}</span> 行
                      {parsed.skipped > 0 ? '（关键词为空）' : ''}
                    </p>
                    {parsed.preview.length > 0 && (
                      <p className="mt-1 truncate text-muted-foreground">
                        预览：{parsed.preview.join(' · ')}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
            {importResult && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800">
                <p className="font-medium">
                  导入完成：新增 {importResult.created}，更新 {importResult.updated}，跳过{' '}
                  {importResult.skipped}
                </p>
                {importResult.errors.length > 0 && (
                  <ul className="mt-1 list-disc pl-4">
                    {importResult.errors.slice(0, 5).map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setImportOpen(false)}>
              关闭
            </Button>
            <Button
              disabled={importing || parsed.headerError !== null || parsed.rows.length === 0}
              onClick={() => void submitImport()}
            >
              {importing && <Loader2 className="size-3.5 animate-spin" />}
              导入 {parsed.headerError === null ? parsed.rows.length : 0} 行
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除关键词</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            将删除「{deleteTarget?.keyword}」及其指标记录，已生成的 Brief 不受影响。此操作不可撤销。
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void submitDelete()}>
              {deleting && <Loader2 className="size-3.5 animate-spin" />}
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
