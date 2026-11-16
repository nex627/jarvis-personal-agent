/**
 * 55 号文档：销售助理 → 视频助理「最短单链」底座验收。
 *
 * 验的是 48 协作链的底座（派活 / 待办 / 状态机 / 可见性 / 结果回写），
 * 不验编排、不验智能体直连、不改产品代码、不写真库。
 *
 * 做法与 verify-scenario-gaps.mjs 一致：复制开发库 → 临时把 config 指向副本 →
 * 起一个 :8796 的临时实例 → 实测 → finally 恢复配置、删副本、关子进程。
 * 不碰运行中的 8787 容器，也不写开发库。
 *
 *   node scripts/verify-agent-collab.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-agent-collab.db';
const testDb = path.join(root, testDbRel);
const PORT = 8796;
const BASE = `http://127.0.0.1:${PORT}`;
const ORG = 'sanshi';

fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0, skipped = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const skip = (name, why) => { skipped++; console.log('  ⏭  ' + name + ' — ' + why); };

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/dev/whoami')).ok) return true; } catch { /* 启动中 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function req(p, { method = 'GET', cookie = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, data, cookie: r.headers.get('set-cookie') || '' };
}

const sqlo = (sql, ...args) => {
  const d = new DatabaseSync(testDb);
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};

(async () => {
  try {
    if (!await waitReady()) {
      console.error('临时实例没起来，日志：\n' + serverLog.slice(-2000));
      failCount++;
      return;
    }

    // ── 账号：销售 / 视频 / 旁观，都是库里现成的（seed-dev.mjs）──────────
    console.log('\n[0] 三账号登录（DEV 前台 base_sid）');
    const login = async (username) => {
      const r = await req('/dev/login', { method: 'POST', body: { username, org_id: ORG } });
      const sid = (r.cookie.match(/base_sid=([^;]+)/) || [])[1] || '';
      return { r, cookie: `base_sid=${sid}`, uid: r.data.user?.user_id, avatar: r.data.user?.avatar_id };
    };
    const sales = await login('dev_sales');
    const video = await login('dev_admin');   // agent_video 归属 dev_admin
    const bystander = await login('dev_buyer');
    check('销售账号登录', sales.r.status === 200 && !!sales.uid, JSON.stringify(sales.r.data).slice(0, 160));
    check('视频账号登录', video.r.status === 200 && !!video.uid, JSON.stringify(video.r.data).slice(0, 160));
    check('旁观账号登录', bystander.r.status === 200 && !!bystander.uid, JSON.stringify(bystander.r.data).slice(0, 160));
    if (!sales.uid || !video.uid) { console.error('登录没拿到 user_id，后续用例无法继续'); return; }

    // ── V1 销售派活 ─────────────────────────────────────────────────────
    console.log('\n[V1] 销售派活 → 落库 open');
    const title = `55号单链验证-给新品做一条30秒介绍视频-${Date.now()}`;
    const disp = await req('/base-sdk/v1/tasks', {
      method: 'POST', cookie: sales.cookie,
      body: { title, assignee: video.uid, avatar_id: video.avatar, type: 'video' },
    });
    check('派活返回 200 + id', disp.status === 200 && !!disp.data.id,
      `${disp.status} ${JSON.stringify(disp.data).slice(0, 160)}`);
    const taskId = disp.data.id;
    if (taskId) {
      const row = sqlo('SELECT id, org_id, title, assignee, avatar_id, status FROM tasks WHERE id=?', taskId)[0];
      check('落库 status=open / org 正确 / 责任在视频人',
        row?.status === 'open' && row?.org_id === ORG && row?.assignee === video.uid,
        JSON.stringify(row));
    }

    if (!taskId) { console.error('没拿到 taskId，V2~V6 无法继续'); return; }

    // ── V2 视频接活看待办 ────────────────────────────────────────────────
    console.log('\n[V2] 视频待办出现这条');
    const vTodo = await req('/base-sdk/v1/tasks/mine', { cookie: video.cookie });
    const inVideo = (vTodo.data.items || []).some((t) => t.id === taskId);
    check('视频 /tasks/mine 含该任务', vTodo.status === 200 && inVideo,
      `status=${vTodo.status} n=${(vTodo.data.items || []).length}`);

    // ── V3 旁观者看不到 ──────────────────────────────────────────────────
    console.log('\n[V3] 旁观者待办不含这条（按人隔离）');
    const bTodo = await req('/base-sdk/v1/tasks/mine', { cookie: bystander.cookie });
    const inBystander = (bTodo.data.items || []).some((t) => t.id === taskId);
    check('旁观 /tasks/mine 不含该任务', bTodo.status === 200 && !inBystander,
      `status=${bTodo.status} n=${(bTodo.data.items || []).length}`);

    // ── V4 状态流转 ─────────────────────────────────────────────────────
    console.log('\n[V4] 状态五档流转 open→doing→waiting_human→done');
    for (const st of ['doing', 'waiting_human', 'done']) {
      const pr = await req(`/base-sdk/v1/tasks/${taskId}`, {
        method: 'PATCH', cookie: video.cookie,
        body: { status: st, ...(st === 'done' ? { result_ref: 'res_video_output_55' } : {}) },
      });
      check(`PATCH → ${st}`, pr.status === 200 && pr.data.status === st,
        `${pr.status} ${JSON.stringify(pr.data).slice(0, 120)}`);
    }

    // ── V5 非法状态拒绝 ──────────────────────────────────────────────────
    console.log('\n[V5] 非法状态 400 bad_status');
    const bad = await req(`/base-sdk/v1/tasks/${taskId}`, {
      method: 'PATCH', cookie: video.cookie, body: { status: 'nonsense' },
    });
    check('PATCH 非法状态 → 400 bad_status',
      bad.status === 400 && bad.data.code === 'bad_status',
      `${bad.status} ${JSON.stringify(bad.data).slice(0, 120)}`);

    // ── V6 结果回写（双通知数据面）───────────────────────────────────────
    console.log('\n[V6] 结果回写落库（双通知数据面）');
    const done = sqlo('SELECT status, result_ref, updated_at FROM tasks WHERE id=?', taskId)[0];
    check('库里 status=done + result_ref 落库',
      done?.status === 'done' && done?.result_ref === 'res_video_output_55' && !!done?.updated_at,
      JSON.stringify(done));
    // /tasks/mine 现语义 = 只收「派给我的活」（avatar_id/assignee 匹配），不含 requester（我发出的活）。
    // 所以派活方看不到自己发出的这条，是预期，不是 bug。
    const salesView = await req('/base-sdk/v1/tasks/mine', { cookie: sales.cookie });
    const salesRow = (salesView.data.items || []).find((t) => t.id === taskId);
    check('派活方 /tasks/mine 不含发活（现语义：待办只收接活）', !salesRow,
      `status=${salesView.status} n=${(salesView.data.items || []).length}`);
    // ⚠️ 缺口发现（记入 55 号文档，不在此改产品代码）：
    // 派活方缺少「我发出的任务 / 收到的结果」回读端点 —— /tasks/mine 只服务接活方。
    // 48 号「完成通知回给发起方」的数据面要落在别处，编排契约阶段需补这个视图或通知端点。
    console.log('  ⚠️  缺口：派活方无「我发出的任务结果」回读端点（/tasks/mine 仅接活方）；48 完成通知回发起方待补');

    // ── V7~V10 发起方回读 /tasks/sent（56 号 §五，缺口 N1 的落点）──────────
    console.log('\n[V7] 销售 /tasks/sent 回读到结果');
    const sent = await req('/base-sdk/v1/tasks/sent', { cookie: sales.cookie });
    const sentRow = (sent.data.items || []).find((t) => t.id === taskId);
    check('/tasks/sent 含该任务', sent.status === 200 && !!sentRow,
      `status=${sent.status} n=${(sent.data.items || []).length}`);
    check('回读到 status=done + result_ref + finished_at',
      sentRow?.status === 'done' && sentRow?.result_ref === 'res_video_output_55' && !!sentRow?.finished_at,
      JSON.stringify(sentRow));
    check('mode 恒 null（未声明不推断）', sentRow?.mode === null, String(sentRow?.mode));
    check('/tasks/mine 与 /tasks/sent 互补不重叠',
      !(salesView.data.items || []).some((t) => t.id === taskId) && !!sentRow);

    console.log('\n[V8] 接活方 /tasks/sent 不含这条（只收我发出的）');
    const vSent = await req('/base-sdk/v1/tasks/sent', { cookie: video.cookie });
    check('视频 /tasks/sent 不含该任务',
      vSent.status === 200 && !(vSent.data.items || []).some((t) => t.id === taskId),
      `n=${(vSent.data.items || []).length}`);

    console.log('\n[V9] status 过滤 / 非法值');
    const fDone = await req('/base-sdk/v1/tasks/sent?status=done', { cookie: sales.cookie });
    const fOpen = await req('/base-sdk/v1/tasks/sent?status=open', { cookie: sales.cookie });
    check('?status=done 含、?status=open 不含',
      (fDone.data.items || []).some((t) => t.id === taskId)
      && !(fOpen.data.items || []).some((t) => t.id === taskId),
      `done=${(fDone.data.items || []).length} open=${(fOpen.data.items || []).length}`);
    const fBad = await req('/base-sdk/v1/tasks/sent?status=nonsense', { cookie: sales.cookie });
    check('非法 status → 400 bad_status',
      fBad.status === 400 && fBad.data.code === 'bad_status',
      `${fBad.status} ${JSON.stringify(fBad.data).slice(0, 120)}`);

    console.log('\n[V10] 越权查别人的 sent → 403 task_not_requester');
    const cross = await req(
      `/base-sdk/v1/tasks/sent?requester=${encodeURIComponent(video.uid)}`, { cookie: sales.cookie });
    check('?requester=别人 → 403 task_not_requester',
      cross.status === 403 && cross.data.code === 'task_not_requester',
      `${cross.status} ${JSON.stringify(cross.data).slice(0, 120)}`);

    // ── 不退化 ──────────────────────────────────────────────────────────
    console.log('\n[不退化] 库行数变化符合预期');
    check('任务只新增 1 行（副本内）',
      sqlo('SELECT COUNT(*) AS n FROM tasks WHERE id=?', taskId)[0].n === 1);
  } catch (e) {
    console.error('\n验收异常：', e.stack || e.message);
    console.error('服务日志尾部：\n' + serverLog.slice(-1500));
    failCount++;
  } finally {
    child.kill('SIGTERM');
    fs.writeFileSync(cfgPath, origText);
    fs.rmSync(testDb, { force: true });
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败 / ${skipped} 跳过`);
  console.log('55 号方案：全过 → 底座通，进编排契约；任一失败 → 如实报告，不改产品代码。');
  process.exit(failCount ? 1 : 0);
})();
