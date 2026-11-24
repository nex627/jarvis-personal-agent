import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import {
  FolderKanban,
  Search,
  Plus,
  Pencil,
  Trash2,
  ClipboardList,
  FileCheck2,
  Link2,
  CheckSquare,
  Check,
  Clock,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

import {
  useBusinessStore,
  PROJECT_STAGES,
  PROJECT_STATUSES,
  type BizProject,
} from '../stores/business';
import { useAuthStore } from '../stores/auth';
import { useUiStyle } from '../hooks/useUiStyle';
import { PageShell } from '../components/layout/PageShell';
import { invokeDigitalEmployee, projectContext } from '../utils/agent-bridge';
import { EmptyState } from '@/components/common/EmptyState';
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

const STATUS_BADGE: Record<string, string> = {
  进行中: 'bg-sky-100 text-sky-700',
  已交付: 'bg-emerald-100 text-emerald-700',
  已暂停: 'bg-muted text-muted-foreground',
};

/**
 * 原型 bizProjectListPage 的阶段标签（全部项目/启动/计划中/实施中/验收中/已完成）。
 * 我们 PROJECT_STAGES 的措辞与原型不同，这里做映射；「已完成」同时兼容 status=已交付。
 */
const PROJECT_STAGE_FILTERS: ReadonlyArray<readonly [string, string]> = [
  ['all', '全部项目'],
  ['启动准备', '启动'],
  ['方案确认', '计划中'],
  ['实施交付', '实施中'],
  ['验收上线', '验收中'],
  ['已上线', '已完成'],
];
const stageFilterCount = (projects: BizProject[], key: string) =>
  key === 'all'
    ? projects.length
    : key === '已上线'
      ? projects.filter((p) => p.stage === key || p.status === '已交付').length
      : projects.filter((p) => p.stage === key).length;
const stageFilterHit = (p: BizProject, key: string) =>
  key === 'all' ||
  (key === '已上线'
    ? p.stage === key || p.status === '已交付'
    : p.stage === key);

interface ProjectForm {
  name: string;
  customer_id: string;
  stage: string;
  owner_person: string;
  plan_start: string;
  plan_end: string;
  deliverables: string;
  status: string;
  acceptance_milestones: string;
  risk_notes: string;
  task_list: string;
}

const EMPTY_FORM: ProjectForm = {
  name: '',
  customer_id: 'none',
  stage: '启动准备',
  owner_person: '',
  plan_start: '',
  plan_end: '',
  deliverables: '',
  status: '进行中',
  acceptance_milestones: '',
  risk_notes: '',
  task_list: '',
};

export function ProjectsPage() {
  const navigate = useNavigate();
  // 原型 `/projects/new` 是独立整页，我们的新建是列表页的对话框。
  // 从这条 URL 进来直接把对话框打开（只作初值，用户关掉就停在列表）。
  const { pathname } = useLocation();
  const meId = useAuthStore((s) => s.user?.id || '');
  const {
    projects,
    projectsLoading,
    customers,
    proposals,
    projectTodos,
    loadProjects,
    loadCustomers,
    loadProposals,
    loadProjectTodos,
    createProject,
    updateProject,
    deleteProject,
  } = useBusinessStore();

  const { uiStyle } = useUiStyle();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(pathname === '/projects/new');
  const [editing, setEditing] = useState<BizProject | null>(null);
  const [form, setForm] = useState<ProjectForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
  const [expandedTodoId, setExpandedTodoId] = useState<string | null>(null);

  useEffect(() => {
    loadProjects();
    loadCustomers();
    loadProposals();
  }, [loadProjects, loadCustomers, loadProposals]);

  const customerNameById = useMemo(
    () => new Map(customers.map((c) => [c.id, c.name])),
    [customers],
  );

  const filtered = useMemo(() => {
    return projects.filter((p) => {
      if (!stageFilterHit(p, statusFilter)) return false;
      if (!query.trim()) return true;
      const q = query.trim().toLowerCase();
      return (
        p.name.toLowerCase().includes(q) ||
        (p.owner_person || '').toLowerCase().includes(q) ||
        (p.customer_name || '').toLowerCase().includes(q)
      );
    });
  }, [projects, query, statusFilter]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (p: BizProject) => {
    setEditing(p);
    setForm({
      name: p.name,
      customer_id: p.customer_id || 'none',
      stage: p.stage || '启动准备',
      owner_person: p.owner_person || '',
      plan_start: (p.plan_start || '').slice(0, 10),
      plan_end: (p.plan_end || '').slice(0, 10),
      deliverables: p.deliverables || '',
      status: p.status || '进行中',
      acceptance_milestones: p.acceptance_milestones || '',
      risk_notes: p.risk_notes || '',
      task_list: (p.task_list || []).join('\n'),
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error('请填写项目名称');
      return;
    }
    setSaving(true);
    const payload = {
      ...form,
      customer_id: form.customer_id === 'none' ? null : form.customer_id,
      task_list: form.task_list
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const result = editing
      ? await updateProject(editing.id, payload)
      : await createProject(payload);
    setSaving(false);
    if (result) {
      toast.success(editing ? '项目已更新' : '项目已创建');
      setDialogOpen(false);
    } else {
      toast.error('保存失败');
    }
  };

  const handleDelete = async (p: BizProject) => {
    if (!confirm(`确定删除项目「${p.name}」？`)) return;
    const ok = await deleteProject(p.id);
    if (ok) toast.success('项目已删除');
    else toast.error('删除失败');
  };

  const handleAgent = async (
    p: BizProject,
    kind: 'impl-plan' | 'delivery-doc',
  ) => {
    setAgentBusy(true);
    toast.info('正在唤起数字员工…');
    const ok = await invokeDigitalEmployee(
      kind,
      projectContext({
        ...p,
        customer_name:
          p.customer_name || customerNameById.get(p.customer_id || '') || null,
      }),
    );
    setAgentBusy(false);
    if (ok) {
      toast.success('已提交给数字员工，请在工作台查看进度');
      navigate('/chat');
    } else {
      toast.error('唤起失败：未找到可用工作台');
    }
  };

  // 项目关联的方案（通过 proposal.related_project_id 反查）
  const linkedProposals = (projectId: string) =>
    proposals.filter((prop) => prop.related_project_id === projectId);

  // 展开/收起项目待办聚合（首次展开时懒加载）
  const toggleTodos = (p: BizProject) => {
    if (expandedTodoId === p.id) {
      setExpandedTodoId(null);
      return;
    }
    setExpandedTodoId(p.id);
    void loadProjectTodos(p.id);
  };

  const fieldCls = 'space-y-1.5';

  return (
    <div className="min-h-full bg-background">
      <PageShell
        title="项目管理"
        subtitle={`共 ${projects.length} 个项目 · 可关联 CRM 客户与方案库文件 · 支持一键唤起数字员工生成实施计划 / 交付文档`}
        filters={
          <>
            <div className="relative w-56">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索项目/负责人/客户"
                className="h-9 pl-8"
              />
            </div>
            {/* 原型 bizProjectListPage 的阶段标签：全部项目/启动/计划中/实施中/验收中/已完成（docs/145 §2.0 #7） */}
            <div className="inline-flex flex-wrap overflow-hidden rounded-lg border border-border">
              {PROJECT_STAGE_FILTERS.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(key)}
                  className={`px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    statusFilter === key
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                  <span className="ml-1 opacity-60">{stageFilterCount(projects, key)}</span>
                </button>
              ))}
            </div>
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-4" />
              新增项目
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {projectsLoading && projects.length === 0 && (
            <div className="rounded-xl border border-border bg-card/40 p-8 text-center text-sm text-muted-foreground">
              正在加载项目数据…
            </div>
          )}
          {!projectsLoading && filtered.length === 0 && (
            uiStyle === 'neo' ? (
              <div className="rounded-xl border border-border bg-card/40 p-8 text-center text-sm text-muted-foreground">
                暂无项目，点击右上角「新增项目」创建
              </div>
            ) : (
              <div className="rounded-xl border border-[#e8dfcf] bg-[#fffdf8]">
                {projects.length > 0 ? (
                  <EmptyState
                    variant="classic"
                    icon={Search}
                    title="没有匹配的项目"
                    description="换个关键词，或把状态筛选切回「全部状态」再试试。"
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setQuery('');
                          setStatusFilter('all');
                        }}
                      >
                        清除筛选条件
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    variant="classic"
                    icon={FolderKanban}
                    title="还没有项目"
                    description="项目把 CRM 客户、方案库文件与数字员工串成一条交付线；建好之后可以一键唤起数字员工生成实施计划与交付文档。"
                    action={
                      <Button size="sm" onClick={openCreate}>
                        <Plus className="size-4" />
                        新增项目
                      </Button>
                    }
                  />
                )}
              </div>
            )
          )}
          {/* 原型 bizProjectListPage 9 列表格；原卡片信息不裁，收进「工作台」展开行 */}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">项目</th>
                  <th className="px-3 py-2 font-medium">客户 / 订单</th>
                  <th className="px-3 py-2 font-medium">阶段</th>
                  <th className="px-3 py-2 font-medium">健康度</th>
                  <th className="px-3 py-2 font-medium">进度</th>
                  <th className="px-3 py-2 font-medium">计划结束</th>
                  <th className="px-3 py-2 font-medium">负责人</th>
                  <th className="px-3 py-2 font-medium">验收</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
          {filtered.map((p) => {
            const linked = linkedProposals(p.id);
            // 进度用真实待办统计算（done/total）；健康度原型有、我们无字段 → 占位
            const todoTotal = p.todo_total || 0;
            const progress = todoTotal > 0
              ? Math.round(((todoTotal - (p.todo_open || 0)) / todoTotal) * 100)
              : null;
            const expanded = expandedProjectId === p.id;
            return (
              <Fragment key={p.id}>
                <tr className="hover:bg-muted/30">
                  <td className="px-3 py-2 font-medium text-foreground">
                    {p.name}
                    <div className="mt-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                      {p.id}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    {p.customer_name || '—'}
                    <div className="mt-0.5 text-[11px] text-muted-foreground">订单号 —</div>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="whitespace-nowrap">{p.stage}</Badge>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2">
                    {progress == null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                          <div className="h-full rounded-full bg-primary" style={{ width: `${progress}%` }} />
                        </div>
                        <span className="text-[11px] tabular-nums">{progress}%</span>
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                    {p.plan_end ? p.plan_end.slice(0, 10) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{p.owner_person || '—'}</td>
                  <td className="max-w-[180px] truncate px-3 py-2 text-xs text-muted-foreground" title={p.acceptance_milestones || ''}>
                    {p.acceptance_milestones || '—'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-expanded={expanded}
                      onClick={() => setExpandedProjectId(expanded ? null : p.id)}
                    >
                      工作台
                      {expanded ? <ChevronUp className="ml-1 size-3.5" /> : <ChevronDown className="ml-1 size-3.5" />}
                    </Button>
                  </td>
                </tr>
                {expanded && (
                <tr>
                  <td colSpan={9} className="bg-muted/20 p-3">
                    <div className="rounded-xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {p.name}
                      </span>
                      <Badge
                        variant="secondary"
                        className={STATUS_BADGE[p.status] || ''}
                      >
                        {p.status}
                      </Badge>
                      <Badge variant="outline">{p.stage}</Badge>
                      {/* 管理员全量视图：区分项目在谁名下 */}
                      {p.owner_name && p.owner_user_id !== meId && (
                        <Badge
                          variant="outline"
                          className="text-[10px] font-normal text-muted-foreground"
                        >
                          {p.owner_name}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      {p.customer_name && (
                        <span>
                          <Link2 className="mr-1 inline size-3" />
                          {p.customer_name}
                        </span>
                      )}
                      <span>负责人：{p.owner_person || '待定'}</span>
                      {(p.plan_start || p.plan_end) && (
                        <span>
                          周期：{p.plan_start?.slice(0, 10) || '?'} ~{' '}
                          {p.plan_end?.slice(0, 10) || '?'}
                        </span>
                      )}
                    </div>
                    {p.deliverables && (
                      <p className="mt-2 line-clamp-2 text-xs leading-5 text-foreground/80">
                        交付：{p.deliverables}
                      </p>
                    )}
                    {p.acceptance_milestones && (
                      <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                        验收：{p.acceptance_milestones}
                      </p>
                    )}
                    {p.risk_notes && (
                      <p className="mt-1 line-clamp-1 text-xs text-amber-600">
                        ⚠ {p.risk_notes}
                      </p>
                    )}
                    {p.task_list.length > 0 && (
                      <ul className="mt-2 space-y-0.5">
                        {p.task_list.slice(0, 3).map((t, i) => (
                          <li
                            key={i}
                            className="flex items-center gap-1.5 text-xs text-muted-foreground"
                          >
                            <ClipboardList className="size-3 shrink-0" />
                            {t}
                          </li>
                        ))}
                        {p.task_list.length > 3 && (
                          <li className="text-xs text-muted-foreground">
                            … 共 {p.task_list.length} 项任务
                          </li>
                        )}
                      </ul>
                    )}
                    {linked.length > 0 && (
                      <p className="mt-2 text-xs text-primary">
                        关联方案：{linked.map((l) => l.name).join('、')}
                      </p>
                    )}
                    {/* 项目待办聚合：这单派了几项活、完成几项，一眼可见 */}
                    {(p.todo_total || 0) > 0 ? (
                      <>
                        <button
                          onClick={() => toggleTodos(p)}
                          className="mt-2 flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                        >
                          <CheckSquare className="size-3.5" />
                          项目待办 {(p.todo_total || 0) - (p.todo_open || 0)}/
                          {p.todo_total} 已完成
                          {expandedTodoId === p.id ? (
                            <ChevronUp className="size-3.5" />
                          ) : (
                            <ChevronDown className="size-3.5" />
                          )}
                        </button>
                        {expandedTodoId === p.id && (
                          <div className="mt-2 space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-2.5">
                            {(projectTodos[p.id] || []).map((t) => (
                              <div
                                key={t.id}
                                className="flex flex-wrap items-center gap-2 text-xs"
                              >
                                {t.status === 'open' ? (
                                  <Clock className="size-3 shrink-0 text-muted-foreground" />
                                ) : (
                                  <Check className="size-3 shrink-0 text-emerald-600" />
                                )}
                                <span
                                  className={
                                    t.status !== 'open'
                                      ? 'text-muted-foreground line-through'
                                      : 'text-foreground'
                                  }
                                >
                                  {t.title}
                                </span>
                                <span className="text-muted-foreground">
                                  {t.owner_user_id === meId
                                    ? '我'
                                    : t.owner_name || ''}
                                </span>
                                {t.due_at && (
                                  <span
                                    className={
                                      t.overdue
                                        ? 'font-medium text-red-600'
                                        : 'text-muted-foreground'
                                    }
                                  >
                                    截止 {t.due_at.slice(0, 10)}
                                  </span>
                                )}
                              </div>
                            ))}
                            {(projectTodos[p.id] || []).length === 0 && (
                              <p className="text-xs text-muted-foreground">
                                加载中…
                              </p>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground/70">
                        <CheckSquare className="size-3" />
                        尚未拆活派工
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={agentBusy}
                      onClick={() => handleAgent(p, 'impl-plan')}
                    >
                      <ClipboardList className="size-3.5" />
                      实施计划
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={agentBusy}
                      onClick={() => handleAgent(p, 'delivery-doc')}
                    >
                      <FileCheck2 className="size-3.5" />
                      交付文档
                    </Button>
                    {/* 归属人才可改/删；管理员对他人项目只读 */}
                    {p.owner_user_id === meId && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openEdit(p)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          onClick={() => handleDelete(p)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                    </div>
                  </td>
                </tr>
                )}
              </Fragment>
            );
          })}
              </tbody>
            </table>
          </div>
        </div>
      </PageShell>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? '编辑项目' : '新增项目'}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>项目名称 *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如：XX集团供应链数字员工一期"
              />
            </div>
            <div className={fieldCls}>
              <Label>关联客户</Label>
              <Select
                value={form.customer_id}
                onValueChange={(v) => setForm({ ...form, customer_id: v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择客户" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不关联</SelectItem>
                  {customers.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>负责人</Label>
              <Input
                value={form.owner_person}
                onChange={(e) =>
                  setForm({ ...form, owner_person: e.target.value })
                }
              />
            </div>
            <div className={fieldCls}>
              <Label>项目阶段</Label>
              <Select
                value={form.stage}
                onValueChange={(v) => setForm({ ...form, stage: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_STAGES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>项目状态</Label>
              <Select
                value={form.status}
                onValueChange={(v) => setForm({ ...form, status: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={fieldCls}>
              <Label>计划开始</Label>
              <Input
                type="date"
                value={form.plan_start}
                onChange={(e) =>
                  setForm({ ...form, plan_start: e.target.value })
                }
              />
            </div>
            <div className={fieldCls}>
              <Label>计划结束</Label>
              <Input
                type="date"
                value={form.plan_end}
                onChange={(e) => setForm({ ...form, plan_end: e.target.value })}
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>交付内容</Label>
              <Textarea
                rows={2}
                value={form.deliverables}
                onChange={(e) =>
                  setForm({ ...form, deliverables: e.target.value })
                }
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>验收节点</Label>
              <Textarea
                rows={2}
                value={form.acceptance_milestones}
                onChange={(e) =>
                  setForm({ ...form, acceptance_milestones: e.target.value })
                }
                placeholder="M1 环境部署（日期）；M2 试点验收…"
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>风险备注</Label>
              <Textarea
                rows={2}
                value={form.risk_notes}
                onChange={(e) =>
                  setForm({ ...form, risk_notes: e.target.value })
                }
              />
            </div>
            <div className={`${fieldCls} sm:col-span-2`}>
              <Label>任务清单（每行一项，可用「 - 」标注状态）</Label>
              <Textarea
                rows={4}
                value={form.task_list}
                onChange={(e) =>
                  setForm({ ...form, task_list: e.target.value })
                }
                placeholder={'环境部署 - 未开始\n数据接入 - 进行中'}
              />
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
