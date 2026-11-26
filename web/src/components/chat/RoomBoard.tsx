/**
 * 房间看板（前台 + 房间架构 v3 · 左栏固定 300px）
 *
 * 依据 docs/86：界面上只有「对话」和「房间」两个词。
 *   - 前台管广度（对话 = 随口聊），房间管深度（左侧看板）
 *   - 二者**并存**，看板不替换对话列表
 *   - 看板**只读状态牌**，绝不渲染房间内部消息
 *   - 点房间卡片 → 整页切到 /room/:folder（两个世界不混）
 *   - 2026-11-20：房间栏由对话右侧移到左侧，分隔线相应改为 border-r。
 *
 * 🔴 房间判定与左栏排除共用 `stores/rooms.ts` 的同一份数据，
 * 不会出现「左栏有、右栏也有」或「两边都没有」的不一致。
 *
 * 边界：只读 STATUS.md，复用既有 preview 接口，不新增后端接口。
 */
import { useEffect } from 'react';
import { DoorOpen, Plus, RefreshCw, SquareArrowOutUpRight } from 'lucide-react';
import type { GroupInfo } from '../../types';
import { useRoomsStore } from '../../stores/rooms';

interface RoomBoardProps {
  groups: Record<string, GroupInfo>;
  onOpenRoom: (jid: string, folder: string) => void;
  /** 新建对话：房间栏顶部的入口（工作台不再渲染对话列表，这里是快捷入口） */
  onCreateConversation: () => void;
}

/** 「进度：60%」→ { key, value }，便于分色。 */
function splitKeyValue(line: string): { key: string; value: string } {
  const m = /^([^：:]{1,8})[：:]\s*(.*)$/.exec(line);
  if (!m) return { key: '', value: line };
  return { key: m[1], value: m[2] };
}

/** 状态牌里「阻塞 / 待拍板」这类需要人看一眼的行，标红。 */
function isAttention(key: string, value: string): boolean {
  if (/阻塞|卡点|拍板|告急|风险/.test(key)) return true;
  return /待确认|待拍板|阻塞/.test(value);
}

export function RoomBoard({
  groups,
  onOpenRoom,
  onCreateConversation,
}: RoomBoardProps) {
  const statusByJid = useRoomsStore((s) => s.statusByJid);
  const roomJids = useRoomsStore((s) => s.roomJids);
  const ensure = useRoomsStore((s) => s.ensure);
  const reload = useRoomsStore((s) => s.reload);

  // 挂载即补一次读取；store 内部幂等，重复调用不会重复打接口
  useEffect(() => {
    ensure(groups);
  }, [groups, ensure]);

  const rooms = Object.entries(groups)
    .filter(([jid]) => roomJids.has(jid))
    .sort(
      (a, b) =>
        new Date(b[1].lastMessageTime || b[1].added_at || 0).getTime() -
        new Date(a[1].lastMessageTime || a[1].added_at || 0).getTime(),
    );

  return (
    <aside
      data-room-board
      className="hidden w-[300px] flex-shrink-0 flex-col border-r border-border/70 bg-surface/40 xl:flex"
    >
      <div className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-border px-4">
        <DoorOpen className="size-4 text-[#8b6333]" />
        <span className="text-[13px] font-semibold">房间</span>
        <span className="text-[11px] text-muted-foreground">{rooms.length}</span>
        <button
          type="button"
          onClick={() => {
            reload();
            // reload 清空 requested 后，下一次 ensure 才会重新请求
            queueMicrotask(() => ensure(groups));
          }}
          title="刷新状态牌"
          className="ml-auto grid size-6 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        >
          <RefreshCw className="size-3.5" />
        </button>
        {/* 新建对话：去掉左栏后这里就是唯一入口（docs/86 v3） */}
        <button
          type="button"
          onClick={onCreateConversation}
          title="新建对话"
          className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-white px-2 text-[11px] text-foreground/80 hover:border-[#d9c49b] hover:bg-[#fdfaf3]"
        >
          <Plus className="size-3" />
          新建对话
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5">
        {rooms.length === 0 ? (
          <div className="mt-6 px-2 text-center">
            <p className="text-[12px] font-medium text-foreground/70">暂无房间</p>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              跨天的深度任务交给我，
              <br />
              我会开个房间，门口挂牌。
            </p>
          </div>
        ) : (
          rooms.map(([jid, g]) => {
            const st = statusByJid[jid];
            if (st?.kind !== 'ok') return null;
            return (
              <div
                key={jid}
                onClick={() => onOpenRoom(jid, g.folder)}
                className="group mb-2 cursor-pointer rounded-lg border border-border bg-white p-2.5 transition-colors hover:border-[#d9c49b] hover:bg-[#fdfaf3]"
              >
                <div className="mb-1.5 flex items-start gap-1.5">
                  <span className="min-w-0 flex-1 break-words text-[12px] font-semibold leading-snug">
                    {g.name || g.folder}
                  </span>
                  <SquareArrowOutUpRight className="mt-0.5 size-3 flex-shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                </div>

                <div className="rounded border border-[#eae4d6] bg-[#fbfaf6] px-2 py-1.5">
                  {st.lines.map((line, i) => {
                    const { key, value } = splitKeyValue(line);
                    const warn = isAttention(key, value);
                    return (
                      <div
                        key={i}
                        className="text-[11px] leading-[1.7] text-[#3c4a5e]"
                      >
                        {key ? (
                          <>
                            <span
                              className={
                                warn ? 'text-[#a8412a]' : 'text-[#98a1b3]'
                              }
                            >
                              {key}：
                            </span>
                            <span className={warn ? 'text-[#a8412a]' : ''}>
                              {value}
                            </span>
                          </>
                        ) : (
                          line
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="flex-shrink-0 border-t border-border px-4 py-2.5">
        <p className="text-[10px] leading-relaxed text-muted-foreground">
          只看门口状态牌，点开才进房间
        </p>
      </div>
    </aside>
  );
}
