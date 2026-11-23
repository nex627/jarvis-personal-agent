// 内容流水线页签：Brief 从立项到上线的看板。
//
// 分工明确：本页只做状态流转与验收（派活、提交复核、批准/打回、标记上线），
// 具体撰写与改写由建站专家在会话里完成。上线必须填真实可打开地址，
// 否则验收就形同虚设。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Undo2,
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
  EmptyHint,
  INTENT_LABELS,
  PRIORITY_OPTIONS,
  Pill,
  SCHEMA_TYPES,
  apiErrorMessage,
  formatDate,
  formatInt,
  normalizePriority,
  priorityLabel,
  priorityTone,
} from './shared';
import { dispatchToSiteExpert } from './dispatch';
import type {
  BriefCounts,
  BriefStatus,
  ContentBrief,
  Diagnostics,
  DiagGap,
  SitePageRecord,
} from './types';

const BASE = '/api/business/website';

/** 流水线页签入参。 */
export interface PipelineTabProps {
  /** Brief 状态变化后刷新概览。 */
  onChanged: () => Promise<void>;
}

/** 看板六列：recheck / canceled 不进列，只在筛选里可查。 */
const COLUMNS: Array<{ key: BriefStatus; label: string; hint: string }> = [
  { key: 'backlog', label: '待立项', hint: '缺口已确认' },
  { key: 'assigned', label: '已派活', hint: '已交给写手' },
  { key: 'drafting', label: '撰写中', hint: '内容生产中' },
  { key: 'review', label: '待审', hint: '等人工验收' },
  { key: 'approved', label: '已批准', hint: '待发布上线' },
  { key: 'published', label: '已上线', hint: '线上可访问' },
];

/** 新建 Brief 草稿。 */
interface BriefDraft {
  keywordId: string;
  primaryKeyword: string;
  title: string;
  intent: string;
  outline: string;
  faq: string;
  schemaType: string;
  internalLinks: string;
  targetWords: string;
  priority: string;
}

const EMPTY_BRIEF_DRAFT: BriefDraft = {
  keywordId: '',
  primaryKeyword: '',
  title: '',
  intent: 'commercial',
  outline: '',
  faq: '',
  schemaType: 'Article',
  internalLinks: '',
  targetWords: '1200',
  priority: '2',
};

/** 多行文本 → JSON 字符串数组；空行丢弃。 */
function linesToJson(text: string): string | undefined {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? JSON.stringify(lines) : undefined;
}

/**
 * Brief 里的列表字段 → string[]。
 * 后端既给 JSON 字符串也给 `_list` 数组别名，优先用别名，退化为解析 JSON。
 */
function briefList(value: string | null, alias?: string[] | null): string[] {
  if (Array.isArray(alias) && alias.length > 0) {
    return alias.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  }
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is string => typeof item === 'string' && item.trim() !== '',
      );
    }
  } catch {
    // 不是 JSON：当单条纯文本处理
  }
  return value.trim() ? [value.trim()] : [];
}

