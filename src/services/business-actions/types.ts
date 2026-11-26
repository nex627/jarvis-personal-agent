// 受控业务动作的类型契约（docs/201 §17.4）
//
// 一个动作 = 四个钩子：params / plan / apply / rollback。
// 参数校验、幂等、审计、回滚端点由框架统一负责，动作只写业务。
import type { ZodType } from 'zod';
import type { AuthUser } from '../../types.js';

/** 风险分级决定「无人值守时谁来确认」（docs/201 §17.8）。
 *  low  → 无人值守直接执行，只留记录
 *  high → 转成 biz_todos 等人点确认，不自动执行 */
export type ActionRisk = 'low' | 'high';

/** 谁触发的。写进执行记录，也决定界面上的「触发」列。
 *  human = 人在页面/对话里提交
 *  cron  = 定时脚本轮询触发
 *  event = 业务事件（第一版由 cron 轮询模拟，见 §17.7） */
export type ActionTriggerKind = 'human' | 'cron' | 'event';

export interface ActionContext {
  /** 发起人。用于归属过滤与审计；cron 触发时是任务创建者。 */
  user: AuthUser;
  /** 本次调用的追踪 id，写进执行记录与审计。 */
  requestId: string;
  triggerKind: ActionTriggerKind;
}

/** 回滚方式。框架不解释它，只存下来给界面和文档看。
 *  snapshot = 执行前存业务对象快照，按快照精确恢复（入库）
 *  by-tag   = 执行时打标记，按标记反查要删什么（拆采购单） */
export interface ActionUndo {
  strategy: 'snapshot' | 'by-tag';
  token: string;
}

export interface ActionResult {
  /** 一句话结果，写审计与界面（"已入库 WH/IN/0012，5 行"） */
  summary: string;
  /** 业务凭证，键名由动作定义（picking_id / purchase_order_id…） */
  refs?: Record<string, string>;
  /** 无副作用或不可回滚的动作可以不返回 */
  undo?: ActionUndo;
  /** 发给调用方的原始结果（HTTP 响应里原样返回） */
  result?: unknown;
}

export interface ActionDef<P = unknown, Plan = unknown> {
  /** 唯一标识，同时是审计的 object_type 与 HTTP 路径段 */
  key: string;
  /** 人话名字，出现在运行记录与待办里 */
  title: string;
  risk: ActionRisk;
  /** zod schema；框架用它校验 body，不做二次判断 */
  params: ZodType<P>;
  /** 幂等键。必须来自「单据标识」，不能带时间戳——否则幂等表等于没有。
   *  缺省取 params.docNo。 */
  idempotencyKey?: (params: P) => string;
  /** 只读出方案。不得写业务库，不得写本地表。 */
  plan: (ctx: ActionContext, params: P) => Promise<Plan>;
  /** 执行副作用。幂等由框架保证，动作内不必再判重。 */
  apply: (ctx: ActionContext, plan: Plan) => Promise<ActionResult>;
  /** 回滚。策略由动作自己实现，框架只负责调用与留痕。 */
  rollback: (ctx: ActionContext, token: string) => Promise<void>;
}

/** 对外暴露的动作摘要（GET /api/business-actions 用） */
export interface ActionSummary {
  key: string;
  title: string;
  risk: ActionRisk;
  /** 幂等键字段名，提醒调用方「同一单据重复提交不会重复执行」 */
  idempotencyField: string;
}

export type ActionRunStatus = 'planned' | 'applied' | 'failed' | 'rolled_back';

export interface ActionRunRow {
  id: string;
  action_key: string;
  idempotency_key: string;
  status: ActionRunStatus;
  trigger_kind: ActionTriggerKind;
  params_json: string;
  plan_json: string | null;
  result_json: string | null;
  undo_token: string | null;
  undo_strategy: string | null;
  owner_user_id: string;
  actor_id: string;
  error: string | null;
  created_at: string;
  applied_at: string | null;
  rolled_back_at: string | null;
}
