import { tenantBrandName, sceneBrandName } from '@/config/tenant';
import { useState, useMemo, useEffect } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import {
  Plus,
  ChevronDown,
  Settings as SettingsIcon,
} from 'lucide-react';
import { useChatStore } from '../../stores/chat';
import { useAuthStore } from '../../stores/auth';
import { useBillingStore } from '../../stores/billing';
import { useCreditsStore } from '../../stores/credits';
import { useBusinessStore } from '../../stores/business';
import { useGroupsStore } from '../../stores/groups';
import { useClearWorkspace } from '../../hooks/useClearWorkspace';
import { ConfirmDialog } from '@/components/common';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ChatGroupItem } from '../chat/ChatGroupItem';
import { DeleteWorkspaceDialog } from '../chat/DeleteWorkspaceDialog';
import { AgentWorkspaceGroup } from './AgentWorkspaceGroup';
import { CreateContainerDialog } from '../chat/CreateContainerDialog';
import { RenameDialog } from '../chat/RenameDialog';
import { SkeletonCardList } from '@/components/common/Skeletons';
import { cn } from '@/lib/utils';
import { filterNavGroups, filterTopNavItems, groupBySection, settingsNavItem } from './nav-items';
import { UserCard } from './UserCard';
import { compareByLastActivity } from '../../utils/group-utils';
import {
  getAgentNavigationTargets,
  getPrimaryAgentWorkspaceRows,
  groupWorkspacesByAgent,
  isAgentSectionCollapsible,
  partitionAgentWorkspaceSections,
} from '../../utils/agent-product';
import { useDeleteWorkspace } from '../../hooks/useDeleteWorkspace';
import { withBasePath } from '../../utils/url';
import { useUiStyle } from '../../hooks/useUiStyle';
import { useBusinessTodoBadge } from '../../hooks/useBusinessTodoBadge';
import { NeoNavigation } from './NeoNavigation';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { useOrgStore } from '../../stores/org';
import { useActiveOrgRole } from '@/hooks/useActiveOrgRole';

