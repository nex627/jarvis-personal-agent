import { useState, memo, lazy, Suspense } from 'react';
import {
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  ImageDown,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Message } from '../../stores/chat';
import { useAuthStore } from '../../stores/auth';
import { useCreditsStore } from '../../stores/credits';
import { EmojiAvatar } from '../common/EmojiAvatar';
import { MarkdownRenderer } from './MarkdownRenderer';
import { BizCardList } from './BizCard';
import { MessageContextMenu } from './MessageContextMenu';
import { ImageLightbox } from './ImageLightbox';
import { mediumTap } from '../../hooks/useHaptic';
import { useDisplayMode } from '../../hooks/useDisplayMode';
import { formatThinkingDuration } from '../../utils/thinking-duration';
import { resolveAgentDisplayIdentity } from '../../utils/agent-identity';
import { getPresentedMessageContent } from '../../lib/message-presentation';
import { stripSummonHeader } from '../../utils/summon-card';
import { readSummonHeader } from './SummonCard';
import { getMessageDisplayTimestamp } from '../../lib/message-timeline';
import {
  getDisplayedTokenUsageView,
  parseTokenUsage,
} from '../../lib/token-usage-presentation';
import { WorkflowRunCard } from './WorkflowRunCard';
import type { WorkflowRunSnapshot } from '../../stream-event.types';

const ShareImageDialog = lazy(() =>
  import('./ShareImageDialog').then((m) => ({ default: m.ShareImageDialog })),
);

interface MessageBubbleProps {
  message: Message;
  showTime: boolean;
  thinkingContent?: string;
  thinkingDurationMs?: number;
  agentName?: string;
  agentAvatarUrl?: string | null;
  agentAvatarEmoji?: string | null;
  agentAvatarColor?: string | null;
}

interface MessageAttachment {
  type: 'image';
  data: string; // base64
  mimeType?: string;
  name?: string;
}

