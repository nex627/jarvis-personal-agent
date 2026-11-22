/**
 * 对话页侧栏「知识库」Tab —— 企业知识的检索与一键注入。
 *
 * 数据源与「知识库中心 → 企业知识」同一套：/api/business/knowledge
 * （按组织隔离、带版本与审计），不是 /api/kb/*（全局只读、依赖未部署的
 * kb-service，见 docs/126）。
 *
 * 为什么是「把正文取回来拼进消息」而不是「让 AI 自己去查」：
 * 容器侧目前没有任何 knowledge 工具（docs/126 体检结论），发一句
 * 「请查询知识库…」AI 无法执行，只能胡编。所以这里先 GET 条目详情，
 * 把最新版本正文原样插入对话上下文，AI 拿到的是真实原文。
 *
 * 术语边界：本 Tab 只读 + 注入；新建/编辑/删除统一在「知识库中心」
 * 完成，避免在 360px 侧栏里塞一整套编辑器。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Database,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  LayoutTemplate,
  Lightbulb,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Video,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useChatStore } from '../../stores/chat';
import { withBasePath } from '../../utils/url';

const TYPE_ICON: Record<string, LucideIcon> = {
  文档: FileText,
  模板: LayoutTemplate,
  案例: Lightbulb,
  图片: ImageIcon,
  视频: Video,
  链接: Link2,
};

const SCOPE_LABEL: Record<string, string> = {
  private: '仅自己',
  team: '组织内',
  public: '全平台',
};

/** 单条注入上限：正文超长时截断，避免把上下文撑爆。 */
const MAX_INJECT_CHARS = 6000;

interface KnowledgeItem {
  id: string;
  type: string;
  title: string;
  status: string;
  permission_scope: string;
  tags: string | string[];
  latest_version: number;
  updated_at: string;
}

interface SearchHit {
  id: string;
  title: string;
  type: string;
  version: number;
  snippet: string;
  /** 本地补进来的草稿命中（服务端检索只覆盖 published） */
  draft?: boolean;
}

