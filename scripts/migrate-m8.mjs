/**
 * M8 破坏性迁移：resources.visibility 补 'platform' + apps.status 状态机
 *
 * 为什么是「破坏性」：SQLite 的 CHECK 约束不能 ALTER，只能重建表。
 *   resources 被 tools / ledger / apps / 自身 4 处 REFERENCES；
 *   apps 被 embed_grants / embed_tokens 2 处 REFERENCES；
 *   ledger 上还有 ledger_no_update / ledger_no_delete 两个触发器。
 *
 * 安全做法（本脚本）：
 *   ① 永远不在真库上直接跑 DDL —— 先复制到临时库，在临时库上迁移 + 全量校验；
 *   ② 校验全部通过后才原子替换真库（--apply），任一步失败真库完全没动；
 *   ③ --apply 之前会再存一份带时间戳的备份。
 *   ④ 默认 dry-run：只迁移副本、打印结果、删副本，不改任何东西。
 *
 *   node scripts/migrate-m8.mjs              # dry-run（默认，安全）
 *   node scripts/migrate-m8.mjs --apply      # 迁移并替换真库（⚠️ 须先停容器）
 *
 * 依据：docs/weave/28-开发实施契约.md §0 / §1.7；决策 P3 / P4。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/instance.dev.json'), 'utf8'));
const realDb = path.join(root, cfg.db.path);
const workDb = path.join(root, 'data/mock/_m8-migrate.db');
const APPLY = process.argv.includes('--apply');

if (!fs.existsSync(realDb)) {
  console.error('找不到本地 mock 库：' + realDb);
  process.exit(1);
}

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};

fs.copyFileSync(realDb, workDb);
const db = new DatabaseSync(workDb);

function tableSql(name) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)?.sql || '';
}
function indexesOf(name) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL")
    .all(name).map((r) => r.sql);
}
function colsOf(name) {
  return db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
}
function countOf(name) {
  return db.prepare(`SELECT COUNT(*) n FROM ${name}`).get().n;
}

/**
 * 重建一张表：用原建表 SQL 文本替换 CHECK，数据整列搬迁，索引重建。
 * 用原 SQL 而不是手写 DDL，是为了保留运行期补过的列（ensureColumn 加的那些）。
 */
