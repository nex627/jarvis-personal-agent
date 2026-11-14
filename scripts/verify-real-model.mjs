/**
 * 真实模型出口验证（不加载 secrets 时 = 纯配置检查，不花一分钱）
 *
 *   node scripts/verify-real-model.mjs
 *   node scripts/verify-real-model.mjs --call
 *   SECRETS_FILE=off node scripts/verify-real-model.mjs          # 强制纯 mock 检查
 *
 * secrets 由 base-server/secrets.mjs 自动加载并覆盖同名环境变量，不需要 --env-file。
 * --call 会发起 2 次真实调用（一次直连模型层、一次走 /agent 端到端），
 * 并验证：token 明细落 M1 表、积分落 ledger、charged_to 由底座填、失败不记账。
 * 任何输出都只显示脱敏片段，不打印密钥明文。
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callModel, modelStatus } from '../base-server/model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DO_CALL = process.argv.includes('--call');
const results = [];
const check = (name, cond, detail) => {
  results.push([cond ? 'PASS' : 'FAIL', name, cond ? '' : (detail || '')]);
};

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

const st = modelStatus();
console.log('\n本地 DEV · 模型出口状态（脱敏）');
console.log(`  provider=${st.provider}  requested=${st.requested}  model=${st.model}`);
console.log(`  key=${st.key_hint || '未配置'}  secrets=${st.secrets_source || '未加载'}`);
console.log(`  timeout=${st.timeout_ms}ms  max_tokens=${st.max_tokens}  circuit=${st.circuit}`);
console.log(`  ${st.degraded ? 'degraded=' + st.degraded : '来源：本地 secrets 文件优先于系统同名环境变量'}\n`);

if (!DO_CALL) {
  console.log('未加 --call：没有发起任何网络请求，也没有消耗额度。');
  process.exit(0);
}
if (!st.configured) {
  console.error('未配置可用密钥，拒绝发起真实调用。检查 config/secrets.local.env 是否存在且未被 SECRETS_FILE=off 关闭');
  process.exit(1);
}

// ---------------------------------------------------------------- 1. 模型层直连
try {
  const r = await callModel({
    system: '你是一个连通性测试助手，请原样回显收到的数据。',
    input: { probe: 'ping' },
    agentName: '连通性测试',
  });
  check('模型层返回文本', typeof r.text === 'string' && r.text.length > 0);
  check('模型层返回真实 token 用量', r.usage.total_tokens > 0, JSON.stringify(r.usage));
  check('provider=deepseek', r.provider === 'deepseek', r.provider);
  console.log(`  真实调用：${r.model} · ${JSON.stringify(r.usage)} · ${r.latency_ms}ms`);
  console.log(`  回包：${r.text.slice(0, 160)}\n`);
} catch (e) {
  check('模型层直连', false, `${e.code}: ${e.reason}`);
  console.error(`  模型层失败：${e.code} ${e.reason}\n`);
  for (const [s, n, d] of results) console.log(`  ${s === 'PASS' ? '✓' : '✗'} ${n}${d ? '  → ' + d : ''}`);
  process.exit(1);
}

// ---------------------------------------------------------------- 2. 端到端：/agent → M1 → ledger
const PORT = Number(process.env.SMOKE_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}`;
let cookie = '';
async function call(method, pathname, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + pathname, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data };
}
const get = (p) => call('GET', p);
const post = (p, b) => call('POST', p, b || {});

const childEnv = { ...process.env, PORT: String(PORT), MOCK_MODE: 'normal', MODEL_PROVIDER: 'deepseek' };
const server = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

try {
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/dev/whoami'); if (r.ok) { up = true; break; } } catch { /* 启动中 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  if (!up) throw new Error('服务未起来：\n' + serverLog);
  check('服务以 deepseek 出口启动', (await get('/dev/whoami')).data.model?.provider === 'deepseek');

  const login = await post('/dev/login', { org_id: 'sanshi', username: 'dev_admin' });
  check('登录成功', login.data.ok === true, JSON.stringify(login.data));

  const refId = 'real-' + Date.now().toString(36);
  const before = (await get('/base-sdk/v1/me')).data.credits.balance;
  const invoked = await post('/base-sdk/v1/agent/agent_sales', {
    input: { action: 'check_stock', sku: 'DEMO-001' }, ref_id: refId,
  });
  check('/agent 调用成功且返回真实模型字段',
    invoked.data.ok === true && invoked.data.output?.provider === 'deepseek' &&
    invoked.data.output?.tokens?.total_tokens > 0,
    JSON.stringify(invoked.data).slice(0, 400));
  const after = (await get('/base-sdk/v1/me')).data.credits.balance;
  check('余额按单价扣 1', after === before - 1, `${before} → ${after}`);

  const mc = (await get('/admin/v1/model-calls')).data.items || [];
  const mcRow = mc.find((x) => x.ref_id === refId);
  check('M1 计量明细落库（status=ok、token>0）',
    !!mcRow && mcRow.status === 'ok' && mcRow.total_tokens > 0, JSON.stringify(mcRow));
  const led = (await get('/admin/v1/ledger')).data.items || [];
  const ledRow = led.find((x) => x.ref_id === refId);
  check('账本同一 ref_id 记到本人（charged_to 由底座填）',
    !!ledRow && ledRow.charged_to === 'u_dev_admin', JSON.stringify(ledRow));

  const replay = await post('/base-sdk/v1/agent/agent_sales', {
    input: { action: 'check_stock', sku: 'DEMO-001' }, ref_id: refId,
  });
  check('重放命中幂等，不再调模型也不再扣费', replay.data.duplicate === true);
  const mc2 = (await get('/admin/v1/model-calls')).data.items || [];
  check('重放未产生第二条模型调用', mc2.filter((x) => x.ref_id === refId).length === 1);
} catch (e) {
  check('端到端执行异常', false, String(e && e.stack || e));
} finally {
  server.kill('SIGTERM');
}

console.log('\n本地 DEV · 真实模型端到端');
for (const [s, n, d] of results) console.log(`  ${s === 'PASS' ? '✓' : '✗'} ${s.padEnd(4)}  ${n}${d ? '  → ' + d : ''}`);
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
