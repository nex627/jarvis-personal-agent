/**
 * CRM 四页共用的小组件（docs/137 第三轮）
 *
 * 只做「版式」不做「业务」：页面主体一律是 `Panel`（一块面板 + 标题栏 + 内容区），
 * 表格用同一套表头/单元格 class，避免四个页面各写一套间距与字号。
 *
 * 规范依据 docs/ui/UI-SPEC.md（Semi Design 口径）：
 *   - §6 卡片：圆角 12px、无强描边分层、标题栏下 1px 边、右侧动作为文字按钮；
 *   - §6 表格：表头 `bg-secondary` + `text-muted-foreground`，行高 ≥ 44px，`td` 不用网格线，
 *     行悬停用中性 `bg-secondary`（**不用**强调色浅底）；
 *   - §1 颜色：只用语义 token，禁 #hex、禁 `style={{color}}`；
 *   - 字号六阶：12 / 13 / 14 / 16 / 20；间距 4px 刻度。
 */
import type { ReactNode } from 'react';

/** 表头单元格 */
export const TH =
  'whitespace-nowrap px-4 py-2.5 text-left text-xs font-medium text-muted-foreground';

/** 表体单元格（行高由 py 撑到 44px 以上） */
export const TD = 'px-4 py-3 text-sm text-foreground align-middle';

/** 表体行：斑马纹 + 中性悬停（§6：不用强调色浅底、不画 td 网格线） */
export const TR =
  'border-b border-border last:border-b-0 even:bg-secondary/40 hover:bg-secondary';

/** 表格容器：横向可滚 + 行悬停中性底 */
export const TABLE = 'w-full border-collapse text-left';

export function Panel({
  title,
  subtitle,
  action,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section
      id={id}
      className={[
        'overflow-hidden rounded-xl border border-border bg-card',
        className ?? '',
      ].join(' ')}
    >
      {(title || action) && (
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-foreground">{title}</h2>}
            {subtitle && (
              <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>
            )}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** 空态：一句话说清"为什么空"和"下一步做什么"（§8.6 内容完整度） */
export function EmptyHint({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="px-5 py-12 text-center">
      <p className="text-sm text-foreground">{title}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      {action && <div className="mt-3 flex justify-center">{action}</div>}
    </div>
  );
}

/** 页面内容容器：统一 20/28 内边距 + 最大宽度，和旧 CRM 页保持同一条视觉中线 */
export function PageBody({ children }: { children: ReactNode }) {
  return (
    <div className="px-5 py-5 lg:px-7">
      <div className="mx-auto flex max-w-7xl flex-col gap-4">{children}</div>
    </div>
  );
}
