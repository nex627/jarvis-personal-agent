/**
 * 智能业务 · 纯业务页（docs/101）
 *
 * 主导航「智能业务」里的 Odoo 模块，点开就是这里（路由 /biz/:appKey）。
 * 与老入口 GenericAppPage 的区别（docs/101）：
 *   - 不套 AppShell —— 没有模块切换器 / 返回工作台 / 底部账号 / 应用状态条；
 *   - 不渲染智能层（chat / staff / collab）—— 配方 nav 里「智能层」整组不读；
 *   - 只保留业务层：列表 / 漏斗 / 阶段筛选 / 详情 + 新建 / 导出 / 搜索 / 写回；
 *   - 视图切换默认顶部标签，业务视图数 > MAX_TOP_TABS 或容器过窄 → 自动左侧竖排。
 *
 * 渲染组件（ListView / FunnelView / DetailView）复用自 GenericAppPage 导出的纯函数，
 * 数据加载与写回在此自带一份精简实现，老页零改动、旧链接照常可用。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BarChart3, ClipboardList, Download, Loader2, Plus, X } from 'lucide-react';

import { api, apiFetch, type ApiError } from '../api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useUiStyle } from '../hooks/useUiStyle';
import { AppDegraded, AppEmpty, AppLoading, AppNoPermission } from './shell/states';
import { TEXT } from './shell/tokens';
import {
  DetailView, FunnelView, ListView, display, failKind, newIdemKey, retryableOf,
  type FactoryData, type Field, type Item, type WriteResult,
} from './GenericAppPage';

/** 顶部标签上限：超过就切左侧竖排（docs/101 §2.3）。集中常量，便于调整。 */
const MAX_TOP_TABS = 5;
/** 容器窄于此宽度（px）也切竖排，窄屏兜底。 */
const NARROW_WIDTH = 640;
const PAGE_SIZE = 20;

type Tab =
  | { id: string; label: string; kind: 'view'; viewKey: string }
  | { id: string; label: string; kind: 'stage'; stageKey: string; listViewKey: string };

const VIEW_ICON: Record<string, typeof ClipboardList> = { list: ClipboardList, funnel: BarChart3 };

