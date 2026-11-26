// 受控业务动作的 HTTP 适配器（docs/201 §17.4）
//
// 这一层只做三件事：鉴权、把 body 拆成 params / apply / force、把 ActionError 转响应。
// 业务逻辑全在 services/business-actions 里，cron 脚本与事件轮询复用同一个 runAction()。
import { Hono } from 'hono';

import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import type { Variables } from '../web-context.js';
import {
  ActionError,
  getAction,
  getActionRun,
  listActionRuns,
  listActions,
  rollbackAction,
  runAction,
  type ActionContext,
  type ActionTriggerKind,
} from '../services/business-actions/index.js';

const actions = new Hono<{ Variables: Variables }>();
actions.use('*', authMiddleware);

function ctxOf(user: AuthUser, triggerKind: ActionTriggerKind): ActionContext {
  return {
    user,
    requestId: crypto.randomUUID(),
    triggerKind,
  };
}

function errorResponse(c: any, err: unknown) {
  if (err instanceof ActionError) {
    return c.json(
      { error: err.message, code: err.code, details: err.details },
      err.httpStatus as 400,
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return c.json({ error: message, code: 'ACTION_INTERNAL' }, 500);
}

/** 动作清单：系统里有哪些口子能改业务数据（§17.7 那张表的运行时版本）。 */
actions.get('/business-actions', (c) => {
  return c.json({ actions: listActions() });
});

/** 执行记录列表。前端「运行记录」页签把它与 task_runs 合并（§17.15）。 */
actions.get('/business-actions/runs', (c) => {
  const user = c.get('user') as AuthUser;
  const rows = listActionRuns({
    ownerUserId: user.id,
    isAdmin: user.role === 'admin',
    status: c.req.query('status') || undefined,
    limit: Number(c.req.query('limit') ?? 100),
  });
  return c.json({
    runs: rows.map((row) => ({
      id: row.id,
      action_key: row.action_key,
      action_title: getAction(row.action_key)?.title ?? row.action_key,
      status: row.status,
      trigger_kind: row.trigger_kind,
      idempotency_key: row.idempotency_key,
      summary: row.result_json
        ? (JSON.parse(row.result_json) as { summary?: string }).summary ?? null
        : null,
      error: row.error,
      created_at: row.created_at,
      applied_at: row.applied_at,
    })),
  });
});

/** 单条执行记录详情（含 plan 与审计轨迹）。 */
actions.get('/business-actions/runs/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getActionRun({
    ownerUserId: user.id,
    isAdmin: user.role === 'admin',
    id: c.req.param('id'),
  });
  if (!row) {
    return c.json(
      { error: '执行记录不存在', code: 'ACTION_TARGET_NOT_FOUND' },
      404,
    );
  }
  return c.json({
    run: {
      ...row,
      action_title: getAction(row.action_key)?.title ?? row.action_key,
      params: safeJson(row.params_json),
      plan: safeJson(row.plan_json),
      result: safeJson(row.result_json),
    },
  });
});

/** 出方案 or 执行。body 里的 apply / force 是保留字，其余字段全是动作参数。 */
actions.post('/business-actions/:key', async (c) => {
  const user = c.get('user') as AuthUser;
  const key = c.req.param('key');
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const { apply, force, trigger_kind: triggerKindRaw, ...params } = body;

  const triggerKind: ActionTriggerKind =
    triggerKindRaw === 'cron' || triggerKindRaw === 'event'
      ? (triggerKindRaw as ActionTriggerKind)
      : 'human';

  try {
    const outcome = await runAction({
      key,
      rawParams: params,
      apply: apply === true,
      force: force === true,
      ctx: ctxOf(user, triggerKind),
    });

    // 命中幂等：200 + reused 标记，不算错误（§17.10 的 ACTION_ALREADY_APPLIED）
    if (outcome.status === 'already_applied') {
      return c.json({
        runId: outcome.runId,
        status: outcome.status,
        reused: true,
        result: outcome.result,
      });
    }
    return c.json({
      runId: outcome.runId,
      status: outcome.status,
      idempotencyKey: outcome.idempotencyKey,
      ...(outcome.status === 'planned'
        ? { plan: outcome.plan }
        : { plan: outcome.plan, result: outcome.result }),
    });
  } catch (err) {
    return errorResponse(c, err);
  }
});

/** 回滚。token 可以是 undo_token，也可以直接给 runId。 */
actions.post('/business-actions/:key/rollback', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const token = String(body.token ?? body.runId ?? '').trim();
  if (!token) {
    return c.json(
      { error: '缺少 token（undo_token 或 runId）', code: 'ACTION_PARAMS_INVALID' },
      400,
    );
  }
  try {
    const result = await rollbackAction({
      key: c.req.param('key'),
      token,
      ctx: ctxOf(user, 'human'),
    });
    return c.json(result);
  } catch (err) {
    return errorResponse(c, err);
  }
});

function safeJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default actions;
