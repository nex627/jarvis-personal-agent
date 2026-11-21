/**
 * 把「工作区 × 子会话」摊平成一个列表，按最后活跃时间倒序。
 *
 * 为什么要有这个 hook：现行 /chat 是两级（专家 → 工作区 → 子会话），
 * 想看"最近聊过什么"要点三次。外贸版实际只用一个智能体（总调度），
 * 两级结构纯属白撑。这里把工作区降级成行内标签，一屏看全。
 *
 * 逻辑移植自 hc-base `WorkbenchV5Page.tsx:867-930`，只抄摊平这段，
 * 不抄组件树（两个代码库各自演进，组件绑定会互相拖累）。
 */
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useChatStore } from '../stores/chat';
import { useGroupsStore } from '../stores/groups';
import { useRoomsStore } from '../stores/rooms';
import type { AgentInfo, GroupInfo } from '../types';

/**
 * 子会话置顶的存储键。
 *
 * 为什么不进数据库：`agents` 表没有 pinned_at 字段，加字段要动表 + 接口 + 迁移；
 * v5 就是这么做的（`hc-v5-pinned`），先对齐行为，等真要跨设备同步再升。
 * 主对话仍然用服务端 `registered_groups.pinned_at`（老页面共用，跨设备一致）。
 */
const PIN_KEY = 'hc-flat-pinned';

