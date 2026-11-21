/**
 * In-conversation room layer (docs/113 batch 3, 14:12 revised).
 *
 * Rendered inside the main conversation flow, NEVER pushed into the messages
 * array. This component OWNS the single RoomDrawer instance; its open state is
 * lifted into the rooms-v2 store so the desktop top-right button (injected in
 * WorkbenchHeader) and this narrow-screen bottom row share ONE drawer.
 *
 * - desktop (md+)   -> bottom row hidden; trigger lives in WorkbenchHeader actions
 * - narrow (<md)    -> bottom "执行详情" row (顶栏在窄屏隐藏，保留此入口)
 * - needs_attention -> an inline ask card floating above the composer
 * - flag off        -> component is not mounted at all (ChatView gate) => zero UI
 */
import { useEffect } from 'react';
import { ChevronRight, Layers3 } from 'lucide-react';
import { useRoomsV2Store, EMPTY_ROOMS } from '../../stores/rooms-v2';
import { RoomAskCard } from './RoomCard';
import { RoomDrawer } from './RoomDrawer';

export function RoomStrip({ groupJid }: { groupJid: string }) {
  const rooms = useRoomsV2Store((s) => s.roomsByJid[groupJid] ?? EMPTY_ROOMS);
  const loading = useRoomsV2Store((s) => s.loadingByJid[groupJid] ?? false);
  const fetchRooms = useRoomsV2Store((s) => s.fetchRooms);
  // Shared with the desktop top-right button via store (docs/113 14:12).
  const drawerOpen = useRoomsV2Store((s) => s.drawerJid === groupJid);
  const openDrawer = useRoomsV2Store((s) => s.openDrawer);
  const closeDrawer = useRoomsV2Store((s) => s.closeDrawer);

  useEffect(() => {
    fetchRooms(groupJid);
  }, [groupJid, fetchRooms]);

  const active = rooms.filter(
    (r) => r.status === 'running' || r.status === 'idle',
  ).length;
  const asks = rooms.filter((r) => r.needs_attention && r.status !== 'completed');

  // Label adapts: running rooms show the live count; otherwise a neutral,
  // always-present "执行详情" so the drawer is discoverable even when empty.
  const triggerLabel =
    active > 0
      ? `${active} 个子任务进行中`
      : rooms.length > 0
        ? `执行详情 · ${rooms.length} 个子任务`
        : '执行详情';

  return (
    <div data-room-strip className="px-3">
      {/* 窄屏专用入口：桌面 (md+) 顶栏已有右上角按钮，此处隐藏避免重复 */}
      <button
        type="button"
        onClick={() => openDrawer(groupJid)}
        className="mb-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground md:hidden"
        title="查看执行详情"
      >
        <Layers3 className="h-3 w-3" />
        <span>{triggerLabel}</span>
        <ChevronRight className="ml-auto h-3 w-3" />
      </button>
      {asks.map((room) => (
        <RoomAskCard key={room.id} room={room} />
      ))}
      <RoomDrawer
        open={drawerOpen}
        onOpenChange={(o) => { if (!o) closeDrawer(); }}
        rooms={rooms}
        loading={loading}
      />
    </div>
  );
}
