/**
 * AI 工作台 · 可复用模块（docs/87）。
 *
 * 与老 WorkbenchPage 的区别（这是"页面 → 模块"的全部改动）：
 *   1. 模块自己不决定当前会话从哪来：`conversationId` 受控，或内部 state 非受控；
 *   2. 模块自己不 navigate：一切跳转经 onBack / onOpenRoom / onNewConversation 回调交还宿主；
 *   3. 组织作用域是声明式 scope，不再是全局 localStorage 读取——授权仍由服务端按
 *      X-Base-Org + 会话身份重算，前端 scope 不构成越权通道；
 *   4. 三端共用宿主的 Router context —— 不套 MemoryRouter。React Router 禁止
 *      Router 嵌套 Router（会直接抛 "You cannot render a <Router> inside another"）。
 *      会话切换走模块 state、不写 URL，所以不跳页；ChatView 的 `?agent=` 只在宿主
 *      URL 上 replace 一个 query，不会离开本页。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Layers3, MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useChatStore } from '../../stores/chat';
import { useBusinessStore } from '../../stores/business';
import { useRoomsV2Store, EMPTY_ROOMS } from '../../stores/rooms-v2';
import { useFlatConversations, type FlatConversation } from '../../hooks/useFlatConversations';
import { WorkbenchHeader } from './WorkbenchHeader';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { ChatView } from '../chat/ChatView';
import { RoomBoard } from '../chat/RoomBoard';
import { ConversationList } from './ConversationList';
import { useFeatureFlag } from '../../hooks/useFeatureFlag';
import { NewConversationPage } from '../../pages/NewConversationPage';
import { RenameDialog } from '../chat/RenameDialog';
import { ImBindingDialog } from '../chat/ImBindingDialog';
import { DeleteWorkspaceDialog } from '../chat/DeleteWorkspaceDialog';
import { ConfirmDialog } from '../common';
import { useSwipeBack } from '../../hooks/useSwipeBack';
import { useClearWorkspace } from '../../hooks/useClearWorkspace';
import { useDeleteWorkspace } from '../../hooks/useDeleteWorkspace';

export type AiWorkbenchScope = {
  /** 场景来源，回给宿主用于埋点/文案；隔离仍由服务端 X-Base-Org 重算 */
  source: 'platform' | 'app' | 'org';
  /** 归属组织声明（可选）；不参与授权，仅透传给宿主的上下文 */
  orgId?: string;
  /** 智能应用专属 agent：给了就只用这一个，不给则用当前会话里的 tab 选择 */
  agentId?: string | null;
};

export type AiWorkbenchProps = {
  scope: AiWorkbenchScope;
  /** 受控选中会话（groupJid）。不给则模块内部自理，默认落到前台 Home */
  conversationId?: string | null;
  /** 第二参为子会话 agentId（docs/113 14:42：点 conversation 子会话必须带上，否则切不动） */
  onConversationChange?: (jid: string | null, agentId?: string | null) => void;
  /** 新建对话状态由宿主传入（平台用 /chat/new） */
  isNewConversation?: boolean;
  onBack?: () => void;
  onOpenRoom?: (jid: string, folder: string) => void;
  onNewConversation?: () => void;
};

