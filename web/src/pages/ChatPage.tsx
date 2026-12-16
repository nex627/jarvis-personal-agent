import { tenantBrandName } from '@/config/tenant';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useUiStyle } from '../hooks/useUiStyle';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  BellRing,
  Bot,
  BriefcaseBusiness,
  CheckCircle2,
  CheckSquare,
  ClipboardCheck,
  FolderKanban,
  LogOut,
  PanelLeft,
  Plus,
  Sparkles,
  UserCog,
  Users,
} from 'lucide-react';
import { useChatStore } from '../stores/chat';
import { useAuthStore } from '../stores/auth';
import { useGroupsStore } from '../stores/groups';
import { ChatView } from '../components/chat/ChatView';
import { ChatGroupItem } from '../components/chat/ChatGroupItem';
import { DeleteWorkspaceDialog } from '../components/chat/DeleteWorkspaceDialog';
import { AgentWorkspaceGroup } from '../components/layout/AgentWorkspaceGroup';
import { ConfirmDialog } from '../components/common';
import { CreateContainerDialog } from '../components/chat/CreateContainerDialog';
import { RenameDialog } from '../components/chat/RenameDialog';
import { EmojiAvatar } from '../components/common/EmojiAvatar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useSwipeBack } from '../hooks/useSwipeBack';
import { useClearWorkspace } from '../hooks/useClearWorkspace';
import { type GroupEntry, compareByLastActivity } from '../utils/group-utils';
import {
  getAgentNavigationTargets,
  getPrimaryAgentWorkspaceRows,
  groupWorkspacesByAgent,
  isAgentSectionCollapsible,
  partitionAgentWorkspaceSections,
} from '../utils/agent-product';
import { useDeleteWorkspace } from '../hooks/useDeleteWorkspace';
import { useBusinessStore } from '../stores/business';
import { NeoWorkspaceHeader } from '../components/chat/NeoWorkspaceHeader';
import { ChatLayoutToggle } from '../components/chat/ChatLayoutToggle';
import { useSessionPanelStore } from '../stores/session-panel';

const TASK_KIND_LABEL = {
  work: '待办',
  approval: '审批',
  notice: '通知',
} as const;

function formatTaskDue(dueAt: string | null) {
  if (!dueAt) return '未设置截止时间';
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return '截止时间待确认';
  return `${date.getMonth() + 1}月${date.getDate()}日截止`;
}

