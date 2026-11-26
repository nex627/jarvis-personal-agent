/**
 * 验收：team-directory 下发承接场景字段（docs/185 实施）。
 * 前置：127.0.0.1:8787 引擎已用本次源码重建（否则还是旧镜像，字段缺失）。
 * 只用原生 fetch，不依赖 playwright 浏览器。
 */
const LIVE = 'http://127.0.0.1:8787';
const USER = { username: 'niuguangzu', password: 'Sanshi@2026' };

let pass = 0;
let fail = 0;
function check(cond, label) {
  if (cond) {
    pass += 1;
    console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${label}`);
  }
}

try {
  const loginResp = await fetch(`${LIVE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(USER),
  });
  check(loginResp.status === 200, `登录 200（实际 ${loginResp.status}）`);
  if (loginResp.status !== 200) throw new Error('login failed');

  // 从登录响应里取 token（兼容 cookie / body token 两种）
  const loginBody = await loginResp.json().catch(() => ({}));
  const token = loginBody.token ?? loginBody.access_token;
  const cookie = loginResp.headers.get('set-cookie');
  const headers = {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(cookie ? { cookie: cookie.split(';')[0] } : {}),
  };

  const resp = await fetch(`${LIVE}/api/bot-groups/team-directory`, { headers });
  check(resp.status === 200, `team-directory 200（实际 ${resp.status}）`);
  const body = await resp.json();
  const roster = body.all ?? [];
  const all = [...roster, ...(body.selfBuilt ?? [])]; // 含自建智能体

  check(roster.length === 38, `编制条目 ${roster.length} 条（=38）`);
  const withField = all.filter((e) => Array.isArray(e.capability_refs));
  check(withField.length === all.length, `全部条目都有 capability_refs 字段（${withField.length}/${all.length}）`);
  const withScene = roster.filter((e) => (e.capability_refs ?? []).length > 0);
  const without = roster.filter((e) => (e.capability_refs ?? []).length === 0);
  check(withScene.length === 29, `29 个承接角色非空（实际 ${withScene.length}）`);
  check(without.length === 9, `9 个待排查角色为空（实际 ${without.length}）`);
  const selfBuiltEmpty = (body.selfBuilt ?? []).every((e) => (e.capability_refs ?? []).length === 0);
  check(selfBuiltEmpty, '自建智能体不在 45 项编排内，场景为空');

  const sourcing = all.find((e) => e.role_id === 'staff-sourcing');
  check(Boolean(sourcing?.capability_refs?.includes('T4-04')), 'staff-sourcing 承接 T4-04');
  check((sourcing?.tool_summary ?? '').includes('purchase-split'), 'staff-sourcing 工具摘要含 purchase-split');

  const dev = all.find((e) => e.role_id === 'staff-dev');
  check(Boolean(dev?.capability_refs?.includes('T6-01')), 'staff-dev 承接 T6-01');

  const ads = all.find((e) => e.role_id === 'staff-google-ads');
  check(ads && (ads.capability_refs ?? []).length === 0, 'staff-google-ads 待排查、未编造场景');

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exitCode = fail > 0 ? 1 : 0;
} catch (err) {
  console.error('验收脚本异常：', err.message);
  process.exitCode = 1;
}
