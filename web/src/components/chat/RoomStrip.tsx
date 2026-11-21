/**
 * In-conversation room layer (docs/113 batch 3).
 *
 * Rendered inside the main conversation flow, NEVER pushed into the messages
 * array. Default footprint is one thin line only when rooms are active; when
 * there are no rooms it renders nothing at all (user sees zero "room" UI).
 *
 * - running rooms   -> one thin status line + a light "执行详情" trigger
 * - needs_attention -> an inline ask card floating above the composer
 * - no rooms        -> null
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

  if (!loading && rooms.length === 0) return null;

  const active = rooms.filter(
    (r) => r.status === 'running' || r.status === 'idle',
  ).length;
  const asks = rooms.filter((r) => r.needs_attention && r.status !== 'completed');

  return (
    <div data-room-strip className="px-3">
      {active > 0 && (
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="mb-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          title="查看执行详情"
        >
          <Layers3 className="h-3 w-3" />
          <span>{active} 个子任务进行中</span>
          <ChevronRight className="ml-auto h-3 w-3" />
        </button>
      )}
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
