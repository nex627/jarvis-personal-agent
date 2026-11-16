/**
 * 41 号 §六：先行包（单元地基 + 待办 + 结算）迁移前影响面 · **只读**
 *
 *   node scripts/plan-units.mjs
 *
 * 这个脚本不改任何东西：只读 data/mock/mock-saas.db，把「回填会建多少行、
 * 有多少账回填不了、有多少人跨平台」报出来，用来决定回填要不要分批。
 *
 * 为什么要先跑它：40 号 §三-3 查出 `accounts.team_id` 卡着两条真实资源的可见性，
 * 回填漏掉它就会静默断共享。先把数摸清，再写 sql/m9-units.sql。
 */
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/instance.dev.json'), 'utf8'));
const dbPath = path.join(root, cfg.db.path);
if (!fs.existsSync(dbPath)) {
  console.error(`缺库：${dbPath}\n先跑 node scripts/verify-mock.mjs --fresh && node scripts/seed-dev.mjs`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
const all = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);

const hasTable = (t) =>
  !!one("SELECT name FROM sqlite_master WHERE type='table' AND name = ?", t);
const hasCol = (t, c) => all(`PRAGMA table_info(${t})`).some((r) => r.name === c);

const pad = (s, n) => String(s).padEnd(n);
const row = (label, value, note = '') =>
  console.log(`  ${pad(label, 30)} ${pad(value, 12)} ${note}`);

console.log('\n════════ 41 号先行包 · 迁移前影响面（只读）════════\n');

// ── 0. 前提检查 ───────────────────────────────────────────────
console.log('【0】前提');
const already = hasTable('org_units');
row('org_units 是否已建', already ? '已建' : '未建', already ? '本脚本按"已迁移后"重算' : '本次迁移会新建');
row('ledger.unit_id 是否已有', hasCol('ledger', 'unit_id') ? '有' : '无', '列名 unit 已被"计量单位"占用');
row('库文件', path.relative(root, dbPath), `${(fs.statSync(dbPath).size / 1024).toFixed(0)} KB`);

// ── 1. 平台 → 根单元 ──────────────────────────────────────────
console.log('\n【1】平台 → 根单元（每平台 1 行 unit_type=root，status 镜像平台）');
const tenants = all('SELECT name, display_name, status FROM tenants ORDER BY name');
const activeTenants = tenants.filter((t) => t.status === 'active');
const inactive = tenants.filter((t) => t.status !== 'active');
row('tenants 总数', tenants.length);
row('其中 status=active', activeTenants.length);
row('将新建 root 单元', tenants.length, '含已解散 → status=archived');
if (inactive.length) {
  console.log(`     · archived root：${inactive.map((t) => `${t.name}(${t.status})`).join(', ')}`);
}
// ── 2. 人 → 主单元 ────────────────────────────────────────────
console.log('\n【2】人 → unit_members（每人每平台 1 条 is_primary=1）');
const accounts = all(
  'SELECT tenant, user_id, username, role, team_id, avatar_resource_id FROM accounts WHERE is_active = 1',
);
const tenantNames = new Set(tenants.map((t) => t.name));
const orphanAccounts = accounts.filter((a) => !tenantNames.has(a.tenant));
const archivedAccounts = accounts.filter((a) => inactive.some((t) => t.name === a.tenant));
row('accounts 在册人数', accounts.length);
row('将插入 root 成员行', accounts.length - orphanAccounts.length);
row('落在 archived 平台', archivedAccounts.length, archivedAccounts.length ? '成员行照建，端点 403 unit_archived' : '无');
row('所属平台未在册（跳过）', orphanAccounts.length, orphanAccounts.length ? '这些人的主单元建不出来' : '无');
if (orphanAccounts.length) {
  const byTenant = {};
  for (const a of orphanAccounts) byTenant[a.tenant] = (byTenant[a.tenant] || 0) + 1;
  console.log(`     ⚠️  ${JSON.stringify(byTenant)}`);
}

// 跨平台（同一 user_id 出现在多个 active 平台）—— 合法，但每人会有多份主单元
const byUser = {};
for (const a of accounts) (byUser[a.user_id] ||= []).push(a.tenant);
const crossPlatform = Object.entries(byUser).filter(([, ts]) => new Set(ts).size > 1);
row('跨平台的人', crossPlatform.length, crossPlatform.length ? '每人每平台各 1 个主单元（合法）' : '无');
for (const [uid, ts] of crossPlatform.slice(0, 5)) {
  console.log(`     · ${uid} → ${ts.join(' / ')}`);
}

// ── 3. team_id → dept 单元（40 号 §三-3 的关键一步）──────────────
console.log('\n【3】accounts.team_id → dept 单元（不做这步，两条资源共享会静默断）');
const withTeam = accounts.filter((a) => a.team_id && tenantNames.has(a.tenant));
const teamPairs = {};
for (const a of withTeam) {
  const k = `${a.tenant}::${a.team_id}`;
  teamPairs[k] = (teamPairs[k] || 0) + 1;
}
row('有 team_id 的账号行', withTeam.length);
row('将新建 dept 单元', Object.keys(teamPairs).length);
for (const [k, n] of Object.entries(teamPairs)) {
  const [t, team] = k.split('::');
  console.log(`     · ${pad(t + ' / ' + team, 34)} ${n} 人   ← 主单元从 root 挪到这里`);
}
row('root 行改 is_primary=0', withTeam.length, '保留成员行=范围可多');

// 共享判据：哪些资源靠 team 档 / shared_with.teams 活着
console.log('\n　共享判据（db.mjs:62 那行要换掉的）');
const teamGated = all(
  `SELECT id, type, visibility, shared_with, owner_id FROM resources
    WHERE visibility IN ('team','shared') AND shared_with IS NOT NULL`,
).filter((r) => {
  try {
    const s = JSON.parse(r.shared_with);
    return Array.isArray(s.teams) && s.teams.length > 0;
  } catch { return false; }
});
row('靠 shared_with.teams 门控的资源', teamGated.length);
for (const r of teamGated) {
  const s = JSON.parse(r.shared_with);
  console.log(`     · ${pad(r.id, 22)} ${pad(r.visibility, 7)} teams=${s.teams.join(',')}`);
}
const teamNoShared = all(
  `SELECT id FROM resources WHERE visibility = 'team' AND (shared_with IS NULL OR shared_with = '')`,
);
if (teamNoShared.length) {
  row('team 档但无名单（只有 admin 可见）', teamNoShared.length, '迁移后仍是"没人能看"，与单元无关');
}

// ── 4. ledger → unit_id 快照 ──────────────────────────────────
console.log('\n【4】ledger → unit_id（历史行只能 NULL，账本 TRIGGER 禁止 UPDATE）');
const led = one(
  `SELECT COUNT(*) n,
          COALESCE(SUM(amount), 0) sum_amount,
          SUM(CASE WHEN amount < 0 THEN 1 ELSE 0 END) neg,
          SUM(CASE WHEN amount > 0 THEN 1 ELSE 0 END) pos
     FROM ledger`,
);
row('账本总行数', led.n);
row('迁移后 unit_id 为 NULL', led.n, '全部历史 = 未归属桶');
const ledByCharged = all('SELECT charged_to, COUNT(*) n FROM ledger GROUP BY charged_to ORDER BY n DESC');
const knownUsers = new Set(accounts.map((a) => a.user_id));
const unmappable = ledByCharged.filter((r) => !knownUsers.has(r.charged_to));
row('charged_to 分组数', ledByCharged.length);
row('charged_to 对不上账号', unmappable.length, unmappable.length ? '这些行将来新写也会是 NULL' : '全部可映射');
for (const r of unmappable) {
  console.log(`     ⚠️  ${pad(r.charged_to, 20)} ${r.n} 行  ← 不是 user_id（40 号 §三-5）`);
}
row('将来可映射的行', led.n - unmappable.reduce((s, r) => s + r.n, 0));

// ── 5. tasks → 各待办视图 ─────────────────────────────────────
console.log('\n【5】tasks → 待办视图（不建新表，只加过滤）');
const tk = one(
  `SELECT COUNT(*) n,
          SUM(CASE WHEN assignee_org_id IS NOT NULL AND assignee_org_id <> org_id THEN 1 ELSE 0 END) AS cross_n,
          SUM(CASE WHEN avatar_id IS NULL THEN 1 ELSE 0 END) AS no_avatar
     FROM tasks`,
);
row('tasks 总行数', tk.n);
row('跨平台任务单', tk.cross_n || 0);
row('无 avatar 的任务', tk.no_avatar || 0, '这些只按 assignee 归属');
const perTenant = all('SELECT org_id, COUNT(*) n FROM tasks GROUP BY org_id ORDER BY n DESC');
row('涉及平台数', perTenant.length);
for (const t of perTenant.slice(0, 6)) {
  const members = accounts.filter((a) => a.tenant === t.org_id).length;
  console.log(`     · ${pad(t.org_id, 18)} ${pad(t.n + ' 条', 8)} ${members} 人`);
}
// 单元待办的体量预估：把 root 当单元，看最大单元会有多少条
const rootScope = all(
  `SELECT a.tenant, COUNT(*) n FROM tasks t
     JOIN accounts a ON a.tenant = t.org_id AND a.user_id = t.assignee
    GROUP BY a.tenant ORDER BY n DESC LIMIT 3`,
);
if (rootScope.length) {
  console.log('     单元待办体量（按 assignee 粗算，root 口径）：');
  for (const r of rootScope) console.log(`     · ${pad(r.tenant, 18)} ${r.n} 条`);
}

// ── 6. 迁移后预计行数 ─────────────────────────────────────────
console.log('\n【6】迁移后预计新增行数');
const rootRows = tenants.length;
const rootMembers = accounts.length - orphanAccounts.length;
const memberRows = rootMembers + withTeam.length;
row('org_units', rootRows + Object.keys(teamPairs).length, `root ${rootRows} + dept ${Object.keys(teamPairs).length}`);
row('unit_members', memberRows, `root ${rootMembers} + 子单元 ${withTeam.length}`);
row('ledger 列变更', 1, 'unit_id TEXT（可空）');
row('新索引', 2, 'idx_unit_path / idx_unit_primary');

console.log('\n════════ 结论 ════════');
const blockers = [];
if (orphanAccounts.length) blockers.push(`${orphanAccounts.length} 个账号的平台未在册`);
if (unmappable.length) blockers.push(`${unmappable.length} 种 charged_to 对不上账号（历史遗留，不影响新写）`);
if (teamGated.length) blockers.push(`${teamGated.length} 条资源共享必须随 team→unit 一起换判据`);
if (!blockers.length) console.log('  无阻塞项，可按 m9 一次性回填（幂等，可重跑）。');
else blockers.forEach((b, i) => console.log(`  ${i + 1}. ${b}`));
console.log('\n  历史 ledger 的 ' + led.n + ' 行保持 unit_id=NULL（账本 append-only，禁止 UPDATE 回填）。');
console.log('  只读脚本，未改库、未改配置、未起服务。\n');
