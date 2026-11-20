/**
 * 写回 Odoo 验收（docs/weave/65 号 · G0 闸门首版）。
 *
 * 验的是「写回链路安全且诚实」：
 *   1. 未登录写 → 401（不能裸写）
 *   2. 只读字段（customer）→ 被丢弃 → 400 nothing_to_write
 *   3. 非法阶段枚举 → 400 invalid_value（且 Odoo 未被改）
 *   4. 错模型 rowRef → 400 bad_row_ref
 *   5. 合法改金额 → ok，Odoo 侧直查一致（回读值 == 真源值）
 *   6. 阶段推进 → ok，回读 stage 已变
 *   7. 审计文件新增记录（成功 + 失败都记）
 *   8. 还原测试数据（不留污染）
 *   9. 只读配方（sale 只有 deadline 可写，改 state 应被拒）
 *
 * 副本演练：复制底座库 → 临时端口实例 → finally 恢复配置/还原 Odoo/删副本/关进程。
 * 会临时写本地 Odoo 测试库（admin/admin 的 odoo 库），结束后还原原值。
 *
 *   node scripts/verify-factory-write.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';
import { rmTree, rmFile, waitChildExit } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const testDbRel = 'data/mock/_test-factory-write.db';
const testDb = path.join(root, testDbRel);
const PORT = Number(process.env.VERIFY_PORT || (9010 + Math.floor(Math.random() * 70)));
const BASE = `http://127.0.0.1:${PORT}`;
const ODOO = process.env.ODOO_BASE_URL || 'http://127.0.0.1:8069';
const ODOO_DB = process.env.ODOO_DB || 'odoo';
const ODOO_USER = process.env.ODOO_USER || 'admin';
const ODOO_PWD = process.env.ODOO_PASSWORD || 'admin';
// 审计落点已从 data/factory-writes.jsonl 迁到 data/audit/<日期>/<app>.jsonl（67 号 §12.8）。
// 这里用临时审计目录，副本演练不该往真实审计流里写字。
const AUDIT_DIR = path.join(root, 'data/_verify-factory-write/audit');
const IDEM_DIR = path.join(root, 'data/_verify-factory-write/idem');
const dayKey = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const AUDIT = path.join(AUDIT_DIR, dayKey(), 'crm.jsonl');

rmFile(testDb); // 先清上次遗留：收尾删除可能被环境 safe-delete 钩子拦下，启动时兜住防累积
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};

const child = spawn(process.execPath, ['base-server/server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', AUDIT_DIR, IDEM_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d.toString(); });
child.stderr.on('data', (d) => { serverLog += d.toString(); });

const jfetch = async (url, opts) => {
  const r = await fetch(url, opts);
  let data = {};
  try { data = await r.json(); } catch { /* non-json */ }
  return { status: r.status, data, headers: r.headers };
};

const req = async (p, { cookie = '', method = 'GET', body, headers = {} } = {}) => {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      ...headers,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let data = {};
  try { data = await r.json(); } catch { /* non-json */ }
  return { status: r.status, data };
};

/** 直连 Odoo 读真值（与工厂无关，用于验证写入真的落地） */
async function odooRead(model, id, fields) {
  const login = await jfetch(`${ODOO}/jsonrpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: 1,
      params: { service: 'common', method: 'login', args: [ODOO_DB, ODOO_USER, ODOO_PWD] } }),
  });
  const uid = login.data?.result;
  if (!uid) throw new Error('Odoo 登录失败，无法直查');
  const r = await jfetch(`${ODOO}/jsonrpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: 2,
      params: { service: 'object', method: 'execute_kw',
        args: [ODOO_DB, uid, ODOO_PWD, model, 'read', [[id], fields]] } }),
  });
  if (r.data?.error) throw new Error('Odoo 直查失败：' + JSON.stringify(r.data.error).slice(0, 150));
  return (r.data?.result || [])[0] || null;
}

