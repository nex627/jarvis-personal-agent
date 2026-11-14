/**
 * 迁移实测脚本（一次性，不入测试套件）：
 * 在真实 data/db/messages.db 的副本上验证 org-migration 幂等与等价性。
 * 用法：npx tsx scripts/verify-org-migration.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SRC = path.resolve('data/db/messages.db');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'org-mig-verify-'));
const dbDir = path.join(tmpDir, 'db');
const groupsDir = path.join(tmpDir, 'groups');
fs.mkdirSync(dbDir, { recursive: true });
fs.mkdirSync(groupsDir, { recursive: true });
fs.copyFileSync(SRC, path.join(dbDir, 'messages.db'));

// 注入 config 指向副本（在 import db 之前）
process.env.STORE_DIR = dbDir;
process.env.GROUPS_DIR = groupsDir;

async function main(): Promise<void> {
  const { initDatabase, closeDatabase, getDb } = await import('../src/db.js');
  initDatabase();

  const before = snapshot(getDb());
  const { runOrgMigrationOnce } = await import('../src/orgs/org-migration.js');
  const report = runOrgMigrationOnce();
  const after = snapshot(getDb());
  const rerun = runOrgMigrationOnce();

  console.log('=== 迁移实测报告（真实 DB 副本） ===');
  console.log('before:', JSON.stringify(before, null, 2));
  console.log('report:', {
    alreadyDone: report.alreadyDone,
    orgsCreated: report.orgsCreated,
    walletsMigrated: report.walletsMigrated,
    transactionsBackfilled: report.transactionsBackfilled,
    heavyDailyUsers: report.heavyDailyUsers.length,
  });
  console.log('after:', JSON.stringify(after, null, 2));
  console.log('rerun.alreadyDone:', rerun.alreadyDone);

  // 等价性断言
  const checks: string[] = [];
  checks.push(`用户数一致: ${before.users} → ${after.users} ${before.users === after.users ? 'PASS' : 'FAIL'}`);
  checks.push(`钱包行数一致: ${before.wallets} → ${after.wallets} ${before.wallets === after.wallets ? 'PASS' : 'FAIL'}`);
  checks.push(`钱包余额合计一致: ${before.walletBalance} → ${after.walletBalance} ${Math.abs(before.walletBalance - after.walletBalance) < 1e-6 ? 'PASS' : 'FAIL'}`);
  checks.push(`流水行数一致: ${before.transactions} → ${after.transactions} ${before.transactions === after.transactions ? 'PASS' : 'FAIL'}`);
  checks.push(`无孤儿用户(无org非admin): ${after.usersWithoutOrg} ${after.usersWithoutOrg === 0 ? 'PASS' : 'FAIL'}`);
  checks.push(`重跑幂等: ${rerun.alreadyDone ? 'PASS' : 'FAIL'}`);
  console.log(checks.join('\n'));

  closeDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const failed = checks.filter((c) => c.endsWith('FAIL'));
  if (failed.length > 0) {
    console.error(`\n${failed.length} 项检查失败`);
    process.exit(1);
  }
  console.log('\n全部通过 ✓');
}

function snapshot(db: {
  prepare: (sql: string) => { get: (...args: unknown[]) => unknown };
}) {
  const n = (sql: string): number =>
    Number((db.prepare(sql).get() as { n: number }).n || 0);
  return {
    users: n('SELECT COUNT(*) AS n FROM users'),
    wallets: n('SELECT COUNT(*) AS n FROM credit_wallets'),
    walletBalance: Number(
      (db.prepare('SELECT COALESCE(SUM(balance),0) AS n FROM credit_wallets').get() as { n: number }).n,
    ),
    transactions: n('SELECT COUNT(*) AS n FROM credit_transactions'),
    usersWithoutOrg: n(
      "SELECT COUNT(*) AS n FROM users WHERE (org_id IS NULL OR org_id='') AND role != 'admin' AND deleted_at IS NULL",
    ),
  };
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
