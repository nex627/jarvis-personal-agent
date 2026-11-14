/**
 * 扁平会话列表：搜索 + 新建 + 全部会话（按最后活跃倒序）。
 *
 * 2026-11-08 用户要求去掉列表底部的「待办 / 审批 / 通知」折叠入口：
 * 待办统一走侧边栏「待办中心」一级菜单，不在会话列表里重复占位。
 */
import { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { ConversationRow } from './ConversationRow';
import type { ConversationMenuHandlers } from './ConversationRowMenu';
import type { FlatConversation } from '../../hooks/useFlatConversations';

interface Props {
  items: FlatConversation[];
  loading: boolean;
  activeKey: string | null;
  onSelect: (item: FlatConversation) => void;
  /** 行尾「更多」菜单的回调集合；不传则不显示菜单 */
  menuHandlers?: ConversationMenuHandlers;
  onCreate: () => void;
}

export function ConversationList({ items, loading, activeKey, onSelect, onCreate, menuHandlers }: Props) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.preview.toLowerCase().includes(q) ||
        i.workspaceName.toLowerCase().includes(q) ||
        i.expertName.toLowerCase().includes(q),
    );
  }, [items, query]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶部：搜索 + 新建 */}
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-3 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索对话…"
            aria-label="搜索会话"
            className="h-8 w-full min-w-0 rounded-md border border-border bg-background pl-7 pr-2 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-primary/50"
          />
        </div>
        <button
          type="button"
          onClick={onCreate}
          title="新建对话"
          aria-label="新建对话"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* 会话列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {loading && items.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">加载中…</p>
        )}
        {!loading && filtered.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            {query ? '没有匹配的对话' : '还没有对话，点右上角 + 新建'}
          </p>
        )}
        <div className="flex flex-col gap-0.5">
          {filtered.map((item) => (
            <ConversationRow
              key={item.key}
              item={item}
              active={item.key === activeKey}
              onSelect={() => onSelect(item)}
              menuHandlers={menuHandlers}
            />
          ))}
        </div>
      </div>

    </div>
  );
}
