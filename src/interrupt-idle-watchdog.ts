/**
 * Interrupt idle watchdog — docs/115 §5.3.
 *
 * A runner that reports an interrupt terminal frame with `queryIdle: true` has
 * declared the query finished. If the host still considers *that same query*
 * in flight N ms later, the queue state machine is contradicting itself (not a
 * long task), so we force the idle transition instead of waiting for the warm
 * runner to be reaped (~30 min in the reported incident).
 *
 * Kept as a tiny injectable unit so the timer/shape can be unit-tested without
 * booting the whole engine.
 */

export const DEFAULT_INTERRUPT_IDLE_WATCHDOG_MS = 20_000;

export interface InterruptIdleWatchdogDeps {
  /** Query id the queue currently believes is in flight for this jid. */
  getActiveQueryId: (groupJid: string) => string | null;
  /** Release the query without preserving IPC debt. */
  forceIdle: (groupJid: string) => void;
  /** Called right before forcing, for warning/telemetry. */
  onForce?: (info: { groupJid: string; queryId: string }) => void;
  delayMs?: number;
  /** Injectable timer (tests pass a synchronous or manual scheduler). */
  schedule?: (callback: () => void, delayMs: number) => { unref?: () => void };
}

/**
 * Arm the watchdog for one interrupt terminal frame.
 *
 * The callback is a no-op when the query already left flight (the normal path
 * after the docs/115 fix) or when a *different* query is now in flight (the
 * runner moved on), so it cannot kill unrelated work.
 */
export function scheduleInterruptIdleWatchdog(
  groupJid: string,
  queryId: string,
  deps: InterruptIdleWatchdogDeps,
): { unref?: () => void } {
  const schedule =
    deps.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  return schedule(() => {
    if (deps.getActiveQueryId(groupJid) !== queryId) return;
    deps.onForce?.({ groupJid, queryId });
    deps.forceIdle(groupJid);
  }, deps.delayMs ?? DEFAULT_INTERRUPT_IDLE_WATCHDOG_MS);
}
