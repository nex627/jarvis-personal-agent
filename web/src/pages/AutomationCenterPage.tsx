// 自动化中心 — 业务自动化视图 + 系统定时任务管理（原 /tasks 独立页）合并的单页。
// 页签：总览 / 模板 / 运行中 / 待确认 / 运行历史 / 定时任务 / 系统规则；
// 「创建自动化」从页头打开：一句话 → 后端结构化草案 → 确认名称/目标/cron →
// 创建并提交审批。审批仅管理员且不能是提交人本人（后端强制）。
// 真实后端（/api/business/automations*）优先；失败展示错误态，只有显式示例模式
// 才展示预览数据。
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useUiStyle } from '../hooks/useUiStyle';
import { exitDemoMode, useDataSource } from '../hooks/useDataSource';
import { PageShell } from '../components/layout/PageShell';
import {
  DataErrorNotice,
  DemoModeNotice,
} from '../components/common/DataStateNotice';
import { NeoModuleNav } from '../components/common/NeoModuleNav';
import { NeoAutomationOverview } from '../components/NeoAutomationOverview';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  ListChecks,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Workflow,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  invokeDigitalEmployee,
  type AgentTaskKind,
} from '../utils/agent-bridge';
import {
  APPROVAL_ITEMS,
  AUTOMATION_RUNS,
  AUTOMATION_TEMPLATES,
  BUSINESS_AUTOMATIONS,
  RUN_BAD_STATUSES,
  RUN_STATUSES,
  SYSTEM_RULES,
  SYSTEM_RULES_REAL,
  createAutomationFromDraft,
  cronFromScheduleHint,
  decideAutomationApproval,
  draftAutomationFromPrompt,
  getAutomationKpis,
  isValidCronExpression,
  loadAutomationBoardFromApi,
  loadRunDetail,
  runAutomationNow,
  setAutomationPaused,
  submitAutomation,
  type ApprovalItem,
  type AutomationRun,
  type AutomationSource,
  type BackendAutomationDraft,
  type BusinessAutomation,
  type RunDetail,
} from '../services/automation-demo';

// 故障态用的空集合（引用稳定，避免 useMemo 抖动）
const EMPTY_RUNS: AutomationRun[] = [];
const EMPTY_APPROVALS: ApprovalItem[] = [];
const EMPTY_AUTOMATIONS: BusinessAutomation[] = [];
import { useAuthStore } from '../stores/auth';

// 定时任务管理（原 /tasks 页）按需加载，保持代码分包
const TasksPage = lazy(() =>
  import('./TasksPage').then((m) => ({ default: m.TasksPage })),
);

// ---------- 状态与样式映射 ----------