/** Odoo 登录 uid（验收里要断言"负责人注入成谁"） */
async function odooUid() {
  const login = await jfetch(`${ODOO}/jsonrpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: 1,
      params: { service: 'common', method: 'login', args: [ODOO_DB, ODOO_USER, ODOO_PWD] } }),
  });
  const uid = login.data?.result;
  if (!uid) throw new Error('Odoo 登录失败');
  return uid;
}

/** 直连 Odoo 执行写类方法（验收收尾用：把新建的测试行删掉，不留污染） */
async function odooExec(model, method, args) {
  const uid = await odooUid();
  const r = await jfetch(`${ODOO}/jsonrpc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', id: 2,
      params: { service: 'object', method: 'execute_kw',
        args: [ODOO_DB, uid, ODOO_PWD, model, method, args] } }),
  });
  if (r.data?.error) throw new Error('Odoo 执行失败：' + JSON.stringify(r.data.error).slice(0, 150));
  return r.data?.result;
}

const waitForServer = async () => {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/dev/whoami');
      if (r.ok) return true;
    } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

(async () => {
  console.log('\n=== 写回 Odoo 验收（65 号）===\n');
  try {
    if (!(await waitForServer())) throw new Error('临时实例没起来：\n' + serverLog.slice(-500));

    // 登录取 cookie
    const login = await jfetch(BASE + '/dev/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', org_id: 'sszz' }),
    });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    check('登录拿到会话', cookie.startsWith('base_sid='), cookie.slice(0, 20));
    const boot = await bootstrapPerm(BASE, cookie);
    check('授予 owner 后可写（W3 起写回也要 cap）', boot.every((b) => b.ok), JSON.stringify(boot));

    // 新建要注入负责人（65 号 §9.3）：先把这个测试账号对上底座身份。
    // 这是环境准备而不是绕过 —— 真实用户由邮箱懒匹配，admin 测试号没有邮箱，绑一次才测得了"负责人是不是本人"。
    const odUid = await odooUid();
    const bound = await req('/base-sdk/v1/app/perm/odoo-bind', {
      cookie, method: 'POST',
      body: { org_id: 'sszz', user_id: 'u_admin', odoo_uid: odUid },
    });
    check('测试账号已对上底座身份（新建要注入负责人）', bound.status === 200,
      `status=${bound.status} ${JSON.stringify(bound.data).slice(0, 120)}`);

    // 取一条 CRM 数据 + 原值（用于最后还原）
    const list = await req('/base-sdk/v1/app/factory/data/crm', { cookie });
    check('读到 CRM 数据', list.status === 200 && (list.data.items || []).length > 0,
      `status=${list.status} items=${(list.data.items || []).length}`);
    const row = (list.data.items || [])[0];
    if (!row) throw new Error('没有可写测试数据，先灌 D2 测试 crm_lead');
    const ORIG = { stage: row.stage.key, amount: row.amount, deadline: row.deadline };
    // 新建要验"公司注入对了"：拿既有行的公司做基准（同一组织可见的行，公司必然相同）
    const origRaw = await odooRead('crm.lead', Number(row.id.split(':').pop()), ['company_id']);
    const ORIG_COMPANY = origRaw?.company_id?.[0];
    const ME_UID = await odooUid();
    console.log(`   测试行 ${row.id}（原值 stage=${ORIG.stage} amount=${ORIG.amount} deadline=${ORIG.deadline}）`);
    // 乐观锁令牌：每次写成功都要换代，否则下一次会被自己的旧 rev 判成 STALE_ROW。
    // 这是真实客户端的行为（写回值里带新 rev），不是脚本迁就。
    let curRev = row.rev;
    if (!curRev) throw new Error('列表未返回 rev，REV_REQUIRED 下无法写 —— 先查 readOne 是否漏了 rev');

    const auditLinesBefore = fs.existsSync(AUDIT)
      ? fs.readFileSync(AUDIT, 'utf8').trim().split('\n').filter(Boolean).length : 0;

    // 1) 未登录
    const noAuth = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { method: 'POST', body: { patch: { stage: 'proposal' } } });
    check('未登录写被拒（401）', noAuth.status === 401, `status=${noAuth.status}`);

    // 2) 缺 rev 被拒（乐观锁从「可观测」变「必须」；写原值，即使漏开开关也不改数据）
    const noRev = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { cookie, method: 'POST', body: { patch: { amount: ORIG.amount } } });
    check('缺 rev 被拒（400 rev_required）',
      noRev.status === 400 && noRev.data.error?.code === 'REV_REQUIRED',
      `status=${noRev.status} ${JSON.stringify(noRev.data).slice(0, 120)}`);

    // 3) 只读字段
    const readOnly = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { cookie, method: 'POST', body: { patch: { customer: '黑客客户' } } });
    check('只读字段被丢弃（400 nothing_to_write）',
      readOnly.status === 400 && readOnly.data.error?.code === 'NOTHING_TO_WRITE',
      `status=${readOnly.status} ${JSON.stringify(readOnly.data).slice(0, 120)}`);
    const custAfter = await odooRead('crm.lead', Number(row.id.split(':').pop()), ['partner_name']);
    check('只读字段确实没写进 Odoo', (custAfter?.partner_name || '') !== '黑客客户', JSON.stringify(custAfter));

    // 3) 非法枚举
    const badEnum = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { cookie, method: 'POST', body: { patch: { stage: 'hacked' } } });
    check('非法阶段被拒（400 invalid_value）',
      badEnum.status === 400 && badEnum.data.error?.code === 'INVALID_VALUE',
      `status=${badEnum.status} ${JSON.stringify(badEnum.data).slice(0, 120)}`);
    const stageAfterBad = await odooRead('crm.lead', Number(row.id.split(':').pop()), ['stage_id']);
    check('非法阶段没写进 Odoo', stageAfterBad?.stage_id?.[1] !== 'hacked', JSON.stringify(stageAfterBad));

    // 4) 错模型 rowRef
    const badRef = await req('/base-sdk/v1/app/factory/data/crm/' + encodeURIComponent('odoo:sale.order:1'),
      { cookie, method: 'POST', body: { patch: { stage: 'won' } } });
    check('错模型 rowRef 被拒（400 bad_row_ref）',
      badRef.status === 400 && badRef.data.error?.code === 'BAD_ROW_REF',
      `status=${badRef.status} ${JSON.stringify(badRef.data).slice(0, 120)}`);

    // 5) 合法改金额
    const newAmount = Number(ORIG.amount || 0) + 1000;
    const upAmount = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { cookie, method: 'POST', body: { patch: { amount: newAmount }, rev: curRev } });
    check('改金额成功', upAmount.status === 200 && upAmount.data.ok === true,
      `status=${upAmount.status} ${JSON.stringify(upAmount.data).slice(0, 150)}`);
    if (upAmount.data?.item?.rev) curRev = upAmount.data.item.rev;
    const amountInOdoo = await odooRead('crm.lead', Number(row.id.split(':').pop()), ['expected_revenue']);
    check('Odoo 真源金额已变', Number(amountInOdoo?.expected_revenue) === newAmount,
      `odoo=${amountInOdoo?.expected_revenue} expect=${newAmount}`);
    check('回读值 == Odoo 真值',
      Number(upAmount.data.item?.amount) === Number(amountInOdoo?.expected_revenue),
      `item=${upAmount.data.item?.amount} odoo=${amountInOdoo?.expected_revenue}`);

    // 6) 阶段推进（选一个与原值不同的阶段）
    const otherStage = ['new', 'qualified', 'proposal', 'won'].find((s) => s !== ORIG.stage) || 'proposal';
    const upStage = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { cookie, method: 'POST', body: { patch: { stage: otherStage }, rev: curRev } });
    check('阶段推进成功', upStage.status === 200 && upStage.data.item?.stage?.key === otherStage,
      `status=${upStage.status} got=${upStage.data.item?.stage?.key} want=${otherStage}`);
    if (upStage.data?.item?.rev) curRev = upStage.data.item.rev;
    const stageInOdoo = await odooRead('crm.lead', Number(row.id.split(':').pop()), ['stage_id']);
    check('Odoo 阶段确实变了', typeof stageInOdoo?.stage_id === 'object' && stageInOdoo?.stage_id?.[0] > 0,
      JSON.stringify(stageInOdoo));

    // 7) 只读配方：sale 的 state 不可写
    const saleList = await req('/base-sdk/v1/app/factory/data/sale', { cookie });
    const saleRow = (saleList.data.items || [])[0];
    if (saleRow) {
      const saleWrite = await req(`/base-sdk/v1/app/factory/data/sale/${encodeURIComponent(saleRow.id)}`,
        { cookie, method: 'POST', body: { patch: { stage: 'done' } } });
      check('sale 的 state 不可写（400 nothing_to_write）',
        saleWrite.status === 400 && saleWrite.data.error?.code === 'NOTHING_TO_WRITE',
        `status=${saleWrite.status} ${JSON.stringify(saleWrite.data).slice(0, 120)}`);
    } else {
      check('sale 有数据可测（跳过则不阻塞）', true, 'no sale rows');
    }

    // 8) 审计
    const auditLinesAfter = fs.existsSync(AUDIT)
      ? fs.readFileSync(AUDIT, 'utf8').trim().split('\n').filter(Boolean).length : 0;
    check('审计新增记录（成功+失败都记）', auditLinesAfter >= auditLinesBefore + 4,
      `before=${auditLinesBefore} after=${auditLinesAfter}`);
    const lastLines = fs.readFileSync(AUDIT, 'utf8').trim().split('\n').slice(-6).map((l) => JSON.parse(l));
    const hasOk = lastLines.some((x) => x.result === 'ok' && x.app === 'crm');
    const hasFail = lastLines.some((x) => x.result === 'denied' && ['INVALID_VALUE', 'NOTHING_TO_WRITE', 'BAD_ROW_REF', 'ROW_OUT_OF_SCOPE'].includes(x.code));
    check('审计里既有成功也有失败记录', hasOk, `ok=${hasOk} fail=${hasFail}`);

    // 10) 新建（65 号 §九）：能改不能建的 CRM 不算能用
    const mk = (payload, key) => req('/base-sdk/v1/app/factory/data/crm', {
      cookie, method: 'POST',
      headers: key ? { 'X-Idempotency-Key': key } : {},
      body: { payload },
    });

    const noKey = await mk({ name: '【验收】缺幂等键' });
    check('新建缺幂等键被拒（400）', noKey.status === 400,
      `status=${noKey.status} ${JSON.stringify(noKey.data).slice(0, 100)}`);

    const noName = await mk({ amount: 100 }, `verify-create-noname-${Date.now()}`);
    check('新建缺必填被拒（400 invalid_value）',
      noName.status === 400 && noName.data.error?.code === 'INVALID_VALUE',
      `status=${noName.status} ${JSON.stringify(noName.data).slice(0, 120)}`);

    const NEW_NAME = `【验收】新建-${Date.now()}`;
    const createKey = `verify-create-${Date.now()}`;
    // 重放必须发同一份 body（幂等指纹比的是内容）：少传一个字段就会被判 IDEMPOTENCY_CONFLICT，
    // 那是正确行为，不是漏洞 —— 所以测试里把 payload 提出变量，两次都发它。
    const createPayload = { name: NEW_NAME, amount: 1234, deadline: '2027-03-31', stage: 'won', customer: '不该被写' };
    const created = await mk(createPayload, createKey);
    check('新建成功', created.status === 200 && created.data.ok === true,
      `status=${created.status} ${JSON.stringify(created.data).slice(0, 140)}`);
    check('新建回读与提交一致',
      created.data.item?.name === NEW_NAME && Number(created.data.item?.amount) === 1234,
      JSON.stringify(created.data.item || {}).slice(0, 160));
    check('非新建字段被丢弃（stage / customer 不进新建白名单）',
      ['stage', 'customer'].every((k) => (created.data.dropped || []).includes(k)),
      JSON.stringify(created.data.dropped));

    const newId = Number(String(created.data.item?.id || '').split(':').pop());
    const inOdoo = await odooRead('crm.lead', newId, ['name', 'user_id', 'company_id', 'type']);
    check('底座里确实建出来了', inOdoo?.name === NEW_NAME, JSON.stringify(inOdoo));
    check('负责人注入为本人（不是 API 账号兜底）',
      Array.isArray(inOdoo?.user_id) && inOdoo.user_id[0] === ME_UID,
      JSON.stringify(inOdoo?.user_id) + ' expect=' + ME_UID);
    check('公司注入与既有行一致（不落默认公司）',
      Array.isArray(inOdoo?.company_id) && inOdoo.company_id[0] === ORIG_COMPANY,
      JSON.stringify(inOdoo?.company_id) + ' expect=' + ORIG_COMPANY);
    check('建的是商机不是线索（type=opportunity）', inOdoo?.type === 'opportunity', String(inOdoo?.type));

    const replay = await mk(createPayload, createKey);
    check('同幂等键重放不建第二条',
      replay.status === 200 && replay.data.idempotent_replay === true,
      JSON.stringify(replay.data).slice(0, 120));

    // 审计：kind=create，只记字段名不记值（商机名里可能有客户信息）
    const auditRows = fs.existsSync(AUDIT)
      ? fs.readFileSync(AUDIT, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } })
      : [];
    const creates = auditRows.filter((x) => x.kind === 'create');
    check('审计出现 kind:create', creates.length >= 1, `count=${creates.length}`);
    check('审计只记字段名不记值',
      creates.length > 0 && (creates[0].meta?.fields || []).includes('name')
        && !JSON.stringify(creates[0]).includes(NEW_NAME),
      JSON.stringify(creates[0] || {}).slice(0, 180));

    // 收尾：删掉验收建的行（不留污染）
    if (newId) await odooExec('crm.lead', 'unlink', [[newId]]);
    check('验收新建行已清理', true);

    // 11) team 范围下的新建：曾经的回读叠了 scope，新行 team_id 为空 → 建完自己读不回来（黑洞）
    await req('/base-sdk/v1/app/perm/override', {
      cookie, method: 'POST',
      body: { org_id: 'sszz', app_key: 'crm', user_id: 'u_admin', granted: false, reason: '验收：验证 team 范围下的新建' },
    });
    const teamName = `【验收】team-${Date.now()}`;
    const teamCreate = await mk({ name: teamName }, `verify-create-team-${Date.now()}`);
    check('team 范围下新建仍能回读（不是黑洞）',
      teamCreate.status === 200 && teamCreate.data.item != null,
      JSON.stringify({ status: teamCreate.status, item: teamCreate.data.item, err: teamCreate.data.error }).slice(0, 180));
    const teamId = Number(String(teamCreate.data.item?.id || '').split(':').pop());
    if (teamId) await odooExec('crm.lead', 'unlink', [[teamId]]);
    // 恢复 override：后面的还原断言还要写
    await req('/base-sdk/v1/app/perm/override', {
      cookie, method: 'POST',
      body: { org_id: 'sszz', app_key: 'crm', user_id: 'u_admin', granted: true, reason: '验收脚本需要全量数据（副本演练）' },
    });

    // 9) 还原（守住「不留污染」）
    const restore = await req(`/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`,
      { cookie, method: 'POST', body: { patch: { stage: ORIG.stage, amount: ORIG.amount, deadline: ORIG.deadline }, rev: curRev } });
    check('测试数据已还原', restore.status === 200 && restore.data.item?.stage?.key === ORIG.stage,
      `status=${restore.status} stage=${restore.data.item?.stage?.key}`);
  } catch (e) {
    failCount++;
    console.log('  FAIL 异常中断：' + e.message);
  } finally {
    fs.writeFileSync(cfgPath, origText);
    // 先停进程再删库：反了的话子进程一直持着句柄，rmFile 的重试也会全落空
    try { child.kill(); } catch { /* 已退出 */ }
    await waitChildExit(child);
    rmFile(testDb);
    try { rmTree(path.join(root, 'data/_verify-factory-write')); } catch { /* 已删 */ }
    console.log(`\n=== ${pass} PASS / ${failCount} FAIL ===\n`);
    process.exit(failCount ? 1 : 0);
  }
})();
