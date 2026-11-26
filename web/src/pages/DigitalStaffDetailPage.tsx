// 数字员工详情二级页 — 能力菜单（岗位）/ 设定说明（自建）/ 执行记录 / 经验沉淀。
//
// UI 权威：prototype/staff-detail-redesign.html（老牛 11-26 定稿，docs/190 契约）。
// 数据来源：GET /api/bot-groups/team-directory（名册 + 能力卡 + 边界 + 折叠区字段）
//           GET /api/bot-groups/team-activity（真实派发台账，无记录显示 —）
// 红线：卡内不出现能力编号与实现名（`purchase-split` 这类只在折叠区）；
//       不编造工具与数字；「发起任务」表单已下线，改召唤到对话，由用户自己开口。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { PageShell } from '../components/layout/PageShell';
import { NeoContentFrame } from '../components/common/NeoModuleNav';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  Brain,
  Check,
  Clock3,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuthStore } from '../stores/auth';
import { useSummonIntentStore } from '../stores/summon-intent';
import {
  useTeamDirectory,
  type DirectoryProcess,
} from '../hooks/useTeamDirectory';
import { taskKindLabel, type AgentTaskKind } from '../utils/agent-bridge';
import {
  AGENT_TASK_SOURCE_LABEL,
  fetchRoleInsights,
  fetchTeamActivity,
  actOnInsight,
  distillInsights,
  taskKindForRole,
  type AgentTaskRecord,
  type AgentTaskSource,
  type DetailStatus,
  type RoleInsight,
  type TeamActivity,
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

/** 三档状态配色（与原型 s-ready / s-partial / s-hold 对齐）。 */
const STATUS_CLS: Record<DetailStatus, string> = {
  ready: 'border-[#cfe3d7] bg-[#eef6f1] text-[#2f6852]',
  partial: 'border-[#ecd9b0] bg-[#fdf6ea] text-[#8a6530]',
  hold: 'border-[#dde2e8] bg-[#f2f4f7] text-[#5f6b78]',
};

function StatusPill({ status, label }: { status: DetailStatus; label: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold ${STATUS_CLS[status]}`}
    >
      {label}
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
  const source: AgentTaskSource = task.source ?? 'human';
  return (
    <article className="rounded-xl border border-[#e7dfd1] bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-[#7e6a4e]">
          {taskKindLabel(task.task_kind as AgentTaskKind)}
        </span>
        <span className="rounded border border-[#eadfce] bg-[#fdfaf4] px-1.5 py-0.5 text-[10px] text-[#8a6530]">
          {AGENT_TASK_SOURCE_LABEL[source]}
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

// ---------- 页面 ----------

export function DigitalStaffDetailPage() {
  const { uiStyle } = useUiStyle();
  const [tab, setTab] = useState('overview');
  const { id } = useParams();
  const navigate = useNavigate();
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
  const isSelfBuilt = entry?.process === 'custom';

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

  /**
   * 召唤：把员工（可带一个场景）放进 /chat 输入框，由用户自己开口。
   * 系统里没有「为新对话开专属路由」这回事，所以文案不写「已开始对话」。
   */
  const summon = useCallback(
    (sceneLabel?: string) => {
      if (!entry) return;
      useSummonIntentStore.getState().request({
        kind: 'employee',
        id: entry.profile_id,
        roleId: entry.role_id,
        taskKind: taskKindForRole(entry.role_id),
        name: entry.name,
        title: entry.title,
        ...(entry.avatar_url ? { avatar: entry.avatar_url } : {}),
        ...(sceneLabel ? { defaultBrief: `想请你帮我做「${sceneLabel}」：` } : {}),
      });
      navigate('/chat');
    },
    [entry, navigate],
  );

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

  const cards = entry.capability_cards ?? [];
  const settingBlocks = entry.setting_blocks ?? [];
  const boundaryYes = entry.boundary_yes ?? [];
  const boundaryNo = entry.boundary_no ?? [];
  const hasAnyBoundary = boundaryYes.length > 0 || boundaryNo.length > 0;

  return (
    <div data-neo-phase3={uiStyle === 'neo' ? 'employee-detail' : undefined} className="min-h-full bg-[#f7f4ee]">
      <PageShell
        title={displayName}
        subtitle={`${entry.title} · ${PROCESS_LABEL[entry.process] ?? ''}`}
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
                className="size-11 rounded-xl object-cover object-top ring-1 ring-[#e7dfd1]"
              />
            ) : (
              <span
                className="grid size-11 place-items-center rounded-xl text-xl ring-1 ring-[#e7dfd1]"
                style={{ backgroundColor: `${entry.avatar_color ?? '#9a7a4d'}1f` }}
                aria-hidden
              >
                {entry.avatar_emoji || '🤖'}
              </span>
            )}
          </>
        }
        meta={
          entry.hero_status?.key === 'partial' ? null : entry.hero_status ? (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${STATUS_CLS[entry.hero_status.key]}`}
            >
              {entry.hero_status.label}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-1 text-[10px] font-semibold text-[#756d62] ring-1 ring-inset ring-[#e7dfd1]">
              <span className="size-1.5 rounded-full bg-[#c2b093]" />
              {isSelfBuilt ? '自建智能体' : '工具未接入'}
            </span>
          )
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
          {/* Hero：一句话定位 + 唯一主按钮（原型 .hero） */}
          <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4 sm:p-5">
            <p className="max-w-[640px] text-[13px] leading-6 text-[#51483b]">
              {entry.tagline || entry.blurb || '—（名册未填写职责说明）'}
            </p>
            <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
              <Button
                size="sm"
                className="h-9 bg-[#9a6b32] px-4 text-xs hover:bg-[#805626]"
                onClick={() => summon()}
              >
                <Sparkles className="mr-1.5 size-3.5" />
                叫它来帮忙
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-9 border-[#e7dfd1] bg-white text-xs text-[#756d62]"
                onClick={() => setTab('runs')}
              >
                看它干过的活
              </Button>
              <span className="text-[10px] text-[#9b8d79]">
                跳到对话，把它放进输入框由你开口；不代发第一句
              </span>
            </div>
          </section>

          <Tabs value={tab} onValueChange={setTab} className="space-y-4">
            <TabsList
              variant="line"
              className="h-auto w-full justify-start gap-5 overflow-x-auto border-b border-[#e7dfd1]"
            >
              <TabsTrigger value="overview" className="h-9 flex-none gap-1.5">
                <Bot className="size-3.5" />
                能做什么
              </TabsTrigger>
              <TabsTrigger value="runs" className="h-9 flex-none gap-1.5">
                <Clock3 className="size-3.5" />
                执行记录
              </TabsTrigger>
              <TabsTrigger value="insights" className="h-9 flex-none gap-1.5">
                <Brain className="size-3.5" />
                经验沉淀
                {draftInsights.length > 0 && (
                  <span className="ml-0.5 rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                    {draftInsights.length}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>
            <NeoContentFrame enabled={uiStyle === 'neo'}>

              <TabsContent value="overview" className="space-y-4">
                {/* 主结构：岗位 = 能力菜单；自建 = 设定说明；无工具 = 如实说明 */}
                {isSelfBuilt ? (
                  <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4">
                    <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#29251f]">
                      <Bot className="size-4 text-[#aa7a3f]" />
                      你当初是怎么设定它的
                    </h2>
                    <p className="mt-1.5 text-[10px] leading-5 text-[#9b8d79]">
                      这是你自己创建的智能体，系统没有给它绑定业务工具；能力取决于下面这几段设定。
                    </p>
                    <div className="mt-3 space-y-2.5">
                      {settingBlocks.map((block) => (
                        <details
                          key={block.key}
                          className="rounded-xl border border-[#f0e9dd] bg-[#fffdf9] px-3.5 py-2.5"
                          open={block.key === 'identity'}
                        >
                          <summary className="cursor-pointer text-[11px] font-semibold text-[#8a6530]">
                            {block.label}
                            {!block.content.trim() && (
                              <span className="ml-1.5 font-normal text-[#9b8d79]">（未填写）</span>
                            )}
                          </summary>
                          <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-6 text-[#51483b]">
                            {block.content.trim() || '未填写'}
                          </p>
                        </details>
                      ))}
                    </div>
                  </section>
                ) : cards.length > 0 ? (
                  <section>
                    <div className="mb-2.5 flex items-baseline gap-2.5">
                      <h2 className="text-sm font-semibold text-[#29251f]">它能帮你做这些</h2>
                      <span className="text-[11px] text-[#9b8d79]">按你的场景挑，不用懂编号</span>
                      <span className="h-px flex-1 bg-[#e7dfd1]" />
                    </div>
                    <div className="space-y-3">
                      {cards.map((card, index) => (
                        <article
                          key={card.label}
                          className="flex flex-col gap-2.5 rounded-xl border border-[#e7dfd1] bg-white p-3.5 sm:flex-row sm:gap-4 sm:p-4"
                        >
                          <div className="shrink-0 pt-0.5 text-[11px] font-bold tracking-wide text-[#c2b093]">
                            {String(index + 1).padStart(2, '0')}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-[13px] font-semibold text-[#29251f]">{card.label}</h3>
                              <StatusPill status={card.status} label={card.status_label} />
                            </div>
                            <p className="mt-2 text-[11px] leading-6 text-[#51483b]">
                              <span className="text-[#9b8d79]">你给它：</span>
                              {card.give}
                              <br />
                              <span className="text-[#9b8d79]">它还你：</span>
                              {card.back}
                            </p>
                            <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-dashed border-[#f0e9dd] pt-2.5">
                              {card.tools.map((tool) => {
                                const blocked = tool.display.startsWith('—');
                                if (blocked) {
                                  return (
                                    <span key={tool.display} className="text-[10px] leading-5 text-[#9b8d79]">
                                      {tool.display}
                                    </span>
                                  );
                                }
                                const usable = tool.status === 'ready';
                                return (
                                  <span
                                    key={tool.display}
                                    className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] ${
                                      usable
                                        ? 'border border-[#e7dfd1] bg-[#faf7f1] text-[#756d62]'
                                        : 'border border-dashed border-[#e7dfd1] bg-[#fbfaf8] text-[#9b8d79]'
                                    }`}
                                    title={tool.techRef ? `实现名：${tool.techRef}` : undefined}
                                  >
                                    <span
                                      className={`size-1.5 rounded-full ${usable ? 'bg-[#2f6852]' : 'bg-[#cbbfa9]'}`}
                                    />
                                    {tool.display}
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                          <div className="shrink-0 self-start sm:self-center">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-8 border-[#dcc19a] bg-white px-3 text-[11px] text-[#9a6b32] hover:bg-[#fffdf9]"
                              onClick={() => summon(card.label)}
                            >
                              用它聊这个
                            </Button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                ) : (
                  <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4">
                    <h2 className="text-sm font-semibold text-[#29251f]">这个岗位还没有接入可执行工具</h2>
                    <p className="mt-2 text-[11px] leading-6 text-[#756d62]">
                      它的定位和专长还在，但暂时没有能替它跑腿的系统或资料库。
                      <br />
                      你可以先跟它聊（它会基于经验给判断），或者让小秘书帮它排一下要接什么。
                    </p>
                    <Button
                      size="sm"
                      className="mt-3 h-8 bg-[#9a6b32] px-3 text-[11px] hover:bg-[#805626]"
                      onClick={() => summon()}
                    >
                      叫它来帮忙
                    </Button>
                  </section>
                )}

                {/* 可信度 + 边界（原型 .two） */}
                <section>
                  <div className="mb-2.5 flex items-baseline gap-2.5">
                    <h2 className="text-sm font-semibold text-[#29251f]">你该知道的</h2>
                    <span className="h-px flex-1 bg-[#e7dfd1]" />
                  </div>
                  <div className="grid gap-3 lg:grid-cols-2">
                    <div className="rounded-xl border border-[#e7dfd1] bg-white p-4">
                      <h3 className="text-xs font-semibold text-[#29251f]">它干过什么（真实台账）</h3>
                      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-3">
                        {[
                          { label: '累计派发', value: activity ? `${activity.totals.all}` : '—' },
                          { label: '近 30 天', value: activity ? `${activity.totals.last30d}` : '—' },
                          { label: '已回复', value: activity ? `${activity.totals.replied}` : '—' },
                          { label: '参会次数', value: activity ? `${activity.totals.meetings}` : '—' },
                        ].map((metric) => (
                          <div key={metric.label} className="min-w-[68px]">
                            <b className="block text-lg leading-tight text-[#302a23]">{metric.value}</b>
                            <span className="text-[10px] text-[#9b8d79]">{metric.label}</span>
                          </div>
                        ))}
                      </div>
                      <p className="mt-3 text-[10px] leading-5 text-[#9b8d79]">
                        数字来自真实派发台账（人派、自动化触发、智能体转交都记），无记录显示 —，不编造。
                        点「看它干过的活」看逐条。
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#e7dfd1] bg-white p-4">
                      <h3 className="text-xs font-semibold text-[#29251f]">边界（它不会替你做主）</h3>
                      <div className="mt-3 space-y-1.5">
                        {boundaryYes.map((line) => (
                          <div key={line} className="flex gap-2 text-[11px] leading-5 text-[#51483b]">
                            <span className="shrink-0 font-bold text-[#2f6852]">✓</span>
                            <span>{line}</span>
                          </div>
                        ))}
                        {boundaryNo.map((line) => (
                          <div key={line} className="flex gap-2 text-[11px] leading-5 text-[#51483b]">
                            <span className="shrink-0 font-bold text-[#9a6b32]">×</span>
                            <span>{line}</span>
                          </div>
                        ))}
                        {!hasAnyBoundary && (
                          <p className="text-[11px] text-[#9b8d79]">—（名册未提供边界说明）</p>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                {/* 岗位档案：保留原有字段（擅长能力 / 兼任视角 / 授权与边界），不占首屏 */}
                {!isSelfBuilt && (
                  <section className="grid gap-3 lg:grid-cols-3">
                    <div className="rounded-xl border border-[#e7dfd1] bg-white p-4">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#29251f]">
                        <Sparkles className="size-3.5 text-[#aa7a3f]" />
                        擅长能力
                      </h3>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {(entry.tags
                          ? entry.tags.split(',').map((t) => t.trim()).filter(Boolean)
                          : entry.meeting_skills
                        ).map((capability) => (
                          <span
                            key={capability}
                            className="rounded-md border border-[#eadfce] bg-[#fffdf9] px-2 py-1 text-[10px] text-[#7e6a4e]"
                          >
                            {capability}
                          </span>
                        ))}
                        {!entry.tags && entry.meeting_skills.length === 0 && (
                          <span className="text-[11px] text-[#9b8d79]">—（名册暂未标注能力标签）</span>
                        )}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e7dfd1] bg-white p-4">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#29251f]">
                        <Users className="size-3.5 text-[#aa7a3f]" />
                        兼任视角
                      </h3>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {entry.meeting_skills.length > 0 ? (
                          entry.meeting_skills.map((skill) => (
                            <span
                              key={skill}
                              className="rounded-md border border-[#eadfce] bg-[#fffdf9] px-2 py-1 text-[10px] text-[#7e6a4e]"
                            >
                              {skill}
                            </span>
                          ))
                        ) : (
                          <span className="text-[11px] text-[#9b8d79]">—（无兼任）</span>
                        )}
                      </div>
                      {entry.meeting_label && (
                        <p className="mt-2 text-[10px] leading-5 text-[#9b8d79]">
                          {entry.meeting_label}（同一人兼任，业务与专家视角都由他出）
                        </p>
                      )}
                    </div>
                    <div className="rounded-xl border border-[#e7dfd1] bg-white p-4">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#29251f]">
                        <ShieldCheck className="size-3.5 text-[#2f6852]" />
                        授权与边界
                      </h3>
                      <p className="mt-2 text-[10px] leading-5 text-[#756d62]">
                        逐岗位的授权配置（可见数据范围 / 允许动作）在「高级配置 → 智能体档案」里维护，
                        页面不重复展示，也不编造。真实权限过滤在检索前执行，无权资产不会进入结果。
                      </p>
                    </div>
                  </section>
                )}

                {/* 折叠：排障用的实现名（默认收起；编号全页不保留） */}
                <details className="overflow-hidden rounded-xl border border-[#e7dfd1] bg-white">
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-[11px] text-[#756d62]">
                    <span className="text-[#9b8d79]">›</span>
                    内部对照：排障用的实现名与配置入口（可能过时，业务用户可忽略）
                  </summary>
                  <div className="border-t border-[#f0e9dd] px-4 py-3 text-[11px] leading-6 text-[#756d62]">
                    {entry.internal?.tools && (
                      <div className="flex gap-1.5">
                        <span className="shrink-0 text-[#9b8d79]">工具实现：</span>
                        <code className="rounded bg-[#f6f2ea] px-1.5 py-0.5 text-[10.5px] text-[#7e6a4e]">
                          {entry.internal.tools}
                        </code>
                      </div>
                    )}
                    {entry.internal?.config && (
                      <div className="mt-1 flex gap-1.5">
                        <span className="shrink-0 text-[#9b8d79]">配置入口：</span>
                        <span>{entry.internal.config}</span>
                      </div>
                    )}
                    <div className="mt-1 flex gap-1.5">
                      <span className="shrink-0 text-[#9b8d79]">台账口径：</span>
                      <span>
                        自 2026-09-27 起累积；人派、自动化触发、智能体转交都记，未送达也如实记；来源不明的不记。
                      </span>
                    </div>
                    <div className="mt-1 flex gap-1.5">
                      <span className="shrink-0 text-[#9b8d79]">编号声明：</span>
                      <span>本页不显示能力编号——编号随能力台账调整，会漂移；内部对账留在后端。</span>
                    </div>
                  </div>
                </details>

                <p className="text-center text-[10px] leading-6 text-[#9b8d79]">
                  岗位职责、擅长能力、兼任视角、授权与边界、执行记录、经验沉淀均保留；
                  <br />
                  「发起任务」表单已下线，改由「叫它来帮忙 / 用它聊这个」召唤到对话（与团队页一致）。
                </p>

                {activityError && (
                  <div className="rounded-xl border border-dashed border-[#e0b4a8] bg-white/70 p-3 text-center text-[11px] text-[#9b5a45]">
                    <p>{activityError}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-2 h-7 border-[#dfd2bf] bg-white text-[11px]"
                      onClick={() => void loadActivity()}
                    >
                      <RefreshCw className="mr-1 size-3" />
                      重试
                    </Button>
                  </div>
                )}
              </TabsContent>

              {/* 执行记录：真实派发台账 */}
              <TabsContent value="runs" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] leading-5 text-[#9b8d79]">
                    所有派给它的活都会记在这里——你召唤后发出第一句、自动化规则触发、其他智能体转交。
                    执行过程和产出在 AI 工作台会话里。
                  </p>
                  <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400">
                    真实派发台账 · 从 2026-09-27 起累积
                  </span>
                </div>

                {!ledgerRoleId && (
                  <div className="rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 px-4 py-10 text-center text-xs leading-6 text-[#8f826f]">
                    这个链接是旧版地址，认不出具体岗位，所以查不到台账。
                    <br />
                    请从「数字员工团队」页点进对应岗位查看执行记录。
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
                    点「叫它来帮忙」，在对话里跟{displayName}说第一句话，这里就会出现真实记录。
                  </div>
                )}

                {activity && activity.tasks.length > 0 && (
                  <>
                    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#e7dfd1] bg-white px-4 py-3 text-[11px] text-[#756d62]">
                      <span>
                        累计 <strong className="text-[#29251f]">{activity.totals.all}</strong> 次
                      </span>
                      <span>
                        近 30 天 <strong className="text-[#29251f]">{activity.totals.last30d}</strong> 次
                      </span>
                      <span>
                        已回复 <strong className="text-[#29251f]">{activity.totals.replied}</strong> 次
                      </span>
                      <span className="ml-auto">
                        最近派发：{activity.totals.last_task_at ? formatMoment(activity.totals.last_task_at) : '—'}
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
                    <p className="text-[10px] leading-5 text-[#9b8d79]">{activity.note}</p>
                  </>
                )}
              </TabsContent>

              {/* 经验沉淀：从执行记录提炼 → 人工采纳 → 已采纳自动带入召唤 */}
              <TabsContent value="insights" className="space-y-3">
                <p className="text-[11px] leading-5 text-[#9b8d79]">
                  在「执行记录」里对已回复的任务点「沉淀经验」，会把那次任务的上下文提炼成可复用经验；
                  你采纳后，{displayName}下次被召唤或加入专家团协作时会自动带上这些经验。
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
                    <p className="text-xs font-semibold text-[#8a6530]">待你确认（{draftInsights.length}）</p>
                    {draftInsights.map((it) => (
                      <div key={it.id} className="rounded-xl border border-[#ecd9b0] bg-[#fdf9ef] px-4 py-3">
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
                      <div key={it.id} className="rounded-xl border border-[#d5e2d5] bg-[#f4faf4] px-4 py-3">
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                          {it.kind_label}
                        </span>
                        <p className="mt-2 text-xs leading-5 text-[#51483b]">{it.content}</p>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>
            </NeoContentFrame>
          </Tabs>
        </main>
      </PageShell>
    </div>
  );
}
