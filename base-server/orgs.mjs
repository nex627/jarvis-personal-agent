/**
 * 组织 = 群组（2026-11-14 第三轮模型修正）
 *
 * ── 这一版纠正了什么 ──────────────────────────────────────────────────────
 * 前两轮把身份分成「普通成员 / 组织管理员 / 平台运营」三层，等于说人是被
 * 平台"指派"到某个组织里的。真实的产品形态不是这样：
 *
 *   人          一个账号，前台登录一次。可以不属于任何组织，也可以属于十个。
 *   组织        是个群组：谁都能建，建完就是群主；别人可以扫码/邀请/申请进来。
 *   组内角色    owner / admin / member / viewer —— 是**群里的身份**。
 *               同一个人在 A 组是群主、在 B 组只是普通成员，这很正常。
 *   平台        只做治理：审核组织（通过/驳回）、解散组织、封停账号。
 *               平台不进群，也不替群主决定谁能进。
 *
 * 所以「组织管理员」不是一种人，而是某个人在某个组织里的角色。这一条如果
 * 在数据模型上不成立（比如 user_id 全局唯一），上层怎么改都是错的 —— 这正是
 * 本轮同时要拆掉 accounts 上那个全局唯一索引的原因。
 *
 * ── 边界没变 ──────────────────────────────────────────────────────────────
 * org_id 仍然是业务表的硬隔离边界（tasks / resources / ledger 都带它）。
 * 「组织像群组」只改人与组织的关系，不改数据隔离口径。
 */
import { randomUUID, randomBytes } from 'node:crypto';
import { db, now, one, all, run } from './db.mjs';

export const ORG_ADMIN_ROLES = new Set(['owner', 'admin']);
export const ORG_ROLES = new Set(['owner', 'admin', 'member', 'viewer']);

const isAdminRole = (r) => ORG_ADMIN_ROLES.has(String(r || ''));