export function UnifiedSidebar() {
  const location = useLocation();
  const navigate = useNavigate();

  const user = useAuthStore((s) => s.user);
  const appearance = useAuthStore((s) => s.appearance);
  // 智能组织场域（/chat）的品牌名覆盖为「三施智能组织」，其余场域用配置的 appName
  const brandName = sceneBrandName(location.pathname, appearance?.appName || undefined);
  const billingEnabled = useBillingStore((s) => s.billingEnabled);
  const creditsEnabled = useCreditsStore((s) => s.status?.creditsEnabled === true);
  // 多席位：org 上下文（orgRole/orgPlan）注入导航过滤（组织管理入口/免费版海关隐藏）
  const orgRole = useOrgStore((s) => s.overview?.orgRole ?? null);
  const orgPlan = useOrgStore((s) => s.overview?.plan ?? null);
  const orgOverviewLoaded = useOrgStore((s) => s.overviewLoaded);
  const loadOrgOverview = useOrgStore((s) => s.loadOverview);
  const { uiStyle } = useUiStyle();
  // 判据：我在**当前这个组**里是不是群主/管理员（组织像群组之后，
  // 引擎的全局 role 不再等于「能管组织」）。
  const activeOrg = useActiveOrgRole();
  const isAdmin = activeOrg.loading ? user?.role === 'admin' : activeOrg.isAdmin;
  const orgCtx = { orgRole, orgPlan };
  const navGroups = useMemo(
    () => filterNavGroups(billingEnabled, isAdmin, creditsEnabled, orgCtx),
    [billingEnabled, isAdmin, creditsEnabled, orgRole, orgPlan],
  );
  const topItems = useMemo(
    () => filterTopNavItems(billingEnabled, isAdmin, creditsEnabled, orgCtx),
    [billingEnabled, isAdmin, creditsEnabled, orgRole, orgPlan],
  );

  // 「待办事项中心」红色待办数徽标 — 进站与每次切页时刷新（轻量 open 计数查询）
  const openTodoCount = useBusinessStore((s) => s.openTodoCount);
  const loadOpenTodoCount = useBusinessStore((s) => s.loadOpenTodoCount);
  useEffect(() => {
    loadOpenTodoCount();
  }, [loadOpenTodoCount, location.pathname]);

  // 订单中心的采购待办红点（business_todos，与上面「待办中心」任务口径分开）
  const orderTodoCount = useBusinessTodoBadge(Boolean(user));

  // 积分开关：进站拉一次（导航条目 requiresCredits 过滤依据）
  const creditsStatusLoaded = useCreditsStore((s) => s.statusLoaded);
  const loadCreditsStatus = useCreditsStore((s) => s.loadStatus);
  useEffect(() => {
    if (!creditsStatusLoaded) void loadCreditsStatus();
  }, [creditsStatusLoaded, loadCreditsStatus]);

  // 组织概览：进站拉一次（orgOwnerOnly/planNotFree 过滤依据；403=成员属正常态）
  useEffect(() => {
    if (!orgOverviewLoaded) void loadOrgOverview();
  }, [orgOverviewLoaded, loadOrgOverview]);

  // 分组折叠状态：点击分组标题切换（禁 hover 展开）。默认全部收起。
  // 【T13①】展开集合持久化 localStorage（key nav-collapsed-groups；刷新后保持）
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('nav-collapsed-groups');
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  });
  // 路由进入某分组下的页面时自动展开该分组
  useEffect(() => {
    const active = navGroups.find((g) =>
      g.items.some((i) => location.pathname.startsWith(i.path)),
    );
    if (active) {
      setOpenGroups((prev) => {
        if (prev.has(active.key)) return prev;
        const next = new Set(prev);
        next.add(active.key);
        return next;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  const [createOpen, setCreateOpen] = useState(false);
  const [renameState, setRenameState] = useState({
    open: false,
    jid: '',
    name: '',
  });
  const {
    clearState,
    clearLoading,
    openClear,
    closeClear,
    handleClearConfirm,
  } = useClearWorkspace();

  // 窄 selector：整 store 订阅会让侧边栏跟着流式输出每帧重渲染。
  const groups = useChatStore((s) => s.groups);
  const currentGroup = useChatStore((s) => s.currentGroup);
  const selectGroup = useChatStore((s) => s.selectGroup);
  const loadGroups = useChatStore((s) => s.loadGroups);
  const loading = useChatStore((s) => s.loading);
  const togglePin = useChatStore((s) => s.togglePin);
  const runnerStates = useGroupsStore((s) => s.runnerStates);
  const {
    deleteState,
    deleteLoading,
    openDelete,
    closeDelete,
    handleDeleteConfirm,
  } = useDeleteWorkspace({
    onDeleted: () => {
      const nextJid = useChatStore.getState().currentGroup;
      const nextFolder = nextJid
        ? useChatStore.getState().groups[nextJid]?.folder
        : null;
      navigate(nextFolder ? `/chat/${nextFolder}` : '/chat');
    },
  });

  // 工作区列表永久展示 → 全路由加载群组数据
  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  const { allGroups, homeGroup } = useMemo(() => {
    const entries = Object.entries(groups).map(([jid, info]) => ({
      jid,
      ...info,
    }));
    entries.sort(compareByLastActivity);
    return {
      allGroups: entries,
      homeGroup: entries.find((entry) => entry.is_my_home) ?? null,
    };
  }, [groups]);

  const defaultAgentId = homeGroup?.agent_profile_id || '__default__';
  const agentSections = useMemo(() => {
    const prioritized = [...allGroups].sort((a, b) => {
      if (a.is_my_home) return -1;
      if (b.is_my_home) return 1;
      return Number(!!b.pinned_at) - Number(!!a.pinned_at);
    });
    return groupWorkspacesByAgent(prioritized, defaultAgentId);
  }, [allGroups, defaultAgentId]);
  const agentPartitions = useMemo(
    () => partitionAgentWorkspaceSections(agentSections),
    [agentSections],
  );

  const handleGroupSelect = (jid: string, folder: string) => {
    selectGroup(jid);
    navigate(`/chat/${folder}`);
  };
  const handleCreated = (jid: string, folder: string) => {
    selectGroup(jid);
    navigate(`/chat/${folder}`);
  };

  const renderAgentSection = (section: (typeof agentSections)[number]) => {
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
          if (directGroup) {
            handleGroupSelect(directGroup.jid, directGroup.folder);
          }
        }}
        onRebuild={
          directGroup?.is_my_home && directGroup.can_modify
            ? () => openClear(directGroup.jid, section.name)
            : undefined
        }
      >
        {workspaces.map((g) => (
          <ChatGroupItem
            key={g.jid}
            jid={g.jid}
            name={g.name}
            folder={g.folder}
            lastMessage={g.lastMessage}
            isActive={currentGroup === g.jid}
            isHome={false}
            isPinned={!!g.pinned_at}
            isRunning={runnerStates[g.jid] === 'running'}
            canModify={g.can_modify}
            onSelect={handleGroupSelect}
            onRename={(jid, name) => setRenameState({ open: true, jid, name })}
            onClearHistory={openClear}
            onDelete={openDelete}
            onTogglePin={(jid) => togglePin(jid)}
          />
        ))}
      </AgentWorkspaceGroup>
    );
  };

  const renderPrimaryAgentWorkspaces = (
    section: (typeof agentSections)[number],
  ) => {
    const workspaces = getPrimaryAgentWorkspaceRows(section);
    return (
      <div data-hc-primary-agent-workspaces={section.id}>
        {workspaces.map((g) => (
          <ChatGroupItem
            key={g.jid}
            jid={g.jid}
            name={g.name}
            folder={g.folder}
            lastMessage={g.lastMessage}
            isActive={currentGroup === g.jid}
            isHome={!!g.is_my_home}
            isPinned={!!g.pinned_at}
            isRunning={runnerStates[g.jid] === 'running'}
            canModify={g.can_modify}
            onSelect={handleGroupSelect}
            onRename={(jid, name) => setRenameState({ open: true, jid, name })}
            onClearHistory={openClear}
            onDelete={openDelete}
            onTogglePin={(jid) => togglePin(jid)}
          />
        ))}
      </div>
    );
  };

  // 菜单宽度（锁定最小宽度，避免内容挤压）。2026-11-05 由 260px 收窄到 216px：
  // 去掉「工作区 ▾」pill 后顶部只剩 logo + ERP 按钮，260px 明显富余；
  // 最长的导航文案是「数字员工团队」「独立站增长」（6 字 ≈ 78px + 图标 17 + 间隙），
  // 216px 足够放下且不换行。
  // 2026-11-09 用户要求再收窄 → 200px。逐项核过余量：
  //   6 字文案 78 + 图标 16 + 图标右间隙 8 + 左内边距 12 = 114，未计入右侧未读角标
  //   （min-w 20 + ml-auto）与右侧留白，200px 下仍有约 40px 余量，不会换行。
  // 同步把品牌区/底部区左右内边距由 px-4 收到 px-3，让文字区实际可用宽度不降。
  // 2026-11-09 21:40 用户要求「再窄 1/3」→ 200 → 133px。
  // 🔴 133px 下原字号（15px）放不下最长文案，必须同步缩字号与间距，否则整列被
  //   截断成「独立站…」「数字员…」。实测口径：
  //     6 字 × 13px = 78 + 图标 16 + gap 6 + 左右 padding 16 = 116
  //     + 未读角标 16 = 132 ≤ 133 ⇒ 刚好放得下，不截断、不换行。
  //   若后续再加长文案（≥7 字）或角标变宽，必须重新核算。
  const panelWidth = '133px';

  // 分组点击展开/收起
  const toggleGroup = (key: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem('nav-collapsed-groups', JSON.stringify([...next]));
      } catch { /* 隐私模式等写失败不阻塞 */ }
      return next;
    });
  };

  return (
    <TooltipProvider delayDuration={200}>
      <div className="h-full flex flex-shrink-0">
        {/* ── 单一原生侧边栏：全部菜单平铺，父菜单点击后子菜单在栏内缩进展开 ── */}
        <nav
          className="sidebar-nav h-full bg-[#F5F3EE]/80 dark:bg-muted/30 flex flex-col flex-shrink-0 border-r border-navy-900/[0.06]"
          style={{ width: panelWidth, minWidth: panelWidth }}
        >
          {/* 品牌区 + 折叠按钮（管理员可上传自定义品牌图，未上传时用 Sanshi 默认资产）
              2026-11-09：侧栏收窄到 200px 后 px-4 会挤压右侧按钮与文字，改为 px-3；
              banner 的 max-w 也由 11rem 收到 9.5rem，避免与折员按钮重叠。
              2026-11-09 21:40 再收窄到 133px：banner max-w 收到 5rem，文字区不换行。 */}
          <div className="flex items-center gap-2 px-2.5 pt-4 pb-2 flex-shrink-0">
            {appearance?.brandBannerUrl ? (
              <img
                src={withBasePath(appearance.brandBannerUrl)}
                alt={brandName}
                className="h-8 max-w-[5rem] object-contain object-left"
              />
            ) : (
              <>
                <div className="w-8 h-8 shrink-0 grow-0 basis-8 rounded-lg overflow-hidden">
                  <img
                    src={
                      appearance?.brandIconUrl
                        ? withBasePath(appearance.brandIconUrl)
                        : `${import.meta.env.BASE_URL}icons/brand-mark.png`
                    }
                    alt={brandName}
                    className="w-full h-full object-cover"
                  />
                </div>
                <span className="min-w-0 flex flex-col leading-tight">
                  {/* 133px 窄栏：15px 会被 ERP 按钮挤到截断，收到 12px（4 字 ≈ 48px） */}
                  <span className="truncate text-[12px] font-semibold font-[system-ui,-apple-system,'Segoe_UI',sans-serif] tracking-[0.02em] text-navy-900 select-none">
                    {brandName}
                  </span>
                  <span className="mt-0.5 text-[9px] font-medium tracking-[0.04em] text-muted-foreground select-none">
                    V1.2
                  </span>
                </span>
              </>
            )}
            <div className="min-w-0 flex-1" />
            {/* 2026-11-14：ERP 后台入口（OdooBackendButton）已移除 —— 外贸 ERP 不在本后台范围。 */}
            {/* 🔴 2026-11-05：全局去掉 WorkspaceSwitcher（「工作区 ▾」pill）。
                两个理由：
                  ① /chat 是 v5 式扁平工作台，会话列表已覆盖工作区切换，pill 重复；
                  ② 其它页面留着它 ⇒ 左侧栏各页长得不一样（用户实测反馈"不统一"）。
                工作区的切换/新建/重命名/删除/置顶，现在统一在 /chat 列表的行内「更多」里做。
                组件本身保留，需要时可一键恢复。 */}
            {false && (
              <WorkspaceSwitcher
                variant="pill"
                groups={groups}
                activeJid={currentGroup}
                onSelect={handleGroupSelect}
                onCreate={() => setCreateOpen(true)}
                onRename={(jid, name) => setRenameState({ open: true, jid, name })}
                onClear={openClear}
                onDelete={openDelete}
                onPin={(jid) => void togglePin(jid)}
              />
            )}
            {/* 🔴 2026-11-05：原先这里有个「子工作区 / 对话面板」切换按钮。
                它按路由条件显示（/chat 隐藏、其它页面显示），导致左侧栏各页不统一。
                用户要求「全局统一、只有一个主导航栏、不要差异化」⇒ 整块删除。
                内层会话栏仍可通过 ChatView 内部交互控制，不再占用左栏位置。 */}
          </div>

          {/* 分组导航菜单 — 顶部一级平铺 + 父菜单点击后子菜单在栏内缩进展开 */}
          <div className="flex-1 overflow-y-auto px-2.5 py-2">
            {uiStyle === 'neo' ? <NeoNavigation billingEnabled={billingEnabled} isAdmin={isAdmin} todoCount={openTodoCount} orderTodoCount={orderTodoCount} creditsEnabled={creditsEnabled} orgRole={orgRole} orgPlan={orgPlan} /> : <>
            {/* 一级平铺菜单 · 按分区渲染（2026-11-14 重新分类）
                分区顺序由 nav-items.ts 的 section 字段决定；section 为空的是置顶直达区。 */}
            <div className="mb-2 space-y-0.5">
              {groupBySection(topItems).map((group, gi) => (
                <div key={group.label ?? `top-${gi}`}>
                  {group.label && (
                    <div className="px-2.5 pb-1 pt-2.5 text-[10px] font-semibold tracking-[0.04em] text-muted-foreground/80">
                      {group.label}
                    </div>
                  )}
                  {group.items.map((item) => {
                    const ItemIcon = item.icon;
                    const itemActive = location.pathname.startsWith(item.path);
                    return (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        className={cn(
                          // 133px 窄栏：字号 13px、gap-1.5、px-2（见 panelWidth 注释的核算）
                          'sidebar-nav-item relative flex items-center gap-1.5 rounded-lg px-2 py-2 text-[13px] leading-[1.5] transition-colors',
                          itemActive
                            ? 'sidebar-nav-item--active bg-bronze-100/50 font-bold text-navy-900'
                            : 'font-semibold text-foreground/75 hover:bg-accent/60',
                        )}
                      >
                        {itemActive && (
                          <span className="sidebar-nav-indicator absolute left-0 top-1/2 -translate-y-1/2 h-5 w-[3px] rounded-r bg-bronze-500" />
                        )}
                        <ItemIcon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                        <span className="truncate">{item.label}</span>
                        {item.path === '/todo-center' && openTodoCount > 0 && (
                          <span
                            className="ml-auto min-w-[16px] shrink-0 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-[15px] text-white tabular-nums"
                            title={`${openTodoCount} 项待办待处理`}
                          >
                            {openTodoCount > 99 ? '99+' : openTodoCount}
                          </span>
                        )}
                        {item.path === '/orders' && orderTodoCount > 0 && (
                          <span
                            className="ml-auto min-w-[16px] shrink-0 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-[15px] text-white tabular-nums"
                            title={`${orderTodoCount} 项采购待办待处理`}
                          >
                            {orderTodoCount > 99 ? '99+' : orderTodoCount}
                          </span>
                        )}
                      </NavLink>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* 当前工作区卡：全局不再按路由差异化显示，`/chat` 也有顶部条承担同样的信息，
                这里统一**不显示**，保证左栏各页完全一致。 */}


            {navGroups.map((group) => {
              const GroupIcon = group.icon;
              const groupActive = group.items.some((i) =>
                location.pathname.startsWith(i.path),
              );
              const open = openGroups.has(group.key);
              return (
                <div key={group.key} className="mb-1.5">
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={open}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[15px] font-semibold leading-[1.5] tracking-wide transition-colors cursor-pointer',
                      groupActive
                        ? 'text-navy-900'
                        : 'text-muted-foreground hover:text-navy-900',
                    )}
                  >
                    <GroupIcon
                      className="w-4 h-4 shrink-0"
                      strokeWidth={1.75}
                    />
                    <span className="flex-1">{group.label}</span>
                    <ChevronDown
                      className={cn(
                        'w-3.5 h-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-200',
                        open ? '' : '-rotate-90',
                      )}
                    />
                  </button>
                  {open && (
                    <div className="mt-0.5 space-y-0.5 pl-3">
                      {group.items.map((item) => {
                        const ItemIcon = item.icon;
                        const itemActive = location.pathname.startsWith(
                          item.path,
                        );
                        return (
                          <NavLink
                            key={item.path}
                            to={item.path}
                            className={cn(
                              'sidebar-nav-item relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-[550] leading-[1.5] transition-colors',
                              itemActive
                                ? 'sidebar-nav-item--active bg-bronze-100/50 font-bold text-navy-900'
                                : 'text-foreground/75 hover:bg-accent/60',
                            )}
                          >
                            {itemActive && (
                              <span className="sidebar-nav-indicator absolute left-0 top-1/2 -translate-y-1/2 h-5 w-[3px] rounded-r bg-bronze-500" />
                            )}
                            <ItemIcon
                              className="w-4 h-4 shrink-0"
                              strokeWidth={1.75}
                            />
                            <span className="truncate">{item.label}</span>
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            </>}
          </div>

          {/* 工作区列表属于工作台，不挂在全局业务导航里。
              neo 皮肤原本就不渲染；classic 老皮肤保留给非 /chat 页面，
              进入经典版工作台后由页面内固定工作区栏接管，避免两列重复。 */}
          {uiStyle !== 'neo' && !location.pathname.startsWith('/chat') &&
          <div className="border-t border-navy-900/[0.06] px-3 pt-3 pb-2 flex-shrink-0 max-h-[38%] flex flex-col">
            <div className="space-y-1.5 pb-2 flex-shrink-0">
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="flex min-h-9 w-full items-center justify-start gap-2 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                新建工作区
              </button>
              {/* 原来这里还挂了一个「我的任务」按钮（同样指向 /todo-center）。
                  2026-09-27 待办中心提进一级菜单后，同一目的地在侧栏出现两次、
                  还带着两个不同红角标，故去掉这个藏在工作区列表里的入口。 */}
            </div>
            <div className="flex-1 overflow-y-auto px-0.5">
              {loading && allGroups.length === 0 ? (
                <SkeletonCardList count={4} compact />
              ) : agentSections.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground">
                  暂无工作区
                </p>
              ) : (
                <div>
                  {agentPartitions.primary && (
                    <section aria-labelledby="primary-agent-heading">
                      <h2
                        id="primary-agent-heading"
                        className="px-3 pb-1 pt-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground"
                      >
                        默认服务 · {agentPartitions.primary.name}
                      </h2>
                      {renderPrimaryAgentWorkspaces(agentPartitions.primary)}
                    </section>
                  )}
                  {agentPartitions.custom.length > 0 && (
                    <section
                      aria-labelledby="custom-agent-heading"
                      className="mt-3 border-t border-border/60 pt-2"
                    >
                      <h2
                        id="custom-agent-heading"
                        className="px-3 pb-1 pt-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground"
                      >
                        其他数字员工
                      </h2>
                      {agentPartitions.custom.map(renderAgentSection)}
                    </section>
                  )}
                </div>
              )}
            </div>
          </div>

          }
          {/* 底部区（T23）：设置入口 + 用户卡。
              2026-11-14：「系统设置」从主导航移到此处 —— 它本就是「我的」范畴，
              放在用户卡紧邻位置；主导航里再放一项会与用户菜单里的
              个人资料/修改密码/外观偏好重复。 */}
          <div className="flex-shrink-0 border-t border-navy-900/[0.06] px-3 pb-2 pt-2 space-y-1">
            {(!settingsNavItem.adminOnly || isAdmin) && (
              <NavLink
                to={settingsNavItem.path}
                className={({ isActive }) =>
                  cn(
                    'relative flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] leading-[1.5] transition-colors',
                    isActive
                      ? 'bg-bronze-100/50 font-bold text-navy-900'
                      : 'font-semibold text-foreground/75 hover:bg-accent/60',
                  )
                }
              >
                <SettingsIcon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate">{settingsNavItem.label}</span>
              </NavLink>
            )}
            <UserCard />
          </div>
        </nav>
      </div>

      <CreateContainerDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={handleCreated}
      />
      <RenameDialog
        open={renameState.open}
        jid={renameState.jid}
        currentName={renameState.name}
        onClose={() => setRenameState({ open: false, jid: '', name: '' })}
      />
      <ConfirmDialog
        open={clearState.open}
        onClose={closeClear}
        onConfirm={handleClearConfirm}
        title="重建工作区"
        message={`确认重建「${clearState.name}」？会永久删除全部聊天记录、上下文、所有子对话及其消息、工作目录文件，以及该工作区的全部 Memory（含版本历史、遗忘记录和 ${tenantBrandName()} 称呼偏好）；Home 还会重置首次唤醒状态。关联定时任务会停止并移入回收站，运行历史与持久化目录 (data/extra/) 保留。不可撤销。`}
        confirmText="确认重建"
        confirmVariant="danger"
        loading={clearLoading}
      />
      <DeleteWorkspaceDialog
        state={deleteState}
        onClose={closeDelete}
        onConfirm={handleDeleteConfirm}
        loading={deleteLoading}
      />
    </TooltipProvider>
  );
}
