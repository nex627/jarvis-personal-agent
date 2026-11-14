/**
 * 本地知识库（T25）Web 侧接入组件。
 *
 *   三种形态（由 useLocalKnowledge 探测决定）：
 *   ① 桌面端 + 本地库 ready → 本地模式：列表/检索/新建/编辑/删除/素材全部走
 *      sanshiEdge.knowledge；正文与素材只在本机，页面明确标注。
 *   ② 桌面端但未启用 / 已锁定（key_lost）→ 回落云端 + 一条不打扰的提示。
 *   ③ 纯网页（无桌面桥）→ 回落云端 + 同一句提示（不报错、不白屏）。
 *
 *   口径红线：正文解密发生在桌面端主进程；网页侧只接收展示所需字段。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  HardDrive,
  Loader2,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/api/client';
import {
  getLocalKnowledgeBridge,
  type LocalKnowledgeAsset,
  type LocalKnowledgeHit,
  type LocalKnowledgeItem,
  type LocalKnowledgePublishLog,
  type LocalKnowledgePublishPreview,
  type LocalKnowledgeStatus,
  type LocalKnowledgeTerm,
} from '@/utils/sanshi-edge';

/** 并查结果（本地 + 团队）：source 决定 UI 角标与去重口径 */
interface MergedHit {
  key: string;
  itemId: string;
  cloudItemId: string | null;
  title: string;
  version: number;
  fragmentIndex: number;
  snippet: string;
  source: 'local' | 'team' | 'local_published';
}

export interface LocalKnowledgeState {
  /** 桌面端是否提供 knowledge 组（老版本桌面端 / 纯网页 = false） */
  supported: boolean;
  ready: boolean;
  locked: boolean;
  status: LocalKnowledgeStatus | null;
  refresh: () => void;
}

