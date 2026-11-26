// 待办中心 — 照原型 todoPage（D:\Downloads\业务经营工作台.html 后段 9828 行）对齐。
// 版式：4 张 KPI + 7 档带计数视图标签 + 8 列表格 + 右栏两卡（数据范围 / 询价协作）。
// 真值优先、无模型字段显式占位、原型写死的样例数字一律不照抄。
// 写操作（新建/完成/审批）全部走真接口，失败返回原话，不假装成功。
//
// 视图映射（BizTodo 没有 path/type/read 字段，见 docs/150 §1.3）：
//   我的工作=kind work · 待我审批=kind approval · 通知=kind notice ·
//   我发起的=scope created · 团队待办=scope all(仅 admin/data_scope=all) ·
//   已完成=三态合并 · 全部=mine 全状态。

import { useEffect, useMemo, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { PageShell } from '../components/layout/PageShell';
import { EmptyState } from '@/components/common/EmptyState';
import { toast } from 'sonner';
import {
  CheckSquare,
  ClipboardCheck,
  Megaphone,
  Plus,
  Trash2,
  Check,
  X,
  Shield,
  AlertTriangle,
  Loader2,
  Box,
  UserPlus,
  Search,
} from 'lucide-react';
import {
  useBusinessStore,
  type BizTodo,
  type TodoKind,
  type CrmPoolStats,
} from '../stores/business';
import { useAuthStore } from '../stores/auth';
import { api } from '../api/client';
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

type ViewKey = 'work' | 'approval' | 'notice' | 'sent' | 'team' | 'done' | 'all';

/** 询盘（询价协作卡用），字段与 SourcingCollabPage 一致 */
interface InquiryRow {
  id: string;
  inquiry_no?: string;
  customer_name?: string;
  title?: string;
  items?: string | Array<{ name?: string }>;
  status?: string;
}

const PRIORITY_LABEL: Record<string, string> = {
  urgent: '高',
  high: '高',
  normal: '中',
  low: '低',
};
const PRIORITY_CLASS: Record<string, string> = {
  urgent: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
  high: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
  normal: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  low: 'bg-muted text-muted-foreground',
};
const SOURCE_LABEL: Record<string, string> = {
  agent: '数字员工',
  project: '项目',
  crm: '客户',
  proposal: '方案',
  system: '系统',
  erp: 'ERP',
  // 采购申请（订单确认 → 自动生成，docs/201 §5）
  purchase: '采购',
};
const STATUS_LABEL: Record<string, string> = {
  open: '开放',
  done: '已完成',
  approved: '已通过',
  rejected: '已驳回',
};

const todayStr = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const firstProduct = (items: InquiryRow['items']): string => {
  if (!items) return '';
  try {
    const arr = typeof items === 'string' ? JSON.parse(items) : items;
    return arr?.[0]?.name || '';
  } catch {
    return '';
  }
};

export function TodoCenterPage() {
  const { uiStyle } = useUiStyle();
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'admin';
  const hasGlobal = isAdmin || user?.data_scope === 'all';
  const meId = user?.id || '';
  const {
    todos,
    todosLoading,
    overdueTodoIds,
    colleagues,
    projects,
    crmStats,
    loadTodos,
    loadColleagues,
    loadProjects,
    loadCustomers,
    createTodo,
    updateTodo,
    approveTodo,
    deleteTodo,
  } = useBusinessStore();

  const [view, setView] = useState<ViewKey>('work');
  const [keyword, setKeyword] = useState('');
  // 「我发起的 / 团队待办 / 已完成 / 全部」与前三档数据源不同，另存一份列表
  const [altTodos, setAltTodos] = useState<BizTodo[]>([]);
  const [altLoading, setAltLoading] = useState(false);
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

  const isAltView = view === 'sent' || view === 'team' || view === 'done' || view === 'all';

  // 主数据：前三档走 store（open），已办/全部等走 alt
  useEffect(() => {
    if (!isAltView) void loadTodos({ scope: 'mine' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAltView, loadTodos]);

  useEffect(() => {
    if (!isAltView) return;
    let alive = true;
    setAltLoading(true);
    const load = async () => {
      try {
        let scope: 'mine' | 'created' | 'all' = 'mine';
        let statuses: string[] | null = null;
        if (view === 'sent') scope = 'created';
        if (view === 'team') scope = 'all';
        if (view === 'done') statuses = ['done', 'approved', 'rejected'];
        if (view === 'all') statuses = ['open', 'done', 'approved', 'rejected'];
        if (statuses) {
          const res = await Promise.all(
            statuses.map((status) =>
              api.get<{ todos: BizTodo[] }>(`/api/business/todos?status=${status}&scope=${scope}`),
            ),
          );
          if (alive) setAltTodos(res.flatMap((r) => r.todos));
        } else {
          const res = await api.get<{ todos: BizTodo[] }>(`/api/business/todos?scope=${scope}`);
          if (alive) setAltTodos(res.todos);
        }
      } catch {
        if (alive) setAltTodos([]);
      } finally {
        if (alive) setAltLoading(false);
      }
    };
    void load();
    return () => { alive = false; };
  }, [view, isAltView]);

  useEffect(() => {
    if (createOpen && colleagues.length === 0) void loadColleagues();
  }, [createOpen, colleagues.length, loadColleagues]);
  useEffect(() => {
    if (createOpen && projects.length === 0) void loadProjects();
  }, [createOpen, projects.length, loadProjects]);
  useEffect(() => {
    // 右栏「可见客户数」要真值
    if (crmStats === null) void loadCustomers();
  }, [crmStats, loadCustomers]);

  const source = isAltView ? altTodos : todos;
  const openTodos = useMemo(() => todos.filter((t) => t.status === 'open'), [todos]);

  // 4 KPI 已于 2026-11-26 删除（docs/201 §9）：数字与下方 7 个视图标签重复。

  // 7 视图计数
  const viewCounts = useMemo<Record<ViewKey, number>>(() => ({
    work: openTodos.filter((t) => t.kind === 'work').length,
    approval: openTodos.filter((t) => t.kind === 'approval').length,
    notice: openTodos.filter((t) => t.kind === 'notice').length,
    sent: 0,
    team: 0,
    done: 0,
    all: source.length,
  }), [openTodos, source.length]);
  // alt 视图的计数用已加载的 altTodos 回填（切到该视图时才有值，符合"只显示数据范围内"）
  const displayCount = (k: ViewKey) => {
    if (k === 'done' || k === 'team' || k === 'sent') return isAltView && view === k ? altTodos.length : 0;
    return viewCounts[k];
  };

  const views: Array<{ key: ViewKey; label: string; icon: typeof CheckSquare }> = [
    { key: 'work', label: '我的工作', icon: CheckSquare },
    { key: 'approval', label: '待我审批', icon: ClipboardCheck },
    { key: 'notice', label: '通知', icon: Megaphone },
    { key: 'sent', label: '我发起的', icon: UserPlus },
    ...(hasGlobal ? [{ key: 'team' as ViewKey, label: '团队待办', icon: Shield }] : []),
    { key: 'done', label: '已完成', icon: Check },
    { key: 'all', label: '全部', icon: ClipboardCheck },
  ];

  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return source.filter((t) => {
      if (view === 'work' && t.kind !== 'work') return false;
      if (view === 'approval' && t.kind !== 'approval') return false;
      if (view === 'notice' && t.kind !== 'notice') return false;
      return !kw || `${t.title} ${t.detail || ''}`.toLowerCase().includes(kw);
    });
  }, [source, view, keyword]);

  const isOverdue = (t: BizTodo) => t.status === 'open' && overdueTodoIds.includes(t.id);
  const loading = todosLoading || altLoading;

  const switchView = (v: ViewKey) => {
    setView(v);
    setKeyword('');
  };

  const handleCreate = async () => {
    if (!form.title.trim()) { toast.error('请填写待办标题'); return; }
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
      setForm({ kind: 'work', title: '', detail: '', priority: 'normal', due_at: '', customer_value: '', assign_to: '', ref_id: '' });
      if (!isAltView) void loadTodos({ scope: 'mine' });
    } else toast.error('创建失败，请稍后再试');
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
    } else toast.error('审批失败，请稍后再试');
  };

  const handleDelete = async (t: BizTodo) => {
    if (!confirm(`确定删除「${t.title}」？`)) return;
    const ok = await deleteTodo(t.id);
    if (ok) toast.success('已删除');
    else toast.error('删除失败');
  };

  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'todos' : undefined} className="min-h-full bg-background">
      <PageShell
        title="待办中心"
        actions={<Button size="sm" onClick={() => setCreateOpen(true)}><Plus className="size-4" />新建待办</Button>}
        tabs={
          <div className="space-y-3">
            {/* 2026-11-26 docs/201 §9：删掉原 4 张 KPI（我的工作 / 待我审批 / 未读通知 /
                今日到期）—— 它们的数字就是下面 7 个视图标签上的同一批数字，纯重复，
                还占掉首屏。待办页首屏直接给清单。 */}
            {/* 7 视图标签 */}
            <div data-todo-views className="flex flex-wrap items-center gap-1 border-b border-border">
              {views.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  onClick={() => switchView(key)}
                  className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                    view === key
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="size-3.5" />
                  {label}
                  <span className="rounded-full bg-muted px-1.5 text-[10px]">{displayCount(key)}</span>
                </button>
              ))}
              <span className="ml-auto pb-2 text-[11px] text-muted-foreground">只显示你数据范围内的记录</span>
            </div>
          </div>
        }
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div data-todo-content>
            {/* 搜索条 */}
            <div className="mb-3 flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {views.find((v) => v.key === view)?.label} · {rows.length} 条
              </span>
              <div className="relative ml-auto w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input aria-label="搜索待办" placeholder="搜索事项" value={keyword} onChange={(e) => setKeyword(e.target.value)} className="pl-8 text-xs" />
              </div>
            </div>

            {loading && source.length === 0 ? (
              <div className="flex justify-center py-12"><Loader2 className="size-5 animate-spin text-primary" /></div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border bg-card">
                <table data-todo-table className="w-full min-w-[760px] text-xs">
                  <thead className="bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="w-8 px-2 py-2.5 text-left"></th>
                      <th className="px-3 py-2.5 text-left">事项</th>
                      <th className="px-2 py-2.5 text-left">类型</th>
                      <th className="px-2 py-2.5 text-left">截止</th>
                      <th className="px-2 py-2.5 text-left">优先级</th>
                      <th className="px-2 py-2.5 text-left">负责人</th>
                      <th className="px-2 py-2.5 text-left">状态</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-0">
                          <EmptyState
                            variant={uiStyle === 'neo' ? undefined : 'classic'}
                            icon={ClipboardCheck}
                            title="这个视图暂时没有事项"
                            description="切换标签查看其他待办；通知只标记已读，不会自动完成工作。"
                          />
                        </td>
                      </tr>
                    ) : rows.map((t) => {
                      const overdue = isOverdue(t);
                      const done = t.status !== 'open';
                      const kindLabel = t.kind === 'approval' ? '审批' : t.kind === 'notice' ? '通知' : SOURCE_LABEL[t.source_module || ''] || '待办';
                      return (
                        <tr key={t.id} data-todo-row className={`border-t border-border ${done ? 'opacity-60' : ''}`}>
                          <td className="px-2 py-2.5">
                            {t.kind === 'notice' ? (
                              <Megaphone className="size-3.5 text-muted-foreground" />
                            ) : (
                              <input
                                type="checkbox"
                                aria-label="完成待办"
                                checked={done}
                                disabled={done}
                                onChange={() => void handleDone(t)}
                                className="size-3.5"
                              />
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className={`font-medium ${done ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{t.title}</div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {t.source_module === 'project' && t.ref_name ? t.ref_name : t.detail || t.remark || '—'}
                            </div>
                          </td>
                          <td className="px-2 py-2.5"><Badge variant="outline" className="text-[10px] font-normal">{kindLabel}</Badge></td>
                          <td className={`px-2 py-2.5 ${overdue ? 'font-medium text-red-600' : ''}`}>
                            {t.due_at ? String(t.due_at).slice(0, 10) : '—'}
                            {overdue && <div className="text-[10px] text-red-600">逾期</div>}
                          </td>
                          <td className="px-2 py-2.5"><span className={`rounded px-1.5 py-0.5 text-[10px] ${PRIORITY_CLASS[t.priority] || ''}`}>{PRIORITY_LABEL[t.priority] || '中'}</span></td>
                          <td className="px-2 py-2.5">{t.owner_name || '—'}</td>
                          <td className="px-2 py-2.5">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] ${done ? 'bg-muted text-muted-foreground' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'}`}>
                              {STATUS_LABEL[t.status] || t.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex justify-end gap-1">
                              {t.kind === 'approval' && t.status === 'open' && (
                                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => { setApproveTarget(t); setApproveRemark(''); }}>审批</Button>
                              )}
                              {t.kind === 'work' && t.status === 'open' && (
                                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => void handleDone(t)}>完成</Button>
                              )}
                              {t.status === 'open' && (
                                <Button size="sm" variant="ghost" className="h-6 px-1.5 text-destructive" onClick={() => void handleDelete(t)} title="删除"><Trash2 className="size-3" /></Button>
                              )}
                              {done && <span className="text-[11px] text-muted-foreground">—</span>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="flex items-center justify-between px-3 py-2 text-[11px] text-muted-foreground">
                  <span>{rows.length} 条 · 视图：{views.find((v) => v.key === view)?.label}</span>
                  <span>通知只标记已读，工作项完成后才关闭</span>
                </div>
              </div>
            )}
          </div>

          <TodoSideCards stats={crmStats} hasGlobal={hasGlobal} isAdmin={isAdmin} />
        </div>
      </PageShell>

      {/* 审批弹窗 */}
      <Dialog open={!!approveTarget} onOpenChange={(o) => !o && setApproveTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>审批处理</DialogTitle></DialogHeader>
          <p className="text-sm font-medium">{approveTarget?.title}</p>
          <p className="text-xs leading-5 text-muted-foreground">{approveTarget?.detail}</p>
          <div className="space-y-1.5">
            <Label>审批备注（可选）</Label>
            <Textarea rows={3} value={approveRemark} onChange={(e) => setApproveRemark(e.target.value)} placeholder="填写审批意见，驳回时建议说明原因" />
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" className="border-red-300 text-red-600" onClick={() => void handleApprove('reject')}><X className="mr-1 size-3.5" />驳回</Button>
            <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={() => void handleApprove('approve')}><Check className="mr-1 size-3.5" />通过</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 新增待办弹窗 */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>新建待办</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>类型</Label>
              <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as TodoKind })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="work">跟进（我的工作）</SelectItem>
                  <SelectItem value="approval">审批</SelectItem>
                  <SelectItem value="notice">通知</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label>标题 *</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="待办事项标题" /></div>
            <div className="space-y-1.5"><Label>说明</Label><Textarea rows={2} value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>优先级</Label>
                <Select value={form.priority} onValueChange={(v) => setForm({ ...form, priority: v as BizTodo['priority'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="urgent">高</SelectItem>
                    <SelectItem value="normal">中</SelectItem>
                    <SelectItem value="low">低</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label>截止时间</Label><Input type="date" min={todayStr()} value={form.due_at} onChange={(e) => setForm({ ...form, due_at: e.target.value })} /></div>
            </div>
            <div className="space-y-1.5">
              <Label>负责人</Label>
              <Select value={form.assign_to || 'self'} onValueChange={(v) => setForm({ ...form, assign_to: v === 'self' ? '' : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="self">我自己</SelectItem>
                  {colleagues.filter((cu) => cu.id !== meId).map((cu) => (
                    <SelectItem key={cu.id} value={cu.id}>派给：{cu.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>关联项目（选填）</Label>
              <Select value={form.ref_id || 'none'} onValueChange={(v) => setForm({ ...form, ref_id: v === 'none' ? '' : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不关联</SelectItem>
                  {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">待办按负责人可见；完成后仍保留历史记录。接口暂不落库「联系人/要求交期」等原型字段。</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button onClick={() => void handleCreate()}>创建</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * 右栏两卡（原型 side-stack）：
 *   1. 我的数据范围：当前角色 / 客户范围 / 可见客户 / 采购成本
 *   2. 询价协作：pending 询盘前 4 条 + 全部协作入口
 * 无模型字段显式事实文案，不伪造权限判断、不造跳转死链。
 */
function TodoSideCards({
  stats,
  hasGlobal,
  isAdmin,
}: {
  stats: CrmPoolStats | null;
  hasGlobal: boolean;
  isAdmin: boolean;
}) {
  const [pending, setPending] = useState<InquiryRow[]>([]);
  const [arOverdue, setArOverdue] = useState<FinanceDashboardData['receivable']['overdue_top'] | null>(null);

  useEffect(() => {
    let alive = true;
    api.get<{ inquiries: InquiryRow[] }>('/api/business/inquiries?limit=200')
      .then((d) => {
        if (!alive) return;
        const rows = (d.inquiries || []).filter((i) =>
          ['新建', '已分配', '跟进中'].includes(i.status || ''),
        );
        setPending(rows.slice(0, 4));
      })
      .catch(() => { if (alive) setPending([]); });
    fetchDashboard()
      .then((d) => { if (alive) setArOverdue(d.receivable?.overdue_top ?? []); })
      .catch(() => { if (alive) setArOverdue(null); });
    return () => { alive = false; };
  }, []);

  const visibleCustomers = stats ? stats.publicTotal + stats.privateTotal : null;
  const roleName = isAdmin ? '管理员' : hasGlobal ? '团队可见' : '成员';
  const scopeName = hasGlobal ? '全部客户' : '仅本人相关';

  return (
    <div data-todo-side className="space-y-3">
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <Shield className="size-4 text-primary" />
          <span className="text-[13px] font-semibold">我的数据范围</span>
        </div>
        <div className="mt-3 space-y-2 text-xs">
          <div className="flex justify-between"><span className="text-muted-foreground">当前角色</span><b>{roleName}</b></div>
          <div className="flex justify-between"><span className="text-muted-foreground">客户范围</span><b>{scopeName}</b></div>
          <div className="flex justify-between"><span className="text-muted-foreground">可见客户</span><b>{visibleCustomers === null ? '—' : `${visibleCustomers} 位`}</b></div>
          <div className="flex justify-between"><span className="text-muted-foreground">采购成本</span><b className="text-[11px]">已隔离（未提供可见性开关）</b></div>
          {isAdmin ? (
            <Button size="sm" variant="outline" className="mt-1 w-full" onClick={() => { window.location.href = '/settings?tab=org-permissions'; }}>
              在设置中配置权限
            </Button>
          ) : (
            <p className="mt-1 rounded-lg bg-muted/40 p-2 text-[11px] text-muted-foreground">如需跨团队协作，请联系业务管理员开通临时授权。</p>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <Box className="size-4 text-primary" />
          <span className="text-[13px] font-semibold">询价协作</span>
        </div>
        <div className="mt-3 space-y-2">
          {pending.length ? pending.map((c) => (
            <div key={c.id} className="border-b border-border pb-2 last:border-0">
              <div className="text-xs font-medium">{c.customer_name} · {c.title || firstProduct(c.items) || '—'}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{c.inquiry_no || c.id} · {c.status || '—'}</div>
            </div>
          )) : (
            <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">当前没有进行中的询价协作。</p>
          )}
          <Button size="sm" variant="outline" className="w-full" onClick={() => { window.location.href = '/erp/collabs'; }}>
            全部协作
          </Button>
        </div>
      </section>

      {/* 风险提示：原型待办中心没有此卡，但逾期待办/应收是「不编数」的关键真值，收进右栏底部一行 */}
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <AlertTriangle className="size-4 text-amber-600" />
          <span className="text-[13px] font-semibold">风险提醒</span>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          {arOverdue === null
            ? '财务看板不可达，无法核对逾期应收'
            : arOverdue.length
              ? `${arOverdue.length} 笔应收已逾期（取发票未收部分）`
              : '当前没有逾期应收'}
        </p>
      </section>
    </div>
  );
}
