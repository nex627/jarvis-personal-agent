/**
 * In-conversation room layer (docs/113 batch 3, 11:38 revised).
 *
 * Rendered inside the main conversation flow, NEVER pushed into the messages
 * array. A single thin "执行详情" trigger line is ALWAYS present (light entry,
 * docs/113 变更记录 11:38); expanding it opens the drawer, which shows either
 * the running sub-tasks or an empty state. This is deliberately kept as the
 * only always-on footprint — no room list, no jump action, no panel.
 *
 * - any state       -> one thin "执行详情" trigger (label adapts to room count)
 * - needs_attention -> an inline ask card floating above the composer
 * - flag off        -> component is not mounted at all (ChatView gate) => zero UI
 */
import { useEffect, useState } from 'react';
import { ChevronRight, Layers3 } from 'lucide-react';
import { useRoomsV2Store, EMPTY_ROOMS } from '../../stores/rooms-v2';
import { RoomAskCard } from './RoomCard';
import { RoomDrawer } from './RoomDrawer';

export function RoomStrip({ groupJid }: { groupJid: string }) {
  const rooms = useRoomsV2Store((s) => s.roomsByJid[groupJid] ?? EMPTY_ROOMS);
  const loading = useRoomsV2Store((s) => s.loadingByJid[groupJid] ?? false);
  const fetchRooms = useRoomsV2Store((s) => s.fetchRooms);
  const [drawerOpen, setDrawerOpen] = useState(false);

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
      <button
        type="button"
        onClick={() => setDrawerOpen(true)}
        className="mb-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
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
        onOpenChange={setDrawerOpen}
        rooms={rooms}
        loading={loading}
      />
    </div>
  );
}