/** 探测本地知识库可用性（失败一律降级为「不可用」，绝不抛给页面） */
export function useLocalKnowledge(): LocalKnowledgeState {
  const bridge = typeof window === 'undefined' ? undefined : getLocalKnowledgeBridge();
  const [status, setStatus] = useState<LocalKnowledgeStatus | null>(null);
  const [tick, setTick] = useState(0);
  const supported = Boolean(bridge);
  const refresh = useCallback(() => setTick((v) => v + 1), []);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void (async () => {
      try {
        const env = await bridge.status();
        if (!alive) return;
        setStatus(env.ok ? (env.data ?? null) : null);
      } catch {
        if (alive) setStatus(null);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  return {
    supported,
    ready: Boolean(status?.ready),
    locked: Boolean(status?.locked),
    status,
    refresh,
  };
}

/** 顶部存储位置标识（三种形态文案不同，但都不打扰） */
export function KnowledgeStorageBanner({ state }: { state: LocalKnowledgeState }) {
  if (state.ready) {
    const bytes = state.status?.assetBytes ?? 0;
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-[11px] text-emerald-800">
        <HardDrive className="size-3.5" />
        <b>本地知识库 · 内容仅存本机</b>
        <span className="text-emerald-700/80">
          {state.status?.itemCount ?? 0} 条 · 素材 {(bytes / 1024 / 1024).toFixed(bytes > 0 && bytes < 1024 * 1024 ? 1 : 0)} MB
        </span>
        <span className="ml-auto text-emerald-700/70">正文与素材不上传云端（AI 只读取片段）</span>
      </div>
    );
  }
  const hint = state.locked
    ? '本地知识库已锁定（需在桌面端「设置 → 数据与安全」完成恢复）；当前显示云端知识库。'
    : state.supported
      ? '当前为云端知识库；在桌面端启用本地加密库后，可切换为「正文只存本机」。'
      : '当前为云端知识库；安装桌面客户端并启用本地加密库后，可将正文与素材改为只存本机。';
  return (
    <div className="rounded-lg border border-border/70 bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
      {hint}
    </div>
  );
}

/** 替换统计类别的中文名（custom = 自定义敏感词，P2 新增） */
const REPLACEMENT_LABEL: Record<string, string> = {
  customer_name: '客户名',
  email: '邮箱',
  phone: '电话',
  custom: '自定义敏感词',
};

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 敏感词表（P2/T28）：本地模式下的独立小页。
 *
 *   - 词条正文加密存放在本机（桌面端主进程解密后才返回展示）；
 *   - 发布到团队时，脱敏会先用既有规则，再用这里的「启用中」词条补扫一遍
 *     → 解决「客户首次接触、还没进 CRM 档案时，无 Ltd/GmbH 后缀的英文公司名裸奔」；
 *   - 停用 ≠ 删除：临时观察/排查时先停用，不用重新录入。
 */
export function SensitiveTermsPanel({ onClose }: { onClose: () => void }) {
  const bridge = getLocalKnowledgeBridge();
  const [terms, setTerms] = useState<LocalKnowledgeTerm[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!bridge?.terms) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const env = await bridge.terms.list();
      if (env.ok) setTerms(env.data ?? []);
      else toast.error(env.error ?? '读取敏感词表失败');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    if (!bridge?.terms) return;
    const term = draft.trim();
    if (!term) {
      toast.error('请输入要加入词表的词条');
      return;
    }
    setBusy(true);
    try {
      const env = await bridge.terms.upsert({ term, kind: 'custom', enabled: true });
      if (!env.ok) {
        toast.error(env.error ?? '添加失败');
        return;
      }
      toast.success(env.data?.created ? `已加入敏感词表：${term}` : `词条已存在，已更新为启用：${term}`);
      setDraft('');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (term: LocalKnowledgeTerm) => {
    if (!bridge?.terms) return;
    const env = await bridge.terms.upsert({
      id: term.id,
      term: term.term,
      kind: term.kind,
      enabled: !term.enabled,
    });
    if (!env.ok) {
      toast.error(env.error ?? '更新失败');
      return;
    }
    await load();
  };

  const remove = async (term: LocalKnowledgeTerm) => {
    if (!bridge?.terms) return;
    if (!window.confirm(`从敏感词表删除「${term.term}」？（删除后发布时不再替换它）`)) return;
    const env = await bridge.terms.remove(term.id);
    if (!env.ok) {
      toast.error(env.error ?? '删除失败');
      return;
    }
    toast.success('已删除');
    await load();
  };

  const enabledCount = terms.filter((t) => t.enabled).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-card p-4 shadow-xl">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ShieldCheck className="size-4 text-emerald-600" /> 敏感词表
            </h3>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              共 {terms.length} 条 · 启用中 {enabledCount} 条 · 词条只存本机加密库
            </p>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-1.5" onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>

        <p className="mt-2 rounded-lg bg-sky-50 px-3 py-2 text-[11px] leading-5 text-sky-800">
          把常出现的客户简称 / 产品代号 / 内部项目名加进来，发布前会逐个替换成代号。
          这条通道专门兜住「客户首次接触、还没进客户档案」时，没有 Ltd / GmbH / Trading 后缀的
          英文公司名——那种名字既有规则识别不出来，一旦发布就是裸名外泄。
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void add();
            }}
            placeholder="例如：Northwind Piping Supply"
            className="h-8 min-w-52 flex-1 text-xs"
          />
          <Button size="sm" className="h-8 text-[11px]" disabled={busy} onClick={() => void add()}>
            {busy ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Plus className="mr-1 size-3" />}
            加入词表
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 正在读取词表…
          </div>
        ) : terms.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs leading-6 text-muted-foreground">
            词表还是空的。
            <br />
            把常出现的客户简称 / 产品代号 / 内部项目名加进来，发布前会逐个替换成代号。
          </div>
        ) : (
          <div className="mt-3 space-y-1.5">
            {terms.map((t) => (
              <div key={t.id} className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-medium ${
                    t.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {t.enabled ? '启用中' : '已停用'}
                </span>
                <span className={`min-w-0 flex-1 truncate text-xs ${t.enabled ? 'text-foreground' : 'text-muted-foreground line-through'}`}>
                  {t.term}
                </span>
                <span className="shrink-0 text-[10px] text-muted-foreground">{t.kind}</span>
                <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" onClick={() => void toggle(t)}>
                  {t.enabled ? '停用' : '启用'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[10px] text-destructive"
                  onClick={() => void remove(t)}
                >
                  <Trash2 className="size-3" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <p className="mt-3 text-[10px] text-muted-foreground">
          词条会与「客户档案名 + 已用过的编号」一起参与脱敏扫描；同一个词不区分大小写，重复添加会更新原词条。
        </p>
      </div>
    </div>
  );
}

/** 企业知识 Tab（本地模式）：检索 / 列表 / 新建 / 编辑 / 删除 / 单条素材 */
export function LocalKnowledgePanel({ onChanged }: { onChanged: () => void }) {
  const bridge = getLocalKnowledgeBridge();
  const [items, setItems] = useState<LocalKnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<LocalKnowledgeHit[] | null>(null);
  const [editing, setEditing] = useState<{ id?: string; title: string; type: string; tags: string; content: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [assets, setAssets] = useState<LocalKnowledgeAsset[]>([]);
  // P1：发布状态（预览 / 编辑后内容 / 范围 / 忙碌）
  const [publishTarget, setPublishTarget] = useState<LocalKnowledgeItem | null>(null);
  const [preview, setPreview] = useState<LocalKnowledgePublishPreview | null>(null);
  const [publishTitle, setPublishTitle] = useState('');
  const [publishContent, setPublishContent] = useState('');
  const [publishScope, setPublishScope] = useState<'team' | 'public'>('team');
  const [publishing, setPublishing] = useState(false);
  /** 每个条目的最新发布记录（本地版本 → 云端版本） */
  const [publishMap, setPublishMap] = useState<Record<string, LocalKnowledgePublishLog>>({});
  /** 发布历史（编辑器内展示） */
  const [history, setHistory] = useState<LocalKnowledgePublishLog[]>([]);
  /** 并查：云端命中 + 云端检索是否降级 */
  const [cloudHits, setCloudHits] = useState<MergedHit[] | null>(null);
  const [cloudDegraded, setCloudDegraded] = useState(false);
  /** P2：敏感词表小页开关 + 词条数（列表上直接显示「已启用 N 条」） */
  const [termsOpen, setTermsOpen] = useState(false);
  const [termCount, setTermCount] = useState<number | null>(null);
  /** P2：撤回发布进行中的条目（防重复点击） */
  const [revokingId, setRevokingId] = useState('');

  const loadTerms = useCallback(async () => {
    if (!bridge?.terms) {
      setTermCount(null);
      return;
    }
    try {
      const env = await bridge.terms.list();
      setTermCount(env.ok ? (env.data ?? []).filter((t) => t.enabled).length : null);
    } catch {
      setTermCount(null);
    }
  }, [bridge]);

  const load = useCallback(async () => {
    if (!bridge) return;
    setLoading(true);
    try {
      const env = await bridge.list({});
      setItems(env.ok ? (env.data ?? []) : []);
      if (!env.ok) toast.error(env.error ?? '读取本地知识库失败');
      // 发布历史（全部条目一次拉取 → 列表徽章「已发布 vN → 云端 vM」）
      const logEnv = await bridge.publishLog();
      if (logEnv.ok) {
        const map: Record<string, LocalKnowledgePublishLog> = {};
        for (const row of logEnv.data ?? []) {
          if (!map[row.itemId]) map[row.itemId] = row; // 最新在前
        }
        setPublishMap(map);
      }
    } catch (err) {
      toast.error((err as Error).message);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void loadTerms();
  }, [loadTerms, termsOpen]);

  const loadAssets = useCallback(
    async (itemId: string) => {
      if (!bridge) return;
      const env = await bridge.assets.list(itemId);
      setAssets(env.ok ? (env.data ?? []) : []);
    },
    [bridge],
  );

  const runSearch = async () => {
    if (!bridge) return;
    const q = query.trim();
    if (!q) {
      setHits(null);
      setCloudHits(null);
      return;
    }
    // ① 先查本地
    const env = await bridge.search({ q, limit: 50 });
    if (!env.ok) {
      toast.error(env.error ?? '本地检索失败');
      return;
    }
    const localHits = env.data ?? [];
    setHits(localHits);
    setCloudHits(null);
    setCloudDegraded(false);

    // ② 本地结果不足 5 条时补查团队（避免每次双请求）
    if (localHits.length >= 5) return;
    try {
      const res = await api.get<{ results?: Array<Record<string, unknown>> }>(
        `/api/business/knowledge-search?q=${encodeURIComponent(q)}`,
      );
      const localCloudIds = new Set(
        items.map((i) => i.cloudItemId).filter((x): x is string => Boolean(x)),
      );
      const merged: MergedHit[] = [];
      for (const row of res.results ?? []) {
        const id = String(row.id ?? '');
        if (!id || localCloudIds.has(id)) continue; // 与本地已发布条目重复 → 只留本地那条
        merged.push({
          key: `team-${id}`,
          itemId: id,
          cloudItemId: id,
          title: String(row.title ?? ''),
          version: Number(row.version ?? 1),
          fragmentIndex: -2, // 云端命中（无片段级定位）
          snippet: String(row.snippet ?? ''),
          source: 'team',
        });
      }
      setCloudHits(merged);
    } catch {
      setCloudDegraded(true); // 云端失败不影响本地结果
    }
  };

  const openEditor = async (item?: LocalKnowledgeItem) => {
    if (!item) {
      setEditing({ title: '', type: '文档', tags: '', content: '' });
      setAssets([]);
      return;
    }
    if (!bridge) return;
    const env = await bridge.get(item.id);
    const detail = env.ok ? env.data : null;
    setEditing({
      id: item.id,
      title: detail?.item.title ?? item.title,
      type: detail?.item.type ?? item.type,
      tags: (detail?.item.tags ?? item.tags).join('，'),
      content: detail?.content ?? '',
    });
    void loadAssets(item.id);
    const hist = await bridge.publishLog(item.id);
    setHistory(hist.ok ? (hist.data ?? []) : []);
  };

  const save = async () => {
    if (!bridge || !editing) return;
    if (!editing.title.trim()) {
      toast.error('标题必填');
      return;
    }
    setSaving(true);
    try {
      const env = await bridge.save({
        itemId: editing.id,
        title: editing.title.trim(),
        type: editing.type,
        content: editing.content,
        tags: editing.tags.split(/[,，\s]+/).filter(Boolean),
        permissionScope: 'private',
        status: 'published',
      });
      if (!env.ok) {
        toast.error(env.error ?? '保存失败');
        return;
      }
      toast.success(`已保存到本机（v${env.data?.version ?? 1}，${env.data?.fragments ?? 0} 个片段）`);
      setEditing(null);
      await load();
      onChanged();
    } finally {
      setSaving(false);
    }
  };

  /** 打开发布弹窗：先取脱敏预览（只读，不落库） */
  const openPublish = async (item: LocalKnowledgeItem) => {
    if (!bridge) return;
    const env = await bridge.publishPreview(item.id);
    if (!env.ok || !env.data) {
      toast.error(env.error ?? '生成脱敏预览失败');
      return;
    }
    setPublishTarget(item);
    setPreview(env.data);
    setPublishTitle(env.data.maskedTitle);
    setPublishContent(env.data.maskedContent);
    setPublishScope('team');
  };

  /**
   * 确认发布：按「首次建条目 / 再次新增版本」两条路径写云端，
   * **云端成功后才回写本地留痕**；任一步失败都不写日志、不显示徽章。
   */
  const confirmPublish = async () => {
    if (!bridge || !publishTarget || !preview) return;
    if (!publishTitle.trim()) {
      toast.error('发布标题不能为空');
      return;
    }
    setPublishing(true);
    try {
      let cloudItemId = publishTarget.cloudItemId;
      let cloudVersionNo = 1;
      if (!cloudItemId) {
        // 首次发布：建条目（云端默认 draft）→ PATCH 置 published + 范围
        const created = await api.post<{ item?: { id?: string } }>('/api/business/knowledge', {
          type: publishTarget.type,
          title: publishTitle.trim(),
          content: publishContent,
          tags: publishTarget.tags,
          permission_scope: publishScope,
          summary: `来自本地条目 v${preview.versionNo}（已脱敏）`,
        });
        cloudItemId = created.item?.id ?? '';
        if (!cloudItemId) throw new Error('云端未返回条目 id');
        await api.patch(`/api/business/knowledge/${cloudItemId}`, {
          status: 'published',
          permission_scope: publishScope,
        });
        cloudVersionNo = 1;
      } else {
        // 再次发布：云端新增版本
        const ver = await api.post<{ version_no?: number }>(
          `/api/business/knowledge/${cloudItemId}/versions`,
          {
            content: publishContent,
            summary: `来自本地条目 v${preview.versionNo}（已脱敏）`,
          },
        );
        cloudVersionNo = Number(ver.version_no ?? 0) || 1;
      }

      // 云端成功 → 回写本地留痕
      const marked = await bridge.markPublished({
        itemId: publishTarget.id,
        versionNo: preview.versionNo,
        cloudItemId,
        cloudVersionNo,
      });
      if (!marked.ok) {
        // 云端已写入但本地留痕失败：明确告知（不谎报成功）
        toast.error(`已发布到云端，但本地留痕失败：${marked.error ?? '未知错误'}`);
        return;
      }
      toast.success(`已发布到团队（本地 v${preview.versionNo} → 云端 v${cloudVersionNo}）`);
      setPublishTarget(null);
      setPreview(null);
      await load();
      onChanged();
    } catch (err) {
      toast.error(`发布失败：${(err as Error).message}`);
    } finally {
      setPublishing(false);
    }
  };

  /**
   * P2：撤回发布（云端副本软删 + 本地留痕 action='revoke'）。
   * 严格顺序：先云端 DELETE 成功，再写本地留痕；云端失败时**不动**本地状态并明确报错
   * （避免「本地以为撤回了、云端其实还在」的假象）。
   */
  const revokePublish = async (item: LocalKnowledgeItem) => {
    if (!bridge?.markUnpublished) return;
    const cloudItemId = item.cloudItemId;
    if (!cloudItemId) {
      toast.error('该条目没有已发布的云端副本');
      return;
    }
    const ok = window.confirm(
      `撤回「${item.title}」的团队发布？\n\n云端副本将被删除，本地原件不受影响。\n撤回后如需再分享，可重新发布（会在云端新建条目）。`,
    );
    if (!ok) return;
    const latest = publishMap[item.id];
    setRevokingId(item.id);
    try {
      await api.delete(`/api/business/knowledge/${cloudItemId}`);
    } catch (err) {
      // 失败：本地状态保持不变（徽章仍在），明确提示
      toast.error(`撤回失败（云端副本仍在）：${(err as Error).message}`);
      setRevokingId('');
      return;
    }
    const marked = await bridge.markUnpublished({
      itemId: item.id,
      versionNo: latest?.versionNo ?? item.latestVersion,
      cloudItemId,
    });
    if (!marked.ok) {
      toast.error(`云端副本已删除，但本地留痕失败：${marked.error ?? '未知错误'}`);
    } else {
      toast.success('已撤回发布：云端副本已删除，本地原件仍在');
    }
    setRevokingId('');
    await load();
    onChanged();
  };

  const removeItem = async (item: LocalKnowledgeItem) => {
    if (!bridge) return;
    if (!window.confirm(`删除本地条目「${item.title}」？（仅本机，云端副本不受影响）`)) return;
    const env = await bridge.remove(item.id);
    if (!env.ok) {
      toast.error(env.error ?? '删除失败');
      return;
    }
    toast.success('已从本机删除');
    await load();
    onChanged();
  };

  const pickAsset = async () => {
    if (!bridge || !editing?.id) {
      toast.error('请先保存条目，再上传素材');
      return;
    }
    const env = await bridge.assets.pickAndStore(editing.id);
    if (!env.ok) {
      toast.error(env.error ?? '上传失败');
      return;
    }
    if (!env.data) return; // 用户取消
    toast.success(`素材已复制到本机：${env.data.fileName}（${fmtBytes(env.data.sizeBytes)}）`);
    await loadAssets(editing.id);
    onChanged();
  };

  const openAsset = async (asset: LocalKnowledgeAsset) => {
    if (!bridge) return;
    const env = await bridge.assets.open(asset.id);
    if (!env.ok) toast.error(env.error ?? '打开失败');
  };

  const removeAsset = async (asset: LocalKnowledgeAsset) => {
    if (!bridge) return;
    const env = await bridge.assets.remove(asset.id);
    if (!env.ok) {
      toast.error(env.error ?? '删除素材失败');
      return;
    }
    if (editing?.id) await loadAssets(editing.id);
    onChanged();
  };

  /** 云端 → 本地导入（P0 只做「拉取 + 导入」，不做发布回流） */
  const importFromCloud = async () => {
    if (!bridge) return;
    setImporting(true);
    try {
      const listRes = await api.get<{ items?: Array<Record<string, unknown>> }>('/api/business/knowledge');
      const cloudItems = listRes.items ?? [];
      if (cloudItems.length === 0) {
        toast.info('云端没有可导入的条目');
        return;
      }
      const payload: Array<{
        cloudItemId: string; type?: string; title: string; content: string;
        tags?: string[]; permissionScope?: string; status?: string; updatedAt?: string;
      }> = [];
      for (const row of cloudItems) {
        const id = String(row.id ?? '');
        if (!id) continue;
        // 云端列表不含正文，逐条取详情（121 条规模，顺序拉取避免打爆服务）
        const detail = await api
          .get<{ item?: Record<string, unknown>; content?: string; versions?: Array<{ content?: string }> }>(
            `/api/business/knowledge/${id}`,
          )
          .catch(() => null);
        const content =
          String(detail?.content ?? '') ||
          String(detail?.versions?.[0]?.content ?? '');
        let tags: string[] = [];
        try {
          const raw = detail?.item?.tags ?? row.tags;
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (Array.isArray(parsed)) tags = parsed.map(String);
        } catch {
          tags = [];
        }
        payload.push({
          cloudItemId: id,
          type: String(detail?.item?.type ?? row.type ?? '文档'),
          title: String(detail?.item?.title ?? row.title ?? '').trim() || `云端条目 ${id.slice(0, 8)}`,
          content,
          tags,
          permissionScope: 'private',
          status: 'published',
          updatedAt: String(detail?.item?.updated_at ?? row.updated_at ?? ''),
        });
      }
      const env = await bridge.importBatch({ items: payload });
      if (!env.ok) {
        toast.error(env.error ?? '导入失败');
        return;
      }
      const r = env.data!;
      toast.success(`导入完成：新增 ${r.imported} · 跳过 ${r.skipped} · 失败 ${r.failed}`);
      if (r.failed > 0) {
        console.warn('[knowledge] 导入失败明细', r.errors.slice(0, 10));
      }
      await load();
      onChanged();
    } catch (err) {
      toast.error(`导入失败：${(err as Error).message}`);
    } finally {
      setImporting(false);
    }
  };

  if (!bridge) return null;

  /** P2 能力探测：老版本桌面端没有 markUnpublished → 「撤回发布」入口隐藏（不出死按钮） */
  const canRevoke = typeof (bridge as { markUnpublished?: unknown }).markUnpublished === 'function';

  return (
    <div className="space-y-3">
      {/* P2：敏感词表小页（词条只存本机加密库） */}
      {termsOpen && (
        <SensitiveTermsPanel
          onClose={() => {
            setTermsOpen(false);
            void loadTerms();
          }}
        />
      )}

      {/* P1：发布到团队弹窗（脱敏预览 → 可编辑 → 选范围 → 确认） */}
      {publishTarget && preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-card p-4 shadow-xl">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-foreground">发布到团队 · 脱敏预览</h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  本地 v{preview.versionNo} · 预计 {preview.estimatedTokens} tokens ·
                  原件仍留本机（云端只保存下面这份脱敏内容）
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-1.5"
                onClick={() => { setPublishTarget(null); setPreview(null); }}
              >
                <X className="size-4" />
              </Button>
            </div>

            {/* 替换统计（P2：自定义敏感词单独一档 + 发布前自检） */}
            <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
              {preview.replacements.length === 0 ? (
                preview.scannedTerms === 0 ? (
                  <span>
                    未命中任何脱敏规则与敏感词，请务必自行检查正文。
                    <button
                      type="button"
                      className="ml-1 underline decoration-dotted"
                      onClick={() => setTermsOpen(true)}
                    >
                      去添加敏感词
                    </button>
                  </span>
                ) : (
                  <span>
                    已扫描 {preview.scannedTerms} 条启用中敏感词，但未命中任何脱敏规则与敏感词，请务必自行检查正文。
                  </span>
                )
              ) : (
                <span>
                  已脱敏：
                  {preview.replacements
                    .map((r) => `${REPLACEMENT_LABEL[r.kind] ?? r.kind} ×${r.count}（${r.alias}）`)
                    .join('、')}
                  {preview.scannedTerms > 0 ? `；本轮扫描自定义敏感词 ${preview.scannedTerms} 条` : ''}
                </span>
              )}
            </div>

            {/* 可编辑的脱敏内容 */}
            <label className="mt-3 block text-[11px] font-medium text-foreground">发布标题</label>
            <Input
              value={publishTitle}
              onChange={(e) => setPublishTitle(e.target.value)}
              className="mt-1 h-8 text-xs"
            />
            <label className="mt-2 block text-[11px] font-medium text-foreground">发布正文（脱敏后，可再编辑）</label>
            <Textarea
              value={publishContent}
              onChange={(e) => setPublishContent(e.target.value)}
              className="mt-1 min-h-48 text-xs"
            />

            {/* 范围 */}
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px]">
              <span className="text-muted-foreground">可见范围：</span>
              <label className="inline-flex items-center gap-1">
                <input
                  type="radio"
                  name="publish-scope"
                  checked={publishScope === 'team'}
                  onChange={() => setPublishScope('team')}
                />
                团队可见（team）
              </label>
              <label className="inline-flex items-center gap-1">
                <input
                  type="radio"
                  name="publish-scope"
                  checked={publishScope === 'public'}
                  onChange={() => setPublishScope('public')}
                />
                全员可见（public）
              </label>
            </div>

            <p className="mt-2 text-[10px] text-amber-700">
              ⚠ 正文将上传云端（供团队检索），原始条目与素材仍只保存在本机。
            </p>

            <div className="mt-3 flex items-center gap-2">
              <Button size="sm" className="h-8 text-[11px]" disabled={publishing} onClick={() => void confirmPublish()}>
                {publishing ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Send className="mr-1 size-3" />}
                确认发布
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-[11px]"
                disabled={publishing}
                onClick={() => { setPublishTarget(null); setPreview(null); }}
              >
                取消
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* 工具行 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-52">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runSearch();
            }}
            placeholder="在本机知识库里检索（标题 / 正文片段）"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => void runSearch()}>
          检索
        </Button>
        {hits && (
          <Button size="sm" variant="ghost" className="h-8 text-[11px]" onClick={() => setHits(null)}>
            <X className="mr-1 size-3" /> 清除
          </Button>
        )}
        <Button size="sm" className="h-8 text-[11px]" onClick={() => void openEditor()}>
          <Plus className="mr-1 size-3" /> 新建条目
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 text-[11px]"
          disabled={importing}
          onClick={() => void importFromCloud()}
        >
          {importing ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Upload className="mr-1 size-3" />}
          导入云端条目
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 text-[11px]"
          title="把常出现的客户简称/产品代号/内部项目名加进来，发布前会逐个替换成代号"
          onClick={() => setTermsOpen(true)}
        >
          <ShieldCheck className="mr-1 size-3" />
          敏感词表{termCount !== null ? `（启用 ${termCount}）` : ''}
        </Button>
      </div>

      {/* 检索结果（本地 + 团队并查；按 cloudItemId 去重，来源角标区分） */}
      {(hits || cloudHits) && (
        <div className="space-y-1.5 rounded-xl border border-border bg-card p-3">
          <p className="text-[11px] font-medium text-foreground">
            检索「{query.trim()}」：本地命中 {hits?.length ?? 0} 个片段
            {cloudHits ? ` · 团队命中 ${cloudHits.length} 条` : ''}
          </p>
          {(hits?.length ?? 0) === 0 && (cloudHits?.length ?? 0) === 0 && (
            <p className="text-[11px] text-muted-foreground">没有匹配内容。</p>
          )}
          {cloudDegraded && (
            <p className="text-[10px] text-amber-700">
              团队检索暂不可用，以下仅显示本机结果（不影响本地检索）。
            </p>
          )}
          {hits?.slice(0, 30).map((h, i) => {
            // 最新一条留痕是「撤回」→ 视为未发布（徽章只显示「本地」）
            const lastLog = publishMap[h.itemId];
            const published = Boolean(lastLog?.cloudItemId) && lastLog?.action !== 'revoke';
            return (
              <div key={`local-${h.itemId}-${h.fragmentIndex}-${i}`} className="rounded-lg bg-muted/40 px-2 py-1.5">
                <p className="text-[11px] font-medium text-foreground">
                  <span className="mr-1 rounded bg-emerald-100 px-1 text-[9px] text-emerald-700">
                    {published ? '本地+已发布' : '本地'}
                  </span>
                  {h.title}
                  <span className="ml-1 text-[10px] text-muted-foreground">
                    v{h.version}{h.fragmentIndex >= 0 ? ` · 片段 ${h.fragmentIndex + 1}` : ' · 标题命中'}
                  </span>
                </p>
                <p className="mt-0.5 line-clamp-2 text-[10px] leading-4 text-muted-foreground">{h.snippet}</p>
              </div>
            );
          })}
          {cloudHits?.slice(0, 20).map((h) => (
            <div key={h.key} className="rounded-lg bg-sky-50/60 px-2 py-1.5">
              <p className="text-[11px] font-medium text-foreground">
                <span className="mr-1 rounded bg-sky-100 px-1 text-[9px] text-sky-700">团队</span>
                {h.title}
                <span className="ml-1 text-[10px] text-muted-foreground">云端 v{h.version}</span>
              </p>
              <p className="mt-0.5 line-clamp-2 text-[10px] leading-4 text-muted-foreground">{h.snippet}</p>
            </div>
          ))}
        </div>
      )}

      {/* 编辑器 */}
      {editing && (
        <div className="space-y-2 rounded-xl border border-border bg-card p-3">
          <div className="flex items-center gap-2">
            <Input
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              placeholder="标题"
              className="h-8 flex-1 text-xs"
            />
            <Input
              value={editing.type}
              onChange={(e) => setEditing({ ...editing, type: e.target.value })}
              placeholder="类型（文档/笔记…）"
              className="h-8 w-32 text-xs"
            />
          </div>
          <Input
            value={editing.tags}
            onChange={(e) => setEditing({ ...editing, tags: e.target.value })}
            placeholder="标签（逗号分隔）"
            className="h-8 text-xs"
          />
          <Textarea
            value={editing.content}
            onChange={(e) => setEditing({ ...editing, content: e.target.value })}
            placeholder="正文（只存本机；按段落自动切片供 AI 检索）"
            className="min-h-40 text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" className="h-7 text-[11px]" disabled={saving} onClick={() => void save()}>
              {saving && <Loader2 className="mr-1 size-3 animate-spin" />} 保存到本机
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => void pickAsset()}>
              <Upload className="mr-1 size-3" /> 添加素材
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-[11px]" onClick={() => { setEditing(null); setAssets([]); }}>
              取消
            </Button>
            <span className="text-[10px] text-muted-foreground">素材随条目保存在本机知识库目录</span>
          </div>
          {/* P1：发布历史（时间 + 动作 + 本地版本 + 云端版本 + cloudItemId 短码） */}
          {history.length > 0 && (
            <div className="space-y-1 border-t border-border/60 pt-2">
              <p className="text-[10px] font-medium text-foreground">发布历史</p>
              {history.slice(0, 5).map((h) => (
                <p key={h.id} className="text-[10px] text-muted-foreground">
                  <span
                    className={`mr-1 rounded px-1 text-[9px] ${
                      h.action === 'revoke' ? 'bg-muted text-muted-foreground' : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {h.action === 'revoke' ? '撤回' : '发布'}
                  </span>
                  {new Date(h.publishedAt).toLocaleString('zh-CN')} · 本地 v{h.versionNo}
                  {h.cloudVersionNo !== null ? ` → 云端 v${h.cloudVersionNo}` : ''}
                  {h.cloudItemId ? ` · ${h.cloudItemId.slice(0, 8)}` : ''}
                </p>
              ))}
            </div>
          )}
          {assets.length > 0 && (
            <div className="space-y-1 border-t border-border/60 pt-2">
              {assets.map((a) => (
                <div key={a.id} className="flex items-center gap-2 text-[11px]">
                  <BookOpen className="size-3 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{a.fileName}</span>
                  <span className="text-[10px] text-muted-foreground">{fmtBytes(a.sizeBytes)}</span>
                  <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" onClick={() => void openAsset(a)}>
                    打开
                  </Button>
                  <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px] text-destructive" onClick={() => void removeAsset(a)}>
                    删除
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 列表 */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 正在读取本机知识库…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-xs text-muted-foreground">
          本机还没有知识条目。可以「新建条目」，或把云端现有条目「导入云端条目」。
        </div>
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-foreground">{item.title}</p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  {item.type} · v{item.latestVersion} · {new Date(item.updatedAt).toLocaleString('zh-CN')}
                  {item.tags.length > 0 ? ` · ${item.tags.join('/')}` : ''}
                </p>
              </div>
              {item.cloudItemId ? (
                <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[9px] font-medium text-emerald-700">
                  已发布到团队
                  {publishMap[item.id] ? ` · v${publishMap[item.id].versionNo}` : ''}
                  {publishMap[item.id]?.cloudVersionNo !== null && publishMap[item.id]?.cloudVersionNo !== undefined
                    ? ` → 云端 v${publishMap[item.id].cloudVersionNo}`
                    : ''}
                </span>
              ) : null}
              {/* 撤回发布：老桌面端（无 markUnpublished）不显示，避免死按钮 */}
              {item.cloudItemId && canRevoke ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[10px] text-muted-foreground"
                  title="撤回发布：删除云端副本，本地原件不受影响"
                  disabled={revokingId === item.id}
                  onClick={() => void revokePublish(item)}
                >
                  {revokingId === item.id ? (
                    <Loader2 className="mr-1 size-3 animate-spin" />
                  ) : (
                    <Undo2 className="mr-1 size-3" />
                  )}
                  撤回发布
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-[10px]"
                title="发布到团队（先脱敏预览，确认后才上传）"
                onClick={() => void openPublish(item)}
              >
                <Send className="mr-1 size-3" /> 发布到团队
              </Button>
              <Button size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => void openEditor(item)}>
                编辑
              </Button>
              <Button size="sm" variant="ghost" className="h-7 px-1.5 text-[10px] text-destructive" onClick={() => void removeItem(item)}>
                <Trash2 className="size-3" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 素材 Tab（本地模式）：选条目 → 上传（pickAndStore）→ 打开/删除 */
export function LocalAssetsPanel({ onChanged }: { onChanged: () => void }) {
  const bridge = getLocalKnowledgeBridge();
  const [items, setItems] = useState<LocalKnowledgeItem[]>([]);
  const [itemId, setItemId] = useState('');
  const [assets, setAssets] = useState<LocalKnowledgeAsset[]>([]);
  const [busy, setBusy] = useState(false);

  const loadItems = useCallback(async () => {
    if (!bridge) return;
    const env = await bridge.list({});
    const list = env.ok ? (env.data ?? []) : [];
    setItems(list);
    if (!itemId && list[0]) setItemId(list[0].id);
  }, [bridge, itemId]);

  const loadAssets = useCallback(
    async (id: string) => {
      if (!bridge || !id) return;
      const env = await bridge.assets.list(id);
      setAssets(env.ok ? (env.data ?? []) : []);
    },
    [bridge],
  );

  useEffect(() => {
    void loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void loadAssets(itemId);
  }, [itemId, loadAssets]);

  if (!bridge) return null;

  const pick = async () => {
    if (!itemId) {
      toast.error('请先选择条目');
      return;
    }
    setBusy(true);
    try {
      const env = await bridge.assets.pickAndStore(itemId);
      if (!env.ok) {
        toast.error(env.error ?? '上传失败');
        return;
      }
      if (!env.data) return; // 取消
      toast.success(`已保存到本机：${env.data.fileName}（${fmtBytes(env.data.sizeBytes)}）`);
      await loadAssets(itemId);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={itemId}
          onChange={(e) => setItemId(e.target.value)}
          aria-label="选择条目"
          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
        >
          {items.length === 0 && <option value="">（本机暂无条目）</option>}
          {items.map((i) => (
            <option key={i.id} value={i.id}>{i.title}</option>
          ))}
        </select>
        <Button size="sm" className="h-8 text-[11px]" disabled={busy || !itemId} onClick={() => void pick()}>
          {busy ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Upload className="mr-1 size-3" />}
          上传素材到本机
        </Button>
        <span className="text-[10px] text-muted-foreground">同内容文件自动去重（按 sha256），只存一份</span>
      </div>
      {assets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-xs text-muted-foreground">
          该条目还没有素材。图片/视频/PDF 原件只存在本机知识库目录，不上传云端。
        </div>
      ) : (
        <div className="space-y-1.5">
          {assets.map((a) => (
            <div key={a.id} className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs">
              <span className="min-w-0 flex-1 truncate">{a.fileName}</span>
              <span className="text-[10px] text-muted-foreground">{a.mime} · {fmtBytes(a.sizeBytes)}</span>
              <span className="font-mono text-[10px] text-muted-foreground">{a.sha256.slice(0, 8)}</span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-[10px]"
                onClick={async () => {
                  const env = await bridge.assets.open(a.id);
                  if (!env.ok) toast.error(env.error ?? '打开失败');
                }}
              >
                打开
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-[10px] text-destructive"
                onClick={async () => {
                  const env = await bridge.assets.remove(a.id);
                  if (!env.ok) {
                    toast.error(env.error ?? '删除失败');
                    return;
                  }
                  await loadAssets(itemId);
                  onChanged();
                }}
              >
                删除
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
