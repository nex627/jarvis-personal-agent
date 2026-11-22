/**
 * Regression tests for docs/117 — 引导消息卡在「正在停止当前回复」。
 *
 * The interrupt sentinel is consumed while the SDK is compacting; the SDK
 * absorbs it into a compact_boundary and never reports `status: interrupted`.
 * The runner must not keep draining that dead stream for a minute: once the
 * watchdog delay elapses without the query ending, it aborts the runner so the
 * host can perform a clean steer transition.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STEER_ABORT_EXIT_MS,
  scheduleSteerAbortWatchdog,
} from './steer-abort-watchdog.js';

function makeScheduler() {
  const pending = new Map<{ unref: () => void }, () => void>();
  return {
    schedule: (callback: () => void) => {
      const handle = { unref: () => {} };
      pending.set(handle, callback);
      return handle;
    },
    clear: (handle: { unref?: () => void }) => {
      pending.delete(handle as { unref: () => void });
    },
    fireAll: () => {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback();
    },
    size: () => pending.size,
  };
}

describe('scheduleSteerAbortWatchdog', () => {
  it('aborts when the SDK stream never ends after the interrupt', () => {
    const onAbort = vi.fn();
    const scheduler = makeScheduler();
    scheduleSteerAbortWatchdog({
      hasQueryEnded: () => false,
      onAbort,
      schedule: scheduler.schedule,
      clear: scheduler.clear,
    });
    expect(scheduler.size()).toBe(1);
    scheduler.fireAll();
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the query already ended (normal interrupt)', () => {
    const onAbort = vi.fn();
    const scheduler = makeScheduler();
    scheduleSteerAbortWatchdog({
      hasQueryEnded: () => true,
      onAbort,
      schedule: scheduler.schedule,
      clear: scheduler.clear,
    });
    scheduler.fireAll();
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('cancelling removes the timer and is idempotent', () => {
    const onAbort = vi.fn();
    const scheduler = makeScheduler();
    const cancel = scheduleSteerAbortWatchdog({
      hasQueryEnded: () => false,
      onAbort,
      schedule: scheduler.schedule,
      clear: scheduler.clear,
    });
    cancel();
    cancel();
    expect(scheduler.size()).toBe(0);
    scheduler.fireAll();
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('honours an explicit delay override and the 8s default', () => {
    const delays: number[] = [];
    scheduleSteerAbortWatchdog({
      hasQueryEnded: () => false,
      onAbort: () => {},
      delayMs: 1_234,
      schedule: (_callback, delayMs) => {
        delays.push(delayMs);
        return { unref: () => {} };
      },
    });
    expect(delays).toEqual([1_234]);
    expect(DEFAULT_STEER_ABORT_EXIT_MS).toBe(8_000);
  });
});
