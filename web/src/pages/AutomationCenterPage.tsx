// 自动化中心 — 定时任务调度的统一视图。
// 页签：自动化 / 运行记录（2026-11-26 docs/201 §12：去掉审批层，3 → 2；
// 原「定时任务」页签的能力并进「自动化」的行操作与回收站抽屉）。
// 创建入口只有一个：页头「定时任务」（一句话 + cron，创建即生效）。
// 2026-11-26 docs/201 §13：原「创建自动化」（一句话 → 后端草案 → 发布）入口已删，
// 原因是草案的兜底步骤硬编码「查客户池 + 建待办」、工具名在系统里不存在、红线还在写过时的审批。
// 真实后端（/api/tasks）优先；失败展示错误态，只有显式示例模式才展示预览数据。
import { useCallback, useEffect, useMemo, useState, Suspense, lazy } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useUiStyle } from '../hooks/useUiStyle';
import { exitDemoMode, useDataSource } from '../hooks/useDataSource';
import { PageShell } from '../components/layout/PageShell';
import {
  DataErrorNotice,
  DemoModeNotice,
} from '../components/common/DataStateNotice';
import {
  AlertTriangle,
  ListChecks,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Workflow,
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
import { Tabs, TabsContent } from '@/components/ui/tabs';
import {
  invokeDigitalEmployee,
  type AgentTaskKind,
} from '../utils/agent-bridge';
import {
  AUTOMATION_RUNS,
  BUSINESS_AUTOMATIONS,
  RUN_STATUSES,
  SYSTEM_RULES_REAL,
  getAutomationKpis,
  loadAutomationBoardFromApi,
  loadRunDetail,
  publishAutomation,
  runAutomationNow,
  setAutomationPaused,
  type AutomationRun,
  type AutomationSource,
  type BusinessAutomation,
  type RunDetail,
} from '../services/automation-demo';

// 故障态用的空集合（引用稳定，避免 useMemo 抖动）
const EMPTY_RUNS: AutomationRun[] = [];
const EMPTY_AUTOMATIONS: BusinessAutomation[] = [];
import { useAuthStore } from '../stores/auth';
import { useTasksStore } from '../stores/tasks';
import { formatInterval } from '../utils/task-utils';

// 2026-11-26 docs/201 §11.2 补：定时任务的「创建表单」不能跟着页签一起下线。
// 审批有硬规则「审批人不能是提交人本人」，而本系统实际只有一个管理员在用，
// 全走审批 = 自己建的任务没人能批 = 永远不执行。这个弹层保留免审批的直建入口。
const CreateTaskForm = lazy(() =>
  import('../components/tasks/CreateTaskForm').then((m) => ({
    default: m.CreateTaskForm,
  })),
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

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="px-4 py-10 text-center text-xs text-[#a99b89]">{text}</div>
  );
}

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

  // 页签真源：**路径**（2026-11-26 docs/201 §15 搬到顶栏）。
  // 顶栏（BusinessSubNav）的 tab 按 pathname 判定，不认 query，所以：
  //   /automation       → 自动化
  //   /automation/runs  → 运行记录
  // 历史演进（都记在这里，免得以后又绕回去）：
  //   §9  7 → 4：运行概况并入 KPI、模板进空态、系统规则下沉页底
  //   §11 4 → 3：定时任务页签并入行操作 + 回收站抽屉
  //   §12 3 → 2：去掉审批层
  //   §15 页内 tab 条 → 顶栏
  const tab = location.pathname === '/automation/runs' ? 'runs' : 'running';
  const setTab = useCallback(
    (next: string) => {
      navigate(next === 'runs' ? '/automation/runs' : '/automation');
    },
    [navigate],
  );

  // 兼容旧深链 `?tab=`（=?tab=runs / ?tab=approvals 等），跳一次到对应路径。
  useEffect(() => {
    const legacy = searchParams.get('tab');
    if (!legacy) return;
    navigate(legacy === 'runs' ? '/automation/runs' : '/automation', {
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  const [detailAutomation, setDetailAutomation] =
    useState<BusinessAutomation | null>(null);
  const [detailRun, setDetailRun] = useState<AutomationRun | null>(null);
  // 运行详情按需现取（列表只有摘要）：业务自动化带步骤留痕，AI 定时任务只有运行记录
  const [detailRunData, setDetailRunData] = useState<RunDetail | null>(null);
  const [detailRunLoading, setDetailRunLoading] = useState(false);

  const [deciding, setDeciding] = useState(false);
  const [publishingDraft, setPublishingDraft] = useState(false);
  const [runningNow, setRunningNow] = useState(false);

  const [runQuery, setRunQuery] = useState('');
  const [runStatus, setRunStatus] = useState('全部');
  const [autoQuery, setAutoQuery] = useState('');

  // 2026-11-26 docs/201 §11：吸收原「定时任务」页签的三样独有能力。
  // 行操作与回收站都落在调度器原始数据（scheduled_tasks）上，与 TasksPage 同一套 store。
  const {
    tasks: scheduledTasks,
    loadTasks,
    createTask,
    runTaskNow,
    updateTaskStatus,
    deleteTask,
    restoreTask,
    purgeTasks,
  } = useTasksStore();
  const [recycleOpen, setRecycleOpen] = useState(false);
  const [taskFormOpen, setTaskFormOpen] = useState(false);
  const [busyTaskIds, setBusyTaskIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const trashedTasks = useMemo(
    () => scheduledTasks.filter((task) => !!task.deleted_at),
    [scheduledTasks],
  );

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

  // 写操作（发布 / 暂停恢复 / 跑一次 / 删任务）后统一重拉看板
  const reload = async (): Promise<boolean> => refresh();

  /** 免审批直建定时任务（保留原 TasksPage 的创建表单，见文件头注释） */
  const handleCreateTaskDirect = async (data: {
    prompt: string;
    scheduleType: 'cron' | 'interval' | 'once';
    scheduleValue: string;
    executionType: 'agent' | 'script';
    executionMode?: 'host' | 'container';
    scriptCommand: string;
    notifyChannels: string[] | null;
    chatJid?: string;
    contextMode?: 'group' | 'isolated';
    runLocation?: 'cloud' | 'device';
  }) => {
    await createTask(
      data.prompt,
      data.scheduleType,
      data.scheduleValue,
      data.executionType,
      data.executionMode,
      data.scriptCommand,
      data.notifyChannels,
      data.chatJid,
      data.contextMode,
      data.runLocation,
    );
    if (useTasksStore.getState().error) return;
    setTaskFormOpen(false);
    toast.success('定时任务已创建', {
      description: '已写入调度器，按设置的时间触发。',
    });
    await Promise.all([reload(), loadTasks()]);
  };

  // ---------- 行操作：调度器三件事（docs/201 §11.2） ----------
  // 统一忙标记：单行操作期间禁用该行按钮，避免连点重复触发。
  const withTaskBusy = async (taskId: string, run: () => Promise<unknown>) => {
    setBusyTaskIds((prev) => new Set(prev).add(taskId));
    try {
      await run();
    } finally {
      setBusyTaskIds((prev) => {
        const next = new Set(prev);
        next.delete(taskId);
        return next;
      });
    }
  };

  /** 只对落到调度器的行有效（草稿/待审批没有 taskId） */
  const taskIdOf = (item: BusinessAutomation): string | null =>
    item.taskId ?? null;

  const handleRunTaskNow = async (item: BusinessAutomation) => {
    const taskId = taskIdOf(item);
    if (!taskId) return;
    await withTaskBusy(taskId, async () => {
      try {
        await runTaskNow(taskId);
        toast.success('已请求调度器立即执行', {
          description: '不影响原有定时计划。',
        });
        await Promise.all([reload(), loadTasks()]);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : '触发失败，请稍后重试',
        );
      }
    });
  };

  const handleTogglePause = async (item: BusinessAutomation) => {
    const taskId = taskIdOf(item);
    if (!taskId) return;
    const pausing = item.status === '运行中';
    if (
      !confirm(
        pausing
          ? '暂停这个自动化？\n\n后续计划不再触发，正在运行的一次会继续跑完。'
          : '恢复这个自动化？\n\n恢复后按原定计划继续触发。',
      )
    ) {
      return;
    }
    await withTaskBusy(taskId, async () => {
      try {
        await updateTaskStatus(taskId, pausing ? 'paused' : 'active');
        toast.success(pausing ? '已暂停' : '已恢复');
        await Promise.all([reload(), loadTasks()]);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : '操作失败，请稍后重试',
        );
      }
    });
  };

  const handleTrashTask = async (item: BusinessAutomation) => {
    const taskId = taskIdOf(item);
    if (!taskId) return;
    if (
      !confirm(
        '移到回收站？\n\n任务不会再触发，运行历史仍可查看；可在「回收站」里恢复。',
      )
    ) {
      return;
    }
    await withTaskBusy(taskId, async () => {
      try {
        await deleteTask(taskId);
        toast.success('已移到回收站', { description: '不再触发，可随时恢复。' });
        await Promise.all([reload(), loadTasks()]);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : '删除失败，请稍后重试',
        );
      }
    });
  };

  const handleRestoreTask = async (id: string) => {
    await withTaskBusy(id, async () => {
      try {
        await restoreTask(id);
        toast.success('已恢复', {
          description: '任务处于暂停状态，确认配置后可重新启用。',
        });
        await Promise.all([reload(), loadTasks()]);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : '恢复失败，请稍后重试',
        );
      }
    });
  };

  const handlePurgeTask = async (id: string) => {
    if (
      !confirm(
        '永久删除？\n\n任务定义和运行历史都会被清除，无法恢复。',
      )
    ) {
      return;
    }
    await withTaskBusy(id, async () => {
      try {
        await purgeTasks([id]);
        toast.success('已永久删除');
        await Promise.all([reload(), loadTasks()]);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : '删除失败，请稍后重试',
        );
      }
    });
  };

  const handlePurgeAll = async () => {
    const ids = trashedTasks
      .filter((task) => task.permissions?.can_purge !== false)
      .map((task) => task.id);
    if (ids.length === 0) return;
    if (
      !confirm(
        `永久删除回收站里 ${ids.length} 个任务？\n\n任务定义和运行历史都会被清除，无法恢复。`,
      )
    ) {
      return;
    }
    try {
      const count = await purgeTasks(ids);
      toast.success(`已永久删除 ${count} 个任务`);
      await Promise.all([reload(), loadTasks()]);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : '清空失败，请稍后重试',
      );
    }
  };


  /** 发布草稿到调度器（§12：审批层去掉后，草稿直接发布；创建失败时也从这里重试） */
  const publishDraft = async (item: BusinessAutomation) => {
    if (publishingDraft) return;
    setPublishingDraft(true);
    try {
      const res = await publishAutomation(item.id);
      if (res.ok) {
        toast.success('已发布到系统调度器', {
          description:
            item.triggerType === '手动'
              ? '手动触发型：不会自动运行，需要时点行内 ▶。'
              : '下一次执行时间见列表「下次执行」列。',
        });
        setDetailAutomation(null);
        await reload();
      } else {
        toast.error(res.error);
      }
    } finally {
      setPublishingDraft(false);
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
    windowDays: 7,
    failedRecent: dash,
    paused: dash,
    hasWindowData: false,
    avgSuccessRate: dash,
    settledRuns: dash,
  };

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
        subtitle="定义、运行记录与执行"
        badge={
          <>
          {dataState === 'real' ? (
            <span
              className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700"
              title={
                dataWarning ||
                '运行数据来自 /api/tasks（调度器），定义来自 /api/business/automations'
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
            onClick={() => setTaskFormOpen(true)}
            disabled={!backendWritable}
            title={
              backendWritable
                ? '一句话加一个 cron，创建后立即生效（不再有审批环节）'
                : '后端数据不可用或处于示例模式，暂不能创建任务'
            }
            className="bg-[#966733] text-white hover:bg-[#7f5729]"
            data-auto-new-task
          >
            <Plus className="mr-1.5 size-3.5" />
            定时任务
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
        {/* KPI 一行（原「运行概况」页签删掉后剩下的东西）。
            原来那一页是 4 个卡片 + 3 张空卡，说的其实是同一件事：
            「运行中 0」「等待你的确认 0」「需要排查的运行 0」—— 同一句 0 说了三遍，
            还占满一屏。现在压成一行，点数字跳到对应页签。 */}
        <div
          data-auto-kpi
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground"
        >
          <button
            type="button"
            onClick={() => setTab('running')}
            className="transition-colors hover:text-foreground"
          >
            运行中 <b className="text-foreground">{kpiView.running}</b>
            <span className="ml-1 text-[10px] text-[#a99b89]">
              （业务 {kpiView.runningBusiness} · AI 定时 {kpiView.runningTask}）
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab('runs')}
            className="transition-colors hover:text-foreground"
          >
            近 {kpiView.windowDays} 天失败{' '}
            <b
              className={
                kpiView.failedRecent && kpiView.failedRecent !== '0'
                  ? 'text-rose-600'
                  : 'text-foreground'
              }
            >
              {kpiView.failedRecent}
            </b>
          </button>
          <span className="text-[10px] text-[#a99b89]">
            今日已执行 {kpiView.executedToday}
          </span>
        </div>

        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          {/* 2 个页签（2026-11-26 docs/201 §12）：自动化 / 运行记录。
              「运行概况」并入页头 KPI；「自动化模板」进「自动化」空态；
              「系统规则」下沉到页底折叠；「定时任务」并进行操作 + 回收站抽屉；
              「待确认」随审批层一起去掉（单人环境无第二审批人，审批是空转）。 */}
          {/* 2026-11-26 docs/201 §15：页签条已搬到顶栏（BusinessSubNav），
              页面内不再重复渲染。切换靠 URL：/automation 与 /automation/runs。 */}

          {/* ---------- 运行中的自动化 ---------- */}
          <TabsContent value="running">
            <TableCard
              title="在跑的自动化清单"
              desc={boardDesc(
                '调度器事实源（含 AI 定时任务），状态/下次执行/最近结果取自 scheduled_tasks + task_runs',
              )}
              filters={
                <>
                  <div className="sm:w-64">
                    <Input
                      value={autoQuery}
                      onChange={(event) => setAutoQuery(event.target.value)}
                      placeholder="搜索名称、编号或负责人"
                      className="h-9 border-[#ded3c3] bg-[#fcfbf8] pl-8 text-xs"
                    />
                  </div>
                  {/* 原「定时任务」页签的回收站搬到工具行；非空才出现，避免常驻噪音 */}
                  {trashedTasks.length > 0 ? (
                    <Button
                      variant="outline"
                      onClick={() => setRecycleOpen(true)}
                      className="h-9 gap-1.5 text-xs"
                      data-auto-trash
                    >
                      <Trash2 className="size-3.5" />
                      回收站 {trashedTasks.length}
                    </Button>
                  ) : null}
                </>
              }
            >
              <table className="w-full min-w-[960px] text-left">
                <thead className="bg-[#faf8f4] text-[10px] text-[#8f8373]">
                  <tr className="[&>th]:whitespace-nowrap">
                    <th className="px-4 py-3 font-medium">自动化</th>
                    <th className="px-3 py-3 font-medium">触发</th>
                    <th className="px-3 py-3 font-medium">下次执行</th>
                    <th className="px-3 py-3 font-medium">最近结果</th>
                    <th className="px-3 py-3 font-medium">成功率</th>
                    <th className="px-3 py-3 font-medium">负责人</th>
                    <th className="px-3 py-3 text-right font-medium">状态</th>
                    <th className="px-4 py-3 text-right font-medium">操作</th>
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
                      <td className="px-3 py-3 text-right">
                        <StatusBadge status={item.status} />
                      </td>
                      {/* 行操作 = 原「定时任务」页签的三件事（docs/201 §11.2）。
                          草稿/待审批还没落到调度器，没有 taskId，不做操作。 */}
                      <td className="px-4 py-3">
                        {item.taskId ? (
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              title="立即执行一次（不影响原定时计划）"
                              aria-label={`立即执行 ${item.name}`}
                              disabled={busyTaskIds.has(item.taskId)}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleRunTaskNow(item);
                              }}
                              className="inline-flex size-7 items-center justify-center rounded-md text-[#8f8373] transition-colors hover:bg-[#faf7f1] hover:text-[#966733] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Play className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              title={
                                item.status === '运行中'
                                  ? '暂停后续计划'
                                  : '恢复触发'
                              }
                              aria-label={`${item.status === '运行中' ? '暂停' : '恢复'} ${item.name}`}
                              disabled={busyTaskIds.has(item.taskId)}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleTogglePause(item);
                              }}
                              className="inline-flex size-7 items-center justify-center rounded-md text-[#8f8373] transition-colors hover:bg-[#faf7f1] hover:text-[#966733] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {item.status === '运行中' ? (
                                <Pause className="size-3.5" />
                              ) : (
                                <RotateCcw className="size-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              title="移到回收站（可恢复）"
                              aria-label={`删除 ${item.name}`}
                              disabled={busyTaskIds.has(item.taskId)}
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleTrashTask(item);
                              }}
                              className="inline-flex size-7 items-center justify-center rounded-md text-[#8f8373] transition-colors hover:bg-[#fdf1ee] hover:text-[#b4442a] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="block text-right text-[10px] text-[#a99b89]">
                            待发布
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {automations.length === 0 ? (
                autoQuery.trim() ? (
                  <EmptyHint text="没有符合条件的自动化" />
                ) : (
                  /* 2026-11-26 docs/201 §13：模板胶囊随「创建自动化」一起去掉。
                     那 8 个模板预填的是一句话，而后端草案的兜底步骤是硬编码的
                     「查客户池 + 建待办」，工具名在系统里不存在，留着只会误导。 */
                  <div className="px-4 py-10 text-center">
                    <p className="text-xs text-[#8f8373]">
                      还没有定时任务。点右上角「定时任务」，写一句话、选个时间就行。
                    </p>
                  </div>
                )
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

        </Tabs>

        {/* 2026-11-26 docs/201 §9：系统规则从一级页签下沉到页底折叠，且只留一套。
            原来 neo 主题显示 SYSTEM_RULES（6 条，无生效状态、无依据），
            classic 显示 SYSTEM_RULES_REAL（8 条核对版）—— 同一页两套内容，
            用户会以为规则都有兜底。现在统一用核对版。 */}
        <details className="mt-4 rounded-xl border border-[#e4dacc] bg-white">
          <summary className="cursor-pointer select-none px-4 py-3 text-xs font-medium text-[#675f54]">
            系统规则（{SYSTEM_RULES_REAL.length} 条 · 按代码实际行为核对）
          </summary>
          <div className="border-t border-[#ece4d8] px-4 py-3">
            <p className="text-[11px] leading-5 text-[#8f8373]">
              标注「部分生效」「规划中」的条目目前
              <b className="font-semibold text-[#2d2923]">不会</b>
              在运行时强制拦截，请勿据此认为已有兜底。
            </p>
            <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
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
          </div>
        </details>
      </main>
      </div>
      </div>

      {/* ---------- 新建定时任务（免审批直写调度器，表单沿用 TasksPage 那份） ---------- */}
      {taskFormOpen ? (
        <Suspense fallback={null}>
          <CreateTaskForm
            onSubmit={handleCreateTaskDirect}
            onClose={() => setTaskFormOpen(false)}
            isAdmin={isAdmin}
          />
        </Suspense>
      ) : null}

      {/* ---------- 回收站（原「定时任务」页签的删除能力，docs/201 §11.2） ---------- */}
      <Dialog open={recycleOpen} onOpenChange={setRecycleOpen}>
        {/* 注意：dialog.tsx 自带 `sm:max-w-lg`，只写 max-w-2xl 覆盖不掉（不同变体不合并），
            必须用 sm: 前缀，否则窄屏下按钮会被裁出弹窗。 */}
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>回收站</DialogTitle>
          </DialogHeader>
          <p className="text-xs leading-5 text-muted-foreground">
            移到这里不会触发，运行历史仍保留。可以恢复到「已暂停」状态，或永久删除。
          </p>
          {trashedTasks.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#a99b89]">
              回收站是空的
            </p>
          ) : (
            <>
              <div className="divide-y divide-[#f0e9df] rounded-xl border border-[#ece4d8]">
                {trashedTasks.map((task) => {
                  const title =
                    (task.prompt || '').split('\n')[0].trim().slice(0, 60).trim() ||
                    task.id.slice(0, 8);
                  const schedule =
                    task.schedule_type === 'interval'
                      ? `每 ${formatInterval(task.schedule_value)}`
                      : task.schedule_type === 'once'
                        ? '一次性'
                        : task.schedule_value;
                  return (
                    <div
                      key={task.id}
                      className="flex min-w-0 items-center gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1 overflow-hidden">
                        <b className="block truncate text-xs font-medium">
                          {title}
                        </b>
                        <span className="block truncate text-[10px] text-[#958979]">
                          {schedule}
                          {task.deleted_at
                            ? ` · 删除于 ${new Date(task.deleted_at).toLocaleString('zh-CN')}`
                            : ''}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busyTaskIds.has(task.id)}
                          onClick={() => void handleRestoreTask(task.id)}
                          className="gap-1"
                        >
                          <RotateCcw className="size-3" />
                          恢复
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={
                            busyTaskIds.has(task.id) ||
                            task.permissions?.can_purge === false
                          }
                          onClick={() => void handlePurgeTask(task.id)}
                          className="gap-1 text-[#b4442a] hover:text-[#b4442a]"
                        >
                          <Trash2 className="size-3" />
                          永久删除
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {trashedTasks.some((t) => t.permissions?.can_purge !== false) ? (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handlePurgeAll()}
                    className="gap-1.5 text-[#b4442a] hover:text-[#b4442a]"
                  >
                    <Trash2 className="size-3.5" />
                    清空回收站（{trashedTasks.length}）
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </DialogContent>
      </Dialog>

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
                      disabled={publishingDraft}
                      title="写入系统调度器；发布后立即按 cron 生效"
                      onClick={() => void publishDraft(detailAutomation)}
                    >
                      <ListChecks className="mr-1.5 size-3.5" />
                      {publishingDraft ? '发布中…' : '发布'}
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