export default function BusinessPage() {
  useUiStyle();
  const { appKey = '' } = useParams();

  const [data, setData] = useState<FactoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [fail, setFail] = useState<ApiError | null>(null);
  const [viewKey, setViewKey] = useState('');
  const [selected, setSelected] = useState<Item | null>(null);
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [stage, setStage] = useState('');
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState<Record<string, string>>({});
  const [createBusy, setCreateBusy] = useState(false);
  const [createErr, setCreateErr] = useState('');
  const createIdemRef = useRef('');
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  /** 内容区宽度：窄屏自动切竖排（ResizeObserver，挂载一次） */
  const contentRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  /**
   * 路由换模块（/biz/a → /biz/b）时，React 复用同一个组件实例，
   * 上一个模块的视图/搜索/分页/选中都会留下来串味（最典型的就是 viewKey 残留
   * 导致新模块 currentView 找不到 → 误报"没有可显示的视图"）。
   * 用官方推荐的「渲染期同步重置」而不是 useEffect，避免多一次闪烁。
   */
  const [lastAppKey, setLastAppKey] = useState(appKey);
  if (lastAppKey !== appKey) {
    setLastAppKey(appKey);
    setViewKey('');
    setStage('');
    setPage(0);
    setQ('');
    setQInput('');
    setSelected(null);
    setCreating(false);
    setCreateForm({});
    setNotice('');
    // 旧模块的数据一并清掉并立刻进入加载态，否则会闪一帧"没有可显示的视图"
    setData(null);
    setFail(null);
    setLoading(true);
  }

  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width ?? Infinity;
      setNarrow(w > 0 && w < NARROW_WIDTH);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const load = useCallback(async (keepSelected = false) => {
    setLoading(true); setFail(null);
    const qp = new URLSearchParams();
    qp.set('limit', String(PAGE_SIZE));
    if (page > 0) qp.set('offset', String(page * PAGE_SIZE));
    if (q) qp.set('q', q);
    if (stage) qp.set('stage', stage);
    // 多视图配方（docs/103）：把当前业务视图 key 传给底座选 model spec。
    // 单视图配方无 views 段，底座会忽略此参数，行为不变。
    if (viewKey) qp.set('view', viewKey);
    try {
      const d = await api.get<FactoryData>(`/base-sdk/v1/app/factory/data/${encodeURIComponent(appKey)}?${qp.toString()}`);
      setData(d);
      // 视图 key 必须落在**本模块**的业务层 nav 上：
      // 路由 /biz/:appKey 切换时 React 复用同一组件实例，viewKey 会从上一个模块带过来
      // （如 stock 的 quant），在新模块的 nav 里找不到 → currentView=null → 误报"没有可显示的视图"。
      // 这里按当前配方校验一次：不在 nav 里就回落到第一个业务视图。
      setViewKey((vk) => (bizViewKeys(d.recipe).includes(vk) ? vk : firstBizViewKey(d.recipe) || ''));
      if (keepSelected) setSelected((prev) => (prev ? d.items.find((i) => i.id === prev.id) || prev : null));
    } catch (e) {
      const err = e as ApiError;
      setFail({
        status: err.status ?? 0,
        message: err.message || '加载业务数据失败',
        code: err.code,
        body: err.body,
      });
    } finally {
      setLoading(false);
    }
  }, [appKey, page, q, stage, viewKey]);

  useEffect(() => { void load(); }, [load]);

  const saveRow = useCallback(async (
    rowId: string, patch: Record<string, unknown>, rev?: string | null, idemKey?: string,
  ) => {
    const r = await apiFetch<WriteResult>(
      `/base-sdk/v1/app/factory/data/${encodeURIComponent(appKey)}/${encodeURIComponent(rowId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': idemKey || newIdemKey() },
        body: JSON.stringify({ patch, rev: rev ?? undefined, view: viewKey || undefined }),
      },
    );
    setData((d) => (d ? { ...d, items: d.items.map((i) => (i.id === r.item.id ? r.item : i)) } : d));
    setSelected((s) => (s && s.id === r.item.id ? r.item : s));
    void load(true);
    return r;
  }, [appKey, load, viewKey]);

  const recipe = data?.recipe;
  const canWrite = Boolean(data?.actions?.write);
  const canAdvance = Boolean(data?.actions?.advance);

  const currentView = useMemo(() => {
    if (!recipe || !viewKey) return null;
    for (const g of recipe.nav) {
      const hit = g.items.find((i) => i.key === viewKey);
      if (hit) return { nav: hit, view: recipe.views[hit.key] || (hit.view ? recipe.views[hit.view] : undefined) };
    }
    return null;
  }, [recipe, viewKey]);

  // 加载完成却找不到视图 = 配方与前端不同步（配置问题）。
  // 页面上只给用户一句人话，排查细节留在控制台——不该让业务用户去猜"nav 指向"。
  useEffect(() => {
    if (!loading && !fail && data && !currentView) {
      console.warn('[biz] 当前模块没有匹配的业务视图', {
        appKey,
        viewKey,
        nav: (data.recipe?.nav || []).map((g) => ({ group: g.group, keys: g.items.map((i) => i.key) })),
        views: Object.keys(data.recipe?.views || {}),
      });
    }
  }, [loading, fail, data, currentView, appKey, viewKey]);

  // 多视图配方（docs/103）的配方字段是各视图并集；按当前视图的 fields 收窄，
  // 台账视图就不会渲染单据的阶段字段（也就不会出现点了必定失败的写按钮）。
  const viewFieldKeys = currentView?.view?.fields;
  const uiFields = useMemo(
    () => (recipe?.fields || [])
      .filter((f) => !viewFieldKeys || viewFieldKeys.includes(f.key))
      .map((f) => ({
        ...f,
        writable: Boolean(f.writable) && (f.type === 'stage' ? canAdvance : canWrite),
      })),
    [recipe, canWrite, canAdvance, viewFieldKeys],
  );
  const fieldsByKey = useMemo(
    () => Object.fromEntries(uiFields.map((f) => [f.key, f])) as Record<string, Field>,
    [uiFields],
  );
  const createFields = useMemo(() => (recipe?.fields || []).filter((f) => f.creatable), [recipe]);
  const canCreate = Boolean(data?.actions?.create) && createFields.length > 0;
  /** 必填没填就不让提交（与老页一致，少一次白等往返） */
  const createMissing = createFields.some((f) => f.required && !(createForm[f.key] || '').trim());

  /** 列表视图 key：阶段筛选要切到它。 */
  const listViewKey = useMemo(() => {
    for (const g of recipe?.nav || []) {
      for (const i of g.items) {
        const t = recipe?.views?.[i.key]?.type || (i.view ? recipe?.views?.[i.view]?.type : undefined);
        if (t === 'list') return i.key;
      }
    }
    return '';
  }, [recipe]);

  /**
   * 业务层标签（docs/101）：配方 nav 里「智能层」整组排除，其余项的视图 + 阶段入口。
   * 阶段点开 = 切列表视图并按阶段过滤，与老页行为一致。
   */
  const tabs = useMemo<Tab[]>(() => {
    if (!recipe) return [];
    const out: Tab[] = [];
    for (const g of recipe.nav) {
      if (g.group === '智能层') continue;
      for (const i of g.items) {
        if (i.to) continue; // 跳转型导航（平台页）不进业务标签
        out.push({ id: `v:${i.key}`, label: i.label, kind: 'view', viewKey: i.key });
      }
    }
    if (recipe.navStages && listViewKey) {
      for (const s of recipe.stages) {
        out.push({ id: `s:${s.key}`, label: s.label, kind: 'stage', stageKey: s.key, listViewKey });
      }
    }
    return out;
  }, [recipe, listViewKey]);

  /** 标签多 / 容器窄 → 左侧竖排；否则顶部横排。 */
  const vertical = tabs.length > MAX_TOP_TABS || narrow;

  const isTabActive = useCallback((t: Tab) => {
    if (t.kind === 'stage') return viewKey === t.listViewKey && stage === t.stageKey;
    return viewKey === t.viewKey && !stage;
  }, [viewKey, stage]);

  const openTab = useCallback((t: Tab) => {
    if (t.kind === 'stage') { setViewKey(t.listViewKey); setStage(t.stageKey); }
    else { setViewKey(t.viewKey); setStage(''); }
    setSelected(null);
  }, []);

  const canExport = Boolean(data?.actions?.export) && currentView?.view?.type === 'list';

  const openCreate = useCallback(() => {
    createIdemRef.current = newIdemKey();
    setCreateForm({}); setCreateErr(''); setCreating(true);
  }, []);

  const submitCreate = useCallback(async () => {
    const payload: Record<string, string | number> = {};
    for (const f of createFields) {
      const v = (createForm[f.key] || '').trim();
      if (!v) continue;
      payload[f.key] = f.type === 'money' ? Number(v) : v;
    }
    setCreateBusy(true); setCreateErr('');
    try {
      const r = await apiFetch<{ ok: boolean; item: Item | null; row: string }>(
        `/base-sdk/v1/app/factory/data/${encodeURIComponent(appKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': createIdemRef.current || newIdemKey(),
          },
          body: JSON.stringify({ payload, view: viewKey || undefined }),
        },
      );
      setCreating(false); setCreateForm({});
      setSelected(r.item || null);
      void load(true);
    } catch (e) {
      setCreateErr((e as ApiError).message || '新建失败');
    } finally {
      setCreateBusy(false);
    }
  }, [appKey, createFields, createForm, load, viewKey]);

  const doExport = useCallback(async () => {
    if (!currentView?.view) return;
    setExporting(true); setNotice('');
    try {
      const qp = new URLSearchParams({ export: '1', limit: '5000' });
      if (q) qp.set('q', q);
      if (viewKey) qp.set('view', viewKey);
      const d = await api.get<FactoryData>(`/base-sdk/v1/app/factory/data/${encodeURIComponent(appKey)}?${qp.toString()}`);
      const cols = (currentView.view.fields || []).map((k) => fieldsByKey[k]).filter(Boolean);
      const esc = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
      const csv = '\ufeff' + [
        cols.map((c) => esc(c.label)).join(','),
        ...d.items.map((it) => cols.map((c) => esc(display(it, c))).join(',')),
      ].join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${appKey}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice(`已导出 ${d.items.length} 条`);
    } catch (e) {
      setNotice((e as ApiError).message || '导出失败');
    } finally {
      setExporting(false);
    }
  }, [appKey, currentView, fieldsByKey, q, viewKey]);

  const failKindNow = fail ? failKind(fail) : null;

  /** 标签按钮：顶部横排与左侧竖排共用同一段渲染。 */
  const renderTab = (t: Tab) => {
    const active = isTabActive(t);
    const Icon = t.kind === 'stage' ? null : (VIEW_ICON[recipe?.views?.[t.viewKey]?.type || 'list'] || ClipboardList);
    return (
      <button
        key={t.id}
        type="button"
        aria-current={active ? 'page' : undefined}
        onClick={() => openTab(t)}
        className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] transition-colors ${
          vertical ? 'w-full text-left' : ''
        } ${
          active
            ? 'bg-primary font-medium text-primary-foreground'
            : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
        }`}
      >
        {Icon && <Icon className="size-3.5 shrink-0" />}
        {t.kind === 'stage' && <span className={`size-1.5 shrink-0 rounded-full ${active ? 'bg-primary-foreground' : 'bg-muted-foreground/40'}`} />}
        <span className="truncate">{t.label}</span>
      </button>
    );
  };

  return (
    <>
      <div ref={contentRef} className="flex h-full min-h-0 flex-col bg-background">
        {/* 页头：只有模块名，不含外壳的状态条 / 返回 / 账号，也不放"业务真源 Odoo"这类内部话术 */}
        <div className="shrink-0 border-b border-border px-4 pb-3 pt-5 md:px-6 md:pt-6">
          <h1 className={`truncate ${TEXT.pageTitle}`}>{recipe?.meta?.title || appKey}</h1>
        </div>

        {loading && !data ? (
          <AppLoading label={`正在读取 ${appKey} 业务数据…`} />
        ) : fail ? (
          failKindNow === 'permission' ? (
            <AppNoPermission
              title={fail.message}
              hint="请联系组织管理员为你开通这个模块，或切换到有权限的组织后再打开。"
            />
          ) : failKindNow === 'config' ? (
            <AppDegraded
              title="模块还没配置完成"
              message={`${fail.message}。刷新不会变好，需要管理端先处理。`}
              retryable={false}
            />
          ) : (
            <AppDegraded message={fail.message} retryable={retryableOf(fail)} onRetry={() => void load()} />
          )
        ) : !currentView ? (
          <AppEmpty
            title="这个模块暂时没有可显示的内容"
            hint="模块可能还在配置中，请联系组织管理员。"
          />
        ) : (
          <div className={`flex min-h-0 flex-1 ${vertical ? 'flex-row' : 'flex-col'}`}>
            {/* 视图导航：默认顶部横排；标签多 / 窄屏 → 左侧竖排 */}
            {vertical ? (
              <nav className="w-[150px] shrink-0 overflow-auto border-r border-border px-2 py-3">
                <div className={`mb-1 px-2 ${TEXT.hint} font-semibold text-muted-foreground`}>业务视图</div>
                {tabs.map(renderTab)}
              </nav>
            ) : (
              <nav className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-4 py-2 md:px-6">
                {tabs.map(renderTab)}
              </nav>
            )}

            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {/* 工具栏：仅列表视图；与老页业务层一致（新建 / 导出 / 搜索 / 分页） */}
              {currentView.view?.type === 'list' && (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 md:px-6">
                  <div className="flex flex-wrap items-center gap-2">
                    {canCreate && (
                      <Button onClick={openCreate} className="h-8 gap-1 px-3 text-[13px]">
                        <Plus className="size-4" />新建
                      </Button>
                    )}
                    {canExport && (
                      <Button variant="outline" onClick={() => void doExport()} disabled={exporting} className="h-8 gap-1 px-3 text-[13px]">
                        {exporting ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}导出
                      </Button>
                    )}
                    <input
                      value={qInput}
                      onChange={(e) => setQInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { setQ(qInput.trim()); setPage(0); }
                        if (e.key === 'Escape') { setQInput(''); setQ(''); setPage(0); }
                      }}
                      placeholder="搜索（回车）"
                      aria-label="搜索"
                      className="h-8 w-28 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-primary/30 sm:w-40"
                    />
                  </div>
                  <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
                    <span className="whitespace-nowrap">共 {data?.meta?.total ?? data?.items?.length ?? 0} 条</span>
                    <button
                      type="button" disabled={page === 0 || loading}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      className="rounded-lg px-2 py-1 hover:bg-muted disabled:opacity-40"
                    >上一页</button>
                    <button
                      type="button" disabled={!data?.meta?.truncated || loading}
                      onClick={() => setPage((p) => p + 1)}
                      className="rounded-lg px-2 py-1 hover:bg-muted disabled:opacity-40"
                    >下一页</button>
                  </div>
                </div>
              )}

              {notice && (
                <div className={`flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-1.5 ${TEXT.hint} text-muted-foreground md:px-6`}>
                  <span className="min-w-0 flex-1 truncate">{notice}</span>
                  <button onClick={() => setNotice('')} aria-label="关闭提示" className="shrink-0 hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                </div>
              )}

              {/* 数据范围提示：业务层信息，保留 */}
              {data?.scope && data.scope !== 'all' && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-muted/30 px-4 py-1.5 text-[12px] text-muted-foreground md:px-6">
                  <span className="font-medium text-foreground/80">
                    {data.scope === 'self' ? '只显示你自己的数据' : '只显示你所在团队的数据'}
                  </span>
                  {data.roles?.length ? <span>· 角色 {data.roles.join(' / ')}</span> : null}
                  {data.scopeNote === 'no-team' ? <span className="text-warning">· 还没有被分配团队，所以这里是空的</span> : null}
                  {data.scopeNote === 'all-not-granted' ? <span className="text-warning">· 全组织范围需管理员授权，当前按团队显示</span> : null}
                </div>
              )}

              <div className="min-h-0 flex-1">
                {currentView.view?.type === 'funnel' ? (
                  <FunnelView data={data!} />
                ) : selected ? (
                  <DetailView
                    item={selected}
                    fields={uiFields}
                    stages={recipe?.stages || []}
                    readOnly={uiFields.every((f) => !f.writable)}
                    onSave={saveRow}
                    onReload={async () => { await load(true); }}
                    onBack={() => setSelected(null)}
                  />
                ) : (
                  <ListView
                    data={data!}
                    view={currentView.view!}
                    fieldsByKey={fieldsByKey}
                    stages={recipe?.stages || []}
                    searchNote={q || data?.meta?.qIgnored ? { q, ignored: Boolean(data?.meta?.qIgnored) } : null}
                    onOpen={(it) => setSelected(it)}
                    onQuickWrite={saveRow}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 新建：只渲染配方里 creatable 的字段；负责人/所属公司由服务端注入 */}
      <Dialog open={creating} onOpenChange={(o) => { if (!o) setCreating(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>新建{data?.entity?.label || recipe?.meta?.title || '记录'}</DialogTitle>
            <DialogDescription>建在业务底座里再读回来确认。负责人和所属公司按当前账号自动填写。</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {createFields.map((f) => (
              <label key={f.key} className="block">
                <span className={`mb-1 block ${TEXT.hint} text-muted-foreground`}>
                  {f.label}{f.required && <span className="text-destructive"> *</span>}
                </span>
                <input
                  value={createForm[f.key] || ''}
                  onChange={(e) => setCreateForm((p) => ({ ...p, [f.key]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !createMissing) void submitCreate(); }}
                  type={f.type === 'date' ? 'date' : f.type === 'money' ? 'number' : 'text'}
                  placeholder={f.type === 'money' ? '预计金额' : `填写${f.label}`}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-primary/30"
                />
              </label>
            ))}
          </div>
          {createErr && <p className={`mt-3 ${TEXT.hint} text-destructive`}>{createErr}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreating(false)}>取消</Button>
            <Button onClick={() => void submitCreate()} disabled={createBusy || createMissing}>
              {createBusy && <Loader2 className="mr-1 size-4 animate-spin" />}创建
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 配方里第一个非智能层的视图 key，作为初始选中。 */
function firstBizViewKey(recipe: FactoryData['recipe'] | undefined): string {
  if (!recipe) return '';
  for (const g of recipe.nav) {
    if (g.group === '智能层') continue;
    for (const i of g.items) if (!i.to) return i.key;
  }
  return '';
}

/** 本配方业务层可用的视图 key 集合（切模块时用它校验残留的 viewKey）。 */
function bizViewKeys(recipe: FactoryData['recipe'] | undefined): string[] {
  if (!recipe) return [];
  const out: string[] = [];
  for (const g of recipe.nav) {
    if (g.group === '智能层') continue;
    for (const i of g.items) if (!i.to) out.push(i.key);
  }
  return out;
}
