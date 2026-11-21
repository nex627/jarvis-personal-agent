/**
 * Rooms v2 store (docs/113). Rooms = spawn records attached to a conversation.
 * Kept separate from chat.ts on purpose — room data never enters the messages
 * array (which is guarded by mergeMessagesChronologically + cursor paging).
 */
import { create } from 'zustand';
import { api } from '../api/client';

export interface RoomView {
  id: string;
  name: string;
  status: 'idle' | 'running' | 'completed' | 'error';
  kind: 'task' | 'conversation' | 'spawn';
  source_kind: string | null;
  created_at: string;
  completed_at: string | null;
  result_summary: string | null;
  needs_attention: boolean;
}

interface RoomsV2State {
  roomsByJid: Record<string, RoomView[]>;
  loadingByJid: Record<string, boolean>;
  /** docs/113 14:12：抽屉开合提升到 store，让顶栏右上角按钮与窄屏底部行共享同一个抽屉 */
  drawerJid: string | null;
  openDrawer: (jid: string) => void;
  closeDrawer: () => void;
  fetchRooms: (jid: string) => Promise<void>;
  clearRooms: (jid: string) => void;
}

/**
 * Stable empty array. Zustand v5 uses useSyncExternalStore: a selector that
 * returns a fresh `?? []` on every call makes getSnapshot unstable and throws
 * React #185 (max update depth). Always hand back this same reference.
 */
export const EMPTY_ROOMS: RoomView[] = [];

export const useRoomsV2Store = create<RoomsV2State>((set) => ({
  roomsByJid: {},
  loadingByJid: {},
  drawerJid: null,
  openDrawer: (jid: string) => set({ drawerJid: jid }),
  closeDrawer: () => set({ drawerJid: null }),

  fetchRooms: async (jid: string) => {
    if (!jid) return;
    set((s) => ({ loadingByJid: { ...s.loadingByJid, [jid]: true } }));
    try {
      const data = await api.get<{ rooms: RoomView[] }>(
        `/api/rooms/${encodeURIComponent(jid)}`,
      );
      set((s) => ({
        roomsByJid: { ...s.roomsByJid, [jid]: Array.isArray(data?.rooms) ? data.rooms : [] },
      }));
    } catch {
      // Fail-closed: keep an empty list, never break the conversation page.
      set((s) => ({ roomsByJid: { ...s.roomsByJid, [jid]: [] } }));
    } finally {
      set((s) => ({ loadingByJid: { ...s.loadingByJid, [jid]: false } }));
    }
  },

  clearRooms: (jid: string) =>
    set((s) => {
      const roomsByJid = { ...s.roomsByJid };
      delete roomsByJid[jid];
      return { roomsByJid };
    }),
}));
