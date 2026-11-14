/**
 * 侧栏「当前工作区」卡 + 底部控制行（T20②③）。
 *
 *   WorkspaceCard：仅 /chat 且有选中会话时显示；工作区名+模式徽章副行；
 *   hover 出 ⚙（工作区设置）/🔗（渠道绑定）次级钮——点击 dispatch
 *   CustomEvent（workspace-events 总线），ChatView 监听打开弹窗（弹窗本体不动）。
 *
 *   SidebarControlsRow：主题三态切换 + 右侧资源面板开关（railOpen store）。
 */
import { useLocation } from 'react-router-dom';
import { Settings2, Link2, Moon, Monitor, Sun, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useChatStore } from '../../stores/chat';
import { useResourcePanelStore } from '../../stores/resource-panel';
import { useThemeToggle } from '../../hooks/useThemeToggle';
import { normalizeInteractionMode } from '../../lib/interaction-mode';
import { openWorkspaceSettings, openWorkspaceBinding } from '../../lib/workspace-events';
import type { GroupInfo } from '../../types';

export function WorkspaceCard() {
  const location = useLocation();
  const currentGroup = useChatStore((s) => s.currentGroup);
  const group = useChatStore((s) => (currentGroup ? s.groups[currentGroup] : undefined)) as
    | GroupInfo
    | undefined;

  // 仅 /chat 且已选中会话时显示
  if (!location.pathname.startsWith('/chat') || !group) return null;
  const mode = normalizeInteractionMode(group.interaction_mode);
  const execLabel = group.execution_mode === 'host' ? '宿主机' : 'Docker';
  const modeLabel = mode === 'proactive' ? '主动' : 'Assistant';

  return (
    <div className="group/card mx-2 mb-1.5 rounded-xl border border-[#e4dacc]/70 bg-white/70 px-2.5 py-2 dark:border-border dark:bg-card/60">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight text-navy-900">
            {group.name || '当前工作区'}
          </p>
          <p className="mt-0.5 truncate text-[10px] leading-tight text-muted-foreground">
            执行:{execLabel} · {modeLabel}
          </p>
        </div>
        {/* hover 次级钮：⚙ 设置 / 🔗 绑定（事件总线 → ChatView 弹窗） */}
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            onClick={openWorkspaceSettings}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            title="工作区设置"
            aria-label="工作区设置"
          >
            <Settings2 className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={openWorkspaceBinding}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            title="渠道绑定"
            aria-label="渠道绑定"
          >
            <Link2 className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** 侧栏底部控制行：主题三态 + 资源面板开关（UserCard 上方） */
export function SidebarControlsRow() {
  const { theme, toggleTheme, Icon } = useThemeToggle();
  const railOpen = useResourcePanelStore((s) => s.open);
  const toggleRail = () => {
    const st = useResourcePanelStore.getState();
    if (st.open) st.closePanel();
    else st.openRail();
  };
  const title =
    theme === 'light' ? '切换到暗色模式' : theme === 'dark' ? '跟随系统' : '切换到亮色模式';
  return (
    <div className="flex items-center justify-end gap-0.5 flex-shrink-0">
      <button
        type="button"
        onClick={toggleTheme}
        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
        title={title}
        aria-label={title}
      >
        {theme === 'light' ? <Moon className="size-4" /> : theme === 'dark' ? <Monitor className="size-4" /> : <Sun className="size-4" />}
        {(() => { void Icon; return null; })()}
      </button>
      <button
        type="button"
        onClick={toggleRail}
        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
        title={railOpen ? '收起侧边栏' : '展开侧边栏'}
        aria-label={railOpen ? '收起侧边栏' : '展开侧边栏'}
      >
        {railOpen ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
      </button>
    </div>
  );
}