/** 是否为可打开的 http(s) 地址。 */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function PipelineTab({ onChanged }: PipelineTabProps) {
  const [briefs, setBriefs] = useState<ContentBrief[]>([]);
  const [counts, setCounts] = useState<BriefCounts | null>(null);
  const [pages, setPages] = useState<SitePageRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'' | BriefStatus>('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // 新建 Brief
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<BriefDraft>(EMPTY_BRIEF_DRAFT);
  const [gaps, setGaps] = useState<DiagGap[]>([]);
  const [creating, setCreating] = useState(false);

  // 标记上线
  const [publishTarget, setPublishTarget] = useState<ContentBrief | null>(null);
  const [publishUrl, setPublishUrl] = useState('');
  const [publishing, setPublishing] = useState(false);

  // 删除
  const [deleteTarget, setDeleteTarget] = useState<ContentBrief | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const query = statusFilter ? `?status=${statusFilter}` : '';
    try {
      const [briefData, pageData] = await Promise.all([
        api.get<{ briefs: ContentBrief[]; counts: BriefCounts }>(`${BASE}/briefs${query}`),
        api.get<{ pages: SitePageRecord[] }>(`${BASE}/pages`).catch(() => ({ pages: [] })),
      ]);
      // priority 可能是 high/medium/low 或 1/2/3，统一收敛成数字再渲染。
      setBriefs(
        (briefData.briefs ?? []).map((brief) => ({
          ...brief,
          priority: normalizePriority(brief.priority_value ?? brief.priority),
        })),
      );
      setCounts(briefData.counts ?? null);
      setPages(pageData.pages ?? []);
    } catch (err) {
      setError(apiErrorMessage(err, '内容流水线加载失败'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadGaps = useCallback(async () => {
    try {
      const data = await api.get<Diagnostics>(`${BASE}/diagnostics`);
      setGaps(data.gaps ?? []);
    } catch {
      setGaps([]);
    }
  }, []);

  useEffect(() => {
    if (createOpen) void loadGaps();
  }, [createOpen, loadGaps]);

  const pageById = useMemo(() => {
    const map = new Map<string, SitePageRecord>();
    pages.forEach((page) => map.set(page.id, page));
    return map;
  }, [pages]);

  const visibleColumns = statusFilter
    ? COLUMNS.filter((column) => column.key === statusFilter)
    : COLUMNS;

  const briefsByStatus = useCallback(
    (status: BriefStatus) => briefs.filter((brief) => brief.status === status),
    [briefs],
  );

  const changeStatus = async (
    brief: ContentBrief,
    status: BriefStatus,
    successText: string,
    page?: { slug?: string; title?: string; published_url?: string; word_count?: number },
  ) => {
    setBusyId(brief.id);
    try {
      await api.post(`${BASE}/briefs/${brief.id}/status`, page ? { status, page } : { status });
      toast.success(successText);
      await Promise.all([load(), onChanged()]);
      return true;
    } catch (err) {
      toast.error(apiErrorMessage(err, '状态更新失败'));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  /** 派活：先落库 assigned，再唤醒建站专家；落库失败就不打扰专家。 */
  const assignToExpert = async (brief: ContentBrief) => {
    const ok = await changeStatus(brief, 'assigned', `已将「${brief.title || brief.primary_keyword}」派给建站专家`);
    if (!ok) return;
    const outline = briefList(brief.outline, brief.outline_list);
    const faq = briefList(brief.faq_questions, brief.faq_questions_list);
    const links = briefList(brief.internal_links, brief.internal_links_list);
    const bullet = (items: string[]) => items.map((item) => `- ${item}`).join('\n');
    const context = [
      `Brief ID：${brief.id}`,
      `主关键词：${brief.primary_keyword}`,
      `建议标题：${brief.title}`,
      brief.intent && `搜索意图：${INTENT_LABELS[brief.intent] ?? brief.intent}`,
      brief.priority !== null && `优先级：${priorityLabel(brief.priority)}`,
      brief.target_words !== null && `目标词数：${brief.target_words}`,
      brief.schema_type && `Schema：${brief.schema_type}`,
      outline.length > 0 && `大纲：\n${bullet(outline)}`,
      faq.length > 0 && `FAQ：\n${bullet(faq)}`,
      links.length > 0 && `内链建议：\n${bullet(links)}`,
      brief.note && `备注：${brief.note}`,
    ]
      .filter(Boolean)
      .join('\n');
    await dispatchToSiteExpert('brief', context);
  };

  /**
   * 提交复核。
   *
   * 后端状态机不允许 assigned 直达 review（assigned 只能先到 drafting），
   * 但用户意图是「这篇写完了，进入验收」，所以这里按允许路径走两步：
   * assigned → drafting → review。任一步失败都会停在中途并给出可恢复的提示。
   */
  const submitForReview = async (brief: ContentBrief) => {
    if (brief.status === 'assigned') {
      const started = await changeStatus(brief, 'drafting', '已开始撰写，正在进入复核');
      if (!started) return;
    }
    await changeStatus(brief, 'review', '已提交复核，等待验收');
  };

  const submitCreate = async () => {
    if (!draft.primaryKeyword.trim()) {
      toast.error('请填写主关键词');
      return;
    }
    setCreating(true);
    try {
      await api.post(`${BASE}/briefs`, {
        keyword_id: draft.keywordId || undefined,
        primary_keyword: draft.primaryKeyword.trim(),
        title: draft.title.trim() || draft.primaryKeyword.trim(),
        intent: draft.intent || undefined,
        outline: linesToJson(draft.outline),
        faq_questions: linesToJson(draft.faq),
        schema_type: draft.schemaType || undefined,
        internal_links: linesToJson(draft.internalLinks),
        target_words: draft.targetWords.trim() ? Number(draft.targetWords) : undefined,
        priority: draft.priority ? Number(draft.priority) : undefined,
      });
      toast.success('Brief 已创建，去「待立项」派活');
      setCreateOpen(false);
      setDraft(EMPTY_BRIEF_DRAFT);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '创建 Brief 失败'));
    } finally {
      setCreating(false);
    }
  };

  const submitPublish = async () => {
    if (!publishTarget) return;
    if (!isHttpUrl(publishUrl)) {
      toast.error('请填写浏览器能打开的真实地址（以 http:// 或 https:// 开头）');
      return;
    }
    setPublishing(true);
    const ok = await changeStatus(
      publishTarget,
      'published',
      '已标记上线，记得 28 天后复查',
      {
        title: publishTarget.title || publishTarget.primary_keyword,
        published_url: publishUrl.trim(),
      },
    );
    setPublishing(false);
    if (ok) {
      setPublishTarget(null);
      setPublishUrl('');
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`${BASE}/briefs/${deleteTarget.id}`);
      toast.success(`已删除 Brief「${deleteTarget.title || deleteTarget.primary_keyword}」`);
      setDeleteTarget(null);
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast.error(apiErrorMessage(err, '删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  const publishedUrlOf = (brief: ContentBrief): string | null => {
    if (!brief.page_id) return null;
    const page = pageById.get(brief.page_id);
    return page?.published_url ?? null;
  };

  return (
    <div className="space-y-3">
      {/* 头部工具条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setStatusFilter('')}
            className={`rounded-md px-2.5 py-1.5 text-xs transition-colors ${
              statusFilter === ''
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted'
            }`}
          >
            全部
          </button>
          {COLUMNS.map((column) => (
            <button
              key={column.key}
              type="button"
              onClick={() => setStatusFilter(column.key)}
              className={`rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                statusFilter === column.key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {column.label}
              <span className="ml-1 tabular-nums opacity-70">
                {counts ? formatInt(counts[column.key as keyof BriefCounts]) : '—'}
              </span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw className="size-3.5" />
            刷新
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />
            新建 Brief
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <p>{error}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-16 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载内容流水线…
        </div>
      ) : (
        <div
          className={`grid gap-3 ${
            visibleColumns.length === 1
              ? 'grid-cols-1'
              : 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6'
          }`}
        >
          {visibleColumns.map((column) => {
            const items = briefsByStatus(column.key);
            return (
              <section key={column.key} className="rounded-xl border bg-card">
                <div className="flex items-center gap-2 border-b px-3 py-2">
                  <h3 className="text-xs font-semibold">{column.label}</h3>
                  <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">
                    {items.length}
                  </span>
                  <span className="ml-auto text-[10px] text-muted-foreground">{column.hint}</span>
                </div>
                <div className="space-y-2 p-2">
                  {items.length === 0 ? (
                    <p className="py-6 text-center text-[11px] text-muted-foreground">
                      暂无
                    </p>
                  ) : (
                    items.map((brief) => {
                      const busy = busyId === brief.id;
                      const url = publishedUrlOf(brief);
                      return (
                        <article
                          key={brief.id}
                          className="rounded-lg border bg-background p-2.5 transition-colors hover:border-foreground/20"
                        >
                          <div className="flex items-start gap-1.5">
                            <p
                              className="line-clamp-2 min-w-0 flex-1 text-xs font-medium leading-5"
                              title={brief.title || brief.primary_keyword}
                            >
                              {brief.title || brief.primary_keyword}
                            </p>
                            {brief.priority !== null && (
                              <Pill tone={priorityTone(brief.priority)}>
                                {priorityLabel(brief.priority)}
                              </Pill>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            主词：{brief.primary_keyword}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                            {brief.target_words !== null && (
                              <span className="tabular-nums">{brief.target_words} 词</span>
                            )}
                            {brief.schema_type && <span>{brief.schema_type}</span>}
                            <span>截止 {formatDate(brief.due_at)}</span>
                            <span>{brief.assignee || '未指派'}</span>
                          </div>

                          {column.key === 'published' && (
                            <div className="mt-1.5 border-t pt-1.5">
                              {url ? (
                                <a
                                  href={url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="flex items-center gap-1 text-[10px] text-primary hover:underline"
                                >
                                  <ExternalLink className="size-3 shrink-0" />
                                  <span className="truncate">{url}</span>
                                </a>
                              ) : (
                                <p className="text-[10px] text-muted-foreground">未记录上线地址</p>
                              )}
                            </div>
                          )}

                          <div className="mt-2 flex flex-wrap gap-1">
                            {/* 【docs/145 §2.1】打开内容详情整页（原型 contentDetailPage） */}
                            <Link
                              to={`/website/content/${encodeURIComponent(brief.id)}`}
                              className="inline-flex items-center gap-1 rounded-md border border-input px-1.5 py-0.5 text-[10px] font-medium text-foreground hover:bg-muted"
                            >
                              详情 <ExternalLink className="size-3" />
                            </Link>
                            {column.key === 'backlog' && (
                              <>
                                <Button
                                  size="xs"
                                  disabled={busy}
                                  onClick={() => void assignToExpert(brief)}
                                >
                                  {busy ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Send className="size-3" />
                                  )}
                                  派给建站专家
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  className="text-muted-foreground hover:text-red-600"
                                  onClick={() => setDeleteTarget(brief)}
                                  aria-label="删除 Brief"
                                >
                                  <Trash2 className="size-3" />
                                </Button>
                              </>
                            )}

                            {(column.key === 'assigned' || column.key === 'drafting') && (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void submitForReview(brief)}
                              >
                                {busy ? (
                                  <Loader2 className="size-3 animate-spin" />
                                ) : (
                                  <ArrowRight className="size-3" />
                                )}
                                提交复核
                              </Button>
                            )}

                            {column.key === 'review' && (
                              <>
                                <Button
                                  size="xs"
                                  disabled={busy}
                                  onClick={() => void changeStatus(brief, 'approved', '已批准，可以安排上线')}
                                >
                                  <Check className="size-3" />
                                  批准
                                </Button>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => void changeStatus(brief, 'drafting', '已打回撰写')}
                                >
                                  <Undo2 className="size-3" />
                                  打回
                                </Button>
                              </>
                            )}

                            {column.key === 'approved' && (
                              <Button
                                size="xs"
                                onClick={() => {
                                  setPublishTarget(brief);
                                  setPublishUrl('');
                                }}
                              >
                                <Check className="size-3" />
                                标记上线
                              </Button>
                            )}

                            {column.key === 'published' && (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  void dispatchToSiteExpert(
                                    'recheck',
                                    [
                                      `页面：${brief.title || brief.primary_keyword}`,
                                      url && `上线地址：${url}`,
                                      `主关键词：${brief.primary_keyword}`,
                                      '上线已满 28 天，请复查排名与 GEO 引用情况。',
                                    ]
                                      .filter(Boolean)
                                      .join('\n'),
                                  )
                                }
                              >
                                <RotateCcw className="size-3" />
                                28 天后复查
                              </Button>
                            )}
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {!loading && briefs.length === 0 && statusFilter === '' && (
        <EmptyHint
          text="流水线是空的"
          hint="从「概览」的缺口一键生成 Brief，或让建站专家批量出 Brief 后导入。"
        />
      )}

      <p className="text-[11px] leading-4 text-muted-foreground">
        流程约定：待立项 → 派活（建站专家接手）→ 撰写中 → 待审 → 已批准 → 标记上线。
        「标记上线」必须填真实可访问地址，28 天后回到本页点复查。
      </p>

      {/* 新建 Brief */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>新建 Brief</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-gap">
                从内容缺口选词
              </label>
              <select
                id="brief-gap"
                className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                value={draft.keywordId}
                onChange={(event) => {
                  const gap = gaps.find((item) => (item.keyword_id ?? item.keyword) === event.target.value);
                  setDraft((prev) => ({
                    ...prev,
                    keywordId: event.target.value,
                    primaryKeyword: gap ? gap.keyword : prev.primaryKeyword,
                    title: gap ? gap.keyword : prev.title,
                  }));
                }}
              >
                <option value="">不使用缺口（手填主词）</option>
                {gaps.map((gap) => (
                  <option key={gap.keyword_id ?? gap.keyword} value={gap.keyword_id ?? gap.keyword}>
                    {gap.keyword}（量 {gap.volume ?? '—'}，簇 {gap.cluster || '未分簇'}）
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-keyword">
                  主关键词
                </label>
                <Input
                  id="brief-keyword"
                  placeholder="如 carbon steel flange manufacturer"
                  value={draft.primaryKeyword}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, primaryKeyword: event.target.value }))
                  }
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-title">
                  建议标题
                </label>
                <Input
                  id="brief-title"
                  placeholder="如 Carbon Steel Flange Manufacturer"
                  value={draft.title}
                  onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-intent">
                  搜索意图
                </label>
                <select
                  id="brief-intent"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={draft.intent}
                  onChange={(event) => setDraft((prev) => ({ ...prev, intent: event.target.value }))}
                >
                  <option value="commercial">商业</option>
                  <option value="transactional">交易</option>
                  <option value="informational">信息</option>
                  <option value="comparison">对比</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-schema">
                  Schema 类型
                </label>
                <select
                  id="brief-schema"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={draft.schemaType}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, schemaType: event.target.value }))
                  }
                >
                  {SCHEMA_TYPES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-priority">
                  优先级
                </label>
                <select
                  id="brief-priority"
                  className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs"
                  value={draft.priority}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, priority: event.target.value }))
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
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-outline">
                大纲（每行一条 H2）
              </label>
              <Textarea
                id="brief-outline"
                rows={4}
                placeholder={'What is a carbon steel flange\nMaterial grades and standards\nHow to choose a supplier'}
                value={draft.outline}
                onChange={(event) => setDraft((prev) => ({ ...prev, outline: event.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-faq">
                FAQ 问题（每行一条）
              </label>
              <Textarea
                id="brief-faq"
                rows={3}
                placeholder={'What is the MOQ?\nWhich standards do you follow?'}
                value={draft.faq}
                onChange={(event) => setDraft((prev) => ({ ...prev, faq: event.target.value }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-links">
                内链建议（每行一条）
              </label>
              <Textarea
                id="brief-links"
                rows={2}
                placeholder={'/products/slip-on-flange\n/faq/flange-standards'}
                value={draft.internalLinks}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, internalLinks: event.target.value }))
                }
              />
            </div>
            <div className="w-32">
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor="brief-words">
                目标词数
              </label>
              <Input
                id="brief-words"
                inputMode="numeric"
                value={draft.targetWords}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, targetWords: event.target.value }))
                }
              />
            </div>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button disabled={creating} onClick={() => void submitCreate()}>
              {creating && <Loader2 className="size-3.5 animate-spin" />}
              创建 Brief
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 标记上线 */}
      <Dialog
        open={publishTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPublishTarget(null);
            setPublishUrl('');
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>标记上线</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              「{publishTarget?.title || publishTarget?.primary_keyword}」已批准，请填写页面上线后的
              真实地址：填浏览器能打开的地址（以 http:// 或 https:// 开头），不填不能提交。
            </p>
            <Input
              autoFocus
              placeholder="https://www.example.com/products/slip-on-flange"
              value={publishUrl}
              onChange={(event) => setPublishUrl(event.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              这个地址会作为验收依据，28 天后复查排名与 GEO 引用时也用它。
            </p>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPublishTarget(null)}>
              取消
            </Button>
            <Button
              disabled={publishing || !isHttpUrl(publishUrl)}
              onClick={() => void submitPublish()}
            >
              {publishing && <Loader2 className="size-3.5 animate-spin" />}
              确认上线
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除 Brief</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            将删除「{deleteTarget?.title || deleteTarget?.primary_keyword}」。
            若已派给建站专家，请自行在会话里说明作废。此操作不可撤销。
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

      <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
        <Sparkles className="size-3" />
        需要批量补 Brief？在概览页点「批量出 Brief」，建站专家会按缺口一次给 5 条。
      </p>
    </div>
  );
}
