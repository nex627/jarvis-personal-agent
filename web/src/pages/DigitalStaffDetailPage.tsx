// 数字员工详情二级页 — 员工详情 / 执行记录 / 发起任务。
// 员工身份来自真实团队名册（hooks/useTeamDirectory → GET /api/bot-groups/team-directory），
// 与团队页同一份名册数据；执行记录与任务量来自真实派发台账
// （GET /api/bot-groups/team-activity，派发时由 POST /api/bot-groups/agent-tasks 记账）；
// 名册里没有的字段（工具清单、授权范围等）一律不编造：界面显示「—」并说明。
// 执行仍走 agent-bridge（不重写），高级配置复用现有 agent profile 设置页。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { PageShell } from '../components/layout/PageShell';
import { NeoModuleNav, NeoContentFrame } from '../components/common/NeoModuleNav';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  Clock3,
  Cog,
  FileCheck2,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuthStore } from '../stores/auth';
import {
  useTeamDirectory,
  type DirectoryEntry,
  type DirectoryProcess,
} from '../hooks/useTeamDirectory';
import {
  invokeDigitalEmployee,
  taskKindLabel,
  type AgentTaskKind,
} from '../utils/agent-bridge';
import { useChatStore } from '../stores/chat';
import { capabilityChips } from '../services/team-directory';
import {
  fetchTeamActivity,
  recordAgentTask,
  taskKindForRole,
  distillInsights,
  fetchRoleInsights,
  actOnInsight,
  type AgentTaskRecord,
  type TeamActivity,
  type RoleInsight,
} from '../services/team-directory';

/**
 * 老链接兼容：/digital-staff/3 这类数字 id 曾是旧名册的序号。
 * 这里只保留「序号 → 角色库 id」的映射，用于把老收藏链接导到真实名册对应的人。
 */
const LEGACY_NUMERIC_ROLE_IDS: string[] = [
  'staff-ops-chief',
  'staff-customer-dev',
  'staff-market-intel',
  'staff-biz-communication',
  'staff-inquiry-quote',
  'staff-order-fulfillment',
  'staff-operations',
  'staff-finance',
  'staff-data-analyst',
  'staff-compliance',
  'staff-aftersales',
  'staff-pm-chief',
  'staff-ppt-design',
  'staff-dev',
  'staff-website',
];

/** 派发记录的三种真实状态（不是成功率，仅按"有没有送出去 / 有没有回复"分档）。 */
type TaskState = '未送达' | '待回复' | '已回复';

const TASK_TONE: Record<TaskState, string> = {
  已回复: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  待回复: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  未送达: 'bg-red-500/10 text-red-700 dark:text-red-400',
};

function taskState(task: AgentTaskRecord): TaskState {
  if (!task.delivered) return '未送达';
  return task.replied ? '已回复' : '待回复';
}

/** 名册来源 → 中文标签（与团队页徽标一致）。 */
/** 详情页副标题用的环节标签（2026-11-05 起按业务环节，不再按 staff/expert 身份）。 */
const PROCESS_LABEL: Record<DirectoryProcess, string> = {
  marketing: '获客营销',
  sales: '销售报价',
  supply: '供应链采购',
  production: '生产品控',
  fulfillment: '履约单证',
  finance: '财务风控',
  service: '客户服务',
  platform: '内部支撑',
  custom: '自建智能体',
};

/** 台账口径标签：真实记录。 */
function LedgerPill() {
  return (
    <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
      真实派发台账 · 从 2026-09-27 起累积
    </span>
  );
}

