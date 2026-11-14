/**
 * 「当前我在哪个组织里」—— 前台唯一的一份状态。
 *
 * 组织像群组之后，一个人的会话不再属于某一个组织：他在 A 组是群主，
 * 在 B 组只是成员。前端必须明确「这一屏是站在哪个组里看的」，否则
 * /admin/v1 的 org 隔离就变成了「登录时那个组」，切组也就无从谈起。
 *
 * 这个值只影响**请求头**（X-Base-Org），权限仍由服务端按成员关系重算：
 * 改了 localStorage 也拿不到别的组的权限，最多是切不过去。
 */
const ACTIVE_ORG_KEY = 'sanshi.active.org';

export function getActiveOrg(): string {
  try {
    return localStorage.getItem(ACTIVE_ORG_KEY) || '';
  } catch {
    return '';
  }
}

export function setActiveOrg(orgId: string | null): void {
  try {
    if (orgId) localStorage.setItem(ACTIVE_ORG_KEY, orgId);
    else localStorage.removeItem(ACTIVE_ORG_KEY);
  } catch {
    /* 隐私模式下不可写：退回「不带头」，服务端用会话里的主组织 */
  }
}
