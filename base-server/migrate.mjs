/**
 * 迁移执行器（docs/weave/72 号 §2.7 A4 · 67 号 §12.11）
 *
 * 问题：以前每加一张表就写一个 `scripts/migrate-mX.mjs`，人肉记「跑没跑过」。
 * 两个环境（本地 / 101）必然分叉，而且问题只在线上才出现。
 *
 * 现在：sql/*.sql 按文件名里的 m<数字> 自然序执行，每次执行记一行 schema_migrations。
 *
 *   node base-server/migrate.mjs             # 默认 dry-run：只报告，不改库
 *   node base-server/migrate.mjs --apply     # 执行待办迁移
 *   node base-server/migrate.mjs --check     # 有待办或漂移就退出 1（CI / 上线前用）
 *   node base-server/migrate.mjs --baseline  # 给「表已存在但没有记录」的老库补登记（只登记不执行）
 *   node base-server/migrate.mjs --db <path> # 指定库（副本演练用）
 *
 * 铁律：
 *   1. 已应用的迁移**改内容即漂移**，只报不改、绝不重跑（重跑 DDL 比不跑更危险）。
 *   2. 只增不改：本执行器不提供 down / 回滚。回滚靠开关（69 号 §八），不靠改历史。
 *   3. 空库不许 --baseline：没有表就没有「已经跑过」这回事。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SQL_DIR = path.join(ROOT, 'sql');

const DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  filename    TEXT PRIMARY KEY,
  version     INTEGER NOT NULL,
  checksum    TEXT NOT NULL,
  applied_at  TEXT NOT NULL,
  duration_ms INTEGER
);
`;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

/** 供 server.mjs 启动时调用：传它自己的 db 句柄，不另开连接 */
export function ensureTable(db) {
  db.exec(DDL);
}

function tableExists(db) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  return Boolean(row);
}

/** sql/*.sql 清单，按 m<数字> 自然序（无前缀的排最后，再按文件名）
 *  dir 可覆盖（--sql-dir）：副本演练要在临时目录里试执行，不能动仓库里的 sql/。 */
export function listSqlFiles(dir = SQL_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((filename) => {
      const text = fs.readFileSync(path.join(dir, filename), 'utf8');
      const m = /^m(\d+)/i.exec(filename);
      return { filename, version: m ? Number(m[1]) : 9999, checksum: sha(text), bytes: text.length, text };
    })
    .sort((a, b) => (a.version - b.version) || a.filename.localeCompare(b.filename));
}

/** 比对磁盘与记录：{ pending, applied, drift, tracked } */
export function status(db, dir = SQL_DIR) {
  const files = listSqlFiles(dir);
  if (!tableExists(db)) return { tracked: false, pending: files, applied: [], drift: [], files };
  const rows = db.prepare('SELECT filename, version, checksum, applied_at, duration_ms FROM schema_migrations').all();
  const byName = new Map(rows.map((r) => [r.filename, r]));
  const pending = files.filter((f) => !byName.has(f.filename));
  const drift = files
    .filter((f) => byName.has(f.filename) && byName.get(f.filename).checksum !== f.checksum)
    .map((f) => ({ filename: f.filename, recorded: byName.get(f.filename).checksum, current: f.checksum }));
  return { tracked: true, pending, applied: rows, drift, files };
}

/** 启动时只要一个数字：还剩几条没跑（表都没建 → null，表示"未登记"） */
export function pendingCount(db) {
  const st = status(db);
  if (!st.tracked) return null;
  return st.pending.length;
}

