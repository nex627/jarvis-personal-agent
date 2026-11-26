// 动作执行器（docs/201 §17.4 / §17.5）
//
// 框架负责四件事，动作只管业务：
//   1. apply=false 只跑 plan，不落副作用
//   2. 幂等：同一 action_key + idempotency_key 只执行一次（UNIQUE 约束）
//   3. 审计：apply / apply 失败 / rollback 各一条 biz_audit_log
//   4. 执行记录：每次 plan/apply 都写 business_action_runs，供「运行记录」查看
//
// ⚠️ preview 不写审计（见 §17.14 的说明）：每次打开发货页都会 preview，
// 写审计只会把 biz_audit_log 变成噪音池。preview 的痕迹留在
// business_action_runs.plan_json 里，一样可追溯。
import { randomUUID } from 'node:crypto';

import { getDb } from '../../db.js';
import { writeAudit } from '../business/shared.js';
import { ActionError, asActionError } from './errors.js';
import { getAction } from './registry.js';
import type {
  ActionContext,
  ActionRunRow,
  ActionRunStatus,
  ActionResult,
} from './types.js';

/** 进程内互斥：同一个 key + 幂等键在跑时，第二个请求直接 409。
 *  只覆盖单进程（当前只有一个 engine 实例）；将来多实例要靠 DB 状态机。 */
const inFlight = new Set<string>();

export interface RunActionInput {
  key: string;
  /** 原始请求体；由动作自己的 zod schema 校验 */
  rawParams: unknown;
  apply: boolean;
  /** 显式重跑：绕过幂等返回，并记一行新的执行记录（不覆盖旧的） */
  force?: boolean;
  ctx: ActionContext;
}

export interface RunActionOutcome {
  runId: string;
  actionKey: string;
  idempotencyKey: string;
  /** planned=只出了方案；applied=已执行；already_applied=命中幂等，未重复执行 */
  status: 'planned' | 'applied' | 'already_applied';
  plan?: unknown;
  result?: ActionResult;
  title: string;
  risk: string;
}

function findRun(actionKey: string, idempotencyKey: string): ActionRunRow | null {
  const row = getDb()
    .prepare(
      'SELECT * FROM business_action_runs WHERE action_key = ? AND idempotency_key = ?',
    )
    .get(actionKey, idempotencyKey) as ActionRunRow | undefined;
  return row ?? null;
}

function insertRun(row: {
  id: string;
  actionKey: string;
  idempotencyKey: string;
  status: ActionRunStatus;
  triggerKind: string;
  paramsJson: string;
  planJson: string | null;
  ownerUserId: string;
  actorId: string;
}): void {
  getDb()
    .prepare(
      `INSERT INTO business_action_runs (
        id, action_key, idempotency_key, status, trigger_kind, params_json,
        plan_json, owner_user_id, actor_id, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      row.id,
      row.actionKey,
      row.idempotencyKey,
      row.status,
      row.triggerKind,
      row.paramsJson,
      row.planJson,
      row.ownerUserId,
      row.actorId,
      new Date().toISOString(),
    );
}

function patchRun(
  id: string,
  fields: {
    status?: ActionRunStatus;
    planJson?: string;
    resultJson?: string;
    undoToken?: string;
    undoStrategy?: string;
    error?: string | null;
    appliedAt?: string;
    rolledBackAt?: string;
  },
): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (col: string, value: unknown) => {
    sets.push(`${col} = ?`);
    values.push(value);
  };
  if (fields.status !== undefined) push('status', fields.status);
  if (fields.planJson !== undefined) push('plan_json', fields.planJson);
  if (fields.resultJson !== undefined) push('result_json', fields.resultJson);
  if (fields.undoToken !== undefined) push('undo_token', fields.undoToken);
  if (fields.undoStrategy !== undefined) push('undo_strategy', fields.undoStrategy);
  if (fields.error !== undefined) push('error', fields.error);
  if (fields.appliedAt !== undefined) push('applied_at', fields.appliedAt);
  if (fields.rolledBackAt !== undefined) push('rolled_back_at', fields.rolledBackAt);
  if (!sets.length) return;
  values.push(id);
  getDb()
    .prepare(`UPDATE business_action_runs SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values);
}

