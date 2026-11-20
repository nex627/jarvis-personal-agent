/**
 * W2 验收：应用接入基线（67 号 §九 + §十二 落地口径）
 *
 *   node scripts/verify-baseline.mjs
 *
 * 覆盖：审计流 / 幂等 / 乐观锁 / manifest 三方对账 / 健康检查 / 熔断 / 限流 /
 *       截断与搜索 / 导出上限 / 错误口径不收厂商原文 / 迁移执行器。
 *
 * 铁律（69 号 §八 / 交接提示词）：一律副本演练 ——
 *   复制库 → 改配置指向副本 → 临时端口起实例 → 实测 → finally 删副本、还原配置。
 *   不碰 8787，不碰真库。审计与幂等目录也重定向到临时目录，不污染真实审计流。
 *
 * 三个实例分三段跑，各管一件事，互不污染进程内状态（熔断器是进程级的）：
 *   主实例（正常底座）→ 坏底座实例（熔断/降级）→ 低限流实例（429）
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapPerm } from './lib/perm-bootstrap.mjs';
import { rmTree, rmFile } from './lib/tmpclean.mjs';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);

const testDbRel = 'data/mock/_test-verify-baseline.db';
const testDb = path.join(root, testDbRel);

const TMP_ROOT = path.join(root, 'data/_verify-baseline');
const TMP_AUDIT = path.join(TMP_ROOT, 'audit');
const TMP_IDEM = path.join(TMP_ROOT, 'idem');
const TMP_SQL = path.join(TMP_ROOT, 'sql');

/** 临时应用：manifest 声明一个底座不存在的字段，用来验运行时对账 */
const TMP_APP_KEY = '_tmp_r2_verify';
const TMP_FILES = [
  path.join(root, 'recipes', `${TMP_APP_KEY}.json`),
  path.join(root, 'base-server/connectors/odoo', `${TMP_APP_KEY}.json`),
  path.join(root, 'recipes', `${TMP_APP_KEY}.manifest.json`),
];

// 端口不能靠随机数：撞上本机别的服务时子进程 EADDRINUSE 直接死，
// 表现成「实例没起来」再空转 24 秒（2026-11-18 串跑时踩过两次）。改成先探空闲端口。
let PORT_MAIN = 0;
let PORT_DOWN = 0;
let PORT_RATE = 0;

/** 探一个当前空闲的本地端口（探完立刻释放，不占住） */
function freePort() {
  return new Promise((resolve, reject) => {
    let tries = 0;
    const attempt = () => {
      const p = 9120 + Math.floor(Math.random() * 160);
      const srv = net.createServer();
      srv.once('error', () => { srv.close(); if (++tries > 40) reject(new Error('找不到空闲端口')); else attempt(); });
      srv.once('listening', () => srv.close(() => resolve(p)));
      srv.listen(p, '127.0.0.1');
    };
    attempt();
  });
}
async function pickPorts() {
  const used = new Set();
  while (used.size < 3) used.add(Number(process.env.VERIFY_PORT || await freePort()));
  const [a, b, c] = [...used];
  PORT_MAIN = Number(process.env.VERIFY_PORT || a);
  PORT_DOWN = PORT_MAIN === a ? b : a;
  PORT_RATE = PORT_DOWN === c ? b : c;
  if (PORT_RATE === PORT_MAIN || PORT_RATE === PORT_DOWN) PORT_RATE = PORT_DOWN + 1;
}

