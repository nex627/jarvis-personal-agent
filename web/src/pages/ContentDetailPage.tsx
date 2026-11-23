/**
 * 网站内容详情整页 `/website/content/:id`（docs/145 §2.1 第三项）
 *
 * 原型 `contentDetailPage()` 结构：
 *   pageHead + entity-hero（WEBSITE CONTENT / 标题 + 状态 / 关键词·目标·截止）
 *   → 4 KPI（月搜索量 / 当前排名 / 字数进度 / 已上线内容）
 *   → 4 页签：概览（内容概要 + 大纲 + 右栏写作目标/落地页）、
 *             Brief 与大纲、SEO 与内链、审核与发布
 *
 * 数据用独立站现有管线：GET /api/business/website/briefs + /pages + /keywords，
 * 按 brief id 定位。真值：标题/主关键词/大纲/FAQ/内链/目标字数/负责人/截止/
 * 状态/优先级；页面地址取 pages 里 page_id 对应的 published_url。
 *
 * 取舍（不编数）：
 *   - ContentBrief 没有「已写字数 / 摘要 excerpt / SEO 标题描述 slug / 审核项」字段 →
 *     一律 `—` 或空态说明，不编 0、不造假 SEO 预览；
 *   - 月搜索量 / 当前排名 / 字数进度：Brief 本身没有，尝试从关键词表按主词匹配，
 *     匹配不到显示 `—`；字数进度因无已写字数不计算百分比；
 *   - 状态流转按 BRIEF_STATUS_LABELS 显示中文，不虚构审核轨迹。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  FileText,
  Globe2,
  Link2,
  Search,
  Target,
  TrendingUp,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';
import { api } from '@/api/client';
import {
  BRIEF_STATUS_LABELS,
  formatDate,
  normalizePriority,
  priorityLabel,
} from '@/components/website/shared';
import type {
  ContentBrief,
  SiteKeyword,
  SitePageRecord,
} from '@/components/website/types';

const BASE = '/api/business/website';
const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'brief', label: 'Brief 与大纲' },
  { key: 'seo', label: 'SEO 与内链' },
  { key: 'review', label: '审核与发布' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

/** Brief 列表字段 → string[]（与 PipelineTab.briefList 同口径） */
function briefList(value: string | null, alias?: string[] | null): string[] {
  if (Array.isArray(alias) && alias.length > 0) {
    return alias.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  }
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
    }
  } catch {
    /* 纯文本当单条 */
  }
  return value.trim() ? [value.trim()] : [];
}