function rebuild(table, transformSql) {
  const original = tableSql(table);
  if (!original) throw new Error(`${table} 表不存在`);
  const updated = transformSql(original);
  if (updated === null) return null;   // 这张表已是新 CHECK，跳过（支持部分迁移状态）
  const tmp = table + '__m8';
  const newSql = updated.replace(
    new RegExp('CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?' + table + '\\s*\\(', 'i'),
    `CREATE TABLE ${tmp} (`,
  );
  if (updated === original) throw new Error(`${table} 的 CHECK 没有被改写，拒绝执行`);
  const cols = colsOf(table);
  const idxSql = indexesOf(table);
  const before = countOf(table);

  db.exec(`DROP TABLE IF EXISTS ${tmp}`);
  db.exec(newSql);
  db.exec(`INSERT INTO ${tmp} (${cols.join(',')}) SELECT ${cols.join(',')} FROM ${table}`);
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${tmp} RENAME TO ${table}`);
  for (const sql of idxSql) db.exec(sql);
  return { before, after: countOf(table), idxCount: indexesOf(table).length, expectedIdx: idxSql.length };
}

function migratedAlready(sql) {
  return sql.includes("'platform'") && sql.includes("'review'") && sql.includes("'draft'");
}

function migrate() {
  // 幂等：两处 CHECK 都已升级就直接跳过，不重建表。
  if (tableSql('resources').includes("'platform'") && migratedAlready(tableSql('apps'))) {
    return null;
  }
  // legacy_alter_table：RENAME 只改表名，不去改写子表里的 REFERENCES 文本。
  // foreign_keys=OFF 必须在事务之外设置才生效。
  db.exec('PRAGMA foreign_keys=OFF');
  db.exec('PRAGMA legacy_alter_table=ON');
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = rebuild('resources', (sql) => {
      if (sql.includes("'platform'")) return null;
      const from = "CHECK (visibility IN ('private','shared','team','org'))";
      const to = "CHECK (visibility IN ('private','shared','team','org','platform'))";
      if (!sql.includes(from)) throw new Error("resources.visibility 的 CHECK 形态与预期不符，拒绝执行");
      return sql.replace(from, to);
    });
    const a = rebuild('apps', (sql) => {
      if (sql.includes("'review'") && sql.includes("'draft'")) return null;
      const from = "CHECK (status IN ('active', 'suspended'))";
      const to = "CHECK (status IN ('draft','building','review','active','suspended','rejected'))";
      if (!sql.includes(from)) throw new Error('apps.status 的 CHECK 形态与预期不符，拒绝执行');
      return sql.replace(from, to);
    });
    db.exec('COMMIT');
    return { resources: r, apps: a };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA legacy_alter_table=OFF');
    db.exec('PRAGMA foreign_keys=ON');
  }
}

let result;
try {
  console.log('\n[1] 在库副本上执行重建');
  result = migrate();
  check('resources 行数不变', !result?.resources || result.resources.before === result.resources.after,
    result?.resources ? `${result.resources.before} → ${result.resources.after}` : '已是新 CHECK，跳过');
  check('apps 行数不变', !result?.apps || result.apps.before === result.apps.after,
    result?.apps ? `${result.apps.before} → ${result.apps.after}` : '已是新 CHECK，跳过');
  check('resources 索引数正确', !result?.resources || result.resources.idxCount === result.resources.expectedIdx);
  check('apps 索引数正确', !result?.apps || result.apps.idxCount === result.apps.expectedIdx);

  console.log('\n[2] 完整性校验');
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  check('PRAGMA foreign_key_check 为空', fk.length === 0, JSON.stringify(fk.slice(0, 3)));
  check('ledger 触发器仍在',
    db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE 'ledger_no_%'").get().n === 2);
  check('新 CHECK 含 platform', tableSql('resources').includes("'platform'"));
  check('新状态机含 review/draft',
    tableSql('apps').includes("'review'") && tableSql('apps').includes("'draft'"));

  console.log('\n[3] 约束真的生效（插入测试，随后清除）');
  const afterCounts = { resources: countOf('resources'), apps: countOf('apps') };
  const probe = 'res_m8_probe';
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`INSERT INTO resources (id, org_id, type, name, visibility, created_at)
                VALUES (?,?,?,?,?,?)`).run(probe, 'sanshi', 'kb', 'm8 probe', 'platform', new Date().toISOString());
    check("visibility='platform' 可写入", true);
    db.exec('ROLLBACK');   // 探针不落库
    check('探针已回滚', countOf('resources') === afterCounts.resources);
  } catch (e) {
    db.exec('ROLLBACK');
    check("visibility='platform' 可写入", false, e.message);
  }
  let illegalBlocked = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`INSERT INTO resources (id, org_id, type, name, visibility, created_at)
                VALUES (?,?,?,?,?,?)`).run(probe, 'sanshi', 'kb', 'm8 probe', 'nonsense', new Date().toISOString());
    db.exec('ROLLBACK');
  } catch { illegalBlocked = true; try { db.exec('ROLLBACK'); } catch {} }
  check('非法 visibility 仍被拦住', illegalBlocked);

  console.log('\n[4] 幂等：再跑一次不应损坏数据');
  const n1 = countOf('resources'), n2 = countOf('apps');
  try {
    migrate();
    check('二次迁移后行数不变', countOf('resources') === n1 && countOf('apps') === n2);
  } catch (e) {
    // 第二次 rebuild 的 SQL 已无旧 CHECK，按设计会抛「没有改写」—— 这正是幂等的信号
    check('二次迁移被安全拒绝（幂等）', e.message.includes('形态与预期不符') || e.message.includes('没有被改写'), e.message);
    check('拒绝后行数不变', countOf('resources') === n1 && countOf('apps') === n2);
  }
} catch (e) {
  console.error('\n迁移失败：', e.message);
  failCount++;
} finally {
  db.close();
}

console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);

if (!APPLY) {
  fs.rmSync(workDb, { force: true });
  console.log('dry-run：临时库已删除，真库未被修改。');
  console.log('确认无误后执行：node scripts/migrate-m8.mjs --apply（需先停容器）');
  process.exit(failCount ? 1 : 0);
}

if (failCount) {
  fs.rmSync(workDb, { force: true });
  console.error('校验有失败项，拒绝 --apply。真库未被修改。');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = `${realDb}.bak-m8-${stamp}`;
fs.copyFileSync(realDb, backup);
console.log('已备份真库 →', path.basename(backup));
// 原子替换：同卷 rename，失败时真库仍是原文件
fs.renameSync(workDb, realDb);
console.log('已替换真库。请重建镜像并复跑 scripts/verify-weave.mjs 的完整用例。');