export function ChatPage() {
  const { uiStyle } = useUiStyle();
  const { groupFolder } = useParams<{ groupFolder?: string }>();
  const navigate = useNavigate();
  /** 列表页「写标书/查重」跳转带入的预填提示词（?ask=...），只做输入框预填、不自动发送 */
  const [chatSearch] = useSearchParams();
  const initialAsk = chatSearch.get('ask') || undefined;
  // 窄 selector：整 store 订阅会让整个页面跟着流式输出每帧重渲染。
  const groups = useChatStore((s) => s.groups);
  const currentGroup = useChatStore((s) => s.currentGroup);
  const selectGroup = useChatStore((s) => s.selectGroup);
  const loadGroups = useChatStore((s) => s.loadGroups);
  const togglePin = useChatStore((s) => s.togglePin);
  const todos = useBusinessStore((s) => s.todos);
  const todosLoading = useBusinessStore((s) => s.todosLoading);
  const overdueTodoIds = useBusinessStore((s) => s.overdueTodoIds);
  const loadTodos = useBusinessStore((s) => s.loadTodos);
  const updateTodo = useBusinessStore((s) => s.updateTodo);
  const {
    clearState,
    clearLoading,
    openClear,
    closeClear,
    handleClearConfirm,
  } = useClearWorkspace();
  const [createOpen, setCreateOpen] = useState(false);
  const [renameState, setRenameState] = useState({
    open: false,
    jid: '',
    name: '',
  });
  const {
    deleteState,
    deleteLoading,
    openDelete,
    closeDelete,
    handleDeleteConfirm,
  } = useDeleteWorkspace({
    onDeleted: () => navigate('/chat', { replace: true }),
  });
  const user = useAuthStore((s) => s.user);
  const appearance = useAuthStore((s) => s.appearance);
  const userInitial = (user?.display_name ||
    user?.username ||
    '?')[0].toUpperCase();

  const routeGroupJid = useMemo(() => {
    if (!groupFolder) return null;
    const entry =
      Object.entries(groups).find(
        ([jid, info]) =>
          info.folder === groupFolder &&
          jid.startsWith('web:') &&
          !!info.is_home,
      ) ||
      Object.entries(groups).find(
        ([jid, info]) => info.folder === groupFolder && jid.startsWith('web:'),
      ) ||
      Object.entries(groups).find(([_, info]) => info.folder === groupFolder);
    return entry?.[0] || null;
  }, [groupFolder, groups]);
  const runnerStates = useGroupsStore((s) => s.runnerStates);
  const hasGroups = Object.keys(groups).length > 0;

  // 移动端唯一的工作区列表入口：桌面侧边栏改为条件挂载后，/chat 落地页
  // 不再有其他组件触发 loadGroups（store 内部有 in-flight 去重，桌面端
  // 与侧边栏的并发调用只会发一个请求）。
  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  useEffect(() => {
    void loadTodos({ status: 'open', scope: 'mine' });
  }, [loadTodos]);

  const taskSummary = useMemo(() => {
    const counts = { work: 0, approval: 0, notice: 0 };
    const open = todos.filter((todo) => todo.status === 'open');
    for (const todo of open) counts[todo.kind] += 1;
    return { counts, open, visible: open.slice(0, 3) };
  }, [todos]);

  // Mobile and desktop share the same Agent-first navigation contract.
  const agentSections = useMemo(() => {
    const entries: GroupEntry[] = Object.entries(groups).map(([jid, info]) => ({
      jid,
      ...info,
    }));
    entries.sort(compareByLastActivity);
    const home = entries.find((entry) => entry.is_my_home);
    const defaultAgentId = home?.agent_profile_id || '__default__';
    const prioritized = [...entries].sort((a, b) => {
      if (a.is_my_home) return -1;
      if (b.is_my_home) return 1;
      return Number(!!b.pinned_at) - Number(!!a.pinned_at);
    });
    return groupWorkspacesByAgent(prioritized, defaultAgentId);
  }, [groups]);
  const agentPartitions = useMemo(
    () => partitionAgentWorkspaceSections(agentSections),
    [agentSections],
  );
  const hasAnyGroup = agentSections.length > 0;
  const workspaceCount = Object.keys(groups).length;
  const sessionPanelOpen = useSessionPanelStore((s) => s.open);

  // Sync URL param to store selection. No auto-redirect to home container —
  // users land on the welcome screen and choose a container manually.
  useEffect(() => {
    if (!groupFolder) return;
    if (routeGroupJid && currentGroup !== routeGroupJid) {
      selectGroup(routeGroupJid);
      return;
    }
    if (hasGroups && !routeGroupJid) {
      // Group not found — may be newly created (task workspace). Retry once after refresh.
      loadGroups().then(() => {
        const freshGroups = useChatStore.getState().groups;
        const found = Object.entries(freshGroups).find(
          ([jid, info]) =>
            info.folder === groupFolder && jid.startsWith('web:'),
        );
        if (found) {
          selectGroup(found[0]);
        } else {
          navigate('/chat', { replace: true });
        }
      });
    }
  }, [
    groupFolder,
    routeGroupJid,
    hasGroups,
    currentGroup,
    selectGroup,
    navigate,
    loadGroups,
  ]);

  const activeGroupJid = groupFolder ? routeGroupJid : currentGroup;
  useEffect(() => {
    if (uiStyle !== 'neo' || groupFolder || currentGroup) return;
    const home = Object.entries(groups).find(([, g]) => g.is_my_home);
    if (home) selectGroup(home[0]);
  }, [uiStyle, groupFolder, currentGroup, groups, selectGroup]);
  const chatViewRef = useRef<HTMLDivElement>(null);

  const handleBackToList = () => {
    navigate('/chat');
  };

  useSwipeBack(chatViewRef, handleBackToList);

  const renderMobileAgentSection = (
    section: (typeof agentSections)[number],
  ) => {
    const { directGroup, workspaces } = getAgentNavigationTargets(section);
    return (
      <AgentWorkspaceGroup
        key={section.id}
        agentId={section.id}
        name={section.name}
        collapsible={isAgentSectionCollapsible(section)}
        workspaceCount={workspaces.length}
        workspaceNames={workspaces.map((workspace) => workspace.name)}
        runningCount={
          section.items.filter((item) => runnerStates[item.jid] === 'running')
            .length
        }
        isDirectActive={
          !!directGroup?.is_my_home && directGroup.jid === currentGroup
        }
        containsActiveWorkspace={section.items.some(
          (item) => item.jid === currentGroup,
        )}
        onSelect={() => {
          if (!directGroup) return;
          selectGroup(directGroup.jid);
          navigate(`/chat/${directGroup.folder}?sessions=1`);
        }}
        onRebuild={
          directGroup?.is_my_home && directGroup.can_modify
            ? () => openClear(directGroup.jid, section.name)
            : undefined
        }
      >
        {workspaces.map((workspace) => (
          <ChatGroupItem
            key={workspace.jid}
            jid={workspace.jid}
            name={workspace.name}
            folder={workspace.folder}
            lastMessage={workspace.lastMessage}
            isActive={currentGroup === workspace.jid}
            isHome={false}
            isPinned={!!workspace.pinned_at}
            isRunning={runnerStates[workspace.jid] === 'running'}
            canModify={workspace.can_modify}
            onSelect={(jid, folder) => {
              selectGroup(jid);
              navigate(`/chat/${folder}?sessions=1`);
            }}
            onRename={(jid, name) => setRenameState({ open: true, jid, name })}
            onClearHistory={openClear}
            onDelete={openDelete}
            onTogglePin={(jid) => void togglePin(jid)}
          />
        ))}
      </AgentWorkspaceGroup>
    );
  };

  const renderMobilePrimaryAgentWorkspaces = (
    section: (typeof agentSections)[number],
  ) => {
    const workspaces = getPrimaryAgentWorkspaceRows(section);
    const selectWorkspace = (jid: string, folder: string) => {
      selectGroup(jid);
      navigate(`/chat/${folder}?sessions=1`);
    };

    return (
      <div data-hc-primary-agent-workspaces={section.id}>
        {workspaces.map((workspace) => (
          <ChatGroupItem
            key={workspace.jid}
            jid={workspace.jid}
            name={workspace.name}
            folder={workspace.folder}
            lastMessage={workspace.lastMessage}
            isActive={currentGroup === workspace.jid}
            isHome={!!workspace.is_my_home}
            isPinned={!!workspace.pinned_at}
            isRunning={runnerStates[workspace.jid] === 'running'}
            canModify={workspace.can_modify}
            onSelect={selectWorkspace}
            onRename={(jid, name) => setRenameState({ open: true, jid, name })}
            onClearHistory={openClear}
            onDelete={openDelete}
            onTogglePin={(jid) => void togglePin(jid)}
          />
        ))}
      </div>
    );
  };

  return (
    <div
      data-neo-workbench={uiStyle === 'neo' ? '' : undefined}
      data-classic-chat=""
      className="h-full flex flex-col bg-muted/30"
    >
      {/* neo 皮肤把 [data-neo-workbench] 强制成 column（neo-business.css），
          所以横向结构必须由这层内层容器承担，不能直接挂在根节点上。 */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      {/* 经典版桌面工作区栏。
          结构只由「工作台版本」决定，不再看 uiStyle 视觉皮肤：否则 classic 皮肤
          靠全局侧栏、neo 皮肤靠页面内栏，任意一条改动都会让工作区入口再次消失。
          （全局侧栏在 /chat* 下已不再挂工作区列表，见 UnifiedSidebar。）
          移动端隐藏，走下面的整屏列表。 */}
      <aside
        data-classic-workspace-rail
        aria-label="工作区列表"
        className="hidden h-full w-[220px] shrink-0 flex-col border-r border-border/70 bg-surface/40 md:flex"
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
          <BriefcaseBusiness className="size-4 text-[#8b6333]" />
          <span className="text-[13px] font-semibold">工作区</span>
          <span className="text-[11px] text-muted-foreground">
            {workspaceCount}
          </span>
          <div className="ml-auto flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => useSessionPanelStore.getState().toggle()}
              aria-pressed={sessionPanelOpen}
              title={sessionPanelOpen ? '收起对话列表' : '展开对话列表'}
              aria-label={sessionPanelOpen ? '收起对话列表' : '展开对话列表'}
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <PanelLeft className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              title="新建工作区"
              aria-label="新建工作区"
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Plus className="size-3.5" />
            </button>
          </div>
        </div>

        {/* 第二行：版本切换。220px 放不下完整分段控件，单独占一行，
            保证经典版里一眼能看到「房间版」入口。 */}
        <div className="shrink-0 border-b border-border/70 px-3 py-2">
          <ChatLayoutToggle className="w-full justify-center" />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {!hasAnyGroup ? (
            <div className="px-3 py-8 text-center text-[11.5px] leading-relaxed text-muted-foreground">
              暂无工作区
              <br />
              点右上角 + 新建
            </div>
          ) : (
            <>
              {agentPartitions.primary && (
                <section aria-labelledby="classic-primary-agent-heading">
                  <h2
                    id="classic-primary-agent-heading"
                    className="px-3 pb-1 pt-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground"
                  >
                    默认服务 · {agentPartitions.primary.name}
                  </h2>
                  {renderMobilePrimaryAgentWorkspaces(agentPartitions.primary)}
                </section>
              )}
              {agentPartitions.custom.length > 0 && (
                <section
                  aria-labelledby="classic-custom-agent-heading"
                  className="mt-3 border-t border-border/60 pt-2"
                >
                  <h2
                    id="classic-custom-agent-heading"
                    className="px-3 pb-1 pt-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground"
                  >
                    其他数字员工
                  </h2>
                  {agentPartitions.custom.map(renderMobileAgentSection)}
                </section>
              )}
            </>
          )}
        </div>

        <div className="shrink-0 border-t border-border/60 px-3 py-2 text-[10.5px] leading-relaxed text-muted-foreground">
          工作区保存对话、资料和记忆
        </div>
      </aside>

      {/* 手机端工作区入口。进入某个工作区后不再重复一条顶部条：
          当前工作区名称、返回和对话列表开关由 ChatView 顶栏承担。 */}
      {uiStyle === 'neo' && !groupFolder && (
        <div className="md:hidden">
          <NeoWorkspaceHeader groups={groups} activeJid={activeGroupJid} onCreate={() => setCreateOpen(true)} onSelect={(jid,folder) => { selectGroup(jid); navigate(`/chat/${folder}`); }} onRename={(jid,name) => setRenameState({open:true,jid,name})} onClear={openClear} onDelete={openDelete} onPin={(jid) => void togglePin(jid)} />
        </div>
      )}
      {/* Mobile workspace list when no group selected */}
      {!groupFolder && uiStyle !== 'neo' && (
        <div className="block md:hidden w-full overflow-y-auto">
          {/* Mobile header: horizontal logo + actions */}
          <div className="flex items-center gap-3 px-4 pt-5 pb-3">
            <div className="flex items-center gap-2">
              <img
                src={`${import.meta.env.BASE_URL}icons/brand-mark.png`}
                alt={tenantBrandName()}
                className="h-8 w-8 flex-shrink-0"
              />
              <span className="text-[22px] font-black tracking-[0.02em] leading-none whitespace-nowrap bg-gradient-to-r from-[#D4A853] via-[#8B6EC8] to-[#4ECDC4] bg-clip-text text-transparent select-none">{tenantBrandName()}</span>
            </div>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="grid h-10 w-10 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              title="新建工作区"
              aria-label="新建工作区"
            >
              <Plus className="h-5 w-5" />
            </button>
            <Popover>
              <PopoverTrigger asChild>
                <button
                  className="rounded-full hover:ring-2 hover:ring-brand-200 transition-all cursor-pointer"
                  aria-label="用户菜单"
                >
                  <EmojiAvatar
                    imageUrl={user?.avatar_url}
                    emoji={user?.avatar_emoji}
                    color={user?.avatar_color}
                    fallbackChar={userInitial}
                    size="md"
                    className="w-8 h-8"
                  />
                </button>
              </PopoverTrigger>
              <PopoverContent side="bottom" align="end" className="w-44 p-1">
                <div className="px-3 py-2 text-xs font-medium text-muted-foreground truncate border-b border-border mb-1">
                  {user?.display_name || user?.username}
                </div>
                <button
                  onClick={() => navigate('/settings?tab=profile')}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md hover:bg-accent text-foreground cursor-pointer"
                >
                  <UserCog className="w-4 h-4" /> 个人设置
                </button>
                <button
                  onClick={() => navigate('/usage')}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md hover:bg-accent text-foreground cursor-pointer"
                >
                  <BarChart3 className="w-4 h-4" /> 用量统计
                </button>
                <button
                  onClick={async () => {
                    await useAuthStore.getState().logout();
                    navigate('/login');
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md hover:bg-destructive/10 text-destructive cursor-pointer"
                >
                  <LogOut className="w-4 h-4" /> 退出登录
                </button>
              </PopoverContent>
            </Popover>
          </div>
          <div className="px-4 pb-3">
            <button
              type="button"
              onClick={() => navigate('/todo-center')}
              className="flex w-full items-center gap-3 rounded-xl border border-[#e1d5c4] bg-white px-3.5 py-3 text-left"
            >
              <span className="grid size-9 place-items-center rounded-lg bg-[#f2e8d9] text-[#94652f]">
                <CheckSquare className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">我的任务</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  待办 {taskSummary.counts.work} · 审批{' '}
                  {taskSummary.counts.approval} · 通知{' '}
                  {taskSummary.counts.notice}
                </span>
              </span>
              <ArrowRight className="size-4 text-muted-foreground" />
            </button>
          </div>
          {hasAnyGroup ? (
            <div className="px-2 pb-nav-safe">
              {agentPartitions.primary && (
                <section aria-labelledby="mobile-primary-agent-heading">
                  <h2
                    id="mobile-primary-agent-heading"
                    className="px-3 pb-1 pt-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground"
                  >
                    默认服务 · {agentPartitions.primary.name}
                  </h2>
                  {renderMobilePrimaryAgentWorkspaces(agentPartitions.primary)}
                </section>
              )}
              {agentPartitions.custom.length > 0 && (
                <section
                  aria-labelledby="mobile-custom-agent-heading"
                  className="mt-4 border-t border-border/60 pt-3"
                >
                  <h2
                    id="mobile-custom-agent-heading"
                    className="px-3 pb-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground"
                  >
                    其他数字员工
                  </h2>
                  {agentPartitions.custom.map(renderMobileAgentSection)}
                </section>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center h-64 px-4">
              <div className="flex items-center gap-2.5 mb-6">
                <img
                  src={`${import.meta.env.BASE_URL}icons/brand-mark.png`}
                  alt={tenantBrandName()}
                  className="h-12 w-12 flex-shrink-0"
                />
                <span className="text-[32px] font-black tracking-[0.02em] leading-none whitespace-nowrap bg-gradient-to-r from-[#D4A853] via-[#8B6EC8] to-[#4ECDC4] bg-clip-text text-transparent select-none">{tenantBrandName()}</span>
              </div>
              <p className="text-muted-foreground text-sm">
                暂无工作区，点击右上角创建
              </p>
            </div>
          )}
        </div>
      )}

      {/* Chat View - Desktop: visible when active group exists, Mobile: only in detail route */}
      {activeGroupJid ? (
        <div
          ref={chatViewRef}
          className={uiStyle === 'neo' ? 'nb-chat-container' : `${groupFolder ? 'flex-1 min-w-0 h-full overflow-hidden md:pt-4' : 'hidden md:block flex-1 min-w-0 h-full overflow-hidden md:pt-4'}`}
        >
          <ChatView
            groupJid={activeGroupJid}
            onBack={handleBackToList}
            initialDraft={initialAsk}
          />
        </div>
      ) : (
        <div className={uiStyle === 'neo' ? 'nb-workspace-empty' : 'relative mt-5 mr-5 mb-0 ml-3 hidden flex-1 items-center justify-center overflow-y-auto rounded-t-3xl bg-[#f7f4ee] px-8 py-10 md:flex'}>
          <div className="w-full max-w-4xl">
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#decfb9] bg-white px-3 py-1.5 text-xs font-medium text-[#8b6333]">
              <Sparkles className="size-3.5" />
              {appearance?.appName || tenantBrandName()} · AI 工作台
            </div>
            <h2 className="max-w-2xl text-3xl font-bold leading-tight text-[#29251f]">
              从一个工作区开始，持续推进你的业务目标
            </h2>
            <p className="mt-3 max-w-2xl text-sm leading-7 text-[#756d62]">
              工作区保存会话、资料、记忆和成果；数字员工提供岗位能力。你可以独立创建工作区，执行中随时邀请员工协作。
            </p>

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#94652f] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#7d5225]"
              >
                <Plus className="size-4" />
                新建工作区
              </button>
              <button
                type="button"
                onClick={() => navigate('/digital-staff')}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#d9ccb9] bg-white px-4 text-sm font-medium text-[#51483b] transition-colors hover:border-[#b88d54]"
              >
                <Bot className="size-4 text-[#94652f]" />
                查看数字员工团队
                <ArrowRight className="size-3.5" />
              </button>
            </div>

            <div className="mt-9 grid grid-cols-3 gap-3">
              {[
                {
                  icon: FolderKanban,
                  title: '工作区',
                  text: '承载一个持续目标，以及相关会话、文件、记忆和成果。',
                },
                {
                  icon: BriefcaseBusiness,
                  title: '数字员工',
                  text: '提供岗位、知识和工具能力，同一员工可以服务多个工作区。',
                },
                {
                  icon: Users,
                  title: '协作方式',
                  text: '总管负责日常推进，遇到专项问题时临时邀请其他员工。',
                },
              ].map((item) => (
                <div
                  key={item.title}
                  className="rounded-2xl border border-[#e5dbcd] bg-white p-4 shadow-[0_4px_18px_rgba(79,62,38,0.05)]"
                >
                  <div className="mb-3 grid size-9 place-items-center rounded-xl bg-[#f2e8d9] text-[#94652f]">
                    <item.icon className="size-4.5" />
                  </div>
                  <h3 className="text-sm font-bold text-[#332e27]">
                    {item.title}
                  </h3>
                  <p className="mt-1.5 text-xs leading-5 text-[#82786b]">
                    {item.text}
                  </p>
                </div>
              ))}
            </div>

            <section className="mt-4 overflow-hidden rounded-2xl border border-[#e5dbcd] bg-white shadow-[0_4px_18px_rgba(79,62,38,0.05)]">
              <div className="flex items-center gap-3 border-b border-[#eee6da] px-4 py-3.5">
                <span className="grid size-9 place-items-center rounded-xl bg-[#f2e8d9] text-[#94652f]">
                  <CheckSquare className="size-4" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-[#332e27]">{uiStyle === 'neo' ? '待办中心' : '我的任务'}</h3>
                  <p className="text-[11px] text-[#8a8073]">
                    工作台统一汇总待办、审批和通知
                  </p>
                </div>
                <div className="ml-auto hidden items-center gap-4 text-xs text-[#756d62] sm:flex">
                  <span className="inline-flex items-center gap-1">
                    <CheckCircle2 className="size-3.5 text-[#9a6b32]" />待办{' '}
                    {taskSummary.counts.work}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <ClipboardCheck className="size-3.5 text-[#9a6b32]" />审批{' '}
                    {taskSummary.counts.approval}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <BellRing className="size-3.5 text-[#9a6b32]" />通知{' '}
                    {taskSummary.counts.notice}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/todo-center')}
                  className="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-[#8a5d2a] hover:text-[#6f461d]"
                >
                  查看全部 <ArrowRight className="size-3.5" />
                </button>
              </div>
              <div className="divide-y divide-[#f0e9df]">
                {taskSummary.visible.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center gap-3 px-4 py-3"
                  >
                    <span
                      className={`size-2 shrink-0 rounded-full ${
                        overdueTodoIds.includes(task.id)
                          ? 'bg-red-500'
                          : task.priority === 'urgent' || task.priority === 'high'
                            ? 'bg-amber-500'
                            : 'bg-[#9c8f7d]'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-[#40382e]">
                        {task.title}
                      </div>
                      <div className="mt-0.5 text-[10px] text-[#948878]">
                        {TASK_KIND_LABEL[task.kind]} · {formatTaskDue(task.due_at)}
                      </div>
                    </div>
                    {task.kind === 'work' ? (
                      <button
                        type="button"
                        onClick={() =>
                          void updateTodo(task.id, { status: 'done' })
                        }
                        className="rounded-lg border border-[#ded2c1] px-2.5 py-1.5 text-[11px] font-medium text-[#665b4d] hover:border-[#aa7a3f] hover:text-[#8a5d2a]"
                      >
                        标记完成
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => navigate('/todo-center')}
                        className="rounded-lg border border-[#ded2c1] px-2.5 py-1.5 text-[11px] font-medium text-[#665b4d] hover:border-[#aa7a3f] hover:text-[#8a5d2a]"
                      >
                        去处理
                      </button>
                    )}
                  </div>
                ))}
                {!todosLoading && taskSummary.visible.length === 0 ? (
                  <div className="px-4 py-5 text-center text-xs text-[#8a8073]">
                    当前没有需要处理的任务
                  </div>
                ) : null}
                {todosLoading && taskSummary.visible.length === 0 ? (
                  <div className="px-4 py-5 text-center text-xs text-[#8a8073]">
                    正在加载任务…
                  </div>
                ) : null}
              </div>
            </section>
          </div>
        </div>
      )}
      </div>
      {/* 房间列表已并入 WorkbenchPage 的唯一导航（2026-11-09）。
          本页是 /chat-classic 的备用页面，保持原样、不再插入房间栏，
          避免与 /chat 出现两套不同形态的导航。 */}
      <ConfirmDialog
        open={clearState.open}
        onClose={closeClear}
        onConfirm={handleClearConfirm}
        title="重建工作区"
        message={`确认重建工作区「${clearState.name}」吗？这会永久删除全部聊天记录、上下文、所有子对话及其消息、工作目录文件，以及该工作区的全部 Memory（含版本历史、遗忘记录和 ${tenantBrandName()} 称呼偏好）；Home 还会重置首次唤醒状态。关联定时任务会停止并移入回收站，运行历史保留；持久化目录 (data/extra/) 保留。此操作不可撤销。`}
        confirmText="确认重建"
        cancelText="取消"
        confirmVariant="danger"
        loading={clearLoading}
      />
      <RenameDialog
        open={renameState.open}
        jid={renameState.jid}
        currentName={renameState.name}
        onClose={() => setRenameState({ open: false, jid: '', name: '' })}
      />
      <DeleteWorkspaceDialog
        state={deleteState}
        onClose={closeDelete}
        onConfirm={handleDeleteConfirm}
        loading={deleteLoading}
      />
      <CreateContainerDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(jid, folder) => {
          selectGroup(jid);
          navigate(`/chat/${folder}?sessions=1`);
        }}
      />
    </div>
  );
}
