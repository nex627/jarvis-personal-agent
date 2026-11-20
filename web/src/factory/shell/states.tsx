/**
 * 六种基础状态（docs/weave/70 号 §四）
 *
 * 为什么必须由工厂统一提供：应用维护者自己画，第 5 个应用就会写成
 * 「暂无数据」四个字、第 8 个应用会无限转圈。状态是外壳的一部分，不是应用的一部分。
 *
 * 六种：加载（骨架）/ 空 / 无权限 / 降级（底座异常）/ 部分失败 / 只读
 */
import type { ReactNode } from 'react';
import { AlertTriangle, Inbox, Loader2, Lock, RefreshCw, ShieldAlert, Eye } from 'lucide-react';
import { RADIUS, TEXT } from './tokens';

/** ① 加载：骨架屏（按行灰条），不是居中转圈 —— 转圈让人以为卡住了 */
export function AppLoading({ label = '正在读取数据…', rows = 6 }: { label?: string; rows?: number }) {
  return (
    <div className="h-full overflow-auto px-6 py-5" role="status" aria-live="polite" aria-label={label}>
      <div className="mb-3 flex items-center gap-2 text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        <span className={TEXT.hint}>{label}</span>
      </div>
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="h-8 border-b border-border bg-muted/40" />
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="h-9 animate-pulse border-b border-border bg-muted/30 last:border-0"
            style={{ animationDelay: `${i * 80}ms` }}
          />
        ))}
      </div>
    </div>
  );
}

/** ② 空数据：一句人话 + 主行动，不是「暂无数据」 */
export function AppEmpty({
  title = '这里还没有数据',
  hint,
  action,
}: { title?: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 py-10">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Inbox className="size-5" />
        </div>
        <div className={`${TEXT.body} font-medium`}>{title}</div>
        {hint && <p className={`mt-1 ${TEXT.hint} leading-relaxed text-muted-foreground`}>{hint}</p>}
        {action && <div className="mt-4 flex justify-center">{action}</div>}
      </div>
    </div>
  );
}

/** ③ 无权限（66 号落地后由 actions 驱动；W1 先给位，避免应用自己写"403"） */
export function AppNoPermission({
  title = '你还没有这个应用的权限',
  hint = '请联系组织管理员为你开通，或切换到有权限的组织。',
  action,
}: { title?: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 py-10">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Lock className="size-5" />
        </div>
        <div className={`${TEXT.body} font-medium`}>{title}</div>
        <p className={`mt-1 ${TEXT.hint} leading-relaxed text-muted-foreground`}>{hint}</p>
        {action && <div className="mt-4 flex justify-center">{action}</div>}
      </div>
    </div>
  );
}

/** ④ 降级：底座异常。必须说清"已重试"和"你的操作没被提交"，否则用户会重复提交 */
export function AppDegraded({
  title = '业务底座连接异常',
  message,
  retryable = true,
  onRetry,
}: { title?: string; message?: string; retryable?: boolean; onRetry?: () => void }) {
  return (
    <div className="flex h-full items-center justify-center px-6 py-10">
      <div className={`w-full max-w-md ${RADIUS.card} border border-amber-300/60 bg-amber-50/70 p-5 text-center dark:bg-amber-950/20`}>
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400">
          <AlertTriangle className="size-5" />
        </div>
        <div className={`${TEXT.body} font-medium`}>{title}</div>
        <p className={`mt-1 ${TEXT.hint} leading-relaxed text-muted-foreground`}>
          {message || '数据源暂时不可用，已自动重试。你的操作没有被提交，可以稍后再试。'}
        </p>
        {retryable && onRetry && (
          <button
            onClick={onRetry}
            className={`mt-4 inline-flex items-center gap-1.5 ${RADIUS.control} border border-border bg-background px-3 py-1.5 ${TEXT.table} transition-colors hover:border-primary/40`}
          >
            <RefreshCw className="size-3.5" />重新加载
          </button>
        )}
      </div>
    </div>
  );
}

/** ⑤ 部分失败：有数据的照常渲染，只挂一条提示，绝不遮住整页 */
export function AppPartialHint({ message }: { message: string }) {
  return (
    <div className={`mb-3 flex items-start gap-2 ${RADIUS.control} border border-amber-300/60 bg-amber-50/70 px-3 py-2 ${TEXT.hint} text-amber-800 dark:bg-amber-950/20 dark:text-amber-300`}>
      <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

/** ⑥ 只读：控件该是纯文本，这里只解释"为什么不能改" */
export function AppReadonlyNote({ text = '当前为只读视图，修改请在业务系统中进行。' }: { text?: string }) {
  return (
    <div className={`flex items-center gap-1.5 ${RADIUS.chip} bg-muted/60 px-2 py-1 ${TEXT.micro} text-muted-foreground`}>
      <Eye className="size-3" />
      <span>{text}</span>
    </div>
  );
}
