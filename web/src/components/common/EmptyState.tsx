import type { ReactNode, ElementType } from 'react';
import { cn } from '@/lib/utils';

export interface EmptyStateProps {
  icon?: ElementType;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  /**
   * `default` 沿用原有中性灰度样式（Neo 版及其它页面）；
   * `classic` 是经典版暖金配色，用于与经典版外壳一致的业务页面。
   */
  variant?: 'default' | 'classic';
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
  variant = 'default',
}: EmptyStateProps) {
  if (variant === 'classic') {
    return (
      <div
        className={cn(
          'flex flex-col items-center justify-center px-6 py-10 text-center',
          className,
        )}
      >
        {Icon && (
          <div className="flex size-12 items-center justify-center rounded-2xl border border-[#e8dfcf] bg-[#faf5ea]">
            <Icon className="size-6 text-[#a1743a]" />
          </div>
        )}
        <h3 className="mt-3 text-sm font-semibold text-[#3d3427]">{title}</h3>
        {description && (
          <p className="mt-1.5 max-w-md text-xs leading-5 text-[#9a8f7b]">
            {description}
          </p>
        )}
        {action && <div className="mt-4">{action}</div>}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center py-12 px-4 text-center',
        className,
      )}
    >
      {Icon && (
        <div className="mb-3 rounded-full bg-muted p-3">
          <Icon className="size-6 text-muted-foreground" />
        </div>
      )}
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      {description && (
        <p className="mt-1 text-sm text-muted-foreground max-w-xs">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
