/**
 * 验收脚本共用：给测试账号一把"能看全量"的角色（W3 权限落地后，读路径也要角色了）。
 *
 * 为什么需要：`GET /factory/data/:appKey` 在 W3 之后要 `NO_ROLE` 失败关闭，
 * 旧脚本假设"登录即可读"，加鉴权后必然全红。与其在 5 个脚本里各写一遍，
 * 不如集中一处 —— 而且这条路径本身就值得覆盖：授予 + override + 生效。
 *
 * 用的是 `owner`（scope=all）+ 显式 override（R-P3），等价于"负责人且组织管理员批了"。
 * 副作用只在副本库（各脚本都是复制库后演练），不碰真库。
 */
export async function bootstrapPerm(base, cookie, { orgId = 'sszz', userId = 'u_admin', apps = ['crm', 'sale'] } = {}) {
  const headers = { 'Content-Type': 'application/json', cookie };
  const out = [];
  for (const appKey of apps) {
    const g = await fetch(base + '/base-sdk/v1/app/perm/grant', {
      method: 'POST', headers,
      body: JSON.stringify({ org_id: orgId, app_key: appKey, user_id: userId, role_keys: ['owner'], teams: [] }),
    });
    const o = await fetch(base + '/base-sdk/v1/app/perm/override', {
      method: 'POST', headers,
      body: JSON.stringify({
        org_id: orgId, app_key: appKey, user_id: userId,
        granted: true, reason: '验收脚本需要全量数据（副本演练）',
      }),
    });
    out.push({ appKey, grant: g.status, override: o.status, ok: g.ok && o.ok });
  }
  return out;
}
