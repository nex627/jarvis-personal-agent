/**
 * 工作台顶部条（v5 风格）：对话信息 + 操作。
 *
 * 与全局 `NeoAppHeader` 的分工：
 *   - `NeoAppHeader` 是应用级面包屑（`应用名 / 页面名 + 日期`），在 /chat 下让位；
 *   - 这条是**对话自己的条**：标题 + 工作区标签 + 主题/文件面板/更多。
 *
 * 🔴 不放业务导航、不做抽屉（用户明确要求）：业务入口由左侧**固定**导航栏承担。
 *
 * 🔴 必须显示「智能体名称」（2026-11-05 用户反馈）：
 *   原来只有会话标题，用户不知道自己正在跟哪个员工说话——
 *   而本产品的核心心智就是「跟一位数字员工协作」。
 *   员工名是身份，会话标题是话题，两者都要有，员工名在前。
 */
import { Moon, Sun, Monitor, PanelRightClose, PanelRightOpen, ArrowLeft } from 'lucide-react';
import { useResourcePanelStore } from '../../stores/resource-panel';
import { useThemeToggle } from '../../hooks/useThemeToggle';
import { ChatLayoutToggle } from '../chat/ChatLayoutToggle';

/** 智能体身份：名字必填，头像三者择一 */
export interface WorkbenchAgent {
  name: string;
  emoji?: string | null;
  color?: string | null;
  imageUrl?: string | null;
}

interface Props {
  title: string | null;
  workspaceName: string | null;
  isHome: boolean;
  /** 当前对话服务的智能体（员工名 + 头像）。null = 未知，不渲染身份块 */
  agent?: WorkbenchAgent | null;
  /** 窄屏返回按钮 */
  onBack?: () => void;
  /** 右侧额外操作（「更多」菜单等），由页面注入 */
  actions?: React.ReactNode;
  /** docs/113：右上角「执行详情」入口（房间层），由 AiWorkbench 在 roomV2 时注入 */
  roomAction?: React.ReactNode;
}

/** 头像：有图用图，没图用 emoji，都没有就取名字首字 —— 保证任何数据都能出一个块 */
function AgentAvatar({ agent }: { agent: WorkbenchAgent }) {
  const size = 'h-8 w-8 shrink-0 rounded-full';
  if (agent.imageUrl) {
    return <img src={agent.imageUrl} alt="" className={`${size} object-cover`} />;
  }
  return (
    <span
      className={`${size} inline-flex items-center justify-center text-[13px] leading-none`}
      style={{ backgroundColor: agent.color || '#e7e2d8' }}
      aria-hidden
    >
      {agent.emoji || agent.name.slice(0, 1)}
    </span>
  );
}

export function WorkbenchHeader({
  title,
  workspaceName,
  isHome,
  agent,
  onBack,
  actions,
  roomAction,
}: Props) {
  const { theme, toggleTheme } = useThemeToggle();
  const railOpen = useResourcePanelStore((s) => s.open);

  const toggleRail = () => {
    const st = useResourcePanelStore.getState();
    if (st.open) st.closePanel();
    else st.openRail();
  };
  const themeTitle =
    theme === 'light' ? '切换到暗色模式' : theme === 'dark' ? '跟随系统' : '切换到亮色模式';

  return (
    <header
      data-workbench-header
      className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 px-3"
    >
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
          aria-label="返回列表"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
      )}

      <div className="flex min-w-0 flex-1 items-center gap-2">
        {/* 身份：智能体名 + 头像。窄屏也不藏 —— 这正是用户要看的那条信息 */}
        {agent && (
          <>
            <AgentAvatar agent={agent} />
            <span
              data-workbench-agent-name
              className="max-w-[9rem] shrink-0 truncate text-[13px] font-semibold text-foreground"
              title={agent.name}
            >
              {agent.name}
            </span>
            <span className="shrink-0 text-muted-foreground/40" aria-hidden>
              ·
            </span>
          </>
        )}
        <span className="min-w-0 truncate text-[13px] text-muted-foreground">
          {title ?? '工作台'}
        </span>
        {/* 工作区标签：home 不显示（它就是「直接对话」本身，标了反而像多一层） */}
        {workspaceName && !isHome && (
          <span className="hidden shrink-0 items-center rounded border border-border px-1.5 text-[10.5px] leading-[17px] text-muted-foreground sm:inline-flex">
            {workspaceName}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {/* 版本切换常驻顶栏：宽屏给完整分段控件，窄屏收成目标按钮，
            避免挤掉标题和右侧操作。 */}
        <span className="mr-1 hidden lg:inline-flex">
          <ChatLayoutToggle />
        </span>
        <span className="mr-1 lg:hidden">
          <ChatLayoutToggle variant="compact" />
        </span>
        <button
          type="button"
          onClick={toggleTheme}
          className="nb-icon-btn"
          title={themeTitle}
          aria-label={themeTitle}
        >
          {theme === 'light' ? (
            <Moon size={16} />
          ) : theme === 'dark' ? (
            <Monitor size={16} />
          ) : (
            <Sun size={16} />
          )}
        </button>
        <button
          type="button"
          onClick={toggleRail}
          className="nb-icon-btn"
          title={railOpen ? '收起文件区' : '展开文件区'}
          aria-label={railOpen ? '收起文件区' : '展开文件区'}
          aria-pressed={railOpen}
        >
          {railOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
        </button>
        {roomAction}
        {actions}
      </div>
    </header>
  );
}
