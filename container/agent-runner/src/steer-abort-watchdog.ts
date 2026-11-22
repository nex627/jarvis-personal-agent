/**
 * Steer abort watchdog — docs/117 §三.
 *
 * When `_interrupt` lands while the SDK is compacting, the SDK absorbs the
 * interrupt into a compaction boundary and never emits `status: interrupted`.
 * The runner then keeps draining the (now useless) SDK stream for a minute or
 * more: the engine suppresses every frame as "superseded", the query stays
 * in flight, and the user's queued steer message sits on "发送中".
 *
 * This watchdog bounds that wait: if the query stream has not ended N ms after
 * the interrupt was consumed, the caller force-exits the runner so the host's
 * existing `consumeRunnerClose` path performs a clean steer transition.
 *
 * Kept injectable so the timing edge cases are unit-testable without an SDK.
 */

export const DEFAULT_STEER_ABORT_EXIT_MS = 8_000;

export interface SteerAbortWatchdogDeps {
  /** True once the `for await` over the SDK query has finished. */
  hasQueryEnded: () => boolean;
  /** Called when the interrupt was not acknowledged in time. */
  onAbort: () => void;
  delayMs?: number;
  /** Injectable timer (tests pass a manual scheduler). */
  schedule?: (
    callback: () => void,
    delayMs: number,
  ) => { unref?: () => void };
  clear?: (handle: { unref?: () => void }) => void;
}

/**
 * Arm the watchdog for one consumed interrupt.
 * Returns a cancel function; it is safe to call more than once.
 */
export function scheduleSteerAbortWatchdog(
  deps: SteerAbortWatchdogDeps,
): () => void {
  let cancelled = false;
  const schedule =
    deps.schedule ??
    ((callback: () => void, delayMs: number) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return timer;
    });
  const handle = schedule(() => {
    if (cancelled) return;
    if (deps.hasQueryEnded()) return;
    deps.onAbort();
  }, deps.delayMs ?? DEFAULT_STEER_ABORT_EXIT_MS);
  return () => {
    if (cancelled) return;
    cancelled = true;
    if (deps.clear) deps.clear(handle);
    else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
  };
}