const TONE: Record<string, string> = {
  运行中: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已暂停: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  待审批: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  草稿: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  已完成: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  排队中: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  待重试: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已取消: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  已错过: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  已送达: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  业务自动化: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  AI定时任务: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  生效中: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  部分生效: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  规划中: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  高: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  中: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  低: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  成功: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  失败: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  部分成功: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  跳过: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  待确认: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  已批准: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  已驳回: 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400',
  批量外发: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  自动化发布: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  客户归属变更: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  报价发布: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  知识发布: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  设备操作: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-1 text-[10px] font-semibold ${TONE[status] ?? TONE['草稿']}`}
    >
      {status}
    </span>
  );
}

/** 运行/自动化来源：业务自动化（有人审/版本） vs AI 定时任务（调度器直建） */
const sourceLabel = (source?: AutomationSource): string =>
  source === 'task' ? 'AI定时任务' : '业务自动化';

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: typeof Workflow;
  tone: string;
}) {
  return (
    <div className="rounded-xl border border-[#e4dacc] bg-white p-3.5">
      <div className="flex items-center justify-between text-[10px] text-[#8f8373]">
        {label}
        <Icon className={`size-3.5 ${tone}`} />
      </div>
      <strong className="mt-2 block text-2xl leading-none">{value}</strong>
      {hint ? (
        <p className="mt-1.5 text-[10px] text-[#978a7a]">{hint}</p>
      ) : null}
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="px-4 py-10 text-center text-xs text-[#a99b89]">{text}</div>
  );
}

const DEFAULT_CRON = '0 9 * * *';

/** 常用 cron 预设；时区固定 Asia/Shanghai（与后端创建接口一致） */
const CRON_PRESETS = [
  { label: '每天 09:00', value: '0 9 * * *' },
  { label: '工作日 09:30', value: '30 9 * * 1-5' },
  { label: '每小时', value: '0 * * * *' },
  { label: '每周一 09:00', value: '0 9 * * 1' },
] as const;

function TableCard({
  title,
  desc,
  filters,
  children,
}: {
  title: string;
  desc: string;
  filters?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-[#e4dacc] bg-white">
      <div className="flex flex-col gap-3 border-b border-[#ece4d8] p-4 lg:flex-row lg:items-center">
        <div className="mr-auto">
          <h2 className="text-sm font-bold">{title}</h2>
          <p className="mt-1 text-[10px] text-[#8f8373]">{desc}</p>
        </div>
        {filters ? <div className="flex flex-wrap gap-2">{filters}</div> : null}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

// ---------- 页面 ----------

export function AutomationCenterPage() {
  const { uiStyle } = useUiStyle();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();

  // /tasks 旧链接重定向到 /automation?tab=tasks 时直接落在定时任务页签
  const [tab, setTab] = useState(
    searchParams.get('tab') === 'tasks' ? 'tasks' : 'overview',
  );

  // 2026-11-09：用户菜单里的「定时任务」也走 /automation?tab=tasks。
  // 只靠上面的 useState 初始值，在「已经停留在本页」时点菜单不会切页签
  // （组件不重新挂载，且同 URL 导航 searchParams 不变）。
  // 所以按 location.key 监听：每次导航都重跑一次，同 URL 也能生效。
  useEffect(() => {
    if (searchParams.get('tab') === 'tasks') setTab('tasks');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const [detailAutomation, setDetailAutomation] =
    useState<BusinessAutomation | null>(null);
  const [detailApproval, setDetailApproval] = useState<ApprovalItem | null>(
    null,
  );
  const [detailRun, setDetailRun] = useState<AutomationRun | null>(null);
  // 运行详情按需现取（列表只有摘要）：业务自动化带步骤留痕，AI 定时任务只有运行记录
  const [detailRunData, setDetailRunData] = useState<RunDetail | null>(null);
  const [detailRunLoading, setDetailRunLoading] = useState(false);

  const [deciding, setDeciding] = useState(false);
  const [submittingDraft, setSubmittingDraft] = useState(false);
  const [runningNow, setRunningNow] = useState(false);

  // 创建自动化：一句话 → 后端草案 → 用户确认名称/目标/cron → 创建并提交审批
  const [createOpen, setCreateOpen] = useState(false);
  const [createPrompt, setCreatePrompt] = useState('');
  const [createDraft, setCreateDraft] =
    useState<BackendAutomationDraft | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftGoal, setDraftGoal] = useState('');
  const [scheduleMode, setScheduleMode] = useState<'schedule' | 'manual'>(
    'schedule',
  );
  const [cronExpr, setCronExpr] = useState(DEFAULT_CRON);
  const [drafting, setDrafting] = useState(false);
  const [creating, setCreating] = useState(false);

  const [runQuery, setRunQuery] = useState('');
  const [runStatus, setRunStatus] = useState('全部');
  const [autoQuery, setAutoQuery] = useState('');

  // 真实后端数据优先：成功（含"真实但暂无数据"）原地替换示例数组；
  // 接口不可用才回退示例数据，并由徽标如实标注三态。
  const me = useAuthStore((s) => s.user?.id ?? null);
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [dataVersion, setDataVersion] = useState(0);

  // 数据诚信（A 包）：接口失败不再静默回退示例数据。
  // 后端三态 real / real_empty / demo 映射到 hook 的 real / empty / demo：
  //   real_empty → source:'real' + data.empty=true（页面按「已接通但暂无数据」渲染）
  const fetchBoard = useCallback(async () => {
    const result = await loadAutomationBoardFromApi(me);
    const isEmpty = result.source === 'real_empty';
    return {
      source: result.source === 'demo' ? ('demo' as const) : ('real' as const),
      reason: result.reason,
      data: {
        empty: isEmpty,
        warning: result.warning ?? '',
        counts:
          result.source === 'demo'
            ? null
            : {
                automations: result.automationCount ?? 0,
                runs: result.runCount ?? 0,
              },
      },
    };
  }, [me]);

  const {
    state: dataState,
    data: boardMeta,
    error: dataError,
    hasData,
    demoRequested,
    refreshing,
    refresh,
  } = useDataSource(fetchBoard, {
    deps: [me],
    isEmpty: (meta) => meta.empty,
  });

  const dataWarning = boardMeta?.warning ?? '';
  const dataCounts = boardMeta?.counts ?? null;

  useEffect(() => {
    setDataVersion((v) => v + 1);
  }, [dataState]);

  // 写操作（提交审批 / 批准发布 / 驳回 / 暂停恢复）后统一重拉看板
  const reload = async (): Promise<boolean> => refresh();

  /** 审批决议：批准 = approve + 发布到调度器；驳回 = 退回草稿 */
  const decide = async (
    item: ApprovalItem,
    decision: 'approved' | 'rejected',
  ) => {
    if (!item.automationId || deciding) return;
    if (!isAdmin) {
      toast.error('仅管理员可审批自动化发布');
      return;
    }
    if (me && item.requesterId === me) {
      toast.error('审批回避：不能批准或驳回自己提交的申请');
      return;
    }
    setDeciding(true);
    try {
      const res = await decideAutomationApproval(item.automationId, decision);
      if (res.ok) {
        toast.success(
          decision === 'approved'
            ? '已批准并发布到系统调度器'
            : '已驳回，自动化退回草稿',
        );
        setDetailApproval(null);
        await reload();
      } else {
        toast.error(res.error);
      }
    } finally {
      setDeciding(false);
    }
  };

  /** 已有草稿重新提交审批（创建成功但提交失败时也可从这里恢复） */
  const submitDraft = async (item: BusinessAutomation) => {
    if (submittingDraft) return;
    setSubmittingDraft(true);
    try {
      const res = await submitAutomation(item.id);
      if (res.ok) {
        toast.success('已提交审批：需管理员批准后才会发布（不能自批）');
        setDetailAutomation(null);
        await reload();
      } else {
        toast.error(res.error);
      }
    } finally {
      setSubmittingDraft(false);
    }
  };

  const resetCreateDialog = () => {
    setCreatePrompt('');
    setCreateDraft(null);
    setDraftName('');
    setDraftGoal('');
    setScheduleMode('schedule');
    setCronExpr(DEFAULT_CRON);
  };

  const openCreateDialog = (seed = '') => {
    resetCreateDialog();
    if (seed) setCreatePrompt(seed);
    setCreateOpen(true);
  };

  /** 一句话 → 后端结构化草案（确定性模板，不调用模型） */
  const generateDraft = async () => {
    const prompt = createPrompt.trim();
    if (!prompt) {
      toast.error('请先描述希望自动化的目标');
      return;
    }
    if (drafting) return;
    setDrafting(true);
    try {
      const res = await draftAutomationFromPrompt(prompt);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const draft = res.draft;
      const suggestedCron = cronFromScheduleHint(draft.schedule_hint ?? '');
      setCreateDraft(draft);
      setDraftName(draft.name);
      setDraftGoal(draft.goal);
      setScheduleMode(
        draft.trigger_type === 'manual' && !suggestedCron
          ? 'manual'
          : 'schedule',
      );
      setCronExpr(suggestedCron || DEFAULT_CRON);
      toast.info(
        suggestedCron
          ? `已生成草案，并把「${draft.schedule_hint}」换算为 cron：${suggestedCron}`
          : '已生成草案，请确认执行频率',
      );
    } finally {
      setDrafting(false);
    }
  };

  const createFromDraft = async () => {
    if (!createDraft || creating) return;
    const name = draftName.trim();
    const goal = draftGoal.trim();
    if (!name || !goal) {
      toast.error('自动化名称与目标不能为空');
      return;
    }
    const scheduleExpr = scheduleMode === 'schedule' ? cronExpr.trim() : '';
    if (scheduleExpr && !isValidCronExpression(scheduleExpr)) {
      toast.error('cron 表达式必须为 5 段合法表达式，如 0 9 * * 1-5');
      return;
    }
    setCreating(true);
    try {
      const res = await createAutomationFromDraft({
        draft: { ...createDraft, name, goal },
        scheduleExpr,
      });
      if (res.ok) {
        toast.success(
          '已创建并提交审批：需另一名管理员批准后才会发布到调度器（不能自批）',
          { duration: 10000 },
        );
        setCreateOpen(false);
        setTab('approvals');
        await reload();
      } else if (res.automationId) {
        toast.error(
          `${res.error}；已保存为草稿，可在「运行中的自动化」打开后重新提交审批。`,
          { duration: 12000 },
        );
        setCreateOpen(false);
        setTab('running');
        await reload();
      } else {
        toast.error(res.error, { duration: 10000 });
      }
    } finally {
      setCreating(false);
    }
  };

  /** 立即执行：手动触发自动化发布后依赖该入口 */
  const runNow = async (item: BusinessAutomation) => {
    if (runningNow) return;
    setRunningNow(true);
    try {
      const res = await runAutomationNow(item.id);
      if (res.ok) {
        toast.success('已请求调度器立即执行，稍后可在运行历史查看结果');
      } else {
        toast.error(res.error);
      }
    } finally {
      setRunningNow(false);
    }
  };

  /** 暂停 / 恢复已发布的自动化 */
  const togglePause = async (item: BusinessAutomation, paused: boolean) => {
    if (deciding) return;
    setDeciding(true);
    try {
      const res = await setAutomationPaused(item.id, paused);
      if (res.ok) {
        toast.success(paused ? '已暂停调度' : '已恢复调度');
        await reload();
        // splice 后数组元素引用已更新，重新解析详情避免展示旧状态
        setDetailAutomation(
          boardAutomations.find((a) => a.id === item.id) ?? null,
        );
      } else {
        toast.error(res.error);
      }
    } finally {
      setDeciding(false);
    }
  };

  /** 打开运行详情：示例数据直接展示内置步骤，真实数据现取后端详情 */
  const openRun = async (run: AutomationRun) => {
    setDetailRun(run);
    setDetailRunData(null);
    if (!run.source) return; // 示例数据：沿用内置步骤
    setDetailRunLoading(true);
    try {
      const res = await loadRunDetail(run);
      if (res.ok) setDetailRunData(res.detail);
      else toast.error(res.error);
    } finally {
      setDetailRunLoading(false);
    }
  };

  /** 表头描述：如实标注当前数据来源，不再写死「前端预览数据」 */
  const boardDesc = (text: string): string => {
    if (dataState === 'real') return `${text}（真实数据）`;
    if (dataState === 'empty')
      return `${text}（真实接口已接通，暂无数据）`;
    return `${text}（前端预览数据：${dataError || '后端接口不可用'}）`;
  };

  // 故障态：全部列表按空集合渲染，绝不展示示例运行记录
  const boardRuns = hasData ? AUTOMATION_RUNS : EMPTY_RUNS;
  const boardApprovals = hasData ? APPROVAL_ITEMS : EMPTY_APPROVALS;
  const boardAutomations = hasData ? BUSINESS_AUTOMATIONS : EMPTY_AUTOMATIONS;

  const kpis = useMemo(() => (hasData ? getAutomationKpis() : null), [
    dataVersion,
    hasData,
  ]);
  // 与 KPI 同口径：近 KPI_WINDOW_DAYS 天内的失败/取消/错过（示例数据无时间戳，始终纳入）
  /** KPI 视图：故障态一律「—」（0 会被误读为真实为零） */
  const dash = '—';
  const kpiView = kpis ?? {
    running: dash,
    runningBusiness: dash,
    runningTask: dash,
    executedToday: dash,
    pendingApprovals: dash,
    windowDays: 7,
    failedRecent: dash,
    paused: dash,
    hasWindowData: false,
    avgSuccessRate: dash,
    settledRuns: dash,
  };

  const failedRuns = useMemo(() => {
    if (!kpis) return [];
    const windowStart = Date.now() - kpis.windowDays * 24 * 3600 * 1000;
    return boardRuns.filter(
      (run) =>
        RUN_BAD_STATUSES.includes(run.status) &&
        (!run.startedAtIso || Date.parse(run.startedAtIso) >= windowStart),
    );
  }, [dataVersion, kpis, boardRuns]);
  const pendingApprovals = useMemo(
    () => boardApprovals.filter((item) => item.state === '待确认'),
    [dataVersion, boardApprovals],
  );
  const recentRuns = useMemo(
    () => boardRuns.slice(0, 6),
    [dataVersion, boardRuns],
  );

  const automations = useMemo(() => {
    const keyword = autoQuery.trim().toLowerCase();
    if (!keyword) return boardAutomations;
    return boardAutomations.filter((item) =>
      [item.code, item.name, item.owner, item.goal]
        .join(' ')
        .toLowerCase()
        .includes(keyword),
    );
  }, [autoQuery, dataVersion, boardAutomations]);

  const runs = useMemo(() => {
    const keyword = runQuery.trim().toLowerCase();
    return boardRuns.filter(
      (run) =>
        (runStatus === '全部' || run.status === runStatus) &&
        (!keyword ||
          [run.id, run.automationCode, run.automationName, run.objectSummary]
            .join(' ')
            .toLowerCase()
            .includes(keyword)),
    );
  }, [runQuery, runStatus, dataVersion, boardRuns]);

  /** 唤起数字员工：只生成方案/草稿，不执行业务动作 */
  const runAi = async (kind: AgentTaskKind, label: string, context: string) => {
    const ok = await invokeDigitalEmployee(kind, context, {
      title: label,
      subtitle: '自动化中心派发',
    });
    if (ok) {
      toast.success(`已交给数字员工生成${label}，请到 AI 工作台查看`);
      navigate('/chat');
    } else {
      toast.error('未找到可用工作台，请先在 AI 工作台创建会话');
    }
  };

  /** 只有真实/真实空数据（后端可达）才允许写操作；示例态不偷偷写真实库。 */
  const backendWritable = dataState === 'real' || dataState === 'empty';
  const approvalRequesterIsMe =
    !!me && detailApproval?.requesterId === me;
  const canDecideApproval =
    dataState === 'real' &&
    !!detailApproval?.automationId &&
    isAdmin &&
    !approvalRequesterIsMe;
  const approvalBlockedReason =
    dataState === 'demo'
      ? '示例数据不可审批'
      : dataState !== 'real'
        ? '后端数据不可用，暂不能审批'
        : !detailApproval?.automationId
          ? '该事项暂无后端审批通道'
          : !isAdmin
            ? '仅管理员可审批自动化发布'
            : approvalRequesterIsMe
              ? '审批回避：不能批准或驳回自己提交的申请'
              : '';

  const automationAiContext = (item: BusinessAutomation) =>
    [
      `自动化编号：${item.code} ${item.name}`,
      `业务目标：${item.goal}`,
      `状态：${item.status}；触发：${item.triggerType} ${item.triggerRule}（${item.timezone}）`,
      `对象：${item.objects.join('、')}；数据来源：${item.dataSources.join('、')}`,
      `步骤：${item.steps.map((step) => `${step.name}[${step.tool}]${step.needsApproval ? '（需人工确认）' : ''}`).join(' → ')}`,
      `停止条件：${item.stopCondition}`,
      item.riskActions.length ? `风险动作：${item.riskActions.join('、')}` : '',
      item.dailyLimit ? `限额：${item.dailyLimit}` : '',
    ]
      .filter(Boolean)
      .join('\n');

  return (
    <div data-neo-page="AutomationCenterPage" data-neo-phase2={uiStyle === 'neo' ? 'automation' : undefined} className="min-h-full bg-[#f7f4ee] text-[#2d2923]">
      {/* 数据源徽标三态（A 包）整体作为 PageShell 的 badge 传入 */}
      <PageShell
        title="自动化"
        subtitle="人审队列 · 运行历史 · 定时任务 · 系统规则"
        badge={
          <>
          {dataState === 'real' ? (
            <span
              className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700"
              title={
                dataWarning ||
                '运行数据来自 /api/tasks（调度器），定义与审批来自 /api/business/automations'
              }
            >
              已接入真实后端数据
              {dataCounts
                ? ` · ${dataCounts.automations} 个自动化 / ${dataCounts.runs} 次运行`
                : ''}
            </span>
          ) : dataState === 'empty' ? (
            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[10px] font-semibold text-amber-700">
              已接入真实后端数据 · 暂无自动化
            </span>
          ) : dataState === 'demo' ? (
            <span
              className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[10px] font-semibold text-amber-700"
              title="显式示例模式（?demo=1 或 localStorage demo-mode=1）"
            >
              示例数据
            </span>
          ) : (
            <span
              className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[10px] font-semibold text-rose-700"
              title={dataError || undefined}
            >
              数据不可用
            </span>
          )}
          {dataState !== 'demo' && dataState !== 'error' && dataWarning ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[10px] font-semibold text-amber-700"
              title={dataWarning}
            >
              <AlertTriangle className="size-3" />
              部分数据源不可用
            </span>
          ) : null}
          </>
        }
        actions={
          <Button
            size="sm"
            onClick={() => openCreateDialog()}
            disabled={!backendWritable}
            title={
              backendWritable
                ? '一句话生成草案，确认后创建并提交审批'
                : '后端数据不可用或处于示例模式，暂不能创建自动化'
            }
            className="bg-[#966733] text-white hover:bg-[#7f5729]"
          >
            <Plus className="mr-1.5 size-3.5" />
            创建自动化
          </Button>
        }
      />

      {/* DemoModeNotice 保持页头兄弟位置（与 orders 一致），不吸顶 */}
      {dataState === 'demo' && (
        <DemoModeNotice
          onExit={() => {
            exitDemoMode();
            void refresh();
          }}
        />
      )}
      {dataState === 'real' && demoRequested && (
        <DemoModeNotice
          message="示例模式已开启，但后端实时数据可用，已优先展示真实数据"
          onExit={() => {
            exitDemoMode();
            void refresh();
          }}
        />
      )}

      {/* 正文：与 PageShell page-body 同构的 padding 壳（children 模式由本页接管） */}
      <div className="px-4 pt-6 lg:px-6">
      <div className="mx-auto max-w-7xl">
      <main className="space-y-4">
        {dataState === 'error' && (
          <DataErrorNotice
            reason={dataError}
            busy={refreshing}
            onRetry={() => void refresh()}
          />
        )}
        {/* 降级态：/api/tasks 挂了但业务接口还活着时，KPI 会显示 — 而列表为空。
            这里必须给一个可点的「重试」，否则用户只能刷新整页。 */}
        {dataState !== 'error' && dataState !== 'demo' && dataWarning ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-800"
          >
            <AlertTriangle className="size-3.5 shrink-0" />
            <span className="min-w-0 break-words">
              <b>部分数据源不可用</b>，当前数字可能不完整：{dataWarning}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={refreshing}
              onClick={() => void refresh()}
              className="ml-auto h-7 border-amber-300 bg-white text-[11px] text-amber-800 hover:bg-amber-100"
            >
              <RefreshCw className={`mr-1 size-3 ${refreshing ? 'animate-spin' : ''}`} />
              重试
            </Button>
          </div>
        ) : null}
        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          {uiStyle === 'neo' ? <NeoModuleNav label="自动化" value={tab} onChange={setTab} groups={[
            { key:'control',label:'运行控制台',items:[{key:'overview',label:'运行概况'},{key:'running',label:'运行中的自动化'}] },
            { key:'reviews',label:'确认与记录',items:[{key:'approvals',label:'待确认'},{key:'runs',label:'运行历史'}] },
            { key:'build',label:'模板与任务',items:[{key:'templates',label:'自动化模板'},{key:'tasks',label:'定时任务'}] },
            { key:'rules',label:'系统规则',items:[{key:'rules',label:'规则说明'}] },
          ]} /> : <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto rounded-xl bg-[#efe9de] p-1">
            {[
              { key: 'overview', label: '总览' },
              { key: 'templates', label: '自动化模板' },
              { key: 'running', label: '运行中的自动化' },
              { key: 'approvals', label: '待确认' },
              { key: 'runs', label: '运行历史' },
              { key: 'tasks', label: '定时任务' },
              { key: 'rules', label: '系统规则' },
            ].map((item) => (
              <TabsTrigger
                key={item.key}
                value={item.key}
                className="h-8 flex-none whitespace-nowrap rounded-lg px-3 text-xs data-active:bg-white"
              >
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>}

          {/* ---------- 总览 ---------- */}
          <TabsContent value="overview" className="space-y-4">
            {uiStyle === 'neo' && kpis ? <NeoAutomationOverview kpis={kpis} failed={failedRuns} approvals={pendingApprovals} recent={recentRuns} runCount={boardRuns.length} onTab={setTab} onRun={setDetailRun} onApproval={setDetailApproval} /> : <>
            {dataState === 'demo' ? (
              <p className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-800">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  后端接口不可用（{dataError || '未知原因'}
                  ），下方全部为前端预览数据，<b>不代表真实运行情况</b>。
                </span>
              </p>
            ) : dataState === 'empty' ? (
              <p className="flex items-start gap-1.5 rounded-xl border border-[#e4dacc] bg-white p-3 text-[11px] leading-5 text-[#675f54]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[#966733]" />
                <span>
                  接口已接通，但当前可见范围内没有任何自动化与运行记录。可点击右上角
                  <b className="mx-1 text-[#2d2923]">「创建自动化」</b>
                  生成草案并提交审批；也可在
                  <b className="mx-1 text-[#2d2923]">定时任务</b>
                  页创建 AI 定时任务。
                </span>
              </p>
            ) : null}
            <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
              <KpiCard
                label="运行中"
                value={kpiView.running}
                hint={`调度器在跑（业务 ${kpiView.runningBusiness} · AI 定时 ${kpiView.runningTask}）`}
                icon={Play}
                tone="text-emerald-600"
              />
              <KpiCard
                label="今日已执行"
                value={kpiView.executedToday}
                hint={`按本地日期统计 · 来自运行记录`}
                icon={History}
                tone="text-sky-600"
              />
              <KpiCard
                label="待确认"
                value={kpiView.pendingApprovals}
                hint="高风险动作人审队列"
                icon={ListChecks}
                tone="text-amber-600"
              />
              <KpiCard
                label={`失败（近 ${kpiView.windowDays} 天）`}
                value={kpiView.failedRecent}
                hint="失败 / 已取消 / 已错过"
                icon={XCircle}
                tone="text-rose-600"
              />
              <KpiCard
                label="已暂停"
                value={kpiView.paused}
                hint="调度器 paused 任务"
                icon={Pause}
                tone="text-[#966733]"
              />
              <KpiCard
                label="平均成功率"
                value={kpis?.hasWindowData ? `${kpiView.avgSuccessRate}%` : dash}
                hint={
                  kpis?.hasWindowData
                    ? `近 ${kpiView.windowDays} 天已结算 ${kpiView.settledRuns} 次`
                    : `近 ${kpiView.windowDays} 天暂无已结算运行`
                }
                icon={CheckCircle2}
                tone="text-emerald-600"
              />
            </section>

            <section className="grid gap-4 xl:grid-cols-2">
              <div className="min-w-0 rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
                <div className="flex items-center gap-2 text-rose-700">
                  <XCircle className="size-4" />
                  <h2 className="text-sm font-bold">
                    失败运行（近 {kpiView.windowDays} 天 · {failedRuns.length}）
                  </h2>
                </div>
                <div className="mt-3 space-y-2">
                  {failedRuns.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => void openRun(run)}
                      className="w-full rounded-xl bg-white px-3 py-2.5 text-left ring-1 ring-rose-200"
                    >
                      <b className="block truncate text-xs">
                        {run.automationName} · {run.id}
                      </b>
                      <span className="mt-0.5 block truncate text-[10px] text-[#978a7a]">
                        {run.startedAt}
                        {(run.attempt ?? 1) > 1 ? ` · 第 ${run.attempt} 次尝试` : ''}
                        {run.workspaceName ? ` · ${run.workspaceName}` : ''}
                      </span>
                      <span className="mt-1 block text-[10px] text-rose-700/80">
                        {run.failureReason ?? '未记录失败原因（点开查看运行详情）'}
                      </span>
                    </button>
                  ))}
                  {failedRuns.length === 0 ? (
                    <EmptyHint
                      text={`近 ${kpiView.windowDays} 天没有失败运行`}
                    />
                  ) : null}
                </div>
              </div>

              <div className="min-w-0 rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
                <div className="flex items-center gap-2 text-amber-700">
                  <ListChecks className="size-4" />
                  <h2 className="text-sm font-bold">
                    待人审（{pendingApprovals.length}）
                  </h2>
                </div>
                <div className="mt-3 space-y-2">
                  {pendingApprovals.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setDetailApproval(item)}
                      className="w-full rounded-xl bg-white px-3 py-2.5 text-left ring-1 ring-amber-200"
                    >
                      <b className="block truncate text-xs">
                        {item.kind} · {item.title}
                      </b>
                      <span className="mt-0.5 block text-[10px] text-[#978a7a]">
                        {item.applicant} · {item.requestedAt}
                      </span>
                    </button>
                  ))}
                  {pendingApprovals.length === 0 ? (
                    <EmptyHint text="当前没有待确认事项：自动化发布、批量外发等高风险动作会先进入这里" />
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => setTab('approvals')}
                  className="mt-3 text-[11px] font-semibold text-amber-700 underline-offset-2 hover:underline"
                >
                  查看全部待确认 →
                </button>
              </div>
            </section>

            <TableCard
              title="最近运行"
              desc={boardDesc('调度器运行记录，按开始时间倒序；点开可看真实日志与失败原因')}
            >
              <table className="w-full min-w-[860px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr className="[&>th]:whitespace-nowrap">
                    <th className="px-4 py-3 font-medium">运行 ID</th>
                    <th className="px-3 py-3 font-medium">自动化</th>
                    <th className="px-3 py-3 font-medium">来源</th>
                    <th className="px-3 py-3 font-medium">触发</th>
                    <th className="px-3 py-3 font-medium">开始时间</th>
                    <th className="px-3 py-3 font-medium">目标工作区</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {recentRuns.map((run) => (
                    <tr
                      key={run.id}
                      onClick={() => void openRun(run)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3 font-semibold">{run.id}</td>
                      <td className="px-3 py-3">
                        <b className="block font-semibold">
                          {run.automationName}
                        </b>
                        <span className="text-[10px] text-[#958979]">
                          {run.automationCode}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <StatusBadge status={sourceLabel(run.source)} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-[#675f54]">
                        {run.trigger}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {run.startedAt}
                      </td>
                      <td className="max-w-56 px-3 py-3">
                        <span className="block truncate text-[#675f54]">
                          {run.workspaceName || run.objectSummary || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={run.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {recentRuns.length === 0 ? (
                <EmptyHint text="还没有运行记录：自动化发布到调度器后，每次执行都会出现在这里" />
              ) : null}
            </TableCard>
            </>}
          </TabsContent>

          {/* ---------- 自动化模板 ---------- */}
          <TabsContent value="templates" className="space-y-3">
            <p className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11px] leading-5 text-amber-800">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                模板是内置示例，<b>不能一键启用</b>
                。「基于此模板创建」只会预填目标，仍需生成后端草案、确认执行频率与
                cron，并提交管理员审批后才会发布。
                {dataState === 'demo'
                  ? ' 当前为示例模式，卡片上的「已启用」编号仅为示例。'
                  : ''}
              </span>
            </p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {AUTOMATION_TEMPLATES.map((template) => (
                <article
                  key={template.id}
                  className="flex flex-col rounded-2xl border border-[#e4dacc] bg-white p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-bold">{template.name}</h3>
                    <StatusBadge status={template.riskLevel} />
                  </div>
                  <p className="mt-2 flex-1 text-[11px] leading-5 text-[#675f54]">
                    {template.goal}
                  </p>
                  <dl className="mt-3 space-y-1 text-[10px] text-[#978a7a]">
                    <div className="flex gap-1.5">
                      <dt className="shrink-0">频率</dt>
                      <dd className="text-[#675f54]">{template.frequency}</dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt className="shrink-0">对象</dt>
                      <dd className="text-[#675f54]">
                        {template.objects.join('、')}
                      </dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt className="shrink-0">步骤</dt>
                      <dd className="text-[#675f54]">
                        {template.stepsSummary}
                      </dd>
                    </div>
                  </dl>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#ece4d8] pt-3">
                    <span className="text-[10px] text-[#978a7a]">
                      {dataState === 'demo' && template.enabledCode
                        ? `示例编号：${template.enabledCode}`
                        : '示例模板（未启用）'}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!backendWritable}
                      onClick={() =>
                        openCreateDialog(
                          `${template.name}：${template.goal}（期望频率：${template.frequency}）`,
                        )
                      }
                      className="h-7 border-[#ded3c3] text-[11px]"
                    >
                      基于此模板创建
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          </TabsContent>

          {/* ---------- 运行中的自动化 ---------- */}
          <TabsContent value="running">
            <TableCard
              title="在跑的自动化清单"
              desc={boardDesc(
                '调度器事实源（含 AI 定时任务），状态/下次执行/最近结果取自 scheduled_tasks + task_runs',
              )}
              filters={
                <div className="sm:w-64">
                  <Input
                    value={autoQuery}
                    onChange={(event) => setAutoQuery(event.target.value)}
                    placeholder="搜索名称、编号或负责人"
                    className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                  />
                </div>
              }
            >
              <table className="w-full min-w-[980px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr className="[&>th]:whitespace-nowrap">
                    <th className="px-4 py-3 font-medium">自动化</th>
                    <th className="px-3 py-3 font-medium">来源</th>
                    <th className="px-3 py-3 font-medium">触发</th>
                    <th className="px-3 py-3 font-medium">下次执行</th>
                    <th className="px-3 py-3 font-medium">最近结果</th>
                    <th className="px-3 py-3 font-medium">成功率</th>
                    <th className="px-3 py-3 font-medium">负责人</th>
                    <th className="px-3 py-3 font-medium">风险</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {automations.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setDetailAutomation(item)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3">
                        <b className="block font-semibold">{item.name}</b>
                        <span className="text-[10px] text-[#958979]">
                          {item.code} · v{item.version}
                          {item.workspaceName ? ` · ${item.workspaceName}` : ''}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <StatusBadge status={sourceLabel(item.source)} />
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        <span className="block">{item.triggerType}</span>
                        <span className="text-[10px] text-[#958979]">
                          {item.triggerRule}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-[#675f54]">
                        {item.nextRunAt ?? '—'}
                      </td>
                      <td className="px-3 py-3">
                        <StatusBadge status={item.lastResult} />
                        <span className="mt-0.5 block whitespace-nowrap text-[10px] text-[#958979]">
                          {item.lastRunAt ?? '尚未运行'}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-semibold">
                        {item.successRate != null
                          ? `${item.successRate}%`
                          : '—'}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">{item.owner}</td>
                      <td className="px-3 py-3">
                        <StatusBadge status={item.riskLevel} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={item.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {automations.length === 0 ? (
                <EmptyHint
                  text={
                    autoQuery.trim()
                      ? '没有符合条件的自动化'
                      : '当前没有可见的自动化：可点击右上角「创建自动化」生成草案并提交审批，或在「定时任务」页创建 AI 定时任务'
                  }
                />
              ) : null}
            </TableCard>
          </TabsContent>

          {/* ---------- 待确认 ---------- */}
          <TabsContent value="approvals">
            <TableCard
              title="人审队列"
              desc={
                dataState === 'real'
                  ? '自动化发布审批（真实数据 · 可批准/驳回；仅管理员，且不能批准自己提交的申请）'
                  : '人审队列示例数据（批准/驳回需真实后端数据可用）'
              }
            >
              <table className="w-full min-w-[860px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr>
                    <th className="px-4 py-3 font-medium">编号</th>
                    <th className="px-3 py-3 font-medium">类型</th>
                    <th className="px-3 py-3 font-medium">事项</th>
                    <th className="px-3 py-3 font-medium">发起方</th>
                    <th className="px-3 py-3 font-medium">申请时间</th>
                    <th className="px-3 py-3 font-medium">关联对象</th>
                    <th className="px-3 py-3 font-medium">风险</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {boardApprovals.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => setDetailApproval(item)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3 font-semibold">{item.code}</td>
                      <td className="px-3 py-3 text-[#675f54]">{item.kind}</td>
                      <td className="max-w-72 px-3 py-3">
                        <span className="block truncate font-semibold">
                          {item.title}
                        </span>
                        <span className="block truncate text-[10px] text-[#958979]">
                          {item.detail}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {item.applicant}
                        {me && item.requesterId === me ? (
                          <span className="mt-0.5 block text-[10px] text-amber-700">
                            本人提交（不能自批）
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {item.requestedAt}
                      </td>
                      <td className="max-w-40 px-3 py-3">
                        <span className="block truncate text-[#675f54]">
                          {item.objects.join('、')}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <StatusBadge status={item.riskLevel} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={item.state} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {pendingApprovals.length === 0 ? (
                <EmptyHint
                  text={
                    dataState === 'demo'
                      ? '示例数据模式下没有待确认事项'
                      : '当前没有待确认事项：自动化发布、邮件批量外发等高风险动作会先进入人审队列'
                  }
                />
              ) : null}
            </TableCard>
          </TabsContent>

          {/* ---------- 运行历史 ---------- */}
          <TabsContent value="runs">
            <TableCard
              title="运行历史"
              desc={boardDesc(
                '调度器运行记录：耗时、尝试次数、目标工作区与真实失败原因',
              )}
              filters={
                <>
                  <div className="sm:w-64">
                    <Input
                      value={runQuery}
                      onChange={(event) => setRunQuery(event.target.value)}
                      placeholder="搜索运行 ID、自动化或对象"
                      className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                    />
                  </div>
                  <select
                    value={runStatus}
                    onChange={(event) => setRunStatus(event.target.value)}
                    className="h-9 rounded-lg border border-[#ded3c3] bg-[#fcfbf8] px-3 text-xs outline-none"
                    aria-label="筛选运行状态"
                  >
                    {['全部', ...RUN_STATUSES].map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </>
              }
            >
              <table className="w-full min-w-[960px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr className="[&>th]:whitespace-nowrap">
                    <th className="px-4 py-3 font-medium">运行 ID</th>
                    <th className="px-3 py-3 font-medium">自动化</th>
                    <th className="px-3 py-3 font-medium">来源</th>
                    <th className="px-3 py-3 font-medium">触发</th>
                    <th className="px-3 py-3 font-medium">开始时间</th>
                    <th className="px-3 py-3 font-medium">耗时</th>
                    <th className="px-3 py-3 font-medium">目标工作区</th>
                    <th className="px-4 py-3 text-right font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0e9df]">
                  {runs.map((run) => (
                    <tr
                      key={run.id}
                      onClick={() => void openRun(run)}
                      className="cursor-pointer text-xs hover:bg-[#fcfaf6]"
                    >
                      <td className="px-4 py-3 font-semibold">{run.id}</td>
                      <td className="px-3 py-3">
                        <b className="block font-semibold">
                          {run.automationName}
                        </b>
                        <span className="text-[10px] text-[#958979]">
                          {run.automationCode}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <StatusBadge status={sourceLabel(run.source)} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-[#675f54]">
                        {run.trigger}
                      </td>
                      <td className="px-3 py-3 text-[#675f54]">
                        {run.startedAt}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-[#675f54]">
                        {run.durationSec > 0 ? `${run.durationSec}s` : '—'}
                      </td>
                      <td className="max-w-56 px-3 py-3">
                        <span className="block truncate text-[#675f54]">
                          {run.workspaceName || run.objectSummary || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <StatusBadge status={run.status} />
                        {run.failureReason ? (
                          <span className="mt-0.5 block max-w-56 truncate text-[10px] text-rose-700/80">
                            {run.failureReason}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {runs.length === 0 ? (
                <EmptyHint
                  text={
                    runQuery.trim() || runStatus !== '全部'
                      ? '没有符合条件的运行记录'
                      : '还没有运行记录：自动化发布到调度器后，每次执行都会出现在这里'
                  }
                />
              ) : null}
            </TableCard>
          </TabsContent>

          {/* ---------- 定时任务（系统调度底座，原 /tasks 独立页） ---------- */}
          <TabsContent value="tasks">
            <Suspense
              fallback={
                <div className="px-4 py-10 text-center text-xs text-[#a99b89]">
                  定时任务加载中…
                </div>
              }
            >
              <TasksPage />
            </Suspense>
          </TabsContent>

          {/* ---------- 系统规则 ---------- */}
          <TabsContent value="rules" className="space-y-4">
            {uiStyle === 'neo' ? (
              <>
                <p className="text-[11px] text-[#8f8373]">
                  以下为业务自动化将遵守的系统级规则；接入后端后在系统设置中维护，自动化任务显式保存
                  IANA 时区。
                </p>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {SYSTEM_RULES.map((rule) => (
                    <article
                      key={rule.id}
                      className="rounded-2xl border border-[#e4dacc] bg-white p-4"
                    >
                      <div className="flex items-center gap-2">
                        <ShieldIcon />
                        <h3 className="text-xs font-bold">{rule.title}</h3>
                      </div>
                      <b className="mt-2 block text-sm">{rule.value}</b>
                      <p className="mt-1.5 text-[10px] leading-5 text-[#978a7a]">
                        {rule.detail}
                      </p>
                    </article>
                  ))}
                </div>
              </>
            ) : (
              <>
                <p className="text-[11px] text-[#8f8373]">
                  以下规则按<b className="font-semibold text-[#2d2923]">代码实际行为</b>
                  逐条核对，标注生效状态与依据。标「部分生效」「规划中」的条目目前
                  <b className="text-[#2d2923]">不会</b>
                  在运行时强制拦截，请勿据此认为已有兜底。
                </p>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {SYSTEM_RULES_REAL.map((rule) => (
                    <article
                      key={rule.id}
                      className="rounded-2xl border border-[#e4dacc] bg-white p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldIcon />
                          <h3 className="text-xs font-bold">{rule.title}</h3>
                        </div>
                        <StatusBadge status={rule.status} />
                      </div>
                      <b className="mt-2 block text-sm">{rule.value}</b>
                      <p className="mt-1.5 text-[10px] leading-5 text-[#978a7a]">
                        {rule.detail}
                      </p>
                      <p className="mt-2 border-t border-[#ece4d8] pt-2 text-[10px] leading-5 text-[#a99b89]">
                        依据：{rule.evidence}
                      </p>
                    </article>
                  ))}
                </div>
              </>
            )}
          </TabsContent>
        </Tabs>
      </main>
      </div>
      </div>

      {/* ---------- 自动化详情 ---------- */}
      <Dialog
        open={detailAutomation != null}
        onOpenChange={(open) => !open && setDetailAutomation(null)}
      >
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          {detailAutomation ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {detailAutomation.name}
                  <span className="text-xs font-normal text-muted-foreground">
                    {detailAutomation.code} · v{detailAutomation.version}
                  </span>
                  <StatusBadge status={detailAutomation.status} />
                  <StatusBadge status={detailAutomation.riskLevel} />
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <p className="text-xs leading-6 text-muted-foreground">
                  {detailAutomation.goal}
                </p>
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted p-3 text-xs">
                  {[
                    [
                      '触发方式',
                      `${detailAutomation.triggerType} · ${detailAutomation.triggerRule}`,
                    ],
                    ['时区', detailAutomation.timezone],
                    ['负责人', detailAutomation.owner],
                    ['下次执行', detailAutomation.nextRunAt ?? '—'],
                    ['最近运行', detailAutomation.lastRunAt ?? '尚未运行'],
                    ['最近结果', detailAutomation.lastResult],
                    [
                      '成功率',
                      detailAutomation.successRate != null
                        ? `${detailAutomation.successRate}%`
                        : '—',
                    ],
                    ['限额', detailAutomation.dailyLimit ?? '未设置'],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <b className="mt-1 block">{value}</b>
                    </div>
                  ))}
                </div>
                {detailAutomation.pauseReason ? (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-700">
                    暂停原因：{detailAutomation.pauseReason}
                  </p>
                ) : null}
                <div className="text-xs">
                  <h3 className="font-bold">执行步骤</h3>
                  <ol className="mt-2 space-y-1.5">
                    {detailAutomation.steps.map((step, index) => (
                      <li
                        key={step.name}
                        className="flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5"
                      >
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-background text-[10px] font-bold">
                          {index + 1}
                        </span>
                        <span className="flex-1">{step.name}</span>
                        <code className="text-[10px] text-muted-foreground">
                          {step.tool}
                        </code>
                        {step.needsApproval ? (
                          <StatusBadge status="待确认" />
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-muted-foreground">对象</span>
                    <b className="mt-1 block">
                      {detailAutomation.objects.join('、')}
                    </b>
                  </div>
                  <div>
                    <span className="text-muted-foreground">数据来源</span>
                    <b className="mt-1 block">
                      {detailAutomation.dataSources.join('、')}
                    </b>
                  </div>
                  <div className="col-span-2">
                    <span className="text-muted-foreground">停止条件</span>
                    <b className="mt-1 block">
                      {detailAutomation.stopCondition}
                    </b>
                  </div>
                  <div className="col-span-2">
                    <span className="text-muted-foreground">风险动作</span>
                    <b className="mt-1 block">
                      {detailAutomation.riskActions.length
                        ? detailAutomation.riskActions.join('、')
                        : '无高风险动作'}
                    </b>
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const automation = detailAutomation;
                      setDetailAutomation(null);
                      void runAi(
                        'solution-draft',
                        '自动化优化建议',
                        `【自动化优化评估】请基于以下业务自动化的定义与近期运行情况，给出优化建议（步骤精简、风险控制、停止条件、限额等）：\n\n${automationAiContext(automation)}\n\n当前只输出评估建议，不要修改任何配置。`,
                      );
                    }}
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    请数字员工评估优化
                  </Button>
                  {dataState === 'real' &&
                  detailAutomation.source === 'business' &&
                  detailAutomation.status === '运行中' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={runningNow || deciding}
                      title="请求调度器立即执行一次（不影响原定时计划）"
                      onClick={() => void runNow(detailAutomation)}
                    >
                      <Play className="mr-1.5 size-3.5" />
                      {runningNow ? '请求中…' : '立即运行'}
                    </Button>
                  ) : null}
                  {dataState === 'real' &&
                  detailAutomation.source === 'business' &&
                  detailAutomation.status === '草稿' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={submittingDraft}
                      title="提交后进入待审批队列；需管理员批准后发布（不能自批）"
                      onClick={() => void submitDraft(detailAutomation)}
                    >
                      <ListChecks className="mr-1.5 size-3.5" />
                      {submittingDraft ? '提交中…' : '提交审批'}
                    </Button>
                  ) : dataState === 'real' &&
                  detailAutomation.source === 'business' &&
                  (detailAutomation.status === '运行中' ||
                    detailAutomation.status === '已暂停') ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={deciding}
                      onClick={() =>
                        void togglePause(
                          detailAutomation,
                          detailAutomation.status === '运行中',
                        )
                      }
                    >
                      {detailAutomation.status === '运行中' ? (
                        <>
                          <Pause className="mr-1.5 size-3.5" />
                          暂停调度
                        </>
                      ) : (
                        <>
                          <Play className="mr-1.5 size-3.5" />
                          恢复调度
                        </>
                      )}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled
                      title={
                        dataState === 'real' &&
                        detailAutomation.source === 'task'
                          ? 'AI 定时任务请到「定时任务」页暂停/恢复；业务自动化可直接在此操作'
                          : '仅真实数据下已发布（运行中/已暂停）的业务自动化可暂停/恢复'
                      }
                    >
                      暂停 / 恢复
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ---------- 待确认详情 ---------- */}
      <Dialog
        open={detailApproval != null}
        onOpenChange={(open) => !open && setDetailApproval(null)}
      >
        <DialogContent className="max-w-lg">
          {detailApproval ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {detailApproval.code}
                  <StatusBadge status={detailApproval.kind} />
                  <StatusBadge status={detailApproval.riskLevel} />
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 text-sm">
                <b className="block text-sm">{detailApproval.title}</b>
                <p className="text-xs leading-6 text-muted-foreground">
                  {detailApproval.detail}
                </p>
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted p-3 text-xs">
                  {[
                    ['发起方', detailApproval.applicant],
                    ['申请时间', detailApproval.requestedAt],
                    ['关联对象', detailApproval.objects.join('、')],
                    ['关联自动化', detailApproval.relatedAutomationCode ?? '—'],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <b className="mt-1 block">{value}</b>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const approval = detailApproval;
                      setDetailApproval(null);
                      void runAi(
                        'intent-assess',
                        '审核建议',
                        `【人审队列审核建议】请基于以下待确认事项给出审核建议（风险点、建议结论、需补充的信息）：\n\n编号：${approval.code}\n类型：${approval.kind}\n事项：${approval.title}\n详情：${approval.detail}\n发起方：${approval.applicant}\n风险等级：${approval.riskLevel}\n关联对象：${approval.objects.join('、')}\n\n当前只输出审核建议，不要执行批准或驳回。`,
                      );
                    }}
                  >
                    <Sparkles className="mr-1.5 size-3.5" />
                    请数字员工给审核建议
                  </Button>
                  {dataState === 'real' && detailApproval.automationId ? (
                    canDecideApproval ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-emerald-300 text-emerald-700"
                          disabled={deciding}
                          title="批准后立即发布到系统调度器（仅管理员；不能批准自己提交的申请）"
                          onClick={() => void decide(detailApproval, 'approved')}
                        >
                          批准并发布
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-rose-200 text-rose-600"
                          disabled={deciding}
                          title="驳回后自动化退回草稿"
                          onClick={() => void decide(detailApproval, 'rejected')}
                        >
                          驳回
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled
                          title={approvalBlockedReason}
                        >
                          批准并发布
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled
                          title={approvalBlockedReason}
                        >
                          驳回
                        </Button>
                        <span className="basis-full text-right text-[10px] leading-5 text-muted-foreground">
                          {approvalBlockedReason}
                        </span>
                      </>
                    )
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled
                      title={
                        dataState === 'demo'
                          ? '示例数据不可审批；真实用户登录后可查看审批权限'
                          : '该事项暂无后端审批通道'
                      }
                    >
                      批准 / 驳回
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ---------- 运行详情 ---------- */}
      <Dialog
        open={detailRun != null}
        onOpenChange={(open) => !open && setDetailRun(null)}
      >
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          {detailRun ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  {detailRun.automationName}
                  <span className="text-xs font-normal text-muted-foreground">
                    {detailRun.id}
                  </span>
                  <StatusBadge status={detailRun.status} />
                </DialogTitle>
              </DialogHeader>
              <RunDetailBody
                run={detailRun}
                detail={detailRunData}
                loading={detailRunLoading}
              />
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ---------- 创建自动化 ---------- */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open) setCreateOpen(false);
        }}
      >
        <DialogContent className="max-h-[88vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>创建自动化</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <p className="rounded-xl border border-[#e4dacc] bg-[#fcfbf8] p-3 text-[11px] leading-5 text-[#675f54]">
              一句话生成<b>后端结构化草案</b>
              （确定性模板匹配，不调用模型），确认名称、目标与执行频率后创建并提交审批。
              审批通过前不会发布到调度器；批准人不能是提交人本人。
            </p>

            <div>
              <label
                htmlFor="automation-create-prompt"
                className="mb-1.5 block text-xs font-semibold"
              >
                自动化目标
              </label>
              <textarea
                id="automation-create-prompt"
                value={createPrompt}
                onChange={(event) => setCreatePrompt(event.target.value)}
                rows={3}
                placeholder="例如：每天检查逾期应收并生成催收待办"
                className="w-full rounded-xl border border-[#ded3c3] bg-[#fcfbf8] px-3 py-2 text-xs leading-6 outline-none focus:border-[#966733]"
              />
              <div className="mt-2 flex justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={drafting}
                  onClick={() => void generateDraft()}
                  className="border-[#ded3c3] text-xs"
                >
                  <Sparkles className="mr-1.5 size-3.5" />
                  {drafting ? '生成中…' : createDraft ? '重新生成草案' : '生成草案'}
                </Button>
              </div>
            </div>

            {createDraft ? (
              <>
                <div className="rounded-xl border border-[#e4dacc] bg-[#fcfbf8] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b className="text-xs">
                      后端草案 · {createDraft.definition.steps.length} 个步骤
                    </b>
                    <span className="text-[10px] text-[#978a7a]">
                      风险 {createDraft.risk_level || '中'} ·{' '}
                      {createDraft.timezone || 'Asia/Shanghai'}
                    </span>
                  </div>
                  <ol className="mt-2 space-y-1.5">
                    {createDraft.definition.steps.map((step, index) => (
                      <li
                        key={`${step.key}-${index}`}
                        className="flex items-start gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[#efe9de] text-[10px] font-bold">
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <b className="block font-semibold">
                            {step.description || step.key}
                          </b>
                          <code className="text-[10px] text-[#978a7a]">
                            {step.tool}
                          </code>
                        </span>
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-[10px] leading-5 text-[#a99b89]">
                    修改名称/目标不会改变步骤与工具。发布前仍需管理员审批。
                    {createDraft.meta?.note ? ` ${createDraft.meta.note}` : ''}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="automation-create-name"
                    className="mb-1.5 block text-xs font-semibold"
                  >
                    自动化名称
                  </label>
                  <Input
                    id="automation-create-name"
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    maxLength={80}
                    className="h-9 border-[#ded3c3] bg-[#fcfbf8] text-xs"
                  />
                </div>

                <div>
                  <label
                    htmlFor="automation-create-goal"
                    className="mb-1.5 block text-xs font-semibold"
                  >
                    业务目标
                  </label>
                  <textarea
                    id="automation-create-goal"
                    value={draftGoal}
                    onChange={(event) => setDraftGoal(event.target.value)}
                    rows={2}
                    maxLength={2000}
                    className="w-full rounded-xl border border-[#ded3c3] bg-[#fcfbf8] px-3 py-2 text-xs leading-6 outline-none focus:border-[#966733]"
                  />
                </div>

                <div className="space-y-3 rounded-xl border border-[#e4dacc] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b className="text-xs">执行频率</b>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        type="button"
                        variant={
                          scheduleMode === 'schedule' ? 'default' : 'outline'
                        }
                        onClick={() => setScheduleMode('schedule')}
                        className="h-7 text-[11px]"
                      >
                        定时
                      </Button>
                      <Button
                        size="sm"
                        type="button"
                        variant={
                          scheduleMode === 'manual' ? 'default' : 'outline'
                        }
                        onClick={() => setScheduleMode('manual')}
                        className="h-7 text-[11px]"
                      >
                        手动
                      </Button>
                    </div>
                  </div>

                  {scheduleMode === 'schedule' ? (
                    <>
                      <div>
                        <label
                          htmlFor="automation-create-cron"
                          className="mb-1.5 block text-[11px] font-semibold text-[#675f54]"
                        >
                          cron 表达式（5 段 · Asia/Shanghai）
                        </label>
                        <Input
                          id="automation-create-cron"
                          value={cronExpr}
                          onChange={(event) => setCronExpr(event.target.value)}
                          placeholder="0 9 * * 1-5"
                          className="h-9 border-[#ded3c3] bg-[#fcfbf8] font-mono text-xs"
                        />
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {CRON_PRESETS.map((preset) => (
                            <button
                              key={preset.value}
                              type="button"
                              onClick={() => setCronExpr(preset.value)}
                              className={`rounded-full border px-2 py-0.5 text-[10px] ${
                                cronExpr === preset.value
                                  ? 'border-[#966733] bg-[#966733] text-white'
                                  : 'border-[#ded3c3] text-[#675f54] hover:bg-[#f3ede4]'
                              }`}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                        {createDraft.schedule_hint ? (
                          <p className="mt-1.5 text-[10px] leading-5 text-[#978a7a]">
                            后端草案建议「{createDraft.schedule_hint}
                            」。草案只给自然语言频率，必须换算并确认上方 cron。
                          </p>
                        ) : null}
                        {!isValidCronExpression(cronExpr) ? (
                          <p className="mt-1 text-[10px] text-rose-600">
                            cron 必须为 5 段合法表达式，如 0 9 * * 1-5
                          </p>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <p className="text-[10px] leading-5 text-[#978a7a]">
                      手动触发：批准发布后不会自动执行，需在自动化详情点击「立即运行」。
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#ece4d8] pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={creating}
                    onClick={() => setCreateOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    disabled={creating || drafting}
                    onClick={() => void createFromDraft()}
                    className="bg-[#966733] text-white hover:bg-[#7f5729]"
                  >
                    {creating ? '创建中…' : '创建并提交审批'}
                  </Button>
                </div>
              </>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * 运行详情正文。
 * 真实运行：用现取的 `/api/tasks/runs/:runId`（或业务自动化的 step_runs + logs）覆盖列表摘要；
 * AI 定时任务没有步骤级留痕，如实说明并回落到运行日志与失败原因。
 */
function RunDetailBody({
  run: base,
  detail,
  loading,
}: {
  run: AutomationRun;
  detail: RunDetail | null;
  loading: boolean;
}) {
  const run = detail?.run ?? base;
  const steps = detail ? detail.steps : base.steps;
  const logs = detail?.logs ?? [];
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted p-3 text-xs sm:grid-cols-4">
        {(
          [
            ['来源', sourceLabel(run.source)],
            ['触发', run.trigger],
            ['开始时间', run.startedAt],
            ['耗时', run.durationSec > 0 ? `${run.durationSec}s` : '—'],
            ['尝试次数', `第 ${run.attempt ?? 1} 次`],
            ['目标工作区', run.workspaceName || '—'],
          ] as Array<[string, string]>
        ).map(([label, value]) => (
          <div key={label} className="sm:col-span-2">
            <span className="text-muted-foreground">{label}</span>
            <b className="mt-1 block leading-5">{value}</b>
          </div>
        ))}
      </div>

      {run.failureReason ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs leading-5 text-rose-700">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {run.failureReason}
        </p>
      ) : null}
      {run.resultSummary ? (
        <p className="rounded-lg border border-[#e4dacc] bg-[#fcfbf8] p-2.5 text-xs leading-5 text-[#675f54]">
          <b className="text-[#8f8373]">执行结果：</b>
          {run.resultSummary}
        </p>
      ) : null}
      <p className="text-[10px] leading-5 text-[#a99b89]">
        业务对象/上下文：{run.objectSummary || '—'}
      </p>

      <div className="text-xs">
        <h3 className="font-bold">步骤明细</h3>
        {loading ? (
          <p className="mt-2 text-[11px] text-[#a99b89]">正在读取运行详情…</p>
        ) : steps.length > 0 ? (
          <div className="mt-2 space-y-2">
            {steps.map((step, index) => (
              <div
                key={`${step.name}-${index}`}
                className="rounded-xl border border-[#e4dacc] p-3"
              >
                <div className="flex items-center gap-2">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-[10px] font-bold">
                    {index + 1}
                  </span>
                  <b className="flex-1">{step.name}</b>
                  {step.retryCount > 0 ? (
                    <span className="text-[10px] text-amber-600">
                      重试 {step.retryCount} 次
                    </span>
                  ) : null}
                  <StatusBadge status={step.status} />
                </div>
                <div className="mt-2 grid gap-1.5 text-[10px] leading-5 text-[#675f54] sm:grid-cols-2">
                  <span>
                    <b className="text-[#8f8373]">输入：</b>
                    {step.inputSummary}
                  </span>
                  <span>
                    <b className="text-[#8f8373]">输出：</b>
                    {step.outputSummary}
                  </span>
                  {step.objects?.length ? (
                    <span className="sm:col-span-2">
                      <b className="text-[#8f8373]">业务对象：</b>
                      {step.objects.join('、')}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 rounded-xl border border-[#e4dacc] bg-[#fcfbf8] p-3 text-[11px] leading-5 text-[#8f8373]">
            该运行没有步骤级留痕。AI 定时任务由调度器直接执行 Agent，不产生逐步记录，
            请参考下方运行日志与失败原因。
          </p>
        )}
      </div>

      {logs.length > 0 ? (
        <div className="text-xs">
          <h3 className="font-bold">运行日志（{logs.length}）</h3>
          <div className="mt-2 max-h-56 space-y-1.5 overflow-y-auto rounded-xl border border-[#e4dacc] bg-[#fcfbf8] p-3">
            {logs.map((log, index) => (
              <div
                key={`${log.time}-${index}`}
                className="flex gap-2 leading-5"
              >
                <span className="shrink-0 text-[10px] text-[#a99b89]">
                  {log.time}
                </span>
                <span className="text-[#675f54]">
                  {log.status ? (
                    <b className="mr-1 text-[#8f8373]">{log.status}</b>
                  ) : null}
                  {log.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ShieldIcon() {
  return (
    <span className="grid size-6 place-items-center rounded-lg bg-[#efe3d2] text-[#966733]">
      <Workflow className="size-3.5" />
    </span>
  );
}
