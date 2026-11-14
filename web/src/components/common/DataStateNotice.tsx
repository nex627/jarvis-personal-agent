// 数据源状态提示条（A 包：数据诚信）
//
// 两个组件配合 useDataSource 使用：
//   - DataErrorNotice：接口失败时的内联错误块（原因 + 重试），替代原来的
//     「静默展示示例数据」；
//   - DemoModeNotice：**显式**示例模式下的通栏提示，替代原来 10px 琥珀徽标，
//     并提供一键退出。
//
// 只用语义 token + rose/amber 强调色，四页（订单/邮件/自动化/设备）通用。

import { AlertTriangle, FlaskConical, RefreshCw, X } from 'lucide-react';

import { Button } from '@/components/ui/button';

export interface DataErrorNoticeProps {
  /** 失败原因（来自 useDataSource().error） */
  reason: string;
  /** 重试（来自 useDataSource().refresh） */
  onRetry?: () => void;
  /** 请求进行中：按钮禁用 + 转圈 */
  busy?: boolean;
  className?: string;
}

/**
 * 内联错误块：数据不可用时替代 KPI/列表内容的位置提示。
 * 注意：这里只提示「不可用」，绝不能同时渲染示例数据。
 */
export function DataErrorNotice({
  reason,
  onRetry,
  busy = false,
  className = '',
}: DataErrorNoticeProps) {
  return (
    <div
      role="alert"
      data-data-state="error"
      className={`flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50/80 px-3.5 py-2.5 text-xs text-rose-900 ${className}`}
    >
      <AlertTriangle className="size-4 shrink-0 text-rose-600" />
      <span className="min-w-0 break-words font-medium">
        数据加载失败
        <span className="font-normal text-rose-800/80"> · {reason}</span>
      </span>
      {onRetry && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={onRetry}
          className="ml-auto h-7 border-rose-300 bg-white text-[11px] text-rose-700 hover:bg-rose-50"
        >
          <RefreshCw className={`mr-1 size-3 ${busy ? 'animate-spin' : ''}`} />
          重试
        </Button>
      )}
    </div>
  );
}

export interface DemoModeNoticeProps {
  /** 退出示例模式（清 demo-mode 并刷新） */
  onExit?: () => void;
  /** 说明文案：默认「当前为示例数据，不代表真实业务」 */
  message?: string;
  className?: string;
}

/**
 * 通栏示例模式提示条：明确告知「当前是示例数据」，并给出退出入口。
 * 与原来的小徽标相比，这里必须足够显眼——示例数据不能让人误当真实业务。
 */
export function DemoModeNotice({
  onExit,
  message = '当前为示例数据，不代表真实业务',
  className = '',
}: DemoModeNoticeProps) {
  return (
    <div
      role="status"
      data-data-state="demo"
      className={`flex flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-100/90 px-4 py-2 text-xs text-amber-900 lg:px-6 ${className}`}
    >
      <FlaskConical className="size-4 shrink-0 text-amber-700" />
      <span className="font-semibold">示例模式</span>
      <span className="text-amber-900/85">{message}</span>
      {onExit && (
        <Button
          size="sm"
          variant="outline"
          onClick={onExit}
          className="ml-auto h-7 border-amber-400 bg-white/80 text-[11px] text-amber-800 hover:bg-white"
        >
          <X className="mr-1 size-3" />
          退出示例模式
        </Button>
      )}
    </div>
  );
}