/** Collapsible reasoning block for AI messages */
function ReasoningBlock({
  content,
  durationMs,
}: {
  content: string;
  durationMs?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const label =
    durationMs != null && durationMs > 0
      ? formatThinkingDuration(durationMs)
      : 'Reasoning';

  return (
    <div className="mb-3 rounded-xl border border-amber-200/60 dark:border-amber-700/40 bg-amber-50/40 dark:bg-amber-950/30 overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-2 px-3 py-2 pr-16 text-left hover:bg-amber-50/60 dark:hover:bg-amber-950/40 transition-colors"
      >
        <svg
          className="w-4 h-4 text-amber-500 flex-shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456z"
          />
        </svg>
        <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
          {label}
        </span>
        <span className="flex-1" />
        {expanded ? (
          <ChevronUp className="w-3.5 h-3.5 text-amber-400" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-amber-400" />
        )}
      </button>
      {expanded && (
        <div className="px-3 pb-3 text-sm text-amber-900/70 dark:text-amber-300/70 whitespace-pre-wrap break-words max-h-64 overflow-y-auto border-t border-amber-100 dark:border-amber-800/40">
          {content}
        </div>
      )}
    </div>
  );
}

/** Parse and display token usage for AI messages */
function TokenUsageDisplay({
  tokenUsageJson,
  workflowRuns = [],
}: {
  tokenUsageJson: string;
  workflowRuns?: WorkflowRunSnapshot[];
}) {
  const usage = parseTokenUsage(tokenUsageJson);

  if (!usage) return null;

  // P0-1⑥/P0-5：积分模式下非管理员隐藏 token/成本尾注（客户用量统一
  // 走"积分中心"，客户侧零技术术语）。管理员与未开启积分时保持原展示。
  const user = useAuthStore((s) => s.user);
  const creditsEnabled = useCreditsStore((s) => s.status?.creditsEnabled === true);
  const isAdmin = user?.role === 'admin';
  const visible = isAdmin || !creditsEnabled;
  const view = getDisplayedTokenUsageView(
    usage,
    {
      visible,
      workflowTokenTotals: workflowRuns.map((run) => run.totalTokens),
    },
  );
  if (!view) return null;
  const { breakdown, workflowTokens, displayTotal, primary } = view;

  const formatNum = (n: number): string => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
  };

  const summaryContent = (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-default">
      {displayTotal > 0 && <span>{formatNum(displayTotal)} tokens</span>}
      {usage.durationMs ? (
        <>
          {displayTotal > 0 && <span className="opacity-40">·</span>}
          <span>{(usage.durationMs / 1000).toFixed(1)}s</span>
        </>
      ) : null}
    </span>
  );

  if (displayTotal === 0 && !usage.durationMs) return null;

  const hasDetails = displayTotal > 0 || primary !== null;

  if (!hasDetails) {
    return <div className="mt-1.5">{summaryContent}</div>;
  }

  return (
    <div className="mt-1.5">
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>{summaryContent}</TooltipTrigger>
          <TooltipContent side="bottom" align="start">
            <div className="text-xs space-y-0.5">
              {primary && (
                <div className="opacity-70 font-medium mb-1">
                  主模型：{primary[0]}
                </div>
              )}
              {breakdown.totalTokens > 0 && (
                <div>
                  输入 {formatNum(breakdown.inputTokens)} / 输出{' '}
                  {formatNum(breakdown.outputTokens)}
                </div>
              )}
              {workflowTokens > 0 && (
                <div className="opacity-70">
                  Workflow Agent 合计 {formatNum(workflowTokens)}
                </div>
              )}
              {(breakdown.cacheReadInputTokens > 0 ||
                breakdown.cacheCreationInputTokens > 0 ||
                breakdown.reasoningTokens > 0) && (
                <div className="opacity-70">
                  缓存读取 {formatNum(breakdown.cacheReadInputTokens)} /
                  缓存写入 {formatNum(breakdown.cacheCreationInputTokens)} /
                  推理 {formatNum(breakdown.reasoningTokens)}
                </div>
              )}
              {primary && (
                <div className="opacity-70">
                  主模型输入 {formatNum(primary[1].inputTokens || 0)} / 输出{' '}
                  {formatNum(primary[1].outputTokens || 0)}
                </div>
              )}
            </div>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}

export const MessageBubble = memo(
  function MessageBubble({
    message,
    showTime,
    thinkingContent,
    thinkingDurationMs,
    agentName,
    agentAvatarUrl,
    agentAvatarEmoji,
    agentAvatarColor,
  }: MessageBubbleProps) {
    const [copied, setCopied] = useState(false);
    const [lightboxState, setLightboxState] = useState<{
      images: string[];
      index: number;
    } | null>(null);
    const [contextMenu, setContextMenu] = useState<{
      x: number;
      y: number;
    } | null>(null);
    const [showShareDialog, setShowShareDialog] = useState(false);
    const currentUser = useAuthStore((s) => s.user);
    const appearance = useAuthStore((s) => s.appearance);
    const agentIdentity = resolveAgentDisplayIdentity({
      agentName,
      messageSenderName: message.sender_name,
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
    const { mode: displayMode } = useDisplayMode();
    const isUser = !message.is_from_me;
    const presentedContent = getPresentedMessageContent(message);
    // 业务卡片：只对 AI 回复渲染（channel_context.bizCard 由引擎在定稿时注入，
    // 来源是工具回执 —— 工具失败时根本没有这个字段，所以"报错却显示卡片"不可能发生）
    const bizCards = isUser ? [] : (message.channel_context?.bizCard?.cards ?? []);
    // 召唤消息（数字员工/专家团）：用户消息埋了协议头 → 渲染卡片
    const summonHeader = isUser ? readSummonHeader(presentedContent) : null;
    const summonInstruction = summonHeader
      ? stripSummonHeader(presentedContent)
      : presentedContent;
    const completedWorkflowRuns = message.workflow_runs?.filter(
      (run) => run.status !== 'running',
    );
    const presentedMessage =
      presentedContent === message.content
        ? message
        : { ...message, content: presentedContent };
    const time = new Date(getMessageDisplayTimestamp(message))
      .toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
      .replace(/\//g, '-');

    // Parse image attachments
    const attachments: MessageAttachment[] = message.attachments
      ? (() => {
          try {
            return JSON.parse(message.attachments);
          } catch {
            return [];
          }
        })()
      : [];
    const images = attachments.filter((att) => att.type === 'image');
    const allImageSrcs = images.map(
      (img) => `data:${img.mimeType || 'image/png'};base64,${img.data}`,
    );

    // Check if content is empty (only whitespace) and we have images
    const hasOnlyImages = !presentedContent.trim() && images.length > 0;

    const handleCopy = async () => {
      try {
        await navigator.clipboard.writeText(presentedContent);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch {
        const textarea = document.createElement('textarea');
        textarea.value = presentedContent;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    };

    const handleMenuButton = (e: React.MouseEvent | React.TouchEvent) => {
      e.stopPropagation();
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      mediumTap();
      setContextMenu({ x: rect.left, y: rect.bottom + 4 });
    };

    // Context overflow system message
    if (
      message.sender === '__system__' &&
      message.content.startsWith('context_overflow:')
    ) {
      const errorMsg = message.content.replace(/^context_overflow:\s*/, '');
      return (
        <div className="mb-6">
          {showTime && (
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xs text-muted-foreground">{time}</span>
              <span className="text-xs font-medium text-red-600">系统消息</span>
            </div>
          )}
          <div className="relative bg-red-50 dark:bg-red-950/30 rounded-xl border border-red-200 dark:border-red-800/60 border-l-[3px] border-l-red-500 px-5 py-4">
            <div className="flex items-start gap-3">
              <div className="flex-shrink-0 w-6 h-6 bg-red-500 rounded-full flex items-center justify-center text-white font-bold text-sm">
                !
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-semibold text-red-900 dark:text-red-200 mb-1">
                  上下文溢出错误
                </h3>
                <p className="text-sm text-red-800 dark:text-red-300 leading-relaxed">
                  {errorMsg}
                </p>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // Billing system message (quota exceeded / insufficient balance)
    if (message.sender === '__billing__') {
      const displayMsg = message.content.replace(/^⚠️\s*/, '');
      const isBalanceBlocked = displayMsg.includes('充值余额后继续使用');
      // Detect which quota window was exceeded
      const windowLabels: Record<string, string> = {
        daily: '日度',
        weekly: '周度',
        monthly: '月度',
      };
      let exceededWindow = '';
      if (displayMsg.includes('日度')) exceededWindow = 'daily';
      else if (displayMsg.includes('周度')) exceededWindow = 'weekly';
      else if (displayMsg.includes('月度')) exceededWindow = 'monthly';
      const windowTag = isBalanceBlocked
        ? '余额'
        : windowLabels[exceededWindow] || '配额';
      // Extract reset hint if present (e.g. "约 3 小时后重置" or "约 1 天后重置")
      const resetMatch = displayMsg.match(/约\s*(\d+)\s*(小时|天)后重置/);
      return (
        <div className="mb-6">
          {showTime && (
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xs text-muted-foreground">{time}</span>
              <span className="text-xs font-medium text-amber-600">
                {isBalanceBlocked ? '余额提醒' : '配额提醒'}
              </span>
            </div>
          )}
          <div className="relative bg-amber-50 dark:bg-amber-950/30 rounded-xl border border-amber-200 dark:border-amber-800 border-l-[3px] border-l-amber-500 px-5 py-4">
            <div className="flex items-start gap-3">
              <div className="flex-shrink-0 w-6 h-6 bg-amber-500 rounded-full flex items-center justify-center text-white font-bold text-sm">
                !
              </div>
              <div className="flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                    {isBalanceBlocked ? '余额不足' : `${windowTag}配额已用完`}
                  </h3>
                  {!isBalanceBlocked && exceededWindow && (
                    <span
                      className={`px-1.5 py-0.5 text-[10px] rounded-full font-medium ${
                        exceededWindow === 'daily'
                          ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                          : exceededWindow === 'weekly'
                            ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300'
                            : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                      }`}
                    >
                      {windowTag}限额
                    </span>
                  )}
                </div>
                <p className="text-sm text-amber-800 dark:text-amber-300 leading-relaxed">
                  {displayMsg}
                </p>
                {resetMatch && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                    预计 {resetMatch[1]} {resetMatch[2]}后自动重置
                  </p>
                )}
                <Link
                  to="/billing"
                  className="inline-block mt-2 text-sm text-primary hover:underline font-medium"
                >
                  查看账单 &rarr;
                </Link>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // ── Compact mode: all messages left-aligned, no bubbles, full-width ──
    if (displayMode === 'compact') {
      const isAI = message.is_from_me;
      const senderName = isAI
        ? agentIdentity.name
        : currentUser?.display_name || currentUser?.username || '我';

      return (
        <div className="group mb-2 border-b border-border pb-2">
          {/* Sender line — no avatars in compact mode */}
          <div className="flex items-center gap-1.5 mb-1">
            <span
              className={`text-xs font-semibold ${isAI ? 'text-primary' : 'text-muted-foreground'}`}
            >
              {senderName}
            </span>
            {showTime && (
              <span className="text-[11px] text-muted-foreground">{time}</span>
            )}
            <button
              onClick={handleCopy}
              className="ml-1 w-5 h-5 rounded flex items-center justify-center text-muted-foreground/50 hover:text-foreground/70 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              title="复制"
            >
              {copied ? (
                <Check className="w-3 h-3 text-primary" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
            {isAI && (
              <button
                onClick={() => setShowShareDialog(true)}
                className="w-5 h-5 rounded flex items-center justify-center text-muted-foreground/50 hover:text-foreground/70 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                title="导出为长图"
                aria-label="导出为长图"
              >
                <ImageDown className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Dynamic Workflow */}
          {completedWorkflowRuns?.map((run) => (
            <WorkflowRunCard key={run.taskId} run={run} />
          ))}

          {/* Reasoning */}
          {thinkingContent && (
            <ReasoningBlock
              content={thinkingContent}
              durationMs={thinkingDurationMs}
            />
          )}

          {/* Images */}
          {images.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {images.map((img, i) => (
                <img
                  key={i}
                  src={`data:${img.mimeType || 'image/png'};base64,${img.data}`}
                  alt={img.name || `图片 ${i + 1}`}
                  className="max-w-48 max-h-48 rounded-lg object-cover cursor-pointer border border-border hover:border-primary transition-colors"
                  onClick={() =>
                    setLightboxState({ images: allImageSrcs, index: i })
                  }
                />
              ))}
            </div>
          )}

          {/* Content — strip first-child top margin for consistent spacing */}
          {!hasOnlyImages && (
            <div className="min-w-0 overflow-hidden [&>div>*:first-child]:!mt-0">
              {/* 业务卡片：在正文前渲染结构化凭据（单据链的最直观呈现） */}
              {bizCards.length > 0 && (
                <BizCardList cards={bizCards} chatJid={message.chat_jid} />
              )}
              {/* 🔴 2026-11-05：不再渲染「召唤数字员工」卡片，只显示用户原文。
                  summon 协议头（`<!--summon:{...}-->`）仍然由 stripSummonHeader 剥掉，
                  否则会把一坨 JSON 显示出来；剥完就是用户实际输入的那句话。 */}
              {isAI ? (
                <MarkdownRenderer
                  content={presentedContent}
                  groupJid={message.chat_jid}
                  variant="chat"
                />
              ) : (
                <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
                  {summonHeader ? summonInstruction : presentedContent}
                </p>
              )}
            </div>
          )}

          {/* Token usage (compact mode) */}
          {isAI && message.token_usage && (
            <TokenUsageDisplay
              tokenUsageJson={message.token_usage}
              workflowRuns={completedWorkflowRuns}
            />
          )}

          {lightboxState && (
            <ImageLightbox
              images={lightboxState.images}
              initialIndex={lightboxState.index}
              onClose={() => setLightboxState(null)}
            />
          )}
          {contextMenu && (
            <MessageContextMenu
              content={presentedContent}
              position={contextMenu}
              onClose={() => setContextMenu(null)}
              chatJid={message.chat_jid}
              messageId={message.id}
              onShareImage={isAI ? () => setShowShareDialog(true) : undefined}
            />
          )}
          {showShareDialog && (
            <Suspense>
              <ShareImageDialog
                onClose={() => setShowShareDialog(false)}
                message={presentedMessage}
                agentName={agentIdentity.name}
                agentAvatarUrl={agentAvatarUrl}
                agentAvatarEmoji={agentAvatarEmoji}
                agentAvatarColor={agentAvatarColor}
              />
            </Suspense>
          )}
        </div>
      );
    }

    // ── Chat mode (default): bubble-style layout ──
    if (isUser) {
      // User message: right-aligned
      return (
<div data-chat-message="user" className="group flex justify-end mb-4">
          <div className="flex flex-col items-end min-w-0 max-w-[75%]">
            <div className="relative">
              {/* Image attachments */}
              {images.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2 justify-end">
                  {images.map((img, i) => (
                    <img
                      key={i}
                      src={`data:${img.mimeType || 'image/png'};base64,${img.data}`}
                      alt={img.name || `图片 ${i + 1}`}
                      className="max-w-48 max-h-48 rounded-lg object-cover cursor-pointer border-2 border-primary hover:border-primary transition-colors"
                      onClick={() =>
                        setLightboxState({ images: allImageSrcs, index: i })
                      }
                    />
                  ))}
                </div>
              )}
              {!hasOnlyImages && (
                <div className="bg-brand-100/70 text-navy-900 px-4 py-2.5 rounded-2xl rounded-tr-sm border border-brand-200/60 dark:bg-brand-400/20 dark:text-foreground dark:border-brand-400/30">
                  <p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                    {/* 召唤消息只显示原文，不渲染卡片；协议头必须先剥掉 */}
                    {summonHeader ? summonInstruction : presentedContent}
                  </p>
                </div>
              )}
              {!hasOnlyImages && (
                <button
                  onClick={handleMenuButton}
                  className="absolute -left-8 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/10 md:opacity-0 md:group-hover:opacity-100 transition-all cursor-pointer"
                  title="更多"
                  aria-label="消息菜单"
                >
                  <Ellipsis className="w-4 h-4" />
                </button>
              )}
            </div>
            {showTime && (
              <span className="text-xs text-muted-foreground mt-1.5 mr-1">
                {time}
              </span>
            )}
          </div>

          {lightboxState && (
            <ImageLightbox
              images={lightboxState.images}
              initialIndex={lightboxState.index}
              onClose={() => setLightboxState(null)}
            />
          )}
          {contextMenu && (
            <MessageContextMenu
              content={presentedContent}
              position={contextMenu}
              onClose={() => setContextMenu(null)}
              chatJid={message.chat_jid}
              messageId={message.id}
            />
          )}
        </div>
      );
    }

    const senderName = agentIdentity.name;

    return (
<div data-chat-message="assistant" className="group mb-4">
        {/* Mobile: compact avatar + name row */}
        <div className="flex items-center gap-2 mb-1.5 md:hidden">
          <EmojiAvatar
            imageUrl={agentIdentity.imageUrl}
            emoji={agentIdentity.emoji}
            color={agentIdentity.color}
            fallbackChar={agentIdentity.fallbackChar}
            size="sm"
          />
          <span className="text-xs text-muted-foreground font-medium">
            {senderName}
          </span>
          {showTime && (
            <span className="text-xs text-muted-foreground">{time}</span>
          )}
        </div>

        {/* Desktop: horizontal avatar + content layout */}
        <div data-chat-agent-row className="md:flex md:gap-3">
          <div className="hidden md:block flex-shrink-0">
            <EmojiAvatar
              imageUrl={agentIdentity.imageUrl}
              emoji={agentIdentity.emoji}
              color={agentIdentity.color}
              fallbackChar={agentIdentity.fallbackChar}
              size="md"
            />
          </div>
          <div className="flex-1 min-w-0">
            {/* Desktop: name + time row */}
            <div className="hidden md:flex items-center gap-2 mb-1">
              <span className="text-xs text-muted-foreground font-medium">
                {senderName}
              </span>
              {showTime && (
                <span className="text-xs text-muted-foreground">{time}</span>
              )}
            </div>

            {/* AI 回复 — 浅 Ivory 底卡片（欧工业风）；暗色模式换深海军底，避免浅底配浅字 */}
            <div data-chat-ai-card className="overflow-hidden rounded-2xl rounded-tl-sm border border-border/70 bg-[#FDFBF5] dark:bg-muted/40 font-serif">
              {completedWorkflowRuns?.map((run) => (
                <WorkflowRunCard key={run.taskId} run={run} />
              ))}

              {/* Reasoning block — muted left border style */}
              {thinkingContent && (
                <ReasoningBlock
                  content={thinkingContent}
                  durationMs={thinkingDurationMs}
                />
              )}

              {/* Image attachments */}
              {images.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-3">
                  {images.map((img, i) => (
                    <img
                      key={i}
                      src={`data:${img.mimeType || 'image/png'};base64,${img.data}`}
                      alt={img.name || `图片 ${i + 1}`}
                      className="max-w-48 max-h-48 rounded-lg object-cover cursor-pointer border border-border hover:border-primary transition-colors"
                      onClick={() =>
                        setLightboxState({ images: allImageSrcs, index: i })
                      }
                    />
                  ))}
                </div>
              )}

              {/* 业务卡片：单据链最直观的呈现，必须在正文之前。
                  🔴 2026-11-05 修复：此前 BizCardList 只写在下面的 compact 分支里，
                  默认的 chat 模式一条卡片都不渲染 —— 引擎明明往 channel_context 里
                  注入了 bizCard，界面上却什么都没有（用户实测反馈"富卡片一个没有"）。 */}
              {bizCards.length > 0 && (
                <div className="px-3 pt-3">
                  <BizCardList cards={bizCards} chatJid={message.chat_jid} />
                </div>
              )}

              {/* Content */}
              {!hasOnlyImages && (
                <div className="max-w-none overflow-hidden">
                  <MarkdownRenderer
                    content={presentedContent}
                    groupJid={message.chat_jid}
                    variant="chat"
                  />
                </div>
              )}

              {/* Token usage */}
              {message.is_from_me && message.token_usage && (
                <TokenUsageDisplay
                  tokenUsageJson={message.token_usage}
                  workflowRuns={completedWorkflowRuns}
                />
              )}
            </div>

            {/* Action toolbar — below content, Claude-style */}
            <div className="flex items-center gap-0.5 mt-1 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
              <button
                onClick={handleCopy}
                className="h-7 px-2 rounded-md flex items-center gap-1 text-muted-foreground hover:text-foreground hover:bg-foreground/5 text-xs cursor-pointer transition-colors"
                title="复制"
                aria-label="复制消息"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-primary" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={() => setShowShareDialog(true)}
                className="h-7 px-2 rounded-md flex items-center gap-1 text-muted-foreground hover:text-foreground hover:bg-foreground/5 text-xs max-md:hidden cursor-pointer transition-colors"
                title="分享"
                aria-label="生成分享图片"
              >
                <ImageDown className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleMenuButton}
                className="h-7 px-2 rounded-md flex items-center gap-1 text-muted-foreground hover:text-foreground hover:bg-foreground/5 text-xs cursor-pointer transition-colors"
                title="更多"
                aria-label="消息菜单"
              >
                <Ellipsis className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {lightboxState && (
          <ImageLightbox
            images={lightboxState.images}
            initialIndex={lightboxState.index}
            onClose={() => setLightboxState(null)}
          />
        )}
        {contextMenu && (
          <MessageContextMenu
            content={presentedContent}
            position={contextMenu}
            onClose={() => setContextMenu(null)}
            chatJid={message.chat_jid}
            messageId={message.id}
            onShareImage={() => setShowShareDialog(true)}
          />
        )}
        {showShareDialog && (
          <Suspense>
            <ShareImageDialog
              onClose={() => setShowShareDialog(false)}
              message={presentedMessage}
              agentName={agentIdentity.name}
              agentAvatarUrl={agentAvatarUrl}
              agentAvatarEmoji={agentAvatarEmoji}
              agentAvatarColor={agentAvatarColor}
            />
          </Suspense>
        )}
      </div>
    );
  },
  (prev, next) =>
    prev.message.id === next.message.id &&
    prev.message.content === next.message.content &&
    prev.message.token_usage === next.message.token_usage &&
    prev.showTime === next.showTime &&
    prev.thinkingContent === next.thinkingContent &&
    prev.thinkingDurationMs === next.thinkingDurationMs &&
    prev.agentName === next.agentName &&
    prev.agentAvatarUrl === next.agentAvatarUrl &&
    prev.agentAvatarEmoji === next.agentAvatarEmoji &&
    prev.agentAvatarColor === next.agentAvatarColor,
);
