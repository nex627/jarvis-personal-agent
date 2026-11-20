/**
 * 通用智能应用页（docs/weave/64 号智能应用工厂 · T1/T2 一次开发）
 *
 * 一页吃所有 Odoo 业务模块：appKey 决定读哪份配方，页面不含任何模块特定字段/模型名。
 * 导航、字段、视图、阶段全从 /base-sdk/v1/app/factory/data/:appKey 的配方来。
 * 新增模块 = 加一份配方 JSON + 一条 Connector 映射，前端零改动（T3 验证点）。
 *
 * 写回（docs/weave/65 号）：配方里 writable:true 的字段可编辑；保存走
 *   POST /base-sdk/v1/app/factory/data/:appKey/:rowRef，服务端回读后以返回值为准。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft, BarChart3, Bot, Building2, Check, ChevronRight, ClipboardList,
  Download, Loader2, MessagesSquare, Plus, Target, Users, Workflow, X,
} from 'lucide-react';
import { api, apiFetch, type ApiError } from '../api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useUiStyle } from '../hooks/useUiStyle';
import { getActiveOrg } from '../api/activeOrg';
import { AiWorkbench } from '../components/workbench/AiWorkbench';
import { StaffModule } from '../components/workbench/StaffModule';
import { CollabModule } from '../components/workbench/CollabModule';
import { AppShell, type NavEntry } from './shell/AppShell';
import { AppDegraded, AppEmpty, AppLoading, AppNoPermission } from './shell/states';
import { TEXT } from './shell/tokens';

type FieldType = 'text' | 'stage' | 'money' | 'person' | 'date' | 'percent';
type Field = { key: string; label: string; type: FieldType; primary?: boolean; writable?: boolean; creatable?: boolean; required?: boolean };
type Stage = { key: string; label: string };
type NavItem = { key: string; label: string; view?: string; to?: string };
/** includeStages：把「阶段入口」并入本组的 items 之后渲染（不再单列「跟进阶段」分组） */
type NavGroup = { group: string; items: NavItem[]; includeStages?: boolean };
type ViewDef = { type: string; fields?: string[]; groupBy?: string; measure?: string; agent?: string };
type Recipe = {
  id: string;
  meta: { title: string; icon: string; origin: string; description: string; productId?: string };
  nav: NavGroup[];
  fields: Field[];
  views: Record<string, ViewDef>;
  stages: Stage[];
  /** 侧栏是否按阶段分组（主站 CRM 的信息架构：阶段即视图入口，每项带条数） */
  navStages?: boolean;
};
type Item = Record<string, unknown> & { id: string; rev?: string | null };
/** 取数元信息（67 号 §12.4）：分页/截断/搜索都要透出来，不能静默 */
type Meta = {
  total: number | null;
  limit: number;
  offset: number;
  truncated: boolean;
  q: string | null;
  qIgnored: boolean;
  funnelPartial: boolean;
  /** 当前阶段过滤（null = 全部） */
  stage?: string | null;
  /** 每档条数（配方 navStages 为真时才有） */
  stageCounts?: Record<string, number | null> | null;
  ms: number;
};
type FactoryData = {
  ok: boolean; appKey: string; recipe: Recipe;
  items: Item[];
  funnel: { key: string; label: string; count: number; amount: number }[];
  meta: Meta;
  source: string;
  /** 服务端下发的动作位（66 号 §四）：页面只读这个，不做任何权限判断 */
  actions?: { read?: boolean; write?: boolean; advance?: boolean; create?: boolean; export?: boolean };
  /** 业务对象名（策略 label，如「商机」）：新建对话框标题用它 */
  entity?: { key: string; label: string | null };
  scope?: 'self' | 'team' | 'all';
  roles?: string[];
  scopeNote?: string | null;
};
type WriteResult = {
  ok: boolean; item: Item; patched: string[]; dropped: string[];
  rev?: string | null; idempotent_replay?: boolean;
};

