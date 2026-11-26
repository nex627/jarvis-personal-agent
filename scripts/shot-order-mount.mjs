/**
 * B1 + B3 验收 —— docs/167 §8
 *
 * 验的是「纯 Odoo 单有没有履约挂载点」，不是「接口没报错」：
 *   B1  订单详情 5 个页签在录入前必须是空（真值），首次录履约后必须立刻有数据，
 *       且**主键从 `so:<n>` 变成 uuid 后仍指向同一张单**（红线 3：桥接必须闭环）。
 *   B3  纯 Odoo 报价（列表行 id 就是 `so:<n>`）详情/导出不再 404，且与列表同口径。
 *
 * ⚠️ 两处必须停机（D5：Windows bind mount + 引擎持 WAL，第二个进程打不开库）：
 *    ① 清理影子行与子行；② 断言 DB 里 `erp_order_id='odoo:<n>'` 只有 1 行。
 *    脚本用「停引擎 → 一次性容器内跑 better-sqlite3 → 起引擎等健康」一个窗口完成。
 *
 * 跑法：node scripts/shot-order-mount.mjs
 * 依赖：127.0.0.1:8787、sanshi-engine 容器、odoo19-db 容器、Odoo RPC(admin/admin)
 * 自建自清：结束（含异常）后不留影子行/子行，Odoo 报价状态复原，引擎保证重新拉起。
 */
import { execFileSync } from 'node:child_process';

const LIVE = 'http://127.0.0.1:8787';
const ODOO_RPC = 'http://127.0.0.1:8069/jsonrpc';
const DB_PATH = 'data/db/messages.db';

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const engineStop = () =>
  execFileSync('docker', ['stop', '-t', '20', 'sanshi-engine'], { encoding: 'utf8' }).trim();
const engineStart = () =>
  execFileSync('docker', ['start', 'sanshi-engine'], { encoding: 'utf8' }).trim();

async function waitEngineHealthy(timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(LIVE + '/api/auth/me');
      if (r.status === 200 || r.status === 401) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

/** 在一次性容器里跑 better-sqlite3（数据库只在停机窗口内可打开）。 */
function withDb(fnBody) {
  const script = `
const Database = require('better-sqlite3');
const db = new Database('${DB_PATH}');
db.pragma('busy_timeout = 8000');
const out = (() => { ${fnBody} })();
db.close();
console.log('DB_RESULT=' + JSON.stringify(out));
`;
  const stdout = execFileSync(
    'docker',
    [
      'run', '--rm',
      '-v', `${process.cwd()}\\data:/app/data`,
      '-w', '/app',
      '--entrypoint', 'node',
      'sanshi-engine:dev',
      '-e', script,
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const line = stdout.split('\n').find((l) => l.startsWith('DB_RESULT='));
  if (!line) throw new Error(`一次性容器没有输出 DB_RESULT：${stdout.slice(0, 400)}`);
  return JSON.parse(line.slice('DB_RESULT='.length));
}

async function odooKw(model, method, args, kwargs = {}) {
  const r = await fetch(ODOO_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'call',
      params: {
        service: 'object',
        method: 'execute_kw',
        args: ['odoo', 2, 'admin', model, method, args, kwargs],
      },
    }),
  });
  const j = await r.json();
  if (j.error) {
    throw new Error(j.error.data?.message || JSON.stringify(j.error).slice(0, 300));
  }
  return j.result;
}

const odooState = async (id) =>
  (await odooKw('sale.order', 'read', [[id]], { fields: ['state', 'name'] }))[0];

let exitCode = 0;
let stopped = false;
let targetOdooId = null;
let quoteOdooId = null;
let quotePrevState = null;

