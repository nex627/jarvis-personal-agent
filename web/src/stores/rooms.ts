/**
 * 房间索引（共享）
 *
 * 🔴 为什么要有这个 store：左栏「对话列表」必须排除房间，右栏「房间看板」只列房间。
 * 两边如果各自读一次 STATUS.md，会重复请求、还可能不一致（一次成功一次失败）。
 * 「是不是房间」的唯一判据是**目录里有没有 STATUS.md**，所以结果只能有一份。
 *
 * 判定（docs/86 §2，用户拍板允许中文 folder，故不用 room- 前缀）：
 *   1. jid 以 `web:` 开头
 *   2. is_home = 0（Home 是前台，门口不挂牌）
 *   3. 目录里存在 STATUS.md
 *
 * 只读，复用既有 `/api/groups/:jid/files/preview/:path`，不新增后端接口。
 */
import { create } from 'zustand';
import { toBase64Url } from './files';
import { withBasePath } from '../utils/url';
import type { GroupInfo } from '../types';

const STATUS_FILE = 'STATUS.md';
/** 状态牌最多展示行数（方案要求 ≤5 行，留 1 行余量给不带 key 的纯文本）。 */
const STATUS_MAX_LINES = 6;

export type RoomStatus =
  | { kind: 'loading' }
  | { kind: 'ok'; lines: string[] }
  | { kind: 'missing' };

interface RoomsState {
  /** jid → 状态牌读取结果 */
  statusByJid: Record<string, RoomStatus>;
  /**
   * 已确认是房间的 jid 集合（派生字段，随 statusByJid 一起更新）。
   * 🔴 必须是存下来的稳定引用：若做成 selector 每次 new Set()，
   * zustand 的 Object.is 比较永远不等 ⇒ 无限重渲染。
   */
  roomJids: Set<string>;
  /** 已发起过请求的 jid（幂等，避免重复打接口） */
  requested: Set<string>;
  /** 为所有「可能是房间」的工作区补一次读取 */
  ensure: (groups: Record<string, GroupInfo>) => void;
  /** 强制重读（刷新按钮） */
  reload: () => void;
}

/** 从 statusByJid 重算 roomJids：只有读到 STATUS.md 的才算房间。 */
function deriveRoomJids(
  statusByJid: Record<string, RoomStatus>,
): Set<string> {
  const out = new Set<string>();
  for (const [jid, st] of Object.entries(statusByJid)) {
    if (st.kind === 'ok') out.add(jid);
  }
  return out;
}

/** 剥掉首行【房间-xxx】标题，标题由卡片自己渲染。 */
function normalizeLines(raw: string): string[] {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length && /^【.*】$/.test(lines[0].trim())) lines.shift();
  return lines.slice(0, STATUS_MAX_LINES);
}

export const useRoomsStore = create<RoomsState>((set, get) => ({
  statusByJid: {},
  roomJids: new Set<string>(),
  requested: new Set<string>(),

  ensure: (groups) => {
    const { requested } = get();
    const pending: string[] = [];
    for (const [jid, g] of Object.entries(groups)) {
      if (!jid.startsWith('web:') || g.is_home || !g.folder) continue;
      if (requested.has(jid)) continue;
      pending.push(jid);
    }
    if (!pending.length) return;

    const requestedNext = new Set(requested);
    for (const jid of pending) requestedNext.add(jid);
    set((prev) => {
      const next = { ...prev.statusByJid };
      for (const jid of pending) next[jid] = { kind: 'loading' };
      return { statusByJid: next, requested: requestedNext };
    });

    for (const jid of pending) {
      const enc = toBase64Url(STATUS_FILE);
      const url = withBasePath(
        `/api/groups/${encodeURIComponent(jid)}/files/preview/${enc}`,
      );
      // preview 返回文件原文（text/markdown），不是 JSON ⇒ 必须用 text()
      fetch(url, { credentials: 'include' })
        .then((res) => (res.ok ? res.text() : null))
        .then((text) => {
          set((prev) => {
            const statusByJid = {
              ...prev.statusByJid,
              [jid]:
                text && text.trim()
                  ? ({ kind: 'ok', lines: normalizeLines(text) } as RoomStatus)
                  : ({ kind: 'missing' } as RoomStatus),
            };
            return { statusByJid, roomJids: deriveRoomJids(statusByJid) };
          });
        })
        .catch(() => {
          // 文件不存在 / 无权读取 / 网络失败统一降级，不打扰用户
          set((prev) => {
            const statusByJid = {
              ...prev.statusByJid,
              [jid]: { kind: 'missing' } as RoomStatus,
            };
            return { statusByJid, roomJids: deriveRoomJids(statusByJid) };
          });
        });
    }
  },

  reload: () => {
    set({
      statusByJid: {},
      roomJids: new Set<string>(),
      requested: new Set<string>(),
    });
  },
}));
