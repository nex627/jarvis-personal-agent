import {
  Check,
  ChevronDown,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Trash2, LayoutGrid} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { GroupInfo } from '../../types';

/**
 * Neo 风格左侧栏的工作区切换器。
 *
 * 替代原工作台页头里的「工作区选择 + 更多菜单 + 新建」：
 * - 下拉列表按 Home → 置顶 → 名称排序，当前项打勾；
 * - 触发器右侧的「⋯」管理当前工作区（置顶/重命名/重建/删除）；
 * - 下拉底部固定「新建工作区」。
 */
export function WorkspaceSwitcher({
  groups,
  activeJid,
  onSelect,
  onCreate,
  onRename,
  onClear,
  onDelete,
  onPin,
  variant = 'block',
}: {
  groups: Record<string, GroupInfo>;
  /** block=侧栏独立区块（旧）；pill=品牌行右侧胶囊入口（对齐 WorkBuddy「发现应用」位） */
  variant?: 'block' | 'pill';
  activeJid: string | null;
  onSelect: (jid: string, folder: string) => void;
  onCreate: () => void;
  onRename: (jid: string, name: string) => void;
  onClear: (jid: string, name: string) => void;
  onDelete: (jid: string, name: string) => void;
  onPin: (jid: string) => void;
}) {
  const selected = activeJid ? groups[activeJid] : undefined;
  const entries = Object.entries(groups).sort(
    ([, a], [, b]) =>
      Number(!!b.is_my_home) - Number(!!a.is_my_home) ||
      Number(!!b.pinned_at) - Number(!!a.pinned_at) ||
      a.name.localeCompare(b.name),
  );
  const selectedLabel = selected
    ? `${selected.agent_profile_name ? `${selected.agent_profile_name} · ` : ''}${selected.name}`
    : '选择工作区';

  // pill 变体：仅渲染品牌行右侧的胶囊触发器（对齐 WorkBuddy「发现应用」位置与样式）
  if (variant === 'pill') {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title={selected ? `当前工作区：${selectedLabel}（点击切换）` : '选择工作区'}
            aria-label={selected ? `当前工作区：${selectedLabel}，切换工作区` : '选择工作区'}
            className="flex max-w-[7.5rem] items-center gap-1.5 rounded-full border border-emerald-200/70 bg-emerald-50/80 px-3 py-1.5 text-[12px] font-medium text-emerald-700 transition-colors hover:bg-emerald-100/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300"
          >
            <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">工作区</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {entries.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-muted-foreground">暂无工作区</div>
          ) : (
            entries.map(([jid, group]) => {
              const active = jid === activeJid;
              return (
                <DropdownMenuItem
                  key={jid}
                  onSelect={() => onSelect(jid, group.folder)}
                  className="gap-2 px-2.5 py-2 text-[13px]"
                >
                  <Check className={cn('h-4 w-4 shrink-0 text-primary', active ? 'opacity-100' : 'opacity-0')} />
                  <span className="min-w-0 flex-1 truncate">
                    {group.agent_profile_name ? `${group.agent_profile_name} · ` : ''}
                    {group.name}
                  </span>
                  {group.pinned_at && !group.is_my_home && (
                    <Pin className="h-3 w-3 shrink-0 text-muted-foreground" />
                  )}
                </DropdownMenuItem>
              );
            })
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onCreate} className="gap-2 px-2.5 py-2 text-[13px]">
            <Plus className="h-4 w-4" />
            新建工作区
          </DropdownMenuItem>
          {selected && activeJid && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onPin(activeJid)} className="gap-2 px-2.5 py-2 text-[13px]">
                <Pin className="h-4 w-4" /> {selected.pinned_at ? '取消置顶' : '置顶工作区'}
              </DropdownMenuItem>
              {selected.can_modify && (
                <>
                  <DropdownMenuItem onSelect={() => onRename(activeJid, selected.name)} className="gap-2 px-2.5 py-2 text-[13px]">
                    <Pencil className="h-4 w-4" /> 重命名
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onClear(activeJid, selected.name)} className="gap-2 px-2.5 py-2 text-[13px]">
                    <RotateCcw className="h-4 w-4" /> 清空会话
                  </DropdownMenuItem>
                  {!selected.is_home && (
                    <DropdownMenuItem onSelect={() => onDelete(activeJid, selected.name)} className="gap-2 px-2.5 py-2 text-[13px] text-destructive focus:text-destructive">
                      <Trash2 className="h-4 w-4" /> 删除工作区
                    </DropdownMenuItem>
                  )}
                </>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <div className="flex-shrink-0 border-b border-navy-900/[0.06] px-3 pb-3 pt-1">
      <div className="flex items-center gap-2 px-1 pb-1.5">
        <LayoutGrid className="size-3.5 text-muted-foreground" />
        <span className="text-[11px] font-semibold tracking-[0.08em] text-foreground">工作区选择</span>
      </div>
      <div className="flex items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={
                selected
                  ? `当前工作区：${selectedLabel}，切换工作区`
                  : '选择工作区'
              }
              className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {entries.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-muted-foreground">
                暂无工作区
              </div>
            ) : (
              entries.map(([jid, group]) => {
                const active = jid === activeJid;
                return (
                  <DropdownMenuItem
                    key={jid}
                    onSelect={() => onSelect(jid, group.folder)}
                    className="gap-2 px-2.5 py-2 text-[13px]"
                  >
                    <Check
                      className={cn(
                        'h-4 w-4 shrink-0 text-primary',
                        active ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {group.agent_profile_name
                        ? `${group.agent_profile_name} · `
                        : ''}
                      {group.name}
                    </span>
                    {group.pinned_at && !group.is_my_home && (
                      <Pin className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                  </DropdownMenuItem>
                );
              })
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={onCreate}
              className="gap-2 px-2.5 py-2 text-[13px]"
            >
              <Plus className="h-4 w-4" />
              新建工作区
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {selected && activeJid && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="管理当前工作区"
                title="管理当前工作区"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={() => onPin(activeJid)}>
                <Pin />
                {selected.pinned_at ? '取消置顶' : '置顶工作区'}
              </DropdownMenuItem>
              {selected.can_modify && (
                <>
                  <DropdownMenuItem
                    onSelect={() => onRename(activeJid, selected.name)}
                  >
                    <Pencil />
                    重命名工作区
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => onClear(activeJid, selected.name)}
                  >
                    <RotateCcw />
                    重建工作区
                  </DropdownMenuItem>
                  {!selected.is_home && (
                    <DropdownMenuItem
                      className="text-destructive"
                      onSelect={() => onDelete(activeJid, selected.name)}
                    >
                      <Trash2 />
                      删除工作区
                    </DropdownMenuItem>
                  )}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