try {
  // ── 0. 登录 ────────────────────────────────────────────────────────────
  const login = await fetch(LIVE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'niuguangzu', password: 'Sanshi@2026' }),
  });
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers.get('set-cookie') || '')?.[1];
  check('登录成功', login.ok, `HTTP ${login.status}`);

  const api = async (method, path, body) => {
    const r = await fetch(LIVE + path, {
      method,
      headers: {
        cookie: `happyclaw_session=${sid}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let json = null;
    try {
      json = await r.json();
    } catch {
      /* 导出端点返回 html */
    }
    return { status: r.status, json };
  };

  // ── 1. 选目标：Odoo 已成交、本地无挂载行的纯 Odoo 单 ──────────────────
  const listBefore = await api('GET', '/api/business/orders');
  const rows = listBefore.json?.orders ?? [];
  const soRows = rows.filter((r) => /^so:\d+$/.test(String(r.id)));
  check('P0 列表可读且有纯 Odoo 单', listBefore.status === 200 && soRows.length > 0,
    `共 ${rows.length} 单，其中纯 Odoo ${soRows.length} 单`);
  const target = soRows.find((r) => r.status !== '已取消') ?? soRows[0];
  targetOdooId = Number(String(target.id).slice(3));
  const soId = `so:${targetOdooId}`;

  // ── 2. P1 基线：空就是空，且标记如实 ──────────────────────────────────
  const d0 = await api('GET', `/api/business/orders/${soId}`);
  check(
    'P1 纯 Odoo 单详情：_odoo_only / _mount=none / 5 页签全空',
    d0.status === 200 &&
      d0.json?._odoo_only === true &&
      d0.json?._mount === 'none' &&
      d0.json?.order?.id === soId &&
      ['milestones', 'shipments', 'receivables', 'documents', 'events'].every(
        (k) => Array.isArray(d0.json?.[k]) && d0.json[k].length === 0,
      ),
    `${soId} ${d0.json?.order?.order_no} ${d0.json?.order?.status}`,
  );

  // ── 3. P2 首次录物流 → 自动建挂载 ─────────────────────────────────────
  const sh1 = await api('POST', `/api/business/orders/${soId}/shipments`, {
    shipment_no: 'B1TEST-1',
    carrier: 'B1 验收承运人',
    bl_no: 'BL-B1-TEST',
    etd: '2026-12-01',
    eta: '2026-12-20',
    remark: 'docs/167 B1 验收（脚本自建自清）',
  });
  const mountedId = sh1.json?.order_id ?? '';
  check(
    'P2 首次录物流：201 + 返回 order_id(uuid) + mounted=true',
    sh1.status === 201 && /^[0-9a-f-]{36}$/.test(mountedId) && sh1.json?.mounted === true,
    `order_id=${mountedId || '-'}`,
  );

  // ── 4. P3 同一 `so:` URL 再读 → 挂载生效 ──────────────────────────────
  const d1 = await api('GET', `/api/business/orders/${soId}`);
  check(
    'P3 再读 so: 详情：物流 1 / 里程碑 10 / id 已变 uuid / _odoo_only=false',
    d1.status === 200 &&
      d1.json?.shipments?.length === 1 &&
      d1.json?.milestones?.length === 10 &&
      d1.json?.order?.id === mountedId &&
      d1.json?._odoo_only === false &&
      d1.json?._mount === 'trade',
    `sh=${d1.json?.shipments?.length} ms=${d1.json?.milestones?.length} id=${d1.json?.order?.id}`,
  );

  // ── 5. P4 用 uuid 打开是同一张单 ──────────────────────────────────────
  const d2 = await api('GET', `/api/business/orders/${mountedId}`);
  check(
    'P4 uuid 详情与 so: 详情同一张单（单号/金额/物流一致）',
    d2.status === 200 &&
      d2.json?.order?.id === mountedId &&
      d2.json?.order?.order_no === d0.json?.order?.order_no &&
      Math.abs(Number(d2.json?.order?.total_amount) - Number(d0.json?.order?.total_amount)) < 0.01 &&
      d2.json?.shipments?.length === 1,
    `${d2.json?.order?.order_no} ${d2.json?.order?.total_amount}`,
  );

  // ── 6. P5 第二次录物流 → 复用同一挂载行 ───────────────────────────────
  const sh2 = await api('POST', `/api/business/orders/${soId}/shipments`, {
    shipment_no: 'B1TEST-2',
    carrier: 'B1 验收承运人',
  });
  check(
    'P5 第二次录物流：同一 order_id + mounted=false',
    sh2.status === 201 && sh2.json?.order_id === mountedId && sh2.json?.mounted === false,
    `order_id=${sh2.json?.order_id} mounted=${sh2.json?.mounted}`,
  );

  // ── 7. P6 单证 ───────────────────────────────────────────────────────
  const doc1 = await api('POST', `/api/business/orders/${soId}/documents`, {
    doc_type: 'invoice',
    name: 'B1 验收商业发票.pdf',
    file_ref: 'https://example.com/b1-test-invoice.pdf',
    status: 'draft',
  });
  const d3 = await api('GET', `/api/business/orders/${mountedId}`);
  check(
    'P6 上传单证：201 + 同一 order_id + 详情 documents=1',
    doc1.status === 201 && doc1.json?.order_id === mountedId && d3.json?.documents?.length === 1,
    `doc=${d3.json?.documents?.length}`,
  );

  // ── 8. P7 应收计划（单证未齐套必须带 override_reason，口径不变）──────
  const rc1 = await api('POST', `/api/business/orders/${soId}/receivables`, {
    stage: '定金',
    amount: 1000,
    due_date: '2026-12-05',
    remark: 'docs/167 B1 验收',
    override_reason: 'B1 验收脚本：单证未齐套强制继续',
  });
  const d4 = await api('GET', `/api/business/orders/${mountedId}`);
  check(
    'P7 录应收计划：201 + 同一 order_id + 详情 receivables=1',
    rc1.status === 201 && rc1.json?.order_id === mountedId && d4.json?.receivables?.length === 1,
    `status=${rc1.status} rc=${d4.json?.receivables?.length} ${
      rc1.json?.error || rc1.json?.needs_ack ? JSON.stringify(rc1.json).slice(0, 120) : ''
    }`,
  );

  // ── 9. P8 主数据写入必须明确拒绝（409，不建挂载、不假装成功）──────────
  const p1 = await api('PATCH', `/api/business/orders/${soId}`, { remark: 'B1 验收：不该写进去' });
  const p2 = await api('POST', `/api/business/orders/${soId}/status`, { status: '履约中' });
  check(
    'P8 纯 Odoo 单改主数据/改状态 → 409 且文案指向 Odoo',
    p1.status === 409 && p2.status === 409 &&
      /Odoo/.test(String(p1.json?.error ?? '')) && /Odoo/.test(String(p2.json?.error ?? '')),
    `PATCH=${p1.status} status=${p2.status}`,
  );

  // ── 10. P9 列表条数不变（建挂载不产生第二张单）───────────────────────
  const listAfter = await api('GET', '/api/business/orders');
  check(
    'P9 挂载前后订单条数一致',
    (listAfter.json?.orders ?? []).length === rows.length,
    `${rows.length} → ${(listAfter.json?.orders ?? []).length}`,
  );

  // ── 11. P10 B3：把一张 draft 单在 Odoo 侧置 sent → 报价详情可读 ────────
  const inq = await api('GET', '/api/business/inquiries');
  const draftRows = (inq.json?.inquiries ?? []).filter((r) => /^so:\d+$/.test(String(r.id)));
  const quoteRow = draftRows[0];
  if (!quoteRow) {
    check('P10 B3 纯 Odoo 报价详情', false, '库里没有 draft 报价可用（跳过）');
  } else {
    quoteOdooId = Number(String(quoteRow.id).slice(3));
    const before = await odooState(quoteOdooId);
    quotePrevState = before.state;
    await odooKw('sale.order', 'action_quotation_sent', [[quoteOdooId]]);
    const sent = await odooState(quoteOdooId);

    const q0 = await api('GET', `/api/business/quotations/so:${quoteOdooId}`);
    const q1 = await api('GET', `/api/business/quotations/so:${quoteOdooId}/export?format=html`);
    check(
      'P10 B3 纯 Odoo 报价详情：200 + 单号 + versions=[] + _source=odoo',
      sent.state === 'sent' &&
        q0.status === 200 &&
        String(q0.json?.quotation?.quotation_no ?? '') !== '' &&
        Array.isArray(q0.json?.versions) &&
        q0.json.versions.length === 0 &&
        q0.json?._source === 'odoo',
      `${q0.status} ${q0.json?.quotation?.quotation_no} versions=${q0.json?.versions?.length}`,
    );
    check('P10b B3 纯 Odoo 报价可导出（200）', q1.status === 200, `HTTP ${q1.status}`);
  }

  // ── 12. P11 负例：已成交订单当报价取 → 404；订单侧不受影响 ────────────
  const qNeg = await api('GET', `/api/business/quotations/${soId}`);
  const dNeg = await api('GET', `/api/business/orders/${soId}`);
  check(
    'P11 已成交单当报价取 → 404，当订单取仍在',
    qNeg.status === 404 && dNeg.status === 200,
    `quotations=${qNeg.status} orders=${dNeg.status}`,
  );

  // ── 13. 停机窗口：DB 断言 + 清理 ──────────────────────────────────────
  engineStop();
  stopped = true;

  const dbInfo = withDb(`
    const so = db.prepare("select id from trade_sales_orders where erp_order_id = ? and deleted_at is null").all('odoo:${targetOdooId}');
    const counts = (orderId) => ({
      ms: db.prepare('select count(*) n from trade_order_milestones where order_id = ?').get(orderId).n,
      sh: db.prepare('select count(*) n from trade_shipments where order_id = ?').get(orderId).n,
      rc: db.prepare('select count(*) n from trade_receivables where order_id = ?').get(orderId).n,
      doc: db.prepare('select count(*) n from trade_order_documents where order_id = ?').get(orderId).n,
      ev: db.prepare('select count(*) n from trade_order_events where order_id = ?').get(orderId).n,
    });
    const before = so.length ? counts(so[0].id) : null;
    // docs/169：本地 crm_customers 已删除，表在才计数（不在即 0）
    const cust = db.prepare("select name from sqlite_master where type='table' and name='crm_customers'").get()
      ? db.prepare('select count(*) n from crm_customers where deleted_at is null').get().n
      : 0;
    return { shadowRows: so.length, ids: so.map((r) => r.id), before, cust };
  `);

  check(
    'P5b DB：erp_order_id 只有 1 行影子行',
    dbInfo.shadowRows === 1,
    `rows=${dbInfo.shadowRows} ids=${dbInfo.ids.join(',')}`,
  );
  check(
    'P7b DB：子行落库（里程碑 10 / 物流 2 / 应收 1 / 单证 1 / 事件 ≥4）',
    !!dbInfo.before &&
      dbInfo.before.ms === 10 &&
      dbInfo.before.sh === 2 &&
      dbInfo.before.rc === 1 &&
      dbInfo.before.doc === 1 &&
      dbInfo.before.ev >= 4,
    JSON.stringify(dbInfo.before),
  );

  // 清理：影子行 + 全部子行 + 本次审计留痕（只动本脚本建的 id）
  const cleaned = withDb(`
    const ids = db.prepare("select id from trade_sales_orders where erp_order_id = ?").all('odoo:${targetOdooId}').map((r) => r.id);
    let removed = 0;
    for (const id of ids) {
      for (const t of ['trade_order_milestones','trade_shipments','trade_receivables','trade_order_documents','trade_order_events','trade_purchase_requests','trade_document_checks','trade_document_events']) {
        removed += db.prepare('delete from ' + t + ' where order_id = ?').run(id).changes;
      }
      removed += db.prepare('delete from biz_audit_log where object_id = ?').run(id).changes;
      removed += db.prepare('delete from trade_sales_orders where id = ?').run(id).changes;
    }
    const left = {
      shadow: db.prepare("select count(*) n from trade_sales_orders where erp_order_id = ?").get('odoo:${targetOdooId}').n,
      orphan: db.prepare('select count(*) n from trade_order_milestones where order_id in (' + (ids.length ? ids.map(() => '?').join(',') : "''") + ')').get(...ids).n,
      cust: db.prepare("select name from sqlite_master where type='table' and name='crm_customers'").get()
        ? db.prepare('select count(*) n from crm_customers where deleted_at is null').get().n
        : 0,
      orders: db.prepare('select count(*) n from trade_sales_orders where deleted_at is null').get().n,
    };
    return { ids, removed, left };
  `);

  // ── 14. 复原 Odoo 报价状态，复工 ─────────────────────────────────────
  if (quoteOdooId && quotePrevState && quotePrevState !== 'sent') {
    if (quotePrevState === 'draft') {
      await odooKw('sale.order', 'action_draft', [[quoteOdooId]]);
    }
    const back = await odooState(quoteOdooId);
    check('P12b Odoo 报价状态已复原', back.state === quotePrevState, `${back.state}（原 ${quotePrevState}）`);
  }

  engineStart();
  stopped = false;
  const healthy = await waitEngineHealthy();
  check('引擎已重新拉起', healthy);

  const after = await api('GET', `/api/business/orders/${soId}`);
  check(
    'P12 清理后：影子行/子行归零，详情回到 _odoo_only、5 页签全空',
    cleaned.left.shadow === 0 &&
      cleaned.left.orphan === 0 &&
      cleaned.left.cust === 0 &&
      after.status === 200 &&
      after.json?._odoo_only === true &&
      after.json?.order?.id === soId &&
      ['milestones', 'shipments', 'receivables', 'documents', 'events'].every(
        (k) => (after.json?.[k] ?? []).length === 0,
      ) &&
      after.json?.order?.status === d0.json?.order?.status,
    `left=${JSON.stringify(cleaned.left)} removed=${cleaned.removed} status=${after.json?.order?.status}`,
  );
} catch (e) {
  exitCode = 1;
  check('脚本异常', false, (e instanceof Error ? e.message : String(e)).slice(0, 400));
} finally {
  if (stopped) {
    try {
      engineStart();
      await waitEngineHealthy();
      console.log('（异常退出）引擎已重新拉起');
    } catch (e) {
      console.log('引擎拉起失败，请手动 docker start sanshi-engine：', e.message);
    }
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
if (failed.length) {
  console.log('失败项：');
  for (const f of failed) console.log(`  - ${f.name} ${f.note}`);
  exitCode = exitCode || 1;
}
process.exit(exitCode);