let pass = 0;
let failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { failCount++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 实例管理 ─────────────────────────────────────────────────────────────
const children = [];
function spawnServer(port, extraEnv = {}) {
  const rec = { child: null, log: '' };
  rec.child = spawn(process.execPath, ['base-server/server.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      AUDIT_DIR: TMP_AUDIT,
      IDEM_DIR: TMP_IDEM,
      HEALTH_TTL_MS: '0',
      RATE_USER_READ: '1000',
      RATE_ORG_WRITE: '1000',
      MAX_EXPORT_ROWS: '3',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  rec.child.stdout.on('data', (d) => { rec.log += d; });
  rec.child.stderr.on('data', (d) => { rec.log += d; });
  children.push(rec);
  return rec;
}
async function waitUp(base, rec) {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(base + '/dev/whoami');
      if (r.status) return true;
    } catch { /* 还没监听 */ }
    await sleep(200);
  }
  throw new Error(`实例 ${base} 没起来：\n` + rec.log.slice(-1500));
}
function killChild(rec) {
  try { rec.child.kill('SIGTERM'); } catch { /* 已退出 */ }
}
function killAll() { for (const r of children) killChild(r); }

// ── HTTP ────────────────────────────────────────────────────────────────
let BASE = ''; // 由 pickPorts() 之后赋值（三个实例各用一个，见 PORT_MAIN/DOWN/RATE）
let cookie = '';

async function req(method, p, opt = {}) {
  const { body, headers = {}, noAuth = false } = opt;
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie && !noAuth) h.cookie = cookie;
  const r = await fetch(BASE + p, {
    method, headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, headers: r.headers, body: json, text };
}
const get = (p, o) => req('GET', p, o);
const post = (p, body, o = {}) => req('POST', p, { ...o, body });

async function login(base, username = 'admin', orgId = 'sszz') {
  const r = await fetch(base + '/dev/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, org_id: orgId }),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

// ── 审计读取（从临时审计目录读，与实例同一份口径）───────────────────────
function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function readAudit(app) {
  const dir = path.join(TMP_AUDIT, dayKey());
  if (!fs.existsSync(dir)) return [];
  const re = new RegExp(`^${app}(\\.\\d+)?\\.jsonl$`);
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => re.test(n)).sort()) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (line.trim()) out.push(JSON.parse(line));
    }
  }
  return out;
}
const lastOf = (app, pred) => readAudit(app).filter(pred).pop() || null;

