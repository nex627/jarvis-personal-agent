/**
 * docs/134 — stall watchdog must not kill a legitimate context compaction.
 *
 * Regression: B1 (docs/132) used a flat 45s timeout for every holdReason.
 * Compaction (holdReason='truncated') measurably takes 65~100s (docs/129),
 * so the watchdog finalized the run BEFORE the continuation landed, and the
 * client dropped the later DB rows as late events ("内容消失，刷新才有").
 */
import { describe, expect, it } from 'vitest';
import {
  HELD_STALL_MS_BG,
  HELD_STALL_MS_TRUNCATED,
  heldStallMsFor,
} from './web.js';

describe('docs/134 — held stall timeout keyed by holdReason', () => {
  it('truncated (compaction) gets the long 180s window', () => {
    expect(heldStallMsFor('truncated')).toBe(HELD_STALL_MS_TRUNCATED);
    expect(HELD_STALL_MS_TRUNCATED).toBe(180_000);
    // Must exceed the measured worst-case compaction time (100.9s, docs/129)
    // with margin, otherwise a healthy compaction gets mis-killed again.
    expect(HELD_STALL_MS_TRUNCATED).toBeGreaterThan(100_900);
  });

  it('bg_tasks keeps the short 45s window', () => {
    expect(heldStallMsFor('bg_tasks')).toBe(HELD_STALL_MS_BG);
    expect(HELD_STALL_MS_BG).toBe(45_000);
  });

  it('truncated window is strictly longer than bg_tasks', () => {
    expect(heldStallMsFor('truncated')).toBeGreaterThan(
      heldStallMsFor('bg_tasks'),
    );
  });
});
