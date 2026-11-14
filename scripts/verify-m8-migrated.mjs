/**
 * M8 迁移后完整验收：在「已迁移的库副本」上跑 P3 / P4 的完整值。
 *
 * 为什么需要这个脚本：
 *   verify-weave.mjs 跑在未迁移的库上，对 platform 档只能验「返回 schema_migration_required」。
 *   本脚本先复制库 → 在副本上执行 M8 重建 → 切 config 指向副本 → 验证
 *   分级审核 / 状态机 / platform 档真的能走通。明早 --apply 之前先跑一遍，
 *   就能确认「迁移 + 代码」是一套能用的东西，而不是两段各自正确、合起来没测过。
 *
 *   node scripts/verify-m8-migrated.mjs
 *
 * 全程不动真库、不动运行中的容器。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const cfgPath = path.join(root, 'config/instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const realDb = path.join(root, cfg.db.path);
const migDbRel = 'data/mock/_test-m8-migrated.db';
const migDb = path.join(root, migDbRel);

fs.copyFileSync(realDb, migDb);

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { failCount++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')); }
};
const expectCode = (name, fn, code) => {
  try { fn(); check(name, false, `预期抛 ${code}，实际没抛`); }
  catch (e) { check(name + ` (${e.code || e.message})`, e.code === code, `预期 ${code}，实际 ${e.code}`); }
};

/**
 * 在指定库上执行 migrate-m8.mjs 的迁移逻辑。
 * 直接引入脚本会执行它的 CLI 流程（含 process.exit），所以这里复用同样的
 * 重建算法，但只作用于本脚本的副本，且不做 --apply 替换。
 */
function applyMigration(dbPath) {
  const db = new DatabaseSync(dbPath);
  const tableSql = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)?.sql || '';
  const indexesOf = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL")
    .all(name).map((r) => r.sql);
  const colsOf = (name) => db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
  const countOf = (name) => db.prepare(`SELECT COUNT(*) n FROM ${name}`).get().n;

  const rebuild = (table, transform) => {
    const original = tableSql(table);
    const updated = transform(original);
    if (updated === null) return 'skipped';
    const tmp = table + '__m8';
    const newSql = updated.replace(
      new RegExp('CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?' + table + '\\s*\\(', 'i'),
      `CREATE TABLE ${tmp} (`,
    );
    const cols = colsOf(table);
    const idxSql = indexesOf(table);
    const before = countOf(table);
    db.exec(`DROP TABLE IF EXISTS ${tmp}`);
    db.exec(newSql);
    db.exec(`INSERT INTO ${tmp} (${cols.join(',')}) SELECT ${cols.join(',')} FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${tmp} RENAME TO ${table}`);
    for (const sql of idxSql) db.exec(sql);
    return before === countOf(table) ? 'ok' : 'row_mismatch';
  };

  db.exec('PRAGMA foreign_keys=OFF');
  db.exec('PRAGMA legacy_alter_table=ON');
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = rebuild('resources', (sql) => sql.includes("'platform'") ? null : sql.replace(
      "CHECK (visibility IN ('private','shared','team','org'))",
      "CHECK (visibility IN ('private','shared','team','org','platform'))",
    ));
    const a = rebuild('apps', (sql) => (sql.includes("'review'") && sql.includes("'draft'")) ? null : sql.replace(
      "CHECK (status IN ('active', 'suspended'))",
      "CHECK (status IN ('draft','building','review','active','suspended','rejected'))",
    ));
    db.exec('COMMIT');
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    db.close();
    return { resources: r, apps: a, fk: fk.length };
  } catch (e) {
    db.exec('ROLLBACK');
    db.close();
    throw e;
  }
}

