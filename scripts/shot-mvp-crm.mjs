/**
 * 场景 A「销售录入 CRM」验收 —— docs/165
 *
 * 验的不是「接口返回 201」，而是**写入后列表/页面是否立刻可见**（红线 5）。
 *
 * 两条写入路径都跑：
 *   ① 人：/crm/customers → 新建客户 弹窗 → 保存（前端 store → POST /crm/customers）
 *   ② 智能体：容器内 importCustomers()（与对话工具 crm_import_customers 同一函数）
 * 两条路径共用 createCustomer()，落点都是 Odoo res.partner + crm.lead。
 *
 * ⚠️ 智能体路径需要引擎短暂停机（约 20~40s）：
 *    本机 data/ 是 Windows bind mount，引擎开着 WAL 时第二个进程打开同一个
 *    messages.db 会报 SQLITE_IOERR_SHORT_READ（Docker Desktop 的 virtiofs 限制）。
 *    所以顺序是「停引擎 → 跑导入 → 起引擎 → 等健康」，只开一个窗口。
 *
 * 跑法：node scripts/shot-mvp-crm.mjs
 * 依赖：127.0.0.1:8787、sanshi-engine 容器、odoo19-db 容器
 * 自建自清：结束（含异常）后不留 【MVP自测】 数据，引擎保证重新拉起。
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
const DB_PATH = 'data/db/messages.db';
const PREFIX = '【MVP自测】';
const UI_NAME = `${PREFIX}天津华工机械有限公司`;
const AGENT_NAME = `${PREFIX}苏州精研自动化有限公司`;
const OWNER = 'a73bd493-7e02-42ea-85ac-47dd7267046e'; // niuguangzu

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', 'odoo19-db', 'psql', '-U', 'odoo', '-d', 'odoo', '-At', '-c', sql],
    { encoding: 'utf8' },
  ).trim();
}

/** 清掉本脚本可能留下的全部痕迹（crm_lead → res_partner → crm_ext 孤儿行） */
function purge() {
  const ids = psql(`select id from crm_lead where name like '${PREFIX}%'`)
    .split('\n')
    .map((s) => Number(s.trim()))
    .filter(Boolean);
  psql(`delete from crm_lead where name like '${PREFIX}%'`);
  psql(`delete from res_partner where name like '${PREFIX}%'`);
  // 引擎侧 crm_ext 按 lead_id 存；Odoo 那边线索删了它就成孤儿，
  // 所以除了删本次的 id，还扫一遍「Odoo 已不存在的 lead_id」。
  const liveIds = new Set(
    psql('select id from crm_lead')
      .split('\n')
      .map((s) => Number(s.trim()))
      .filter(Boolean),
  );
  const db = new Database(DB_PATH);
  db.pragma('busy_timeout = 8000');
  // 🔴 本地兜底（docs/166 §6.2）：镜像 `sanshi-engine:dev` 的源码若过期，
  //    importCustomers 还是双写版，会在本地 crm_customers 留孤儿行 ——
  //    2026-11-25 实测就留下过一条 `【MVP自测】苏州精研…`（uuid id），
  //    而当时 purge 只清 Odoo 与 crm_ext，导致它一直被管道/公海读到。
  //    这里不假设「本地一定干净」，按前缀一起清。
  db.prepare('delete from crm_customers where name like ?').run(`${PREFIX}%`);
  const orph = db
    .prepare('select lead_id from crm_ext')
    .all()
    .map((r) => Number(r.lead_id))
    .filter((id) => !liveIds.has(id));
  for (const id of new Set([...ids, ...orph])) {
    db.prepare('delete from crm_ext where lead_id = ?').run(id);
  }
  db.close();
  return ids;
}

const engineStop = () =>
  execFileSync('docker', ['stop', '-t', '20', 'sanshi-engine'], { encoding: 'utf8' }).trim();
const engineStart = () =>
  execFileSync('docker', ['start', 'sanshi-engine'], { encoding: 'utf8' }).trim();

