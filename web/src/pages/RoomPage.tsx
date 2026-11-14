/**
 * 房间页（/room/:folder）—— 前台 + 房间架构 v3 的「进房」整页视图
 *
 * 依据 docs/86 §2：
 *   前台（/chat）只读状态牌、不翻房间内部；点卡片**整页切换**到这里才进房。
 *   本页**不渲染**左栏对话列表、**不渲染**右侧看板 —— 两个世界物理隔离，
 *   不靠纪律。
 *
 * 一个房间 = 一个项目 = 一段连续深度对话（上下文纯净），
 * 因此这里直接渲染 ChatView，**不放开 SessionSidebar**。
 *
 * 边界：不新增后端接口；状态牌走共享 rooms store，与右栏看板同一份数据。
 */
import { useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, DoorOpen, RefreshCw } from 'lucide-react';
import { useChatStore } from '../stores/chat';
import { useRoomsStore } from '../stores/rooms';
import { ChatView } from '../components/chat/ChatView';

export function RoomPage() {
  const { folder } = useParams<{ folder: string }>();
  const navigate = useNavigate();
  const groups = useChatStore((s) => s.groups);
  const loadGroups = useChatStore((s) => s.loadGroups);
  const selectGroup = useChatStore((s) => s.selectGroup);

  const statusByJid = useRoomsStore((s) => s.statusByJid);
  const ensure = useRoomsStore((s) => s.ensure);
  const reload = useRoomsStore((s) => s.reload);

  const entry = useMemo(
    () =>
      Object.entries(groups).find(
        ([jid, g]) => g.folder === folder && jid.startsWith('web:'),
      ),
    [groups, folder],
  );
  const jid = entry?.[0] ?? null;
  const group = entry?.[1] ?? null;

  useEffect(() => {
    if (!Object.keys(groups).length) void loadGroups();
  }, [groups, loadGroups]);

  useEffect(() => {
    if (jid) selectGroup(jid);
  }, [jid, selectGroup]);

  useEffect(() => {
    ensure(groups);
  }, [groups, ensure]);

  const st = jid ? statusByJid[jid] : undefined;
  const statusLines = st?.kind === 'ok' ? st.lines.slice(0, 4) : null;

  if (!folder) return null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* 顶栏：返回前台 · 房间名 · 状态牌摘要 */}
      <header className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-[#fdfaf3] px-4 py-2.5">
        <button
          type="button"
          onClick={() => navigate('/chat')}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          返回前台
        </button>
        <span className="h-4 w-px bg-border" />
        <DoorOpen className="size-4 text-[#8b6333]" />
        <span className="min-w-0 truncate text-[13px] font-semibold">
          {group?.name || folder}
        </span>
        <button
          type="button"
          onClick={() => {
            reload();
            queueMicrotask(() => ensure(groups));
          }}
          title="刷新状态牌"
          className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <RefreshCw className="size-3.5" />
        </button>
        {statusLines && statusLines.length > 0 ? (
          <div className="ml-auto hidden min-w-0 items-center gap-3 md:flex">
            {statusLines.map((line, i) => (
              <span
                key={i}
                className="truncate text-[11px] text-muted-foreground"
              >
                {line}
              </span>
            ))}
          </div>
        ) : null}
      </header>

      {/* 房间内部：纯净上下文，仅本房间的对话
          🔴 hideSessionSidebar：一个房间 = 一件事 = 一段连续对话，
          房间里**不挂子会话列表**（docs/86 §2）。
          依据：纯净上下文里单 agent 深度干活完成率最高。 */}
      <div className="min-h-0 flex-1">
        {jid ? (
          <ChatView
            groupJid={jid}
            onBack={() => navigate('/chat')}
            hideSessionSidebar
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
            <p className="text-sm font-medium text-foreground">房间不存在</p>
            <p className="max-w-sm text-xs text-muted-foreground">
              这个房间可能已被归档或删除。
            </p>
            <button
              type="button"
              onClick={() => navigate('/chat')}
              className="mt-2 rounded-md border border-border px-3 py-1.5 text-[12px] hover:bg-accent"
            >
              返回前台
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
