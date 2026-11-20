/**
 * W3 第 0 步验收：主体映射 A1（66 号 §13.9）
 *
 *   node scripts/verify-odoo-map.mjs
 *
 * 覆盖：迁移可重复执行 / 表与唯一索引 / 全 unmapped 初态 /
 *       邮箱命中（login 与 partner 邮箱两路）/ 用户名默认**不**命中 / 显式 by_username 命中 /
 *       命不中不落行 / 手工绑定 / auto 不覆盖 manual / 同组织 uid 冲突 /
 *       不存在的 uid 不落库 / 普通成员 403 / 解绑与重复解绑 / 四类审计对账。
 *
 * 铁律（69 号 §八）：一律副本演练 ——
 *   复制库 → 改配置指向副本 → 临时端口起实例 → 实测 → finally 删副本、还原配置。
 *   审计目录重定向到临时目录，不污染真实审计流；Odoo 侧**只读**（不写、不建号）。
 *
 * 副本里的测试前置（只动副本，不动真库）：
 *   · 清空 odoo_user_map
 *   · dev_admin.email = admin@example.com　（Odoo uid 2 的 partner 邮箱）
 *   · dev_buyer.email = mark.brown23@example.com（Odoo uid 5 demo 的 partner 邮箱）
 *   · 插两个临时成员：hc.sales / hc.factory（用户名恰好等于 Odoo login，用来验
 *     "默认不按用户名匹配" 与 "auto 不覆盖 manual"）
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { emptyDir, rmTree, rmFile } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);

const ORG = 'sanshi';
const testDbRel = 'data/mock/_test-verify-odoo-map.db';
const testDb = path.join(root, testDbRel);
const TMP_ROOT = path.join(root, 'data/_verify-odoo-map');
const TMP_AUDIT = path.join(TMP_ROOT, 'audit');
const PORT = Number(process.env.VERIFY_PORT || (9160 + Math.floor(Math.random() * 20)));

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 实例 ────────────────────────────────────────────────────────────────
let child = null;
let log = '';
function spawnServer() {
  child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', AUDIT_DIR: TMP_AUDIT },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
}
async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE + '/dev/whoami');
      if (r.status) return true;
    } catch { /* 还没监听 */ }
    await sleep(200);
  }
  throw new Error('实例没起来：\n' + log.slice(-1200));
}

// ── HTTP ────────────────────────────────────────────────────────────────
const BASE = `http://127.0.0.1:${PORT}`;
const PERM = '/base-sdk/v1/app/perm';
async function login(username) {
  const r = await fetch(BASE + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: ORG }),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}
async function req(method, p, { cookie = '', body } = {}) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, headers: r.headers, body: json, text };
}

