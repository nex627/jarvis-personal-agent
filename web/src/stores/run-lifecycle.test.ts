import { describe, expect, test } from 'vitest';
import {
  applyRunFinished,
  applyRunStarted,
  runsFromAuthoritativeSnapshot,
  shouldApplyRunScopedPayload,
  type ClientActiveRun,
  type SnapshotRun,
} from './run-lifecycle';

const baseRun: ClientActiveRun = {
  chatJid: 'web:main',
  runId: 'run-1',
  startedAt: '2026-11-22T06:00:00.000Z',
  phase: 'preparing',
};

describe('docs/132 P1 — held snapshot mapping (E_WS_RECONNECT / R6)', () => {
  test('maps wire heldAt → client heldSince so the server clock owns the timer', () => {
    const wire: SnapshotRun[] = [
      {
        ...baseRun,
        held: {
          reason: 'truncated',
          heldAt: '2026-11-22T06:01:00.000Z',
          seq: 3,
          pendingBgTasks: 2,
        },
      },
    ];
    const projected = runsFromAuthoritativeSnapshot(wire);
    expect(projected['web:main'].held).toEqual({
      reason: 'truncated',
      heldSince: '2026-11-22T06:01:00.000Z',
      seq: 3,
      pendingBgTasks: 2,
    });
  });

  test('a reconnect snapshot with no held clears a local held projection', () => {
    const held = {
      ...baseRun,
      held: {
        reason: 'truncated' as const,
        heldSince: '2026-11-22T06:01:00.000Z',
        seq: 1,
      },
    };
    const authoritative = runsFromAuthoritativeSnapshot([baseRun]);
    // Snapshot is authoritative: the replacement has no `held` key at all.
    expect(authoritative['web:main'].held).toBeUndefined();
    expect(held.held).toBeDefined(); // local object not mutated
  });

  test('filters out identity-less runs (no ghost activeRun)', () => {
    const projected = runsFromAuthoritativeSnapshot([
      { ...baseRun, runId: '' },
      { ...baseRun, chatJid: '' },
      baseRun,
    ]);
    expect(Object.keys(projected)).toEqual(['web:main']);
  });
});

describe('docs/132 P1/R4 — runId-scoped events', () => {
  test('held/continued for a superseded runId are rejected', () => {
    const runs = applyRunStarted({}, baseRun);
    expect(shouldApplyRunScopedPayload(runs, 'web:main', 'run-1')).toBe(true);
    expect(shouldApplyRunScopedPayload(runs, 'web:main', 'run-OLD')).toBe(false);
    expect(shouldApplyRunScopedPayload(runs, 'web:other', 'run-1')).toBe(false);
  });

  test('a terminal only removes the exact attempt (E_EVENT_LATE)', () => {
    const first = applyRunStarted({}, baseRun);
    const second = applyRunStarted(first, { ...baseRun, runId: 'run-2' });
    const stale = applyRunFinished(second, 'web:main', 'run-1');
    expect(stale.applied).toBe(false);
    expect(stale.runs['web:main'].runId).toBe('run-2');
    const current = applyRunFinished(second, 'web:main', 'run-2');
    expect(current.applied).toBe(true);
    expect(current.runs['web:main']).toBeUndefined();
  });
});
