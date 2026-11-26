/**
 * 销售管道 / 公海策略 切 Odoo 验收 —— docs/166（台账 A3、A4）
 *
 * 验的不是「接口 200」，而是**两个端点与客户列表同源**：
 *   /api/business/crm/pipeline      的 total       === /crm/customers 条数
 *   /api/business/crm/pool/strategy 的 holdings    === Odoo user_id 非空的条数
 *
 * 另外验：
 *   - 旧路径已 404（不留第二数据源）
 *   - 卡片 id 一律 `odo:` 前缀（证明不是本地 uuid 残留）
 *   - 倒计时会随策略变化（否则「永远空」也能假过）
 *   - 本地 crm_customers 已删除（docs/169）
 *
 * 跑法：node scripts/shot-pipeline-pool.mjs
 * 依赖：127.0.0.1:8787、odoo19-db 容器
 * 副作用：临时把 recycle_days 改成 1 再改回原值（finally 保证恢复）
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';

const LIVE = 'http://127.0.0.1:8787';
const CHROME =
  'C:/Users/NEX/AppData/Local/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-win64/chrome-headless-shell.exe';
const DB_PATH = 'data/db/messages.db';
const STAGES = ['线索', '已开发', '意向', '方案', '洽谈', '落地', '续约'];

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok, note });
  console.log(`${ok ? '✓' : '✗'} ${name}${note ? ` — ${note}` : ''}`);
};

const psql = (sql) =>
  execFileSync(
    'docker',
    ['exec', 'odoo19-db', 'psql', '-U', 'odoo', '-d', 'odoo', '-At', '-c', sql],
    { encoding: 'utf8' },
  ).trim();

const b = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1560, height: 1100 } });
let exitCode = 0;
let policyBackup = null;

try {
  // ── 0. 登录 ───────────────────────────────────────────────────────────
  const login = await ctx.request.post(LIVE + '/api/auth/login', {
    data: { username: 'niuguangzu', password: 'Sanshi@2026' },
  });
  check('登录成功', login.ok(), `HTTP ${login.status()}`);
  const sid = /happyclaw_session=([^;]+)/.exec(login.headers()['set-cookie'] || '')?.[1];
  await ctx.addCookies([{ name: 'happyclaw_session', value: sid, domain: '127.0.0.1', path: '/' }]);

  const get = async (p) => {
    const r = await ctx.request.get(LIVE + p);
    return { status: r.status(), json: await r.json().catch(() => ({})) };
  };

  // ── 1. 同源：客户列表 vs 管道 ─────────────────────────────────────────
  const cust = await get('/api/business/crm/customers');
  const N = (cust.json.customers || []).length;
  check('客户列表可读', cust.status === 200 && N > 0, `HTTP ${cust.status} / ${N} 条`);

  const pipe = await get('/api/business/crm/pipeline');
  check(
    'A3 管道 total 与客户列表同源',
    pipe.status === 200 && pipe.json.total === N,
    `pipeline.total=${pipe.json.total} vs customers=${N}`,
  );

  // ── 2. 分桶契约 ───────────────────────────────────────────────────────
  const names = (pipe.json.stages || []).map((s) => s.stage);
  check(
    '7 段列名与顺序一致',
    JSON.stringify(names) === JSON.stringify(STAGES),
    names.join('/'),
  );

  const sumBuckets = (pipe.json.stages || []).reduce((n, s) => n + s.customers.length, 0);
  check(
    '无卡片丢失（Σ桶 + lost === total）',
    sumBuckets + (pipe.json.lost_count || 0) === pipe.json.total,
    `${sumBuckets}+${pipe.json.lost_count} vs ${pipe.json.total}`,
  );

  const cards = (pipe.json.stages || []).flatMap((s) => s.customers);
  check(
    '卡片 id 全为 odo: 前缀（非本地 uuid）',
    cards.length > 0 && cards.every((c) => String(c.id).startsWith('odo:')),
    cards.slice(0, 3).map((c) => c.id).join(', '),
  );

  // ── 3. 停滞口径手算比对 ───────────────────────────────────────────────
  const days = pipe.json.stagnant_days || 14;
  const cutoff = Date.now() - days * 86_400_000;
  const manualStagnant = cards.filter((c) => {
    const t = Date.parse(c.updated_at || '');
    return !Number.isNaN(t) && t <= cutoff;
  }).length;
  check(
    '停滞计数与手算一致',
    pipe.json.stagnant_count === manualStagnant,
    `接口 ${pipe.json.stagnant_count} / 手算 ${manualStagnant}（${days} 天）`,
  );

  // ── 4. 公海策略同源 ───────────────────────────────────────────────────
  const pool = await get('/api/business/crm/pool/strategy');
  const holdings = pool.json.holdings;
  const poolTotal = pool.json.pool_total;
  check(
    'A4 holdings + pool_total === 客户数',
    pool.status === 200 && holdings + poolTotal === N,
    `${holdings}+${poolTotal} vs ${N}`,
  );

  const odooPrivate = Number(
    psql(
      "select count(*) from crm_lead where type in ('lead','opportunity') and active=true and user_id is not null",
    ),
  );
  check(
    'holdings 与 Odoo 私海直查一致',
    holdings === odooPrivate,
    `接口 ${holdings} / psql ${odooPrivate}`,
  );

  // ── 5. 倒计时推算真的在工作（改配置 → 结果应有变化）────────────────────
  const before = await get('/api/business/crm/pool/strategy');
  policyBackup = before.json.policy;
  const patch = await ctx.request.patch(LIVE + '/api/business/pool-policy', {
    data: { recycle_days: 1 },
  });
  const shrunk = await get('/api/business/crm/pool/strategy');
  const shrunkOverdue = (shrunk.json.overdue || []).length;
  check(
    '倒计时随策略变化（recycle_days=1 → 出现逾期）',
    patch.ok() && shrunk.status === 200 && shrunkOverdue > 0,
    `overdue ${(before.json.overdue || []).length} → ${shrunkOverdue}`,
  );
  const sample = (shrunk.json.overdue || [])[0];
  check(
    '逾期行字段完整且时点合理',
    !!sample &&
      typeof sample.expected_recycle_at === 'string' &&
      Date.parse(sample.expected_recycle_at) <= Date.now() &&
      String(sample.id).startsWith('odo:'),
    sample ? `${sample.id} ${sample.expected_recycle_at}` : '无样本',
  );
  // 恢复原配置
  await ctx.request.patch(LIVE + '/api/business/pool-policy', {
    data: {
      recycle_days: policyBackup.recycle_days,
      protection_days: policyBackup.protection_days,
      max_holdings: policyBackup.max_holdings,
      claim_cooldown_days: policyBackup.claim_cooldown_days,
      auto_recycle_enabled: Boolean(policyBackup.auto_recycle_enabled),
    },
  });
  policyBackup = null;

  // ── 6. 旧路径已删 ─────────────────────────────────────────────────────
  const oldPipe = await ctx.request.get(LIVE + '/api/business/pipeline');
  const oldPool = await ctx.request.get(LIVE + '/api/business/pool/strategy');
  check(
    '旧路径已 404（不留第二数据源）',
    oldPipe.status() === 404 && oldPool.status() === 404,
    `pipeline ${oldPipe.status()} / pool ${oldPool.status()}`,
  );

  // ── 7. 页面 ───────────────────────────────────────────────────────────
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(LIVE + '/crm/opportunities', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  const oppText = await page.evaluate(() => document.body.innerText || '');
  const firstCard = cards[0];
  check(
    '页面 /crm/opportunities 看板显示 Odoo 客户',
    !!firstCard && oppText.includes(firstCard.name.slice(0, 8)),
    firstCard ? `找「${firstCard.name.slice(0, 12)}」` : '无卡片',
  );

  await page.goto(LIVE + '/crm/pool', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  const poolText = await page.evaluate(() => document.body.innerText || '');
  check(
    '页面 /crm/pool 持有量与接口一致',
    poolText.includes('我的持有') && poolText.includes(`我的持有 / 上限`) &&
      poolText.includes(`${holdings} /`),
    `找「${holdings} /」，持有量 ${holdings}`,
  );
  check('页面无 JS 异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

  // ── 8. 本地终态 ───────────────────────────────────────────────────────
  const db = new Database(DB_PATH, { readonly: true });
  // docs/169：本地 crm_customers 已删除（docs/166 时是"0 行"），断言升级为"表不存在"
  const hasTable = db
    .prepare("select 1 from sqlite_master where type='table' and name='crm_customers'")
    .get();
  db.close();
  check('本地 crm_customers 已删除（单源 Odoo）', !hasTable);
} catch (e) {
  check('脚本异常', false, (e instanceof Error ? e.message : String(e)).slice(0, 200));
  exitCode = 1;
} finally {
  // 配置兜底恢复：中途崩了也不能把 recycle_days 留在 1
  if (policyBackup) {
    try {
      await ctx.request.patch(LIVE + '/api/business/pool-policy', {
        data: {
          recycle_days: policyBackup.recycle_days,
          protection_days: policyBackup.protection_days,
          max_holdings: policyBackup.max_holdings,
          claim_cooldown_days: policyBackup.claim_cooldown_days,
          auto_recycle_enabled: Boolean(policyBackup.auto_recycle_enabled),
        },
      });
    } catch {
      /* 尽力而为 */
    }
  }
  await b.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n===== ${pass}/${results.length} 通过 =====`);
if (pass !== results.length) exitCode = 1;
process.exit(exitCode);
