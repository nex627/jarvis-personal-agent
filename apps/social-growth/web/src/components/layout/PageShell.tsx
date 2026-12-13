// PageShell — C 类业务页的统一页头壳（D 批 1）。
//
// 解决的问题：6 个自建 sticky 页头各自为政——h1 字号/内边距/与首卡的间距
// 都不一致（页头底 → 首卡曾达 99–292px）。这里把 CrmPage（neo 基准页）的
// nb-crm-header 模式抽成通用组件：
//
//   - 边框/背景全宽，内容 max-w-7xl（1280）
//   - tabs / filters 收进页头容器：从页头底到首卡的间距由 children 的
//     pt-6 统一为 24px
//   - h1 不写字号 class：neo 下由 [data-neo-page] > header h1 的 23px 规则
//     接管（见 neo-business.css / PageShell 一节），classic 用 text-lg 兜底
//
// classic / neo 双风格兼容：classic = 现有 sticky 毛玻璃条；neo = 借用
// nb-crm-header 的 24/28 padding 与 23px 标题（通过 .ps-header 类实现，
// 不改动任何全局 slot 规则）。

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export interface PageShellProps {
  /**
   * 主标题（每页唯一 h1）。
   * 业务经营板块（docs/137）把标题上移到了悬浮栏的「板块名 + 页签」，
   * 这些页面不传 title —— 传了就是两个标题并排，用户会以为进错了页。
   */
  title?: string;
  /** 副标题（标题下方一行小字，可选） */
  subtitle?: string;
  /** 标题右侧的徽标（如 A 包数据源三态 Badge），可选 */
  badge?: ReactNode;
  /** 页头右侧按钮组，可选 */
  actions?: ReactNode;
  /** 页头下方的 tab 行（收进页头容器），可选 */
  tabs?: ReactNode;
  /** 筛选行（收进页头容器，位于 tabs 之下），可选 */
  filters?: ReactNode;
  /**
   * 标题左侧区（返回键 / 头像等），可选（D 批 2）。
   * 渲染在 h1 之前，适合「← 返回 + 头像 + 标题」的详情页头。
   */
  leading?: ReactNode;
  /**
   * 标题行下方、tabs 之上的一行元信息（状态胶囊、进度等），可选（D 批 2）。
   * 与 subtitle 互补：subtitle 是灰字一句话，meta 放组件（胶囊/标签）。
   */
  meta?: ReactNode;
  /**
   * 内容宽度：full=全宽（默认，2026-11-23 起与 ERP 板块对齐）| wide=1280 居中。
   *
   * 【为什么默认改成 full】改前默认 wide，导致本组件渲染的页面比 ERP 板块窄 390px
   * （1920 视口实测：1280 vs 1670）。全站统一为 ERP 口径后，`wide` 只在
   * 「表单 / 单列长文」这类确实需要收窄的页面显式传，业务列表页一律 full。
   */
  maxWidth?: 'wide' | 'full';
  /** 页头是否吸顶（默认 true；设 false 需给出理由注释） */
  sticky?: boolean;
  /** 追加到根节点的 class（如 data-* 钩子所需的布局类） */
  className?: string;
  /**
   * 正文内容，可选（D 批 2）：省略时 PageShell 只渲染页头，
   * 正文由调用方接管（需自行保证 px-4 pt-6 lg:px-6 + max-w-7xl 同构壳）。
   */
  children?: ReactNode;
}

/** 内容区最大宽度 */
const contentWidthCls: Record<'wide' | 'full', string> = {
  wide: 'max-w-7xl',
  full: 'max-w-none',
};

export function PageShell({
  title,
  subtitle,
  badge,
  actions,
  tabs,
  filters,
  leading,
  meta,
  maxWidth = 'full',
  sticky = true,
  className,
  children,
}: PageShellProps) {
  const width = contentWidthCls[maxWidth];

  const header = (
      <header
        data-page-shell-header
        className={cn(
          'ps-header border-b border-border bg-background/95 backdrop-blur',
          sticky ? 'sticky top-0 z-20' : 'relative',
          'px-4 py-3 lg:px-6',
        )}
      >
        {/* 标题行：[leading] 标题 + 徽标 …… 右侧动作 */}
        <div
          className={cn(
            'mx-auto flex flex-wrap items-center gap-3',
            width,
          )}
        >
          {leading}
          {(title || badge) && (
            <div className="flex min-w-0 items-center gap-2">
              {title && (
                <h1 className="truncate text-lg font-semibold text-foreground">{title}</h1>
              )}
              {badge}
            </div>
          )}
          {subtitle && (
            <p className="hidden min-w-0 truncate text-xs text-muted-foreground sm:block">
              {subtitle}
            </p>
          )}
          {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
        </div>

        {/* meta 行：状态胶囊等组件化元信息（D 批 2） */}
        {meta && (
          <div data-page-shell-meta className="mt-1.5">
            <div className={cn('mx-auto', width)}>{meta}</div>
          </div>
        )}

        {/* tabs / filters 收进页头容器：与标题共用全宽背景与边框，
            「页头底 → 首卡」由下方 children 的 pt-6 统一为 24px */}
        {tabs && (
          <div data-page-shell-tabs className="mt-3">
            <div className={cn('mx-auto', width)}>{tabs}</div>
          </div>
        )}
        {filters && (
          <div data-page-shell-filters className="mt-3">
            <div className={cn('mx-auto', width)}>{filters}</div>
          </div>
        )}
      </header>
  );

  /* 仅页头模式（children 省略）：不包根 div——header 直接作为调用方根节点的
     子级渲染。这样 sticky 的包含块是整页（调用方根 div 通常 min-h-full 撑满
     滚动容器），有完整行程；若包一层只有页头高度的 div，sticky 会完全失效。 */
  if (children == null) return header;

  return (
    <div data-page-shell className={cn('min-h-full bg-background', className)}>
      {header}

      {/* 内容：与旧页面同构的 padding 壳；骨架（ShellFallback）未来也走这层 */}
      <div data-page-body className="px-4 pt-6 lg:px-6">
        <div className={cn('mx-auto', width)}>{children}</div>
      </div>
    </div>
  );
}