/** 幂等键：动作自定义优先，缺省取 docNo（§17.13 的代价值）。
 *  取不到就报 400——宁可拒绝，也不要让它退化成"每次都是新记录"。 */
function resolveIdempotencyKey(
  def: { idempotencyKey?: (params: never) => string },
  params: Record<string, unknown>,
): string {
  const custom = def.idempotencyKey?.(params as never);
  const key = String(custom ?? params.docNo ?? '').trim();
  if (!key) {
    throw new ActionError(
      'ACTION_PARAMS_INVALID',
      '缺少幂等键：请提供 docNo，或为该动作定义 idempotencyKey',
    );
  }
  return key;
}

export async function runAction(input: RunActionInput): Promise<RunActionOutcome> {
  const def = getAction(input.key);
  if (!def) {
    throw new ActionError('ACTION_NOT_FOUND', `动作「${input.key}」不存在`);
  }

  const parsed = def.params.safeParse(input.rawParams);
  if (!parsed.success) {
    throw new ActionError(
      'ACTION_PARAMS_INVALID',
      '参数不合法',
      parsed.error.format(),
    );
  }
  const params = parsed.data as Record<string, unknown>;
  const idempotencyKey = resolveIdempotencyKey(def, params);

  // ---- 只出方案：不占锁、不写副作用，可反复调用 ----
  if (!input.apply) {
    const plan = await def.plan(input.ctx, params as never);
    const planJson = JSON.stringify(plan);
    const existing = findRun(def.key, idempotencyKey);
    const runId = existing?.id ?? randomUUID();
    if (existing?.status === 'applied') {
      // 已经执行过：只更新 plan 快照，不改状态
      patchRun(runId, { planJson });
    } else if (existing) {
      patchRun(runId, { status: 'planned', planJson, error: null });
    } else {
      insertRun({
        id: runId,
        actionKey: def.key,
        idempotencyKey,
        status: 'planned',
        triggerKind: input.ctx.triggerKind,
        paramsJson: JSON.stringify(params),
        planJson,
        ownerUserId: input.ctx.user.id,
        actorId: input.ctx.user.id,
      });
    }
    return {
      runId,
      actionKey: def.key,
      idempotencyKey,
      status: 'planned',
      plan,
      title: def.title,
      risk: def.risk,
    };
  }

  // ---- 执行 ----
  const lockKey = `${def.key}::${idempotencyKey}`;
  if (inFlight.has(lockKey)) {
    throw new ActionError(
      'ACTION_IN_PROGRESS',
      '同一单据的这次操作正在执行，请稍候',
    );
  }
  inFlight.add(lockKey);
  try {
    const existing = findRun(def.key, idempotencyKey);
    if (existing?.status === 'applied' && !input.force) {
      return {
        runId: existing.id,
        actionKey: def.key,
        idempotencyKey,
        status: 'already_applied',
        result: existing.result_json
          ? (JSON.parse(existing.result_json) as ActionResult)
          : undefined,
        title: def.title,
        risk: def.risk,
      };
    }

    const plan = await def.plan(input.ctx, params as never);
    const planJson = JSON.stringify(plan);

    // force 重跑另起一行，保留上一次的结果（否则审计里看不出跑过两次）
    const runId = input.force || !existing ? randomUUID() : existing.id;
    const idempotencyForRow = input.force
      ? `${idempotencyKey}#force-${Date.now()}`
      : idempotencyKey;
    const isNewRow = !existing || input.force;

    if (isNewRow) {
      insertRun({
        id: runId,
        actionKey: def.key,
        idempotencyKey: idempotencyForRow,
        status: 'planned',
        triggerKind: input.ctx.triggerKind,
        paramsJson: JSON.stringify(params),
        planJson,
        ownerUserId: input.ctx.user.id,
        actorId: input.ctx.user.id,
      });
    } else {
      patchRun(runId, { status: 'planned', planJson, error: null });
    }

    let result: ActionResult;
    try {
      result = await def.apply(input.ctx, plan as never);
    } catch (err) {
      const actionError = asActionError(err);
      patchRun(runId, { status: 'failed', error: actionError.message });
      writeAudit({
        ownerUserId: input.ctx.user.id,
        actorId: input.ctx.user.id,
        objectType: def.key,
        objectId: runId,
        action: 'action.apply_failed',
        afterSummary: actionError.message,
      });
      throw actionError;
    }

    patchRun(runId, {
      status: 'applied',
      resultJson: JSON.stringify(result),
      undoToken: result.undo?.token,
      undoStrategy: result.undo?.strategy,
      appliedAt: new Date().toISOString(),
      error: null,
    });
    writeAudit({
      ownerUserId: input.ctx.user.id,
      actorId: input.ctx.user.id,
      objectType: def.key,
      objectId: runId,
      action: 'action.applied',
      afterSummary: result.summary,
    });

    return {
      runId,
      actionKey: def.key,
      idempotencyKey: idempotencyForRow,
      status: 'applied',
      plan,
      result,
      title: def.title,
      risk: def.risk,
    };
  } finally {
    inFlight.delete(lockKey);
  }
}

