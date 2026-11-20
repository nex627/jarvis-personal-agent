/**
 * 验证「外部产品接入智能层」的 P0 链路（embed 形态）。
 *
 * 跑法：node scripts/verify-embed.mjs
 *
 * 它验的不是「页面长得对不对」，而是**凭证链能不能自洽**：
 *
 *   1. 建应用 → 拿到 app_id + app_secret（只有这一次）
 *   2. 浏览器带登录态访问 /sdk/v1/authorize → 拿到一次性 code
 *   3. 服务端用 code + secret 换 token
 *   4. 前端用 token 读待办 / 概览
 *   5. 反例：code 重放、secret 错、无 token、拿 token 摸管理接口 —— 都必须被拒
 *
 * 之所以把这些写成脚本而不是点页面：凭证链的坑都在「边界」上（重放、越权、
 * 过期），肉眼点不出来，只能断言。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.VERIFY_PORT || 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const SLUG = 'verify-reel';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// ---------------------------------------------------------------- 起服务
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'instance.dev.json'), 'utf8'));
const dbPath = path.join(root, cfg.db.path);
if (!fs.existsSync(dbPath)) {
  console.error('缺少本地 mock 库，先跑：node scripts/verify-mock.mjs --fresh && node scripts/seed-dev.mjs');
  process.exit(1);
}

const srv = spawn(process.execPath, [path.join(root, 'base-server', 'server.mjs')], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; });
srv.stderr.on('data', (d) => { srvLog += d; });

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/dev/whoami');
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function cleanup() {
  try { srv.kill('SIGTERM'); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- 主流程
let taskIdForCleanup = null;
try {
  if (!(await waitUp())) {
    console.error('服务没起来：\n' + srvLog);
    cleanup();
    process.exit(1);
  }
  check('服务启动', true, `:${PORT}`);

  // 找一个组织管理员登录（embed 的管理接口要求 admin 或平台运营）
  const db = new DatabaseSync(dbPath);
  const acc = db.prepare(
    `SELECT user_id, username, role FROM accounts
      WHERE is_active = 1 AND role = 'admin' ORDER BY username LIMIT 1`,
  ).get()
    || db.prepare(`SELECT user_id, username, role FROM accounts WHERE is_active = 1 ORDER BY username LIMIT 1`).get();
  if (!acc) {
    console.error('库里没有可用账号，先跑 seed-dev.mjs');
    cleanup();
    process.exit(1);
  }
  const tenant = db.prepare('SELECT tenant FROM accounts WHERE user_id = ?').get(acc.user_id).tenant;
  db.close();
  check('找到管理员账号', true, `${acc.username} @ ${tenant}`);

  // 登录拿 cookie
  const login = await fetch(BASE + '/dev/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: acc.username, org_id: tenant }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  check('登录', login.ok && !!cookie, cookie ? 'base_sid 已种下' : '没有 cookie');
  const withCookie = (h = {}) => ({ ...h, Cookie: cookie });

  // 造一条待办。这样「票据读到的」和「工作台看到的」是同一行数据 ——
  // 只断言返回数组没意义，空数组也是数组。
  const TASK_TITLE = `验证待办 ${Date.now().toString(36)}`;
  const mkTask = await fetch(BASE + '/base-sdk/v1/tasks', {
    method: 'POST',
    headers: withCookie({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title: TASK_TITLE, assignee: acc.user_id, type: 'verify' }),
  });
  const taskId = (await mkTask.json()).id;
  taskIdForCleanup = taskId;
  check('造一条待办', mkTask.ok && !!taskId, taskId || '失败');

  // ---------- ① 建应用 ----------
  const mk = await fetch(BASE + '/admin/v1/apps', {
    method: 'POST',
    headers: withCookie({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      slug: SLUG,
      name: '验证用视频工坊',
      summary: 'verify-embed.mjs 建的，跑完会删',
      origin_allow: ['https://video.example.com'],
    }),
  });
  const mkBody = await mk.json();
  // 上一次跑崩了可能残留，先按已存在处理
  let appId = mkBody.app?.id;
  let appSecret = mkBody.app_secret;
  if (!mk.ok) {
    const list = await (await fetch(BASE + '/admin/v1/apps', { headers: withCookie() })).json();
    const old = (list.items || []).find((a) => a.slug === SLUG);
    if (old) {
      appId = old.id;
      const rot = await fetch(`${BASE}/admin/v1/apps/${appId}/secret`, {
        method: 'POST', headers: withCookie(),
      });
      appSecret = (await rot.json()).app_secret;
      check('建应用（复用残留）', true, appId);
    } else {
      check('建应用', false, JSON.stringify(mkBody));
    }
  } else {
    check('建应用', true, `${appId}，secret 已返回一次`);
  }
  if (!appId || !appSecret) throw new Error('拿不到 app_id / app_secret');

  // ---------- ①.5 平台开启（docs/93 §四②）----------
  // 注册不再自动对任何组织开启，所以这里必须显式走一次"平台开启"，
  // 否则下一步 authorize 会被 app_not_enabled 拦下 —— 这正是新定位要求的行为。
  const enable = await fetch(`${BASE}/admin/v1/apps/${appId}/enables`, {
    method: 'POST',
    headers: withCookie({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ org_id: 'sszz', status: 'active', note: 'verify-embed 自测开启' }),
  });
  const enableBody = await enable.json();
  check('平台开启给本组织', enable.ok && enableBody.enable?.status === 'active',
    enable.ok ? `org=${enableBody.enable?.org_id}` : JSON.stringify(enableBody));

  // 产品身份必须同时落进 resources —— 否则账挂不上
  const db2 = new DatabaseSync(dbPath);
  const prod = db2.prepare('SELECT id, type, origin FROM resources WHERE id = (SELECT product_id FROM apps WHERE id = ?)').get(appId);
  db2.close();
  check('产品行已落 resources', prod && prod.type === 'product', prod ? `${prod.id} origin=${prod.origin}` : '缺失');

  // ---------- ② 授权：拿一次性 code ----------
  const auth = await fetch(`${BASE}/sdk/v1/authorize?app_id=${encodeURIComponent(appId)}`, {
    headers: withCookie(),
    redirect: 'manual',
  });
  const authBody = await auth.json();
  const code = authBody.code;
  check('authorize 签发 code', auth.ok && !!code, code ? code.slice(0, 12) + '…' : JSON.stringify(authBody));

  // ---------- ③ 换 token ----------
  const tok = await fetch(BASE + '/sdk/v1/embed/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://video.example.com' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret, code }),
  });
  const tokBody = await tok.json();
  const token = tokBody.token;
  check('code + secret 换到 token', tok.ok && !!token, token ? token.slice(0, 12) + '… 5 分钟' : JSON.stringify(tokBody));
  check('CORS 放行白名单域', tok.headers.get('access-control-allow-origin') === 'https://video.example.com',
    String(tok.headers.get('access-control-allow-origin')));
  if (!token) throw new Error('没有 token，后面的数据面没法验');

  // ---------- ④ 数据面 ----------
  const mine = await fetch(BASE + '/sdk/v1/embed/tasks/mine?limit=5', {
    headers: { Authorization: 'Bearer ' + token, Origin: 'https://video.example.com' },
  });
  const mineBody = await mine.json();
  const items = mineBody.items || [];
  check('票据读待办', mine.ok && Array.isArray(mineBody.items), `${items.length} 条`);
  check('读到的是工作台同一条', items.some((t) => t.title === TASK_TITLE),
    items.length ? items[0].title : '空');
  // 白名单挂在**应用**上，不在票据上。数据面曾经把 token 行当 app 传进 corsHeaders，
  // 于是换票那一步有 CORS 头、真正的数据接口一条都没有 —— 浏览器在第二步才拦。
  check('数据面 CORS 同样放行白名单域',
    mine.headers.get('access-control-allow-origin') === 'https://video.example.com',
    String(mine.headers.get('access-control-allow-origin')));

  const stats = await fetch(BASE + '/sdk/v1/embed/stats', {
    headers: { Authorization: 'Bearer ' + token },
  });
  const statsBody = await stats.json();
  check('票据读概览', stats.ok && !!statsBody.stats, JSON.stringify(statsBody.stats || {}));

  const health = await fetch(BASE + '/sdk/v1/embed/health', {
    headers: { Authorization: 'Bearer ' + token },
  });
  const healthBody = await health.json();
  check('票据读应用健康', health.ok && healthBody.app === SLUG,
    `live_tokens=${healthBody.live_tokens}`);

  // ---------- ⑤ 反例：边界必须挡住 ----------
  const replay = await fetch(BASE + '/sdk/v1/embed/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret, code }),
  });
  const replayBody = await replay.json();
  check('code 重放被拒', replay.status === 400 && replayBody.code === 'code_used', replayBody.code);

  const auth2 = await fetch(`${BASE}/sdk/v1/authorize?app_id=${encodeURIComponent(appId)}`, {
    headers: withCookie(), redirect: 'manual',
  });
  const code2 = (await auth2.json()).code;

  const badSecret = await fetch(BASE + '/sdk/v1/embed/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: 'sk_wrong', code: code2 }),
  });
  const badBody = await badSecret.json();
  check('错误 secret 被拒', badSecret.status === 401 && badBody.code === 'bad_secret', badBody.code);

  const noToken = await fetch(BASE + '/sdk/v1/embed/tasks/mine');
  const noBody = await noToken.json();
  check('无票据被拒', noToken.status === 401 && noBody.code === 'unauthenticated', noBody.code);
  const forged = await fetch(BASE + '/sdk/v1/embed/tasks/mine', {
    headers: { Authorization: 'Bearer wt_deadbeef' },
  });
  check('伪造票据被拒', forged.status === 401, String(forged.status));

  const escalate = await fetch(BASE + '/admin/v1/apps', {
    headers: { Authorization: 'Bearer ' + token },
  });
  check('票据摸不到管理接口', escalate.status === 401 || escalate.status === 403, String(escalate.status));

  const badOrigin = await fetch(BASE + '/sdk/v1/embed/tasks/mine', {
    headers: { Authorization: 'Bearer ' + token, Origin: 'https://evil.example.com' },
  });
  check('非白名单域拿不到 CORS 头', !badOrigin.headers.get('access-control-allow-origin'),
    String(badOrigin.headers.get('access-control-allow-origin')));

  const preflight = await fetch(BASE + '/sdk/v1/embed/token', {
    method: 'OPTIONS',
    headers: { Origin: 'https://video.example.com', 'Access-Control-Request-Method': 'POST' },
  });
  check('预检放行白名单域', preflight.status === 204
    && preflight.headers.get('access-control-allow-origin') === 'https://video.example.com',
    String(preflight.status));

  const preBad = await fetch(BASE + '/sdk/v1/embed/token', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'POST' },
  });
  check('预检拒绝非白名单域', !preBad.headers.get('access-control-allow-origin'), '');

  // SDK 脚本本身可被任意站点引用（里面没有密钥）
  const sdkJs = await fetch(BASE + '/sdk/v1/embed.js');
  const jsText = await sdkJs.text();
  check('embed.js 可取到', sdkJs.ok && jsText.indexOf('customElements.define') > 0,
    `${(jsText.length / 1024).toFixed(1)} KB`);
  check('embed.js 不含密钥', !/sk_[0-9a-f]{20,}/.test(jsText), '');
} catch (e) {
  check('流程异常', false, e.message);
} finally {
  // ---------- 清理：不给下次留垃圾 ----------
  try {
    const db3 = new DatabaseSync(dbPath);
    if (taskIdForCleanup) {
      db3.exec(`DELETE FROM tasks WHERE id = '${taskIdForCleanup}'`);
    }
    const app = db3.prepare('SELECT id, product_id FROM apps WHERE slug = ?').get(SLUG);
    if (app) {
      // 顺序有讲究：m13 的 org_app_enables 外键指向 apps(id)，
      // 不先删启用关系，删应用会被 FOREIGN KEY 拦住。
      db3.exec(`DELETE FROM org_app_enables WHERE app_id = '${app.id}'`);
      db3.exec(`DELETE FROM embed_tokens WHERE app_id = '${app.id}'`);
      db3.exec(`DELETE FROM embed_grants WHERE app_id = '${app.id}'`);
      db3.exec(`DELETE FROM apps WHERE id = '${app.id}'`);
      db3.exec(`DELETE FROM resources WHERE id = '${app.product_id}'`);
      console.log('清理：已删除验证用应用', app.id);
    }
    db3.close();
  } catch (e) {
    console.log('清理失败（下次会复用残留）：' + e.message);
  }

  cleanup();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log('失败项：' + failed.map((r) => r.name).join('、'));
    if (srvLog) console.log('\n服务日志：\n' + srvLog.split('\n').slice(-15).join('\n'));
  }
  process.exit(failed.length ? 1 : 0);
}
