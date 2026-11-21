/**
 * Single room entry (docs/113). Two render modes:
 *  - 'row': compact line inside the execution drawer
 *  - 'ask': the "waiting for your decision" card that floats in the chat flow
 *           (this replaces the red text on the old RoomBoard status card)
 */
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { RoomView } from '../../stores/rooms-v2';

const STATUS_LABEL: Record<RoomView['status'], string> = {
  idle: '待运行',
  running: '运行中',
  completed: '已完成',
  error: '已中断',
};

function StatusIcon({ status }: { status: RoomView['status'] }) {
  if (status === 'running') return <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500" />;
  if (status === 'completed') return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />;
  if (status === 'error') return <XCircle className="h-3.5 w-3.5 text-red-500" />;
  return <span className="h-2 w-2 rounded-full bg-muted-foreground/50" />;
}

/** Compact row for the execution drawer. */
export function RoomRow({ room }: { room: RoomView }) {
  return (
    <div
      className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
        room.status === 'error'
          ? 'border-dashed border-destructive/40 bg-destructive/5'
          : 'border-border bg-card'
      }`}
    >
      <StatusIcon status={room.status} />
      <span className="min-w-0 flex-1 truncate" title={room.name}>
        {room.name}
      </span>
      {room.needs_attention && room.status !== 'error' && (
        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-600 dark:text-amber-400">
          待确认
        </span>
      )}
      <span className="shrink-0 text-xs text-muted-foreground">
        {STATUS_LABEL[room.status]}
      </span>
    </div>
  );
}

/**
 * The "waiting for your decision" card. Shown inline in the message flow for
 * rooms whose needs_attention is true. Non-interactive in this batch (batch 5
 * wires the close/retry actions); it states the question so the user is never
 * blind just because the room board was removed.
 */
export function RoomAskCard({ room }: { room: RoomView }) {
  const question =
    extractAttention(room.result_summary) ??
    `${room.name} 需要你确认后继续`;
  return (
    <div className="my-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 shadow-sm">
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-amber-700 dark:text-amber-300">
            等待确认 · {room.name}
          </div>
          <div className="mt-1 text-sm leading-relaxed text-foreground">
            {question}
          </div>
        </div>
      </div>
    </div>
  );
}

function extractAttention(summary: string | null): string | null {
  if (!summary) return null;
  // Prefer a sentence that actually asks for a decision.
  const lines = summary
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const hit = lines.find((l) => /待确认|待拍板|停机窗口|需要你|等你|确认|选择/.test(l));
  return (hit ?? lines[0] ?? null)?.slice(0, 200) ?? null;
}
