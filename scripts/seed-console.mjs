/**
 * 后台（平台管理端）账号种子。幂等，可反复跑。
 *
 *   node scripts/seed-console.mjs
 *
 * ── 2026-11-14 第二轮修正：后台只属于平台运营 ────────────────────────────
 * 上一版给每个在册组织都建了一个 `<组织名>_admin` 的后台账号，这是把
 * 「组织管理员」放错了地方。正确的分层是三档：
 *
 *   平台运营    后台（/console）  能看见所有客户组织：开户、停用、后台账号
 *   组织管理员  前台（/org）     只在自己组织内管人、管额度、管智能体
 *   普通成员    前台（/）        只有自己的工作台
 *
 * 组织管理员原本就是引擎里的 role=admin 用户，不需要也不该再有一个
 * 后台账号 —— 那种账号现在连登录都会被 403 拒掉（console_routes 里）。
 *
 * 因此这个脚本只建平台运营账号；历史上遗留的 org_admin 后台账号会被
 * **停用**（不是删除：删了就没有审计线索了，停用同样进不来）。
 *
 * 初始密码取 CONSOLE_INIT_PASSWORD，未设则用 Sanshi@2026。
 * 已存在的账号一律不动密码 —— 改过的密码不会被这个脚本覆盖回去。
 */
import { all, run } from '../base-server/db.mjs';
import * as consoleAuth from '../base-server/console.mjs';

const INIT_PASSWORD = process.env.CONSOLE_INIT_PASSWORD || 'Sanshi@2026';

consoleAuth.ensureConsoleSchema();

// 1. 历史清理：后台不允许组织管理员账号存活
const legacy = all("SELECT id, username FROM console_accounts WHERE role = 'org_admin' AND status = 'active'");
for (const row of legacy) {
  run("UPDATE console_accounts SET status = 'disabled' WHERE id = ?", row.id);
  run('DELETE FROM console_sessions WHERE account_id = ?', row.id);
  console.log(`[seed-console] 停用遗留组织管理员后台账号：${row.username}`);
}

// 2. 平台运营账号
if (!consoleAuth.findConsoleAccount('admin')) {
  consoleAuth.createConsoleAccount({
    username: 'admin',
    password: INIT_PASSWORD,
    displayName: '平台运营 · 超级管理员',
    role: 'platform',
  });
  console.log(`[seed-console] 新建平台账号 admin（初始密码 ${INIT_PASSWORD}）`);
}

console.log('[seed-console] 后台账号表就绪');
for (const r of consoleAuth.listConsoleAccounts()) {
  console.log(
    `  ${r.role === 'platform' ? '平台' : '组织(已停用)'}  ${r.username.padEnd(24)}` +
    ` ${r.org_scope || '全平台'}  ${r.status}`,
  );
}