async function waitEngineHealthy(timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(LIVE + '/api/auth/me');
      if (r.status === 200 || r.status === 401) return true; // 401=引擎活了只是没 cookie
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
let page;
let exitCode = 0;
let engineWasStopped = false;

try {
  // ── 0. 登录 + 清残留 ──────────────────────────────────────────────────
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  purge();
  check('开跑前残留已清', true);

  const list = async (q = '') => {
    const r = await ctx.request.get(
      `${LIVE}/api/business/crm/customers${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    );
    return { status: r.status(), json: await r.json().catch(() => ({})) };
  };

  // ── 1. 基线 ──────────────────────────────────────────────────────────
  const base = await list();
  const baseCount = (base.json.customers || []).length;
  const stages = base.json.stages || [];
  check('P1 基线可读', base.status === 200 && Array.isArray(base.json.customers),
    `${baseCount} 条 / ${stages.length} 档阶段`);

  // ── 2. 智能体路径：importCustomers（与对话工具同一函数）──────────────
  // 引擎短暂停机见文件头说明；用镜像起一个一次性容器跑，必须挂本地 src ——
  // 镜像 `sanshi-engine:dev` 是旧的，线上修复靠 docker cp 进容器，镜像里没有。
  let agentRes = null;
  try {
    const root = process.cwd();
    // 版本闸（docs/166 §6.2）：一次性容器挂的是本地 src，所以这里检查本地源码。
    // 若有人把「先写本地再推 Odoo」的双写改回来，直接判失败 —— 不静默跑出脏数据。
    const importSrc = readFileSync(join(root, 'src', 'crm-import.ts'), 'utf8');
    if (/INSERT\s+INTO\s+crm_customers/i.test(importSrc)) {
      throw new Error(
        'src/crm-import.ts 仍含 INSERT INTO crm_customers（双写），先修 A2 再跑本脚本',
      );
    }
    engineStop();
    engineWasStopped = true;
    const containerOut = execFileSync(
      'docker',
      [
        'run', '--rm',
        '-v', `${root}\\data:/app/data`,
        '-v', `${root}\\src:/app/src`,
        '-v', `${root}\\.deploy-tmp\\mvp-import.ts:/app/mvp-import.ts`,
        '-w', '/app',
        '-e', 'ODOO_BASE_URL=http://host.docker.internal:8069',
        '-e', 'ODOO_DB=odoo',
        '-e', 'ODOO_USER=admin',
        '-e', 'ODOO_PASSWORD=admin',
        '-e', `MVP_OWNER=${OWNER}`,
        'sanshi-engine:dev',
        'npx', 'tsx', 'mvp-import.ts',
      ],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    const line = containerOut.split('\n').find((l) => l.includes('MVP_IMPORT_RESULT='));
    agentRes = line ? JSON.parse(line.slice(line.indexOf('=') + 1)) : null;
  } catch (e) {
    check('智能体路径可执行（引擎停机窗口内）', false,
      (e instanceof Error ? e.message : String(e)).slice(0, 300));
  } finally {
    if (engineWasStopped) {
      engineStart();
      const ok = await waitEngineHealthy();
      check('引擎已重新拉起', ok);
    }
  }

  check(
    'P5 智能体路径写入（imported=1 / failed=0）',
    !!agentRes && agentRes.first.imported === 1 && agentRes.first.failed === 0,
    agentRes ? JSON.stringify(agentRes.first) : '无结果输出',
  );
  check(
    'P7 同名幂等（skipped=1，Odoo 只 1 条）',
    !!agentRes && agentRes.second.skipped === 1 && agentRes.second.imported === 0 &&
      agentRes.leads.length === 1 && agentRes.partners.length === 1,
    agentRes ? `leads=${agentRes.leads.length} partners=${agentRes.partners.length}` : '-',
  );

  const qAgent = await list(AGENT_NAME);
  check(
    'P6 智能体路径可见（API）',
    qAgent.status === 200 && (qAgent.json.customers || []).length === 1,
    `命中 ${(qAgent.json.customers || []).length} 条`,
  );

  // ── 3. 人路径：UI 新建客户 ───────────────────────────────────────────
  page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(LIVE + '/crm/customers', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  const bodyBefore = await page.evaluate(() => document.body.innerText || '');
  check('P6b 智能体路径可见（页面列表）', bodyBefore.includes(AGENT_NAME));

  await page.getByRole('button', { name: /新建客户|新增客户/ }).first().click();
  await page.waitForTimeout(700);
  await page.locator('input[placeholder*="石家庄XX机械制造"]').fill(UI_NAME);
  await page.getByRole('button', { name: '保存', exact: true }).click();

  let toastOk = false;
  try {
    await page.getByText('客户已创建').first().waitFor({ timeout: 15000 });
    toastOk = true;
  } catch {
    toastOk = false;
  }
  check('P2 UI 新建成功（toast）', toastOk);
  await page.waitForTimeout(1500);
  const bodyAfterCreate = await page.evaluate(() => document.body.innerText || '');
  check('P3 写入即列表可见（UI，不刷新）', bodyAfterCreate.includes(UI_NAME));

  // ── 4. 读侧一致性 ────────────────────────────────────────────────────
  const qUi = await list(UI_NAME);
  const uiRow = (qUi.json.customers || [])[0];
  check(
    'P4 写入即列表可见（API）',
    qUi.status === 200 && (qUi.json.customers || []).length === 1 && !!uiRow && /^(odo|lead):/.test(uiRow.id),
    uiRow ? `id=${uiRow.id} stage=${uiRow.stage_label}` : '未命中',
  );

  // ── 5. 推阶段 + 计数同步 ─────────────────────────────────────────────
  const beforeStage = await list();
  const row = (beforeStage.json.customers || []).find((c) => c.id === uiRow?.id);
  const currentLabel = row?.stage_label;
  const target =
    stages.find((s) => s.label !== currentLabel && !s.is_won) ||
    stages.find((s) => s.label !== currentLabel);
  let patchOk = false;
  let patchStage = '';
  if (target && uiRow) {
    const r = await ctx.request.patch(
      `${LIVE}/api/business/crm/customers/${encodeURIComponent(uiRow.id)}/stage`,
      { data: { stage: target.label } },
    );
    const j = await r.json().catch(() => ({}));
    patchOk = r.ok() && (j.customer?.stage_label === target.label || j.stage?.label === target.label);
    patchStage = j.customer?.stage_label || j.stage?.label || JSON.stringify(j).slice(0, 80);
  }
  check('P8 推阶段生效（写 Odoo stage_id）', patchOk, `${currentLabel} → ${patchStage}`);

  const afterStage = await list();
  const beforeCount = beforeStage.json.byStage?.[target?.label] ?? 0;
  const afterCount = afterStage.json.byStage?.[target?.label] ?? 0;
  check(
    'P9 阶段计数同步（byStage +1）',
    !!target && afterCount === beforeCount + 1,
    `${target?.label}: ${beforeCount} → ${afterCount}`,
  );

  const jsErrors = pageErrors.filter((e) => !/favicon|net::ERR_|401|403/i.test(e));
  check('页面无 JS 错误', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));

  // ── 6. 清理 + 还原校验 ───────────────────────────────────────────────
  const delIds = [uiRow?.id, (qAgent.json.customers || [])[0]?.id].filter(Boolean);
  for (const id of delIds) {
    await ctx.request.delete(`${LIVE}/api/business/crm/customers/${encodeURIComponent(id)}`);
  }
  const archived = await list();
  const stillActive = (archived.json.customers || []).filter((c) => c.name?.startsWith(PREFIX));
  check('软删生效（列表中不再出现）', stillActive.length === 0, `仍可见 ${stillActive.length} 条`);

  purge();
  const final = await list();
  const finalCount = (final.json.customers || []).length;
  const odooLeft = Number(psql(`select count(*) from res_partner where name like '${PREFIX}%'`));
  check(
    'P10 清理干净（基线还原）',
    finalCount === baseCount && odooLeft === 0,
    `客户 ${baseCount} → ${finalCount}，Odoo 残留 ${odooLeft}`,
  );
  // 本地终态：crm_customers 应为 0 行（本项目只写 Odoo，见 docs/166 §5-11）
  const dbLocal = new Database(DB_PATH, { readonly: true });
  const localLeft = dbLocal.prepare('select count(*) c from crm_customers').get().c;
  dbLocal.close();
  check('P11 本地 crm_customers 无残留', localLeft === 0, `${localLeft} 行`);
} catch (e) {
  check('脚本未抛出异常', false, e instanceof Error ? e.message : String(e));
  exitCode = 1;
  try {
    purge();
  } catch {
    /* 清理失败不再掩盖原错误 */
  }
} finally {
  // 兜底：任何路径下都要保证引擎是活的
  if (engineWasStopped) {
    try {
      const st = execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', 'sanshi-engine'], {
        encoding: 'utf8',
      }).trim();
      if (st !== 'true') engineStart();
    } catch {
      /* ignore */
    }
  }
  await b.close().catch(() => {});
}

const failed = results.filter((x) => !x.ok);
console.log(`\n通过 ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log('失败：' + failed.map((f) => f.name).join(' / '));
  exitCode = 1;
}
process.exit(exitCode);