export interface RollbackInput {
  key: string;
  /** undo.token，或直接给 runId */
  token: string;
  ctx: ActionContext;
}

export async function rollbackAction(input: RollbackInput): Promise<{
  runId: string;
  token: string;
  summary: string;
}> {
  const def = getAction(input.key);
  if (!def) {
    throw new ActionError('ACTION_NOT_FOUND', `动作「${input.key}」不存在`);
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM business_action_runs
        WHERE action_key = ? AND (id = ? OR undo_token = ?)
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(def.key, input.token, input.token) as ActionRunRow | undefined;

  if (!row) {
    throw new ActionError(
      'ACTION_TARGET_NOT_FOUND',
      `找不到可回滚的执行记录：${input.token}`,
    );
  }
  if (row.status !== 'applied') {
    throw new ActionError(
      'ACTION_PRECONDITION_FAILED',
      `该记录状态为「${row.status}」，不能回滚`,
    );
  }
  const token = row.undo_token ?? row.id;

  try {
    await def.rollback(input.ctx, token);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeAudit({
      ownerUserId: input.ctx.user.id,
      actorId: input.ctx.user.id,
      objectType: def.key,
      objectId: row.id,
      action: 'action.rollback_failed',
      afterSummary: message,
    });
    throw new ActionError('ACTION_ROLLBACK_FAILED', `回滚失败：${message}`);
  }

  patchRun(row.id, {
    status: 'rolled_back',
    rolledBackAt: new Date().toISOString(),
  });
  writeAudit({
    ownerUserId: input.ctx.user.id,
    actorId: input.ctx.user.id,
    objectType: def.key,
    objectId: row.id,
    action: 'action.rolled_back',
    afterSummary: `token=${token}`,
  });

  return { runId: row.id, token, summary: '已回滚' };
}

/** 执行记录查询（供「运行记录」页签合并展示，§17.15） */
export function listActionRuns(input: {
  ownerUserId: string;
  isAdmin: boolean;
  status?: string;
  limit?: number;
}): ActionRunRow[] {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const conds: string[] = [];
  const params: unknown[] = [];
  if (!input.isAdmin) {
    conds.push('owner_user_id = ?');
    params.push(input.ownerUserId);
  }
  if (input.status) {
    conds.push('status = ?');
    params.push(input.status);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  return getDb()
    .prepare(
      `SELECT * FROM business_action_runs ${where} ORDER BY created_at DESC LIMIT ?`,
    )
    .all(...params, limit) as ActionRunRow[];
}

export function getActionRun(input: {
  ownerUserId: string;
  isAdmin: boolean;
  id: string;
}): ActionRunRow | null {
  const row = getDb()
    .prepare('SELECT * FROM business_action_runs WHERE id = ?')
    .get(input.id) as ActionRunRow | undefined;
  if (!row) return null;
  if (!input.isAdmin && row.owner_user_id !== input.ownerUserId) return null;
  return row;
}