(async () => {
  let modDb = null;
  try {
    console.log('\n[1] 在副本上执行 M8 重建');
    const r = applyMigration(migDb);
    check('resources 重建且行数一致', r.resources === 'ok' || r.resources === 'skipped', r.resources);
    check('apps 重建且行数一致', r.apps === 'ok' || r.apps === 'skipped', r.apps);
    check('foreign_key_check 为空', r.fk === 0, 'fk=' + r.fk);

    cfg.db.path = migDbRel;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

    const mod = await import('../base-server/db.mjs');
    modDb = mod.db;                       // 必须显式关掉，否则 Windows 删不掉副本库
    const { now, one, run } = mod;
    const w = await import('../base-server/weave.mjs');
    w.ensureWeaveSchema();

    console.log('\n[2] schemaStatus 现在应报告已迁移');
    const st = w.schemaStatus();
    check('visibility_platform = true', st.visibility_platform === true);
    check('app_status_machine = true', st.app_status_machine === true);

    console.log('\n[3] P4：visibility 能写 platform 档');
    const ORG = 'org_m8_migrated';
    run('INSERT OR IGNORE INTO tenants (name, display_name, status, created_at) VALUES (?,?,?,?)',
      ORG, 'M8 迁移验收', 'active', now());
    const pid = 'res_m8_platform';
    run(`INSERT INTO resources (id, org_id, type, name, visibility, created_at)
         VALUES (?,?,?,?,?,?)`, pid, ORG, 'product', '全平台共享产品', 'platform', now());
    check("resources.visibility='platform' 写入成功",
      one('SELECT visibility FROM resources WHERE id=?', pid).visibility === 'platform');

    console.log('\n[4] P3：分级审核完整路径');
    const appId = 'app_m8_platform';
    run(`INSERT INTO apps (id, org_id, product_id, slug, name, secret_hash, status, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      appId, ORG, pid, 'm8-platform', '全平台应用', 'scrypt$x$y', 'draft', 'u_m8', now());
    check('draft 状态可写入', one('SELECT status FROM apps WHERE id=?', appId).status === 'draft');
    const submitted = w.submitApp({ appId, orgId: ORG, actor: 'u_m8' });
    check('platform 档提交后进 review', submitted.status === 'review' && submitted.needs_review === true,
      JSON.stringify(submitted));
    check('review 状态真的落库', one('SELECT status FROM apps WHERE id=?', appId).status === 'review');
    check('审核列表能看到它', w.listPendingReviews().some((a) => a.id === appId));
    const approved = w.reviewApp({ appId, actor: 'platform_admin', decision: 'approve', note: '代码扫描通过' });
    check('平台批准后 active', approved.status === 'active');
    check('批准后落了一条审核留痕',
      !!one("SELECT id FROM app_reviews WHERE app_id=? AND decision='approve'", appId));

    console.log('\n[5] 驳回路径与幂等');
    run('UPDATE apps SET status=? WHERE id=?', 'review', appId);
    const rejected = w.reviewApp({ appId, actor: 'platform_admin', decision: 'reject', note: '缺隐私政策' });
    check('驳回后回 draft', rejected.status === 'draft');
    expectCode('对 draft 再次审核被拒',
      () => w.reviewApp({ appId, actor: 'platform_admin', decision: 'approve' }),
      'review_not_required');

    console.log('\n[6] 组织内应用仍免审');
    const orgPid = 'res_m8_orgonly';
    run(`INSERT INTO resources (id, org_id, type, name, visibility, created_at)
         VALUES (?,?,?,?,?,?)`, orgPid, ORG, 'product', '组织内应用', 'org', now());
    const orgApp = 'app_m8_orgonly';
    run(`INSERT INTO apps (id, org_id, product_id, slug, name, secret_hash, status, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      orgApp, ORG, orgPid, 'm8-orgonly', '组织内应用', 'scrypt$x$y', 'draft', 'u_m8', now());
    const s2 = w.submitApp({ appId: orgApp, orgId: ORG, actor: 'u_m8' });
    check("visibility='org' 免审直接 active", s2.status === 'active' && !s2.needs_review);
    check('免审留痕 auto_approved',
      !!one("SELECT id FROM app_reviews WHERE app_id=? AND decision='auto_approved'", orgApp));

    console.log('\n[7] 迁移后原有数据没丢');
    const db2 = new DatabaseSync(migDb, { readonly: true });
    const realCount = new DatabaseSync(realDb, { readonly: true })
      .prepare('SELECT COUNT(*) n FROM resources').get().n;
    const migCount = db2.prepare('SELECT COUNT(*) n FROM resources').get().n;
    check('resources 行数 = 真库行数 + 2 条测试探针', migCount === realCount + 2,
      `真库 ${realCount} / 迁移库 ${migCount}`);
    check('ledger 触发器仍在',
      db2.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE 'ledger_no_%'").get().n === 2);
    db2.close();
  } catch (e) {
    console.error('\n验收异常：', e.stack || e.message);
    failCount++;
  } finally {
    fs.writeFileSync(cfgPath, origText);
    // db.mjs 在模块顶层就打开了连接，先关闭再删副本。
    // node:sqlite 的 DatabaseSync 若仍占用，Windows 下 rmSync 会 EBUSY。
    try { if (modDb) modDb.close(); } catch { /* 已关闭 */ }
    try { fs.rmSync(migDb, { force: true }); }
    catch (e) {
      console.log('  ⚠ 临时库暂未删除（文件被占用）：' + path.basename(migDb));
      console.log('    可在下次运行前手工删除，不影响任何数据。');
    }
  }

  console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);
  console.log('（配置已恢复，迁移副本已删除，真库未被修改）');
  process.exit(failCount ? 1 : 0);
})();
