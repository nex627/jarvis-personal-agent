import { tenantBrandName } from '@/config/tenant';
// 数字员工团队 — 外贸经营团队视图；底层执行继续复用 HappyClaw agent-bridge。
//
// 2026-09-27 改版（刘总拍板，只改经典版）：
// ① 名册改读后端真实数据（GET /api/bot-groups/team-directory）——不再是前端写死的 14 人。
// ② 顶部四个数字改成真实编制数（原先的「今日完成/待处理/异常」是编好的固定值，已去掉）。
// ③ 卡片不再编造执行统计；没有真人头像的用 emoji 角色牌。
// ④ 编制合并：原先日常岗位与会议角色是两套（财务/销售/市场/采购/法务/物流各有两个身份），
//    现已合并成一套 18 人编制——9 个会议角色并入对应岗位（卡片标「兼 XX」），
//    只剩会议主持人/策划/工艺技术/品质 4 个专家角色。
// Neo 版与经典版共用同一份真实名册（hooks/useTeamDirectory），不再有前端写死的名册。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { NeoTeamWorkspace } from '../components/NeoTeamWorkspace';
import { PageShell } from '../components/layout/PageShell';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Bot,
  BrainCircuit,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  UserRound,
  Users,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuthStore } from '../stores/auth';
import {
  DIRECTORY_TABS,
  capabilityChips,
  filterDirectoryEntries,
  useTeamDirectory,
  type DirectoryEntry,
  type DirectoryProcess,
  type DirectoryTabKey,
} from '../hooks/useTeamDirectory';
import { useBotGroupsStore } from '../stores/bot-groups';
import type { NeoExpertTeam } from '../components/NeoTeamWorkspace';
import { ExpertTeamTemplates } from '../components/digital-staff/ExpertTeamTemplates';
import { useCreateTeamFromTemplate } from '../hooks/useCreateTeamFromTemplate';
import { templateCoverRole } from '../config/expert-team-templates';
import { useSummonIntentStore } from '../stores/summon-intent';
import type { SummonSelection } from '../components/chat/SummonPicker';
import type { ExpertTeamTemplate } from '../config/expert-team-templates';
import { taskKindForRole } from '../services/team-directory';

/** 名册分组（与 hook 导出同一份，避免两处口径漂移）。 */
const SOURCE_TABS = DIRECTORY_TABS;
type SourceKey = DirectoryTabKey;

/**
 * 分组徽标：按**业务环节**着色（2026-11-05 起）。
 *
 * 原按 staff/expert 身份分，但两类在模型、策略、工具、入会资格上完全一致，
 * 只有提示词深浅不同 —— 身份标签对用户没有信息量，改成业务环节后
 * 一眼能看出「这个人在外贸流程的哪一段」。
 */
const PROCESS_BADGE: Record<
  DirectoryProcess,
  { label: string; cls: string }
> = {
  marketing: { label: '获客营销', cls: 'bg-[#eaf2fb] text-[#2f5d8a] ring-[#cfe0f0]' },
  sales: { label: '销售报价', cls: 'bg-[#fdf0e6] text-[#8a5a2f] ring-[#efd9c3]' },
  supply: { label: '供应链采购', cls: 'bg-[#eef3ee] text-[#3f6a45] ring-[#d3e3d6]' },
  production: { label: '生产品控', cls: 'bg-[#fdf3e0] text-[#8a6530] ring-[#e9d6b4]' },
  fulfillment: { label: '履约单证', cls: 'bg-[#eef3f7] text-[#41617a] ring-[#d5e2ec]' },
  finance: { label: '财务风控', cls: 'bg-[#f3f0e8] text-[#6d6254] ring-[#e2dccd]' },
  service: { label: '客户服务', cls: 'bg-[#fbeef2] text-[#8a3f57] ring-[#eed2db]' },
  platform: { label: '内部支撑', cls: 'bg-[#f2f0fa] text-[#5a4f8a] ring-[#ded9f0]' },
  custom: { label: '自建智能体', cls: 'bg-[#f2f0fa] text-[#5a4f8a] ring-[#ded9f0]' },
};

/** 没有真人头像时用的 emoji 角色牌。 */
function EmojiAvatar({ entry }: { entry: DirectoryEntry }) {
  return (
    <div
      className="grid h-40 w-32 shrink-0 place-items-center rounded-2xl text-4xl ring-1 ring-[#e7dfd1]"
      style={{ backgroundColor: `${entry.avatar_color ?? '#9a7a4d'}1f` }}
      aria-hidden
    >
      <span>{entry.avatar_emoji || '🤖'}</span>
    </div>
  );
}

