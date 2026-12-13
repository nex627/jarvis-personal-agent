// 待办中心 — AI 工作台中统一归集全系统事项的任务视图（菜单名与页面标题统一叫「待办中心」）。
// 四个子板块：
//   1. 我的待办工作（数字员工派发 / 项目待执行 / 客户跟进）
//   2. 待审批中心（项目/方案/资料审批，支持通过/驳回/备注）
//   3. 系统公告通知（业务通知/客户动态/逾期预警/系统公告）
//   4. 智能排序规则说明（紧急置顶 → 高价值客户优先 → 逾期标红）
// 权限：人人可建待办/派活给同事/勾自己的待办；「我派出的」跟踪派活完成情况；
//       admin 另有全员视图。

import { useEffect, useMemo, useRef, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { PageShell } from '../components/layout/PageShell';
import { NeoModuleNav, NeoMetricStrip } from '../components/common/NeoModuleNav';
import { EmptyState } from '@/components/common/EmptyState';
import { toast } from 'sonner';
import {
  CheckSquare,
  ClipboardCheck,
  Megaphone,
  ListFilter,
  Plus,
  Trash2,
  Check,
  X,
  Clock,
  AlertTriangle,
  Loader2,
  Sparkles,
  UserPlus,
  FolderKanban,
  Search,
  Target,
} from 'lucide-react';
import {
  useBusinessStore,
  type BizTodo,
  type TodoKind,
} from '../stores/business';
import { useAuthStore } from '../stores/auth';
import {
  fetchDashboard,
  type FinanceDashboardData,
} from '../components/finance/finance-data';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

type Panel = TodoKind | 'rules';

const PANELS: {
  key: Panel;
  label: string;
  icon: typeof CheckSquare;
  desc: string;
}[] = [
  {
    key: 'work',
    label: '我的待办',
    icon: CheckSquare,
    desc: '数字员工派发任务、项目待执行、客户跟进待办',
  },
  {
    key: 'approval',
    label: '待审批中心',
    icon: ClipboardCheck,
    desc: '项目审批、方案审批、资料审批',
  },
  {
    key: 'notice',
    label: '公告通知',
    icon: Megaphone,
    desc: '业务通知、客户动态、逾期预警、系统公告',
  },
  {
    key: 'rules',
    label: '排序规则',
    icon: ListFilter,
    desc: '智能排序规则说明',
  },
];

/** 经典版空态文案：按子板块给出「这里将来会出现什么」，而不是一句干瘪的“暂无”。 */
const PANEL_EMPTY: Record<
  string,
  { icon: typeof CheckSquare; title: string; description: string }
> = {
  work: {
    icon: CheckSquare,
    title: '当前没有待办事项',
    description:
      '数字员工派发的任务、项目里待执行的事项、客户跟进提醒，都会自动汇总到这里。',
  },
  approval: {
    icon: ClipboardCheck,
    title: '没有待审批的事项',
    description:
      '项目、方案与资料的审批请求会集中在这里，通过或驳回后自动移出列表。',
  },
  notice: {
    icon: Megaphone,
    title: '暂无公告通知',
    description:
      '业务通知、客户动态、逾期预警与系统公告会在这里提醒您，处理完可标记已读。',
  },
};

const PRIORITY_BADGE: Record<string, string> = {
  urgent: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
  high: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  normal: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  low: 'bg-muted text-muted-foreground',
};

const PRIORITY_LABEL: Record<string, string> = {
  urgent: '紧急',
  high: '高优',
  normal: '常规',
  low: '低优',
};

const SOURCE_LABEL: Record<string, string> = {
  agent: '数字员工',
  project: '项目',
  crm: '客户',
  proposal: '方案',
  system: '系统',
  erp: 'ERP',
};

// 本地日期 YYYY-MM-DD。不能用 toISOString()——那是 UTC，东八区凌晨会算成昨天。
const todayStr = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function TodoCenterPage() {
  const { uiStyle } = useUiStyle();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const meId = useAuthStore((s) => s.user?.id || '');
  const {
    todos,
    todosLoading,
    overdueTodoIds,
    todoScope,
    colleagues,
    projects,
    loadTodos,
    loadClosedTodos,
    loadColleagues,
    loadProjects,
    createTodo,
    updateTodo,
    approveTodo,
    deleteTodo,
  } = useBusinessStore();

  const [panel, setPanel] = useState<Panel>('work');
  const [statusFilter, setStatusFilter] = useState('open');
  /**
   * 经典版的「未办 / 已办」——决定去后端拉哪一份数据。
   * 与上面 statusFilter 的区别（别合并成一个）：statusFilter 是 **Neo** 那套站内过滤，
   * 只筛已经把数据拉下来的那份；view 是数据源开关。经典版只写 view，Neo 只写 statusFilter。
   */
  const [view, setView] = useState<'open' | 'closed'>('open');
  const [keyword, setKeyword] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [approveTarget, setApproveTarget] = useState<BizTodo | null>(null);
  const [approveRemark, setApproveRemark] = useState('');
  const [form, setForm] = useState({
    kind: 'work' as TodoKind,
    title: '',
    detail: '',
    priority: 'normal' as BizTodo['priority'],
    due_at: '',
    customer_value: '',
    assign_to: '',
    ref_id: '',
  });

  // 数据源：经典版看 view（未办 → open；已办 → done/approved/rejected 合并）；
  // Neo 版维持原样——永远只拉这一份 open，它的状态下拉是站内过滤，不发新请求。
  const closedView = uiStyle !== 'neo' && view === 'closed';
  useEffect(() => {
    if (closedView) void loadClosedTodos({});
    else void loadTodos({});
  }, [closedView, loadTodos, loadClosedTodos]);

  useEffect(() => {
    if (createOpen && colleagues.length === 0) void loadColleagues();
  }, [createOpen, colleagues.length, loadColleagues]);

  // 关联项目下拉：首次打开弹窗时拉取（管理员=全部项目，普通用户=自己的）
  useEffect(() => {
    if (createOpen && projects.length === 0) void loadProjects();
  }, [createOpen, projects.length, loadProjects]);

  const switchScope = (scope: 'mine' | 'created' | 'all') => {
    if (closedView) void loadClosedTodos({ scope });
    else void loadTodos({ scope });
  };

  // 列表数据来源：GET /api/business/todos 默认只回 open（后端 status 缺省值），
  // 所以这里的「状态」是站点内筛选：经典版没有状态控件（恒为 open），关键字两边都过滤。
  const panelTodos = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return todos.filter(
      (t) =>
        t.kind === panel &&
        (uiStyle !== 'neo' ||
          statusFilter === 'all' ||
          (statusFilter === 'open'
            ? t.status === 'open'
            : t.status !== 'open')) &&
        (!kw ||
          `${t.title} ${t.detail || ''}`.toLowerCase().includes(kw)),
    );
  }, [todos, panel, uiStyle, statusFilter, keyword]);

  /** 是否处于「筛过」状态——空列表时据此决定是「没有符合条件的」还是「真的一项都没有」 */
  const filtering =
    keyword.trim() !== '' || (uiStyle === 'neo' && statusFilter !== 'open');

  /** 经典版列表里「本次会话内刚勾掉」的条数（后端只回 open，所以只可能是刚勾的） */
  const doneInPanel = panelTodos.filter((t) => t.status !== 'open').length;

  /** 搜索没命中时的说法：neo 有状态下拉可以提，经典版只能提搜索 */
  const emptyFilterCopy =
    uiStyle === 'neo'
      ? {
          description: '换个关键词，或把状态筛选切回「待处理」再试试。',
          action: '清除筛选条件',
        }
      : {
          description: '换个关键词试试；清空搜索就能看到这个板块的全部未办事项。',
          action: '清空搜索',
        };

  const liveCounts = useMemo(() => {
    const c: Record<string, number> = { work: 0, approval: 0, notice: 0 };
    for (const t of todos) {
      if (t.status === 'open') c[t.kind] = (c[t.kind] || 0) + 1;
    }
    return c;
  }, [todos]);

  // 已办视图里列表全是办结项，未办数要留一份——否则切过去板块角标和顶栏摘要一起变 0，
  // 看着像「东西全没了」。所以未办视图每次算完都存一份，已办视图读这份。
  const openCountsRef = useRef(liveCounts);
  if (!closedView) openCountsRef.current = liveCounts;
  const counts = closedView ? openCountsRef.current : liveCounts;

  const isOverdue = (t: BizTodo) => overdueTodoIds.includes(t.id);

  const handleCreate = async () => {
    if (!form.title.trim()) {
      toast.error('请填写待办标题');
      return;
    }
    const created = await createTodo({
      kind: form.kind,
      title: form.title,
      detail: form.detail,
      priority: form.priority,
      customer_value: form.customer_value,
      assign_to: form.assign_to || undefined,
      ref_id: form.ref_id || undefined,
      due_at: form.due_at ? new Date(form.due_at).toISOString() : '',
    });
    if (created) {
      toast.success(form.assign_to ? '已派发给同事' : '待办已创建');
      setCreateOpen(false);
      setForm({
        kind: 'work',
        title: '',
        detail: '',
        priority: 'normal',
        due_at: '',
        customer_value: '',
        assign_to: '',
        ref_id: '',
      });
    } else {
      toast.error('创建失败，请稍后再试');
    }
  };

  const handleDone = async (t: BizTodo) => {
    const updated = await updateTodo(t.id, { status: 'done' });
    if (updated) toast.success('已完成');
    else toast.error('操作失败，请稍后再试');
  };

  const handleApprove = async (action: 'approve' | 'reject') => {
    if (!approveTarget) return;
    const updated = await approveTodo(approveTarget.id, action, approveRemark);
    if (updated) {
      toast.success(action === 'approve' ? '已通过审批' : '已驳回');
      setApproveTarget(null);
      setApproveRemark('');
    } else {
      toast.error('审批失败，请稍后再试');
    }
  };

  const handleDelete = async (t: BizTodo) => {
    if (!confirm(`确定删除「${t.title}」？`)) return;
    const ok = await deleteTodo(t.id);
    if (ok) toast.success('已删除');
    else toast.error('删除失败');
  };

  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'todos' : undefined} className="min-h-full bg-background">
      {/* 顶栏 */}
      <PageShell
        title="待办中心"
        subtitle={`开放 ${counts.work ?? 0} 项待办 · ${counts.approval ?? 0} 项待审批 · ${counts.notice ?? 0} 条通知`}
        actions={
          <>
            {/* 视图：与我相关 / 我派出的 / 全员（仅管理员） */}
            <div className="flex overflow-hidden rounded-lg border border-border">
              {(
                [
                  { key: 'mine', label: '我的' },
                  { key: 'created', label: '我派出的' },
                  ...(isAdmin ? [{ key: 'all', label: '全员' }] : []),
                ] as { key: 'mine' | 'created' | 'all'; label: string }[]
              ).map(({ key, label }) => (
                <button
                  key={key}
                  onClick={() => switchScope(key)}
                  className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    todoScope === key
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" />
              新增待办
            </Button>
          </>
        }
        tabs={
          uiStyle === 'neo' ? <div className="nc-todo-summary"><NeoMetricStrip items={[
            // 【docs/145 §4 待办中心对齐】四张 KPI 改原型口径：待处理 / 待审批 / 已逾期 / 今日完成。
            // 全部取真值；0 就显示 0，不照抄原型截图里的「其中 3 条今天到期 / 本周 74%」——
            // 那些是样例数字，本地没有对应数据源。
            { label: '待处理', value: todos.filter(t => t.status === 'open').length, note: '当前范围内未完成', onClick: () => { setPanel('work'); setStatusFilter('open'); } },
            { label: '待审批', value: counts.approval, note: '报价与审批请求', onClick: () => { setPanel('approval'); setStatusFilter('open'); } },
            { label: '已逾期', value: todos.filter(t => t.status === 'open' && overdueTodoIds.includes(t.id)).length, note: '需要优先处理' },
            { label: '今日完成', value: todos.filter(t => t.status === 'done').length, note: doneInPanel > 0 ? `本次操作完成 ${doneInPanel} 项` : '本列表暂无办结记录' },
          ]} /><NeoModuleNav label="待办分类" value={panel} onChange={value => setPanel(value as Panel)} groups={PANELS.map(p => ({ key: p.key, label: p.label, items: [{ key: p.key, label: p.desc }] }))} /></div> : <div className="border-b border-border/70 bg-muted/30 px-4 pt-2 lg:px-6">
            <div className="mx-auto flex max-w-7xl items-end gap-1 overflow-x-auto">
              {PANELS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  onClick={() => setPanel(key)}
                  className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2 text-xs font-medium transition-colors ${
                    panel === key
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="size-3.5" />
                  {label}
                  {key !== 'rules' && counts[key] > 0 && (
                    <span className="rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">
                      {counts[key]}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        }
      >
        <div
          className={
            uiStyle === 'neo' && panel !== 'rules'
              ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]'
              : undefined
          }
        >
        <div data-todo-content>
          {uiStyle === 'neo' && panel !== 'rules' && <div className="nc-list-heading"><div><h2>{PANELS.find(p => p.key === panel)?.label}</h2><p>当前显示 {panelTodos.length} 项 · 保留原有排序与审批权限</p></div><div className="nc-actions"><Input aria-label="搜索待办" placeholder="搜索标题或内容" value={keyword} onChange={e => setKeyword(e.target.value)} /><select aria-label="待办状态" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="open">待处理</option><option value="closed">已处理</option><option value="all">全部状态</option></select></div></div>}

          {/* 经典版列表工具条：未办/已办 + 当前板块几项 + 搜索 */}
          {uiStyle !== 'neo' && panel !== 'rules' && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="flex overflow-hidden rounded-lg border border-border">
                {(
                  [
                    { key: 'open', label: '未办' },
                    { key: 'closed', label: '已办' },
                  ] as { key: 'open' | 'closed'; label: string }[]
                ).map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={view === key}
                    onClick={() => setView(key)}
                    className={`px-2.5 py-1 text-xs font-medium transition-colors ${
                      view === key
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {/* 刚勾掉的那条仍留在列表里（划线变淡，方便发现点错），所以这里
                  报的是「本列表几行」，并把其中已完成的条数点明——否则一旁的
                  「未办数」角标（未办）和这个数对不上，看着像 bug。 */}
              <span className="text-xs text-muted-foreground">
                {PANELS.find((p) => p.key === panel)?.label}
                {closedView
                  ? ` 已办 ${panelTodos.length} 项`
                  : ` 共 ${panelTodos.length} 项`}
                {!closedView && doneInPanel > 0 && `，其中 ${doneInPanel} 项已完成`}
              </span>
              {keyword.trim() !== '' && (
                <button
                  type="button"
                  onClick={() => setKeyword('')}
                  className="text-xs text-primary hover:underline"
                >
                  清空搜索
                </button>
              )}
              <div className="relative ml-auto w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  aria-label="搜索待办"
                  placeholder="搜索标题或内容"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  className="pl-8 text-xs"
                />
              </div>
            </div>
          )}

          {panel === 'rules' ? (
            <RulesPanel />
          ) : todosLoading && todos.length === 0 ? (
            <div className="flex justify-center py-12">
              <Loader2 className="size-5 animate-spin text-primary" />
            </div>
          ) : panelTodos.length === 0 ? (
            uiStyle === 'neo' ? (
              <div className="rounded-xl border border-border bg-card/40 p-8 text-center text-sm text-muted-foreground">
                该板块暂无事项
              </div>
            ) : (
              <div className="rounded-xl border border-[#e8dfcf] bg-[#fffdf8]">
                {filtering ? (
                  <EmptyState
                    variant="classic"
                    icon={ListFilter}
                    title="没有符合条件的待办"
                    description={emptyFilterCopy.description}
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setKeyword('');
                          setStatusFilter('open');
                        }}
                      >
                        {emptyFilterCopy.action}
                      </Button>
                    }
                  />
                ) : closedView ? (
                  // 已办视图空了：这里不该劝人「去新增待办」，那是未办视图的事
                  <EmptyState
                    variant="classic"
                    icon={ClipboardCheck}
                    title="这个板块还没有办结的事项"
                    description="待办勾完成、审批通过或驳回之后，会归档到这里。"
                  />
                ) : (
                  <EmptyState
                    variant="classic"
                    icon={(PANEL_EMPTY[panel] ?? PANEL_EMPTY.work).icon}
                    title={(PANEL_EMPTY[panel] ?? PANEL_EMPTY.work).title}
                    description={
                      (PANEL_EMPTY[panel] ?? PANEL_EMPTY.work).description
                    }
                    action={
                      panel === 'work' ? (
                        <Button size="sm" onClick={() => setCreateOpen(true)}>
                          <Plus className="size-4" />
                          新增待办
                        </Button>
                      ) : undefined
                    }
                  />
                )}
              </div>
            )
          ) : (
            <div className="space-y-2.5">
              {panelTodos.map((t) => {
                const overdue = isOverdue(t) && t.status === 'open';
                const done = t.status !== 'open';
                return (
                  <div
                    key={t.id}
                    data-todo-row
                    className={`rounded-xl border bg-card p-3.5 transition-shadow hover:shadow-sm ${
                      overdue
                        ? 'border-red-300 dark:border-red-900'
                        : 'border-border'
                    } ${done ? 'opacity-60' : ''}`}
                  >
                    <div className="flex flex-wrap items-start gap-2.5">
                      {/* 状态图标 */}
                      <div className="mt-0.5 shrink-0">
                        {t.kind === 'approval' ? (
                          <ClipboardCheck
                            className={`size-4 ${done ? 'text-muted-foreground' : 'text-primary'}`}
                          />
                        ) : t.kind === 'notice' ? (
                          <Megaphone
                            className={`size-4 ${done ? 'text-muted-foreground' : 'text-ring'}`}
                          />
                        ) : (
                          <CheckSquare
                            className={`size-4 ${done ? 'text-muted-foreground' : 'text-primary'}`}
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`text-sm font-medium ${
                              done
                                ? 'text-muted-foreground line-through'
                                : 'text-foreground'
                            }`}
                          >
                            {t.title}
                          </span>
                          <Badge
                            variant="secondary"
                            className={PRIORITY_BADGE[t.priority] || ''}
                          >
                            {PRIORITY_LABEL[t.priority] || t.priority}
                          </Badge>
                          {overdue && (
                            <Badge
                              variant="secondary"
                              className="gap-1 bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"
                            >
                              <AlertTriangle className="size-3" />
                              已逾期
                            </Badge>
                          )}
                          {t.customer_value?.includes('高') && (
                            <Badge
                              variant="outline"
                              className="gap-1 border-amber-400 text-amber-700 dark:text-amber-300"
                            >
                              <Sparkles className="size-3" />
                              高价值客户
                            </Badge>
                          )}
                          {t.source_module === 'project' && t.ref_name ? (
                            <Badge
                              variant="outline"
                              className="gap-1 border-violet-300 text-[10px] font-normal text-violet-700 dark:text-violet-300"
                            >
                              <FolderKanban className="size-3" />
                              {t.ref_name}
                            </Badge>
                          ) : (
                            t.source_module && (
                              <Badge
                                variant="outline"
                                className="text-[10px] font-normal"
                              >
                                {SOURCE_LABEL[t.source_module] ||
                                  t.source_module}
                              </Badge>
                            )
                          )}
                          {/* 派活留痕：谁的活 / 谁派的（只在与本人相关的视角展示） */}
                          {t.owner_name && t.owner_user_id !== meId && (
                            <Badge
                              variant="outline"
                              className="gap-1 text-[10px] font-normal"
                            >
                              <UserPlus className="size-3" />
                              {t.owner_name}的活
                            </Badge>
                          )}
                          {t.creator_name && t.created_by !== meId && (
                            <Badge
                              variant="outline"
                              className="text-[10px] font-normal"
                            >
                              来自 {t.creator_name}
                            </Badge>
                          )}
                          {t.status === 'approved' && (
                            <Badge
                              variant="secondary"
                              className="bg-emerald-100 text-emerald-700"
                            >
                              已通过
                            </Badge>
                          )}
                          {t.status === 'rejected' && (
                            <Badge
                              variant="secondary"
                              className="bg-muted text-muted-foreground"
                            >
                              已驳回
                            </Badge>
                          )}
                        </div>
                        {t.detail && (
                          <p className="mt-1 text-xs leading-5 text-muted-foreground">
                            {t.detail}
                          </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                          {t.due_at && (
                            <span
                              className={
                                overdue ? 'font-medium text-red-600' : ''
                              }
                            >
                              <Clock className="mr-1 inline size-3" />
                              截止 {(t.due_at || '').slice(0, 10)}
                            </span>
                          )}
                          {t.customer_value && <span>{t.customer_value}</span>}
                          {t.remark && (
                            <span className="italic">备注：{t.remark}</span>
                          )}
                        </div>
                      </div>
                      {/* 操作区：执行人/派发人可操作（后端按 owner/created_by/admin 校验） */}
                      {t.status === 'open' && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          {t.kind === 'approval' ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300"
                                onClick={() => {
                                  setApproveTarget(t);
                                  setApproveRemark('');
                                }}
                              >
                                审批
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7"
                              onClick={() => handleDone(t)}
                            >
                              <Check className="mr-1 size-3" />
                              完成
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-destructive hover:text-destructive"
                            onClick={() => handleDelete(t)}
                            title="删除"
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {/* 【docs/145 §4 待办中心对齐】原型的右栏两张卡（今日节奏 / 风险提醒）。
            原型写死 09:30/14:30/16:00 和「1 笔逾期 2 天」是样例；我们只用真值：
            今日节奏 = 今天到期的待办（没有日程接口），风险提醒 = 逾期待办 + 逾期发票。 */}
        {uiStyle === 'neo' && panel !== 'rules' && (
          <TodoSideCards todos={todos} overdueIds={overdueTodoIds} />
        )}
        </div>
      </PageShell>

      {/* 审批弹窗 */}
      <Dialog
        open={!!approveTarget}
        onOpenChange={(o) => !o && setApproveTarget(null)}
      >
        <DialogContent data-neo-dialog="collaboration" className="max-w-md">
          <DialogHeader>
            <DialogTitle>审批处理</DialogTitle>
          </DialogHeader>
          <p className="text-sm font-medium text-foreground">
            {approveTarget?.title}
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            {approveTarget?.detail}
          </p>
          <div className="space-y-1.5">
            <Label>审批备注（可选）</Label>
            <Textarea
              rows={3}
              value={approveRemark}
              onChange={(e) => setApproveRemark(e.target.value)}
              placeholder="填写审批意见，驳回时建议说明原因"
            />
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button
              variant="outline"
              className="border-red-300 text-red-600 hover:bg-red-50 dark:text-red-300"
              onClick={() => handleApprove('reject')}
            >
              <X className="mr-1 size-3.5" />
              驳回
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700"
              onClick={() => handleApprove('approve')}
            >
              <Check className="mr-1 size-3.5" />
              通过
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 新增待办弹窗 */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent data-neo-dialog="collaboration" className="max-w-md">
          <DialogHeader>
            <DialogTitle>新增待办</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>所属板块</Label>
              <Select
                value={form.kind}
                onValueChange={(v) => setForm({ ...form, kind: v as TodoKind })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="work">我的待办</SelectItem>
                  <SelectItem value="approval">待审批中心</SelectItem>
                  <SelectItem value="notice">公告通知</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>标题 *</Label>
              <Input
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="待办事项标题"
              />
            </div>
            <div className="space-y-1.5">
              <Label>详情</Label>
              <Textarea
                rows={3}
                value={form.detail}
                onChange={(e) => setForm({ ...form, detail: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>优先级</Label>
                <Select
                  value={form.priority}
                  onValueChange={(v) =>
                    setForm({ ...form, priority: v as BizTodo['priority'] })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="urgent">紧急</SelectItem>
                    <SelectItem value="high">高优</SelectItem>
                    <SelectItem value="normal">常规</SelectItem>
                    <SelectItem value="low">低优</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>截止日期</Label>
                <Input
                  type="date"
                  min={todayStr()}
                  value={form.due_at}
                  onChange={(e) => setForm({ ...form, due_at: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>客户价值标签（可选）</Label>
              <Input
                value={form.customer_value}
                onChange={(e) =>
                  setForm({ ...form, customer_value: e.target.value })
                }
                placeholder="如：高价值客户（预算 50-80万）"
              />
            </div>
            <div className="space-y-1.5">
              <Label>关联项目（选填）</Label>
              <Select
                value={form.ref_id || 'none'}
                onValueChange={(v) =>
                  setForm({ ...form, ref_id: v === 'none' ? '' : v })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不关联</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                      {p.owner_name && p.owner_user_id !== meId
                        ? `（${p.owner_name}）`
                        : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                关联后这条待办会挂到项目下，项目看板与「我派出的」里都能按项目追踪
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>执行人</Label>
              <Select
                value={form.assign_to || 'self'}
                onValueChange={(v) =>
                  setForm({ ...form, assign_to: v === 'self' ? '' : v })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="self">我自己</SelectItem>
                  {colleagues
                    .filter((cu) => cu.id !== meId)
                    .map((cu) => (
                      <SelectItem key={cu.id} value={cu.id}>
                        派给：{cu.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                选同事即派活：待办进对方列表，完成情况在「我派出的」里跟踪
              </p>
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button onClick={handleCreate}>创建</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * 待办中心的右栏两张卡（docs/145 §4，对齐原型 todoPage 的 side-stack）。
 *
 * 原型卡里的「09:30 看经营看板」「1 笔应收已逾期 2 天」是写死的样例文字。
 * 这里只用真值，取不到就写明缺什么 —— 不拿样例冒充业务数据：
 *   - 今日节奏：今天到期的待办（没有日程接口，所以不写具体几点）
 *   - 风险提醒：逾期待办（overdueTodoIds）+ 逾期发票（财务看板 overdue_top）
 */
function TodoSideCards({
  todos,
  overdueIds,
}: {
  todos: BizTodo[];
  overdueIds: string[];
}) {
  const [arOverdue, setArOverdue] = useState<
    FinanceDashboardData['receivable']['overdue_top'] | null
  >(null);

  useEffect(() => {
    let alive = true;
    fetchDashboard()
      .then((d) => {
        if (alive) setArOverdue(d.receivable?.overdue_top ?? []);
      })
      .catch(() => {
        // 财务看板不可达：风险卡只留逾期待办，不把「取不到」显示成 0
        if (alive) setArOverdue(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const today = todayStr();
  const todayItems = todos
    .filter(
      (t) =>
        t.status === 'open' &&
        String(t.due_at || '').slice(0, 10) === today,
    )
    .sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)))
    .slice(0, 3);
  const overdueTodos = todos.filter(
    (t) => t.status === 'open' && overdueIds.includes(t.id),
  );
  const hasArRisk = (arOverdue?.length ?? 0) > 0;
  const hasRisk = overdueTodos.length > 0 || hasArRisk;

  return (
    <div className="space-y-3">
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <Target className="size-4 text-primary" />
          <span className="text-[13px] font-semibold">今日节奏</span>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          按待办截止时间列出今天到期项（未接日程系统）
        </p>
        <div className="mt-3 space-y-3">
          {todayItems.length === 0 ? (
            <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
              今天没有到期的待办
              <br />
              <span className="text-[10px]">有截止时间的待办会自动出现在这里</span>
            </p>
          ) : (
            todayItems.map((t) => (
              <div key={t.id} className="flex gap-2 border-l-2 border-primary/40 pl-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium leading-5">{t.title}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {String(t.due_at || '').slice(11, 16) || '未设具体时间'} ·{' '}
                    {PRIORITY_LABEL[t.priority] || t.priority}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <AlertTriangle className="size-4 text-amber-600" />
          <span className="text-[13px] font-semibold">风险提醒</span>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          逾期待办与逾期应收（取发票未收部分）
        </p>
        <div className="mt-3 space-y-2">
          {!hasRisk ? (
            <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
              {arOverdue === null
                ? '财务看板不可达，仅确认了待办逾期情况'
                : '当前没有逾期项'}
              <br />
              <span className="text-[10px]">
                {overdueTodos.length === 0 ? '逾期待办 0 条' : ''}
                {overdueTodos.length === 0 && arOverdue !== null ? ' · ' : ''}
                {arOverdue === null ? '' : `逾期应收 ${arOverdue.length} 笔`}
              </span>
            </p>
          ) : (
            <>
              {overdueTodos.length > 0 && (
                <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <b>{overdueTodos.length} 条逾期待办</b>
                  {overdueTodos.slice(0, 2).map((t) => (
                    <div key={t.id} className="mt-1 text-[11px]">
                      · {t.title}
                    </div>
                  ))}
                </div>
              )}
              {hasArRisk && (
                <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                  <b>{arOverdue!.length} 笔应收已逾期</b>
                  {arOverdue!.slice(0, 2).map((r) => (
                    <div key={r.invoice_no} className="mt-1 text-[11px]">
                      · {r.invoice_no} · {r.partner} ·{' '}
                      {Number(r.outstanding).toLocaleString()} {r.currency} · 逾期{' '}
                      {r.overdue_days} 天
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

/** 智能排序规则说明面板 */
function RulesPanel() {
  const rules = [
    {
      icon: AlertTriangle,
      title: '① 紧急事项置顶',
      desc: 'priority=urgent 的事项排在最前，红色标签高亮，确保突发要事不被淹没',
    },
    {
      icon: Sparkles,
      title: '② 高价值客户任务优先',
      desc: 'customer_value 含「高价值」标签的任务在同优先级内排序靠前，销售资源向重点客户倾斜',
    },
    {
      icon: Clock,
      title: '③ 逾期标红提醒',
      desc: 'due_at 已过当前时间的事项整卡标红 + 「已逾期」徽标，并在排序中前移',
    },
    {
      icon: CheckSquare,
      title: '④ 截止时间临近优先',
      desc: '其余事项按截止时间升序排列，越临近越靠前',
    },
  ];
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="mb-1 flex items-center gap-2">
          <ListFilter className="size-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">
            智能排序规则
          </span>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          待办事项由数字员工自动归集（客户跟进、项目执行、方案产出），统一按以下规则排序展示。
          逾期预警与客户动态同步推送至公告通知板块。
        </p>
      </div>
      {rules.map((r) => (
        <div
          key={r.title}
          className="flex gap-3 rounded-xl border border-border bg-card p-4"
        >
          <r.icon className="mt-0.5 size-4 shrink-0 text-primary" />
          <div>
            <p className="text-sm font-medium text-foreground">{r.title}</p>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
              {r.desc}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}
