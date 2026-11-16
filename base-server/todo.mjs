/**
 * 待办口径唯一来源 —— docs/weave/41 §2.2 / §2.3
 *
 * 这是**纯函数**：只返回 SQL 片段与参数，不连库、不查数据、不返回待办。
 * 41 §2.1 列出的四处口径（todosFor / statsFor / /tasks/mine / 前端 all 视角）
 * 都要改调它，否则「嵌进来的待办」和「工作台里的待办」会再次漂移。
 *
 * 三条硬规矩（写在这里，防止以后被改坏）：
 *   1. `avatar_id IS NOT NULL` 守卫不能删 —— 它是 mine / unit 共同的安全形状。
 *   2. `mine` 的分身 id 由**调用方**传当前平台的那个（会话里的 user.avatar_id），
 *      纯函数里不再查 `accounts`。17:06 复核发现 todosFor 原来的
 *      `SELECT avatar_resource_id FROM accounts WHERE user_id = ?` 不带 tenant，
 *      现网 3 人跨 2 平台会拿到任意一行分身（见 41 §2.1 订正）。
 *   3. `unit` 是「单元成员的活」，**绝不给 tasks 加 unit_id**（41 §2.3）。
 *      范围通过 unit_members 现算，人换部门时历史待办不跟着跑。
 *
 * 本文件不接线：接线与 m9 apply 同批（45 §三），避免半成品跑在旧库上。
 */

export const TODO_SCOPES = ['mine', 'unit', 'all'];

function bad(msg) {
  const e = new Error(msg);
  e.code = 'bad_request'; // 41 §四 错误码表，复用不新增
  throw e;
}

/**
 * 生成「单元成员集」的 unit_id 条件。不含 org_id 过滤，由各子查询自己带。
 * includeDescendants 用物化路径前缀（41 §一.1 的 path），不用递归 CTE。
 */
function unitMatch(alias, orgId, opts) {
  const { unitId, includeDescendants, unitPath } = opts;
  if (!unitId) bad('unit scope 需要 unit_id');
  if (!includeDescendants) {
    return { sql: `${alias}.unit_id = ?`, params: [unitId] };
  }
  if (!unitPath) bad('include_descendants=1 需要 unit_path');
  return {
    sql: `${alias}.unit_id IN (
           SELECT u.id FROM org_units u
            WHERE u.org_id = ? AND u.path LIKE ?)`,
    params: [orgId, `${unitPath}%`],
  };
}

/**
 * @param {string} orgId 平台边界 = tenants.name
 * @param {'mine'|'unit'|'all'} scope
 * @param {{userId?:string, avatarId?:string|null, unitId?:string,
 *          unitPath?:string, includeDescendants?:boolean}} opts
 * @returns {{ scope:string, where:string, params:Array }}
 */
export function scopeOf(orgId, scope, opts = {}) {
  if (!orgId) bad('scopeOf 需要 org_id');
  if (!TODO_SCOPES.includes(scope)) bad(`未知 scope: ${scope}`);

  if (scope === 'all') {
    // 只允许后端在 lead / 域主已鉴权后做平台级汇总，不开放给成员端点。
    // 41 §2.4：root 单元视图不认 membership，否则人人都能看全平台。
    return { scope, where: 'org_id = ?', params: [orgId] };
  }

  if (scope === 'mine') {
    if (!opts.userId) bad('mine scope 需要 user_id');
    return {
      scope,
      where: 'org_id = ? AND (assignee = ? OR (avatar_id IS NOT NULL AND avatar_id = ?))',
      params: [orgId, opts.userId, opts.avatarId ?? null],
    };
  }

  // ── scope = 'unit' ────────────────────────────────────────────────────
  // 成员集 = unit_members；这些人的分身 = accounts.avatar_resource_id，
  // JOIN 必须带 `um2.org_id = a.tenant`，否则一人多平台会把别的平台分身算进来。
  const m1 = unitMatch('um', orgId, opts);
  const m2 = unitMatch('um2', orgId, opts);

  const memberSql = `SELECT um.user_id
                       FROM unit_members um
                      WHERE um.org_id = ? AND ${m1.sql}`;
  const avatarSql = `SELECT a.avatar_resource_id
                       FROM accounts a
                       JOIN unit_members um2
                         ON um2.user_id = a.user_id AND um2.org_id = a.tenant
                      WHERE a.tenant = ? AND ${m2.sql}
                        AND a.avatar_resource_id IS NOT NULL`;

  return {
    scope,
    where: `org_id = ? AND (
              assignee IN (${memberSql})
              OR (avatar_id IS NOT NULL AND avatar_id IN (${avatarSql}))
            )`,
    params: [orgId, orgId, ...m1.params, orgId, ...m2.params],
  };
}