function EmployeeCard({
  entry,
  busy,
  onDetail,
  onInvoke,
}: {
  entry: DirectoryEntry;
  busy: boolean;
  onDetail: (entry: DirectoryEntry) => void;
  onInvoke: (entry: DirectoryEntry) => void;
}) {
  const badge = PROCESS_BADGE[entry.process];
  const chips = capabilityChips(entry.tags, 3);
  // 只有业务数字员工有详情档案；会议专家与自建智能体直接发起协作。
  const hasDetail = entry.process !== 'custom';
  return (
    <article className="flex flex-col overflow-hidden rounded-2xl border border-[#e7dfd1] bg-white shadow-[0_3px_16px_rgba(88,72,46,0.06)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#cda86d] hover:shadow-[0_10px_28px_rgba(88,72,46,0.12)]">
      <div className="flex gap-4 p-4">
        {entry.avatar_url ? (
          <div className="relative h-40 w-32 shrink-0 overflow-hidden rounded-2xl bg-[#f2ece2] ring-1 ring-[#e7dfd1]">
            <img
              src={entry.avatar_url}
              alt={entry.name}
              className="h-full w-full object-cover object-top"
            />
          </div>
        ) : (
          <EmojiAvatar entry={entry} />
        )}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="truncate text-[15px] font-bold text-[#29251f]">
              {entry.name}
            </h3>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ring-1 ring-inset ${badge.cls}`}
            >
              {badge.label}
            </span>
            {/* 合并徽标：这个岗位还兼着哪个专家视角（合并前是另一个人） */}
            {entry.meeting_label && (
              <span className="rounded-full bg-[#eef3f7] px-1.5 py-0.5 text-[9px] font-semibold text-[#41617a] ring-1 ring-inset ring-[#d5e2ec]">
                {entry.meeting_label}
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11px] text-[#9a7a4d]">
            {entry.title}
          </p>
          <p className="mt-2 line-clamp-3 text-xs leading-5 text-[#756d62]">
            {entry.blurb}
          </p>
        </div>
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-4 pb-3">
          {chips.map((chip) => (
            <span
              key={chip}
              className="rounded-md border border-[#eadfce] bg-[#fffdf9] px-2 py-1 text-[10px] text-[#7e6a4e]"
            >
              {chip}
            </span>
          ))}
        </div>
      )}
      <div className="mt-auto flex gap-2 border-t border-[#eee7dc] p-3">
        {hasDetail && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 flex-1 border-[#dfd2bf] text-xs"
            onClick={() => onDetail(entry)}
          >
            查看详情
          </Button>
        )}
        <Button
          size="sm"
          className="h-8 flex-1 bg-[#9a6b32] text-xs text-white hover:bg-[#ab7c40]"
          disabled={busy}
          onClick={() => onInvoke(entry)}
        >
          {busy ? (
            <Loader2 className="mr-1 size-3.5 animate-spin" />
          ) : (
            <Sparkles className="mr-1 size-3.5" />
          )}
          {entry.process === 'custom' ? '找他开会' : '发起任务'}
        </Button>
      </div>
    </article>
  );
}

export function DigitalStaffPage() {
  const { uiStyle } = useUiStyle();
  const isAdmin = useAuthStore((state) => state.user?.role === 'admin');
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // 分组选择落到 URL（?tab=expert）：
  //   ① 左栏点一下就有"真的跳转"——地址栏变化、可用浏览器后退
  //   ② 刷新/分享链接不会丢当前分组
  // 只接受白名单 key，脏参数一律当「全部」。
  const [searchParams, setSearchParams] = useSearchParams();
  const sourceFromUrl = searchParams.get('tab') as SourceKey | null;
  const initialSource: SourceKey = DIRECTORY_TABS.some((t) => t.key === sourceFromUrl)
    ? (sourceFromUrl as SourceKey)
    : 'all';
  const [source, setSource] = useState<SourceKey>(initialSource);
  const changeSource = useCallback(
    (key: SourceKey) => {
      setSource(key);
      const next = new URLSearchParams(searchParams);
      if (key === 'all') next.delete('tab');
      else next.set('tab', key);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );
  // 召唤不再有网络往返（只投意图 + 跳转），busy 恒为 null；保留 prop 侧签名不动
  const busyId: string | null = null;


  // ── 专家团：真实团队列表（GET /api/bot-groups），本页只做展示与入口 ──
  const storeGroups = useBotGroupsStore((s) => s.groups);
  const loadGroups = useBotGroupsStore((s) => s.loadGroups);
  const groupsLoading = useBotGroupsStore((s) => s.loading);
  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);
  const expertTeams = useMemo<NeoExpertTeam[]>(
    () =>
      storeGroups.map((g) => ({
        id: g.id,
        name: g.name,
        description: g.description ?? '',
        memberCount: g.member_count ?? g.bot_count ?? 0,
      })),
    [storeGroups],
  );

  // 模板建团（原小组件逻辑抽到 hook，经典版与 neo 版共用一个入口）
  // onCreated 只用来记下新团 id：专家团「召唤」需要它做 summon 目标。
  const createdGroupIdRef = useRef<string | null>(null);
  const {
    resolveRole: resolveTemplateRole,
    createFromTemplate,
    creatingKey: creatingTemplateKey,
  } = useCreateTeamFromTemplate((groupId) => {
    createdGroupIdRef.current = groupId;
  });

  // 名册：与员工详情页共用同一个 hook（单一数据源）
  const {
    directory,
    entries: all,
    processGroups,
    loading,
    error,
    reload: load,
  } = useTeamDirectory();

  const filtered = useMemo(
    () => filterDirectoryEntries(all, source, query),
    [all, source, query],
  );

  /**
   * 「召唤」= 把人放进聊天输入框等我说话（带 summon chip），**不再直接开一段对话**。
   * 用户心智：召唤是「请这个人来」，不是「替我发第一条消息」——所以只投递意图，
   * 由 MessageInput 挂载时消费（见 stores/summon-intent）。
   */
  const handleSummon = useCallback(
    (entry: DirectoryEntry) => {
      const selection: SummonSelection = {
        kind: 'employee',
        id: entry.profile_id,
        roleId: entry.role_id,
        taskKind: taskKindForRole(entry.role_id),
        name: entry.name,
        title: entry.title,
        ...(entry.avatar_url ? { avatar: entry.avatar_url } : {}),
      };
      useSummonIntentStore.getState().request(selection);
      navigate('/chat');
    },
    [navigate],
  );

  /**
   * 专家团「召唤」= 先把这套班底建成真实团队（要 group id 与成员），
   * 再把整个团队作为 summon 目标放进输入框；仍不替用户发消息。
   */
  const handleSummonTeam = useCallback(
    async (tpl: ExpertTeamTemplate) => {
      // 同名团已存在就复用，避免反复召唤堆出多个「全面体检团」
      const existing = expertTeams.find((g) => g.name === tpl.name);
      let groupId: string | null = existing?.id ?? null;
      if (!groupId) {
        createdGroupIdRef.current = null;
        await createFromTemplate(tpl);
        groupId = createdGroupIdRef.current;
      }
      if (!groupId) return; // 建团失败：hook 里已经 toast 过，不重复打扰
      const members = tpl.roles
        .map((roleId) => all.find((e) => e.role_id === roleId))
        .filter((e): e is NonNullable<typeof e> => Boolean(e))
        .map((e) => ({
          name: e.name,
          title: e.title,
          ...(e.avatar_url ? { avatar: e.avatar_url } : {}),
        }));
      // 团队 chip 的头像 = 卡片封面那位（班子第二位），保证"卡上是谁、chip 就是谁"
      const coverEntry = all.find((e) => e.role_id === templateCoverRole(tpl));
      const selection: SummonSelection = {
        kind: 'team',
        id: groupId,
        name: tpl.name,
        title: tpl.tagline,
        ...(coverEntry?.avatar_url ? { avatar: coverEntry.avatar_url } : {}),
        members,
      };
      useSummonIntentStore.getState().request(selection);
      navigate('/chat');
    },
    [all, createFromTemplate, expertTeams, navigate],
  );

  if (uiStyle === 'neo') {
    return (
      <>
        <NeoTeamWorkspace
        isAdmin={isAdmin}
        busyId={busyId}
        entries={filtered}
        entriesAll={all}
        tab={source}
        onTab={changeSource}
        query={query}
        setQuery={setQuery}
        loading={loading}
        error={error}
        onRetry={load}
        onInvoke={(entry) => void handleSummon(entry)}
        onDetail={(entry) => navigate(`/digital-staff/${entry.role_id}`)}
        teams={expertTeams}
        teamsLoading={groupsLoading}
        templatePanel={
          <ExpertTeamTemplates
            hasExistingTeams={expertTeams.length > 0}
            resolveRole={resolveTemplateRole}
            onSummon={(tpl) => void handleSummonTeam(tpl)}
            creatingKey={creatingTemplateKey}
          />
        }
        />
      </>
    );
  }

  const totals = directory?.totals ?? {
    all: 0,
    roster: 0,
    selfBuilt: 0,
    byProcess: {},
  };
  /** 有人的业务环节数（不写死 8，空环节不吹牛） */
  const processCount = processGroups.filter((g) => g.entries.length > 0).length;
  const metrics = [
    {
      label: '编制人数',
      value: totals.roster,
      hint: '位（不含自建）',
      icon: Bot,
    },
    {
      label: '业务环节',
      value: processCount,
      hint: '个分组',
      icon: Layers,
    },
    {
      label: '可开会商',
      value: all.filter((e) => e.can_meet).length,
      hint: '位',
      icon: BrainCircuit,
    },
    {
      label: '自建智能体',
      value: totals.selfBuilt,
      hint: '位',
      icon: Wrench,
    },
  ];

  return (
    <div className="min-h-full bg-[#f7f4ee]">
      {/* 3 个动作按钮原样保留：asChild+Link 的两个不能改成 onClick+navigate
          （会丢新标签页/中键语义） */}
      <PageShell
        title="数字员工团队"
        subtitle="管道管件外贸：获客、报价、跟单、单证、财务与经营协同"
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              className="h-8 border-[#dfd2bf] bg-white text-xs"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw
                className={`mr-1 size-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              刷新名册
            </Button>
            {isAdmin && (
              <Button
                size="sm"
                variant="outline"
                className="h-8 border-[#dfd2bf] bg-white text-xs"
                asChild
              >
                <Link to="/agent-profiles">
                  <Settings2 className="mr-1 size-3.5" />
                  团队设置
                </Link>
              </Button>
            )}
          </>
        }
      />
      <div className="px-4 pt-6 lg:px-6">
      <div className="mx-auto max-w-7xl">
      <main className="space-y-4">
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {metrics.map((metric) => (
            <div
              key={metric.label}
              className="rounded-xl border border-[#e7dfd1] bg-white p-3.5"
            >
              <div className="flex items-center justify-between text-[11px] text-[#8f826f]">
                {metric.label}
                <metric.icon className="size-3.5 text-[#aa7a3f]" />
              </div>
              <div className="mt-2 flex items-end gap-1.5">
                <strong className="text-2xl leading-none text-[#302a23]">
                  {metric.value}
                </strong>
                <span className="text-[10px] text-[#a29787]">
                  {metric.hint}
                </span>
              </div>
            </div>
          ))}
        </section>

        {/* ── 专家团：我的团队（GET /api/bot-groups）+ 预设班底直接铺在页面上 ── */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Users className="size-4 text-[#9a6b32]" />
            <h2 className="text-sm font-bold text-[#29251f]">专家团</h2>
            <span className="text-[10px] text-[#9b8d79]">
              把多位数字员工打包成一支班子，在对话里一键召唤
            </span>
          </div>
          {groupsLoading ? (
            <div className="rounded-xl border border-dashed border-[#d8cbb9] bg-white/70 py-8 text-center text-xs text-[#8f826f]">
              <Loader2 className="mr-1.5 inline size-3.5 animate-spin" />
              正在读取专家团…
            </div>
          ) : expertTeams.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#d8cbb9] bg-white/70 px-3 py-2 text-[11px] leading-5 text-[#8f826f]">
              
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {expertTeams.map((team) => (
                <article
                  key={team.id}
                  className="flex flex-col rounded-xl border border-[#e7dfd1] bg-white p-3.5"
                >
                  <h3 className="text-sm font-semibold text-[#29251f]">{team.name}</h3>
                  <p className="mt-0.5 text-[11px] leading-4 text-[#8f826f]">
                    {team.description || '未填写目标'}
                  </p>
                  <span className="mt-2 text-[10px] text-[#a29787]">
                    {team.memberCount} 位成员
                  </span>
                </article>
              ))}
            </div>
          )}
          {/* 预设班底：模板卡直接铺在页面里（塞弹窗等于白做，用户看不到就等于没恢复） */}
          <ExpertTeamTemplates
            hasExistingTeams={expertTeams.length > 0}
            resolveRole={resolveTemplateRole}
            onSummon={(tpl) => void handleSummonTeam(tpl)}
            creatingKey={creatingTemplateKey}
          />
        </section>

        <section className="rounded-2xl border border-[#e7dfd1] bg-white p-3.5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1 lg:max-w-sm">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#aa9c89]" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索岗位、职责或能力"
                className="h-9 border-[#dfd5c7] bg-[#fcfbf8] pl-9"
              />
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1 lg:pb-0">
              {SOURCE_TABS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => changeSource(item.key)}
                  className={`shrink-0 rounded-lg border px-3 py-2 text-xs transition-colors ${source === item.key ? 'border-[#9a6b32] bg-[#9a6b32] text-white' : 'border-[#e4dacb] bg-white text-[#756d62] hover:border-[#ba9866]'}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="text-xs text-[#9b8d79]">
              {loading ? '加载中…' : `共 ${filtered.length} 位`}
            </span>
          </div>
        </section>

        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 py-14 text-sm text-[#8f826f]">
            <Loader2 className="size-4 animate-spin" />
            正在读取团队名册…
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-dashed border-[#e0b4a8] bg-white/70 py-14 text-center text-sm text-[#9b5a45]">
            <p>{error}</p>
            <Button
              size="sm"
              variant="outline"
              className="mt-3 border-[#dfd2bf] bg-white text-xs"
              onClick={() => void load()}
            >
              <RefreshCw className="mr-1 size-3.5" />
              重试
            </Button>
          </div>
        ) : filtered.length ? (
          <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((entry) => (
              <EmployeeCard
                key={entry.profile_id}
                entry={entry}
                busy={busyId === entry.profile_id}
                onDetail={(target) =>
                  navigate(`/digital-staff/${target.role_id}`)
                }
                onInvoke={(target) => void handleSummon(target)}
              />
            ))}
          </section>
        ) : (
          <div className="rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 py-14 text-center text-sm text-[#8f826f]">
            没有匹配的智能体，请调整搜索或分类。
          </div>
        )}

        <section className="rounded-2xl border border-[#e7dfd1] bg-white p-4 text-xs leading-6 text-[#756d62]">
          <div className="flex items-center gap-1.5 font-semibold text-[#51483b]">
            <UserRound className="size-3.5 text-[#aa7a3f]" />
            名册说明
          </div>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            <li>
              一套编制 {totals.roster} 人，按外贸业务流程分成 {processCount} 个环节
              （获客营销 → 销售报价 → 供应链采购 → 生产品控 → 履约单证 → 财务风控 →
              客户服务 → 内部支撑）；另有 {totals.selfBuilt} 位自建智能体，
              本页共列出 {totals.all} 位。
            </li>
            <li>
              这里不再区分「员工 / 专家」：两类在模型、运行策略、可用工具与入会资格上
              完全一致，只有提示词详略不同，按身份分反而找不到人。想知道某位擅长什么，
              看他所属的业务环节与卡片上的能力标签。
            </li>
            <li>
              日常岗位与会议角色已合并成一套编制：原先「财务/销售/市场运营/供应链/法务/
              战略顾问/产品设计/物流交付/电商运营」在名册上有两个身份，现已并入对应的
              数字员工（卡片上标「兼 XX」）——出门做业务、进屋开会都是同一个人。
            </li>
            <li>
              编制由平台预置，设定按管道管件外贸行业口径编写；在「团队设置」里可以查看与调整。
            </li>
            <li>
              所有岗位的工作范围限定在法兰、管件及配套件（标准、材质、压力等级、
              密封面、报关归类、单证与贸易条款），业务数据以 ERP / CRM 与邮件记录为准。
            </li>
            <li>
              {tenantBrandName()}（你的主智能体）不在本名册里——它是你的对话入口，不是团队岗位。
            </li>
            <li>
              本页只展示编制与职责；每个岗位真实派过多少活、开过几次会，在各自详情页的
              「执行记录」里按台账展示。
            </li>
          </ul>
        </section>
      </main>
      </div>
      </div>

    </div>
  );
}