export function AiWorkbench({
  scope,
  conversationId,
  onConversationChange,
  isNewConversation = false,
  onBack,
  onOpenRoom,
  onNewConversation,
}: AiWorkbenchProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  /** 列表页「写标书/查重」跳转带入的预填提示词（?ask=...）：只在当前 URL 指向的会话里预填，切会话不重复带入 */
  const { groupFolder: routeFolder } = useParams<{ groupFolder?: string }>();
  const askFromUrl = searchParams.get('ask') || undefined;
  const loadGroups = useChatStore((s) => s.loadGroups);
  const selectGroup = useChatStore((s) => s.selectGroup);
  const loadTodos = useBusinessStore((s) => s.loadTodos);
  const groups = useChatStore((s) => s.groups);
  const deleteAgentAction = useChatStore((s) => s.deleteAgentAction);

  const { items, loading: flatLoading, togglePin } = useFlatConversations();
  /** docs/113：新形态下左栏换成扁平对话列表，房间沉到对话里。off 时保留旧看板做回滚。 */
  const roomV2 = useFeatureFlag('roomV2');
  const [localJid, setLocalJid] = useState<string | null>(null);
  /** 嵌入式无宿主 onNewConversation 时，模块自己进入新建态，按钮不会点了没反应 */
  const [internalNew, setInternalNew] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FlatConversation | null>(null);
  const [bindTarget, setBindTarget] = useState<FlatConversation | null>(null);
  const [sessionDelete, setSessionDelete] = useState<FlatConversation | null>(null);
  const [sessionDeleting, setSessionDeleting] = useState(false);

  const controlled = conversationId !== undefined;
  const activeJid = controlled ? conversationId : localJid;
  /** 宿主传入的新建态（平台 /chat/new）或模块内部新建态，二者都显示新建页 */
  const showNew = isNewConversation || internalNew;
  const activeJidRef = useRef<string | null>(null);
  activeJidRef.current = activeJid;

  /** docs/113 14:12：右上角「执行详情」入口，开合状态与 RoomStrip 底部行共享 */
  const openRoomDrawer = useRoomsV2Store((s) => s.openDrawer);
  const activeRooms = useRoomsV2Store((s) =>
    s.roomsByJid[activeJid ?? ''] ?? EMPTY_ROOMS,
  );
  const activeRoomCount = activeRooms.filter(
    (r) => r.status === 'running' || r.status === 'idle',
  ).length;
  const roomAction = roomV2 && activeJid ? (
    <button
      type="button"
      className="nb-icon-btn relative"
      title="执行详情"
      aria-label="执行详情"
      onClick={() => openRoomDrawer(activeJid)}
    >
      <Layers3 size={16} />
      {activeRoomCount > 0 && (
        <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground">
          {activeRoomCount}
        </span>
      )}
    </button>
  ) : null;

  const choose = useCallback(
    (jid: string | null, agentId?: string | null) => {
      if (!controlled) {
        setLocalJid(jid);
        // docs/113 14:42：非受控模式（GenericAppPage 内嵌）下 ChatView 靠 URL
        // ?agent= 识别子会话，必须在这里写 URL，否则点同 groupJid 的子会话无反应。
        setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          if (agentId) next.set('agent', agentId);
          else next.delete('agent');
          return next;
        }, { replace: true });
      }
      onConversationChange?.(jid, agentId);
    },
    [controlled, onConversationChange, setSearchParams],
  );

  const handleBack = useCallback(() => {
    if (internalNew) { setInternalNew(false); return; }
    if (onBack) onBack();
    else choose(null);
  }, [internalNew, onBack, choose]);

  const handleNewConversation = useCallback(() => {
    if (onNewConversation) onNewConversation();
    else setInternalNew(true);
  }, [onNewConversation]);

  useEffect(() => { void loadGroups(); }, [loadGroups]);
  useEffect(() => { void loadTodos({ status: 'open', scope: 'mine' }); }, [loadTodos]);

  /** 非受控且没选中时，自动落到前台 Home（与平台 /chat 行为一致） */
  useEffect(() => {
    if (controlled || activeJid || showNew) return;
    const home = items.find((i) => i.isHome && i.agentId === null);
    if (home) choose(home.groupJid);
  }, [controlled, activeJid, showNew, items, choose]);

  const activeItem = useMemo(() => {
    if (!activeJid || showNew) return null;
    return (
      items.find(
        (i) => i.groupJid === activeJid && (scope.agentId ? i.agentId === scope.agentId : i.agentId === null),
      ) ?? items.find((i) => i.groupJid === activeJid) ?? null
    );
  }, [items, activeJid, showNew, scope.agentId]);

  useEffect(() => {
    if (activeJid) selectGroup(activeJid);
  }, [activeJid, selectGroup]);

  const { clearState, clearLoading, openClear, closeClear, handleClearConfirm } = useClearWorkspace();
  const { deleteState, deleteLoading, openDelete, closeDelete, handleDeleteConfirm } = useDeleteWorkspace({
    onDeleted: (jid) => { if (activeJidRef.current === jid) choose(null); },
  });

  const handleSessionDeleteConfirm = async () => {
    if (!sessionDelete || !sessionDelete.agentId) return;
    setSessionDeleting(true);
    try {
      const ok = await deleteAgentAction(sessionDelete.groupJid, sessionDelete.agentId);
      if (!ok) { toast.error('删除失败，请重试'); return; }
      if (activeItem?.groupJid === sessionDelete.groupJid && activeItem?.agentId === sessionDelete.agentId) {
        choose(null);
      }
      toast.success('已删除');
      setSessionDelete(null);
    } finally {
      setSessionDeleting(false);
    }
  };

  /** 左栏对话列表的行尾菜单（docs/113 附录B：现有重命名/绑定/删除/置顶功能不丢） */
  const listMenuHandlers = useMemo(
    () => ({
      onTogglePin: (item: FlatConversation) => togglePin(item),
      onRename: (item: FlatConversation) => setRenameTarget(item),
      onBind: (item: FlatConversation) => setBindTarget(item),
      onDelete: (item: FlatConversation) => {
        if (item.agentId) setSessionDelete(item);
        else openDelete(item.groupJid, item.workspaceName);
      },
      onRebuild: (item: FlatConversation) => openClear(item.groupJid, item.workspaceName),
    }),
    [togglePin, openDelete, openClear],
  );

  const chatViewRef = useRef<HTMLDivElement>(null);
  useSwipeBack(chatViewRef, handleBack);

  const chatView = (jid: string) => (
    <ChatView
      key={`${jid}#${scope.agentId ?? 'main'}`}
      groupJid={jid}
      onBack={handleBack}
      hideSessionSidebar
      initialDraft={
        askFromUrl && routeFolder && groups[jid]?.folder === routeFolder
          ? askFromUrl
          : undefined
      }
    />
  );

  return (
    <div
      data-ai-workbench
      data-workbench-source={scope.source}
      data-workbench-org={scope.orgId ?? ''}
      data-workbench-agent={scope.agentId ?? ''}
      className="flex h-full min-h-0 bg-background"
    >
      {/* docs/113：新形态左栏 = 扁平对话列表（工作区降行内小标签，房间沉到对话里）。
          roomV2 off 时保留旧房间看板做回滚，不改数据、随时可切回。 */}
      {roomV2 ? (
        <div
          data-flat-conversation-rail
          className="hidden w-[268px] shrink-0 border-r border-border md:flex md:flex-col"
        >
            <ConversationList
              items={items}
              loading={flatLoading}
              activeKey={
                activeJid
                  ? `${activeJid}${searchParams.get('agent') ? `#agent:${searchParams.get('agent')}` : ''}`
                  : null
              }
              onSelect={(item) => choose(item.groupJid, item.agentId)}
              onCreate={handleNewConversation}
              menuHandlers={listMenuHandlers}
            />
        </div>
      ) : (
        <RoomBoard
          groups={groups}
          onOpenRoom={(jid, folder) => onOpenRoom?.(jid, folder)}
          onCreateConversation={handleNewConversation}
        />
      )}

      <div ref={chatViewRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!showNew && (
          <div className="hidden shrink-0 md:block">
            <WorkbenchHeader
              roomAction={roomAction}
              title={activeItem?.title ?? null}
              workspaceName={activeItem?.workspaceName ?? null}
              isHome={!!activeItem?.isHome}
              agent={activeItem ? {
                name: activeItem.expertName,
                emoji: activeItem.emoji,
                color: activeItem.color,
                imageUrl: activeItem.imageUrl,
              } : null}
              actions={activeItem ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="nb-icon-btn" title="更多操作" aria-label="更多操作">
                      <MoreHorizontal size={16} />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40">
                    <DropdownMenuItem onClick={() => setRenameTarget(activeItem)}>
                      <Pencil className="mr-2 h-4 w-4" />重命名对话
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => openClear(activeItem.groupJid, activeItem.workspaceName)}>
                      <RotateCcw className="mr-2 h-4 w-4" />清空对话
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => void openDelete(activeItem.groupJid, activeItem.workspaceName)}
                      className="text-destructive"
                    >
                      <Trash2 className="mr-2 h-4 w-4" />删除对话
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            />
          </div>
        )}

        <div className="min-h-0 flex-1">
          {showNew ? (
            <NewConversationPage embedded onBack={handleBack} />
          ) : activeJid ? (
            /* 直接用宿主 Router context：不套 MemoryRouter（Router 不能嵌套 Router）。
               会话切换走模块 state 不写 URL，所以不会跳页；ChatView 读写 ?agent= 只在
               宿主 URL 上 replace query，不离开本页。 */
            chatView(activeJid)
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
              <p className="text-sm font-medium text-foreground">选一个对话开始</p>
              <p className="max-w-sm text-xs text-muted-foreground">点右上角 + 新建对话，或从会话列表里选一个。</p>
            </div>
          )}
        </div>
      </div>

      <RenameDialog
        open={!!renameTarget}
        jid={renameTarget?.groupJid ?? ''}
        agentId={renameTarget?.agentId ?? null}
        currentName={renameTarget?.title ?? ''}
        onClose={() => setRenameTarget(null)}
      />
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
      <DeleteWorkspaceDialog
        state={deleteState}
        loading={deleteLoading}
        onClose={closeDelete}
        onConfirm={() => void handleDeleteConfirm()}
      />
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

/** 供宿主做布局占位（例如六态里的加载/无权限）时复用同一层级样式 */
export function WorkbenchSlot({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 flex-col">{children}</div>;
}
