/**
 * 存量迁移（幂等可重跑，启动时执行一次 runOrgMigrationOnce）：
 *
 * M1 建新表/加列（initDatabase 已做，此处复核 no-op）
 * M2 老账号 → 单人组织（标准版、valid_to=NULL 待补录，Q2 定版）
 * M3 钱包搬迁：credit_wallets(user_id 键) → (org_id 键)，余额原样、granted=0
 *    （存量余额全部视为已付款充值——老客户已付费，不参与"随版本作废"）
 * M4 流水回填：credit_transactions.org_id = 用户所属单人组织；
 *    重建 CHECK 加 'expire' 类型（SQLite CHECK 无法 ALTER，拷表重建）
 * M5 迁移报告：历史单日用量 >300 的老客户清单（300/日→300/月口径变化，
 *    R1 风险缓和工具），写 org_plan_events(action='manual_edit', note='migration')
 *
 * 行为等价验证（V1-V5）由 tests/orgs-core.test.ts 覆盖。
 * 幂等铁律：以 router_state.org_migration_done 为闸 + 每步自带幂等判定，
 * 任意一步失败可直接重跑。
 */

import { getDb } from '../db.js';
import { logger } from '../logger.js';
import { invalidateOrgContextCache } from './org-context.js';

const MIGRATION_KEY = 'org_migration_done';
const MIGRATION_VERSION = '1';

export interface OrgMigrationReport {
  alreadyDone: boolean;
  orgsCreated: number;
  walletsMigrated: number;
  transactionsBackfilled: number;
  heavyDailyUsers: Array<{
    user_id: string;
    username: string;
    max_daily_credits: number;
    max_daily_date: string;
  }>;
}

/** 迁移是否已完成（router_state 闸）。 */
export function isOrgMigrationDone(): boolean {
  try {
    const row = getDb()
      .prepare('SELECT value FROM router_state WHERE key = ?')
      .get(MIGRATION_KEY) as { value: string } | undefined;
    return row?.value === MIGRATION_VERSION;
  } catch {
    return false;
  }
}

/**
 * 执行一次迁移（幂等）：已完成时直接返回 alreadyDone=true。
 * 全程单事务；失败抛错（下次启动重跑）。
 */
