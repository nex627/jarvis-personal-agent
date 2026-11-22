/**
 * docs/132 P2 — held-stall terminal must carry reason='upstream_stalled'
 * through markRunnerQueryIdle → announceQueryFinish → onQueryFinish.
 */
import { describe, expect, it } from 'vitest';
import { GroupQueue } from './group-queue.js';

const JID = 'web:main';

interface State {
  active: boolean;
  groupFolder: string | null;
  agentId: string | null;
  queryInFlight: boolean;
  queryId: string | null;
  pendingIpcDeliveries: Map<string, unknown>;
}

function seedInFlight(queue: GroupQueue, queryId: string): void {
  const internals = queue as unknown as { getGroup: (jid: string) => State };
  const state = internals.getGroup(JID);
  state.active = true;
  state.groupFolder = '__docs132_test_folder__';
  state.agentId = null;
  state.queryInFlight = true;
  state.queryId = queryId;
  state.pendingIpcDeliveries = new Map();
}

describe('docs/132 P2 — markRunnerQueryIdle finishReason', () => {
  it('passes upstream_stalled through to onQueryFinish and releases the run', () => {
    const queue = new GroupQueue();
    const seen: Array<{ jid: string; queryId: string; reason: string }> = [];
    queue.setOnQueryFinish((jid, queryId, reason) => {
      seen.push({ jid, queryId, reason });
    });
    seedInFlight(queue, 'held-run-1');

    queue.markRunnerQueryIdle(JID, { finishReason: 'upstream_stalled' });

    expect(seen).toEqual([
      { jid: JID, queryId: 'held-run-1', reason: 'upstream_stalled' },
    ]);
    expect(queue.getActiveQueryId(JID)).toBeNull();
  });

  it('defaults to completed when no finishReason is given', () => {
    const queue = new GroupQueue();
    const reasons: string[] = [];
    queue.setOnQueryFinish((_jid, _queryId, reason) => reasons.push(reason));
    seedInFlight(queue, 'held-run-2');

    queue.markRunnerQueryIdle(JID);

    expect(reasons).toEqual(['completed']);
  });
});
