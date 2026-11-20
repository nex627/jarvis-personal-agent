/**
 * 58 号 §4.1.1 入站调用端点验收：应用带票据调平台智能层。
 *
 * 验的是「视频这类应用 → 平台智能层」这条新通的路：
 *   1. 应用服务端拿 code + secret 换到带身份的 token（复用已有四段式）
 *   2. 带 token POST /sdk/v1/embed/agent/:id/invoke → 真的跑 invokeAgent
 *   3. 记账 charged_to = 票据里的 user_id（按账号计费，Q1-A 核心断言）
 *   4. product_id / consumed_by 落被调用智能体（invokeAgent 既有口径）
 *   5. 同 ref_id 重复调用只记一次（幂等）
 *   6. 反例：无票据 / 智能体不存在 / 跨可见性 → 全部拒绝
 *
 * 副本演练不写真库：复制开发库 → config 临时指向副本 → 起 :8798 临时实例 →
 * 实测 → finally 恢复配置、删副本、关子进程。不碰运行中的 8787。
 *
 *   node scripts/verify-app-invoke.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-app-invoke.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || 8798);
const BASE = `http://127.0.0.1:${PORT}`;
const ORG = 'sanshi';
const SLUG = 'verify-invoke-video';
const SLUG_BUYER = 'verify-invoke-buyer';

fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function req(p, { method = 'GET', cookie = '', body, headers = {} } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, data, cookie: r.headers.get('set-cookie') || '', headers: r.headers };
}
const sqlo = (sql, ...args) => {
  const d = new DatabaseSync(testDb);
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};
const sqloget = (sql, ...args) => {
  const d = new DatabaseSync(testDb);
  try { return d.prepare(sql).get(...args); } finally { d.close(); }
};

(async () => {
  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/dev/whoami')).ok) { up = true; break; } } catch { /* 启动中 */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) { console.error('临时实例没起来：\n' + serverLog.slice(-2000)); failCount++; return; }

    // ── ① 登录管理员（建应用是管理接口，需 admin；agent_sales 是 org 可见，admin 可调用）──
    console.log('\n[1] 登录 + 建应用 + 签票');
    const login = await req('/dev/login', { method: 'POST', body: { username: 'dev_admin', org_id: ORG } });
    const sid = (login.cookie.match(/base_sid=([^;]+)/) || [])[1] || '';
    const cookie = `base_sid=${sid}`;
    const uid = login.data.user?.user_id;
    check('管理员登录', login.status === 200 && !!uid, JSON.stringify(login.data).slice(0, 160));

    const mk = await req('/admin/v1/apps', {
      method: 'POST', cookie,
      body: { slug: SLUG, name: '验证用视频工坊', summary: 'verify-app-invoke 临时', origin_allow: ['https://video.example.com'] },
    });
    const appId = mk.data.app?.id;
    const secret = mk.data.app_secret;
    check('建应用拿 app_id/secret', mk.status === 200 && !!appId && !!secret, JSON.stringify(mk.data).slice(0, 200));
    if (!appId || !secret) throw new Error('建应用失败，后续无法进行');

    const auth = await req(`/sdk/v1/authorize?app_id=${encodeURIComponent(appId)}`, { cookie });
    const code = auth.data.code;
    check('authorize 签 code', auth.status === 200 && !!code, JSON.stringify(auth.data).slice(0, 160));

    const tok = await req('/sdk/v1/embed/token', {
      method: 'POST',
      headers: { Origin: 'https://video.example.com' },
      body: { app_id: appId, app_secret: secret, code },
    });
    const token = tok.data.token;
    check('换 token 带 user_id', tok.status === 200 && !!token && tok.data.user_id === uid,
      `token_user=${tok.data.user_id} uid=${uid}`);
    if (!token) throw new Error('换票失败');

    // ── ② 入站调用：票据 → 智能体 ──────────────────────────────────
    console.log('\n[2] 入站调用 + 记账');
    const balBefore = sqloget('SELECT COALESCE(SUM(amount),0) AS b FROM ledger WHERE org_id=? AND charged_to=?', ORG, uid).b;
    const ref = `verify_invoke_${Date.now()}`;
    const invoke = async (over = {}) => req('/sdk/v1/embed/agent/agent_sales/invoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://video.example.com' },
      body: { input: { action: 'verify', duration: 30 }, ref_id: ref, ...over },
    });

    const inv = await invoke();
    check('票据调智能体成功', inv.status === 200 && inv.data.ok === true, JSON.stringify(inv.data).slice(0, 320));
    check('返回结构化 output', !!inv.data.output && inv.data.output.status === 'completed',
      JSON.stringify(inv.data.output || {}).slice(0, 160));

    const led = sqloget('SELECT * FROM ledger WHERE ref_id = ?', ref);
    check('记账落了一行', !!led, String(ref));
    check('charged_to = 票据 user_id（按账号计费）', led?.charged_to === uid, `${led?.charged_to} vs ${uid}`);
    check('product_id = 被调用智能体产品', led?.product_id === 'prod_odoo', String(led?.product_id));
    check('consumed_by = 被调用智能体', led?.consumed_by === 'agent_sales', String(led?.consumed_by));
    const balAfter = sqloget('SELECT COALESCE(SUM(amount),0) AS b FROM ledger WHERE org_id=? AND charged_to=?', ORG, uid).b;
    check('余额被扣', balAfter < balBefore, `${balBefore} → ${balAfter}`);

    // ── ③ 幂等：同 ref_id 重复调用不重复记账 ────────────────────────
    console.log('\n[3] 幂等');
    const inv2 = await invoke();
    const cnt = sqloget('SELECT COUNT(*) AS n FROM ledger WHERE ref_id = ?', ref).n;
    check('同 ref_id 重复调用仍成功', inv2.status === 200 && inv2.data.duplicate === true,
      JSON.stringify(inv2.data).slice(0, 160));
    check('ledger 只记一次', cnt === 1, `实际 ${cnt} 行`);

    // ── ④ 反例：三类拒绝 ────────────────────────────────────────────
    console.log('\n[4] 反例');
    const noTok = await req('/sdk/v1/embed/agent/agent_sales/invoke', {
      method: 'POST', body: { input: {} },
    });
    check('无票据被拒 401', noTok.status === 401 && noTok.data.code === 'unauthenticated',
      `${noTok.status} ${noTok.data.code}`);

    const missing = await req('/sdk/v1/embed/agent/agent_nonexistent/invoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { input: {} },
    });
    check('智能体不存在被拒 403', missing.status === 403 && missing.data.code === 'agent_not_visible',
      `${missing.status} ${missing.data.code}`);

    // 采购票据调销售的 private 智能体（agent_marks，owner=u_dev_sales）→ 可见性拒绝
    const buyerLogin = await req('/dev/login', { method: 'POST', body: { username: 'dev_buyer', org_id: ORG } });
    const buyerSid = (buyerLogin.cookie.match(/base_sid=([^;]+)/) || [])[1] || '';
    const buyerBoot = await req(`/sdk/v1/embed/demo-boot?slug=${SLUG_BUYER}`, { cookie: `base_sid=${buyerSid}` });
    const buyerTok = buyerBoot.data.token;
    check('采购直签票据', buyerBoot.status === 200 && !!buyerTok, JSON.stringify(buyerBoot.data).slice(0, 160));
    if (buyerTok) {
      const denied = await req('/sdk/v1/embed/agent/agent_marks/invoke', {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyerTok}` },
        body: { input: {} },
      });
      check('跨可见性被拒 403', denied.status === 403 && denied.data.code === 'agent_not_visible',
        `${denied.status} ${denied.data.code}`);
    }

    // ── ⑤ 票据摸不到内部端点 ────────────────────────────────────────
    const escalate = await req('/base-sdk/v1/agent/agent_sales', {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: { input: {} },
    });
    check('票据摸不到内部 /base-sdk 端点', escalate.status === 401 || escalate.status === 403,
      `${escalate.status}`);
  } catch (e) {
    console.error('\n验收异常：', e.stack || e.message);
    console.error('服务日志尾部：\n' + serverLog.slice(-1500));
    failCount++;
  } finally {
    // 清理副本与配置（demo-boot 建的 app 随副本一起删）
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    fs.writeFileSync(cfgPath, origText);
    fs.rmSync(testDb, { force: true });
    try { fs.rmSync(testDb + '-wal', { force: true }); fs.rmSync(testDb + '-shm', { force: true }); } catch { /* ignore */ }
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);
  console.log('58 §4.1.1：全过 → 应用能带票调智能体且按账号计费；任一失败 → 如实报告。');
  process.exit(failCount ? 1 : 0);
})();
