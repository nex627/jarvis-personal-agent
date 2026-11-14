/**
 * 扁平列表的一行：头像 + 标题 + 预览 + 专家名 · 工作区标签 + 「更多」。
 *
 * 工作区在这里是**标签**而不是层级 —— 这是 v5 列表的核心，
 * 让"最近聊过什么"一屏可见，不用先展开专家再找工作区。
 *
 * 🔴 外层必须是 div 不能是 button：行尾还要放「更多」的按钮，
 *    button 套 button 是非法 HTML，React 会告警且点击行为错乱。
 */
import { Pin, Loader2 } from 'lucide-react';
import { EmojiAvatar } from '../common/EmojiAvatar';
import { ConversationRowMenu, type ConversationMenuHandlers } from './ConversationRowMenu';
import { cn } from '@/lib/utils';
import type { FlatConversation } from '../../hooks/useFlatConversations';

interface Props {
  item: FlatConversation;
  active: boolean;
  onSelect: () => void;
  menuHandlers?: ConversationMenuHandlers;
}

/** 预览里去掉 Markdown 记号，列表里不该出现 `**粗体**` 这种 */
function plainPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ConversationRow({ item, active, onSelect, menuHandlers }: Props) {
  const preview = plainPreview(item.preview);

  return (
    <div
      data-flat-conversation={item.key}
      className={cn(
        'group flex w-full min-w-0 items-start gap-1 rounded-lg pr-1 transition-colors',
        active ? 'bg-accent' : 'hover:bg-accent/60',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'true' : undefined}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2 py-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
      >
        <EmojiAvatar
          size="md"
          emoji={item.emoji ?? undefined}
          color={item.color ?? undefined}
          imageUrl={item.imageUrl ?? undefined}
          fallbackChar={item.expertName.slice(0, 1)}
          className="mt-0.5"
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            {item.pinned && (
              <Pin className="h-3 w-3 shrink-0 text-primary/70" aria-label="已置顶" />
            )}
            <span className="min-w-0 truncate text-[13.5px] font-medium leading-snug text-foreground">
              {item.title}
            </span>
            {item.running && (
              <Loader2 className="ml-auto h-3 w-3 shrink-0 animate-spin text-primary" aria-label="生成中" />
            )}
          </div>

          <div className="truncate text-xs leading-snug text-muted-foreground">
            {preview || '还没有消息'}
          </div>

          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span className="min-w-0 truncate">{item.expertName}</span>
            {/* 工作区标签：home 不显示（它就是"直接对话"本身） */}
            {!item.isHome && (
              <span className="inline-flex shrink-0 items-center rounded border border-border px-1 text-[10.5px] leading-[16px] text-muted-foreground">
                {item.workspaceName}
              </span>
            )}
          </div>
        </div>
      </button>

      {menuHandlers && <ConversationRowMenu item={item} handlers={menuHandlers} />}
    </div>
  );
}
