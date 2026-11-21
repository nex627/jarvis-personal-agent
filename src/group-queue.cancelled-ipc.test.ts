/**
 * Regression tests for docs/115 — "正在停止当前回复" never ending.
 *
 * The self-lock: an interrupt frame reports the receipts it just cancelled,
 * while the host ack gate needs `inputTurnCompleted`, so those receipts stay in
 * `pendingIpcDeliveries` and `markRunnerQueryIdle({ preserveIpcDebt: true })`
 * bails out forever. `settleCancelledIpcDeliveries` must clear them WITHOUT
 * advancing the DB cursor (the messages still need replay).
 */
import { describe, expect, it, vi } from 'vitest';
import { GroupQueue, type IpcDeliveryReceipt } from './group-queue.js';
import { scheduleInterruptIdleWatchdog } from './interrupt-idle-watchdog.js';

const JID = 'web:main#agent:agent-1';
const QUERY_ID = 'query-1';

interface SeededState {
  active: boolean;
  groupFolder: string | null;
  agentId: string | null;
  queryInFlight: boolean;
  queryId: string | null;
  pendingIpcDeliveries: Map<string, IpcDeliveryReceipt>;
  acknowledgedIpcDeliveryIds: Set<string>;
}

function receipt(deliveryId: string, messageId = 'msg-1'): IpcDeliveryReceipt {
  return {
    deliveryId,
    chatJid: JID,
    cursor: { timestamp: '2026-11-21T08:45:11.241Z', id: messageId },
  };
}

/** Seed an in-flight query. The folder intentionally does not exist on disk, so
 * IPC file probes resolve to "nothing left" via ENOENT. */
function seed(
  queue: GroupQueue,
  pending: IpcDeliveryReceipt[] = [],
): SeededState {
  const internals = queue as unknown as { getGroup: (jid: string) => SeededState };
  const state = internals.getGroup(JID);
  state.active = true;
  state.groupFolder = '__docs115_test_folder__';
  state.agentId = 'agent-1';
  state.queryInFlight = true;
  state.queryId = QUERY_ID;
  state.pendingIpcDeliveries = new Map(
    pending.map((item) => [item.deliveryId, item]),
  );
  state.acknowledgedIpcDeliveryIds = new Set();
  return state;
}

describe('GroupQueue.settleCancelledIpcDeliveries (docs/115)', () => {
  it('A: settles the cancelled receipt so preserveIpcDebt can go idle', () => {
    const queue = new GroupQueue();
    const state = seed(queue, [receipt('deliv-1')]);
    const onIdle = vi.fn();
    queue.setOnQueryIdle(onIdle);

    const settled = queue.settleCancelledIpcDeliveries(JID, [receipt('deliv-1')]);
    expect(settled).toBe(1);
    expect(state.pendingIpcDeliveries.size).toBe(0);

    queue.markRunnerQueryIdle(JID, { preserveIpcDebt: true });

    expect(state.queryInFlight).toBe(false);
    expect(state.queryId).toBeNull();
    expect(onIdle).toHaveBeenCalledWith(JID, QUERY_ID);
  });

  it('B: keeps a leftover (not cancelled) receipt as debt — #618/#622 must not regress', () => {
    const queue = new GroupQueue();
    const state = seed(queue, [receipt('deliv-leftover')]);
    const onIdle = vi.fn();
    queue.setOnQueryIdle(onIdle);

    // The interrupt frame only lists its own cancelled receipt, not the leftover.
    const settled = queue.settleCancelledIpcDeliveries(JID, [receipt('deliv-1')]);
    expect(settled).toBe(0);

    queue.markRunnerQueryIdle(JID, { preserveIpcDebt: true });

    expect(state.queryInFlight).toBe(true);
    expect(state.queryId).toBe(QUERY_ID);
    expect(state.pendingIpcDeliveries.has('deliv-leftover')).toBe(true);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('C: settling never acknowledges/commits, so the DB cursor cannot advance', () => {
    const queue = new GroupQueue();
    const state = seed(queue, [receipt('deliv-1')]);
    const acknowledge = vi.spyOn(queue, 'acknowledgeIpcDeliveries');
    const commit = vi.fn();

    queue.settleCancelledIpcDeliveries(JID, [receipt('deliv-1')]);

    expect(acknowledge).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(state.acknowledgedIpcDeliveryIds.has('deliv-1')).toBe(false);
    expect(state.pendingIpcDeliveries.has('deliv-1')).toBe(false);
  });

  it('ignores receipts that do not match the pending turn identity', () => {
    const queue = new GroupQueue();
    const state = seed(queue, [receipt('deliv-1', 'msg-1')]);

    const settled = queue.settleCancelledIpcDeliveries(JID, [
      receipt('deliv-1', 'different-message'),
    ]);

    expect(settled).toBe(0);
    expect(state.pendingIpcDeliveries.has('deliv-1')).toBe(true);
  });
});

describe('scheduleInterruptIdleWatchdog (docs/115 §5.3)', () => {
  const runNow = (callback: () => void) => {
    callback();
    return { unref: () => undefined };
  };

  it('D: forces idle when the same query is still in flight', () => {
    const forceIdle = vi.fn();
    const onForce = vi.fn();

    scheduleInterruptIdleWatchdog(JID, QUERY_ID, {
      getActiveQueryId: () => QUERY_ID,
      forceIdle,
      onForce,
      delayMs: 20_000,
      schedule: runNow,
    });

    expect(onForce).toHaveBeenCalledWith({ groupJid: JID, queryId: QUERY_ID });
    expect(forceIdle).toHaveBeenCalledWith(JID);
  });

  it('stays out of the way once the query already left flight', () => {
    const forceIdle = vi.fn();

    scheduleInterruptIdleWatchdog(JID, QUERY_ID, {
      getActiveQueryId: () => null,
      forceIdle,
      schedule: runNow,
    });

    expect(forceIdle).not.toHaveBeenCalled();
  });

  it('does not kill a different query that started meanwhile', () => {
    const forceIdle = vi.fn();

    scheduleInterruptIdleWatchdog(JID, QUERY_ID, {
      getActiveQueryId: () => 'query-2',
      forceIdle,
      schedule: runNow,
    });

    expect(forceIdle).not.toHaveBeenCalled();
  });
});
