/**
 * 工作台（v5 式）：扁平会话列表 + 对话区。
 *
 * 与老 ChatPage 的区别（本次改造的全部内容）：
 *   1. 会话列表**不再按专家/工作区分两级**，全部摊平按最后活跃倒序，
 *      工作区降级成行内标签（`useFlatConversations`）；
 *   2. 待办从「空态才显示」搬到列表底部常驻，否则新形态下这个功能等于消失；
 *   3. 路由参数兼容：老链接的 `?sessions=1` 会被丢掉，`?agent=` 保留。
 *
 * 老页面仍挂在 `/chat-classic`，出问题一条 URL 切回。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useChatStore } from '../stores/chat';
import { useBusinessStore } from '../stores/business';
import { useFlatConversations, type FlatConversation } from '../hooks/useFlatConversations';
import { WorkbenchHeader } from '../components/workbench/WorkbenchHeader';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import { ChatView } from '../components/chat/ChatView';
import { RoomBoard } from '../components/chat/RoomBoard';
import { NewConversationPage } from './NewConversationPage';
import { RenameDialog } from '../components/chat/RenameDialog';
import { ImBindingDialog } from '../components/chat/ImBindingDialog';
import { DeleteWorkspaceDialog } from '../components/chat/DeleteWorkspaceDialog';
import { ConfirmDialog } from '../components/common';
import { useSwipeBack } from '../hooks/useSwipeBack';
import { useClearWorkspace } from '../hooks/useClearWorkspace';
import { useDeleteWorkspace } from '../hooks/useDeleteWorkspace';

/** 列表宽度：与老会话栏一致（17rem），宽屏固定、窄屏整屏 */

