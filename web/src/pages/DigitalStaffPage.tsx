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
import { staffToolStrip } from '../utils/staff-tool-label';
import { NeoTeamWorkspace } from '../components/NeoTeamWorkspace';
import { PageShell } from '../components/layout/PageShell';
import { Link, useNavigate } from 'react-router-dom';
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
  filterDirectoryEntries,
  groupDirectorySections,
  useTeamDirectory,
  type DirectoryEntry,
} from '../hooks/useTeamDirectory';
import { useSectionSpy } from '../hooks/useSectionSpy';
import { useBotGroupsStore } from '../stores/bot-groups';
import type { NeoExpertTeam } from '../components/NeoTeamWorkspace';
import { ExpertTeamTemplates } from '../components/digital-staff/ExpertTeamTemplates';
import { useCreateTeamFromTemplate } from '../hooks/useCreateTeamFromTemplate';
import { templateCoverRole } from '../config/expert-team-templates';
import { useSummonIntentStore } from '../stores/summon-intent';
import type { SummonSelection } from '../components/chat/SummonPicker';
import type { ExpertTeamTemplate } from '../config/expert-team-templates';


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
  onInvoke,
}: {
  entry: DirectoryEntry;
  busy: boolean;
  onInvoke: (entry: DirectoryEntry) => void;
}) {
  const tool = staffToolStrip(entry);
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
          <h3 className="truncate text-[15px] font-bold text-[#29251f]">
            {entry.name}
          </h3>
          <p className="mt-0.5 truncate text-[11px] text-[#9a7a4d]">
            {entry.title}
          </p>
          {/* 一句话职责：名册原文（后端 blurb），不重写 */}
          <p className="mt-2 line-clamp-3 text-xs leading-5 text-[#756d62]">
            {entry.blurb}
          </p>
          {/* 已接工具中文名（docs/229）：只列 ready，有几个列几个，不省略 */}
          <div className="mt-1.5 flex flex-wrap gap-1">
            {tool.labels.map((label) => (
              <span
                key={label}
                className={`rounded border px-1.5 py-px text-[10px] leading-4 ${
                  tool.fallback
                    ? 'border-dashed border-[#e7dfd1] text-[#b5a894]'
                    : 'border-[#e7dfd1] bg-[#faf7f1] text-[#8a6b42]'
                }`}
              >
                {label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-auto flex gap-2 border-t border-[#eee7dc] p-3">
        <Button
          size="sm"
          variant="outline"
          className="h-8 flex-1 border-[#dfd2bf] text-xs"
          asChild
        >
          <Link to={`/digital-staff/${entry.role_id}`}>查看详情</Link>
        </Button>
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
          叫它来帮忙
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
  // 环节不再做「筛选」，改成页内分区 + 锚点条（docs/194 §4）：
  // 39 位按环节排开一屏滑完，不用点 9 次筛选。旧的 ?tab= 链接落地即「全部」，
  // URL 不再承载筛选状态（真要定位，页面内点锚点即可）。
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
    () => filterDirectoryEntries(all, 'all', query),
    [all, query],
  );
  /** 经典版分区（neo 版在组件内部按同一份 groupDirectorySections 切）。 */
  const sections = useMemo(
    () => groupDirectorySections(filtered, processGroups),
    [filtered, processGroups],
  );
  const { activeKey, jumpTo, bind } = useSectionSpy(
    sections.map((s) => s.key),
  );

    /**
   * 「叫它来帮忙」= 进新建对话页，并在「专家」标签里预选这位数字员工（docs/228，纯前端）。
   * 旧做法写 summon-intent 再跳 /chat 输入框 chip，实测 chip 会因输入框重挂载丢失、
   * 且落点是已有会话而非新对话。现改为直接带 profile 参数跳 /chat/new。
   * profile_id 与 /api/agent-profiles 的 id 同构（owner_uuid::role_id），无需映射。
   * 不代发第一句：用户开口发出第一句后才由新建对话页建会话。
   */
  const handleSummon = useCallback(
    (entry: DirectoryEntry) => {
      navigate(`/chat/new?profile=${encodeURIComponent(entry.profile_id)}`);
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
      <NeoTeamWorkspace
        isAdmin={isAdmin}
        busyId={busyId}
        entries={filtered}
        processGroups={processGroups}
        query={query}
        setQuery={setQuery}
        loading={loading}
        error={error}
        onRetry={load}
        onInvoke={(entry) => void handleSummon(entry)}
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
                placeholder="找人或找活，如「报价」「领英」"
                className="h-9 border-[#dfd5c7] bg-[#fcfbf8] pl-9"
              />
            </div>
            {/* 环节从筛选改成锚点（docs/194 §4）：点击滚动定位，不做排除式筛选 */}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => jumpTo('all')}
                aria-current={activeKey === 'all' ? 'true' : undefined}
                className={`shrink-0 rounded-lg border px-3 py-2 text-xs transition-colors ${activeKey === 'all' ? 'border-[#9a6b32] bg-[#9a6b32] text-white' : 'border-[#e4dacb] bg-white text-[#756d62] hover:border-[#ba9866]'}`}
              >
                全部
                <span className="ml-1 text-[10px] opacity-80">{filtered.length}</span>
              </button>
              {sections.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => jumpTo(s.key)}
                  aria-current={activeKey === s.key ? 'true' : undefined}
                  className={`shrink-0 rounded-lg border px-3 py-2 text-xs transition-colors ${activeKey === s.key ? 'border-[#9a6b32] bg-[#9a6b32] text-white' : 'border-[#e4dacb] bg-white text-[#756d62] hover:border-[#ba9866]'}`}
                >
                  {s.label}
                  <span className="ml-1 text-[10px] opacity-80">{s.items.length}</span>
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
          <div className="space-y-5">
            {sections.map((section) => (
              <section
                key={section.key}
                id={`g-${section.key}`}
                data-section={section.key}
                ref={bind(section.key)}
                className="scroll-mt-20"
              >
                <header className="mb-2.5 flex items-baseline gap-2.5 px-0.5">
                  <h2 className="text-sm font-bold text-[#29251f]">
                    {section.label}
                  </h2>
                  {section.hint && (
                    <span className="text-[11px] text-[#9b8d79]">
                      {section.hint}
                    </span>
                  )}
                  <span className="ml-auto text-[11px] text-[#a29787]">
                    {section.items.length} 位
                  </span>
                </header>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {section.items.map((entry) => (
                    <EmployeeCard
                      key={entry.profile_id}
                      entry={entry}
                      busy={busyId === entry.profile_id}
                      onInvoke={(target) => void handleSummon(target)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-[#d8cbb9] bg-white/70 py-14 text-center text-sm text-[#8f826f]">
            {query.trim()
              ? '没有匹配的同事。换个说法试试，或清空搜索。'
              : '名册里还没有人。'}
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
