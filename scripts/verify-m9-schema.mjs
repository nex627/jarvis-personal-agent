/**
 * M9 DDL 结构验收（44 §三 P1 的 verify-m9-schema.mjs）
 *
 *   node scripts/verify-m9-schema.mjs
 *
 * 安全模型：复制真库到临时副本 → 在副本上执行 sql/m9-units-usage.sql → 验表/列/索引/触发器
 * → 删副本。**真库永远只读，不落库、不启服务。**
 * 迁移态无关：真库已 apply 时就直接验副本，不重复执行 ALTER（M8 三套脚本踩过的坑）。
 *
 * 注：本脚本只验「结构」，不验回填与种子（那在 scripts/migrate-m9.mjs 里），
 * 也不验成本计算（那在 scripts/verify-pricing.mjs）。45 号把计费线挂起后，
 * 这里保留对空列/空表的结构断言 —— **存在 ≠ 启用**。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/instance.dev.json'), 'utf8'));
const realDb = path.join(root, cfg.db.path);
const workDb = path.join(root, 'data/mock/_m9-schema.db');
const sqlFile = path.join(root, 'sql/m9-units-usage.sql');

if (!fs.existsSync(realDb) || !fs.existsSync(sqlFile)) {
  console.error('缺少真库或 m9 DDL');
  process.exit(1);
}

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};

const real = new DatabaseSync(realDb, { readOnly: true });
const before = {
  ledger: real.prepare('SELECT COUNT(*) n FROM ledger').get().n,
  accounts: real.prepare('SELECT COUNT(*) n FROM accounts').get().n,
  tasks: real.prepare('SELECT COUNT(*) n FROM tasks').get().n,
  model_calls: real.prepare('SELECT COUNT(*) n FROM model_calls').get().n,
};
const alreadyMigrated = !!real.prepare(
  "SELECT 1 x FROM sqlite_master WHERE type='table' AND name='org_units'",
).get();
real.close();

console.log(`真库状态：${alreadyMigrated ? '已 apply（跳过 DDL 执行）' : '未 apply（在副本上执行 DDL）'}`);
console.log(`迁移前基线：ledger ${before.ledger} / accounts ${before.accounts} / tasks ${before.tasks} / model_calls ${before.model_calls}\n`);

fs.copyFileSync(realDb, workDb);
let db;
try {
  db = new DatabaseSync(workDb);
  if (!alreadyMigrated) db.exec(fs.readFileSync(sqlFile, 'utf8'));

  const hasTable = (n) => !!db.prepare(
    'SELECT 1 x FROM sqlite_master WHERE type = ? AND name = ?',
  ).get('table', n);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name);
  const hasIndex = (n) => !!db.prepare(
    'SELECT 1 x FROM sqlite_master WHERE type = ? AND name = ?',
  ).get('index', n);
  const hasTrigger = (n) => !!db.prepare(
    'SELECT 1 x FROM sqlite_master WHERE type = ? AND name = ?',
  ).get('trigger', n);
  const countOf = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;

  console.log('【1】三张新表');
  for (const t of ['org_units', 'unit_members', 'model_prices']) {
    check(`${t} 存在`, hasTable(t));
  }
  check('DDL 不带数据：org_units 0 行', countOf('org_units') === 0);
  check('DDL 不带数据：unit_members 0 行', countOf('unit_members') === 0);
  check('DDL 不带数据：model_prices 0 行（种子在迁移脚本）', countOf('model_prices') === 0);

  console.log('\n【2】ledger 只加 4 列，历史行不被改写');
  const lc = cols('ledger');
  for (const c of ['unit_id', 'cost_usd', 'price_version', 'price_snapshot']) {
    check(`ledger.${c} 存在`, lc.includes(c));
  }
  check('ledger 行数未变', countOf('ledger') === before.ledger);
  check('历史行新列全为 NULL',
    db.prepare(`SELECT COUNT(*) n FROM ledger
                 WHERE unit_id IS NOT NULL OR cost_usd IS NOT NULL
                    OR price_version IS NOT NULL OR price_snapshot IS NOT NULL`).get().n === 0);
  check('ledger_no_update 触发器仍在', hasTrigger('ledger_no_update'));
  check('ledger_no_delete 触发器仍在', hasTrigger('ledger_no_delete'));

  console.log('\n【3】model_calls 补齐 6 列');
  const mc = cols('model_calls');
  for (const c of ['cached_input_tokens', 'cache_creation_tokens', 'reasoning_tokens',
    'cost_usd', 'price_version', 'price_snapshot']) {
    check(`model_calls.${c} 存在`, mc.includes(c));
  }
  check('model_calls 行数未变', countOf('model_calls') === before.model_calls);
  check('历史成本快照全 NULL（计费线挂起，不许按 0 记）',
    db.prepare('SELECT COUNT(*) n FROM model_calls WHERE cost_usd IS NOT NULL').get().n === 0);

  console.log('\n【4】7 个索引');
  for (const i of ['idx_unit_path', 'idx_unit_parent', 'idx_unit_primary',
    'idx_unit_members_user', 'idx_mp_match', 'idx_led_unit', 'idx_mc_user_model']) {
    check(`${i} 存在`, hasIndex(i));
  }

  console.log('\n【5】只增不改：业务表未被 DDL 动过');
  check('accounts 行数未变', countOf('accounts') === before.accounts);
  check('tasks 行数未变', countOf('tasks') === before.tasks);
  check('tasks 没被偷偷加 unit_id（41 §2.3）', !cols('tasks').includes('unit_id'));
  check('accounts 没被偷偷删 tenant / team_id（41 §一.2）',
    cols('accounts').includes('tenant') && cols('accounts').includes('team_id'));

  db.close();
} catch (e) {
  fail++;
  console.log('  ❌ DDL 执行/校验异常 — ' + e.message);
} finally {
  try { fs.unlinkSync(workDb); } catch { /* 副本不存在就算了 */ }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
console.log('副本已清理，真库未改动。');
process.exit(fail ? 1 : 0);