export function WorkbenchPage() {
  const { groupFolder } = useParams<{ groupFolder?: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const loadGroups = useChatStore((s) => s.loadGroups);
  const selectGroup = useChatStore((s) => s.selectGroup);
  const loadTodos = useBusinessStore((s) => s.loadTodos);
  /** 右侧房间看板需要全量工作区（判定：非 Home + 有 STATUS.md） */
  const groups = useChatStore((s) => s.groups);

  const { items } = useFlatConversations();
  /**
   * `/chat/new` 是「新建对话」状态，不是一个名为 new 的工作区。
   * v3（2026-11-09）去掉左栏后，新建对话占据整个对话区。
   */
  const isNewConversation = groupFolder === 'new';
  // ── 会话操作弹窗状态（「更多」菜单驱动）
  const [renameTarget, setRenameTarget] = useState<FlatConversation | null>(null);
  const [bindTarget, setBindTarget] = useState<FlatConversation | null>(null);
  /** 待删除的子会话（主对话走 useDeleteWorkspace，不用这个） */
  const [sessionDelete, setSessionDelete] = useState<FlatConversation | null>(null);
  const [sessionDeleting, setSessionDeleting] = useState(false);

  const { clearState, clearLoading, openClear, closeClear, handleClearConfirm } =
    useClearWorkspace();
  const {
    deleteState,
    deleteLoading,
    openDelete,
    closeDelete,
    handleDeleteConfirm,
  } = useDeleteWorkspace({
    onDeleted: (jid) => {
      // 删掉的正是当前打开的会话 → 回列表
      if (activeJidRef.current === jid) navigate('/chat', { replace: true });
    },
  });

  const chatViewRef = useRef<HTMLDivElement>(null);
  /** 给删除回调用的最新激活 jid（避免 hook 里闭包过期） */
  const activeJidRef = useRef<string | null>(null);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);
  useEffect(() => {
    void loadTodos({ status: 'open', scope: 'mine' });
  }, [loadTodos]);

  /**
   * 老链接兼容：`?sessions=1` 在新页没有意义（列表常驻），
   * 默默去掉而不是报错 —— 老书签/深链还能进来。
   */
  const urlAgentId = searchParams.get('agent');
  const hadLegacy = searchParams.has('sessions');
  useEffect(() => {
    if (!hadLegacy) return;
    const next = new URLSearchParams(searchParams);
    next.delete('sessions');
    setSearchParams(next, { replace: true });
  }, [hadLegacy, searchParams, setSearchParams]);

  /** URL 的 folder + agent 决定当前选中项 */
  const activeItem = useMemo(() => {
    // 新建对话没有选中项：列表不高亮任何一行，也不 selectGroup，
    // 避免把 store.currentGroup 指到上一次的会话。
    if (!groupFolder || isNewConversation) return null;
    return (
      items.find(
        (i) =>
          i.folder === groupFolder &&
          (urlAgentId ? i.agentId === urlAgentId : i.agentId === null),
      ) ?? null
    );
  }, [items, groupFolder, urlAgentId, isNewConversation]);

  const activeJid = activeItem?.groupJid ?? null;

  activeJidRef.current = activeJid;

  /**
   * 去掉左栏后没有「列表页」了：直接访问 /chat（无 folder）时，
   * 自动落到前台对话（我的 Home），中间一栏永远有内容。
   * replace 避免在历史里堆一条 /chat。
   */
  useEffect(() => {
    if (groupFolder || isNewConversation) return;
    const home = items.find((i) => i.isHome && i.agentId === null);
    if (home) navigate(`/chat/${home.folder}`, { replace: true });
  }, [groupFolder, isNewConversation, items, navigate]);

  // 选中项变化 → 同步 store（ChatView 靠 store.currentGroup 取数）
  useEffect(() => {
    if (activeJid) selectGroup(activeJid);
  }, [activeJid, selectGroup]);

  // 去掉左栏后没有"列表页"可返回：回 /chat 会被自动落到前台对话
  const handleBackToList = useCallback(() => {
    navigate('/chat');
  }, [navigate]);

  // ── 「更多」菜单回调
  // 🔴 v3 去掉左栏后不再有「行菜单」入口：重命名/清空/删除对话都走
  //    ChatView 内部会话列表（SessionSidebar）自带的菜单，这里不再需要。
  const deleteAgentAction = useChatStore((s) => s.deleteAgentAction);

  const handleSessionDeleteConfirm = async () => {
    if (!sessionDelete || !sessionDelete.agentId) return;
    setSessionDeleting(true);
    try {
      const ok = await deleteAgentAction(sessionDelete.groupJid, sessionDelete.agentId);
      if (!ok) {
        toast.error('删除失败，请重试');
        return;
      }
      // 删的是当前打开的会话 → 回列表
      if (
        activeItem?.groupJid === sessionDelete.groupJid &&
        activeItem?.agentId === sessionDelete.agentId
      ) {
        navigate('/chat', { replace: true });
      }
      toast.success('已删除');
      setSessionDelete(null);
    } finally {
      setSessionDeleting(false);
    }
  };

  useSwipeBack(chatViewRef, handleBackToList);

  return (
    <div data-workbench-flat className="flex h-full min-h-0 bg-background">
      {/* 🔴 2026-11-09 v3：左栏「工作区/对话列表」已移除。
          界面上只有「对话」和「房间」两个概念（docs/86）：
            · 对话 = 中间这一栏（当前正在聊的那一个，默认前台 Home）
            · 房间 = 右栏看板，点卡片整页进房
          「工作区」是技术实现词（文件夹 + 执行环境 + 绑定专家），用户不需要看。
          历史对话的切换交给 ChatView 自带的会话列表（在对话区内部，不是独立栏）。 */}

      {/* 中：对话区 */}
      <div
        ref={chatViewRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {/* 顶部条只在对话内容页出现（全屏工作台没有全局条）。
            🔴 移动端隐藏：ChatView 自带一条 header（返回键 + 工作区名 + 员工名 +
            主题/文件区/设置），两条叠着会出现两个返回键、两处员工名。
            ChatView 那条在桌面端是 `hidden md:hidden`，所以桌面靠这条、移动靠那条，
            正好互补，谁都不重复。
            🔴 新建对话页自带 header，这里不要再叠一条，否则桌面端出现双头。 */}
        {!isNewConversation && (
          <div className="hidden shrink-0 md:block">
            <WorkbenchHeader
              title={activeItem?.title ?? null}
              workspaceName={activeItem?.workspaceName ?? null}
              isHome={!!activeItem?.isHome}
              agent={
                activeItem
                  ? {
                      name: activeItem.expertName,
                      emoji: activeItem.emoji,
                      color: activeItem.color,
                      imageUrl: activeItem.imageUrl,
                    }
                  : null
              }
              /* 去掉左栏后，重命名/清空对话的入口搬到对话区顶部（docs/86 v3） */
              actions={
                activeItem ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="nb-icon-btn"
                        title="更多操作"
                        aria-label="更多操作"
                      >
                        <MoreHorizontal size={16} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-40">
                      <DropdownMenuItem onClick={() => setRenameTarget(activeItem)}>
                        <Pencil className="mr-2 h-4 w-4" />
                        重命名对话
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() =>
                          openClear(activeItem.groupJid, activeItem.workspaceName)
                        }
                      >
                        <RotateCcw className="mr-2 h-4 w-4" />
                        清空对话
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() =>
                          void openDelete(
                            activeItem.groupJid,
                            activeItem.workspaceName,
                          )
                        }
                        className="text-destructive"
                      >
                        <Trash2 className="mr-2 h-4 w-4" />
                        删除对话
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null
              }
            />
          </div>
        )}

        {/* ChatView / 新建对话页根节点都是 h-full，放在 flex 列里必须自己撑开剩余高度 */}
        <div className="min-h-0 flex-1">
          {isNewConversation ? (
            <NewConversationPage embedded onBack={handleBackToList} />
          ) : activeJid ? (
            <ChatView
              key={`${activeJid}#${urlAgentId ?? 'main'}`}
              groupJid={activeJid}
              onBack={handleBackToList}
              /* 🔴 v3（docs/86）：界面只剩「对话」和「房间」。
                 ChatView 自带的「直接对话 / 暂无其他对话」侧栏是一种多余的
                 二级列表 —— 先有工作区列表、再有这一栏，同一件事看两遍。
                 现在中间栏就是唯一的那段对话，不再挂任何侧栏。 */
              hideSessionSidebar
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
              <p className="text-sm font-medium text-foreground">选一个对话开始</p>
              <p className="max-w-sm text-xs text-muted-foreground">
                左侧是全部对话，右侧是正在推进的房间。点右上角 + 新建对话。
              </p>
            </div>
          )}
        </div>
      </div>

      {/* 右：房间看板（固定 300px，只读状态牌）
          依据 docs/85：前台管广度、房间管深度，二者并存。
          点卡片整页切到 /room/:folder，不在此处展开房间内部。
          窄屏（<1280px）隐藏，避免挤压对话区。 */}
      <RoomBoard
        groups={groups}
        onOpenRoom={(_jid, folder) => navigate(`/room/${folder}`)}
        onCreateConversation={() => navigate('/chat/new')}
      />

      {/* ── 会话操作弹窗 ─────────────────────────────────────────── */}

      {/* 重命名：主对话改工作区名，子会话改对话名（agentId 区分） */}
      <RenameDialog
        open={!!renameTarget}
        jid={renameTarget?.groupJid ?? ''}
        agentId={renameTarget?.agentId ?? null}
        currentName={renameTarget?.title ?? ''}
        onClose={() => setRenameTarget(null)}
      />

      {/* 清空对话（清空全部消息） */}
      <ConfirmDialog
        open={clearState.open}
        onClose={closeClear}
        onConfirm={() => void handleClearConfirm()}
        title="清空对话"
        message={`将清空「${clearState.name}」的全部对话内容与上下文，不可恢复。`}
        confirmText="确认清空"
        confirmVariant="danger"
        loading={clearLoading}
      />

      {/* 删除主对话（= 删工作区，含渠道绑定影响检查） */}
      <DeleteWorkspaceDialog
        state={deleteState}
        loading={deleteLoading}
        onClose={closeDelete}
        onConfirm={() => void handleDeleteConfirm()}
      />

      {/* 删除子会话 */}
      <ConfirmDialog
        open={!!sessionDelete}
        onClose={() => setSessionDelete(null)}
        onConfirm={() => void handleSessionDeleteConfirm()}
        title="删除对话"
        message={`将删除「${sessionDelete?.title ?? ''}」，不可恢复。同工作区的其它对话不受影响。`}
        confirmText="删除"
        confirmVariant="danger"
        loading={sessionDeleting}
      />

      {/* 会话绑定（渠道） */}
      {bindTarget && (
        <ImBindingDialog
          open
          groupJid={bindTarget.groupJid}
          agentId={bindTarget.agentId}
          onClose={() => setBindTarget(null)}
        />
      )}
    </div>
  );
}