function parseTags(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  try {
    const v = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function errText(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return '操作失败，请稍后重试';
}

function fmtTime(iso: string): string {
  if (!iso) return '';
  const t = new Date(iso.replace(' ', 'T'));
  if (Number.isNaN(t.getTime())) return iso.slice(0, 10);
  const diff = Date.now() - t.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(
    t.getDate(),
  ).padStart(2, '0')}`;
}

export function KnowledgeTab({ groupJid }: { groupJid: string }) {
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.get<{ items?: KnowledgeItem[] }>(
        '/api/business/knowledge',
      );
      setItems(res.items ?? []);
    } catch (err) {
      setLoadError(errText(err));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 检索：300ms 去抖，走服务端（正文命中也算）
  useEffect(() => {
    const q = keyword.trim();
    if (!q) {
      setHits(null);
      setSearching(false);
      return;
    }
    const mine = ++seq.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await api.get<{ results?: SearchHit[] }>(
            `/api/business/knowledge-search?q=${encodeURIComponent(q)}`,
          );
          if (mine === seq.current) setHits(res.results ?? []);
        } catch {
          if (mine === seq.current) setHits([]);
        } finally {
          if (mine === seq.current) setSearching(false);
        }
      })();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const published = useMemo(
    () => items.filter((i) => i.status === 'published').length,
    [items],
  );

  const inject = async (id: string, fallbackTitle: string, fallbackVersion = 1) => {
    const store = useChatStore.getState();
    const jid = store.currentGroup || groupJid;
    if (!jid) {
      toast.error('当前没有打开的对话');
      return;
    }
    setBusyId(id);
    try {
      const res = await api.get<{
        item?: KnowledgeItem;
        versions?: Array<{ version_no: number; content?: string }>;
      }>(`/api/business/knowledge/${id}`);
      const title = res.item?.title || fallbackTitle;
      const version = Number(
        res.item?.latest_version ?? res.versions?.[0]?.version_no ?? fallbackVersion,
      );
      const raw = String(res.versions?.[0]?.content ?? '').trim();
      if (!raw) {
        toast.error(`「${title}」还没有正文，先去知识库中心补上`);
        return;
      }
      const body =
        raw.length > MAX_INJECT_CHARS
          ? `${raw.slice(0, MAX_INJECT_CHARS)}\n\n…（正文共 ${raw.length} 字，此处已截断，完整内容见知识库「${title}」v${version}）`
          : raw;
      const text = `【企业知识 · ${title} · v${version}】\n\n${body}\n\n（以上是从企业知识库取回的原文，请以此为准；如与我的描述冲突，以知识库为准。）`;
      const ok = await store.sendMessage(jid, text);
      if (ok) toast.success(`已把「${title}」插入对话`);
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setBusyId(null);
    }
  };

  // 服务端检索只覆盖 published（business-knowledge.ts 的 knowledge-search），
  // 草稿在这里本地补一次标题/标签匹配；否则会出现「列表里明明有，搜却搜不到」。
  const draftHits = useMemo<SearchHit[]>(() => {
    const q = keyword.trim().toLowerCase();
    if (!q || hits === null) return [];
    const seen = new Set(hits.map((h) => h.id));
    return items
      .filter((i) => i.status === 'draft' && !seen.has(i.id))
      .filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          parseTags(i.tags).join(' ').toLowerCase().includes(q),
      )
      .map((i) => ({
        id: i.id,
        title: i.title,
        type: i.type,
        version: i.latest_version,
        snippet: '草稿 · 未发布，发布后可被全文检索',
        draft: true,
      }));
  }, [hits, items, keyword]);

  const list: Array<KnowledgeItem | SearchHit> =
    hits === null ? items : [...hits, ...draftHits];
  const showingHits = hits !== null;
  return (
    <div className="flex h-full flex-col">
      {/* 工具条 */}
      <div className="shrink-0 space-y-2 border-b border-border/60 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Database className="size-3" />
          企业知识
          <a
            href={withBasePath('/knowledge')}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-primary hover:bg-primary/10"
            title="打开知识库中心（新建、编辑、删除都在那里）"
          >
            管理
            <ExternalLink className="size-3" />
          </a>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-40"
            title="刷新"
            aria-label="刷新知识库"
          >
            <RefreshCw className={loading ? 'size-3 animate-spin' : 'size-3'} />
          </button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜标题、正文或标签"
            className="h-7 pr-7 pl-7 text-[11px]"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              aria-label="清除搜索"
            >
              <X className="size-3" />
            </button>
          )}
        </div>

        <p className="text-[10px] text-muted-foreground">
          {showingHits
            ? searching
              ? '检索中…'
              : `命中 ${list.length} 条`
            : `共 ${items.length} 条 · 已发布 ${published}`}
          <span className="mx-1 text-border">|</span>
          点击条目把正文插入对话
        </p>
      </div>

      {/* 列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {(loading && !showingHits) || (showingHits && searching && list.length === 0) ? (
          <div className="flex items-center justify-center py-10 text-[11px] text-muted-foreground">
            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            {showingHits ? '检索中…' : '正在加载知识库…'}
          </div>
        ) : loadError ? (
          <div className="rounded-lg border border-amber-300/60 bg-amber-50/60 px-3 py-4 text-center text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            知识库加载失败：{loadError}
            <div className="mt-2">
              <Button variant="outline" size="sm" className="h-6 text-[11px]" onClick={() => void load()}>
                重试
              </Button>
            </div>
          </div>
        ) : list.length === 0 ? (
          <div className="px-3 py-10 text-center">
            <BookOpen className="mx-auto size-7 text-muted-foreground/60" />
            <p className="mt-2 text-[11px] font-medium text-foreground">
              {showingHits ? `没有匹配「${keyword.trim()}」的内容` : '还没有企业知识'}
            </p>
            <p className="mt-1 text-[10px] text-muted-foreground">
              {showingHits
                ? '换个词试试，或清空搜索看全部'
                : '把话术、报价口径、案例沉淀下来，对话里随时引用'}
            </p>
            {!showingHits && (
              <a
                href={withBasePath('/knowledge')}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-primary hover:bg-primary/10"
              >
                去新建第一条
                <ExternalLink className="size-3" />
              </a>
            )}
          </div>
        ) : (
          <ul className="space-y-1">
            {list.map((item) => {
              const version =
                'version' in item ? item.version : item.latest_version;
              const status =
                'status' in item
                  ? item.status
                  : 'draft' in item && item.draft
                    ? 'draft'
                    : undefined;
              const scope =
                'permission_scope' in item ? item.permission_scope : undefined;
              const tags = parseTags('tags' in item ? item.tags : undefined);
              const snippet = 'snippet' in item ? item.snippet : '';
              const updated = 'updated_at' in item ? item.updated_at : '';
              const Icon = TYPE_ICON[item.type] ?? FileText;
              const busy = busyId === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void inject(item.id, item.title, Number(version) || 1)}
                    className="group flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-brand-50 disabled:opacity-60"
                    title={`${item.title} · 点击把 v${version} 正文插入对话`}
                  >
                    <Icon className="mt-0.5 size-3 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1">
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
                          {item.title}
                        </span>
                        {busy ? (
                          <Loader2 className="size-3 shrink-0 animate-spin text-primary" />
                        ) : (
                          <Send className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                        )}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                        {status === 'draft' && (
                          <span className="rounded-full bg-amber-500/15 px-1 py-px font-medium text-amber-700 dark:text-amber-400">
                            草稿
                          </span>
                        )}
                        {scope && <span>{SCOPE_LABEL[scope] ?? scope}</span>}
                        <span>v{version}</span>
                        {item.type && <span className="text-border">· {item.type}</span>}
                        {updated && <span className="text-border">· {fmtTime(updated)}</span>}
                      </span>
                      {snippet && (
                        <span className="mt-0.5 line-clamp-2 block text-[10px] leading-relaxed text-muted-foreground">
                          {snippet}
                        </span>
                      )}
                      {!snippet && tags.length > 0 && (
                        <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                          {tags.slice(0, 3).join(' / ')}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

export default KnowledgeTab;
