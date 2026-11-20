/**
 * 统一错误口径（docs/weave/67 号 §七）
 *
 * 所有工厂端点错误响应只有一个形状：
 *   { error: { code, message, retryable, trace_id } }
 *
 * 铁律：
 *   1. code 机器读、message 人读（中文）、retryable 决定前端是否自动重试
 *   2. 绝不把 Odoo 原始异常透给前端（可能含库名/字段名/账号），完整内容只进服务端日志，带 trace_id 对照
 *   3. trace_id 在响应体、响应头、审计三处必须一致——否则出问题对不上账
 */
import { randomBytes } from 'node:crypto';

/** 错误码表：一次定死，新增码要同时更新 67 号文档与前端映射 */
export const CODES = {
  // 请求/参数
  BAD_ROW_REF: { retryable: false, message: '数据行标识不合法' },
  INVALID_VALUE: { retryable: false, message: '提交的值不合法' },
  NOTHING_TO_WRITE: { retryable: false, message: '没有可写入的字段' },
  BAD_REQUEST: { retryable: false, message: '请求格式不正确' },
  // 范围/权限
  ROW_OUT_OF_SCOPE: { retryable: false, message: '这条数据不在你的可见范围' },
  NO_ROLE: { retryable: false, message: '你在当前组织没有该应用的角色' },
  NO_CAP: { retryable: false, message: '你没有执行这个动作的权限' },
  POLICY_INVALID: { retryable: false, message: '应用权限策略配置有误' },
  SCOPE_UNSUPPORTED: { retryable: false, message: '应用未声明数据归属字段，无法按人过滤' },
  SCOPE_ESCALATION_DENIED: { retryable: false, message: '越权授予被拒绝' },
  // 组织隔离（73 号 §3.4）：这三种都不是"没数据"，是边界没配好，不能退化成空列表
  ORG_SCOPE_UNBOUND: { retryable: false, message: '这个组织还没有绑定业务系统公司，请联系平台运营' },
  ORG_SCOPE_STALE: { retryable: false, message: '绑定的业务系统公司已不存在，请联系平台运营核对' },
  ORG_SCOPE_UNSUPPORTED: { retryable: false, message: '应用未声明公司字段，无法做组织隔离' },
  FORBIDDEN: { retryable: false, message: '没有权限执行这个操作' },
  // 主体映射（66 号 §13）
  ODOO_UNBOUND: { retryable: false, message: '你的账号还没对上业务系统身份，请联系组织管理员补全邮箱' },
  ODOO_UID_TAKEN: { retryable: false, message: '该 Odoo 账号已被其他人绑定' },
  ODOO_USER_NOT_FOUND: { retryable: false, message: 'Odoo 里没有这个账号' },
  MAP_NOT_FOUND: { retryable: false, message: '这个成员还没有绑定 Odoo 账号' },
  APP_NOT_AVAILABLE: { retryable: false, message: '这个应用尚未上架或已下线' },
  // 并发/幂等
  STALE_ROW: { retryable: false, message: '这条数据已被他人修改，请刷新后重试' },
  IDEMPOTENCY_CONFLICT: { retryable: false, message: '同一个幂等键提交了不同内容' },
  CONFLICT: { retryable: false, message: '数据冲突' },
  REV_REQUIRED: { retryable: false, message: '缺少数据版本号 rev，请刷新后重试' },
  // 导出
  EXPORT_TOO_LARGE: { retryable: false, message: '导出行数超出上限，请加筛选条件后再导出' },
  // 限流
  RATE_LIMITED: { retryable: true, message: '操作太频繁，请稍后再试' },
  // 底座/厂商
  ODOO_DOWN: { retryable: true, message: '业务底座暂时不可用，请稍后重试' },
  ODOO_REJECTED: { retryable: false, message: '业务底座拒绝了这个修改' },
  CONNECTOR_DOWN: { retryable: true, message: '业务底座连接异常，已熔断，请稍后重试' },
  // 配置
  NO_RECIPE: { retryable: false, message: '找不到这个应用的配方' },
  NO_CONNECTOR: { retryable: false, message: '找不到这个应用的连接器映射' },
  R1_VIOLATION: { retryable: false, message: '配方违反 R1 纯净门禁' },
  MANIFEST_MISMATCH: { retryable: false, message: '应用声明与配方/映射不一致' },
  INTERNAL: { retryable: true, message: '服务内部错误' },
};

/** 生成 trace id：tr_ + 12 hex（够短能贴进日志，够长不撞） */
export function traceId() {
  return 'tr_' + randomBytes(6).toString('hex');
}

/**
 * 构造错误 envelope。
 * @param {string} code  CODES 里的键
 * @param {object} [opt] { message?, retryable?, traceId?, extra? }
 */
export function fail(code, opt = {}) {
  const spec = CODES[code] || { retryable: false, message: '未知错误' };
  const body = {
    code,
    message: opt.message || spec.message,
    retryable: opt.retryable != null ? opt.retryable : spec.retryable,
    trace_id: opt.traceId || traceId(),
  };
  if (opt.extra && typeof opt.extra === 'object') Object.assign(body, opt.extra);
  return { error: body };
}

/** 判断一个返回值是不是错误 envelope */
export function isError(obj) {
  return !!(obj && typeof obj === 'object' && obj.error && obj.error.code);
}

/** 取错误码（审计/日志用） */
export function codeOf(obj) {
  return isError(obj) ? obj.error.code : null;
}

/**
 * 把内部异常收敛成 envelope，同时把完整信息打到服务端日志。
 * 前端只会看到 message，看不到 Odoo 的堆栈、库名、账号。
 */
export function fromException(e, opt = {}) {
  const tid = opt.traceId || traceId();
  const raw = e instanceof Error ? (e.stack || e.message) : String(e);
  console.error(`[factory] trace=${tid} ${opt.where || 'unknown'}: ${raw}`);
  return fail(opt.code || 'INTERNAL', { traceId: tid, message: opt.message });
}

/** HTTP 状态码映射：错误码 → 状态码（路由层直接用，不在每个分支里写魔法数字） */
export const HTTP_STATUS = {
  BAD_ROW_REF: 400,
  INVALID_VALUE: 400,
  NOTHING_TO_WRITE: 400,
  BAD_REQUEST: 400,
  ROW_OUT_OF_SCOPE: 403,
  NO_ROLE: 403,
  NO_CAP: 403,
  POLICY_INVALID: 500,
  SCOPE_UNSUPPORTED: 500,
  SCOPE_ESCALATION_DENIED: 403,
  ORG_SCOPE_UNBOUND: 409,
  ORG_SCOPE_STALE: 409,
  ORG_SCOPE_UNSUPPORTED: 500,
  FORBIDDEN: 403,
  ODOO_UNBOUND: 409,
  ODOO_UID_TAKEN: 409,
  ODOO_USER_NOT_FOUND: 404,
  MAP_NOT_FOUND: 404,
  APP_NOT_AVAILABLE: 404,
  NO_RECIPE: 404,
  NO_CONNECTOR: 500,
  R1_VIOLATION: 500,
  MANIFEST_MISMATCH: 500,
  STALE_ROW: 409,
  IDEMPOTENCY_CONFLICT: 409,
  CONFLICT: 409,
  REV_REQUIRED: 400,
  EXPORT_TOO_LARGE: 400,
  RATE_LIMITED: 429,
  ODOO_DOWN: 502,
  CONNECTOR_DOWN: 503,
  ODOO_REJECTED: 422,
  INTERNAL: 500,
};

export function statusOf(code) {
  return HTTP_STATUS[code] || 400;
}