function loadLocalPinned(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PIN_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveLocalPinned(keys: string[]) {
  try {
    window.localStorage.setItem(PIN_KEY, JSON.stringify(keys));
  } catch {
    /* 隐私模式写不进去：本次会话内仍然有效，不阻塞 */
  }
}

export interface FlatConversation {
  /** 稳定 key：主对话 = jid；子会话 = `${jid}#agent:${id}` */
  key: string;
  /** 所属工作区 jid（ChatView 要的就是它） */
  groupJid: string;
  /** 工作区 folder，拼 URL 用 */
  folder: string;
  /** 子会话 id；主对话为 null */
  agentId: string | null;
  /** 显示标题：主对话 = 直接对话/工作区名；子会话 = 会话名 */
  title: string;
  /** 最后一条消息预览（单行截断） */
  preview: string;
  /** 排序用时间戳（毫秒） */
  ts: number;
  /** 该行是否正在生成 */
  running: boolean;
  /** 工作区名，作为行内标签显示 */
  workspaceName: string;
  /** 是否是本人的 home（「直接对话」） */
  isHome: boolean;
  /** 专家/智能体名 */
  expertName: string;
  emoji?: string | null;
  color?: string | null;
  imageUrl?: string | null;
  /** 是否置顶 */
  pinned: boolean;
}

/**
 * 从 GroupInfo 抽公共字段。
 *
 * 🔴 不含 `isHome`：那个要**按行**算。子会话虽然挂在 home 工作区下，
 *    它自己不是"直接对话"，标成 home 会让工作区标签消失、看起来像主会话
 *    （实测：回放会话标了 home，顶部条丢了工作区标签）。
 */
function baseOf(jid: string, g: GroupInfo): Omit<FlatConversation, 'key' | 'agentId' | 'title' | 'preview' | 'ts' | 'running' | 'isHome'> {
  return {
    groupJid: jid,
    folder: g.folder,
    workspaceName: g.name,
    expertName: g.agent_profile_name || '总调度',
    emoji: g.agent_profile_avatar_emoji,
    color: g.agent_profile_avatar_color,
    imageUrl: g.agent_profile_avatar_url,
    pinned: !!g.pinned_at,
  };
}

/** 「刚建的」窗口：v5 同口径，24 小时。 */
const FRESH_MS = 24 * 60 * 60 * 1000;

function isFresh(createdAt: string | null | undefined): boolean {
  const ts = Date.parse(createdAt || '');
  return ts > 0 && Date.now() - ts < FRESH_MS;
}

/**
 * 主对话一律显示 —— 新工作区得能点进去说话。
 * （子会话则要过滤：空的子会话多半是点了"新对话"没说话留下的壳）
 *
 * 🔴 2026-11-06 修：原判定只看 `latest_message?.content || last_active_at`，
 *    而 `POST /api/groups/:jid/sessions` 建会话时这两个字段都是空的 ——
 *    于是点完「新对话」，列表里什么都不出现，看起来像没建成（用户实际踩到）。
 *    v5 早就处理了这件事（`WorkbenchV5Page.tsx:167`
 *    `shouldShow = !!preview || isFresh(ts)`，注释原话：「空会话不铺满列表，
 *    但刚建的（24h 内）要留着，否则用户点完「新建」像是没建成」）；
 *    本文件头部写明摊平逻辑移植自 v5，但当时漏抄了这一条。
 *
 *    这里只做**加法**：原本能显示的仍按原条件显示，只是额外放行 24h 内新建的空会话，
 *    过期后自动重新隐藏，不会像「永久显示空壳」那样堆积。
 */
function shouldShowAgent(a: AgentInfo): boolean {
  if (a.kind !== 'conversation') return false;
  return !!(
    a.latest_message?.content ||
    a.last_active_at ||
    isFresh(a.created_at)
  );
}

export function useFlatConversations(): {
  items: FlatConversation[];
  loading: boolean;
  /** 置顶：主对话走服务端 pinned_at，子会话走 localStorage（见文件头说明） */
  togglePin: (item: FlatConversation) => void;
} {
  const groups = useChatStore((s) => s.groups);
  const agents = useChatStore((s) => s.agents);
  const loadAgents = useChatStore((s) => s.loadAgents);
  const loading = useChatStore((s) => s.loading);
  /**
   * 🔴 2026-11-21 修「生成中」永久转圈（docs/114）：子会话是否在跑，只看权威
   * `activeRuns`（由服务端 active_run_snapshot 推送，key = `${jid}#agent:${id}`），
   * 不再信 `agents[].status` —— 后者在 runner 挂起 / 异常中断时会残留 running
   * 僵尸值，导致列表永久转圈（测试服实测 2 条僵尸对应 2 行永久转）。
   * 权威快照里没有 = 没在跑，即使 DB status 是 running 也不转。
   * 首屏 WS 未连、快照未到时 activeRuns 为空，真在跑的子会话会短暂不转，
   * 快照到达后即正确——比永久误转可接受。
   */
  const activeRuns = useChatStore((s) => s.activeRuns);
  const togglePinServer = useChatStore((s) => s.togglePin);
  const runnerStates = useGroupsStore((s) => s.runnerStates);
  /**
   * 房间索引（共享 store）：已确认是房间的 jid 在这里排除掉，
   * 房间只出现在右栏看板（docs/86 §2「一个房间只出现一次」）。
   * 取的是 store 里存好的稳定 Set 引用，不要写成 selector 里 new Set()。
   */
  const roomJids = useRoomsStore((s) => s.roomJids);

  // 子会话置顶（localStorage）。v5 原方案：会话级没有 pinned_at 字段，
  // 走本地存 key 数组，零后端改动，子会话也能置顶。
  const [localPinned, setLocalPinned] = useState<string[]>(() => loadLocalPinned());

  // 每个工作区拉一次子会话列表。store 内有缓存，重复调用不会重复发请求。
  // 用 ref 记录已请求过的 jid，避免 groups 对象每次刷新都重新遍历触发。
  //
  // 🔴 2026-11-05 修 D1（第三处缺口）：失败必须回滚 `requested`。
  //    `loadAgents` 内部是 `catch { /* Silent fail */ }`，不抛错，所以不能靠 catch。
  //    原写法「先 add 再 fire-and-forget」意味着：只要那一次请求失败（401 / 408 超时
  //    / 网络抖动），这一行就**永远不会再重试** —— 该工作区的子会话在列表里永久消失。
  //    这里改用「拉完检查 agents[jid] 是否落地」来判定成败，没落地就允许下次重进。
  const requested = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const [jid, g] of Object.entries(groups)) {
      if (!jid.startsWith('web:') || !g.folder) continue;
      if (requested.current.has(jid)) continue;
      requested.current.add(jid);
      void loadAgents(jid).then(() => {
        // agents[jid] 是 undefined ⇒ 请求失败（成功一定会写入，哪怕是空数组）
        if (!useChatStore.getState().agents[jid]) {
          requested.current.delete(jid);
        }
      });
    }
  }, [groups, loadAgents]);

  const items = useMemo(() => {
    const out: FlatConversation[] = [];
    for (const [jid, g] of Object.entries(groups)) {
      // 只列 web 工作区：飞书/IM 会话有自己的入口，混进来会让列表变噪音
      if (!jid.startsWith('web:') || !g.folder) continue;
      // 🔴 房间不进左栏（docs/86 §2）：房间在右栏看板，同一件事不能列两遍。
      // 判定结果来自共享的 rooms store，与 RoomBoard 读的是同一份数据。
      // loading / missing 都不排除 —— 只有真读到 STATUS.md 才算房间，
      // 否则用户手动建的空工作区会从列表里消失。
      if (roomJids.has(jid)) continue;
      const base = baseOf(jid, g);

      // ① 主对话一行（一律显示：新工作区得能点进去说话）
      out.push({
        ...base,
        key: jid,
        agentId: null,
        // 只有主对话才可能是「直接对话」；子会话自己不是 home
        isHome: !!g.is_my_home,
        title: g.is_my_home ? '对话' : g.name,
        preview: g.lastMessage || '还没有开始，说一句试试。',
        ts: Date.parse(g.lastMessageTime || g.added_at || '') || 0,
        running: runnerStates[jid] === 'running',
      });

      // ② 每个 conversation 子会话一行
      for (const a of agents[jid] ?? []) {
        if (!shouldShowAgent(a)) continue;
        const key = `${jid}#agent:${a.id}`;
        out.push({
          ...base,
          key,
          agentId: a.id,
          isHome: false,
          // 子会话置顶来自 localStorage，覆盖 base.pinned（那是工作区级）
          pinned: localPinned.includes(key),
          title: a.name || '未命名会话',
          preview: a.latest_message?.content || '还没有开始',
          ts:
            Date.parse(
              a.last_active_at || a.latest_message?.timestamp || a.created_at || '',
            ) || 0,
          // docs/114：子会话转圈只认权威 activeRuns（僵尸 status 不算）；
          // 主会话仍走 runnerStates（其已有 syncRunnerStates 权威兜底）。
          running: !!activeRuns[key] || runnerStates[jid] === 'running',
        });
      }
    }
    // 置顶优先，其次按最后活跃倒序
    out.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.ts - a.ts;
    });
    return out;
  }, [groups, agents, runnerStates, activeRuns, localPinned]);

  /**
   * 置顶开关。
   *   - 主对话（agentId=null）：调服务端 `togglePin(jid)`，改 `pinned_at`；
   *   - 子会话：写 localStorage（服务端没有这个字段）。
   */
  const togglePin = useCallback(
    (item: FlatConversation) => {
      if (item.agentId === null) {
        void togglePinServer(item.groupJid);
        return;
      }
      setLocalPinned((prev) => {
        const next = prev.includes(item.key)
          ? prev.filter((k) => k !== item.key)
          : [...prev, item.key];
        saveLocalPinned(next);
        return next;
      });
    },
    [togglePinServer],
  );

  return { items, loading, togglePin };
}
