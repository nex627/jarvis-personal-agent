/**
 * Room runtime helpers (docs/113).
 *
 * A "room" is not a new entity — it is a spawn SubAgent attached to a
 * conversation. This module only wraps existing db functions; it owns no
 * schema and no business logic beyond shaping the response. Keeping it thin
 * means removing rooms later = deleting the mount points, not untangling
 * core logic.
 */
import { listRoomsByConversation, getAgent } from './db.js';
import type { SubAgent } from './types.js';

export interface RoomView {
  id: string;
  name: string;
  status: SubAgent['status'];
  kind: SubAgent['kind'];
  source_kind: SubAgent['source_kind'];
  created_at: string;
  completed_at: string | null;
  result_summary: string | null;
  /** True for rooms that need user attention (pending confirmation / stuck). */
  needs_attention: boolean;
}

/** Attention heuristic — mirrors the old RoomBoard.isAttention() (docs/113 §五). */
function needsAttention(room: SubAgent): boolean {
  if (room.status === 'error') return true;
  const text = `${room.name} ${room.result_summary ?? ''}`;
  return /待确认|待拍板|停机窗口|阻塞|卡点|告急|风险|等你|需要你/.test(text);
}

export function listRooms(chatJid: string): RoomView[] {
  return listRoomsByConversation(chatJid).map((room) => ({
    id: room.id,
    name: room.name,
    status: room.status,
    kind: room.kind,
    source_kind: room.source_kind ?? null,
    created_at: room.created_at,
    completed_at: room.completed_at,
    result_summary: room.result_summary ?? null,
    needs_attention: needsAttention(room),
  }));
}

export function getRoom(roomId: string): RoomView | null {
  const room = getAgent(roomId);
  if (!room || room.kind !== 'spawn') return null;
  return {
    id: room.id,
    name: room.name,
    status: room.status,
    kind: room.kind,
    source_kind: room.source_kind ?? null,
    created_at: room.created_at,
    completed_at: room.completed_at,
    result_summary: room.result_summary ?? null,
    needs_attention: needsAttention(room),
  };
}
