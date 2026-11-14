/**
 * 本地 DEV：建 mock 库 → 跑 M0 DDL → 验证硬约束是否真的拦得住
 * 纯本地，不连任何生产库，不回灌（INSTANCE.md 四条红线）
 *
 *   node scripts/verify-mock.mjs           # 已存在则跳过
 *   node scripts/verify-mock.mjs --fresh   # 重建（只删自己造的 mock 文件）
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = (f) => fs.readFileSync(path.join(root, 'sql', f), 'utf8');
// 允许在临时库上跑 --fresh 做完整验证，不动主库（保留真实调用记录）
const dbPath = process.env.MOCK_DB_PATH
  ? path.resolve(root, process.env.MOCK_DB_PATH)
  : path.join(root, 'data', 'mock', 'mock-saas.db');

if (fs.existsSync(dbPath) && !process.argv.includes('--fresh')) {
  console.log('mock 库已存在，未改动。要重建请加 --fresh');
  process.exit(0);
}

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);

const db = new DatabaseSync(dbPath);
const results = [];
const check = (name, fn) => {
  try { fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', `${name} → ${e.message}`]); }
};
const mustThrow = (name, fn) => {
  try { fn(); results.push(['FAIL', `${name} → 竟然没被拦住`]); }
  catch { results.push(['PASS', name]); }
};

check('mock-init.sql 执行', () => db.exec(sql('mock-init.sql')));
check('m0-migration.sql 执行', () => db.exec(sql('m0-migration.sql')));
check('m1-model-calls.sql 执行（只增不改 M0）', () => db.exec(sql('m1-model-calls.sql')));
check('m2-avatar-dispatch.sql 执行（只增不改 M0/M1）', () => db.exec(sql('m2-avatar-dispatch.sql')));
check('m3-billing-rates.sql 执行（计费费率，适配层用）', () => db.exec(sql('m3-billing-rates.sql')));

const tables = db.prepare(
  "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
).all().map(r => r.name);
check('十张表齐全', () => {
  const need = ['tenants','features','permissions','accounts','admins','agent_profiles',
                'resources','tools','tasks','ledger'];
  const missing = need.filter(t => !tables.includes(t));
  if (missing.length) throw new Error('缺表: ' + missing.join(','));
});
check('M1 model_calls 表存在（真实 token 计量明细）', () => {
  const mc = db.prepare('PRAGMA table_info(model_calls)').all().map(r => r.name);
  for (const c of ['ref_id','org_id','charged_to','total_tokens','status'])
    if (!mc.includes(c)) throw new Error('缺列: ' + c);
});
check('M2 dispatch_runs 表存在（分身调度链）', () => {
  const dr = db.prepare('PRAGMA table_info(dispatch_runs)').all().map(r => r.name);
  for (const c of ['ref_id','org_id','charged_to','product_id','latency_ms','status'])
    if (!dr.includes(c)) throw new Error('缺列: ' + c);
});
check('M3 billing_rates 表存在（计费费率）', () => {
  const br = db.prepare('PRAGMA table_info(billing_rates)').all().map(r => r.name);
  for (const c of ['version','peak_input_per_m','peak_output_per_m','peak_start_hour','peak_end_hour'])
    if (!br.includes(c)) throw new Error('缺列: ' + c);
});

const cols = db.prepare('PRAGMA table_info(accounts)').all().map(r => r.name);
check('accounts 加列生效', () => {
  for (const c of ['user_id','avatar_resource_id','team_id','register_status'])
    if (!cols.includes(c)) throw new Error('缺列: ' + c);
});

const now = new Date().toISOString();
check('插入 resources / ledger 各一条', () => {
  db.prepare(`INSERT INTO resources (id,org_id,type,name,created_at)
              VALUES (?,?,?,?,?)`).run('res-dev-1','sanshi','agent','本地测试智能体',now);
  db.prepare(`INSERT INTO ledger (id,ref_id,org_id,charged_to,consumed_by,product_id,amount,created_at)
              VALUES (?,?,?,?,?,?,?,?)`)
    .run('led-1','ref-dev-001','sanshi','dev_sales','res-dev-1','prod-dev',10,now);
});

mustThrow('UPDATE ledger 被 TRIGGER 拒绝',
  () => db.prepare('UPDATE ledger SET amount=99 WHERE id=?').run('led-1'));
mustThrow('DELETE ledger 被 TRIGGER 拒绝',
  () => db.prepare('DELETE FROM ledger WHERE id=?').run('led-1'));
mustThrow('重复 ref_id 被 UNIQUE 拒绝',
  () => db.prepare(`INSERT INTO ledger (id,ref_id,org_id,charged_to,consumed_by,product_id,amount,created_at)
                    VALUES (?,?,?,?,?,?,?,?)`)
        .run('led-2','ref-dev-001','sanshi','dev_sales','res-dev-1','prod-dev',10,now));
mustThrow('非法 visibility 被 CHECK 拒绝',
  () => db.prepare(`INSERT INTO resources (id,org_id,type,name,visibility,created_at)
                    VALUES (?,?,?,?,?,?)`)
        .run('res-bad','sanshi','agent','坏数据','public',now));

check('冲正（负数流水）可用', () => {
  db.prepare(`INSERT INTO ledger (id,ref_id,org_id,charged_to,consumed_by,product_id,amount,kind,created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('led-3','ref-dev-002','sanshi','dev_sales','res-dev-1','prod-dev',-10,'refund',now);
  const bal = db.prepare('SELECT SUM(amount) AS b FROM ledger').get().b;
  if (bal !== 0) throw new Error('余额应为 0，实际 ' + bal);
});

check('写 token 明细不改变余额口径（遥测 ≠ 账本）', () => {
  const before = db.prepare('SELECT COALESCE(SUM(amount),0) AS b FROM ledger').get().b;
  db.prepare(`INSERT INTO model_calls
              (id,ref_id,org_id,charged_to,agent_id,model,provider,total_tokens,status,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('mc-dev-1','ref-dev-001','sanshi','dev_sales','res-dev-1','deepseek-flash','deepseek',42,'ok',now);
  const after = db.prepare('SELECT COALESCE(SUM(amount),0) AS b FROM ledger').get().b;
  if (before !== after) throw new Error('model_calls 影响了余额');
});

check('写分身调度链不改变余额口径（日志 ≠ 账本）', () => {
  const before = db.prepare('SELECT COALESCE(SUM(amount),0) AS b FROM ledger').get().b;
  db.prepare(`INSERT INTO dispatch_runs
              (id,ref_id,org_id,task_id,avatar_id,charged_to,agent_id,product_id,status,latency_ms,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('dr-dev-1','ref-dev-dr-001','sanshi','task-dev-1','res-avatar-dev','dev_sales',
         'res-dev-1','prod-dev','ok',12,now);
  const after = db.prepare('SELECT COALESCE(SUM(amount),0) AS b FROM ledger').get().b;
  if (before !== after) throw new Error('dispatch_runs 影响了余额');
});

check('对账 SQL 可跑（按人 / 按产品 / 按 root）', () => {
  const cols = 'SELECT id, ref_id, amount, charged_to, consumed_by, product_id FROM ledger';
  db.prepare(cols + ' WHERE org_id=? AND charged_to=? ORDER BY created_at').all('sanshi', 'dev_sales');
  db.prepare(cols + ' WHERE org_id=? AND product_id=? ORDER BY created_at').all('sanshi', 'prod-dev');
  db.prepare(cols + ' WHERE org_id=? AND root_ref_id=?').all('sanshi', null);
});

db.close();
console.log('\n本地 DEV · M0 地基验证');
console.log('库: ' + dbPath + '（纯 mock，绝不回灌）\n');
for (const [s, n] of results) console.log(`  ${s === 'PASS' ? '✓' : '✗'} ${s.padEnd(4)}  ${n}`);
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
