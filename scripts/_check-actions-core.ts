// 受控业务动作骨架的验收（docs/201 §17 第 1 步）
//
// 不动任何现有动作：这里临时登记一个 __probe_echo 动作，把
// plan / apply / 幂等 / force / rollback / 参数校验 / 未注册 key 全部走一遍，
// 最后删掉它产生的执行记录。
//
// 跑法（容器内）：
//   docker cp scripts/_check-actions-core.ts sanshi-engine:/app/_check-actions-core.ts
//   docker exec sanshi-engine node --import tsx /app/_check-actions-core.ts
//   docker exec sanshi-engine rm -f /app/_check-actions-core.ts
import { z } from 'zod';

import {
  defineAction,
  runAction,
  rollbackAction,
  listActionRuns,
  getActionRun,
  listActions,
  ActionError,
} from './src/services/business-actions/index.js';
import { getDb } from './src/db.js';
import { runWithTenant, DEFAULT_TENANT_ID } from './src/tenant-context.js';

const pass: string[] = [];
const fail: string[] = [];
const chk = (label: string, ok: boolean, extra = '') => {
  (ok ? pass : fail).push(label + (ok || !extra ? '' : `（${extra}）`));
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || !extra ? '' : ` — ${extra}`}`);
};

// ---------- 临时动作 ----------
let applyCalls = 0;
let rollbackCalls = 0;

defineAction({
  key: '__probe_echo',
  title: '探针动作',
  risk: 'low',
  params: z.object({ docNo: z.string().min(1), qty: z.number().int().positive() }),
  plan: async (_ctx, p) => ({ echo: p.docNo, qty: p.qty }),
  apply: async (_ctx, plan) => {
    applyCalls += 1;
    return {
      summary: `已执行 ${plan.echo} × ${plan.qty}`,
      refs: { echo: plan.echo },
      undo: { strategy: 'by-tag', token: `tag-${plan.echo}` },
    };
  },
  rollback: async (_ctx, token) => {
    rollbackCalls += 1;
    if (!token.startsWith('tag-')) throw new Error(`bad token ${token}`);
  },
});

const ctx = {
  user: { id: 'probe-user', role: 'admin', username: 'probe' } as never,
  requestId: 'probe-req',
  triggerKind: 'human' as const,
};

async function main(): Promise<void> {
  const db = getDb();

  // ---------- 1. 清单里能看到 ----------
  const keys = listActions().map((a) => a.key);
  chk('动作清单包含探针动作', keys.includes('__probe_echo'), keys.join(','));

  // ---------- 2. plan 不写副作用 ----------
  const p1 = await runAction({
    key: '__probe_echo',
    rawParams: { docNo: 'DOC-1', qty: 3 },
    apply: false,
    ctx,
  });
  chk('plan 返回 planned', p1.status === 'planned', p1.status);
  chk('plan 不调用 apply', applyCalls === 0, String(applyCalls));
  chk('plan 内容正确', JSON.stringify(p1.plan) === '{"echo":"DOC-1","qty":3}', JSON.stringify(p1.plan));

  const afterPlan = getActionRun({ ownerUserId: 'probe-user', isAdmin: true, id: p1.runId });
  chk('plan 落一条 planned 记录', afterPlan?.status === 'planned', String(afterPlan?.status));

  // ---------- 3. apply ----------
  const a1 = await runAction({
    key: '__probe_echo',
    rawParams: { docNo: 'DOC-1', qty: 3 },
    apply: true,
    ctx,
  });
  chk('apply 返回 applied', a1.status === 'applied', a1.status);
  chk('apply 调用了一次', applyCalls === 1, String(applyCalls));
  chk('同一个幂等键复用同一行', a1.runId === p1.runId, `${a1.runId} vs ${p1.runId}`);

  const afterApply = getActionRun({ ownerUserId: 'probe-user', isAdmin: true, id: a1.runId });
  chk('记录变为 applied', afterApply?.status === 'applied', String(afterApply?.status));
  chk('记录存了 undo_token', afterApply?.undo_token === 'tag-DOC-1', String(afterApply?.undo_token));
  chk('记录存了 undo_strategy', afterApply?.undo_strategy === 'by-tag', String(afterApply?.undo_strategy));
  chk('记录存了 applied_at', !!afterApply?.applied_at);

  // ---------- 4. 幂等：再 apply 一次不重复执行 ----------
  const a2 = await runAction({
    key: '__probe_echo',
    rawParams: { docNo: 'DOC-1', qty: 3 },
    apply: true,
    ctx,
  });
  chk('第二次 apply 返回 already_applied', a2.status === 'already_applied', a2.status);
  chk('第二次 apply 没有真的再执行', applyCalls === 1, String(applyCalls));
  chk('第二次 apply 带回了上次结果', (a2.result as { summary?: string })?.summary?.includes('DOC-1') === true);

  // ---------- 5. force 重跑：新起一行，旧行保留 ----------
  const a3 = await runAction({
    key: '__probe_echo',
    rawParams: { docNo: 'DOC-1', qty: 3 },
    apply: true,
    force: true,
    ctx,
  });
  chk('force 重跑真的执行了', applyCalls === 2, String(applyCalls));
  chk('force 重跑是新行', a3.runId !== a1.runId);
  const forceRow = getActionRun({ ownerUserId: 'probe-user', isAdmin: true, id: a3.runId });
  chk('force 行的幂等键带 #force 后缀', String(forceRow?.idempotency_key).includes('#force-'), String(forceRow?.idempotency_key));

  // ---------- 6. 审计 ----------
  const audits = db
    .prepare("SELECT action, after_summary FROM biz_audit_log WHERE object_type='__probe_echo' ORDER BY created_at")
    .all() as Array<{ action: string; after_summary: string }>;
  chk('审计记了两次 action.applied', audits.filter((a) => a.action === 'action.applied').length === 2, String(audits.length));
  chk('审计没有为 plan 写噪音', !audits.some((a) => a.action === 'action.plan'), audits.map((a) => a.action).join(','));

  // ---------- 7. rollback ----------
  const rb = await rollbackAction({ key: '__probe_echo', token: 'tag-DOC-1', ctx });
  chk('rollback 调用了动作的 rollback', rollbackCalls === 1, String(rollbackCalls));
  const afterRb = getActionRun({ ownerUserId: 'probe-user', isAdmin: true, id: rb.runId });
  chk('记录变为 rolled_back', afterRb?.status === 'rolled_back', String(afterRb?.status));
  chk('记录存了 rolled_back_at', !!afterRb?.rolled_back_at);

  // 已回滚的再回滚 → 409/422
  let rbAgain = '';
  try {
    await rollbackAction({ key: '__probe_echo', token: 'tag-DOC-1', ctx });
  } catch (e) {
    rbAgain = e instanceof ActionError ? e.code : String(e);
  }
  chk('已回滚的再回滚被拒', rbAgain === 'ACTION_PRECONDITION_FAILED', rbAgain);

  // ---------- 8. 参数校验 ----------
  let badParams = '';
  try {
    await runAction({ key: '__probe_echo', rawParams: { qty: 1 }, apply: false, ctx });
  } catch (e) {
    badParams = e instanceof ActionError ? e.code : String(e);
  }
  chk('缺 docNo → ACTION_PARAMS_INVALID', badParams === 'ACTION_PARAMS_INVALID', badParams);

  let badQty = '';
  try {
    await runAction({ key: '__probe_echo', rawParams: { docNo: 'X', qty: -1 }, apply: false, ctx });
  } catch (e) {
    badQty = e instanceof ActionError ? e.code : String(e);
  }
  chk('qty 非法 → ACTION_PARAMS_INVALID', badQty === 'ACTION_PARAMS_INVALID', badQty);

  // ---------- 9. 未注册的动作 ----------
  let notFound = '';
  try {
    await runAction({ key: 'no-such-action', rawParams: {}, apply: false, ctx });
  } catch (e) {
    notFound = e instanceof ActionError ? e.code : String(e);
  }
  chk('未注册动作 → ACTION_NOT_FOUND', notFound === 'ACTION_NOT_FOUND', notFound);

  // ---------- 10. 列表与归属 ----------
  const mine = listActionRuns({ ownerUserId: 'probe-user', isAdmin: false });
  chk('列表能查到本次记录', mine.length >= 2, String(mine.length));
  const others = listActionRuns({ ownerUserId: 'another-user', isAdmin: false });
  chk('别人的记录查不到（归属过滤）', others.length === 0, String(others.length));

  // ---------- 11. 执行失败会落 failed ----------
  defineAction({
    key: '__probe_boom',
    title: '探针失败动作',
    risk: 'high',
    params: z.object({ docNo: z.string() }),
    plan: async () => ({ ok: true }),
    apply: async () => {
      throw new Error('库存不足');
    },
    rollback: async () => {},
  });
  let boomCode = '';
  let boomRunId = '';
  try {
    await runAction({ key: '__probe_boom', rawParams: { docNo: 'DOC-2' }, apply: true, ctx });
  } catch (e) {
    boomCode = e instanceof ActionError ? e.code : String(e);
  }
  chk('apply 抛错 → ACTION_PRECONDITION_FAILED', boomCode === 'ACTION_PRECONDITION_FAILED', boomCode);
  const boomRow = db
    .prepare("SELECT * FROM business_action_runs WHERE action_key='__probe_boom'")
    .get() as { id: string; status: string; error: string } | undefined;
  boomRunId = boomRow?.id ?? '';
  chk('失败记录 status=failed', boomRow?.status === 'failed', String(boomRow?.status));
  chk('失败记录存了错误原因', boomRow?.error === '库存不足', String(boomRow?.error));

  // ---------- 清理 ----------
  const del = db
    .prepare("DELETE FROM business_action_runs WHERE action_key LIKE '__probe_%'")
    .run();
  const delAudit = db
    .prepare("DELETE FROM biz_audit_log WHERE object_type LIKE '__probe_%'")
    .run();
  console.log(`\n清理：runs ${del.changes} 行，audit ${delAudit.changes} 行`);
  const left = db
    .prepare("SELECT count(*) c FROM business_action_runs")
    .get() as { c: number };
  console.log(`business_action_runs 剩余 ${left.c} 行`);

  console.log(`\n通过 ${pass.length} / ${pass.length + fail.length}`);
  if (fail.length) {
    console.log('FAIL:');
    fail.forEach((f) => console.log('  - ' + f));
    process.exitCode = 1;
  }

}

await runWithTenant(DEFAULT_TENANT_ID, main);
