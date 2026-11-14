/**
 * 会话行的「更多」菜单（照 hc-base v5 的清单做）。
 *
 * 主对话（工作区本体）
 *   置顶/取消置顶 · 重命名对话 · 重建工作区 · 会话绑定 · ─── · 删除对话
 * 子会话
 *   置顶/取消置顶 · 重命名 · 会话绑定 · ─── · 删除
 *
 * 为什么按行类型分两套：主对话删的是「工作区」（连带渠道绑定），
 * 子会话删的是「一条对话」，两者的确认文案与影响面完全不同，不能混。
 */
import {
  Link2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import type { FlatConversation } from '../../hooks/useFlatConversations';

export interface ConversationMenuHandlers {
  onTogglePin: (item: FlatConversation) => void;
  onRename: (item: FlatConversation) => void;
  /** 仅主对话：清空记录 / 重建工作区 */
  onRebuild?: (item: FlatConversation) => void;
  /** 会话绑定（主对话与子会话都支持） */
  onBind: (item: FlatConversation) => void;
  /** 删除：主对话删工作区，子会话删对话 */
  onDelete: (item: FlatConversation) => void;
}

interface Props {
  item: FlatConversation;
  handlers: ConversationMenuHandlers;
}

export function ConversationRowMenu({ item, handlers }: Props) {
  const isMain = item.agentId === null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          title={`${item.title}的更多操作`}
          aria-label={`${item.title}的更多操作`}
          data-conversation-menu-btn
          className="mr-0.5 mt-1.5 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100 data-[state=open]:bg-background data-[state=open]:opacity-100"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuItem
          onClick={(e) => {
            e.stopPropagation();
            handlers.onTogglePin(item);
          }}
        >
          {item.pinned ? (
            <PinOff className="h-4 w-4" />
          ) : (
            <Pin className="h-4 w-4" />
          )}
          {item.pinned ? '取消置顶' : '置顶'}
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={(e) => {
            e.stopPropagation();
            handlers.onRename(item);
          }}
        >
          <Pencil className="h-4 w-4" />
          {isMain ? '重命名对话' : '重命名'}
        </DropdownMenuItem>

        {/* 清空对话：只有主对话才有这个概念 */}
        {isMain && handlers.onRebuild && (
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              handlers.onRebuild!(item);
            }}
          >
            <RotateCcw className="h-4 w-4" />
            清空对话
          </DropdownMenuItem>
        )}

        <DropdownMenuItem
          onClick={(e) => {
            e.stopPropagation();
            handlers.onBind(item);
          }}
        >
          <Link2 className="h-4 w-4" />
          会话绑定
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          onClick={(e) => {
            e.stopPropagation();
            handlers.onDelete(item);
          }}
        >
          <Trash2 className="h-4 w-4" />
          {isMain ? '删除对话' : '删除'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