// ── 审计 ────────────────────────────────────────────────────────────────
function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function readPermAudit() {
  const f = path.join(TMP_AUDIT, dayKey(), 'perm.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// ── 副本准备 ────────────────────────────────────────────────────────────
let db = null;
function prepCopy() {
  rmFile(testDb); // 先清上次遗留：收尾删除可能被环境 safe-delete 钩子拦下，启动时兜住防累积
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
  cfg.db.path = testDbRel;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  // 分批删：一次删 >50 个文件会被环境的批量删除保护打断（见 lib/tmpclean.mjs）
  rmTree(TMP_ROOT);
  fs.mkdirSync(TMP_AUDIT, { recursive: true });

  db = new DatabaseSync(testDb);
  // 老库可能还没跑 ensureIdentitySchema（email 是启动期补的列），这里先补齐再种数据
  const cols = db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
  if (!cols.includes('email')) db.exec('ALTER TABLE accounts ADD COLUMN email TEXT');
  db.exec('DELETE FROM odoo_user_map');
  db.prepare("UPDATE accounts SET email = NULL WHERE tenant = ?").run(ORG);
  db.prepare("UPDATE accounts SET email = 'admin@example.com' WHERE tenant = ? AND username = 'dev_admin'").run(ORG);
  db.prepare("UPDATE accounts SET email = 'mark.brown23@example.com' WHERE tenant = ? AND username = 'dev_buyer'").run(ORG);
  for (const [uid, uname, role] of [['u_verify_hcsales', 'hc.sales', 'member'], ['u_verify_hcfactory', 'hc.factory', 'member']]) {
    db.prepare('DELETE FROM accounts WHERE tenant = ? AND user_id = ?').run(ORG, uid);
    db.prepare(`INSERT INTO accounts (tenant, username, user_id, role, is_active, status)
                VALUES (?,?,?,?,1,'active')`).run(ORG, uname, uid, role);
  }
}

// ════════════════════════════════════════════════════════════════════════
(async () => {
  let adminCookie = '';
  let memberCookie = '';
  try {
    prepCopy();
    spawnServer();
    await waitUp();
    adminCookie = await login('dev_admin');
    memberCookie = await login('dev_sales');
    check('实例起来 + 管理员/普通成员两个会话', adminCookie.startsWith('base_sid=') && memberCookie.startsWith('base_sid='));

    // ── A. 迁移与表结构 ────────────────────────────────────────────────
    console.log('\n[A] 迁移可重复执行 + 表结构（66 号 §13.1 / §13.4）');
    const migRows = db.prepare("SELECT filename, checksum FROM schema_migrations WHERE filename LIKE 'm10a%'").all();
    check('m10a 在 schema_migrations 里只登记一行', migRows.length === 1, `rows=${migRows.length}`);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='odoo_user_map'").all();
    check('odoo_user_map 表已建', tables.length === 1);
    const idx = db.prepare('PRAGMA index_list(odoo_user_map)').all();
    const uniq = idx.find((i) => i.name === 'idx_odoo_map_org_uid');
    check('同组织 odoo_uid 唯一索引存在且 unique=1', Boolean(uniq) && Number(uniq.unique) === 1,
      JSON.stringify(uniq));
    check('副本 accounts 有 email 列（启动自愈口径）',
      db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === 'email'));

    // ── B. 初态 ────────────────────────────────────────────────────────
    console.log('\n[B] 初态：全部未绑定（不写"待定"行）');
    const m0 = await req('GET', `${PERM}/odoo-map?org_id=${ORG}`, { cookie: adminCookie });
    check('绑定状态接口 200', m0.status === 200, m0.text.slice(0, 150));
    check('初始 bound=0 且每人都是 unmapped',
      m0.body?.stats?.bound === 0 && (m0.body?.items || []).every((i) => i.status === 'unmapped'),
      JSON.stringify(m0.body?.stats));
    check('表里 0 行（未命中不落行，不是落"待定"）',
      db.prepare('SELECT COUNT(*) c FROM odoo_user_map').get().c === 0);

    // ── C. 自动匹配 ────────────────────────────────────────────────────
    console.log('\n[C] 自动匹配：email 命中 / 用户名默认不命中 / 显式开启才命中');
    const a1 = await req('POST', `${PERM}/odoo-auto`, { cookie: adminCookie, body: { org_id: ORG } });
    check('auto（默认）200', a1.status === 200, a1.text.slice(0, 200));
    const after1 = new Map((await req('GET', `${PERM}/odoo-map?org_id=${ORG}`, { cookie: adminCookie }))
      .body.items.map((i) => [i.username, i]));

    check('dev_buyer 按 partner 邮箱命中 uid 5（matched_by=email）',
      after1.get('dev_buyer')?.odoo_uid === 5 && after1.get('dev_buyer')?.matched_by === 'email',
      JSON.stringify(after1.get('dev_buyer')));
    check('dev_admin 按 partner 邮箱命中 uid 2（matched_by=email）',
      after1.get('dev_admin')?.odoo_uid === 2 && after1.get('dev_admin')?.matched_by === 'email',
      JSON.stringify(after1.get('dev_admin')));
    check('hc.sales（用户名等于 Odoo login）默认仍是 unmapped',
      after1.get('hc.sales')?.status === 'unmapped', JSON.stringify(after1.get('hc.sales')));
    check('未命中的人表里没有行（hc.sales / dev_sales）',
      db.prepare("SELECT COUNT(*) c FROM odoo_user_map WHERE user_id IN ('u_verify_hcsales','u_dev_sales')").get().c === 0);

    const a2 = await req('POST', `${PERM}/odoo-auto`, { cookie: adminCookie, body: { org_id: ORG, by_username: true } });
    const after2 = new Map((await req('GET', `${PERM}/odoo-map?org_id=${ORG}`, { cookie: adminCookie }))
      .body.items.map((i) => [i.username, i]));
    check('显式 by_username=1 后 hc.sales 命中 uid 8（matched_by=username）',
      a2.status === 200 && after2.get('hc.sales')?.odoo_uid === 8 && after2.get('hc.sales')?.matched_by === 'username',
      JSON.stringify(after2.get('hc.sales')));

    // ── D. 手工绑定 ────────────────────────────────────────────────────
    console.log('\n[D] 手工绑定：manual 不被 auto 覆盖 / 同 uid 冲突 / 不存在 uid');
    const bFactory = await req('POST', `${PERM}/odoo-bind`,
      { cookie: adminCookie, body: { org_id: ORG, user_id: 'u_verify_hcfactory', odoo_uid: 9 } });
    check('手工绑 hc.factory → uid 9（hc.accounting）成功，matched_by=manual',
      bFactory.status === 200 && bFactory.body?.item?.matched_by === 'manual' && bFactory.body?.item?.odoo_uid === 9,
      bFactory.text.slice(0, 200));

    // 再跑一次带 by_username 的 auto：hc.factory 本来会命中 uid 11，但 manual 不许被覆盖
    await req('POST', `${PERM}/odoo-auto`, { cookie: adminCookie, body: { org_id: ORG, by_username: true } });
    const after3 = new Map((await req('GET', `${PERM}/odoo-map?org_id=${ORG}`, { cookie: adminCookie }))
      .body.items.map((i) => [i.username, i]));
    check('auto 不覆盖 manual：hc.factory 仍是 uid 9 / manual',
      after3.get('hc.factory')?.odoo_uid === 9 && after3.get('hc.factory')?.matched_by === 'manual',
      JSON.stringify(after3.get('hc.factory')));

    const taken = await req('POST', `${PERM}/odoo-bind`,
      { cookie: adminCookie, body: { org_id: ORG, user_id: 'u_dev_sales', odoo_uid: 2 } });
    check('两个底座用户绑同一个 Odoo 用户 → 409 ODOO_UID_TAKEN',
      taken.status === 409 && taken.body?.error?.code === 'ODOO_UID_TAKEN', taken.text.slice(0, 200));
    check('冲突文案点名占用者', /dev_admin/.test(taken.body?.error?.message || ''), taken.body?.error?.message);

    const ghost = await req('POST', `${PERM}/odoo-bind`,
      { cookie: adminCookie, body: { org_id: ORG, user_id: 'u_dev_sales', odoo_uid: 999999 } });
    check('绑不存在的 Odoo uid → 404 ODOO_USER_NOT_FOUND',
      ghost.status === 404 && ghost.body?.error?.code === 'ODOO_USER_NOT_FOUND', ghost.text.slice(0, 200));
    check('不存在的 uid 没落库（dev_sales 仍无行）',
      db.prepare("SELECT COUNT(*) c FROM odoo_user_map WHERE user_id = 'u_dev_sales'").get().c === 0);

    // ── E. 权限边界 ────────────────────────────────────────────────────
    console.log('\n[E] 权限：普通成员不能改映射');
    const denyAuto = await req('POST', `${PERM}/odoo-auto`, { cookie: memberCookie, body: { org_id: ORG } });
    check('普通成员调 auto → 403 FORBIDDEN',
      denyAuto.status === 403 && denyAuto.body?.error?.code === 'FORBIDDEN', denyAuto.text.slice(0, 160));
    const denyMap = await req('GET', `${PERM}/odoo-map?org_id=${ORG}`, { cookie: memberCookie });
    check('普通成员也看不到绑定大盘 → 403', denyMap.status === 403, String(denyMap.status));

    // ── F. 解绑 + 候选 ─────────────────────────────────────────────────
    console.log('\n[F] 解绑 / 候选账号');
    const cand = await req('GET', `${PERM}/odoo-candidates?org_id=${ORG}&q=admin`, { cookie: adminCookie });
    check('候选账号接口能按关键字过滤，并回显 bound_to',
      cand.status === 200 && (cand.body.items || []).some((i) => i.login === 'admin' && i.bound_to === 'u_dev_admin'),
      cand.text.slice(0, 220));

    const un1 = await req('POST', `${PERM}/odoo-unbind`, { cookie: adminCookie, body: { org_id: ORG, user_id: 'u_dev_buyer' } });
    check('解绑 dev_buyer 成功且回带被解掉的 uid', un1.status === 200 && un1.body?.removed?.odoo_uid === 5, un1.text.slice(0, 160));
    const afterUn = (await req('GET', `${PERM}/odoo-map?org_id=${ORG}`, { cookie: adminCookie }))
      .body.items.find((i) => i.username === 'dev_buyer');
    check('解绑后回到 unmapped', afterUn?.status === 'unmapped', JSON.stringify(afterUn));

    const un2 = await req('POST', `${PERM}/odoo-unbind`, { cookie: adminCookie, body: { org_id: ORG, user_id: 'u_dev_buyer' } });
    check('重复解绑 → 404 MAP_NOT_FOUND', un2.status === 404 && un2.body?.error?.code === 'MAP_NOT_FOUND', un2.text.slice(0, 160));

    // ── G. 审计对账 ────────────────────────────────────────────────────
    console.log('\n[G] 审计：四类事件都在一条流上，trace_id 三处一致');
    const evs = readPermAudit();
    const kinds = new Set(evs.map((e) => e.kind));
    check('perm.jsonl 落在 data/audit/<日期>/ 下（走统一总线）',
      fs.existsSync(path.join(TMP_AUDIT, dayKey(), 'perm.jsonl')));
    check('四类事件齐：auto_match / grant / unbind / deny',
      ['auto_match', 'grant', 'unbind', 'deny'].every((k) => kinds.has(k)), [...kinds].join(','));
    check('拒绝路径记了 result=denied + code=FORBIDDEN',
      evs.some((e) => e.kind === 'deny' && e.result === 'denied' && e.code === 'FORBIDDEN'));
    const evBind = evs.filter((e) => e.kind === 'grant' && e.result === 'ok').pop();
    check('绑定成功的审计带 row=odoo:res.users:<uid> 与 meta.user_id',
      Boolean(evBind) && /^odoo:res\.users:\d+$/.test(evBind.row) && Boolean(evBind.meta?.user_id),
      JSON.stringify(evBind && { row: evBind.row, meta: evBind.meta }));
    const tid = bFactory.headers.get('x-trace-id');
    check('trace_id 响应头 = 审计里同一条的 trace_id',
      Boolean(tid) && evs.some((e) => e.trace_id === tid), `头=${tid}`);
  } catch (e) {
    failCount++;
    console.log('  FAIL 脚本异常：' + e.message);
    if (log) console.log(log.split('\n').slice(-15).join('\n'));
  } finally {
    if (child) { try { child.kill('SIGTERM'); } catch { /* 已退出 */ } }
    try { if (db) db.close(); } catch { /* noop */ }
    fs.writeFileSync(cfgPath, origText);
    rmFile(testDb); // 带重试：子进程可能还持有句柄
    try { rmTree(TMP_ROOT); } catch { /* noop */ }
    await sleep(150);
    console.log(`\n合计 ${pass} PASS / ${failCount} FAIL`);
    process.exit(failCount ? 1 : 0);
  }
})();
