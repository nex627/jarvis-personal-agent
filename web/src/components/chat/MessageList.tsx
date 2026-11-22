import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Message,
  useChatStore,
  lastReplyIsHeldPartial,
} from '../../stores/chat';
import { MessageBubble } from './MessageBubble';
import { StreamingDisplay } from './StreamingDisplay';
import { EmojiAvatar } from '../common/EmojiAvatar';
import { ErrorBoundary } from '../common';
import {
  Loader2,
  ChevronUp,
  ChevronDown,
  AlertTriangle,
  Code2,
  Zap,
  BookOpen,
  Wrench,
} from 'lucide-react';
import { useDisplayMode } from '../../hooks/useDisplayMode';
import { useUiStyle } from '../../hooks/useUiStyle';
import { readSummonHeader } from './SummonCard';
import { resolveSystemMessage } from '../../lib/system-message-registry';
import {
  getPresentedMessageContent,
  isHeldBackgroundAcknowledgement,
} from '../../lib/message-presentation';
import {
  getMessageDisplayTimestamp,
  orderMessagesForTimeline,
} from '../../lib/message-timeline';
import { resolveAgentDisplayIdentity } from '../../utils/agent-identity';
import { useAuthStore } from '../../stores/auth';
import type { InteractionMode } from '../../types';

interface MessageListProps {
  messages: Message[];
  loading: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  /** Increment to force scroll to bottom (e.g. after sending a message) */
  scrollTrigger?: number;
  /** Current group JID — used to save/restore scroll position across group switches */
  groupJid?: string;
  /** Whether the agent is currently processing */
  isWaiting?: boolean;
  /** If set, this MessageList is showing a sub-agent's messages */
  agentId?: string;
  /** Human-readable name of the active conversation for empty-state clarity */
  contextLabel?: string;
  /** Agent Profile identity for every conversation in this workspace */
  agentName?: string;
  agentAvatarUrl?: string | null;
  agentAvatarEmoji?: string | null;
  agentAvatarColor?: string | null;
  interactionMode?: InteractionMode;
  /** Callback to send a message (used for quick prompts in empty state) */
  onSend?: (content: string) => void;
}

type FlatItem =
  | { type: 'date'; content: string }
  | { type: 'divider'; content: string }
  | { type: 'spawn'; content: string }
  | { type: 'error'; content: string }
  | { type: 'message'; content: Message };

// Intl.DateTimeFormat construction is expensive; reuse one instance across all
// rows so flatMessages doesn't re-pay the cost per message on every re-group.
const DATE_LABEL_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const quickPrompts = [
  { icon: Code2, title: '分析代码', desc: '帮我阅读和分析一段代码的逻辑' },
  { icon: Zap, title: '自动化脚本', desc: '编写一个自动化处理任务的脚本' },
  { icon: BookOpen, title: '技术概念', desc: '用简单的语言解释一个技术概念' },
  { icon: Wrench, title: '调试问题', desc: '帮我定位和修复一个 Bug' },
];
const businessPrompts = [
  { icon: BookOpen, title: '客户跟进', desc: '请查看我今天需要联系的客户，列出跟进建议。' },
  { icon: Code2, title: '邮件处理', desc: '请汇总我尚未处理的邮件，标出需要回复的客户。' },
  { icon: Zap, title: '客户开发', desc: '请协助我设置每日客户开发任务，先确认产品、目标市场与数量。' },
  { icon: Wrench, title: '订单提醒', desc: '请检查待收款和待发货订单，列出需要关注的事项。' },
];

/**
 * 尾部仍在续写时的活性指示（docs/121）。
 *
 * 压缩/截断续写期间，服务端会把「⚠️ 上下文压缩中，稍后自动继续」写进正文尾部；
 * 而这一段落地的同时 waiting 已被清零，StreamingDisplay 随之不再渲染，
 * 界面就只剩一行不动的字，看起来像卡死。这里只补一个每秒跳动的指示，
 * 不碰 waiting / streaming / 游标任何状态机。
 */