// ── 迁移执行器（子进程跑 CLI，走副本库）─────────────────────────────────
function migrateCli(args) {
  const r = spawnSync(process.execPath, ['base-server/migrate.mjs', ...args], { cwd: root, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const copySqlDir = () => {
  rmTree(TMP_SQL); // 分批删，见 lib/tmpclean.mjs
  fs.mkdirSync(TMP_SQL, { recursive: true });
  for (const f of fs.readdirSync(path.join(root, 'sql'))) {
    fs.copyFileSync(path.join(root, 'sql', f), path.join(TMP_SQL, f));
  }
};

// ══════════════════════════════════════════════════════════════════════════
(async () => {
  try {
    await pickPorts();
    BASE = `http://127.0.0.1:${PORT_MAIN}`;
    // ── 副本准备 ────────────────────────────────────────────────────────
    rmFile(testDb); // 先清上次遗留：收尾删除可能被环境 safe-delete 钩子拦下，启动时兜住防累积
fs.copyFileSync(path.join(root, cfg.db.path), testDb);
    const srcSize = fs.statSync(path.join(root, cfg.db.path)).size;
    const dstSize = fs.statSync(testDb).size;
    if (!dstSize || dstSize !== srcSize) throw new Error(`副本复制不完整：源=${srcSize}B 副本=${dstSize}B`);
    cfg.db.path = testDbRel;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
    rmTree(TMP_ROOT);
    fs.mkdirSync(TMP_AUDIT, { recursive: true });
    fs.mkdirSync(TMP_IDEM, { recursive: true });

    const main = spawnServer(PORT_MAIN);
    await waitUp(BASE, main);
    cookie = await login(BASE);
    await bootstrapPerm(BASE, cookie);
    check('主实例起来 + 登录拿到会话', cookie.startsWith('base_sid='), cookie);
    check('启动自检未被 R1/R2/策略 拦下（有一行 factory= 通过）', /factory=R1\/R2\/策略 自检通过/.test(main.log),
      main.log.split('\n').filter((l) => /factory|自检|拒绝启动/.test(l)).join(' | ').slice(0, 300));

    // ══════════════════════════════════════════════════════════════════
    console.log('\n[A] 审计流与 trace_id（67 号 §一 / §九.1,2,14）');
    const list = await get('/base-sdk/v1/app/factory/data/crm');
    check('取数 200', list.status === 200, `status=${list.status} ${list.text.slice(0, 120)}`);
    const items = (list.body && list.body.items) || [];
    check('读到 5 条测试商机', items.length === 5, `实际=${items.length}`);
    check('每行带 rev（= 底座 write_date）', items.every((i) => typeof i.rev === 'string' && i.rev.length >= 10),
      JSON.stringify(items[0] && items[0].rev));

    const readEv = lastOf('crm', (e) => e.kind === 'read');
    check('读请求也写审计（kind=read）', Boolean(readEv && readEv.result === 'ok'), JSON.stringify(readEv && readEv.kind));
    check('审计按请求一条，meta.count = 返回行数', readEv && readEv.meta && readEv.meta.count === items.length,
      `count=${readEv && readEv.meta && readEv.meta.count} items=${items.length}`);
    const hTrace = list.headers.get('x-trace-id');
    check('trace_id 响应头 / 响应体 / 审计三处一致',
      Boolean(hTrace) && hTrace === list.body.trace_id && hTrace === (readEv && readEv.trace_id),
      `头=${hTrace} 体=${list.body.trace_id} 审计=${readEv && readEv.trace_id}`);
    check('审计按天切分到 YYYY-MM-DD 目录', fs.existsSync(path.join(TMP_AUDIT, dayKey())));

    console.log('\n[B] 门禁与 manifest（67 号 §四 / §12.10）');
    const src = fs.readFileSync(path.join(root, 'base-server/factory.mjs'), 'utf8');
    check('factory.mjs 内厂商 RPC 方法名计数 = 0（全部下沉到 connector）',
      (src.match(/execute_kw/g) || []).length === 0, `count=${(src.match(/execute_kw/g) || []).length}`);

    const recipes = await get('/base-sdk/v1/app/factory/recipes');
    const sc = (recipes.body && recipes.body.selfCheck) || [];
    check('crm / sale 三方对账 R2=PASS', sc.length >= 2 && sc.every((x) => x.r2 === 'PASS'),
      JSON.stringify(sc.map((x) => `${x.id}:${x.r2}`)));
    const diskRecipes = fs.readdirSync(path.join(root, 'recipes'))
      .filter((f) => f.endsWith('.json') && !f.endsWith('.manifest.json') && !f.endsWith('.policy.json')).length;
    check('manifest 不被当成配方（配方数 = 磁盘非 manifest 文件数）',
      Object.keys(recipes.body.recipes || {}).length === diskRecipes,
      `接口=${Object.keys(recipes.body.recipes || {}).length} 磁盘=${diskRecipes}`);

    // 临时应用：静态对账通得过，但底座没有这个字段 → 运行时对账必须抓出来
    fs.writeFileSync(TMP_FILES[0], JSON.stringify({
      id: TMP_APP_KEY,
      meta: { title: 'R2 运行时对账验收', icon: 'list', origin: 'verify', description: '仅验收用，跑完即删' },
      nav: [{ group: '验收', items: [{ key: 'list', label: '列表', view: 'list' }] }],
      fields: [{ key: 'name', label: '名称', type: 'text', primary: true, searchable: true }],
      views: { list: { type: 'list', fields: ['name'] } },
      stages: [],
    }, null, 2));
    fs.writeFileSync(TMP_FILES[1], JSON.stringify({
      appKey: TMP_APP_KEY, vendor: 'odoo', model: 'crm.lead', domain: [], limit: 10,
      fields: { name: { path: 'name', type: 'text' }, ghost: { path: 'bogus_field_xyz', type: 'text' } },
      write: {},
    }, null, 2));
    fs.writeFileSync(TMP_FILES[2], JSON.stringify({
      app: TMP_APP_KEY, version: '0.0.1', locale: 'zh-CN', connector: 'odoo',
      needs: { caps: ['biz.tmp.read'], odooModels: ['crm.lead'], fields: ['name', 'bogus_field_xyz'] },
      cost: { unit: 'query', points: 0 }, support: { owner: 'verify' },
    }, null, 2));

    const hTmp = await get(`/base-sdk/v1/app/factory/health/${TMP_APP_KEY}`, { noAuth: true });
    check('manifest 声明底座不存在的字段 → health.ok=false', hTmp.body && hTmp.body.ok === false,
      JSON.stringify(hTmp.body && hTmp.body.manifest));
    check('并指出具体字段名', ((hTmp.body && hTmp.body.manifest && hTmp.body.manifest.missingInVendor) || []).includes('bogus_field_xyz'),
      JSON.stringify(hTmp.body && hTmp.body.manifest && hTmp.body.manifest.missingInVendor));
    for (const f of TMP_FILES) { try { fs.unlinkSync(f); } catch { /* 已删 */ } }

    console.log('\n[C] 分页 / 搜索 / 截断 / 导出（67 号 §六, §12.3–12.5）');
    const p2 = await get('/base-sdk/v1/app/factory/data/crm?limit=2');
    check('limit=2 只回 2 行', (p2.body.items || []).length === 2, `实际=${(p2.body.items || []).length}`);
    check('truncated=true 且 total=5（不静默截断）',
      p2.body.meta && p2.body.meta.truncated === true && p2.body.meta.total === 5,
      JSON.stringify(p2.body.meta));
    const pBig = await get('/base-sdk/v1/app/factory/data/crm?limit=500');
    check('limit 超上限被夹到 200（meta.limit 回真实值）', pBig.body.meta && pBig.body.meta.limit === 200,
      JSON.stringify(pBig.body.meta && pBig.body.meta.limit));

    const frag = String(items[0].name).replace(/^【测试】/, '').slice(0, 2);
    const sq = await get(`/base-sdk/v1/app/factory/data/crm?q=${encodeURIComponent(frag)}`);
    check(`q="${frag}" 只回命中行（${(sq.body.items || []).length} 行）`,
      (sq.body.items || []).length >= 1 && (sq.body.items || []).every((i) => String(i.name).includes(frag)),
      JSON.stringify((sq.body.items || []).map((i) => i.name)));

    const exBig = await get('/base-sdk/v1/app/factory/data/crm?export=1');
    check('导出超上限被拒（400 EXPORT_TOO_LARGE）',
      exBig.status === 400 && exBig.body.error && exBig.body.error.code === 'EXPORT_TOO_LARGE',
      `status=${exBig.status} ${exBig.text.slice(0, 120)}`);
    const exOk = await get(`/base-sdk/v1/app/factory/data/crm?export=1&q=${encodeURIComponent(frag)}`);
    check('加筛选后导出成功', exOk.status === 200, `status=${exOk.status} ${exOk.text.slice(0, 120)}`);
    const exEv = lastOf('crm', (e) => e.kind === 'export');
    check('导出单独记审计（kind=export，含行数）',
      Boolean(exEv) && exEv.meta && exEv.meta.count === (exOk.body.items || []).length,
      JSON.stringify(exEv && exEv.meta));

    console.log('\n[D] 写回：乐观锁 / 幂等 / 审计 from-to（67 号 §二, §三）');
    const row = items[0];
    const ORIG = { amount: row.amount, stage: row.stage.key, deadline: row.deadline };
    const rowPath = `/base-sdk/v1/app/factory/data/crm/${encodeURIComponent(row.id)}`;
    const revOf = async () => (((await get('/base-sdk/v1/app/factory/data/crm')).body.items) || []).find((i) => i.id === row.id).rev;

    const w1 = await post(rowPath, { patch: { amount: Number(ORIG.amount) + 11 }, rev: row.rev });
    check('带正确 rev 写入成功', w1.status === 200 && w1.body.ok === true, `status=${w1.status} ${w1.text.slice(0, 160)}`);
    check('响应带回新 rev（写后回读）', Boolean(w1.body.rev) && w1.body.rev !== row.rev,
      `old=${row.rev} new=${w1.body.rev}`);
    const wEv = lastOf('crm', (e) => e.kind === 'write' && e.result === 'ok');
    check('写审计含 patch.from/to（只记标量，不记整对象）',
      Boolean(wEv && wEv.patch && wEv.patch.amount)
      && wEv.patch.amount.from === ORIG.amount && wEv.patch.amount.to === Number(ORIG.amount) + 11,
      JSON.stringify(wEv && wEv.patch));

    const stale = await post(rowPath, { patch: { amount: 1 }, rev: row.rev });
    check('用旧 rev 写入 → 409 STALE_ROW',
      stale.status === 409 && stale.body.error && stale.body.error.code === 'STALE_ROW',
      `status=${stale.status} ${stale.text.slice(0, 140)}`);
    check('409 响应体带当前真值（前端可展示差异）',
      Boolean(stale.body.error && stale.body.error.current && stale.body.error.current.id === row.id
        && stale.body.error.rev_current));

    const badEnum = await post(rowPath, { patch: { stage: 'hacked' } });
    check('非法枚举 → 400 INVALID_VALUE', badEnum.status === 400 && badEnum.body.error.code === 'INVALID_VALUE',
      `status=${badEnum.status}`);
    const denEv = lastOf('crm', (e) => e.result === 'denied');
    check('拒绝路径写 result=denied + code（越权探测要留痕）',
      Boolean(denEv) && denEv.code === 'INVALID_VALUE' && denEv.kind === 'deny',
      JSON.stringify(denEv && { kind: denEv.kind, code: denEv.code }));

    const noKey = await post(rowPath, { patch: { amount: Number(ORIG.amount) + 12 }, rev: await revOf() });
    check('不带幂等键照常处理（不阻断）', noKey.status === 200, `status=${noKey.status}`);
    check('响应头回 Warning: no-idempotency-key',
      String(noKey.headers.get('warning') || '').includes('no-idempotency-key'),
      String(noKey.headers.get('warning')));

    const idemKey = `vb-idem-${Date.now()}`;
    const idemRev = await revOf();
    const idemBody = { patch: { amount: Number(ORIG.amount) + 21 }, rev: idemRev };
    const a1 = await post(rowPath, idemBody, { headers: { 'X-Idempotency-Key': idemKey } });
    check('带幂等键首次写入成功', a1.status === 200 && a1.body.ok === true, `status=${a1.status} ${a1.text.slice(0, 140)}`);
    const a2 = await post(rowPath, idemBody, { headers: { 'X-Idempotency-Key': idemKey } });
    check('同 key 同 body 第二次是重放（idempotent_replay）',
      a2.status === 200 && a2.body.idempotent_replay === true, `status=${a2.status} ${a2.text.slice(0, 140)}`);
    check('重放没有再写一次底座（write_date 未变）', a1.body.rev === a2.body.rev,
      `first=${a1.body.rev} replay=${a2.body.rev}`);
    const a3 = await post(rowPath, { patch: { amount: Number(ORIG.amount) + 22 }, rev: a2.body.rev },
      { headers: { 'X-Idempotency-Key': idemKey } });
    check('同 key 不同 body → 409 IDEMPOTENCY_CONFLICT',
      a3.status === 409 && a3.body.error && a3.body.error.code === 'IDEMPOTENCY_CONFLICT',
      `status=${a3.status} ${a3.text.slice(0, 140)}`);

    const restore = await post(rowPath, {
      patch: { amount: ORIG.amount, stage: ORIG.stage, deadline: ORIG.deadline },
      rev: await revOf(),
    });
    check('测试数据已还原（不留污染）',
      restore.status === 200 && restore.body.item.amount === ORIG.amount
      && restore.body.item.stage.key === ORIG.stage,
      `status=${restore.status} amount=${restore.body.item && restore.body.item.amount}`);
    check('写回审计带 correlation_id（68 号串链路要用）',
      Boolean(lastOf('crm', (e) => e.kind === 'write' && e.correlation_id)));

    console.log('\n[E] 健康检查（67 号 §五 / §12.6）');
    const hOk = await get('/base-sdk/v1/app/factory/health/crm', { noAuth: true });
    check('健康检查免登录可访问（不返回 401）', hOk.status === 200 && hOk.body.ok === true,
      `status=${hOk.status} ${hOk.text.slice(0, 140)}`);
    check('健康检查不泄露业务数据（无 items）', hOk.body && !('items' in hOk.body));
    check('健康结果说明 recipe/manifest/connector 三项',
      Boolean(hOk.body.recipe && hOk.body.manifest && hOk.body.connector));

    // ══════════════════════════════════════════════════════════════════
    console.log('\n[F] 底座不可用：降级 + 熔断（67 号 §五）');
    killChild(main);
    await sleep(400);
    BASE = `http://127.0.0.1:${PORT_DOWN}`;
    const down = spawnServer(PORT_DOWN, { ODOO_BASE_URL: 'http://127.0.0.1:1' });
    await waitUp(BASE, down);
    cookie = await login(BASE);

    const d1 = await get('/base-sdk/v1/app/factory/data/crm');
    check('底座不可达 → 结构化错误（CONNECTOR_DOWN）',
      d1.status === 503 && d1.body.error && d1.body.error.code === 'CONNECTOR_DOWN',
      `status=${d1.status} ${d1.text.slice(0, 140)}`);
    const hDown = await get('/base-sdk/v1/app/factory/health/crm', { noAuth: true });
    check('底座不可达时 /health 回 ok=false', hDown.body && hDown.body.ok === false,
      JSON.stringify(hDown.body && hDown.body.connector));
    await get('/base-sdk/v1/app/factory/data/crm'); // 第 3 次失败 → 达到阈值
    const t0 = Date.now();
    const d2 = await get('/base-sdk/v1/app/factory/data/crm');
    const elapsed = Date.now() - t0;
    check('熔断打开后直接失败，不再干等超时（<300ms）', elapsed < 300, `耗时 ${elapsed}ms`);
    check('熔断期间仍回 CONNECTOR_DOWN（可重试）',
      d2.body.error && d2.body.error.code === 'CONNECTOR_DOWN' && d2.body.error.retryable === true);
    const hOpen = await get('/base-sdk/v1/app/factory/health/crm', { noAuth: true });
    check('/health 报出熔断状态', Boolean(hOpen.body.circuit && hOpen.body.circuit.open === true),
      JSON.stringify(hOpen.body && hOpen.body.circuit));
    check('错误响应不含厂商原始堆栈 / 连接串',
      !/jsonrpc|Traceback|ECONNREFUSED|127\.0\.0\.1:1|fetch failed/i.test(d2.text),
      d2.text.slice(0, 200));

    // ══════════════════════════════════════════════════════════════════
    console.log('\n[G] 限流（67 号 §六）');
    killChild(down);
    await sleep(400);
    BASE = `http://127.0.0.1:${PORT_RATE}`;
    const rate = spawnServer(PORT_RATE, { RATE_USER_READ: '3' });
    await waitUp(BASE, rate);
    cookie = await login(BASE);

    for (let i = 0; i < 3; i++) await get('/base-sdk/v1/app/factory/data/sale?limit=1');
    const r4 = await get('/base-sdk/v1/app/factory/data/sale?limit=1');
    check('超单用户读频率 → 429 RATE_LIMITED',
      r4.status === 429 && r4.body.error && r4.body.error.code === 'RATE_LIMITED',
      `status=${r4.status} ${r4.text.slice(0, 140)}`);
    check('429 带 Retry-After（秒）', Number(r4.headers.get('retry-after')) >= 1,
      String(r4.headers.get('retry-after')));
    killChild(rate);
    await sleep(400);

    // ══════════════════════════════════════════════════════════════════
    console.log('\n[H] 迁移执行器 A4（67 号 §12.11）');
    const st0 = migrateCli(['--db', testDbRel, '--check']);
    check('副本库 --check 通过（无待执行、无漂移）', st0.status === 0, st0.out.split('\n').slice(-3).join(' | '));
    const nRows = (() => {
      const d = new DatabaseSync(testDb);
      try { return d.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n; }
      finally { d.close(); }
    })();
    // sql/ 里有多少个文件就该有多少条记录 —— 不写死数字，否则每加一个迁移这条就红一次
    const sqlFiles = fs.readdirSync(path.join(root, 'sql')).filter((f) => f.endsWith('.sql')).length;
    check(`schema_migrations 记录了全部 ${sqlFiles} 个迁移`, nRows === sqlFiles, `实际=${nRows}`);

    copySqlDir();
    const target = path.join(TMP_SQL, 'm10-crm.sql');
    fs.appendFileSync(target, '\n-- drift probe\n');
    const drift = migrateCli(['--db', testDbRel, '--sql-dir', path.relative(root, TMP_SQL), '--check']);
    check('已应用文件被改 → 报漂移且退出非 0', drift.status === 1 && /漂移/.test(drift.out),
      `status=${drift.status} ${drift.out.split('\n').slice(-4).join(' | ')}`);

    copySqlDir(); // 复原（用干净副本，不影响仓库 sql/）
    fs.writeFileSync(path.join(TMP_SQL, 'm99-verify-probe.sql'),
      'CREATE TABLE IF NOT EXISTS verify_probe_t (x INTEGER);\n');
    const dry = migrateCli(['--db', testDbRel, '--sql-dir', path.relative(root, TMP_SQL)]);
    check('新迁移文件被识别为待执行', /m99-verify-probe\.sql/.test(dry.out), dry.out.split('\n').slice(-4).join(' | '));
    const applied = migrateCli(['--db', testDbRel, '--sql-dir', path.relative(root, TMP_SQL), '--apply']);
    check('--apply 执行成功并登记', applied.status === 0, applied.out.split('\n').slice(-3).join(' | '));
    const tableMade = (() => {
      const d = new DatabaseSync(testDb);
      try { return Boolean(d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='verify_probe_t'").get()); }
      finally { d.close(); }
    })();
    check('--apply 真的执行了 DDL（表已建）', tableMade);
    const again = migrateCli(['--db', testDbRel, '--sql-dir', path.relative(root, TMP_SQL), '--check']);
    check('再跑 --check 幂等通过（不重跑）', again.status === 0, again.out.split('\n').slice(-3).join(' | '));

    console.log(`\n结果：${pass} PASS / ${failCount} FAIL\n`);
    if (failCount) process.exitCode = 1;
  } catch (e) {
    failCount++;
    console.log('  FAIL 异常中断：' + (e && e.message));
    process.exitCode = 1;
  } finally {
    killAll();
    fs.writeFileSync(cfgPath, origText);
    rmFile(testDb); // 带重试：子进程可能还持有句柄
    try { rmTree(TMP_ROOT); } catch { /* 已删 */ }
    for (const f of TMP_FILES) { try { fs.unlinkSync(f); } catch { /* 已删 */ } }
  }
})();
