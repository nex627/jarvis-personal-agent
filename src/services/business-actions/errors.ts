// 受控业务动作的错误码（docs/201 §17.10）
//
// 统一形状：{ error, code, details? }。路由层 catch 到 ActionError 直接转响应，
// 其余异常一律 500 + ACTION_INTERNAL。
export type ActionErrorCode =
  | 'ACTION_PARAMS_INVALID'
  | 'ACTION_NOT_FOUND'
  | 'ACTION_TARGET_NOT_FOUND'
  | 'ACTION_IN_PROGRESS'
  | 'ACTION_PRECONDITION_FAILED'
  | 'ACTION_ROLLBACK_FAILED'
  | 'ACTION_INTERNAL';

const HTTP_STATUS: Record<ActionErrorCode, number> = {
  ACTION_PARAMS_INVALID: 400,
  ACTION_NOT_FOUND: 404,
  ACTION_TARGET_NOT_FOUND: 404,
  ACTION_IN_PROGRESS: 409,
  ACTION_PRECONDITION_FAILED: 422,
  ACTION_ROLLBACK_FAILED: 500,
  ACTION_INTERNAL: 500,
};

export class ActionError extends Error {
  readonly code: ActionErrorCode;
  readonly httpStatus: number;
  readonly details?: unknown;

  constructor(code: ActionErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
    this.httpStatus = HTTP_STATUS[code];
    this.details = details;
  }
}

/** 动作内部抛的任何错都收敛成 422（业务前置条件不成立），保留原始消息。
 *  动作作者不需要知道错误码，抛普通 Error 即可。 */
export function asActionError(err: unknown): ActionError {
  if (err instanceof ActionError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new ActionError('ACTION_PRECONDITION_FAILED', message);
}
