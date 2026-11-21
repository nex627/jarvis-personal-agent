/**
 * 工作台版本切换：经典版 / 房间版。
 *
 * 放在顶栏，解决「切换入口只藏在左下角用户卡」的问题：
 *   - rooms：WorkbenchHeader（桌面 + 窄屏目标按钮）；
 *   - classic：NeoWorkspaceHeader（经典版顶栏）。
 *
 * 只改本机偏好，不动任何工作区与会话数据。`/chat` 由偏好决定渲染哪个页面，
 * 所以切完同一份 URL 就换形态；`/chat-classic` 是固定直链，从那里切回房间版
 * 要镜像跳到 `/chat`，否则页面看起来像没生效。
 */
import { useLocation, useNavigate } from 'react-router-dom';
import { LayoutPanelLeft } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useChatLayout, type ChatLayout } from '../../hooks/useChatLayout';
import { useFeatureFlag } from '../../hooks/useFeatureFlag';

const LABELS: Record<ChatLayout, string> = {
  classic: '经典版',
  rooms: '房间版',
};

interface Props {
  /** segmented：两个选项平铺；compact：只显示要切去的目标 */
  variant?: 'segmented' | 'compact';
  className?: string;
}

export function ChatLayoutToggle({ variant = 'segmented', className }: Props) {
  const { layout, setLayout } = useChatLayout();
  const roomV2 = useFeatureFlag('roomV2');
  const location = useLocation();
  const navigate = useNavigate();

  // docs/113：新形态只有一个版本，没有切换器。off 时组件照常出现（回滚路径）。
  if (roomV2) return null;

  const applyLayout = (next: ChatLayout) => {
    if (next === layout) return;
    setLayout(next);
    if (next === 'rooms' && location.pathname.startsWith('/chat-classic')) {
      navigate(
        `${location.pathname.replace('/chat-classic', '/chat')}${location.search}`,
        { replace: true },
      );
    }
  };

  if (variant === 'compact') {
    const target: ChatLayout = layout === 'classic' ? 'rooms' : 'classic';
    const label = LABELS[target];
    const title = `切换到${label}`;
    return (
      <button
        type="button"
        onClick={() => applyLayout(target)}
        className={cn(
          'inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/70 bg-background/60 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          className,
        )}
        title={title}
        aria-label={title}
      >
        <LayoutPanelLeft className="size-3.5" aria-hidden />
        <span className="whitespace-nowrap">{label}</span>
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="工作台版本"
      className={cn(
        'inline-flex h-7 shrink-0 items-center rounded-md border border-border/70 bg-background/60 p-0.5',
        className,
      )}
    >
      {(['classic', 'rooms'] as const).map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => applyLayout(value)}
          aria-pressed={layout === value}
          title={value === 'rooms' ? '房间版' : '经典版'}
          className={cn(
            'inline-flex h-6 items-center rounded px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
            layout === value
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {LABELS[value]}
        </button>
      ))}
    </div>
  );
}
