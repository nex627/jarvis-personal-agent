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
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/api/client';
import { EmptyState } from '@/components/common/EmptyState';
import { useUiStyle } from '@/hooks/useUiStyle';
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
  const { uiStyle } = useUiStyle();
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
      {/* 工具行：计数在左，搜索 / 类型 / 动作在右。与待办中心、自动化同一形态（docs/201 §10）。
          改前这一段是「工具条 + 统计行 + 右侧一句『正文支持 Markdown』」三行堆叠。 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          共 <b className="font-medium text-foreground">{stats.total}</b> 条 · 已发布{' '}
          {stats.published} · 草稿 {stats.draft}
        </span>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索标题、正文或标签"
            className="h-8 pr-7 pl-8 text-xs"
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
          <SelectTrigger className="h-8 w-[104px] text-xs">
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
        <Button
          variant="outline"
          size="sm"
          className="h-8"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span className="ml-1 hidden sm:inline">刷新</span>
        </Button>
        <Button size="sm" className="h-8" onClick={openNew}>
          <Plus className="mr-1 size-3.5" />
          新建知识
        </Button>
      </div>

      {/* 一张表。搜索态换列（标题/类型/版本/摘要），不另铺卡片列表。 */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[760px] text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            {hits !== null ? (
              <tr>
                <th className="px-3 py-2.5 text-left">标题</th>
                <th className="w-24 px-3 py-2.5 text-left">类型</th>
                <th className="w-16 px-3 py-2.5 text-left">版本</th>
                <th className="px-3 py-2.5 text-left">摘要</th>
              </tr>
            ) : (
              <tr>
                <th className="px-3 py-2.5 text-left">标题</th>
                <th className="w-24 px-3 py-2.5 text-left">类型</th>
                <th className="w-24 px-3 py-2.5 text-left">权限</th>
                <th className="w-20 px-3 py-2.5 text-left">状态</th>
                <th className="w-16 px-3 py-2.5 text-left">版本</th>
                <th className="w-28 px-3 py-2.5 text-left">更新时间</th>
                <th className="w-40 px-3 py-2.5 text-right">操作</th>
              </tr>
            )}
          </thead>
          <tbody className="divide-y divide-border">
            {loading ? (
              <tr>
                <td colSpan={hits !== null ? 4 : 7} className="py-12 text-center">
                  <Loader2 className="mx-auto size-5 animate-spin text-primary" />
                </td>
              </tr>
            ) : loadError ? (
              <tr>
                <td colSpan={hits !== null ? 4 : 7} className="px-4 py-10 text-center">
                  <p className="text-xs text-destructive">加载失败：{loadError}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => void load()}
                  >
                    重试
                  </Button>
                </td>
              </tr>
            ) : hits !== null ? (
              hits.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-0">
                    <EmptyState
                      variant={uiStyle === 'neo' ? undefined : 'classic'}
                      icon={Search}
                      title={searching ? '正在检索…' : `没有匹配「${keyword.trim()}」的内容`}
                      description="换个关键词，或把类型切回「全部类型」再试一次。"
                      action={
                        <Button size="sm" variant="outline" onClick={() => setKeyword('')}>
                          清除搜索
                        </Button>
                      }
                    />
                  </td>
                </tr>
              ) : (
                hits.map((h) => (
                  <tr
                    key={h.id}
                    className="cursor-pointer hover:bg-muted/30"
                    onClick={() => void openItem(h.id)}
                  >
                    <td className="px-3 py-2.5 font-medium text-foreground">{h.title}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{h.type}</td>
                    <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                      v{h.version}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      <span className="line-clamp-2 leading-5">{h.snippet}</span>
                    </td>
                  </tr>
                ))
              )
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-0">
                  <EmptyState
                    variant={uiStyle === 'neo' ? undefined : 'classic'}
                    icon={BookOpen}
                    title="还没有知识条目"
                    description="把常用的话术、报价口径、案例、标准条款沉淀下来，团队和数字员工都能用。"
                    action={
                      <Button size="sm" onClick={openNew}>
                        <Plus className="mr-1 size-3.5" />
                        新建第一条
                      </Button>
                    }
                  />
                </td>
              </tr>
            ) : (
              visible.map((item) => {
                const tags = parseTags(item.tags);
                const isDraft = item.status === 'draft';
                return (
                  <tr key={item.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => void openItem(item.id)}
                        className="block max-w-[360px] truncate text-left font-medium text-foreground hover:text-primary"
                      >
                        {item.title}
                      </button>
                      {tags.length > 0 && (
                        <div className="max-w-[360px] truncate text-[11px] text-muted-foreground">
                          {tags.slice(0, 2).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">{item.type}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {SCOPE_LABEL[item.permission_scope] ?? item.permission_scope}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={
                          isDraft
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }
                      >
                        {isDraft ? '草稿' : '已发布'}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                      v{item.latest_version}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                      {fmtTime(item.updated_at)}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-0.5">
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
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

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