export default function ContentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [brief, setBrief] = useState<ContentBrief | null>(null);
  const [pages, setPages] = useState<SitePageRecord[]>([]);
  const [keywords, setKeywords] = useState<SiteKeyword[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TabKey>('overview');

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const [briefRes, pageRes, kwRes] = await Promise.all([
        api.get<{ briefs: ContentBrief[] }>(`${BASE}/briefs`),
        api.get<{ pages: SitePageRecord[] }>(`${BASE}/pages`).catch(() => ({ pages: [] })),
        api.get<{ keywords: SiteKeyword[] }>(`${BASE}/keywords`).catch(() => ({ keywords: [] })),
      ]);
      const hit = (briefRes.briefs ?? []).find((b) => b.id === id) ?? null;
      setBrief(hit);
      setPages(pageRes.pages ?? []);
      setKeywords(kwRes.keywords ?? []);
    } catch {
      /* 保留空态 */
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const outline = useMemo(
    () => (brief ? briefList(brief.outline, brief.outline_list) : []),
    [brief],
  );
  const faqs = useMemo(
    () => (brief ? briefList(brief.faq_questions, brief.faq_questions_list) : []),
    [brief],
  );
  const links = useMemo(
    () => (brief ? briefList(brief.internal_links, brief.internal_links_list) : []),
    [brief],
  );
  const keyword = useMemo(
    () => (brief ? keywords.find((k) => k.keyword === brief.primary_keyword) ?? null : null),
    [brief, keywords],
  );
  const page = useMemo(
    () => (brief?.page_id ? pages.find((p) => p.id === brief.page_id) ?? null : null),
    [brief, pages],
  );
  const publishedCount = useMemo(
    () => pages.filter((p) => p.status === 'published' || p.published_url).length,
    [pages],
  );

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">正在加载内容…</div>
      </PageBody>
    );
  }
  if (!brief) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">没有找到这份内容</p>
          <p className="mt-1 text-xs text-muted-foreground">它可能已被删除，或链接里的编号不正确。</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/website')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回独立站
          </Button>
        </div>
      </PageBody>
    );
  }

  const statusLabel = BRIEF_STATUS_LABELS[brief.status] ?? brief.status;
  const priority = normalizePriority(brief.priority_value ?? brief.priority);
  const pageUrl = page?.published_url ?? null;

  return (
    <PageBody>
      {/* ── 实体头 ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400">
          <FileText className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            WEBSITE CONTENT
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">{brief.title || brief.primary_keyword}</h1>
            <Badge variant="outline">{statusLabel}</Badge>
            {priority !== null && <Badge variant="outline">{priorityLabel(priority)}优先级</Badge>}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {brief.primary_keyword} · 目标 {brief.target_words ?? '—'} 词 · 截止 {formatDate(brief.due_at)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate('/website')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回独立站
          </Button>
        </div>
      </div>

      {/* ── 指标条 ─────────────────────────────────────────────────── */}
      <StatGrid>
        <Stat icon={Search} tone="navy" label="月搜索量" value={keyword?.monthly_volume ?? '—'} meta={brief.primary_keyword} />
        <Stat
          icon={TrendingUp}
          tone="green"
          label="当前排名"
          value={keyword?.current_rank ? `#${keyword.current_rank}` : '未排名'}
          meta={keyword?.coverage ? `覆盖 ${keyword.coverage}` : '—'}
        />
        <Stat
          icon={FileText}
          tone="bronze"
          label="字数进度"
          value="—"
          meta={`目标 ${brief.target_words ?? '—'} 词 · 已写字数无数据源`}
        />
        <Stat icon={Globe2} tone="navy" label="已上线内容" value={publishedCount} meta="页面台账口径" />
      </StatGrid>

      {/* ── 页签 ───────────────────────────────────────────────────── */}
      <div className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            aria-current={tab === t.key ? 'page' : undefined}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === t.key
                ? 'bg-primary text-primary-foreground'
                : 'bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
          <div className="space-y-4 xl:col-span-2">
            <Panel title="内容概要" subtitle={`${brief.primary_keyword} · 目标 ${brief.target_words ?? '—'} 词`}>
              <div className="px-5 py-4">
                <p className="rounded-lg bg-muted/40 p-3 text-sm leading-6 text-foreground/85">
                  {brief.note || '尚未填写摘要。开始写作后，这里会展示文章导语与核心结论。'}
                </p>
                <div className="mt-4 flex items-start justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">内容 Brief</span>
                  <span className="max-w-[65%] text-right text-foreground">{brief.note || '—'}</span>
                </div>
              </div>
            </Panel>
            <Panel title="大纲" subtitle={`${outline.length} 个章节`}>
              {outline.length ? (
                <div className="space-y-2 px-5 py-4">
                  {outline.map((o, i) => (
                    <div key={i} className="flex gap-3 text-sm">
                      <span className="tabular-nums text-muted-foreground">{String(i + 1).padStart(2, '0')}</span>
                      <span className="text-foreground">{o}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="px-5 py-10 text-center text-sm text-muted-foreground">
                  还没有大纲，可以让系统根据关键词和受众生成初稿大纲。
                </div>
              )}
            </Panel>
          </div>
          <div className="space-y-4">
            <Panel title="写作目标">
              <div className="space-y-2.5 px-5 py-4 text-sm">
                {[
                  ['主关键词', brief.primary_keyword],
                  ['负责人', brief.assignee || '未指派'],
                  ['截止日期', formatDate(brief.due_at)],
                  ['目标字数', brief.target_words != null ? `${brief.target_words} 词` : '—'],
                  ['内容意图', brief.intent || '—'],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">{k}</span>
                    <span className="text-right text-foreground">{v}</span>
                  </div>
                ))}
              </div>
            </Panel>
            <Panel title="落地页">
              <div className="space-y-2.5 px-5 py-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">URL</span>
                  <span className="max-w-[70%] break-all text-right text-xs text-foreground">
                    {pageUrl || '尚未上线'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">覆盖状态</span>
                  <span className="text-foreground">{keyword?.coverage ?? '待评估'}</span>
                </div>
                {pageUrl && (
                  <a href={pageUrl} target="_blank" rel="noreferrer" className="mt-1 flex w-full items-center justify-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted/50">
                    打开落地页 <ArrowRight className="size-3" />
                  </a>
                )}
              </div>
            </Panel>
          </div>
        </div>
      )}

      {tab === 'brief' && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <Panel title="Brief" subtitle="面向谁、解决什么问题、引到哪里">
            <div className="space-y-3 px-5 py-4 text-sm">
              {[
                ['目标受众', brief.intent || '—'],
                ['目标关键词', brief.primary_keyword],
                ['内容目标', brief.note || '—'],
                ['Schema 类型', brief.schema_type || '—'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-4">
                  <span className="shrink-0 text-muted-foreground">{k}</span>
                  <span className="text-right text-foreground">{v}</span>
                </div>
              ))}
              <div className="border-t border-border/70 pt-3">
                <div className="mb-2 text-xs font-medium text-muted-foreground">章节大纲</div>
                {outline.length ? (
                  <div className="space-y-1.5">
                    {outline.map((o, i) => (
                      <div key={i} className="flex items-start gap-2 text-sm">
                        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                        {String(i + 1).padStart(2, '0')} · {o}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">还没有大纲。</p>
                )}
              </div>
            </div>
          </Panel>
          <Panel title="FAQ 与内链" subtitle="GEO 会优先引用清晰的问答">
            <div className="px-5 py-4">
              <div className="text-xs font-medium text-muted-foreground">FAQ</div>
              {faqs.length ? (
                <div className="mt-2 space-y-2">
                  {faqs.map((f, i) => (
                    <div key={i} className="rounded-lg border border-border/70 p-2.5 text-sm">{f}</div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">还没有 FAQ，建议补充 3–5 个客户真实问题。</p>
              )}
              <div className="mt-4 border-t border-border/70 pt-3 text-xs font-medium text-muted-foreground">内链</div>
              {links.length ? (
                <div className="mt-2 space-y-1.5">
                  {links.map((l, i) => (
                    <div key={i} className="flex items-center gap-1.5 text-sm">
                      <Link2 className="size-3.5 text-muted-foreground" /> {l}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">暂无内链。</p>
              )}
            </div>
          </Panel>
        </div>
      )}

      {tab === 'seo' && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <Panel title="搜索结果预览" subtitle="标题与描述决定点击率">
            <div className="px-5 py-4">
              <div className="rounded-lg border border-border/70 bg-background p-3">
                <div className="text-sm text-sky-700 dark:text-sky-400">{brief.title || brief.primary_keyword}</div>
                <div className="mt-0.5 text-[11px] text-emerald-700 dark:text-emerald-400">
                  sanshiai.com/{page?.slug || 'content'}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {brief.note || '尚未填写 meta description。'}
                </div>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                SEO 标题 / Meta 描述 / URL Slug 无独立字段，预览暂用标题与 Brief 占位，未编造 SEO 数据。
              </p>
            </div>
          </Panel>
          <Panel title="关键词与内链" subtitle="内容要能回到产品和询价页">
            <div className="space-y-2.5 px-5 py-4 text-sm">
              {[
                ['主关键词', brief.primary_keyword],
                ['当前排名', keyword?.current_rank ? `#${keyword.current_rank}` : '未排名'],
                ['覆盖状态', keyword?.coverage ?? '—'],
                ['月搜索量', keyword?.monthly_volume ?? '—'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{k}</span>
                  <span className="text-foreground">{v}</span>
                </div>
              ))}
              <div className="border-t border-border/70 pt-3">
                <div className="mb-2 text-xs font-medium text-muted-foreground">内链清单（{links.length}）</div>
                {links.length ? links.map((l, i) => (
                  <div key={i} className="flex items-center gap-1.5 text-sm"><Link2 className="size-3.5 text-muted-foreground" /> {l}</div>
                )) : <p className="text-sm text-muted-foreground">建议至少添加 2 个内链：产品页与询价页。</p>}
              </div>
            </div>
          </Panel>
        </div>
      )}

      {tab === 'review' && (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <Panel title="上线前检查" subtitle="审核通过后才能发布">
            <div className="space-y-2.5 px-5 py-4 text-sm">
              {[
                { ok: faqs.length >= 3, label: `至少 3 个客户常见问题（当前 ${faqs.length}）` },
                { ok: links.length >= 2, label: `至少 2 个内链（当前 ${links.length}）` },
                { ok: outline.length > 0, label: `章节大纲（当前 ${outline.length} 节）` },
                { ok: Boolean(pageUrl), label: pageUrl ? '已发布落地页' : '尚未发布落地页' },
              ].map((c) => (
                <div key={c.label} className="flex items-start gap-2">
                  <CheckCircle2 className={`mt-0.5 size-4 shrink-0 ${c.ok ? 'text-emerald-500' : 'text-muted-foreground/50'}`} />
                  <span className={c.ok ? 'text-foreground' : 'text-muted-foreground'}>{c.label}</span>
                </div>
              ))}
              <p className="border-t border-border/70 pt-3 text-xs text-muted-foreground">
                SEO / 技术参数 / 合规表述的逐项审核结果无数据源，未编造审核轨迹。
              </p>
            </div>
          </Panel>
          <Panel title="状态流转" subtitle={`当前：${statusLabel}`}>
            <div className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {['待立项', '撰写中', '审核', '上线'].map((s, i) => (
                  <span key={s} className="flex items-center gap-1.5">
                    <Badge variant={statusLabel === s || (s === '审核' && ['待审', '已批准'].includes(statusLabel)) ? 'default' : 'outline'}>
                      {s}
                    </Badge>
                    {i < 3 && <ArrowRight className="size-3 text-muted-foreground" />}
                  </span>
                ))}
              </div>
              <div className="mt-5 space-y-2.5 text-sm">
                {[
                  ['负责人', brief.assignee || '未指派'],
                  ['截止', formatDate(brief.due_at)],
                  ['最近更新', formatDate(brief.updated_at)],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground">{k}</span>
                    <span className="text-foreground">{v}</span>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex gap-2">
                <Button variant="outline" size="sm" onClick={() => navigate('/website')}>
                  <Target className="mr-1 size-3.5" /> 回到内容管道
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => toast.info('派活/审核动作请在内容管道看板中操作')}
                >
                  审核与派活 <CalendarClock className="ml-1 size-3.5" />
                </Button>
              </div>
            </div>
          </Panel>
        </div>
      )}
    </PageBody>
  );
}
