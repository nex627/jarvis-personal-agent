/**
 * 企业知识库（云端条目面板）—— 浏览器端的可写知识库界面。
 *
 * 背景（docs/126）：原来纯网页打开「企业知识」走的是 /api/kb/*（全局只读，
 * 且测试服 kb-service 未启动 ⇒ 502 空态）。桌面端才有的本地知识库又不覆盖
 * 浏览器用户。本组件把「企业知识」接到已有的 /api/business/knowledge（按组织
 * 隔离、带版本与审计），让每家企业至少能在浏览器里拥有自己的知识条目。
 *
 * 本期只做界面与读写闭环；文件上传入库（PDF/Word 解析、切块）与检索增强
 * （分词/向量）在后续版本补。
 *
 * 权限范围只暴露 private / team：public 目前是跨组织可见，收口方案见 docs/126。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  FileText,
  Image as ImageIcon,
  LayoutTemplate,
  Lightbulb,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const TYPES = ['文档', '模板', '案例', '图片', '视频', '链接'] as const;
type KnowledgeType = (typeof TYPES)[number];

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

interface KnowledgeItem {
  id: string;
  type: string;
  title: string;
  status: string;
  permission_scope: string;
  tags: string | string[];
  latest_version: number;
  created_at: string;
  updated_at: string;
}

interface SearchHit {
  id: string;
  title: string;
  type: string;
  version: number;
  tags: string | string[];
  snippet: string;
  updated_at: string;
}

interface EditState {
  id: string | null;
  type: KnowledgeType;
  title: string;
  tags: string;
  scope: 'private' | 'team';
  status: 'draft' | 'published';
  content: string;
  version: number;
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
  if (Number.isNaN(t.getTime())) return iso.slice(0, 16);
  const now = Date.now();
  const diff = now - t.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(
    t.getDate(),
  ).padStart(2, '0')}`;
}

function emptyEdit(): EditState {
  return {
    id: null,
    type: '文档',
    title: '',
    tags: '',
    scope: 'team',
    status: 'published',
    content: '',
    version: 1,
  };
}

export function CloudKnowledgePanel({ onChanged }: { onChanged?: () => void }) {
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [typeFilter, setTypeFilter] = useState('全部');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [edit, setEdit] = useState<EditState | null>(null);
  const [opening, setOpening] = useState(false);
  const [saving, setSaving] = useState(false);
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

  // 检索（300ms 去抖；正文命中也算，所以走服务端接口）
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

  const visible = useMemo(() => {
    const base = typeFilter === '全部' ? items : items.filter((i) => i.type === typeFilter);
    return base;
  }, [items, typeFilter]);

  const stats = useMemo(() => {
    const published = items.filter((i) => i.status === 'published').length;
    return { total: items.length, published, draft: items.length - published };
  }, [items]);

  const openNew = () => setEdit(emptyEdit());

  const openItem = async (id: string) => {
    setOpening(true);
    try {
      const res = await api.get<{
        item?: KnowledgeItem;
        versions?: Array<{ version_no: number; content?: string }>;
      }>(`/api/business/knowledge/${id}`);
      const item = res.item;
      if (!item) throw new Error('条目不存在');
      const latest = (res.versions ?? [])[0];
      setEdit({
        id: item.id,
        type: (TYPES as readonly string[]).includes(item.type)
          ? (item.type as KnowledgeType)
          : '文档',
        title: item.title,
        tags: parseTags(item.tags).join(', '),
        scope: item.permission_scope === 'public' ? 'team' : (item.permission_scope as 'private' | 'team'),
        status: item.status === 'draft' ? 'draft' : 'published',
        content: String(latest?.content ?? ''),
        version: Number(item.latest_version) || 1,
      });
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setOpening(false);
    }
  };

  const save = async () => {
    if (!edit) return;
    const title = edit.title.trim();
    if (!title) {
      toast.error('标题必填');
      return;
    }
    setSaving(true);
    try {
      const tags = edit.tags
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (!edit.id) {
        const created = await api.post<{ item?: { id?: string } }>(
          '/api/business/knowledge',
          {
            type: edit.type,
            title,
            content: edit.content,
            tags,
            permission_scope: edit.scope,
            summary: '',
          },
        );
        const id = created.item?.id;
        if (!id) throw new Error('云端未返回条目 id');
        await api.patch(`/api/business/knowledge/${id}`, {
          status: edit.status,
          permission_scope: edit.scope,
        });
        toast.success(edit.status === 'published' ? '已发布' : '已存为草稿');
      } else {
        await api.patch(`/api/business/knowledge/${edit.id}`, {
          title,
          tags,
          permission_scope: edit.scope,
          status: edit.status,
        });
        if (edit.content.trim()) {
          await api.post(`/api/business/knowledge/${edit.id}/versions`, {
            content: edit.content,
            summary: '界面编辑',
          });
        }
        toast.success('已保存');
      }
      setEdit(null);
      await load();
      onChanged?.();
    } catch (err) {
      toast.error(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const publish = async (item: KnowledgeItem) => {
    try {
      await api.patch(`/api/business/knowledge/${item.id}`, { status: 'published' });
      toast.success('已发布');
      await load();
      onChanged?.();
    } catch (err) {
      toast.error(errText(err));
    }
  };

  const remove = async (item: KnowledgeItem) => {
    if (!window.confirm(`删除「${item.title}」？\n\n删除后不再出现在列表里，历史版本仍保留在数据库中。`)) {
      return;
    }
    try {
      await api.delete(`/api/business/knowledge/${item.id}`);
      toast.success('已删除');
      await load();
      onChanged?.();
    } catch (err) {
      toast.error(errText(err));
    }
  };

  return (
    <div className="space-y-3">
      {/* 工具条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索标题、正文或标签…"
            className="h-9 pl-8 text-sm"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              aria-label="清除搜索"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="h-9 w-[112px] text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="全部">全部类型</SelectItem>
            {TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? (
            <Loader2 className="mr-1 size-3.5 animate-spin" />
          ) : (
            <RefreshCw className="mr-1 size-3.5" />
          )}
          刷新
        </Button>
        <Button size="sm" onClick={openNew}>
          <Plus className="mr-1 size-3.5" />
          新建知识
        </Button>
      </div>

      {/* 统计 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          共 <b className="text-foreground">{stats.total}</b> 条
        </span>
        <span>
          已发布 <b className="text-emerald-600 dark:text-emerald-400">{stats.published}</b>
        </span>
        <span>
          草稿 <b className="text-amber-600 dark:text-amber-400">{stats.draft}</b>
        </span>
        <span className="ml-auto">正文支持 Markdown · 文件上传下一版接入</span>
      </div>

      {/* 搜索态 */}
      {hits !== null ? (
        <div className="space-y-2">
          <div className="text-xs text-muted-foreground">
            {searching ? '检索中…' : `命中 ${hits.length} 条`}
          </div>
          {hits.length === 0 && !searching ? (
            <div className="rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
              没有匹配「{keyword.trim()}」的内容
            </div>
          ) : (
            hits.map((h) => {
              const Icon = TYPE_ICON[h.type] ?? FileText;
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => void openItem(h.id)}
                  className="flex w-full gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:border-ring hover:bg-muted/40"
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{h.title}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">v{h.version}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{h.snippet}</p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center rounded-xl border border-border bg-card py-16 text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" />
          正在加载知识库…
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-amber-300/60 bg-amber-50/60 px-4 py-6 text-center text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          知识库加载失败：{loadError}
          <div className="mt-2">
            <Button variant="outline" size="sm" onClick={() => void load()}>
              重试
            </Button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/60 px-6 py-14 text-center">
          <BookOpen className="mx-auto size-8 text-muted-foreground/60" />
          <p className="mt-3 text-sm font-medium text-foreground">还没有企业知识</p>
          <p className="mt-1 text-xs text-muted-foreground">
            把常用的话术、报价口径、案例、标准条款沉淀下来，团队和数字员工都能用。
          </p>
          <Button size="sm" className="mt-4" onClick={openNew}>
            <Plus className="mr-1 size-3.5" />
            新建第一条
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {visible.map((item) => {
            const Icon = TYPE_ICON[item.type] ?? FileText;
            const tags = parseTags(item.tags);
            const isDraft = item.status === 'draft';
            return (
              <div
                key={item.id}
                className="group flex items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40"
              >
                <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="size-4" />
                </div>
                <button
                  type="button"
                  onClick={() => void openItem(item.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
                    {isDraft && (
                      <span className="rounded-full bg-amber-500/15 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:text-amber-400">
                        草稿
                      </span>
                    )}
                    <span className="rounded-full bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                      {SCOPE_LABEL[item.permission_scope] ?? item.permission_scope}
                    </span>
                    <span className="text-[10px] text-muted-foreground">v{item.latest_version}</span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    <span>{item.type}</span>
                    <span className="text-border">·</span>
                    <span>{fmtTime(item.updated_at)}</span>
                    {tags.length > 0 && (
                      <>
                        <span className="text-border">·</span>
                        <span className="truncate">{tags.slice(0, 3).join(' / ')}</span>
                      </>
                    )}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  {isDraft && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => void publish(item)}
                      title="发布"
                    >
                      <Send className="mr-1 size-3" />
                      发布
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    onClick={() => void openItem(item.id)}
                    title="查看 / 编辑"
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-destructive"
                    onClick={() => void remove(item)}
                    title="删除"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 打开中 */}
      {opening && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> 正在打开条目…
        </div>
      )}

      {/* 新建 / 编辑 */}
      <Dialog
        open={Boolean(edit)}
        onOpenChange={(open) => {
          if (!open && !saving) setEdit(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{edit?.id ? `编辑知识 · v${edit.version}` : '新建知识'}</DialogTitle>
          </DialogHeader>
          {edit && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_140px_140px]">
                <div className="space-y-1">
                  <Label className="text-xs">标题</Label>
                  <Input
                    value={edit.title}
                    onChange={(e) => setEdit({ ...edit, title: e.target.value })}
                    placeholder="例如：标准报价口径（FOB 宁波）"
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">类型</Label>
                  <Select
                    value={edit.type}
                    onValueChange={(v) => setEdit({ ...edit, type: v as KnowledgeType })}
                  >
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">可见范围</Label>
                  <Select
                    value={edit.scope}
                    onValueChange={(v) => setEdit({ ...edit, scope: v as 'private' | 'team' })}
                  >
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="private">仅自己</SelectItem>
                      <SelectItem value="team">组织内</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">标签（逗号分隔）</Label>
                <Input
                  value={edit.tags}
                  onChange={(e) => setEdit({ ...edit, tags: e.target.value })}
                  placeholder="报价, 条款, 常用"
                  className="h-9 text-sm"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">正文（Markdown）</Label>
                <Textarea
                  value={edit.content}
                  onChange={(e) => setEdit({ ...edit, content: e.target.value })}
                  rows={12}
                  placeholder="把口径写清楚：适用场景、数字、例外情况。写具体比写全更重要。"
                  className="resize-y text-sm leading-relaxed"
                />
              </div>
              {edit.id && (
                <p className="text-[11px] text-muted-foreground">
                  保存时会追加一个新版本（v{edit.version + 1}），旧版本保留可追溯。
                </p>
              )}
            </div>
          )}
          <DialogFooter className="gap-2">
            {edit && (
              <label className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={edit.status === 'published'}
                  onChange={(e) =>
                    setEdit({ ...edit, status: e.target.checked ? 'published' : 'draft' })
                  }
                />
                保存后立即发布
              </label>
            )}
            <Button variant="outline" onClick={() => setEdit(null)} disabled={saving}>
              取消
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? (
                <Loader2 className="mr-1 size-3.5 animate-spin" />
              ) : (
                <Check className="mr-1 size-3.5" />
              )}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default CloudKnowledgePanel;