function apply(db, file) {
  const started = Date.now();
  db.exec('BEGIN');
  try {
    db.exec(file.text);
    const ms = Date.now() - started;
    db.prepare('INSERT OR REPLACE INTO schema_migrations (filename, version, checksum, applied_at, duration_ms) VALUES (?, ?, ?, ?, ?)')
      .run(file.filename, file.version, file.checksum, new Date().toISOString(), ms);
    db.exec('COMMIT');
    return { ok: true, ms };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 事务可能已自动结束 */ }
    return { ok: false, error: e.message };
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────
function main(argv) {
  const has = (k) => argv.includes(k);
  const dbArgIdx = argv.indexOf('--db');
  const dirArgIdx = argv.indexOf('--sql-dir');
  const sqlDir = dirArgIdx >= 0 ? path.resolve(ROOT, argv[dirArgIdx + 1]) : SQL_DIR;
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/instance.dev.json'), 'utf8'));
  const dbPath = path.resolve(ROOT, dbArgIdx >= 0 ? argv[dbArgIdx + 1] : cfg.db.path);

  if (!fs.existsSync(dbPath)) {
    console.error(`找不到库：${dbPath}`);
    process.exit(1);
  }

  const db = new DatabaseSync(dbPath);
  try {
    const MODE = has('--apply') ? 'apply' : has('--baseline') ? 'baseline' : has('--check') ? 'check' : 'dry-run';
    console.log(`迁移执行器  模式=${MODE}`);
    console.log(`  库: ${path.relative(ROOT, dbPath)}`);
    console.log(`  SQL: ${path.relative(ROOT, sqlDir)}`);

    if (MODE === 'baseline') {
      const tables = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get();
      if (!tables.n) {
        console.error('空库不能用 --baseline：没有任何表，说明迁移一条都没跑过。直接用 --apply。');
        process.exit(1);
      }
    }

    const st = status(db, sqlDir);
    console.log(`  已登记: ${st.applied.length} 条　磁盘: ${st.files.length} 个文件　待执行: ${st.pending.length}　漂移: ${st.drift.length}`);

    if (st.drift.length) {
      console.error('\n⚠️ 漂移（已应用的迁移文件被改过，绝不重跑，请新增一个迁移文件代替）：');
      for (const d of st.drift) console.error(`   ${d.filename}  记录=${d.recorded} 现在=${d.current}`);
    }
    if (st.pending.length) {
      console.log('\n待执行：');
      for (const f of st.pending) console.log(`   m${f.version}  ${f.filename}  (${f.bytes} B)`);
    }

    if (MODE === 'check') {
      const bad = st.pending.length > 0 || st.drift.length > 0;
      console.log(bad ? '\n结果：不通过（有待执行或漂移）' : '\n结果：通过（无待执行、无漂移）');
      process.exit(bad ? 1 : 0);
    }

    if (MODE === 'baseline') {
      ensureTable(db);
      let n = 0;
      for (const f of st.pending) {
        db.prepare("INSERT OR REPLACE INTO schema_migrations (filename, version, checksum, applied_at, duration_ms) VALUES (?, ?, ?, ?, NULL)")
          .run(f.filename, f.version, f.checksum, new Date().toISOString());
        n += 1;
      }
      console.log(`\n已补登记 ${n} 条（未执行任何 DDL）。之后只跟踪新增的迁移文件。`);
      process.exit(0);
    }

    if (MODE === 'apply') {
      ensureTable(db);
      if (!st.pending.length) { console.log('\n没有待执行迁移。'); process.exit(0); }
      let done = 0;
      for (const f of st.pending) {
        const r = apply(db, f);
        if (!r.ok) {
          console.error(`\n❌ ${f.filename} 执行失败：${r.error}`);
          console.error(`   已成功 ${done} 条，失败这条没有登记，修好后重跑即可（前面的不会重跑）。`);
          process.exit(1);
        }
        done += 1;
        console.log(`   ✅ ${f.filename}  ${r.ms}ms`);
      }
      console.log(`\n完成：执行 ${done} 条。`);
      process.exit(0);
    }

    console.log('\n（dry-run，未改动数据库。加 --apply 执行）');
  } finally {
    db.close();
  }
}

// 只有直接运行时才走 CLI（被 server.mjs import 时不能有副作用）
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