/** 每页行数：与后端默认值分开写死，后端上限 200 会夹住 */
const PAGE_SIZE = 20;
/** 幂等键：同一次保存（同一份 patch）复用同一个 key，重试不会写两遍 */
const newIdemKey = () =>
  (globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const VIEW_ICON: Record<string, typeof Building2> = {
  list: ClipboardList, funnel: BarChart3, chat: Bot, detail: ChevronRight,
  // 应用内视图（无 to）走这里取图标；智能体用 Users、协作记录用 MessagesSquare
  staff: Users, collab: MessagesSquare,
};
/** 跳转型导航（智能层：自动化 / 智能体 / 协作记录）按 key 取图标，找不到退回箭头 */
const LINK_ICON: Record<string, typeof Building2> = {
  automation: Workflow, staff: Users, collab: MessagesSquare, workbench: Bot,
};
const ICONS: Record<string, typeof Building2> = {
  users: Building2, funnel: BarChart3, target: Target, bot: Bot, list: ClipboardList,
};

const money = (n: number) => `¥${Number(n || 0).toLocaleString('zh-CN')}`;

/**
 * 读取失败要分三类处理（70 号 §四），不能一律当"底座异常"：
 *   permission —— 403 类。重试永远不会成功，必须给「无权限」页。
 *                 以前这里一律进 AppDegraded，用户照着点"重新加载"点一天也不会变。
 *   config     —— 409/配置类。组织没绑业务系统公司、账号没对上身份、配方没声明归属字段，
 *                 这些要管理员或平台运营介入，所以**不给重试按钮**（假入口比没入口更糟）。
 *   degraded   —— 底座真的不可用（超时/熔断/502），这才该给重试。
 */
type FailKind = 'permission' | 'config' | 'degraded';
const PERMISSION_CODES = new Set([
  'NO_ROLE', 'NO_CAP', 'FORBIDDEN', 'ROW_OUT_OF_SCOPE', 'SCOPE_ESCALATION_DENIED',
]);
const CONFIG_CODES = new Set([
  'ODOO_UNBOUND', 'ORG_SCOPE_UNBOUND', 'ORG_SCOPE_STALE', 'ORG_SCOPE_UNSUPPORTED',
  'MAP_NOT_FOUND', 'ODOO_UID_TAKEN', 'APP_NOT_AVAILABLE', 'NO_RECIPE', 'NO_CONNECTOR',
  'POLICY_INVALID', 'SCOPE_UNSUPPORTED', 'MANIFEST_MISMATCH', 'R1_VIOLATION',
]);

function failKind(e: ApiError): FailKind {
  if (e.code && PERMISSION_CODES.has(e.code)) return 'permission';
  if (e.code && CONFIG_CODES.has(e.code)) return 'config';
  // 老接口只回状态码不回 code 时，403 仍然按权限处理（失败关闭，不猜成"底座抖动"）
  if (!e.code && e.status === 403) return 'permission';
  return 'degraded';
}

/** 后端 envelope 里带了 retryable：没有就别替它决定能不能重试 */
function retryableOf(e: ApiError): boolean {
  const env = (e.body as { error?: { retryable?: unknown } } | undefined)?.error;
  return typeof env?.retryable === 'boolean' ? env.retryable : true;
}

function display(item: Item, field: Field): string {
  const v = item[field.key];
  if (v == null || v === '') return '—';
  if (field.type === 'stage') {
    const s = v as { key: string; label: string };
    return s.label || s.key;
  }
  if (field.type === 'money') return money(v as number);
  if (field.type === 'percent') return `${v}%`;
  return String(v);
}

/** 把 canonical 值转成表单控件的初值 */
function toInputValue(item: Item, field: Field): string {
  const v = item[field.key];
  if (v == null || v === '') return '';
  if (field.type === 'stage') return String((v as { key: string }).key ?? '');
  if (field.type === 'date') return String(v).slice(0, 10);
  if (field.type === 'money' || field.type === 'percent') return String(Number(v));
  return String(v);
}

/** 智能ERP 内部的一个模块（docs/92 §九′）。传进 GenericAppPage 就切到"应用内多模块"模式。 */
export type ErpModuleRef = { key: string; label: string };

export default function GenericAppPage({
  appKey,
  erpModules,
}: {
  appKey: string;
  /**
   * 传了 = 这是智能ERP 里的一个模块：
   * 左栏顶部多出「模块总览 + 模块切换」，切模块只换 URL 末段，不离开 /apps/erp。
   * 不传 = 独立配方应用，保持原样（/app/f/:appKey 深链兜底仍走这条）。
   */
  erpModules?: ErpModuleRef[];
}) {
  /*
   * 应用页必须和主站同一套视觉（neo）。
   * 主站的每个页面自己调 useUiStyle() 把 `data-ui-style="neo"` 写到 <html> 上；
   * 应用页是懒加载的独立路由，没人替它设 —— 直接打开或刷新 /app/f/* 就会掉回
   * classic：主色从墨绿 #216554 变成深蓝 #1e3a5f、底色从纯白变成象牙白，
   * 跟刚点进来的样子不是同一个产品。这里补上，代价是一行。
   */
  useUiStyle();
  /** 智能层的三项是平台页（自动化 / 智能体 / 协作记录），点了跳过去，不在应用内渲染 */
  const navigate = useNavigate();
  const [data, setData] = useState<FactoryData | null>(null);
  const [loading, setLoading] = useState(true);
  /** 存整个 ApiError 而不是一句 message：渲染时要按 code 选状态页（见 failKind） */
  const [fail, setFail] = useState<ApiError | null>(null);
  const [viewKey, setViewKey] = useState('');
  const [selected, setSelected] = useState<Item | null>(null);
  const [lastSync, setLastSync] = useState('');
  // 搜索与分页（67 号 §12.4：limit/offset/q 透传，truncated 不静默）
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  /** 阶段过滤（配方 navStages）：空串 = 全部 */
  const [stage, setStage] = useState('');
  // 新建（65 号 §九）：表单值、忙碌态、错误；幂等键在「打开表单」时生成，重试复用同一个
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState<Record<string, string>>({});
  const [createBusy, setCreateBusy] = useState(false);
  const [createErr, setCreateErr] = useState('');
  const createIdemRef = useRef('');
  // 导出 / 提示条（导出超限、失败都在这里说，不用弹窗打断）
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async (keepSelected = false) => {
    setLoading(true); setFail(null);
    const qp = new URLSearchParams();
    qp.set('limit', String(PAGE_SIZE));
    if (page > 0) qp.set('offset', String(page * PAGE_SIZE));
    if (q) qp.set('q', q);
    if (stage) qp.set('stage', stage);
    try {
      const d = await api.get<FactoryData>(`/base-sdk/v1/app/factory/data/${encodeURIComponent(appKey)}?${qp.toString()}`);
      setData(d);
      setLastSync(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      setViewKey((vk) => vk || d.recipe?.nav?.[0]?.items?.[0]?.key || '');
      if (keepSelected) {
        setSelected((prev) => (prev ? d.items.find((i) => i.id === prev.id) || prev : null));
      }
    } catch (e) {
      const err = e as ApiError;
      setFail({
        status: err.status ?? 0,
        message: err.message || '加载应用数据失败',
        code: err.code,
        body: err.body,
      });
    } finally {
      setLoading(false);
    }
  }, [appKey, page, q, stage]);

  useEffect(() => { void load(); }, [load]);

  /** 搜索：回车生效，Esc 清空 */
  const applySearch = useCallback((next: string) => {
    setQ(next);
    setPage(0);
  }, []);

  /**
   * 写回一行：成功则用服务端回读值替换本地（计算字段以底座为准）。
   * 必带 rev（乐观锁）与 X-Idempotency-Key（双击/重试不重复写）。
   */
  const saveRow = useCallback(async (
    rowId: string,
    patch: Record<string, unknown>,
    rev?: string | null,
    idemKey?: string,
  ) => {
    const r = await apiFetch<WriteResult>(
      `/base-sdk/v1/app/factory/data/${encodeURIComponent(appKey)}/${encodeURIComponent(rowId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': idemKey || newIdemKey() },
        body: JSON.stringify({ patch, rev: rev ?? undefined }),
      },
    );
    setData((d) => (d ? { ...d, items: d.items.map((i) => (i.id === r.item.id ? r.item : i)) } : d));
    setSelected((s) => (s && s.id === r.item.id ? r.item : s));
    void load(true); // 漏斗/聚合随写回变化，静默刷新
    return r;
  }, [appKey, load]);

  const recipe = data?.recipe;
  // 动作位来自服务端。缺省视为 false（失败关闭），不做「没给就当能改」的推断。
  const canWrite = Boolean(data?.actions?.write);
  const canAdvance = Boolean(data?.actions?.advance);
  /** 把服务端的动作位落到字段上：阶段看 advance，其余看 write */
  const uiFields = useMemo(
    () => (recipe?.fields || []).map((f) => ({
      ...f,
      writable: Boolean(f.writable) && (f.type === 'stage' ? canAdvance : canWrite),
    })),
    [recipe, canWrite, canAdvance],
  );
  const fieldsByKey = useMemo(
    () => Object.fromEntries(uiFields.map((f) => [f.key, f])),
    [uiFields],
  );
  const writableFields = useMemo(
    () => uiFields.filter((f) => f.writable).map((f) => f.key),
    [uiFields],
  );
  const currentView = useMemo(() => {
    if (!recipe || !viewKey) return null;
    for (const g of recipe.nav) {
      const hit = g.items.find((i) => i.key === viewKey);
      if (hit) return { nav: hit, view: recipe.views[hit.key] || (hit.view ? recipe.views[hit.view] : undefined) };
    }
    return null;
  }, [recipe, viewKey]);

  const HeaderIcon = ICONS[recipe?.meta?.icon || 'users'] || Building2;

  const navItems: NavEntry[] = useMemo(
    () => (recipe?.nav || []).flatMap((g) => g.items.map((i) => ({ key: i.key, label: i.label, group: g.group }))),
    [recipe],
  );

  const sourceLabel = data?.source
    ? (data.source.toLowerCase().includes('odoo') ? 'Odoo 真实数据' : `${data.source} 数据`)
    : undefined;
  /** 一次算清，别在三元里反复调（也让"哪种失败"只有一处口径） */
  const failKindNow = fail ? failKind(fail) : null;

  /** 可新建字段来自配方（`creatable`），不是前端硬编码猜的 */
  const createFields = useMemo(
    () => (recipe?.fields || []).filter((f) => f.creatable),
    [recipe],
  );
  /** 阶段入口点开的是列表视图 —— 从配方里找出列表视图的 key（阶段导航要它来切视图） */
  const listViewKey = useMemo(() => {
    for (const g of recipe?.nav || []) {
      for (const i of g.items) {
        const t = recipe?.views?.[i.key]?.type || (i.view ? recipe?.views?.[i.view]?.type : undefined);
        if (t === 'list') return i.key;
      }
    }
    return '';
  }, [recipe]);
  const stageLabel = useMemo(
    () => (recipe?.stages || []).find((s) => s.key === stage)?.label || '',
    [recipe, stage],
  );
  /**
   * 阶段入口按钮（每项带条数、won 档实心点）。抽出来是为了既能并入带 includeStages
   * 的业务分组，又能在未标记的配方里独立成组 —— 两处共用同一段渲染，不改行为。
   */
  const renderStageItems = () => {
    if (!recipe?.navStages || recipe.stages.length === 0) return null;
    return recipe.stages.map((s, i) => {
      const active = viewKey === listViewKey && stage === s.key;
      const count = data?.meta?.stageCounts?.[s.key];
      const won = i === recipe.stages.length - 1;
      return (
        <button
          key={s.key}
          onClick={() => { setViewKey(listViewKey || viewKey); setStage(s.key); setSelected(null); }}
          aria-current={active ? 'page' : undefined}
          className={`my-0.5 flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left ${TEXT.body} transition-colors ${
            active
              ? 'bg-accent font-semibold text-accent-foreground'
              : 'text-foreground hover:bg-secondary'
          }`}
        >
          <span className={`size-1.5 shrink-0 rounded-full ${won ? 'bg-emerald-600' : 'bg-muted-foreground/40'}`} />
          <span className="min-w-0 flex-1 truncate">{s.label}</span>
          <em className={`shrink-0 rounded-full px-1.5 ${TEXT.micro} not-italic tabular-nums ${
            active ? 'bg-background/70 text-accent-foreground' : 'bg-muted text-muted-foreground'
          }`}>
            {count == null ? '–' : count}
          </em>
        </button>
      );
    });
  };
  /** 是否有分组声明了「阶段并入」；没有则阶段仍独立成组（兼容其它配方） */
  const hasStageHost = Boolean(recipe?.nav?.some((g) => g.includeStages));
  const canCreate = Boolean(data?.actions?.create) && createFields.length > 0;
  const canExport = Boolean(data?.actions?.export) && currentView?.view?.type === 'list';
  /** 必填没填就不让提交（服务端也会拦，这里只是别让人白等一次往返） */
  const createMissing = createFields.some((f) => f.required && !(createForm[f.key] || '').trim());

  const openCreate = useCallback(() => {
    // 幂等键在这里生成：同一张表单反复点「创建」只算一次，关掉重开才算新的一次
    createIdemRef.current = newIdemKey();
    setCreateForm({});
    setCreateErr('');
    setCreating(true);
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
          body: JSON.stringify({ payload }),
        },
      );
      setCreating(false);
      setCreateForm({});
      // 直接打开刚建的这条：读回的是底座真值（Odoo 会补 probability / team_id / 截止日）
      setSelected(r.item || null);
      void load(true);
    } catch (e) {
      setCreateErr((e as ApiError).message || '新建失败');
    } finally {
      setCreateBusy(false);
    }
  }, [appKey, createFields, createForm, load]);

  /** 导出：走同一取数（`?export=1`，行数上限由服务端夹），前端只负责把结果落成 CSV */
  const doExport = useCallback(async () => {
    if (!currentView?.view) return;
    setExporting(true); setNotice('');
    try {
      const qp = new URLSearchParams({ export: '1', limit: '5000' });
      if (q) qp.set('q', q);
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
  }, [appKey, currentView, fieldsByKey, q]);

  return (
    <>
    <AppShell
      appKey={appKey}
      title={recipe?.meta?.title || appKey}
      subtitle={recipe?.meta?.description}
      icon={<HeaderIcon className="size-4" />}
      navItems={navItems}
      navKey={viewKey}
      onNavChange={(k) => { setViewKey(k); setSelected(null); }}
      status={{
        source: sourceLabel,
        mode: writableFields.length ? 'editable' : 'readonly',
        // 只有底座类失败才算"底座异常"；权限/配置问题报成底座异常会让人去查错方向
        health: failKindNow ? (failKindNow === 'degraded' ? 'degraded' : 'unknown') : data ? 'ok' : 'unknown',
        lastSync,
        onRefresh: () => void load(true),
        refreshing: loading,
      }}
      nav={recipe ? (
        <>
          {erpModules && erpModules.length > 0 ? (
            /* 智能ERP 内的模块切换（docs/92 §九′）：同一个应用的两级导航，URL 始终留在 /apps/erp */
            <div className="shrink-0 border-b border-border px-2 py-2">
              {/* 顶部已经有 AppShell 的「← 工作台」，这里不再放第二个箭头，只留一个轻量文字入口 */}
              <div className="flex items-center justify-between px-2 pb-1 pt-2">
                <span className={`${TEXT.hint} font-semibold tracking-[0.04em] text-muted-foreground`}>
                  智能ERP · 模块
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/apps/erp')}
                  className={`${TEXT.hint} text-muted-foreground transition-colors hover:text-foreground`}
                >
                  模块总览
                </button>
              </div>
              {erpModules.map((m) => {
                const active = m.key === appKey;
                return (
                  <button
                    key={m.key}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => { if (!active) navigate(`/apps/erp/${encodeURIComponent(m.key)}`); }}
                    className={`my-0.5 flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left ${TEXT.body} transition-colors ${
                      active ? 'bg-accent font-semibold text-accent-foreground' : 'text-foreground hover:bg-secondary'
                    }`}
                  >
                    <span className={`size-1.5 shrink-0 rounded-full bg-current ${active ? '' : 'opacity-40'}`} />
                    <span className="min-w-0 flex-1 truncate">{m.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2 border-b border-border px-4 py-3.5">
              <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <HeaderIcon className="size-4" />
              </div>
              <div className="min-w-0">
                <div className={`truncate ${TEXT.h2}`}>{recipe.meta.title}</div>
                <div className={`truncate ${TEXT.micro} text-muted-foreground`}>智能应用 · 配方驱动</div>
              </div>
            </div>
          )}
          {/* 导航项规格对齐主站 .neo-nav-link：13px / 6px 圆角 / hover --secondary / 选中 --accent */}
          <nav className="flex-1 overflow-auto px-2 py-2">
            {recipe.nav.map((g) => (
              <div key={g.group} className="mb-3">
                <div className={`px-3 pb-1 pt-2 ${TEXT.hint} font-semibold tracking-[0.04em] text-muted-foreground`}>{g.group}</div>
                {g.items.map((n) => {
                  // 跳转型（n.to）：平台页，点一下导航过去，不参与本页选中态
                  const isLink = Boolean(n.to);
                  const Icon = isLink
                    ? (LINK_ICON[n.key] || ChevronRight)
                    : (VIEW_ICON[n.view || ''] || ICONS[n.view || ''] || ChevronRight);
                  // 选了阶段后列表项不再高亮：同时亮两个，用户分不清自己在哪
                  const active = !isLink && viewKey === n.key && !stage;
                  return (
                    <button
                      key={n.key}
                      onClick={() => {
                        if (n.to) { navigate(n.to); return; }
                        setViewKey(n.key); setStage(''); setSelected(null);
                      }}
                      aria-current={active ? 'page' : undefined}
                      title={n.to ? `${n.label}（平台页）` : undefined}
                      className={`my-0.5 flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left ${TEXT.body} transition-colors ${
                        active
                          ? 'bg-accent font-semibold text-accent-foreground'
                          : 'text-foreground hover:bg-secondary'
                      }`}
                    >
                      <Icon className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{n.label}</span>
                      {isLink && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />}
                    </button>
                  );
                })}
                {/* 阶段入口并入带 includeStages 标记的分组（如「业务层」），不再单列标题 */}
                {g.includeStages && renderStageItems()}
              </div>
            ))}

            {/*
              阶段分组兜底：没有配方分组声明 includeStages 时，阶段仍独立成组（兼容其它配方）。
              圈点颜色不抄主站暖色（#e8dfcf / #a1743a）：那是经典版残留，外壳已统一到 neo。
            */}
            {!hasStageHost && recipe.navStages && recipe.stages.length > 0 && (
              <div className="mb-3">
                <div className={`px-3 pb-1 pt-2 ${TEXT.hint} font-semibold tracking-[0.04em] text-muted-foreground`}>跟进阶段</div>
                {renderStageItems()}
              </div>
            )}
          </nav>
          <div className={`truncate border-t border-border px-4 py-2.5 ${TEXT.micro} leading-relaxed text-muted-foreground`} title="配方驱动 · 通用渲染 · 由应用工厂生成">
            配方驱动 · 通用渲染
          </div>
        </>
      ) : null}
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 pb-3 pt-5 md:px-6 md:pt-6">
          <div className="min-w-0">
            <h1 className={`truncate ${TEXT.pageTitle}`}>{currentView?.nav?.label || recipe?.meta?.title || appKey}</h1>
            <p className={`mt-0.5 truncate ${TEXT.hint} text-muted-foreground`}>
              {stageLabel ? `${stageLabel} · ` : ''}{recipe?.meta?.description || '配方驱动的智能应用'}
            </p>
          </div>
          {currentView?.view?.type === 'list' && (
            <div className="flex shrink-0 items-center gap-2">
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
                  if (e.key === 'Enter') applySearch(qInput.trim());
                  if (e.key === 'Escape') { setQInput(''); applySearch(''); }
                }}
                placeholder="搜索（回车）"
                aria-label="搜索"
                className="h-8 w-28 rounded-lg border border-input bg-background px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-primary/30 sm:w-44"
              />
              <span className="hidden whitespace-nowrap text-[12px] text-muted-foreground sm:inline">
                共 {data?.meta?.total ?? data?.items?.length ?? 0} 条
              </span>
              <div className="flex items-center">
                <button
                  type="button"
                  disabled={page === 0 || loading}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded-lg px-2 py-1 text-[12px] text-muted-foreground hover:bg-muted disabled:opacity-40"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={!data?.meta?.truncated || loading}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded-lg px-2 py-1 text-[12px] text-muted-foreground hover:bg-muted disabled:opacity-40"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 导出结果 / 超限提示：不弹窗，就在列表上方说一句，可关掉 */}
        {notice && (
          <div className={`flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-1.5 ${TEXT.hint} text-muted-foreground md:px-6`}>
            <span className="min-w-0 flex-1 truncate">{notice}</span>
            <button onClick={() => setNotice('')} aria-label="关闭提示" className="shrink-0 hover:text-foreground">
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {/* 范围提示：让人知道"看到的是哪一批"，而不是把'只有自己的'误当成'就这么多' */}
        {data?.scope && data.scope !== 'all' && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-muted/30 px-4 py-1.5 text-[12px] text-muted-foreground md:px-6">
            <span className="font-medium text-foreground/80">
              {data.scope === 'self' ? '只显示你自己的数据' : '只显示你所在团队的数据'}
            </span>
            {data.roles?.length ? <span>· 角色 {data.roles.join(' / ')}</span> : null}
            {data.scopeNote === 'no-team' ? <span className="text-warning">· 还没有被分配团队，所以这里是空的</span> : null}
            {data.scopeNote === 'all-not-granted' ? <span className="text-warning">· 全组织范围需管理员单独授权，当前按团队显示</span> : null}
          </div>
        )}

        <div className="min-h-0 flex-1">
          {loading && !data ? (
            <AppLoading label={`正在读取 ${appKey} 配方与数据…`} />
          ) : fail ? (
            failKindNow === 'permission' ? (
              <AppNoPermission
                title={fail.message}
                hint="请联系组织管理员为你开通这个应用，或切换到有权限的组织后再打开。"
              />
            ) : failKindNow === 'config' ? (
              <AppDegraded
                title="应用还没配置完成"
                message={`${fail.message}。刷新不会变好，需要管理端先处理。`}
                retryable={false}
              />
            ) : (
              <AppDegraded
                message={fail.message}
                retryable={retryableOf(fail)}
                onRetry={() => void load()}
              />
            )
          ) : !currentView ? (
            <AppEmpty
              title="这个应用还没有可显示的视图"
              hint="检查配方的 nav 是否指向了 views 里存在的 key。"
            />
          ) : currentView.view?.type === 'funnel' ? (
            <FunnelView data={data!} />
          ) : currentView.view?.type === 'chat' ? (
            /* docs/87：AI 工作台是应用内的可复用模块，不是抽屉、不跳平台页。
               scope 里的 orgId 只做声明，授权仍由服务端按 X-Base-Org 重算。 */
            <AiWorkbench
              scope={{
                source: 'app',
                orgId: getActiveOrg(),
                agentId: currentView.view.agent || null,
              }}
            />
          ) : currentView.view?.type === 'staff' ? (
            /* docs/88：应用专属智能体列表。productId 来自配方 meta，只显示挂到本应用的 agent；
               列表样式与平台 AdminAgentsPage 一致，共用同一套模块。 */
            <StaffModule
              scope={{
                source: 'app',
                orgId: getActiveOrg(),
                productId: recipe?.meta?.productId || null,
              }}
            />
          ) : currentView.view?.type === 'collab' ? (
            /* docs/88：协作记录原位渲染，三端共用 CollabModule，不跳平台页。 */
            <CollabModule scope={{ source: 'app', orgId: getActiveOrg() }} />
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
    </AppShell>

    {/* 新建：只渲染配方里 creatable 的字段。负责人与所属公司不在表单里 ——
        它们由服务端按当前用户/组织注入，让前端选就是给"建到别人公司"开口子（65 号 §9.3）。 */}
    <Dialog open={creating} onOpenChange={(o) => { if (!o) setCreating(false); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建{data?.entity?.label || recipe?.meta?.title || '记录'}</DialogTitle>
          <DialogDescription>
            建在业务底座里再读回来确认。负责人和所属公司按当前账号自动填写。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {createFields.map((f) => (
            <label key={f.key} className="block">
              <span className={`mb-1 block ${TEXT.hint} text-muted-foreground`}>
                {f.label}
                {f.required && <span className="text-destructive"> *</span>}
              </span>
              <input
                value={createForm[f.key] || ''}
                onChange={(e) => setCreateForm((p) => ({ ...p, [f.key]: e.target.value }))}
                onKeyDown={(e) => { if (e.key === 'Enter' && !createMissing) void submitCreate(); }}
                type={f.type === 'date' ? 'date' : f.type === 'money' ? 'number' : 'text'}
                placeholder={f.type === 'money' ? '预计金额' : f.type === 'date' ? '' : `填写${f.label}`}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-primary/30"
              />
            </label>
          ))}
        </div>
        {createErr && <p className={`mt-3 ${TEXT.hint} text-destructive`}>{createErr}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setCreating(false)}>取消</Button>
          <Button onClick={() => void submitCreate()} disabled={createBusy || createMissing}>
            {createBusy && <Loader2 className="mr-1 size-4 animate-spin" />}创建
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

type SaveFn = (rowId: string, patch: Record<string, unknown>, rev?: string | null, idemKey?: string) => Promise<WriteResult>;

function ListView({ data, view, fieldsByKey, stages, searchNote, onOpen, onQuickWrite }: {
  data: FactoryData; view: ViewDef; fieldsByKey: Record<string, Field>; stages: Stage[];
  searchNote?: { q: string; ignored: boolean } | null;
  onOpen: (it: Item) => void;
  onQuickWrite: SaveFn;
}) {
  const cols = (view.fields || []).map((k) => fieldsByKey[k]).filter(Boolean);
  if (!data.items?.length) {
    return (
      <AppEmpty
        title={searchNote?.q ? `没有匹配「${searchNote.q}」的记录` : '当前组织还没有业务数据'}
        hint={searchNote?.q
          ? '换个关键词，或清空搜索框（Esc）看全部。'
          : '数据来自业务底座；先在 Odoo 里建一条，或确认当前组织选对了。'}
      />
    );
  }
  const total = data.meta?.total ?? data.items.length;
  return (
    <div className="h-full overflow-auto px-4 pb-4 pt-5 md:px-6">
      <div className="w-full">
        <div className="mb-3 flex items-baseline gap-2">
          <h2 className={TEXT.h2}>{data.recipe.meta.title}</h2>
          <span className="text-[12px] text-muted-foreground">
            {searchNote?.q ? `「${searchNote.q}」命中 ${total} 条` : `共 ${total} 条`}
            {data.meta?.truncated ? ` · 本页 ${data.items.length} 条，用「下一页」看更多` : ' · 点一行看详情'}
          </span>
        </div>
        {searchNote?.ignored && (
          <div className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12px] text-muted-foreground">
            这个应用没有声明可搜索字段，关键词未生效（配方里给字段加 searchable:true 即可）。
          </div>
        )}
        <div className="overflow-x-auto rounded-xl border border-border">
          <div
            className="grid min-w-[560px] gap-2 border-b border-border bg-muted/40 px-4 py-2 text-[12px] font-medium text-muted-foreground"
            style={{ gridTemplateColumns: cols.map((c) => (c.type === 'text' && c.primary ? '2fr' : '1fr')).join(' ') }}
          >
            {cols.map((c) => <span key={c.key} className={c.type === 'money' ? 'text-right' : ''}>{c.label}</span>)}
          </div>
          {data.items.map((it) => (
            <div
              key={it.id}
              onClick={() => onOpen(it)}
              className="grid min-w-[560px] cursor-pointer items-center gap-2 border-b border-border px-4 py-2.5 text-[13px] transition-colors last:border-0 hover:bg-muted/40"
              style={{ gridTemplateColumns: cols.map((c) => (c.type === 'text' && c.primary ? '2fr' : '1fr')).join(' ') }}
            >
              {cols.map((c) => (
                <span key={c.key} className={`truncate ${c.type === 'money' ? 'text-right tabular-nums' : c.primary ? 'font-medium' : 'text-muted-foreground'}`}>
                  {c.type === 'stage' && c.writable
                    ? <StageSelect item={it} field={c} stages={stages} onWrite={onQuickWrite} />
                    : display(it, c)}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 列表里的阶段快捷改（点开选新阶段即写回，不用进详情） */
function StageSelect({ item, field, stages, onWrite }: {
  item: Item; field: Field; stages: Stage[]; onWrite: SaveFn;
}) {
  const current = String((item[field.key] as { key?: string })?.key ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [stale, setStale] = useState(false);
  return (
    <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <select
        value={current}
        disabled={busy}
        onChange={async (e) => {
          const next = e.target.value;
          if (next === current) return;
          setBusy(true); setErr(''); setStale(false);
          try {
            await onWrite(item.id, { [field.key]: next }, item.rev);
          } catch (ex) {
            const err2 = ex as ApiError;
            setStale(err2.code === 'STALE_ROW');
            setErr(err2.message || '写入失败');
          } finally { setBusy(false); }
        }}
        className="max-w-[110px] rounded-md border border-transparent bg-transparent px-1 py-0.5 text-[13px] text-foreground outline-none hover:border-border focus:border-primary/50 disabled:opacity-50"
      >
        {stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
      </select>
      {busy && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
      {err && (
        <span className="text-[12px] text-destructive" title={err}>
          {stale ? '已被他人修改' : '失败'}
        </span>
      )}
    </span>
  );
}

function DetailView({ item, fields, stages, readOnly, onSave, onReload, onBack }: {
  item: Item; fields: Field[]; stages: Stage[]; onBack: () => void;
  /** 没有任何可写字段时（角色只读）显示说明，而不是给一个点了必报错的按钮 */
  readOnly?: boolean;
  onSave: SaveFn; onReload: () => Promise<void>;
}) {
  const editable = fields.filter((f) => f.writable);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(editable.map((f) => [f.key, toInputValue(item, f)])));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  /** 409：别人的改动赢了，这里存「当前真值」用来对比 */
  const [conflict, setConflict] = useState<Item | null>(null);
  /** 429：Retry-After 冷却秒数 */
  const [cool, setCool] = useState(0);
  /** 幂等键按「同一份补丁」复用：重试不会写两遍 */
  const idemRef = useRef<{ sig: string; key: string } | null>(null);

  // 保存后服务端回读会带回新值（底座计算字段可能变化），同步进表单
  useEffect(() => {
    setDraft(Object.fromEntries(editable.map((f) => [f.key, toInputValue(item, f)])));
    setConflict(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  useEffect(() => {
    if (cool <= 0) return;
    const t = window.setTimeout(() => setCool((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cool]);

  const dirtyKeys = editable
    .map((f) => f.key)
    .filter((k) => (draft[k] ?? '') !== toInputValue(item, fields.find((f) => f.key === k)!));

  const buildPatch = (): Record<string, unknown> => {
    const patch: Record<string, unknown> = {};
    for (const k of dirtyKeys) {
      const f = fields.find((x) => x.key === k)!;
      patch[k] = f.type === 'money' || f.type === 'percent' ? Number(draft[k]) : (draft[k] === '' ? null : draft[k]);
    }
    return patch;
  };

  const idemKeyFor = (patch: Record<string, unknown>) => {
    const sig = JSON.stringify(patch);
    if (!idemRef.current || idemRef.current.sig !== sig) {
      idemRef.current = { sig, key: newIdemKey() };
    }
    return idemRef.current.key;
  };

  /** rev 显式传入：覆盖时用「当前真值」的 rev，普通保存用页面加载时的 rev */
  const doSave = async (revOverride?: string | null) => {
    if (saving || cool > 0) return;
    const patch = buildPatch();
    if (!Object.keys(patch).length) return;
    setSaving(true); setErr(''); setDone(false);
    try {
      await onSave(item.id, patch, revOverride === undefined ? item.rev : revOverride, idemKeyFor(patch));
      idemRef.current = null;
      setConflict(null);
      setDone(true);
    } catch (e) {
      const ae = e as ApiError;
      if (ae.code === 'STALE_ROW') {
        const cur = (ae.body as { error?: { current?: Item } } | undefined)?.error?.current || null;
        setConflict(cur);
        setErr(cur ? '这条已被他人修改，你的保存没有生效。' : '这条已被他人修改，你的保存没有生效。');
      } else if (ae.code === 'RATE_LIMITED') {
        const sec = ae.retryAfter ?? 30;
        setCool(sec);
        setErr(`操作太频繁，请 ${sec} 秒后再试。`);
      } else {
        // 其余失败保留用户输入，只提示错误（65 号 §四）
        setErr(ae.message || '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const submit = () => doSave();

  const fieldOf = (k: string) => fields.find((f) => f.key === k);

  return (
    <div className="h-full overflow-auto px-4 pb-4 pt-5 md:px-6">
      <div className="w-full space-y-4">
        <div className="flex items-center justify-between">
          <button onClick={onBack} className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-primary">
            <ArrowLeft className="size-3.5" />返回列表
          </button>
          {readOnly && editable.length === 0 ? (
            <span className="inline-flex items-center gap-1 rounded-lg bg-muted px-2.5 py-1 text-[12px] text-muted-foreground">
              只读查看 · 你的角色没有修改权限
            </span>
          ) : null}
          {editable.length > 0 && (
            <div className="flex items-center gap-2">
              {done && !dirtyKeys.length && !conflict && (
                <span className="inline-flex items-center gap-1 text-[12px] text-emerald-600"><Check className="size-3.5" />已保存到 Odoo</span>
              )}
              <button
                onClick={() => { setDraft(Object.fromEntries(editable.map((f) => [f.key, toInputValue(item, f)]))); setConflict(null); setErr(''); }}
                disabled={(!dirtyKeys.length && !conflict) || saving}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-[13px] text-muted-foreground hover:border-primary/40 disabled:opacity-40"
              >
                <X className="size-3.5" />取消
              </button>
              <button
                onClick={() => void submit()}
                disabled={(!dirtyKeys.length && !conflict) || saving || cool > 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-[13px] font-medium text-primary-foreground disabled:opacity-40"
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : cool > 0 ? <ClockIcon /> : <Check className="size-3.5" />}
                {saving ? '保存中…' : cool > 0 ? `${cool}s 后可重试` : '保存'}
              </button>
            </div>
          )}
        </div>

        {err && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[13px] text-destructive">
            {err}
            {cool > 0 && <span className="ml-1 text-muted-foreground">（限流冷却中，按钮会自己恢复）</span>}
          </div>
        )}

        {/* 409 冲突：把「我的值 / 现在的值」摆出来，让人自己决定谁赢 */}
        {conflict && (
          <div className="rounded-xl border border-border bg-card p-3">
            <div className="text-[13px] font-medium">其他人先保存了，两边对比如下：</div>
            <ul className="mt-2 space-y-1 text-[13px]">
              {dirtyKeys.map((k) => (
                <li key={k} className="flex flex-wrap items-center gap-2">
                  <span className="w-20 shrink-0 text-muted-foreground">{fieldOf(k)?.label || k}</span>
                  <span className="text-destructive line-through">{draft[k] || '（空）'}</span>
                  <span className="text-muted-foreground">→ 现在是</span>
                  <span className="font-medium">{conflict ? (toInputValue(conflict, fieldOf(k)!) || '（空）') : '（未知）'}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={() => void doSave(conflict.rev ?? null)}
                disabled={saving}
                className="rounded-lg bg-primary px-3 py-1.5 text-[13px] font-medium text-primary-foreground disabled:opacity-40"
              >
                用我的值覆盖
              </button>
              <button
                onClick={() => { idemRef.current = null; setConflict(null); setErr(''); void onReload(); }}
                className="rounded-lg border border-border px-3 py-1.5 text-[13px] text-muted-foreground hover:border-primary/40"
              >
                放弃我的修改，载入最新值
              </button>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-border bg-card p-5">
          {(() => {
            const nameField = fields.find((f) => f.primary && f.writable);
            if (!nameField) return <h2 className="truncate text-lg font-semibold">{String(item.name || item.id)}</h2>;
            return (
              <input
                id={`f-${nameField.key}`}
                value={draft[nameField.key] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [nameField.key]: e.target.value }))}
                className="w-full border-b border-transparent bg-transparent text-lg font-semibold outline-none transition-colors focus:border-primary/50"
              />
            );
          })()}
          <div className="mt-4 grid grid-cols-2 gap-4 border-t border-border pt-4 text-[13px] sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
            {fields.filter((f) => !f.primary).map((f) => (
              <div key={f.key} className={f.writable ? 'sm:col-span-1' : ''}>
                <label className="text-muted-foreground" htmlFor={`f-${f.key}`}>
                  {f.label}{f.writable && <span className="ml-1 text-[12px] text-primary">可改</span>}
                </label>
                {f.writable ? (
                  <FieldInput
                    id={`f-${f.key}`}
                    field={f}
                    stages={stages}
                    value={draft[f.key] ?? ''}
                    onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                  />
                ) : (
                  <div className="mt-0.5 font-medium tabular-nums">{display(item, f)}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 429 冷却的小图标（不额外引依赖） */
function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" strokeLinecap="round" />
    </svg>
  );
}

function FieldInput({ id, field, stages, value, onChange }: {
  id: string; field: Field; stages: Stage[]; value: string; onChange: (v: string) => void;
}) {
  const base = 'mt-1 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px] outline-none focus:ring-2 focus:ring-primary/30';
  if (field.type === 'stage') {
    return (
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={base}>
        {stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
      </select>
    );
  }
  if (field.type === 'money' || field.type === 'percent') {
    return <input id={id} type="number" min={0} value={value} onChange={(e) => onChange(e.target.value)} className={base} />;
  }
  if (field.type === 'date') {
    return <input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} className={base} />;
  }
  return <input id={id} type="text" value={value} onChange={(e) => onChange(e.target.value)} className={base} />;
}

function FunnelView({ data }: { data: FactoryData }) {
  const rows = data.funnel || [];
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="h-full overflow-auto px-4 pb-4 pt-5 md:px-6">
      <div className="w-full space-y-4">
        {/* 页面顶部 h1 已显示「销售漏斗 + 业务真源 Odoo」，此处不再重复标题；
            仅当聚合被截断时保留边界提示，避免用户误以为数据不全。 */}
        <div className="space-y-2 rounded-xl border border-border bg-card p-5">
          {data.meta?.funnelPartial && (
            <p className="text-[12px] text-muted-foreground">超过 200 条，漏斗按前 200 条聚合</p>
          )}
          {rows.map((r) => (
            <div key={r.key} className="grid grid-cols-[80px_1fr_120px] items-center gap-3 text-[13px]">
              <span className="text-muted-foreground">{r.label}</span>
              <div className="h-6 overflow-hidden rounded bg-muted/60">
                <div className="h-full rounded bg-primary/70" style={{ width: `${Math.max(4, (r.count / max) * 100)}%` }} />
              </div>
              <span className="text-right tabular-nums">{r.count} 条 · {money(r.amount)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ── 供轻量业务页（docs/101 · /biz/:appKey）复用的纯渲染层 ──────────────
 * 这些函数只依赖入参、不碰 AppShell 状态，BusinessPage 直接复用，
 * 避免复制数百行业务视图代码。BusinessPage 自身是独立页、不套外壳、
 * 不渲染智能层；这里导出的仅是「业务层」的列表/漏斗/详情视图。
 */
export type {
  Field, Stage, Item, Meta, FactoryData, WriteResult, ViewDef, Recipe, SaveFn, FailKind,
};
export { newIdemKey, failKind, retryableOf, display, ListView, FunnelView, DetailView };
