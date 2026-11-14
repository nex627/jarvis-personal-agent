/**
 * 本地 DEV 端到端冒烟：自己起服务 → 跑完整链路 → 关掉服务。
 *
 *   node scripts/smoke-test.mjs
 *
 * 覆盖：管理平台三件注册（组织 / 账号 / 智能体）、分权、调用记账、幂等、
 *       冲正、任务人工节点、组织隔离、以及验收清单第四条「底座挂了页面照常开」。
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 动态取一个空闲端口，避免和本机其它服务相撞 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const p = probe.address().port;
      probe.close(() => resolve(p));
    });
  });
}
const PORT = Number(process.env.SMOKE_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}`;
const results = [];
const runTag = Date.now().toString(36);   // 让整套冒烟可重复跑，不撞幂等键
let cookie = '';

function check(name, cond, detail) {
  results.push([cond ? 'PASS' : 'FAIL', name, cond ? '' : (detail || '')]);
}
async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/dev/whoami');
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}
async function call(method, pathname, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie && !opts.noCookie) headers.Cookie = cookie;
  const res = await fetch(BASE + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data, text };
}
const get = (p, o) => call('GET', p, undefined, o);
const post = (p, b, o) => call('POST', p, b || {}, o);
const patch = (p, b, o) => call('PATCH', p, b || {}, o);

// 冒烟永远跑 mock：连 secrets 文件都不加载，并移除真实 key，防止测试误烧上游额度
const childEnv = { ...process.env, PORT: String(PORT), MOCK_MODE: 'normal',
                   MODEL_PROVIDER: 'mock', SECRETS_FILE: 'off' };
delete childEnv.DEEPSEEK_API_KEY;
delete childEnv.DEEPSEEK_BASE_URL;
delete childEnv.DEEPSEEK_MODEL;

const server = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root,
  env: childEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

try {
  if (!await waitUp()) throw new Error('服务未起来：\n' + serverLog);

  // ---- 静态与 SDK ----
  const home = await get('/');
  check('管理平台静态页能打开且带 DEV 标识', home.status === 200 && home.text.includes('DEV'), home.status);
  const sdk = await get('/base-sdk/v1/base.js');
  check('底座提供 BaseSDK v1', sdk.status === 200 && sdk.text.includes('BaseSDK'), sdk.status);
  const who = await get('/dev/whoami');
  check('冒烟强制 mock 模型出口，不触碰真实 key',
    who.data.model?.provider === 'mock' && who.data.model?.key_hint === null,
    JSON.stringify(who.data.model));

  // ---- 登录与身份 ----
  const login = await post('/dev/login', { org_id: 'sanshi', username: 'dev_admin' });
  check('登录成功并下发会话', login.data.ok === true && !!cookie, JSON.stringify(login.data));
  const me = await get('/base-sdk/v1/me');
  check('me() 返回 user / org / credits / avatar_id',
    !!(me.data.user && me.data.org && me.data.credits && me.data.avatar_id), JSON.stringify(me.data));

  // ---- 注册公司 ----
  const orgId = 'smoke' + Date.now().toString(36).slice(-5);
  const newOrg = await post('/admin/v1/orgs', { org_id: orgId, display_name: '冒烟测试公司' });
  check('注册组织成功，并自动带超管账号', newOrg.data.ok === true && !!newOrg.data.admin_user_id,
    JSON.stringify(newOrg.data));
  const orgs = await get('/admin/v1/orgs');
  check('组织列表能看到新组织（平级，不嵌套）',
    (orgs.data.items || []).some((o) => o.org_id === orgId));

  // ---- 注册账号 + 分权 + 自动分身 ----
  const newUser = 'smoke_' + Date.now().toString(36).slice(-5);
  const acc = await post('/admin/v1/accounts', { org_id: 'sanshi', username: newUser, role: 'member' });
  check('注册账号成功且自动分配分身', acc.data.ok === true && !!acc.data.avatar_id, JSON.stringify(acc.data));
  const changed = await patch('/admin/v1/accounts/' + acc.data.user_id, { role: 'viewer' });
  check('分权（改角色）生效', changed.data.ok === true && changed.data.account?.role === 'viewer',
    JSON.stringify(changed.data));
  const accounts = await get('/admin/v1/accounts');
  check('账号列表含新账号且带分身 ID',
    (accounts.data.items || []).some((a) => a.username === newUser && a.avatar_resource_id));

  // ---- 注册智能体 ----
  const reg = await post('/base-sdk/v1/register', {
    type: 'agent', name: '冒烟智能体', product_id: 'prod_odoo',
    summary: '端到端验证用', visibility: 'org', price: 1, endpoint: 'mock://local',
  });
  check('注册智能体成功（未改底座代码）', reg.data.ok === true && !!reg.data.id, JSON.stringify(reg.data));
  const agentId = reg.data.id;
  const visible = await get('/base-sdk/v1/resources?type=agent');
  check('智能体出现在目录里', (visible.data.items || []).some((a) => a.id === agentId));

  // ---- 调用 + 记账 ----
  const before = (await get('/base-sdk/v1/me')).data.credits.balance;
  const refId = 'smoke-ref-' + runTag;
  const invoked = await post('/base-sdk/v1/agent/' + agentId, { input: { action: 'confirm' }, ref_id: refId });
  check('调用智能体返回结构化 JSON（非自然语言）',
    invoked.data.ok === true && typeof invoked.data.output === 'object' && !!(invoked.data.output.status));
  check('返回模型出口与 token 用量字段（只加字段，不改旧语义）',
    invoked.data.output?.provider === 'mock' && !!invoked.data.output?.model &&
    !!invoked.data.output?.tokens && Number.isFinite(invoked.data.usage?.tokens),
    JSON.stringify(invoked.data.output));
  const after = (await get('/base-sdk/v1/me')).data.credits.balance;
  check('余额按单价减少', after === before - 1, `${before} → ${after}`);
  const ledger = await get('/admin/v1/ledger');
  const row = (ledger.data.items || []).find((l) => l.ref_id === refId);
  check('流水含 charged_to / consumed_by / root_ref_id',
    !!row && row.charged_to === 'u_dev_admin' && row.consumed_by === agentId && !!row.root_ref_id,
    JSON.stringify(row));
  const mc = await get('/admin/v1/model-calls');
  check('M1 计量明细落库（同一 ref_id，status=mock）',
    (mc.data.items || []).some((x) => x.ref_id === refId && x.status === 'mock' && x.total_tokens === 0),
    JSON.stringify(mc.data.items?.[0]));

  // ---- 计费适配层（M3）：从 model_calls 派生 token 成本，不改账本 ----
  const bill = await get('/admin/v1/billing/report');
  const rep = bill.data.report || {};
  check('计费派生报告返回 ok 且含计量/计费对账',
    bill.data.ok === true && rep.summary &&
    Number.isFinite(rep.summary.metering_charge_points) &&
    Number.isFinite(rep.summary.token_estimated_credits),
    JSON.stringify(rep.summary));
  check('计费派生含按日/按智能体/按产品聚合（数组）',
    Array.isArray(rep.by_day) && Array.isArray(rep.by_agent) && Array.isArray(rep.by_product),
    JSON.stringify({ d: rep.by_day?.length, a: rep.by_agent?.length, p: rep.by_product?.length }));

  // ---- 幂等 ----
  const replay = await post('/base-sdk/v1/agent/' + agentId, { input: { action: 'confirm' }, ref_id: refId });
  check('重复 ref_id 返回 duplicate 不重复扣费', replay.data.duplicate === true);
  const afterReplay = (await get('/base-sdk/v1/me')).data.credits.balance;
  check('重放后余额不变', afterReplay === after, `${after} → ${afterReplay}`);
  // ---- 冲正 ----
  const refund = await post('/base-sdk/v1/usage', {
    ref_id: 'smoke-refund-' + runTag, consumed_by: agentId, amount: -1, note: '冲正测试',
  });
  check('负数流水冲正可用', refund.data.ok === true);
  const afterRefund = (await get('/base-sdk/v1/me')).data.credits.balance;
  check('冲正后余额回到调用前', afterRefund === before, `${afterRefund} vs ${before}`);

  // ---- charged_to 由底座解出，产品传了也不采信 ----
  const spoof = await post('/base-sdk/v1/agent/' + agentId, {
    ref_id: 'smoke-charged-' + runTag, input: {}, charged_to: 'someone_else',
  });
  const afterSpoof = await get('/admin/v1/ledger');
  const spoofRow = (afterSpoof.data.items || []).find((l) => l.ref_id === 'smoke-charged-' + runTag);
  check('产品传 charged_to 也不被采信',
    spoof.data.ok === true && !!spoofRow && spoofRow.charged_to === 'u_dev_admin',
    JSON.stringify(spoofRow));

  // ---- 任务与人工节点 ----
  const task = await post('/base-sdk/v1/tasks', {
    title: '冒烟：确认订单交期', assignee: agentId, type: 'order',
  });
  check('跨产品任务可创建', task.data.ok === true && !!task.data.id);
  const wait = await patch('/base-sdk/v1/tasks/' + task.data.id, { status: 'waiting_human' });
  check('人工节点 waiting_human 可表达', wait.data.ok === true);
  const mine = await get('/base-sdk/v1/tasks/mine');
  check('待办能按分身汇聚到', (mine.data.items || []).some((t) => t.id === task.data.id));

  // ---- P2 分身调度：任务 → 本人分身 → 产品智能体 ----
  const dispatchRef = 'smoke-dispatch-' + runTag;
  const beforeD = (await get('/base-sdk/v1/me')).data.credits.balance;
  const disp = await post('/base-sdk/v1/avatar/dispatch', {
    ref_id: dispatchRef, title: '冒烟：分身转派任务', agent_id: agentId,
    input: { action: 'dispatch-smoke' },
  });
  check('分身调度成功并新建任务，任务状态 done',
    disp.data.ok === true && disp.data.task_status === 'done' && !!disp.data.task_id,
    JSON.stringify(disp.data));
  check('调度返回产品归属与耗时（调用链可追）',
    !!disp.data.dispatch && Number.isFinite(disp.data.dispatch.latency_ms),
    JSON.stringify(disp.data.dispatch));
  const afterD = (await get('/base-sdk/v1/me')).data.credits.balance;
  check('调度消耗记在发起账号上（charged_to 由底座解出）',
    afterD === beforeD - 1, `${beforeD} → ${afterD}`);
  const dLedger = await get('/admin/v1/ledger');
  const dRow = (dLedger.data.items || []).find((l) => l.ref_id === dispatchRef);
  check('调度流水 root_ref_id 指向任务且 charged_to 正确',
    !!dRow && dRow.charged_to === 'u_dev_admin' && dRow.root_ref_id === disp.data.task_id,
    JSON.stringify(dRow));
  const dRuns = await get('/admin/v1/dispatch-runs');
  const dRun = (dRuns.data.items || []).find((x) => x.ref_id === dispatchRef);
  check('调度链留痕含 org / product / 耗时 / status=ok',
    !!dRun && dRun.org_id === 'sanshi' && dRun.status === 'ok' &&
    dRun.charged_to === 'u_dev_admin' && Number.isFinite(dRun.latency_ms),
    JSON.stringify(dRun));
  const replayD = await post('/base-sdk/v1/avatar/dispatch', { ref_id: dispatchRef, agent_id: agentId });
  check('重复 ref_id 调度返回 duplicate 不重复扣费', replayD.data.duplicate === true);
  const afterReplayD = (await get('/base-sdk/v1/me')).data.credits.balance;
  check('调度重放后余额不变', afterReplayD === afterD, `${afterD} → ${afterReplayD}`);
  const spoofAvatar = await post('/base-sdk/v1/avatar/dispatch', {
    ref_id: 'smoke-spoof-' + runTag, avatar_id: 'res_avatar_dev_sales', agent_id: agentId,
  });
  check('不允许冒充别人的分身派活',
    spoofAvatar.status === 403 && spoofAvatar.data.code === 'forbidden', JSON.stringify(spoofAvatar.data));

  // ---- 四档可见性对调度同样生效：viewer 看不到 private 智能体 ----
  await post('/dev/login', { org_id: 'sanshi', username: newUser });
  const hidden = await post('/base-sdk/v1/avatar/dispatch', {
    ref_id: 'smoke-hidden-' + runTag, agent_id: 'agent_marks',
  });
  check('分身调度遵守四档可见性（private 智能体 → 403 且留痕）',
    hidden.status === 403 && hidden.data.code === 'forbidden', JSON.stringify(hidden.data));
  await post('/dev/login', { org_id: 'sanshi', username: 'dev_admin' });

  // ---- 组织隔离 ----
  const other = await post('/dev/login', { org_id: orgId, username: 'dev_admin' });
  check('可切换到新组织（超管账号自动建好）', other.data.ok === true);
  const otherRes = await get('/base-sdk/v1/resources?type=agent');
  check('组织硬隔离：新组织看不到三施的智能体',
    !(otherRes.data.items || []).some((a) => a.id === agentId));
  await post('/dev/login', { org_id: 'sanshi', username: 'dev_admin' });

  // ---- 余额不足 ----
  await post('/dev/mode', { mode: 'insufficient_credits' });
  const poor = await post('/base-sdk/v1/agent/' + agentId, { input: {}, ref_id: 'smoke-poor-' + runTag });
  check('积分不足返回 402 结构化对象', poor.status === 402 && poor.data.code === 'insufficient_credits');
  const poorDRef = 'smoke-poor-dispatch-' + runTag;
  const poorDispatch = await post('/base-sdk/v1/avatar/dispatch', {
    ref_id: poorDRef, title: '冒烟：余额不足降级', agent_id: agentId,
  });
  check('配额不足时调度降级为 waiting_human 且不扣积分',
    poorDispatch.status === 402 && poorDispatch.data.task_status === 'waiting_human',
    JSON.stringify(poorDispatch.data));
  const poorRuns = await get('/admin/v1/dispatch-runs');
  check('降级留痕写入调度链（insufficient_credits）',
    (poorRuns.data.items || []).some((x) => x.ref_id === poorDRef && x.status === 'insufficient_credits'));

  // ---- 验收第四条：底座挂了页面照常开 ----
  await post('/dev/mode', { mode: 'base_down' });
  const downHome = await get('/');
  check('底座挂掉：页面仍能打开（不白屏）', downHome.status === 200 && downHome.text.includes('DEV'));
  const downApi = await get('/base-sdk/v1/me');
  check('底座挂掉：API 返回 503 base_unavailable 结构化对象',
    downApi.status === 503 && downApi.data.code === 'base_unavailable' && downApi.data.ok === false,
    JSON.stringify(downApi.data));
  await post('/dev/mode', { mode: 'normal' });
  const recovered = await get('/base-sdk/v1/me');
  check('恢复正常后接口自动可用', recovered.status === 200 && !!recovered.data.user);

} catch (e) {
  results.push(['FAIL', '冒烟执行异常', String(e && e.stack || e)]);
} finally {
  server.kill('SIGTERM');
}

console.log('\n本地 DEV · 管理平台端到端冒烟');
console.log(`端口 ${PORT} · 纯 mock 库 · 进程已关闭\n`);
for (const [s, n, extra] of results) {
  console.log(`  ${s === 'PASS' ? '✓' : '✗'} ${s.padEnd(4)}  ${n}${extra ? '  → ' + extra : ''}`);
}
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