// ---------------------------------------------------------------- 建表 / 升级
function columnsOf(table) {
  return all(`PRAGMA table_info(${table})`).map((c) => c.name);
}
function ensureColumn(table, column, ddl) {
  if (!columnsOf(table).includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

/**
 * sql/m6-org-groups.sql 的等价 DDL。
 * 放在启动期执行（而不是只靠 entrypoint），是因为 entrypoint 只在库不存在时
 * 初始化 —— 已经有数据卷的实例升级后不会重跑迁移，必须在这里补齐。
 */
export function ensureOrgSchema() {
  // 组织自身
  ensureColumn('tenants', 'description', 'TEXT');
  ensureColumn('tenants', 'join_policy', "TEXT DEFAULT 'invite'");
  ensureColumn('tenants', 'review_status', "TEXT DEFAULT 'approved'");
  ensureColumn('tenants', 'created_by', 'TEXT');
  ensureColumn('tenants', 'reviewed_by', 'TEXT');
  ensureColumn('tenants', 'reviewed_at', 'TEXT');
  ensureColumn('tenants', 'review_note', 'TEXT');
  ensureColumn('tenants', 'dissolved_at', 'TEXT');
  ensureColumn('tenants', 'dissolved_by', 'TEXT');
  ensureColumn('tenants', 'dissolve_reason', 'TEXT');

  // 成员关系
  ensureColumn('accounts', 'status', "TEXT DEFAULT 'active'");
  ensureColumn('accounts', 'invited_by', 'TEXT');
  ensureColumn('accounts', 'apply_note', 'TEXT');

  // 一个人可以在多个组织里 —— 拆掉 user_id 的全局唯一，改成组内唯一。
  const idx = all('PRAGMA index_list(accounts)').map((r) => r.name);
  if (!idx.includes('idx_accounts_org_uid')) {
    db.exec('DROP INDEX IF EXISTS idx_accounts_uid');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_org_uid ON accounts(tenant, user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_accounts_uid ON accounts(user_id)');

  db.exec(`
    CREATE TABLE IF NOT EXISTS org_invites (
      code       TEXT PRIMARY KEY,
      org_id     TEXT NOT NULL,
      role       TEXT NOT NULL DEFAULT 'member',
      max_uses   INTEGER NOT NULL DEFAULT 1,
      used       INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      revoked    INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invite_org ON org_invites(org_id);

    CREATE TABLE IF NOT EXISTS org_join_requests (
      id         TEXT PRIMARY KEY,
      org_id     TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      username   TEXT NOT NULL,
      note       TEXT,
      status     TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','approved','rejected','cancelled')),
      decided_by TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_join_pending
      ON org_join_requests(org_id, user_id) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_join_org ON org_join_requests(org_id, status);
  `);

  // ---- sql/m4-cross-org.sql 的等价 DDL ----
  // 为什么也放这里：entrypoint 只在「库不存在」时初始化，已有数据卷升级后不会重跑
  // 迁移脚本。当前开发库的四列是手工 ALTER 补的，新环境不会自动有 —— 于是「一派单
  // 就报 no such column」。补在这里，两条路径都用同一份逻辑。
  const hasTasks = all(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'",
  ).length > 0;
  if (hasTasks) {
    ensureColumn('tasks', 'assignee_org_id', 'TEXT'); // 承接方组织；NULL = 组织内任务
    ensureColumn('tasks', 'accepted_at', 'TEXT');     // 承接时间
    ensureColumn('tasks', 'result_note', 'TEXT');     // 承接方交付说明
    ensureColumn('tasks', 'dispatched_at', 'TEXT');   // 派单时间（看对方响应时长）
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_task_asg_org ON tasks(assignee_org_id, status)',
    );
  }

  // 租户 ↔ 引擎组织映射：引擎 org id 形如 org_1794627191210_ca7c8f61，
  // 直接当 tenant 用会凭空建出孤儿租户。NULL 不参与唯一约束。
  if (columnsOf('tenants').length > 0) {
    ensureColumn('tenants', 'engine_org_id', 'TEXT');
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_engine_org
         ON tenants(engine_org_id) WHERE engine_org_id IS NOT NULL`,
    );
  }
}

// ---------------------------------------------------------------- 人
/** 这个 username 在平台上是否已经有身份（跨组织同一个人）。 */
export function personIdOf(username) {
  const row = one(
    `SELECT user_id FROM accounts
      WHERE username = ? AND user_id IS NOT NULL
      ORDER BY (status = 'active') DESC, joined_at LIMIT 1`,
    String(username || '').trim(),
  );
  return row?.user_id || null;
}

export function membershipOf(orgId, userId) {
  return one(
    `SELECT a.user_id, a.username, a.role, a.status, a.joined_at, a.invited_by,
            t.name AS org_id, t.display_name, t.status AS org_status,
            t.join_policy, t.review_status
       FROM accounts a JOIN tenants t ON t.name = a.tenant
      WHERE a.tenant = ? AND a.user_id = ? /* org_id = tenant */`,
    orgId, userId,
  );
}

/** 某人所在的全部组织（含待审批 / 已停用，前端据此显示不同状态）。 */
export function listMyOrgs(userId) {
  return all(
    `SELECT t.name AS org_id, t.display_name, t.description,
            t.status AS org_status, t.join_policy, t.review_status,
            a.role, a.status AS member_status, a.joined_at
       FROM accounts a JOIN tenants t ON t.name = a.tenant
      WHERE a.user_id = ? AND a.status IN ('active','pending','suspended')
      ORDER BY (a.role = 'owner') DESC, a.joined_at`,
    userId,
  );
}

// ---------------------------------------------------------------- 组织
export function getOrg(orgId) {
  return one(
    `SELECT name AS org_id, display_name, description, status, join_policy,
            review_status, created_by, reviewed_by, reviewed_at, review_note,
            dissolved_at, dissolved_by, dissolve_reason, created_at
       FROM tenants WHERE name = ?`,
    orgId,
  );
}

export function orgSlugFree(orgId) {
  return !one('SELECT name FROM tenants WHERE name = ?', orgId);
}

export function insertOrg({ orgId, displayName, description, joinPolicy, createdBy, reviewStatus }) {
  run(
    `INSERT INTO tenants
       (name, display_name, status, created_at, description, join_policy, review_status, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    orgId, displayName || orgId, 'active', now(),
    description || null,
    ['open', 'apply', 'invite'].includes(joinPolicy) ? joinPolicy : 'invite',
    reviewStatus || 'pending',
    createdBy || null,
  );
  run('INSERT OR IGNORE INTO permissions (tenant, engine_base) VALUES (?,?)', orgId, 'local-dev');
  return getOrg(orgId);
}

export function updateOrg(orgId, { displayName, description, joinPolicy }) {
  const fields = [], values = [];
  if (displayName !== undefined) { fields.push('display_name = ?'); values.push(String(displayName)); }
  if (description !== undefined) { fields.push('description = ?'); values.push(String(description || '')); }
  if (joinPolicy !== undefined && ['open', 'apply', 'invite'].includes(joinPolicy)) {
    fields.push('join_policy = ?'); values.push(joinPolicy);
  }
  if (!fields.length) return getOrg(orgId);
  run(`UPDATE tenants SET ${fields.join(', ')} WHERE name = ?`, ...values, orgId);
  return getOrg(orgId);
}

/** 平台审核：通过 / 驳回。驳回只改审核状态，不替群主解散。 */
export function reviewOrg(orgId, decision, note, actor) {
  const reviewStatus = decision === 'approve' ? 'approved' : 'rejected';
  run(
    `UPDATE tenants SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?
      WHERE name = ?`,
    reviewStatus, actor || null, now(), note || null, orgId,
  );
  return getOrg(orgId);
}

/** 平台解散：组织停用 + 全员退出。数据保留（org_id 上的业务表一行不删）。 */
export function dissolveOrg(orgId, reason, actor) {
  run(
    `UPDATE tenants SET status = 'dissolved', dissolved_at = ?, dissolved_by = ?, dissolve_reason = ?
      WHERE name = ?`,
    now(), actor || null, reason || null, orgId,
  );
  run("UPDATE accounts SET status = 'left' WHERE tenant = ?", orgId);
  run("UPDATE org_invites SET revoked = 1 WHERE org_id = ?", orgId);
  return getOrg(orgId);
}

export function provisionedOwnerCount(orgId) {
  return one(
    "SELECT COUNT(*) AS n FROM accounts WHERE tenant = ? AND role = 'owner' AND status = 'active'",
    orgId,
  ).n;
}

// ---------------------------------------------------------------- 成员
export function listMembers(orgId) {
  return all(
    `SELECT user_id, username, role, status, invited_by, is_active, joined_at
       FROM accounts WHERE tenant = ? /* org_id = tenant */
      ORDER BY (role = 'owner') DESC, (role = 'admin') DESC, joined_at`,
    orgId,
  );
}

export function setMemberStatus(orgId, userId, status) {
  run('UPDATE accounts SET status = ?, is_active = ? WHERE tenant = ? AND user_id = ?',
    status, status === 'active' ? 1 : 0, orgId, userId);
}

export function setMemberRole(orgId, userId, role) {
  if (!ORG_ROLES.has(role)) throw new Error('角色只允许 owner/admin/member/viewer');
  run('UPDATE accounts SET role = ? WHERE tenant = ? AND user_id = ?', role, orgId, userId);
}

/**
 * 群主转让 —— 必须原子。
 *
 * 为什么不能用两次 setMemberRole：
 *   先「把 B 升成 owner」，再「把 A 降成 admin」。中间任何一步失败（异常、进程被杀、
 *   磁盘满），库里就出现两个 owner 或零个 owner。而「群主不能直接退出」这条校验
 *   依赖「有且仅有一个 owner」这个前提 —— 一旦破了，A 退出永远被 owner_must_transfer
 *   挡住，B 也退不了，变成死结。这正是 [07 P0-3] / [27 §4.2] 记的那个缺口。
 *
 * 所以：一个事务里既降又升，并在事务内校验 owner 计数恰为 1，不满足就整体回滚。
 *
 * 口径：原群主降为 admin（不是 member）—— 转让是交接责任，不是免职；
 * 真想让他变普通成员，接手后再用 setMemberRole 调整。
 */
export function transferOwner(orgId, fromUserId, toUserId) {
  const fail = (code, msg) => {
    const e = new Error(msg);
    e.code = code;
    return e;
  };
  if (!orgId || !fromUserId || !toUserId) {
    throw fail('owner_transfer_invalid', '群主转让参数不完整');
  }
  if (String(fromUserId) === String(toUserId)) {
    throw fail('owner_transfer_self', '不能把群主转让给自己');
  }

  // 注意：db 是 node:sqlite 的 DatabaseSync，没有 better-sqlite3 那种
  // db.transaction() 包装，必须手写 BEGIN / COMMIT / ROLLBACK。
  // 用 BEGIN IMMEDIATE 而不是 BEGIN：立刻拿写锁，避免并发下两个请求都读到
  // 「只有一个 owner」的旧状态、然后各自升一个人上去。
  db.exec('BEGIN IMMEDIATE');
  try {
    const from = one(
      'SELECT role, status FROM accounts WHERE tenant = ? AND user_id = ?',
      orgId, fromUserId,
    );
    const to = one(
      'SELECT role, status FROM accounts WHERE tenant = ? AND user_id = ?',
      orgId, toUserId,
    );
    if (!from) throw fail('owner_transfer_from_missing', '发起人不在该组织中');
    if (from.role !== 'owner') throw fail('owner_transfer_from_not_owner', '只有群主可以转让群主');
    if (!to) throw fail('owner_transfer_target_missing', '目标成员不在该组织中');
    if (String(to.status || '') !== 'active') {
      throw fail('owner_transfer_target_inactive', '目标成员不是有效状态，不能接任群主');
    }
    if (from.status !== 'active') {
      throw fail('owner_transfer_from_inactive', '发起人不是有效状态，请由平台处理');
    }

    // 一降一升，同一事务内完成。
    run("UPDATE accounts SET role = 'admin' WHERE tenant = ? AND user_id = ?", orgId, fromUserId);
    run("UPDATE accounts SET role = 'owner' WHERE tenant = ? AND user_id = ?", orgId, toUserId);

    // 不变式：这个组必须有且仅有一个 active 的 owner。
    const n = one(
      "SELECT COUNT(*) AS n FROM accounts WHERE tenant = ? AND role = 'owner' AND status = 'active'",
      orgId,
    ).n;
    if (n !== 1) {
      throw fail('owner_count_invariant', `转让后群主数应为 1，实际 ${n}，已回滚`);
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 已回滚或未开事务 */ }
    throw e;
  }

  return { org_id: orgId, from_user_id: fromUserId, to_user_id: toUserId };
}

// ---------------------------------------------------------------- 邀请码
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉 I/O/0/1，免抄错
function newCode() {
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export function createInvite({ orgId, role = 'member', maxUses = 1, ttlHours = 72, createdBy }) {
  const code = newCode();
  const expiresAt = ttlHours ? new Date(Date.now() + ttlHours * 3600_000).toISOString() : null;
  run(
    `INSERT INTO org_invites (code, org_id, role, max_uses, used, expires_at, created_by, created_at)
     VALUES (?,?,?,?,0,?,?,?)`,
    code, orgId, ORG_ROLES.has(role) && role !== 'owner' ? role : 'member',
    Math.max(1, Number(maxUses) || 1), expiresAt, createdBy || null, now(),
  );
  return one('SELECT * FROM org_invites WHERE code = ?', code);
}

export function listInvites(orgId) {
  return all(
    `SELECT code, role, max_uses, used, expires_at, revoked, created_by, created_at
       FROM org_invites WHERE org_id = ? ORDER BY created_at DESC`,
    orgId,
  );
}

export function revokeInvite(orgId, code) {
  run('UPDATE org_invites SET revoked = 1 WHERE org_id = ? AND code = ?', orgId, code);
}

export function inviteUsable(code) {
  const inv = one('SELECT * FROM org_invites WHERE code = ?', String(code || '').trim().toUpperCase());
  if (!inv) return { error: 'invite_not_found' };
  if (inv.revoked) return { error: 'invite_revoked' };
  if (inv.used >= inv.max_uses) return { error: 'invite_used_up' };
  if (inv.expires_at && Date.parse(inv.expires_at) < Date.now()) return { error: 'invite_expired' };
  const org = getOrg(inv.org_id);
  if (!org || org.status !== 'active') return { error: 'org_unavailable' };
  return { invite: inv, org };
}

export function consumeInvite(code) {
  run('UPDATE org_invites SET used = used + 1 WHERE code = ?', code);
}

// ---------------------------------------------------------------- 申请加入
export function listJoinRequests(orgId, status = 'pending') {
  return all(
    `SELECT id, org_id, user_id, username, note, status, decided_by, decided_at, created_at
       FROM org_join_requests WHERE org_id = ? AND status = ?
      ORDER BY created_at`,
    orgId, status,
  );
}

export function pendingRequestOf(orgId, userId) {
  return one(
    "SELECT id FROM org_join_requests WHERE org_id = ? AND user_id = ? AND status = 'pending'",
    orgId, userId,
  );
}

export function createJoinRequest({ orgId, userId, username, note }) {
  const id = `jr_${randomUUID().slice(0, 8)}`;
  run(
    `INSERT INTO org_join_requests (id, org_id, user_id, username, note, status, created_at)
     VALUES (?,?,?,?,?,'pending',?)`,
    id, orgId, userId, username, note || null, now(),
  );
  return one('SELECT * FROM org_join_requests WHERE id = ?', id);
}

export function getJoinRequest(id) {
  return one('SELECT * FROM org_join_requests WHERE id = ?', id);
}

export function decideJoinRequest(id, decision, actor) {
  run(
    'UPDATE org_join_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?',
    decision === 'approve' ? 'approved' : 'rejected', actor || null, now(), id,
  );
  return getJoinRequest(id);
}
