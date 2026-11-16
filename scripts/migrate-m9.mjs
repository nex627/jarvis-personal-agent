/**
 * M9 迁移：41 单元地基 + 43 用量台账（一次完成，只增不改）
 *
 * 安全模型沿用 migrate-m8.mjs：
 *   ① 永远不在真库上直接跑 —— 先复制到临时库，在副本上迁移 + 全量校验；
 *   ② 校验全绿后才原子替换真库（--apply / --run），任一步失败真库完全没动；
 *   ③ 替换前再存一份带时间戳的备份；
 *   ④ 默认 dry-run：只迁移副本、打印影响面、删副本，不改任何东西。
 *
 *   node scripts/migrate-m9.mjs              # dry-run（默认，安全）
 *   node scripts/migrate-m9.mjs --run        # 迁移并替换真库（须先停容器）
 *   node scripts/migrate-m9.mjs --apply      # 同上，兼容 m8 的叫法
 *
 * 依据：docs/weave/41 §一 / 43 §三 / 44 §三 P1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/instance.dev.json'), 'utf8'));
const realDb = path.join(root, cfg.db.path);
const workDb = path.join(root, 'data/mock/_m9-migrate.db');
const sqlFile = path.join(root, 'sql/m9-units-usage.sql');
const APPLY = process.argv.includes('--run') || process.argv.includes('--apply');

if (!fs.existsSync(realDb)) {
  console.error('找不到本地 mock 库：' + realDb);
  process.exit(1);
}
if (!fs.existsSync(sqlFile)) {
  console.error('找不到 DDL：' + sqlFile);
  process.exit(1);
}

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const row = (label, value, note = '') =>
  console.log(`  ${String(label).padEnd(30)} ${String(value).padEnd(9)} ${note}`);

fs.copyFileSync(realDb, workDb);
const db = new DatabaseSync(workDb);
const now = () => new Date().toISOString();
const all = (s, ...a) => db.prepare(s).all(...a);
const one = (s, ...a) => db.prepare(s).get(...a);
const run = (s, ...a) => db.prepare(s).run(...a);
const colsOf = (t) => all(`PRAGMA table_info(${t})`).map((c) => c.name);
const countOf = (t) => one(`SELECT COUNT(*) n FROM ${t}`).n;

console.log('\n════════ M9 迁移 ' + (APPLY ? '（--run）' : 'dry-run') + ' ════════');
console.log('  真库：' + realDb);
console.log('  副本：' + workDb + '\n');

// ── 0. 迁移前基线 ────────────────────────────────────────────────
const before = {
  tenants: countOf('tenants'),
  accounts: countOf('accounts'),
  ledger: countOf('ledger'),
  model_calls: countOf('model_calls'),
  resources: countOf('resources'),
};
console.log('【0】迁移前基线');
for (const [k, v] of Object.entries(before)) row(k, v);
console.log('');

// ── 1. DDL（只增；ALTER ADD COLUMN 带 guard，保证幂等） ────────────
console.log('【1】执行 DDL');
const statements = fs.readFileSync(sqlFile, 'utf8')
  .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
  .split(';').map((s) => s.trim()).filter(Boolean);
let applied = 0, skipped = 0;
for (const stmt of statements) {
  const m = /^ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)/i.exec(stmt);
  if (m && colsOf(m[1]).includes(m[2])) { skipped++; continue; }
  run(stmt);
  applied++;
}
row('已执行语句', applied);
row('跳过（列已存在）', skipped);
check('三张新表都在', ['org_units', 'unit_members', 'model_prices'].every((t) =>
  one("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?", t)));
check('ledger 四列齐', ['unit_id', 'cost_usd', 'price_version', 'price_snapshot']
  .every((c) => colsOf('ledger').includes(c)));
check('model_calls 六列齐', ['cached_input_tokens', 'cache_creation_tokens', 'reasoning_tokens',
  'cost_usd', 'price_version', 'price_snapshot'].every((c) => colsOf('model_calls').includes(c)));
check('ledger 触发器仍在', one(
  "SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE 'ledger_no%'").n === 2);
console.log('');

// ── 1b. model_prices 种子（官方公开价，客观事实，带来源） ──────────
// 来源：https://api-docs.deepseek.com/quick_start/pricing （2026-11-15 核）
// 官方口径：单位 USD / 1M tokens；闲时 = 峰时一半；
// 峰时 = UTC 周一~周五 01:00-04:00 与 06:00-10:00（排除中国法定节假日），其余闲时。
// 字段映射：input=缓存未命中输入，cache_read=缓存命中输入，output=输出。
// 官方未单列 cache_write / reasoning，按 0 记（不上报即不计）。
// 注意：effective_from 用「核实日」，不是官方调价日 —— 页面未标注 V4.1-Flash-1017 的调价日。
const PRICE_SOURCE = 'https://api-docs.deepseek.com/quick_start/pricing (verified 2026-11-15)';
const PRICES = [
  { model: 'deepseek-flash',   name: 'DeepSeek-V4.1-Flash-1017', phase: 'peak',
    input: 0.3,  cached: 0.006, output: 1.2 },
  { model: 'deepseek-flash',   name: 'DeepSeek-V4.1-Flash-1017', phase: 'offpeak',
    input: 0.15, cached: 0.003, output: 0.6 },
  { model: 'deepseek-v4-pro',  name: 'DeepSeek-V4-Pro-0813',     phase: 'peak',
    input: 1.32, cached: 0.044, output: 3.96 },
  { model: 'deepseek-v4-pro',  name: 'DeepSeek-V4-Pro-0813',     phase: 'offpeak',
    input: 0.66, cached: 0.022, output: 1.98 },
];
console.log('【1b】model_prices 种子（官方公开价）');
for (const p of PRICES) {
  run(`INSERT OR IGNORE INTO model_prices
       (id, provider, pattern, display_name, phase, input_usd_per_m, output_usd_per_m,
        cache_read_usd_per_m, cache_write_usd_per_m, reasoning_usd_per_m,
        is_fallback, source, effective_from, version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `mp_deepseek_${p.model}_${p.phase}_v1`, 'deepseek', p.model, p.name, p.phase,
    p.input, p.output, p.cached, 0, 0, 0, PRICE_SOURCE, '2026-11-15', 1);
}
row('插入 / 已存在', countOf('model_prices'), '2 模型 × 2 时段');
console.log('');

// ── 2. 回填单元树（幂等：INSERT OR IGNORE + 固定 ID） ──────────────
console.log('【2】回填单元树');
const tenants = all('SELECT name, status FROM tenants ORDER BY name');
const accounts = all('SELECT tenant, user_id, team_id FROM accounts');
const ts = now();

const pairs = {};
run('BEGIN IMMEDIATE');
try {
  // 2.1 每平台一行 root，含已解散平台（status 镜像）
  for (const t of tenants) {
    run(`INSERT OR IGNORE INTO org_units
         (id, org_id, parent_id, path, depth, name, unit_type, isolation, member_visible, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      `unit_root_${t.name}`, t.name, null, `/${t.name}`, 1, t.name, 'root', 'closed', 0,
      t.status === 'active' ? 'active' : 'archived', ts);
  }
  // 2.2 全员进 root，先都设为主单元
  for (const a of accounts) {
    run(`INSERT OR IGNORE INTO unit_members (org_id, unit_id, user_id, role, is_primary, joined_at)
         VALUES (?,?,?,?,1,?)`, a.tenant, `unit_root_${a.tenant}`, a.user_id, 'member', ts);
  }
  // 2.3 team_id 有值的建 dept 子单元
  for (const a of accounts) {
    const team = String(a.team_id || '').trim();
    if (!team) continue;
    pairs[`${a.tenant}|${team}`] = { org: a.tenant, team };
  }
  for (const { org, team } of Object.values(pairs)) {
    run(`INSERT OR IGNORE INTO org_units
         (id, org_id, parent_id, path, depth, name, unit_type, isolation, member_visible, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      `unit_${org}_${team}`, org, `unit_root_${org}`, `/${org}/${team}`, 2, team,
      'dept', 'closed', 0, 'active', ts);
  }
  // 2.4 有 team_id 的人：主单元挪到 dept，root 保留非主（范围可多）
  for (const a of accounts) {
    const team = String(a.team_id || '').trim();
    if (!team) continue;
    run('UPDATE unit_members SET is_primary=0 WHERE org_id=? AND unit_id=? AND user_id=?',
      a.tenant, `unit_root_${a.tenant}`, a.user_id);
    run(`INSERT OR REPLACE INTO unit_members (org_id, unit_id, user_id, role, is_primary, joined_at)
         VALUES (?,?,?,?,1,?)`, a.tenant, `unit_${a.tenant}_${team}`, a.user_id, 'member', ts);
  }
  run('COMMIT');
} catch (e) {
  run('ROLLBACK');
  throw e;
}

row('org_units', countOf('org_units'), `root ${tenants.length} + dept ${Object.keys(pairs).length}`);
row('unit_members', countOf('unit_members'));
row('其中主单元', one('SELECT COUNT(*) n FROM unit_members WHERE is_primary=1').n);
row('已解散平台的 archived root', one("SELECT COUNT(*) n FROM org_units WHERE status='archived'").n);
console.log('');

// ── 3. 校验 ───────────────────────────────────────────────────────
console.log('【3】校验');
check('root 数 = 平台数', one("SELECT COUNT(*) n FROM org_units WHERE unit_type='root'").n === tenants.length);
check('每个在册账号都有主单元', one(`
  SELECT COUNT(*) n FROM accounts a
   WHERE NOT EXISTS (SELECT 1 FROM unit_members m
                     WHERE m.org_id=a.tenant AND m.user_id=a.user_id AND m.is_primary=1)`).n === 0);
check('无人有两个主单元（同平台）', one(`
  SELECT COUNT(*) n FROM (SELECT org_id,user_id FROM unit_members
                          WHERE is_primary=1 GROUP BY org_id,user_id HAVING COUNT(*)>1)`).n === 0);
check('历史 ledger 未被改写', countOf('ledger') === before.ledger);
check('历史 ledger.unit_id 全为 NULL', one('SELECT COUNT(*) n FROM ledger WHERE unit_id IS NOT NULL').n === 0);
check('历史 model_calls.cost_usd 全为 NULL', one('SELECT COUNT(*) n FROM model_calls WHERE cost_usd IS NOT NULL').n === 0);
check('model_prices 四行齐全', countOf('model_prices') === 4);
check('峰价 = 闲价 × 2（官方口径）', all(`
  SELECT pattern,
         MAX(CASE WHEN phase='peak' THEN input_usd_per_m END) /
         MAX(CASE WHEN phase='offpeak' THEN input_usd_per_m END) AS ratio
    FROM model_prices GROUP BY pattern`).every((r) => Math.abs(r.ratio - 2) < 1e-9));

// 40 §三-3：两条真实资源共享的 team_id 必须能映射到新单元，否则上线当天静默断
const shared = all("SELECT id, org_id, shared_with FROM resources WHERE shared_with IS NOT NULL");
let mapped = 0, unmapped = [];
for (const r of shared) {
  let teams = [];
  try { teams = JSON.parse(r.shared_with).teams || []; } catch { /* 忽略坏 JSON */ }
  for (const team of teams) {
    const hit = one("SELECT id FROM org_units WHERE org_id=? AND name=? AND unit_type='dept'", r.org_id, team);
    if (hit) mapped++; else unmapped.push(`${r.id}:${team}`);
  }
}
check('shared_with 的 team 全部映射到单元', unmapped.length === 0, unmapped.join(', '));
row('已映射的共享条目', mapped);
console.log('');

