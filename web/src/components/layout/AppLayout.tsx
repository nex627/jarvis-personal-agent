import { sceneBrandName } from '@/config/tenant';
import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { UnifiedSidebar } from './UnifiedSidebar';
import { BusinessSubNav } from './BusinessSubNav';
import { BugReportDialog } from '../common/BugReportDialog';
import { useBugReportStore } from '../../stores/bug-report';
import { BottomTabBar } from './BottomTabBar';
import { ConnectionBanner } from '../common/ConnectionBanner';
import { DemoFallbackBanner } from '../common/DemoFallbackBanner';
import { wsManager } from '../../api/ws';
import { useTheme } from '../../hooks/useTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useRouteRestore } from '../../hooks/useRouteRestore';
import { useBillingStore } from '../../stores/billing';
import { useGroupsStore } from '../../stores/groups';
import { useChatStore } from '../../stores/chat';
import { useAuthStore } from '../../stores/auth';
import { useSessionPanelStore } from '../../stores/session-panel';
import { ErrorBoundary } from '../common/ErrorBoundary';

export function AppLayout() {
  const bugReportOpen = useBugReportStore((s) => s.open);
  const setBugReportOpen = useBugReportStore((s) => s.setOpen);

  const location = useLocation();
  // 桌面优先断点：≥768px 即视为桌面（左侧导航栏），仅真手机（<768px）走移动版
  const isDesktop = useMediaQuery('(min-width: 768px)');
  // 被智能应用 iframe 嵌入时（docs/214）不渲染全局侧栏：
  // 应用自己已经有一层左侧导航，再套一层就变成三列，内容区被挤到一半。
  // 判据优先用「是否在 iframe 里」——它跟着导航走，不会因丢掉 query 而失效；
  // `?embed=1` 只作显式声明，方便排查。
  const isEmbedded =
    typeof window !== 'undefined' &&
    (window.self !== window.top || new URLSearchParams(location.search).has('embed'));
  const isChatRoute = location.pathname.startsWith('/chat');
  const hideMobileTabBar = /^\/chat\/.+/.test(location.pathname);
  // 底部 DOCK 是移动端导航（<768px 才显示）；桌面端一律不渲染，
  // 避免在桌面窗口/大屏上多出一条遮挡输入区的导航条
  const isMobile = useMediaQuery('(max-width: 767px)');
  useTheme(); // 应用并同步持久化的主题偏好
  useRouteRestore(); // PWA 重启时恢复上次访问的路由（默认关闭，设置中启用）

  // Keyboard shortcut: Cmd+B (Mac) / Ctrl+B (Windows) toggles the right-side
  // chat panel (same action as the sidebar header button)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault();
        useSessionPanelStore.getState().toggle();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // 应用级别建立 WebSocket 连接，确保所有页面（非仅 ChatView）都有连接
  useEffect(() => {
    wsManager.connect();
  }, []);

  // 加载计费状态（控制导航栏是否显示账单入口）
  const loadBillingStatus = useBillingStore((s) => s.loadBillingStatus);
  useEffect(() => {
    loadBillingStatus();
  }, [loadBillingStatus]);

  // 监听 WebSocket 计费更新
  useEffect(() => {
    const unsub = wsManager.on('billing_update', (data: any) => {
      if (data.usage) {
        useBillingStore.getState().handleBillingUpdate(data.usage);
      }
    });
    return () => {
      unsub();
    };
  }, []);

  // Process lifecycle (legacy) plus logical query lifecycle. A conversation
  // process may stay warm between turns, so run_started/active_run_snapshot
  // are the authoritative signals for immediate and reconnect restoration.
  useEffect(() => {
    const unsubRunner = wsManager.on('runner_state', (data: any) => {
      if (data.chatJid && data.state) {
        if (!data.chatJid.includes('#agent:')) {
          useGroupsStore.getState().setRunnerState(data.chatJid, data.state);
        }
        useChatStore.getState().handleRunnerState(data.chatJid, data.state);
      }
    });
    const unsubStarted = wsManager.on('run_started', (data: any) => {
      if (!data.chatJid) return;
      if (!data.chatJid.includes('#agent:')) {
        useGroupsStore.getState().setRunnerState(data.chatJid, 'running');
      }
      useChatStore.getState().handleRunStarted(data.chatJid, data.runId);
    });
    // docs/132 P1: held / continued are child states of the active run — the
    // store handlers are runId-fenced and never create a run (E_RUN_UNKNOWN).
    const unsubHeld = wsManager.on('run_held', (data: any) => {
      if (!data.chatJid || !data.runId || !data.heldAt || !data.reason) return;
      useChatStore
        .getState()
        .handleRunHeld(
          data.chatJid,
          data.runId,
          data.reason,
          data.heldAt,
          data.pendingBgTasks,
        );
    });
    const unsubContinued = wsManager.on('run_continued', (data: any) => {
      if (!data.chatJid || !data.runId || !data.continuedAt) return;
      useChatStore
        .getState()
        .handleRunContinued(data.chatJid, data.runId, data.continuedAt);
    });
    const unsubFinished = wsManager.on('run_finished', (data: any) => {
      if (!data.chatJid || !data.runId) return;
      if (data.reason === 'upstream_stalled') {
        useChatStore
          .getState()
          .handleRunInterrupted(data.chatJid, data.runId, data.reason);
      } else {
        useChatStore.getState().handleRunFinished(data.chatJid, data.runId);
      }
      // 防御（2026-11-05 修 D1）：正常运行结束由服务端补发 `runner_state:idle` 来清转圈，
      // 但那条一旦漏收，行内转圈就会永久留着。这里在「该会话已无活跃运行」时兜底清掉。
      // 有排队/下一轮时 `run_started` 会立刻把它设回 running，不会误清。
      if (
        !data.chatJid.includes('#agent:') &&
        !useChatStore.getState().activeRuns[data.chatJid]
      ) {
        useGroupsStore.getState().setRunnerState(data.chatJid, 'idle');
      }
    });
    const unsubSnapshot = wsManager.on('active_run_snapshot', (data: any) => {
      const runs = Array.isArray(data.runs) ? data.runs : [];
      const queuedChatJids = Array.isArray(data.queuedChatJids)
        ? data.queuedChatJids
        : [];
      useChatStore.getState().handleActiveRunSnapshot(runs, queuedChatJids);
      // 🔴 2026-11-05 修 D1 的关键一处：快照是**权威**的。
      // 原实现只把快照里出现的会话设成 running，从不清理「快照里没有、但本地还标着 running」的，
      // 于是断线重连后陈旧转圈永远留着。改成整体替换：不在快照里的一律视为已结束。
      const runningJids = runs
        .map((run: any) => run?.chatJid)
        .filter(
          (jid: unknown): jid is string =>
            typeof jid === 'string' && !jid.includes('#agent:'),
        );
      useGroupsStore.getState().syncRunnerStates(runningJids);
    });
    // 重连后除了靠快照对齐，再拉一次工作区列表（`runnerStates` 之外，
    // 列表本身在离线期间也可能变过：改名/新建/删除）。
    const unsubConnected = wsManager.on('connected', () => {
      void useChatStore
        .getState()
        .loadGroups()
        .then(() => {
          /**
           * 2026-11-05 修 D1（第二处缺口）：子会话的转圈只由 `agents[].status` 决定，
           * 而 `syncRunnerStates` 只处理主会话 jid（`#agent:` 的全被过滤掉）。
           *
           * 后果：断线/页面挂后台期间，某个子会话跑完了，`agent_status` 事件没收到，
           * 重连后快照修不了它 —— 行内转圈永久留着。实测生产库 `agents.status`
           * 6 条全是 idle，但界面上仍可能转，就是这条 stale 路径。
           *
           * 所以重连后必须 `force: true` 重拉一次子会话列表（不走缓存）。
           * 放在 loadGroups 之后：要先拿到最新的 jid 集合，否则会拉到已删工作区。
           */
          const { groups, loadAgents } = useChatStore.getState();
          for (const jid of Object.keys(groups)) {
            if (!jid.startsWith('web:')) continue;
            void loadAgents(jid, { force: true });
          }
        });
    });
    return () => {
      unsubRunner();
      unsubStarted();
      unsubHeld();
      unsubContinued();
      unsubFinished();
      unsubSnapshot();
      unsubConnected();
    };
  }, []);

  // Message deletion is a durable server mutation. Apply it globally so a
  // second tab/device cannot retain a deleted main or Runtime Session bubble.
  useEffect(() => {
    const unsub = wsManager.on('message_deleted', (data: any) => {
      if (!data.messageChatJid || !data.messageId) return;
      void useChatStore
        .getState()
        .handleMessageDeleted(data.messageChatJid, data.messageId);
    });
    return () => {
      unsub();
    };
  }, []);

  // 监听 group_created（定时任务工作区创建），刷新侧边栏和任务列表
  useEffect(() => {
    const unsub = wsManager.on('group_created', () => {
      useGroupsStore.getState().loadGroups();
      // Also refresh tasks — workspace_folder may have been populated
      import('../../stores/tasks').then((m) =>
        m.useTasksStore.getState().loadTasks(),
      );
    });
    return () => {
      unsub();
    };
  }, []);

  // 更新 document.title，显示未读回复数
  const totalUnread = useChatStore((s) =>
    Object.values(s.unreadReplies).reduce((sum, n) => sum + n, 0),
  );
  const appearance = useAuthStore((s) => s.appearance);
  useEffect(() => {
    const appName = sceneBrandName(location.pathname, appearance?.appName || undefined);
    // NAV-05：浏览器 Tab 标题跟随当前应用（此前三个模块都只显示租户品牌名，分不出在哪一页）
    const moduleName = location.pathname.startsWith('/leads')
      ? '招投标'
      : location.pathname.startsWith('/materials')
        ? '物料估量'
        : location.pathname.startsWith('/kb')
          ? '海江知识库'
          : '';
    const title = moduleName ? `${moduleName} · ${appName}` : appName;
    document.title = totalUnread > 0 ? `(${totalUnread}) ${title}` : title;
  }, [totalUnread, appearance?.appName, location.pathname]);

  // 全局监听 agent_status，确保不在 ChatView 页面时也能更新 sub-agent 状态
  useEffect(() => {
    const unsub = wsManager.on('agent_status', (data: any) => {
      if (data.chatJid && data.agentId) {
        useChatStore
          .getState()
          .handleAgentStatus(
            data.chatJid,
            data.agentId,
            data.status,
            data.name,
            data.prompt,
            data.resultSummary,
            data.kind,
            data.titleGenerating,
          );
      }
    });
    return () => {
      unsub();
    };
  }, []);

  return (
    <div className="h-screen supports-[height:100dvh]:h-dvh flex flex-col md:flex-row overflow-hidden safe-area-top">
      {/* `hidden md:block` 只是视觉隐藏，移动端此前仍会挂载整棵侧边栏
          （含每个工作区一个 DropdownMenu/Tooltip）并触发数据加载；
          条件挂载让手机只渲染真正可见的那份列表。
          断点用 md（768px）与 isDesktop 的 768px 保持一致，避免 768~1023px 侧栏空白。
          🔴 v5 式工作台（/chat）**保留左侧导航栏**（用户拍板：固定不收起，
             不要抽屉）。只有全局顶部条在 /chat 下让位给 WorkbenchHeader。 */}
      {isDesktop && !isEmbedded && (
        <div className="hidden md:block h-full flex-shrink-0">
          <UnifiedSidebar />
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
        <ConnectionBanner />
        {/* docs/145 §3.1：真实库为空的模块回退到样例时，这里必须明示。 */}
        <DemoFallbackBanner />
        {/* 🔴 2026-11-05：全局顶部条（`Sanshi AI / 经营总览 + 日期`）**全部页面去掉**。
            理由：它只重复侧栏已有的信息（当前模块名）+ 一个日期，却常驻 54px。
            原先它承担的其它职责都已另有归处：
              · 业务导航      → 左侧固定侧栏（桌面）/ 首页宫格 + BottomTabBar（移动）
              · 主题切换      → 侧栏工作区卡；/chat 由 WorkbenchHeader 承担
              · 文件面板开关  → 同上
              · 数字员工/能力库 tabs → 「能力库」已补进侧栏 nav-items
            组件本身保留（`NeoAppHeader`），需要时可一键恢复。 */}
        <main
          data-app-scroll-root="true"
          data-page-path={location.pathname}
          className={`flex-1 min-h-0 md:overflow-auto md:pb-0 ${
            isChatRoute
              ? 'overflow-hidden'
              : // 滚动容器：横向用 auto 而不是 hidden。
                // ≥768px 时 md:overflow-auto 已生效（两轴 auto），真正被
                // overflow-x-hidden 裁掉的是 <768px 的手机档——那时任何比视口
                // 略宽的宽表格/长标签页都会被静默裁掉，既不显示滚动条也无法
                // 滚动到达。统一成 auto 后越界内容始终可横向滚动到达。
                `overflow-y-auto overflow-x-auto overscroll-y-none ${hideMobileTabBar ? 'pb-6' : 'pb-nav-safe'}`
          }`}
        >
          {/* docs/136 业务经营板块二级导航：仅在业务板块路由显示，跟随主题变色。 */}
          <BusinessSubNav />
          <ErrorBoundary resetKeys={[location.pathname]}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>

      {isMobile && !hideMobileTabBar && <BottomTabBar />}

      {/* 问题反馈对话框（全局单例）：入口在「我的」弹出菜单 */}
      <BugReportDialog open={bugReportOpen} onClose={() => setBugReportOpen(false)} />
    </div>
  );
}
