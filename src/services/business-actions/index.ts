// 受控业务动作：统一执行体，分开触发（docs/201 §17）
//
// 外部只用这三样：
//   defineAction()   登记动作（模块加载时执行）
//   runAction()      出方案 / 执行（HTTP、cron 脚本、事件轮询都调它）
//   rollbackAction() 回滚
export { defineAction, getAction, listActions } from './registry.js';
export {
  runAction,
  rollbackAction,
  listActionRuns,
  getActionRun,
} from './runner.js';
export { ActionError, asActionError } from './errors.js';
export type {
  ActionContext,
  ActionDef,
  ActionResult,
  ActionRisk,
  ActionRunRow,
  ActionRunStatus,
  ActionSummary,
  ActionTriggerKind,
  ActionUndo,
} from './types.js';
