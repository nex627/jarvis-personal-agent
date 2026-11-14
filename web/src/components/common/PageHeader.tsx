import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  className?: string;
  /**
   * 标题层级（E 包）：默认 h1（顶层页面）；被嵌套进其它页面时传 'h2'，
   * 避免一页出现两个 h1（如 /capabilities/* 的外层 nc-header 已有 h1）。
   */
  headingLevel?: 'h1' | 'h2';
  /**
   * 吸顶页头（F 包）：为 true 时渲染为 sticky 页头条（背景/边框/毛玻璃），
   * 与 PageShell 的页头同构；A 类页面（Monitor/Erp/Users/Devices/BotGroups…）
   * 直接获得吸顶能力，不必各自改造。默认 false 保持旧行为（无背景不吸顶），
   * 已迁移 PageShell 的页面不受影响。
   */
  sticky?: boolean;
}

export function PageHeader({
  title,
  subtitle,
  actions,
  className,
  headingLevel = 'h1',
  sticky = false,
}: PageHeaderProps) {
  const Heading = headingLevel === 'h2' ? 'h2' : 'h1';
  if (sticky) {
    return (
      <header
        data-page-header
        className={cn(
          'sticky top-0 z-20 -mx-4 mb-4 border-b bg-background/95 px-4 py-3 backdrop-blur lg:-mx-6 lg:px-6',
          className,
        )}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4">
          <div className="min-w-0">
            <Heading className="text-lg font-semibold text-foreground truncate">
              {title}
            </Heading>
            {subtitle && (
              <p className="mt-0.5 text-sm text-muted-foreground truncate">
                {subtitle}
              </p>
            )}
          </div>
          {actions && (
            <div className="flex items-center gap-2 shrink-0">{actions}</div>
          )}
        </div>
      </header>
    );
  }
  return (
    <div
      data-page-header
      className={cn(
        'flex items-center justify-between gap-4',
        className,
      )}
    >
      <div className="min-w-0">
        <Heading className="text-lg font-semibold text-foreground truncate">
          {title}
        </Heading>
        {subtitle && (
          <p className="mt-0.5 text-sm text-muted-foreground truncate">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
