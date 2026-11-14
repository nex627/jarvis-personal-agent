/**
 * 主题三态切换（T20③共享 hook）：ChatView 横条与 UnifiedSidebar 底部共用。
 *   就是 useTheme 的薄封装——theme 状态源不变（localStorage + useTheme）。
 */
import { Moon, Monitor, Sun } from 'lucide-react';
import { useTheme } from './useTheme';

export function useThemeToggle(): {
  theme: 'light' | 'dark' | 'system';
  toggleTheme: () => void;
  Icon: typeof Moon;
  title: string;
  ariaLabel: string;
} {
  const { theme, toggle } = useTheme();
  const Icon = theme === 'light' ? Moon : theme === 'dark' ? Monitor : Sun;
  const title =
    theme === 'light' ? '切换到暗色模式' : theme === 'dark' ? '跟随系统' : '切换到亮色模式';
  return { theme, toggleTheme: toggle, Icon, title, ariaLabel: title };
}