function HeldTailIndicator({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2"
      data-held-tail-indicator=""
      role="status"
      aria-live="polite"
    >
      <Loader2
        aria-hidden="true"
        className="h-4 w-4 animate-spin text-primary motion-reduce:animate-none"
      />
      <span className="text-sm text-muted-foreground">
        仍在续写 · 已等待 {seconds}s
      </span>
      {seconds >= 90 && (
        <span className="text-xs text-muted-foreground/70">
          长时间没有输出，可以点停止后重发
        </span>
      )}
    </div>
  );
}

export function MessageList({
  messages,
  loading,
  hasMore,
  onLoadMore,
  scrollTrigger,
  groupJid,
  isWaiting,
  agentId,
  contextLabel,
  agentName,
  agentAvatarUrl,
  agentAvatarEmoji,
  agentAvatarColor,
  interactionMode = 'assistant',
  onSend,
}: MessageListProps) {
  const { mode: displayMode } = useDisplayMode();
  const { uiStyle } = useUiStyle();
  // 尾部是不是「还在被原地改写」的挂起段（压缩/截断续写）。返回起始时间戳，
  // 由 HeldTailIndicator 每秒累加，让等待可感知。见 docs/121。
  //
  // docs/123：必须再加一道服务端权威闸门。仅凭正文提示会误报——历史消息里可能
  // 残留「⚠️ 上下文压缩中」，而 activeRuns 才是"这个会话此刻真的在跑"的唯一权威。
  // 两者同时成立才显示，避免进入页面的瞬间闪一个假指示器。
  const activeRunKey =
    groupJid && agentId ? `${groupJid}#agent:${agentId}` : (groupJid ?? '');
  const serverRunActive = useChatStore((s) =>
    activeRunKey ? Boolean(s.activeRuns[activeRunKey]) : false,
  );
  // docs/132 P1：首选服务端 run_held/snapshot 带来的 heldSince（服务端时钟，
  // WS 重连不归零）。HELD_NOTICE_PATTERN 文本判定降级为旧服务端兜底（R2）。
  const serverHeldSince = useChatStore((s) => {
    const held = activeRunKey ? s.activeRuns[activeRunKey]?.held : undefined;
    if (!held) return null;
    const since = Date.parse(held.heldSince);
    return Number.isFinite(since) ? since : null;
  });
  const heldTailSince = useMemo(() => {
    if (!serverRunActive) return null;
    if (serverHeldSince !== null) return serverHeldSince;
    // 旧服务端兜底：正文文本提示 + activeRuns 闸门（docs/121/123）。
    if (!lastReplyIsHeldPartial(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message.is_from_me || message.sender === '__system__') continue;
      const startedAt = Date.parse(message.timestamp);
      return Number.isFinite(startedAt) ? startedAt : Date.now();
    }
    return Date.now();
  }, [messages, serverRunActive, serverHeldSince]);
  const thinkingCache = useChatStore((s) => s.thinkingCache ?? {});
  const thinkingDurationCache = useChatStore(
    (s) => s.thinkingDurationCache ?? {},
  );
  const hasWorkflowCard = useChatStore((state) => {
    const current = agentId
      ? state.agentStreaming[agentId]
      : state.streaming[groupJid ?? ''];
    return Object.values(current?.taskStates ?? {}).some(
      (task) => task.taskType === 'local_workflow' && task.workflowRun,
    );
  });
  // Spawn agents: selector returns stable reference (the agents array itself),
  // then useMemo filters for spawn kind. Direct .filter() in selector causes
  // infinite re-render because Zustand sees a new array reference every time.
  const allAgentsForSpawn = useChatStore((s) =>
    groupJid ? s.agents[groupJid] : undefined,
  );
  const spawnAgents = useMemo(
    () =>
      (allAgentsForSpawn ?? []).filter(
        (a) => a.kind === 'spawn' && a.status === 'running',
      ),
    [allAgentsForSpawn],
  );
  const appearance = useAuthStore((state) => state.appearance);
  const agentIdentity = resolveAgentDisplayIdentity({
    agentName,
    avatarUrl: agentAvatarUrl,
    avatarEmoji: agentAvatarEmoji,
    avatarColor: agentAvatarColor,
    mainAvatarUrl: appearance?.aiAvatarUrl,
    mainAvatarEmoji:
      appearance?.aiAvatarMode === 'emoji'
        ? appearance.aiAvatarEmoji
        : undefined,
    mainAvatarColor:
      appearance?.aiAvatarMode === 'emoji'
        ? appearance.aiAvatarColor
        : undefined,
  });
  const timelineMessages = useMemo(
    () => orderMessagesForTimeline(messages),
    [messages],
  );

  /**
   * 会话起点（最早一条的时间）。列表是虚拟滚动 + 打开即滚到底，
   * 所以"上面还有多少"必须显式写出来 —— 否则一个跑了多轮验收的会话
   * 打开时视口里只有最后一问一答，会被当成"记录丢了"（2026-11-05 实测）。
   */
  const historyStart = useMemo(() => {
    const first = timelineMessages[0];
    if (!first) return null;
    const raw = getMessageDisplayTimestamp(first);
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }, [timelineMessages]);
  const parentRef = useRef<HTMLDivElement>(null);
  const scrollStateRef = useRef({ autoScroll: true, atTop: false });
  const [autoScroll, setAutoScroll] = useState(true);
  const [atTop, setAtTop] = useState(false);
  const prevMessageCount = useRef(timelineMessages.length);
  // Window during which the scroll handler ignores updates and the streaming
  // RAF skips its catch-up scroll, so a user-initiated smooth scroll can run
  // uninterrupted (≈500ms browser default + 100ms slack).
  const smoothScrollUntilRef = useRef(0);
  const smoothCatchUpTimerRef = useRef<number | null>(null);
  const SMOOTH_SCROLL_LOCK_MS = 600;

  const scheduleSmoothCatchUp = useCallback(() => {
    if (smoothCatchUpTimerRef.current !== null) {
      window.clearTimeout(smoothCatchUpTimerRef.current);
    }
    const delay = Math.max(0, smoothScrollUntilRef.current - Date.now()) + 16;
    smoothCatchUpTimerRef.current = window.setTimeout(() => {
      smoothCatchUpTimerRef.current = null;
      if (!scrollStateRef.current.autoScroll) return;
      const parent = parentRef.current;
      if (!parent) return;
      parent.scrollTo({ top: parent.scrollHeight });
    }, delay);
  }, []);

  useEffect(() => {
    return () => {
      if (smoothCatchUpTimerRef.current !== null) {
        window.clearTimeout(smoothCatchUpTimerRef.current);
      }
    };
  }, []);

  // Compute flatMessages (with date headers) before virtualizer
  /** v5 式工作台：召唤消息不显示卡片后，用它把「本轮是谁在答」补给气泡 */
  const summonIdentityByMessageId = useMemo(() => {
    const map = new Map<string, { name: string; avatar?: string }>();
    let pending: { name: string; avatar?: string } | null = null;
    for (const msg of timelineMessages) {
      if (!msg.is_from_me) {
        // 用户消息：如果是召唤消息，记下被召唤者的身份
        const header = readSummonHeader(getPresentedMessageContent(msg));
        if (header) {
          const first = header.members?.[0];
          const name = first?.name || header.title || '';
          if (name) pending = { name, avatar: first?.avatar };
        }
        continue;
      }
      // AI 回复：沿用最近一次召唤的身份
      if (pending) map.set(msg.id, pending);
    }
    return map;
  }, [timelineMessages]);

  const flatMessages = useMemo<FlatItem[]>(() => {
    const grouped = timelineMessages.reduce(
      (acc, msg) => {
        const date = DATE_LABEL_FORMATTER.format(
          new Date(getMessageDisplayTimestamp(msg)),
        );
        if (!acc[date]) acc[date] = [];
        acc[date].push(msg);
        return acc;
      },
      {} as Record<string, Message[]>,
    );

    const items: FlatItem[] = [];
    Object.entries(grouped).forEach(([date, msgs]) => {
      items.push({ type: 'date', content: date });
      msgs.forEach((msg) => {
        const messageHasRunningWorkflow = msg.workflow_runs?.some(
          (run) => run.status === 'running',
        );
        if (
          msg.is_from_me &&
          (hasWorkflowCard || messageHasRunningWorkflow) &&
          isHeldBackgroundAcknowledgement(msg.content)
        ) {
          // While the SDK Workflow is live, its structured card is the single
          // source of truth. The acknowledgement is restored automatically if
          // the card disappears because of an interruption or failed restore.
          return;
        }
        if (
          msg.source_kind === 'interrupt_partial' &&
          msg.finalization_reason === 'interrupted' &&
          !getPresentedMessageContent(msg).trim() &&
          !msg.attachments
        ) {
          return;
        }
        if (msg.sender === '__system__') {
          if (msg.content.startsWith('context_overflow:')) {
            items.push({ type: 'message', content: msg });
          } else {
            const resolved = resolveSystemMessage(msg.content);
            items.push({ type: resolved.style, content: resolved.text });
          }
        } else if (!msg.is_from_me && /^\/(sw|spawn)\s+/i.test(msg.content)) {
          // /sw or /spawn commands render as compact spawn-task cards
          items.push({
            type: 'spawn',
            content: msg.content.replace(/^\/(sw|spawn)\s+/i, ''),
          });
        } else {
          items.push({ type: 'message', content: msg });
        }
      });
    });
    return items;
  }, [timelineMessages, hasWorkflowCard]);

  // Chat always starts at bottom — no scroll position restoration.
  // key={...} on <MessageList> guarantees a fresh mount on group/tab switch.
  const virtualizer = useVirtualizer({
    count: flatMessages.length,
    getScrollElement: () => parentRef.current,
    initialOffset: flatMessages.length > 0 ? 99999999 : 0,
    getItemKey: (index) => {
      const item = flatMessages[index];
      if (!item) return index;
      switch (item.type) {
        case 'date':
          return `date-${item.content}`;
        case 'divider':
          return `div-${index}`;
        case 'spawn':
          return `spawn-${index}`;
        case 'error':
          return `err-${index}`;
        case 'message':
          return item.content.id;
      }
    },
    estimateSize: (index) => {
      const item = flatMessages[index];
      if (!item) return 100;
      switch (item.type) {
        case 'date':
          return 48;
        case 'divider':
        case 'spawn':
        case 'error':
          return 56;
        case 'message': {
          const len = item.content.content.length;
          if (item.content.is_from_me) {
            // AI messages often contain markdown tables, code blocks, and
            // structured content that renders much taller than plain text.
            // A low cap causes the virtualizer to miscalculate total height,
            // leading to scroll position oscillation (visible flickering).
            return Math.max(80, Math.ceil(len / 40) * 24 + 80);
          }
          return Math.max(48, Math.min(200, Math.ceil(len / 80) * 24 + 40));
        }
        default:
          return 100;
      }
    },
    overscan: window.innerWidth < 1024 ? 12 : 8,
  });

  // Detect at-bottom (autoScroll) and at-top (loadMore) via the scroll event.
  // Critically, this fires only on actual scroll events — not when scrollHeight
  // grows during streaming with scrollTop unchanged. So content growth never
  // spuriously flips autoScroll off (the failure mode of the IntersectionObserver
  // approach in PR #455). The ref is updated synchronously to avoid races with
  // the streaming RAF catch-up.
  useEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;

    const handleScroll = () => {
      // While a programmatic smooth scroll is animating, ignore intermediate
      // scroll events — they would briefly set autoScroll=false mid-animation
      // and flicker the floating "scroll to bottom" button.
      if (Date.now() < smoothScrollUntilRef.current) return;

      const { scrollTop, scrollHeight, clientHeight } = parent;
      const isAtBottom = scrollHeight - scrollTop - clientHeight < 10;
      const isAtTop = scrollTop < 50;

      if (scrollStateRef.current.autoScroll !== isAtBottom) {
        scrollStateRef.current.autoScroll = isAtBottom;
        setAutoScroll(isAtBottom);
      }
      if (scrollStateRef.current.atTop !== isAtTop) {
        scrollStateRef.current.atTop = isAtTop;
        setAtTop(isAtTop);
      }

      if (scrollTop < 100 && hasMore && !loading) {
        onLoadMore();
      }
    };

    parent.addEventListener('scroll', handleScroll);
    return () => parent.removeEventListener('scroll', handleScroll);
  }, [hasMore, loading, onLoadMore, groupJid]);

  // 新消息自动滚到底部
  useEffect(() => {
    if (autoScroll && timelineMessages.length > prevMessageCount.current) {
      requestAnimationFrame(() => {
        const parent = parentRef.current;
        if (!parent) return;
        smoothScrollUntilRef.current = Date.now() + SMOOTH_SCROLL_LOCK_MS;
        parent.scrollTo({ top: parent.scrollHeight, behavior: 'smooth' });
        scheduleSmoothCatchUp();
      });
    }
    prevMessageCount.current = timelineMessages.length;
  }, [timelineMessages.length, autoScroll, scheduleSmoothCatchUp]);

  // 外部触发滚到底部（发送消息后）
  useEffect(() => {
    if (scrollTrigger && scrollTrigger > 0) {
      scrollStateRef.current.autoScroll = true;
      setAutoScroll(true);
      requestAnimationFrame(() => {
        const parent = parentRef.current;
        if (!parent) return;
        smoothScrollUntilRef.current = Date.now() + SMOOTH_SCROLL_LOCK_MS;
        parent.scrollTo({ top: parent.scrollHeight, behavior: 'smooth' });
        scheduleSmoothCatchUp();
      });
    }
  }, [scrollTrigger, scheduleSmoothCatchUp]);

  // Fallback: 消息在挂载后加载（首次页面加载时 store 为空）
  // initialOffset 只在挂载时生效，消息后加载需要手动定位
  const initialScrollDone = useRef(flatMessages.length > 0);
  useLayoutEffect(() => {
    if (!initialScrollDone.current && flatMessages.length > 0) {
      initialScrollDone.current = true;
      prevMessageCount.current = timelineMessages.length;
      virtualizer.scrollToIndex(flatMessages.length - 1, { align: 'end' });
      if (parentRef.current) {
        parentRef.current.scrollTop = parentRef.current.scrollHeight;
      }
      setAutoScroll(true);
      // 4-frame rAF chain (~66ms) to wait for measureElement to complete
      let handle: number;
      const correct = (depth: number) => {
        handle = requestAnimationFrame(() => {
          if (parentRef.current) {
            parentRef.current.scrollTop = parentRef.current.scrollHeight;
          }
          if (depth < 3) correct(depth + 1);
        });
      };
      correct(0);
      return () => cancelAnimationFrame(handle);
    }
  }, [flatMessages.length, virtualizer, timelineMessages.length]);

  // Safety net: initialOffset relies on estimated sizes which may be inaccurate.
  // After mount (or when messages load asynchronously), verify we're actually at
  // the bottom and correct if not. Depends on flatMessages.length so that async
  // message loading triggers a fresh round of corrections.
  useEffect(() => {
    if (flatMessages.length === 0) return;
    const timers: number[] = [];
    for (const delay of [50, 150, 300, 500]) {
      timers.push(
        window.setTimeout(() => {
          const el = parentRef.current;
          if (!el) return;
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (gap > 100) {
            el.scrollTop = el.scrollHeight;
          }
        }, delay),
      );
    }
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flatMessages.length]);

  // Auto-scroll when streaming content is active. Subscribes directly to the
  // chat store (no React re-render) and schedules a single rAF-coalesced
  // scrollTo per animation frame, regardless of how many text_delta /
  // thinking_delta updates land. This replaces the 100ms setInterval poll
  // (PR #455 era) which competed with smooth scrolls and caused 3-4 visible
  // jumps when the user scrolled to the bottom mid-stream.
  const hasStreaming = useChatStore((s) =>
    agentId ? !!s.agentStreaming[agentId] : !!s.streaming[groupJid ?? ''],
  );
  useEffect(() => {
    if (!hasStreaming) return;

    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        // Yield to any in-progress smooth scroll so we don't snap-interrupt it.
        if (Date.now() < smoothScrollUntilRef.current) {
          scheduleSmoothCatchUp();
          return;
        }
        if (!scrollStateRef.current.autoScroll) return;
        const parent = parentRef.current;
        if (!parent) return;
        parent.scrollTo({ top: parent.scrollHeight });
      });
    };

    const readStreaming = (state: ReturnType<typeof useChatStore.getState>) =>
      agentId ? state.agentStreaming[agentId] : state.streaming[groupJid ?? ''];

    let prevText = readStreaming(useChatStore.getState())?.partialText ?? '';
    let prevThinking =
      readStreaming(useChatStore.getState())?.thinkingText ?? '';

    const unsubscribe = useChatStore.subscribe((state) => {
      const cur = readStreaming(state);
      const curText = cur?.partialText ?? '';
      const curThinking = cur?.thinkingText ?? '';
      if (curText !== prevText || curThinking !== prevThinking) {
        prevText = curText;
        prevThinking = curThinking;
        schedule();
      }
    });

    return () => {
      unsubscribe();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [hasStreaming, agentId, groupJid, scheduleSmoothCatchUp]);

  const scrollToTop = useCallback(() => {
    parentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const scrollToBottom = useCallback(() => {
    scrollStateRef.current.autoScroll = true;
    setAutoScroll(true);
    smoothScrollUntilRef.current = Date.now() + SMOOTH_SCROLL_LOCK_MS;
    const parent = parentRef.current;
    if (!parent) return;
    parent.scrollTo({ top: parent.scrollHeight, behavior: 'smooth' });
    scheduleSmoothCatchUp();
  }, [scheduleSmoothCatchUp]);

  const showScrollButtons = timelineMessages.length > 0;

  return (
<div data-chat-transcript className="relative flex-1 overflow-hidden overflow-x-hidden">
      <div
        ref={parentRef}
        className="h-full overflow-y-auto overflow-x-hidden pb-10 pt-6"
      >
        <div
          data-chat-column
          className={
            displayMode === 'compact'
              ? 'mx-auto px-4 min-w-0'
              : 'max-w-4xl mx-auto px-4 min-w-0'
          }
        >
          {loading && hasMore && (
            <div className="flex justify-center py-4">
              <Loader2 className="animate-spin text-primary" size={24} />
            </div>
          )}

          {/* 历史锚点：明确告诉用户"上面还有没有、最早到哪天、总共多少条"。
              没有这行时，长会话打开即滚到底，看起来就像只剩最后一问一答。 */}
          {!loading && historyStart && timelineMessages.length > 0 && (
            <div className="flex justify-center pb-1">
              <span className="text-[11px] leading-5 text-muted-foreground/70 bg-surface/70 border border-border/60 rounded-full px-3 py-0.5">
                {hasMore
                  ? `↑ 上滚加载更早的记录（已载 ${timelineMessages.length} 条）`
                  : `对话开始于 ${historyStart} · 共 ${timelineMessages.length} 条`}
              </span>
            </div>
          )}

          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const item = flatMessages[virtualItem.index];
              if (!item) return null;

              if (item.type === 'date') {
                return (
                  <div
                    key={virtualItem.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    <div className="flex justify-center my-6">
                      <span className="bg-surface px-4 py-1 rounded-full text-xs text-muted-foreground border border-border">
                        {item.content}
                      </span>
                    </div>
                  </div>
                );
              }

              if (item.type === 'divider') {
                return (
                  <div
                    key={virtualItem.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    <div className="flex items-center gap-3 my-6 px-4">
                      <div className="flex-1 border-t border-amber-300" />
                      <span className="text-xs text-amber-600 whitespace-pre-wrap">
                        {item.content}
                      </span>
                      <div className="flex-1 border-t border-amber-300" />
                    </div>
                  </div>
                );
              }

              if (item.type === 'spawn') {
                return (
                  <div
                    key={virtualItem.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    <div className="flex items-center gap-2 my-4 px-4">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-violet-50 dark:bg-violet-950/40 text-xs text-violet-600 dark:text-violet-400 border border-violet-200 dark:border-violet-800">
                        <span>⚡</span>
                        <span className="font-medium">并行任务</span>
                        <span className="text-violet-400 dark:text-violet-500">
                          |
                        </span>
                        <span className="max-w-[400px] truncate">
                          {item.content}
                        </span>
                      </span>
                    </div>
                  </div>
                );
              }

              if (item.type === 'error') {
                return (
                  <div
                    key={virtualItem.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    <div className="flex items-center gap-3 my-6 px-4">
                      <div className="flex-1 border-t border-red-300" />
                      <span className="text-xs text-red-600 whitespace-pre-wrap flex items-center gap-1">
                        <AlertTriangle size={14} />
                        {item.content}
                      </span>
                      <div className="flex-1 border-t border-red-300" />
                    </div>
                  </div>
                );
              }

              const message = item.content;
              const showTime = true;

              return (
                <div
                  key={virtualItem.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                  ref={virtualizer.measureElement}
                  data-index={virtualItem.index}
                >
                  <ErrorBoundary>
                    <MessageBubble
                      message={message}
                      showTime={showTime}
                      thinkingContent={thinkingCache[message.id]}
                      thinkingDurationMs={thinkingDurationCache[message.id]}
                      agentName={
                        summonIdentityByMessageId.get(message.id)?.name ??
                        agentIdentity.name
                      }
                      agentAvatarUrl={
                        summonIdentityByMessageId.get(message.id)?.avatar ??
                        agentAvatarUrl
                      }
                      agentAvatarEmoji={agentAvatarEmoji}
                      agentAvatarColor={agentAvatarColor}
                    />
                  </ErrorBoundary>
                </div>
              );
            })}
          </div>

          {timelineMessages.length === 0 && !loading && (
            <div
              data-hc-empty-state
              className="absolute inset-x-0 top-0 bottom-0 flex justify-center px-6 pt-[clamp(4.5rem,14vh,9rem)]"
            >
              <div className="w-full max-w-3xl">
                <div className="flex items-start gap-3">
                  <EmojiAvatar
                    imageUrl={agentIdentity.imageUrl}
                    emoji={agentIdentity.emoji}
                    color={agentIdentity.color}
                    fallbackChar={agentIdentity.fallbackChar}
                    size="md"
                    className="mt-0.5 !h-10 !w-10 shrink-0 !text-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <h2 className="text-xl font-semibold leading-7 text-foreground">
                      {agentId ? '开始当前对话' : '开始主对话'}
                    </h2>
                    <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
                      {agentId && contextLabel
                        ? `“${contextLabel}”使用独立上下文。直接输入你的问题。`
                        : `我是 ${agentIdentity.name}。直接输入你的问题，或从下面选择一个常用起点。`}
                    </p>
                  </div>
                </div>

                {onSend && (
                  <div className="mt-6 grid gap-2.5 sm:grid-cols-2">
                    {(uiStyle === 'neo' ? businessPrompts : quickPrompts).map((prompt) => (
                      <button
                        key={prompt.title}
                        onClick={() => onSend(prompt.desc)}
                        className="group min-h-[72px] rounded-lg border border-border/70 bg-background/70 px-3.5 py-3 text-left transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] cursor-pointer"
                      >
                        <div className="flex items-start gap-3">
                          <prompt.icon
                            className="mt-0.5 h-4.5 w-4.5 shrink-0 text-muted-foreground group-hover:text-foreground"
                            strokeWidth={1.75}
                          />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-foreground">
                              {prompt.title}
                            </span>
                            <span className="mt-0.5 block overflow-hidden text-ellipsis text-xs leading-5 text-muted-foreground">
                              {prompt.desc}
                            </span>
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 尾部挂起段（压缩/续写）的活性指示：仅在没有等待态时兜底，
              避免和 StreamingDisplay 的等待层重复。见 docs/121。 */}
          {heldTailSince !== null && !isWaiting && (
            <HeldTailIndicator since={heldTailSince} />
          )}

          {groupJid && !agentId && (
            <StreamingDisplay
              groupJid={groupJid}
              isWaiting={!!isWaiting}
              senderName={agentIdentity.name}
              agentAvatarUrl={agentAvatarUrl}
              agentAvatarEmoji={agentAvatarEmoji}
              agentAvatarColor={agentAvatarColor}
              interactionMode={interactionMode}
            />
          )}
          {groupJid && agentId && (
            <StreamingDisplay
              groupJid={groupJid}
              isWaiting={!!isWaiting}
              agentId={agentId}
              senderName={agentIdentity.name}
              agentAvatarUrl={agentAvatarUrl}
              agentAvatarEmoji={agentAvatarEmoji}
              agentAvatarColor={agentAvatarColor}
              interactionMode={interactionMode}
            />
          )}

          {/* Inline streaming for spawn agents — parallel tasks in same chat */}
          {groupJid &&
            !agentId &&
            spawnAgents.map((a) => (
              <StreamingDisplay
                key={a.id}
                groupJid={groupJid}
                isWaiting={true}
                agentId={a.id}
                senderName={a.name}
                agentAvatarUrl={agentAvatarUrl}
                agentAvatarEmoji={agentAvatarEmoji}
                agentAvatarColor={agentAvatarColor}
                interactionMode={interactionMode}
              />
            ))}
        </div>
      </div>

      {/* Floating scroll buttons */}
      {/* 顶部常驻锚点：打开会话即滚到底，只有这枚胶囊能让人知道
          "上面还有几十条、最早到哪天"。滚到顶后隐藏（顶部的行内提示接管）。 */}
      {historyStart && timelineMessages.length > 6 && !atTop && (
        <div className="pointer-events-none absolute inset-x-0 top-1 z-10 flex justify-center">
          <button
            onClick={scrollToTop}
            className="pointer-events-auto max-w-[90%] truncate rounded-full border border-border/60 bg-surface/85 px-3 py-0.5 text-[11px] leading-5 text-muted-foreground/80 backdrop-blur-sm transition-colors hover:text-foreground hover:bg-surface cursor-pointer"
            title={hasMore ? '上滚加载更早的记录' : '跳到最早的记录'}
          >
            {hasMore
              ? `↑ 已载 ${timelineMessages.length} 条 · 上滚加载更早`
              : `↑ 共 ${timelineMessages.length} 条 · 最早 ${historyStart}`}
          </button>
        </div>
      )}

      {showScrollButtons && (
        <div className="absolute right-4 bottom-4 flex flex-col gap-1.5">
          {!atTop && (
            <button
              onClick={scrollToTop}
              className="w-8 h-8 rounded-full bg-foreground/5 backdrop-blur-sm flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-foreground/10 transition-all cursor-pointer"
              title="回到顶部"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          )}
          {!autoScroll && (
            <button
              onClick={scrollToBottom}
              className="w-8 h-8 rounded-full bg-foreground/5 backdrop-blur-sm flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-foreground/10 transition-all cursor-pointer"
              title="回到底部"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
