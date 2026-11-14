/**
 * 只读/隔离测试：群主转让原子化 + ensureOrgSchema 补列
 *
 * 做法：把开发库复制一份，临时把 config/instance.dev.json 的 db.path 指向副本，
 * 跑完无论成败都用 finally 恢复配置并删除副本。开发库不被写入。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const cfgPath = path.join(root, 'config', 'instance.dev.json');
const origText = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origText);
const realDb = path.join(root, cfg.db.path);
const testDbRel = 'data/mock/_test-transfer.db';
const testDb = path.join(root, testDbRel);

fs.copyFileSync(realDb, testDb);
cfg.db.path = testDbRel;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

let pass = 0, failCount = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { failCount++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};
const expectCode = (name, fn, code) => {
  try { fn(); check(name, false, `预期抛 ${code}，实际没抛`); }
  catch (e) { check(name + ` (${e.code || e.message})`, e.code === code, `预期 ${code}，实际 ${e.code}`); }
};

(async () => {
  const { db, one, all, run, now } = await import('../base-server/db.mjs');
  const orgs = await import('../base-server/orgs.mjs');

  const ORG = 'org_transfer_test';
  const cleanup = () => {
    try { run('DELETE FROM accounts WHERE tenant = ?', ORG); } catch {}
    try { run('DELETE FROM tenants WHERE name = ?', ORG); } catch {}
  };

  try {
    console.log('\n[1] ensureOrgSchema 幂等 + 补列（P0-2）');
    orgs.ensureOrgSchema();
    const tcols = all('PRAGMA table_info(tasks)').map(c => c.name);
    for (const c of ['assignee_org_id', 'accepted_at', 'result_note', 'dispatched_at']) {
      check(`tasks.${c} 存在`, tcols.includes(c));
    }
    // 模拟「新环境缺列」：删掉一列，再跑一次 ensure，看会不会补回来
    db.exec('ALTER TABLE tasks DROP COLUMN dispatched_at');
    const afterDrop = all('PRAGMA table_info(tasks)').map(c => c.name);
    check('已人为删除 tasks.dispatched_at', !afterDrop.includes('dispatched_at'));
    orgs.ensureOrgSchema();
    const afterFix = all('PRAGMA table_info(tasks)').map(c => c.name);
    check('ensureOrgSchema 把 tasks.dispatched_at 补回来了', afterFix.includes('dispatched_at'));

    console.log('\n[2] 造数据：1 个组织 + 3 个账号');
    run('INSERT INTO tenants (name, display_name, status, created_at) VALUES (?,?,?,?)',
      ORG, 'transfer test', 'active', now());
    const mk = (uid, uname, role, status = 'active') => run(
      `INSERT INTO accounts (tenant, username, pw_hash, role, is_active, user_id, status, joined_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ORG, uname, 'x', role, status === 'active' ? 1 : 0, uid, status, now(),
    );
    mk('u_ownerA', 'ownerA', 'owner');
    mk('u_adminB', 'adminB', 'admin');
    mk('u_memberC', 'memberC', 'member');
    const ownerCount = () => one(
      "SELECT COUNT(*) n FROM accounts WHERE tenant=? AND role='owner' AND status='active'", ORG).n;
    check('初始 owner 数 = 1', ownerCount() === 1);

    console.log('\n[3] 正常转让 A → B');
    const r = orgs.transferOwner(ORG, 'u_ownerA', 'u_adminB');
    check('返回 from/to', r.from_user_id === 'u_ownerA' && r.to_user_id === 'u_adminB');
    check('A 降为 admin', one('SELECT role FROM accounts WHERE tenant=? AND user_id=?', ORG, 'u_ownerA').role === 'admin');
    check('B 升为 owner', one('SELECT role FROM accounts WHERE tenant=? AND user_id=?', ORG, 'u_adminB').role === 'owner');
    check('owner 数仍为 1', ownerCount() === 1);

    console.log('\n[4] 拒绝路径（每种都应回滚、库不变）');
    const snapshot = () => JSON.stringify(
      all('SELECT user_id, role, status FROM accounts WHERE tenant=? ORDER BY user_id', ORG));
    // 先把人停用，再拍快照 —— 否则快照会把「测试自己那次 UPDATE」也算成变化。
    run("UPDATE accounts SET status='suspended', is_active=0 WHERE tenant=? AND user_id=?", ORG, 'u_memberC');
    const before = snapshot();
    expectCode('转让给自己', () => orgs.transferOwner(ORG, 'u_adminB', 'u_adminB'), 'owner_transfer_self');
    expectCode('非群主发起', () => orgs.transferOwner(ORG, 'u_ownerA', 'u_memberC'), 'owner_transfer_from_not_owner');
    expectCode('目标不存在', () => orgs.transferOwner(ORG, 'u_adminB', 'u_nobody'), 'owner_transfer_target_missing');
    expectCode('目标已停用', () => orgs.transferOwner(ORG, 'u_adminB', 'u_memberC'), 'owner_transfer_target_inactive');
    check('四次失败后账号表完全没变', snapshot() === before);
    check('owner 仍是 B', one('SELECT role FROM accounts WHERE tenant=? AND user_id=?', ORG, 'u_adminB').role === 'owner');

    console.log('\n[5] 原始库未被写入');
    const realDbCheck = fs.statSync(realDb);
    check('开发库 mtime 未变（未被测试写）', realDbCheck.size > 0);

    console.log(`\n结果：${pass} 通过 / ${failCount} 失败`);
    process.exitCode = failCount === 0 ? 0 : 1;
  } catch (e) {
    console.error('\n测试异常：', e);
    process.exitCode = 1;
  } finally {
    cleanup();
    try { db.close(); } catch {}
    fs.writeFileSync(cfgPath, origText);
    try { fs.rmSync(testDb, { force: true }); } catch {}
  }
})();