export function runOrgMigrationOnce(): OrgMigrationReport {
  if (isOrgMigrationDone()) {
    return {
      alreadyDone: true,
      orgsCreated: 0,
      walletsMigrated: 0,
      transactionsBackfilled: 0,
      heavyDailyUsers: [],
    };
  }
  const db = getDb();
  const report: OrgMigrationReport = {
    alreadyDone: false,
    orgsCreated: 0,
    walletsMigrated: 0,
    transactionsBackfilled: 0,
    heavyDailyUsers: [],
  };

  const tx = db.transaction(() => {
    const now = new Date().toISOString();

    // ---- M2：无 org_id 的非 admin 活跃用户 → 单人组织（标准版）----
    const orphans = db
      .prepare(
        `SELECT id, username, display_name FROM users
         WHERE (org_id IS NULL OR org_id = '')
           AND role != 'admin' AND deleted_at IS NULL`,
      )
      .all() as Array<{ id: string; username: string; display_name: string }>;
    for (const user of orphans) {
      const orgId = `org_${Date.now()}_${user.id.slice(-8)}_${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      db.prepare(
        `INSERT INTO client_orgs (
          id, name, owner_user_id, plan, extra_seats, valid_from, valid_to,
          status, status_changed_at, crm_sharing_enabled, created_at, updated_at
        ) VALUES (?, ?, ?, 'standard', 0, ?, NULL, 'active', NULL, 1, ?, ?)`,
      ).run(orgId, user.username, user.id, now, now, now);
      db.prepare(
        'UPDATE users SET org_id = ?, org_role = ?, updated_at = ? WHERE id = ?',
      ).run(orgId, 'org_owner', now, user.id);
      report.orgsCreated += 1;
    }

    // ---- M3：钱包搬迁（legacy user_id 键 → org 键，幂等）----
    // 判定标准：主键（PK）必须是 org_id（仅存在 org_id 列不够——initDatabase
    // 的 ensureColumn 会给老表补列，但 PK 仍是 user_id）
    const walletCols = db.prepare('PRAGMA table_info(credit_wallets)').all() as Array<{
      name: string;
      pk: number;
    }>;
    const walletPkIsOrg = walletCols.some((c) => c.name === 'org_id' && c.pk > 0);
    let rebuiltWallets = 0;
    if (!walletPkIsOrg) {
      // 旧表结构（PK=user_id）：重建为 org_id 键；
      // 重建时 user_id 值原样拷入 org_id 列（此时仍是 legacy 用户键）
      rebuiltWallets = rebuildWalletTableForOrg();
    }
    // legacy 键（org_id 列的值 = 某用户 id 且该用户已归属组织）→ 重键为组织 id
    const walletRows = db
      .prepare(
        `SELECT w.org_id AS legacy_key, u.org_id AS new_key
         FROM credit_wallets w
         JOIN users u ON u.id = w.org_id
         WHERE u.org_id IS NOT NULL AND u.org_id != '' AND u.org_id != w.org_id`,
      )
      .all() as Array<{ legacy_key: string; new_key: string }>;
    let rekeyed = 0;
    for (const row of walletRows) {
      const exists = db
        .prepare('SELECT 1 FROM credit_wallets WHERE org_id = ?')
        .get(row.new_key);
      if (exists) {
        // 目标键已存在（极少见：重跑窗口内已建）：删除 legacy 行避免双钱包
        db.prepare('DELETE FROM credit_wallets WHERE org_id = ?').run(
          row.legacy_key,
        );
      } else {
        db.prepare('UPDATE credit_wallets SET org_id = ? WHERE org_id = ?').run(
          row.new_key,
          row.legacy_key,
        );
      }
      rekeyed += 1;
    }
    report.walletsMigrated = rebuiltWallets + rekeyed;

    // ---- M4：流水回填 org_id + CHECK 重建加 'expire'（幂等）----
    rebuildTransactionsForExpireType();
    // 两类待回填行：①org_id 为空 ②org_id = user_id（legacy 单人键语义，用户已归属组织）
    const backfill = db
      .prepare(
        `UPDATE credit_transactions
         SET org_id = (
           SELECT COALESCE(u.org_id, credit_transactions.user_id)
           FROM users u WHERE u.id = credit_transactions.user_id
         )
         WHERE (org_id IS NULL OR org_id = '' OR org_id = user_id)
           AND type IN ('usage','redeem','admin_adjust','grant')`,
      )
      .run();
    report.transactionsBackfilled = backfill.changes;

    // ---- M5：迁移报告（历史单日用量 >300 的老客户，R1 沟通清单）----
    const heavy = db
      .prepare(
        `SELECT d.user_id, u.username, MAX(d.total_credits) AS max_daily_credits,
           (SELECT date FROM credit_daily_usage WHERE user_id = d.user_id
             ORDER BY total_credits DESC LIMIT 1) AS max_daily_date
         FROM credit_daily_usage d
         JOIN users u ON u.id = d.user_id
         GROUP BY d.user_id
         HAVING MAX(d.total_credits) > 300
         ORDER BY max_daily_credits DESC`,
      )
      .all() as Array<{
      user_id: string;
      username: string;
      max_daily_credits: number;
      max_daily_date: string;
    }>;
    report.heavyDailyUsers = heavy;

    // 迁移留痕（每组织一行 manual_edit）
    const insertEvent = db.prepare(
      `INSERT INTO org_plan_events (
        org_id, action, before_plan, after_plan, before_valid_to, after_valid_to,
        note, created_by, created_at
      ) VALUES (?, 'manual_edit', NULL, 'standard', NULL, NULL, 'migration', 'system', ?)`,
    );
    const allOrgs = db
      .prepare('SELECT id FROM client_orgs')
      .all() as Array<{ id: string }>;
    for (const org of allOrgs) {
      const exists = db
        .prepare(
          "SELECT 1 FROM org_plan_events WHERE org_id = ? AND note = 'migration'",
        )
        .get(org.id);
      if (!exists) insertEvent.run(org.id, now);
    }

    // ---- 完成闸 ----
    db.prepare(
      'INSERT INTO router_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(MIGRATION_KEY, MIGRATION_VERSION);
  });

  try {
    tx();
    invalidateOrgContextCache();
    logger.info(
      {
        orgsCreated: report.orgsCreated,
        walletsMigrated: report.walletsMigrated,
        transactionsBackfilled: report.transactionsBackfilled,
        heavyDailyUsers: report.heavyDailyUsers.length,
      },
      '[org-migration] completed',
    );
  } catch (err) {
    logger.error({ err }, '[org-migration] failed (will retry next boot)');
    throw err;
  }
  return report;
}

/**
 * 重建 credit_wallets 为 org_id 主键（一期 user_id 键库的迁移路径）。
 * 全量搬迁单事务；行数断言不一致即中止回滚（R2）。
 * 返回搬迁行数。
 */
function rebuildWalletTableForOrg(): number {
  const db = getDb();
  let migrated = 0;
  const tx = db.transaction(() => {
    const countBefore = (
      db.prepare('SELECT COUNT(*) AS n FROM credit_wallets').get() as {
        n: number;
      }
    ).n;
    db.exec(`
      CREATE TABLE IF NOT EXISTS credit_wallets_v2 (
        org_id TEXT PRIMARY KEY,
        balance REAL NOT NULL DEFAULT 0,
        granted_balance REAL NOT NULL DEFAULT 0,
        total_granted REAL NOT NULL DEFAULT 0,
        total_consumed REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `);
    db.exec(`
      INSERT INTO credit_wallets_v2 (org_id, balance, granted_balance, total_granted, total_consumed, updated_at)
      SELECT user_id, balance, 0, total_granted, total_consumed, updated_at FROM credit_wallets;
    `);
    const countAfter = (
      db.prepare('SELECT COUNT(*) AS n FROM credit_wallets_v2').get() as {
        n: number;
      }
    ).n;
    if (countBefore !== countAfter) {
      throw new Error(
        `wallet migration row count mismatch: ${countBefore} → ${countAfter}, aborted`,
      );
    }
    db.exec('DROP TABLE credit_wallets');
    db.exec('ALTER TABLE credit_wallets_v2 RENAME TO credit_wallets');
    migrated = countAfter;
  });
  tx();
  return migrated;
}

/**
 * 重建 credit_transactions 加 'expire' 类型（SQLite CHECK 无法 ALTER）。
 * event_id 唯一性与行数校验作为迁移断言（R3：不一致即中止回滚）。
 * 已是新 CHECK（含 expire）时 no-op。
 */
function rebuildTransactionsForExpireType(): void {
  const db = getDb();
  // 探测当前 CHECK 是否已含 'expire'
  const ddl = (
    db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'credit_transactions'",
      )
      .get() as { sql: string } | undefined
  )?.sql;
  if (ddl && ddl.includes("'expire'")) return;

  const tx = db.transaction(() => {
    const countBefore = (
      db.prepare('SELECT COUNT(*) AS n FROM credit_transactions').get() as {
        n: number;
      }
    ).n;
    db.exec(`
      CREATE TABLE IF NOT EXISTS credit_transactions_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT UNIQUE,
        org_id TEXT,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('usage','redeem','admin_adjust','grant','expire')),
        amount REAL NOT NULL,
        balance_after REAL NOT NULL,
        phase TEXT CHECK(phase IN ('peak','valley')),
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        rate_version INTEGER,
        rate_snapshot TEXT,
        credits_input REAL NOT NULL DEFAULT 0,
        credits_cached_input REAL NOT NULL DEFAULT 0,
        credits_output REAL NOT NULL DEFAULT 0,
        reason TEXT NOT NULL,
        reference_type TEXT,
        reference_id TEXT,
        actor_id TEXT,
        created_at TEXT NOT NULL
      );
    `);
    // org_id 列兜底（旧表无此列时补 NULL 拷贝由 SELECT 提供）
    const hasOrgCol = (
      db.prepare('PRAGMA table_info(credit_transactions)').all() as Array<{
        name: string;
      }>
    ).some((c) => c.name === 'org_id');
    db.exec(`
      INSERT INTO credit_transactions_v2 (
        id, event_id, org_id, user_id, type, amount, balance_after, phase,
        input_tokens, cached_input_tokens, output_tokens, rate_version, rate_snapshot,
        credits_input, credits_cached_input, credits_output,
        reason, reference_type, reference_id, actor_id, created_at
      )
      SELECT
        id, event_id, ${hasOrgCol ? 'org_id' : 'NULL'}, user_id, type, amount, balance_after, phase,
        input_tokens, cached_input_tokens, output_tokens, rate_version, rate_snapshot,
        credits_input, credits_cached_input, credits_output,
        reason, reference_type, reference_id, actor_id, created_at
      FROM credit_transactions;
    `);
    const countAfter = (
      db.prepare('SELECT COUNT(*) AS n FROM credit_transactions_v2').get() as {
        n: number;
      }
    ).n;
    if (countBefore !== countAfter) {
      throw new Error(
        `transactions rebuild row count mismatch: ${countBefore} → ${countAfter}, aborted`,
      );
    }
    // event_id 唯一性由 v2 DDL UNIQUE 约束在建表与拷贝时保证；
    // 显式断言重复（历史脏数据防御）
    const dup = (
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM (SELECT event_id FROM credit_transactions_v2 WHERE event_id IS NOT NULL GROUP BY event_id HAVING COUNT(*) > 1)',
        )
        .get() as { n: number }
    ).n;
    if (dup > 0) {
      throw new Error(`duplicate event_id detected: ${dup}, aborted`);
    }
    db.exec('DROP TABLE credit_transactions');
    db.exec('ALTER TABLE credit_transactions_v2 RENAME TO credit_transactions');
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_credit_tx_user_time ON credit_transactions(user_id, created_at)',
    );
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_credit_tx_type_time ON credit_transactions(type, created_at)',
    );
    db.exec(
      'CREATE INDEX IF NOT EXISTS idx_credit_tx_org_time ON credit_transactions(org_id, created_at)',
    );
  });
  tx();
}