// ── 4. 影响面与遗留 ───────────────────────────────────────────────
console.log('【4】影响面');
const userIds = new Set(all('SELECT user_id FROM accounts').map((r) => r.user_id));
const dirtyLedger = all('SELECT charged_to, COUNT(*) n FROM ledger GROUP BY charged_to')
  .filter((r) => !userIds.has(r.charged_to));
const dirtyCalls = all('SELECT charged_to, COUNT(*) n FROM model_calls GROUP BY charged_to')
  .filter((r) => !userIds.has(r.charged_to));
row('ledger 脏归属种类 / 行数', `${dirtyLedger.length} / ${dirtyLedger.reduce((s, r) => s + r.n, 0)}`);
row('model_calls 脏归属行数', dirtyCalls.reduce((s, r) => s + r.n, 0));
row('model_prices 种子行', countOf('model_prices'), '官方公开价，verified 2026-11-15');
if (dirtyLedger.length) console.log('     · ' + dirtyLedger.map((r) => `${r.charged_to}(${r.n})`).join(', '));
console.log('');

// ── 5. 收尾 ───────────────────────────────────────────────────────
console.log(`════════ 结果：${pass} 通过 / ${failCount} 失败 ════════`);
db.close();

if (failCount > 0) {
  fs.unlinkSync(workDb);
  console.error('校验未通过，副本已删除，真库完全没动。');
  process.exit(1);
}

if (!APPLY) {
  fs.unlinkSync(workDb);
  console.log('dry-run 完成：副本已删除，未改真库、未改配置、未起服务。');
  console.log('确认无误后：node scripts/migrate-m9.mjs --run（须先停容器 + 备份）');
  process.exit(0);
}

// --run：先备份真库，再原子替换
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = path.join(path.dirname(realDb), `mock-saas.backup-${stamp}.db`);
fs.copyFileSync(realDb, backup);
console.log('已备份：' + backup);
fs.renameSync(workDb, realDb);
console.log('已替换真库：' + realDb);
console.log('下一步：重建镜像 → 起服务 → 跑 verify-m9-schema.mjs / verify-units.mjs / verify-usage.mjs');