function formatMoment(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 一条真实派发记录：只显示派发时确实发生了什么，不做完成率包装。 */
function TaskCard({
  task,
  onDistill,
  distilling,
  distilled,
}: {
  task: AgentTaskRecord;
  onDistill?: (taskId: string) => void;
  distilling?: boolean;
  distilled?: boolean;
}) {
  const state = taskState(task);
  const canDistill = state === '已回复' && onDistill;
  return (
    <article className="rounded-xl border border-[#e7dfd1] bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-[#7e6a4e]">
          {taskKindLabel(task.task_kind as AgentTaskKind)}
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${TASK_TONE[state]}`}
        >
          {state}
        </span>
        <span className="ml-auto text-[10px] text-[#9b8d79]">
          {formatMoment(task.created_at)}
        </span>
      </div>
      <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-[#51483b]">
        {task.goal}
      </p>
      {task.business_object && (
        <p className="mt-1 text-[10px] text-[#9b8d79]">
          业务对象：{task.business_object}
        </p>
      )}
      {canDistill && (
        <div className="mt-2 border-t border-dashed border-[#eee5d6] pt-2">
          <Button
            size="sm"
            variant="outline"
            disabled={distilling || distilled}
            className="h-7 border-[#dfd2bf] bg-white px-2.5 text-[11px] text-[#7e6a4e]"
            onClick={() => onDistill(task.id)}
          >
            {distilling ? (
              <Loader2 className="mr-1 size-3 animate-spin" />
            ) : (
              <Brain className="mr-1 size-3" />
            )}
            {distilling ? '正在提炼…' : distilled ? '已沉淀经验' : '沉淀经验'}
          </Button>
        </div>
      )}
    </article>
  );
}

// ---------- 发起任务 ----------

interface LocalTaskDraft {
  goal: string;
  employee: string;
  object: string;
  capabilities: string[];
  outputs: string[];
  humanGates: string[];
  limits: string[];
}

function InvokeSection({
  entry,
  displayName,
  roleId,
  onDispatched,
}: {
  entry: DirectoryEntry;
  displayName: string;
  roleId: string;
  onDispatched: () => void;
}) {
  const navigate = useNavigate();
  const [goal, setGoal] = useState('');
  const [objectName, setObjectName] = useState('');
  const [draft, setDraft] = useState<LocalTaskDraft | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * 任务草案：只用名册里真实存在的字段（岗位/能力标签）+ 用户输入，
   * 工具清单、依赖知识这类名册没有的信息不再编造——草案里直接不出现。
   */
  const generate = () => {
    if (!goal.trim()) return;
    const caps = capabilityChips(entry.tags, 3);
    setDraft({
      goal: goal.trim(),
      employee: `${entry.name}（${entry.title}）`,
      object: objectName.trim() || '未指定（将由员工向你追问）',
      capabilities: caps,
      outputs: [
        caps[0] ? `${caps[0]}结果（草稿）` : '任务结果草稿',
        '执行步骤与引用来源清单',
      ],
      humanGates: [
        '涉及外发/发布/改价的动作一律先生成草稿待人审',
        '结果写入 CRM / 订单 / 知识库前需人工确认',
      ],
      limits: [
        '本草案为本地草稿，未经模型与后端校验，不会转成 shell 或代码执行',
        '提交后仅以文本指令进入你当前 AI 工作台会话，由数字员工在会话中继续',
      ],
    });
  };

  const submit = async () => {
    setBusy(true);
    const lines = [
      `【发起任务 · ${displayName}】`,
      `任务目标：${goal.trim()}`,
      objectName.trim()
        ? `业务对象：${objectName.trim()}`
        : '业务对象：待补充（请先向我确认）',
      `请按你的职责与授权范围处理：只生成草稿与建议；涉及外发、发布、改价或写入业务库的动作，先给出待人审清单，不要自动执行。`,
    ];
    const taskKind = taskKindForRole(roleId);
    const ok = await invokeDigitalEmployee(
      taskKind,
      lines.join('\n'),
      {
        title: displayName || '数字员工',
        subtitle: entry.title,
        ...(entry.avatar_url ? { avatar: entry.avatar_url } : {}),
        roleId,
      },
    );
    // 真实台账：不管送没送出去都记一条（未送达也如实记录，页面才有可信的任务量）
    await recordAgentTask({
      roleId,
      taskKind,
      goal: goal.trim(),
      businessObject: objectName.trim(),
      chatJid: useChatStore.getState().currentGroup,
      delivered: ok,
    });
    onDispatched();
    setBusy(false);
    if (ok) {
      toast.success(`任务指令已交给${displayName}，请到 AI 工作台跟进`);
      navigate('/chat');
    } else {
      toast.error('未找到可用工作台，请先在 AI 工作台创建会话');
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-[#e7dfd1] bg-white p-4">
        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#51483b]">
              任务目标（自然语言）
            </label>
            <Textarea
              rows={3}
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              placeholder={`例如：跟踪 ${'SO-2603-018'} 的订舱节点，有延期风险就提前预警`}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#51483b]">
              业务对象（可选，填编号或名称）
            </label>
            <Input
              value={objectName}
              onChange={(event) => setObjectName(event.target.value)}
              placeholder="如 SO-2603-018 / NordPipe GmbH / QT-2609-118"
            />
            <p className="mt-1.5 text-[11px] text-[#9b8d79]">
              执行时使用你 AI 工作台当前选中的工作区；数据范围受该员工授权限制。
            </p>
          </div>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-[#dfd2bf] text-xs"
              disabled={!goal.trim()}
              onClick={generate}
            >
              <Sparkles className="mr-1 size-3.5" />
              生成任务草案
            </Button>
          </div>
        </div>
      </div>

      {draft && (
        <div className="rounded-xl border border-[#d9c7aa] bg-[#fffdf9] p-4">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#29251f]">
            <FileCheck2 className="size-4 text-[#9a6b32]" />
            任务草案预览
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
              本地草稿预览 · 未经模型与后端校验
            </span>
          </div>
          <dl className="mt-3 space-y-2 text-xs leading-5">
            {(
              [
                ['任务目标', draft.goal],
                ['执行员工', draft.employee],
                ['业务对象', draft.object],
                ['主要能力', draft.capabilities.join('；') || '名册未标注能力标签'],
                ['预期产出', draft.outputs.join('；')],
                ['人工确认点', draft.humanGates.join('；')],
                ['边界与限制', draft.limits.join('；')],
              ] as Array<[string, string]>
            ).map(([label, value]) => (
              <div key={label} className="grid gap-0.5 sm:grid-cols-[88px_1fr]">
                <dt className="text-[#9b8d79]">{label}</dt>
                <dd className="text-[#51483b]">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 rounded-lg bg-muted/50 p-2.5 text-[11px] leading-5 text-muted-foreground">
            提交后任务指令以纯文本进入你的 AI
            工作台会话，由数字员工在会话中执行；不会转成 shell
            或代码自动运行，也不会直接写入任何业务库。
          </p>
          <div className="mt-3 flex justify-end">
            <Button
              size="sm"
              className="h-8 bg-[#9a6b32] text-xs hover:bg-[#805626]"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy ? (
                <Loader2 className="mr-1 size-3.5 animate-spin" />
              ) : (
                <ArrowRight className="mr-1 size-3.5" />
              )}
              交给{displayName}（进入 AI 工作台）
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 页面 ----------

export function DigitalStaffDetailPage() {
  const { uiStyle } = useUiStyle();
  const [tab, setTab] = useState('overview');
  const { id } = useParams();
  const isAdmin = useAuthStore((state) => state.user?.role === 'admin');
  // 真实任务量：来自派发台账（GET /team-activity），页面渲染的是后端返回的事实。
  const [activity, setActivity] = useState<TeamActivity | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  // 名册：与团队页共用同一个 hook（真实 team-directory）。
  const { entries, loading: rosterLoading } = useTeamDirectory();
  // 团队页链接带 role_id（staff-finance 这种）；老链接是数字 id，
  // 用「旧序号 → 名册顺序」的一次性映射兜底（仅为了不 404，不做别的推断）。
  const entry = useMemo(() => {
    const raw = String(id ?? '');
    const direct = entries.find((e) => e.role_id === raw);
    if (direct) return direct;
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
      const legacy = LEGACY_NUMERIC_ROLE_IDS[numeric - 1];
      if (legacy) return entries.find((e) => e.role_id === legacy) ?? null;
    }
    return null;
  }, [entries, id]);
  const displayName = entry?.name ?? '';
  // 台账按名册 role_id 查（后端会把已并入的旧会议角色 id 一并算进来）。
  const ledgerRoleId = entry?.role_id ?? '';

  const loadActivity = useCallback(async () => {
    if (!ledgerRoleId) return;
    setActivityLoading(true);
    setActivityError(null);
    try {
      setActivity(await fetchTeamActivity(ledgerRoleId));
    } catch (err) {
      setActivityError(
        err instanceof Error && err.message
          ? err.message
          : '任务台账加载失败，请稍后重试。',
      );
    } finally {
      setActivityLoading(false);
    }
  }, [ledgerRoleId]);

  useEffect(() => {
    void loadActivity();
  }, [loadActivity]);

  // ── 经验沉淀：提炼（从任务上下文）→ 采纳/拒绝 → 已采纳自动带入下次召唤 ──
  const [insights, setInsights] = useState<RoleInsight[]>([]);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [distillBusyId, setDistillBusyId] = useState<string | null>(null);
  const [distilledTaskIds, setDistilledTaskIds] = useState<Set<string>>(new Set());
  const [distillError, setDistillError] = useState<string | null>(null);

  const loadInsights = useCallback(async () => {
    if (!ledgerRoleId) return;
    setInsightsLoading(true);
    try {
      const data = await fetchRoleInsights(ledgerRoleId);
      setInsights(data.insights);
    } catch {
      setInsights([]);
    } finally {
      setInsightsLoading(false);
    }
  }, [ledgerRoleId]);

  useEffect(() => {
    void loadInsights();
  }, [loadInsights]);

  const handleDistill = useCallback(
    async (taskId: string) => {
      setDistillBusyId(taskId);
      setDistillError(null);
      try {
        await distillInsights(taskId);
        setDistilledTaskIds((prev) => new Set(prev).add(taskId));
        await loadInsights();
      } catch (err) {
        setDistillError(
          err instanceof Error && err.message ? err.message : '提炼失败，请稍后重试',
        );
      } finally {
        setDistillBusyId(null);
      }
    },
    [loadInsights],
  );

  const handleInsightAction = useCallback(
    async (insightId: string, action: 'adopt' | 'reject') => {
      try {
        await actOnInsight(insightId, action);
        await loadInsights();
      } catch {
        // 采纳失败不弹窗打断；列表刷新维持原状
      }
    },
    [loadInsights],
  );

  const adoptedInsights = insights.filter((i) => i.status === 'adopted');
  const draftInsights = insights.filter((i) => i.status === 'draft');

  if (!entry) {
    return (
      <div className="grid min-h-full place-items-center bg-[#f7f4ee] p-6">
        <div className="text-center">
          {rosterLoading ? (
            <>
              <Loader2 className="mx-auto size-8 animate-spin text-[#aa9c89]" />
              <p className="mt-3 text-sm text-[#756d62]">正在读取团队名册…</p>
            </>
          ) : (
            <>
              <Bot className="mx-auto size-8 text-[#aa9c89]" />
              <p className="mt-3 text-sm text-[#756d62]">没有找到该数字员工。</p>
            </>
          )}
          <Button variant="outline" className="mt-4" asChild>
            <Link to="/digital-staff">返回团队列表</Link>
          </Button>
        </div>
      </div>
    );
  }


  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'employee-detail' : undefined} className="min-h-full bg-[#f7f4ee]">
      <PageShell
        title={displayName}
        subtitle={`${PROCESS_LABEL[entry.process] ?? ''} · ${entry.title}`}
        leading={
          <>
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2 text-xs text-[#756d62]"
              asChild
            >
              <Link to="/digital-staff">
                <ArrowLeft className="mr-1 size-3.5" />
                团队
              </Link>
            </Button>
            {entry.avatar_url ? (
              <img
                src={entry.avatar_url}
                alt={displayName}
                className="size-9 rounded-xl object-cover object-top ring-1 ring-[#e7dfd1]"
              />
            ) : (
              <span
                className="grid size-9 place-items-center rounded-xl text-lg ring-1 ring-[#e7dfd1]"
                style={{ backgroundColor: `${entry.avatar_color ?? '#9a7a4d'}1f` }}
                aria-hidden
              >
                {entry.avatar_emoji || '🤖'}
              </span>
            )}
          </>
        }
        meta={
          <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-1 text-[10px] font-semibold text-[#756d62] ring-1 ring-inset ring-[#e7dfd1]">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            {entry.can_meet ? '可加入专家团协作' : '仅一对一协作'}
          </span>
        }
        actions={
          isAdmin && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-[#dfd2bf] bg-white text-xs"
              asChild
            >
              <Link to="/agent-profiles">
                <Settings2 className="mr-1 size-3.5" />
                高级配置
              </Link>
            </Button>
          )
        }
      >
      <main className="space-y-4">
        {uiStyle === 'neo' && <p className="nc-source-note">资料预览：岗位说明与能力标签来自实时团队名册；任务与执行统计来自真实派发台账（无记录时显示 0）；发起任务仍使用原有工作台流程。</p>}
        {/* 指标条：全部来自真实派发台账与会议记录，不再有编造的成功率/耗时 */}
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          {[
            {
              label: '累计派发',
              value: activity ? `${activity.totals.all}` : '—',
              hint: '次',
              icon: Cog,
            },
            {
              label: '近 30 天',
              value: activity ? `${activity.totals.last30d}` : '—',
              hint: '次',
              icon: Clock3,
            },
            {
              label: '今日派发',
              value: activity ? `${activity.totals.today}` : '—',
              hint: '次',
              icon: Sparkles,
            },
            {
              label: '已回复',
              value: activity ? `${activity.totals.replied}` : '—',
              hint: '次',
              icon: CheckCircle2,
            },
            {
              label: '参会次数',
              value: activity ? `${activity.totals.meetings}` : '—',
              hint: '次',
              icon: Users,
            },
          ].map((metric) => (
            <div
              key={metric.label}
              className="rounded-xl border border-[#e7dfd1] bg-white p-3.5"
            >
              <div className="flex items-center justify-between text-[11px] text-[#8f826f]">
                {metric.label}
                <metric.icon className="size-3.5 text-[#aa7a3f]" />
              </div>
              <div className="mt-2 flex items-end gap-1">
                <strong className="text-xl leading-none text-[#302a23]">
                  {metric.value}
                </strong>
                {metric.hint && (
                  <span className="text-[10px] text-[#a29787]">
                    {metric.hint}
                  </span>
                )}
              </div>
            </div>
          ))}
        </section>

        <Tabs value={tab} onValueChange={setTab} className={uiStyle === 'neo' ? 'nc-library-layout' : 'space-y-4'}>
          {uiStyle === 'neo' ? <NeoModuleNav rail label="员工详情分类" value={tab} onChange={setTab} groups={[{ key: 'employee', label: '员工档案', items: [{ key: 'overview', label: '职责与授权' }, { key: 'runs', label: '执行记录' }, { key: 'invoke', label: '发起任务' }] }]} /> : <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto">
            <TabsTrigger value="overview" className="gap-1.5">
              <Bot className="size-3.5" />
              员工详情
            </TabsTrigger>
            <TabsTrigger value="runs" className="gap-1.5">
              <Clock3 className="size-3.5" />
              执行记录
            </TabsTrigger>
            <TabsTrigger value="insights" className="gap-1.5">
              <Brain className="size-3.5" />
              经验沉淀
              {draftInsights.length > 0 && (
                <span className="ml-0.5 rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                  {draftInsights.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="invoke" className="gap-1.5">
              <Sparkles className="size-3.5" />
              发起任务
            </TabsTrigger>
          </TabsList>}
          <NeoContentFrame enabled={uiStyle === 'neo'}>

          {/* 员工详情（字段全部来自真实名册；名册没有的项如实标注「—」） */}
          <TabsContent value="overview" className="space-y-3">
            <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4">
              <h2 className="text-sm font-semibold text-[#29251f]">岗位职责</h2>
              <p className="mt-2 text-xs leading-6 text-[#756d62]">
                {entry.blurb || '—（名册未填写职责说明）'}
              </p>
              <p className="mt-2 rounded-lg bg-[#faf8f3] px-3 py-2 text-xs text-[#51483b]">
                当前工作：
                {activity?.tasks?.[0]?.goal
                  ? `最近一条派发任务 · ${activity.tasks[0].goal}`
                  : '—（暂无进行中的派发任务）'}
              </p>
            </section>
            <div className="grid gap-3 lg:grid-cols-3">
              <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#29251f]">
                  <Sparkles className="size-4 text-[#aa7a3f]" />
                  擅长能力
                </h2>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {(capabilityChips(entry.tags, 8).length
                    ? capabilityChips(entry.tags, 8)
                    : entry.meeting_skills
                  ).map((capability) => (
                    <span
                      key={capability}
                      className="rounded-md border border-[#eadfce] bg-[#fffdf9] px-2 py-1 text-[10px] text-[#7e6a4e]"
                    >
                      {capability}
                    </span>
                  ))}
                  {capabilityChips(entry.tags, 8).length === 0 &&
                    entry.meeting_skills.length === 0 && (
                      <span className="text-[11px] text-[#9b8d79]">
                        —（名册暂未标注能力标签）
                      </span>
                    )}
                </div>
              </section>
              <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#29251f]">
                  <Users className="size-4 text-[#aa7a3f]" />
                  兼任视角
                </h2>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {entry.meeting_skills.map((skill) => (
                    <span
                      key={skill}
                      className="rounded-md border border-[#eadfce] bg-[#fffdf9] px-2 py-1 text-[10px] text-[#7e6a4e]"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
                {entry.meeting_label && (
                  <p className="mt-2 text-[10px] leading-5 text-[#9b8d79]">
                    {entry.meeting_label}（同一人兼任，业务与专家视角都由他出）
                  </p>
                )}
              </section>
              <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#29251f]">
                  <Wrench className="size-4 text-[#aa7a3f]" />
                  可用工具
                </h2>
                <ul className="mt-2.5 space-y-1.5 text-[11px] leading-5 text-[#756d62]">
                  <li className="flex gap-1.5">
                    <span className="text-[#c59a5c]">·</span>
                    —（名册未提供工具清单；任务在 AI 工作台会话里执行）
                  </li>
                </ul>
              </section>
            </div>
            <section className="rounded-2xl border border-[#d9c7aa] bg-white p-4">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#29251f]">
                <ShieldCheck className="size-4 text-[#2f6852]" />
                授权与边界
              </h2>
              <p className="mt-2 text-[11px] leading-5 text-[#756d62]">
                名册不携带逐岗位的授权配置（可见数据范围 / 允许动作 / 红线）——
                这块配置在「高级配置 → 智能体档案」里维护，页面不重复展示，也不编造。
              </p>
              <ul className="mt-2 space-y-1 text-[11px] leading-5 text-[#756d62]">
                <li className="flex gap-1.5">
                  <span className="text-[#c59a5c]">·</span>
                  真实权限过滤在知识后端检索前执行，无权资产不会进入检索结果。
                </li>
                <li className="flex gap-1.5">
                  <span className="text-[#c59a5c]">·</span>
                  涉及外发 / 发布 / 改价 / 写业务库的动作，一律先生成草稿待人审。
                </li>
              </ul>
            </section>
          </TabsContent>

          {/* 执行记录：真实派发台账 */}
          <TabsContent value="runs" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-[#9b8d79]">
                每次从本页「发起任务」派活，都会在这里记一条真实记录；执行过程和产出在
                AI 工作台会话里，点状态旁的「到工作台」可直接过去。
              </p>
              <LedgerPill />
            </div>

            {!ledgerRoleId && (
              <div className="rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 px-4 py-10 text-center text-xs leading-6 text-[#8f826f]">
                这个链接是旧版地址，认不出具体岗位，所以查不到台账。
                <br />
                请从「数字员工团队」页点进对应岗位查看执行记录。
              </div>
            )}

            {activityError && (
              <div className="rounded-2xl border border-dashed border-[#e0b4a8] bg-white/70 p-4 text-center text-xs text-[#9b5a45]">
                <p>{activityError}</p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 h-8 border-[#dfd2bf] bg-white text-xs"
                  onClick={() => void loadActivity()}
                >
                  <RefreshCw className="mr-1 size-3.5" />
                  重试
                </Button>
              </div>
            )}

            {activityLoading && !activity && (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 py-10 text-xs text-[#8f826f]">
                <Loader2 className="size-3.5 animate-spin" />
                正在读取派发台账…
              </div>
            )}

            {activity && activity.tasks.length === 0 && (
              <div className="rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 px-4 py-10 text-center text-xs leading-6 text-[#8f826f]">
                还没有派发记录。
                <br />
                在「发起任务」里给{displayName}
                派一件活，这里就会出现真实记录（台账自 2026-09-27 起累积）。
              </div>
            )}

            {activity && activity.tasks.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#e7dfd1] bg-white px-4 py-3 text-[11px] text-[#756d62]">
                  <span>
                    累计 <strong className="text-[#29251f]">{activity.totals.all}</strong> 次
                  </span>
                  <span>
                    近 30 天{' '}
                    <strong className="text-[#29251f]">{activity.totals.last30d}</strong> 次
                  </span>
                  <span>
                    已回复{' '}
                    <strong className="text-[#29251f]">{activity.totals.replied}</strong> 次
                  </span>
                  <span className="ml-auto">
                    最近派发：
                    {activity.totals.last_task_at
                      ? formatMoment(activity.totals.last_task_at)
                      : '—'}
                  </span>
                </div>
                <div className="space-y-2">
                  {activity.tasks.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      onDistill={handleDistill}
                      distilling={distillBusyId === task.id}
                      distilled={distilledTaskIds.has(task.id)}
                    />
                  ))}
                </div>
                <p className="text-[10px] leading-5 text-[#9b8d79]">
                  {activity.note}
                </p>
              </>
            )}
          </TabsContent>

          {/* 经验沉淀：从执行记录提炼 → 人工采纳 → 已采纳自动带入召唤 */}
          <TabsContent value="insights" className="space-y-3">
            <p className="text-[11px] leading-5 text-[#9b8d79]">
              在「执行记录」里对已回复的任务点「沉淀经验」，会把那次任务的上下文提炼成可复用经验；
              你采纳后，{displayName}
              下次被召唤或加入专家团协作时会自动带上这些经验。
            </p>

            {distillError && (
              <div className="rounded-xl border border-[#e0b4a8] bg-[#fdf6f2] px-4 py-2.5 text-xs text-[#9b5a45]">
                {distillError}
              </div>
            )}

            {insightsLoading && insights.length === 0 && (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 py-10 text-xs text-[#8f826f]">
                <Loader2 className="size-3.5 animate-spin" />
                正在读取经验…
              </div>
            )}

            {!insightsLoading && insights.length === 0 && (
              <div className="rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 px-4 py-10 text-center text-xs leading-6 text-[#8f826f]">
                还没有沉淀过经验。
                <br />
                去「执行记录」找一条「已回复」的任务，点「沉淀经验」开始。
              </div>
            )}

            {draftInsights.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#8a6530]">
                  待你确认（{draftInsights.length}）
                </p>
                {draftInsights.map((it) => (
                  <div
                    key={it.id}
                    className="rounded-xl border border-[#ecd9b0] bg-[#fdf9ef] px-4 py-3"
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                        {it.kind_label}
                      </span>
                      <span className="ml-auto flex gap-1.5">
                        <Button
                          size="sm"
                          className="h-7 px-2.5 text-[11px]"
                          onClick={() => void handleInsightAction(it.id, 'adopt')}
                        >
                          <Check className="mr-1 size-3" />
                          采纳
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 border-[#dfd2bf] bg-white px-2.5 text-[11px]"
                          onClick={() => void handleInsightAction(it.id, 'reject')}
                        >
                          <X className="mr-1 size-3" />
                          不要
                        </Button>
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-5 text-[#51483b]">{it.content}</p>
                  </div>
                ))}
              </div>
            )}

            {adoptedInsights.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#3f6b4f]">
                  已生效（{adoptedInsights.length}）· 召唤时自动带上
                </p>
                {adoptedInsights.map((it) => (
                  <div
                    key={it.id}
                    className="rounded-xl border border-[#d5e2d5] bg-[#f4faf4] px-4 py-3"
                  >
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                      {it.kind_label}
                    </span>
                    <p className="mt-2 text-xs leading-5 text-[#51483b]">{it.content}</p>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          {/* 发起任务 */}
          <TabsContent value="invoke">
            <InvokeSection
              entry={entry}
              displayName={displayName}
              roleId={ledgerRoleId}
              onDispatched={() => void loadActivity()}
            />
          </TabsContent>
          </NeoContentFrame>
        </Tabs>
      </main>
      </PageShell>
    </div>
  );
}
