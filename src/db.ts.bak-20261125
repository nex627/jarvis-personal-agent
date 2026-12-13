import { selectChannelReplyBatch } from './channel-reply-source.js';
import crypto from 'crypto';
import Database from './sqlite-compat.js';
import fs from 'fs';
import path from 'path';

import { IS_SAAS, tenantsRootDir,
  dataDirPath,
} from './config.js';
import {
  DEFAULT_TENANT_ID,
  currentTenant,
  requireTenant,
  isDefaultTenantFallbackEnabled,
  enableDefaultTenantFallback,
  setSaasMode,
  setGatewayManaged,
} from './tenant-context.js';
import { normalizeAgentEffort } from './agent-effort.js';
import { logger } from './logger.js';
import { isValidWorkspaceFolderName } from './workspace-folder.js';
import {
  AgentProfile,
  AgentBuilderDefinition,
  AgentBuilderDraft,
  AgentProfilePromptMode,
  AgentProfilePrompts,
  AgentProfilePromptVersion,
  AgentProfileRuntimePolicy,
  AgentKind,
  AgentStatus,
  AuthAuditLog,
  AuthEventType,
  BalanceOperatorType,
  BalanceReferenceType,
  BalanceTransaction,
  BalanceTransactionSource,
  BalanceTransactionType,
  BillingAuditEventType,
  BillingAuditLog,
  BillingPlan,
  ChannelMount,
  ChannelTurnContext,
  ChannelAccount,
  ChannelProvider,
  DailyUsage,
  ExecutionMode,
  InviteCode,
  InviteCodeWithCreator,
  InteractionMode,
  MessageFinalizationReason,
  FollowUpMode,
  FollowUpStatus,
  QueuedFollowUp,
  MonthlyUsage,
  NewMessage,
  MessageCursor,
  MessageSourceKind,
  ImContextBinding,
  RedeemCode,
  RegisteredGroup,
  ScheduledTask,
  SubAgent,
  ClaimedTaskRun,
  TaskRun,
  TaskRunDefinitionSnapshot,
  TaskRunNotificationStatus,
  TaskRunNotificationSummary,
  TaskRunStatus,
  TaskRunTrigger,
  TaskRunLog,
  User,
  UserBalance,
  UserPublic,
  UserStatus,
  UserRole,
  UserSubscription,
  UserSession,
  UserSessionWithUser,
  WorkspaceAgentProfileBinding,
  Permission,
  PermissionTemplateKey,
} from './types.js';
import { getDefaultPermissions, normalizePermissions } from './permissions.js';
import { channelConversationJid } from './channel-address.js';
import { resolveChannelConversationKind } from './channel-conversation-kind.js';
import { getChannelFromJid } from './channel-prefixes.js';
import { parseAudienceMode } from './im-audience-policy.js';
import { parseContainerConfig } from './mount-security.js';
import {
  includeClaudePresetForMode,
  normalizeAgentProfilePrompts,
  promptModeFromLegacyPreset,
} from './agent-profile-prompts.js';
import { assertDatabaseMaintenanceAccess } from './database-maintenance.js';
import { CURRENT_SCHEMA_VERSION } from './schema-version.js';
import {
  bindChannelReliabilityDatabase,
  createChannelReliabilitySchema,
} from './channel-reliability-store.js';
import {
  bindWorkspaceMemoryDatabase,
  createWorkspaceMemorySchema,
  deleteWorkspaceMemoryData,
  enforceHappyClawOwnerAddressCanonicalInvariant,
  resetWorkspaceMemoryData,
} from './memory-store.js';
import {
  bindOwnerProfileDatabase,
  createOwnerProfileSchema,
  HAPPYCLAW_OWNER_INTRODUCTION_FLOW_KEY,
  reconcileLegacyOwnerProfileMemory,
} from './owner-profile-store.js';
import { splitLegacyEmbeddedReferenceContent } from './message-prompt.js';

/**
 * 最近一次物理打开/锚定的连接。
 *
 * 注意：**业务代码不应直接读它**。模块内 458 处 `db.xxx()` 走的是下方
 * 按上下文解析租户的代理 `db`；`_rawDb` 只在「无租户上下文」的兜底路径
 * （private 启动早期、建表过程本身）里作为最后手段。
 */
let _rawDb: InstanceType<typeof Database> | undefined;

// ══════════════════════════════════════════════════════════════════════════
// 库级隔离（ADR-07）：一个进程 N 个租户，每租户一条连接
//
// 模块级 `db` 继续存在：db.ts 内部有 300+ 处裸 `db.xxx()` 依赖它，而且
// getDb() 每次都会把它**锚定**到「当前租户」的连接上（见 getDb 注释）。
// 业务侧 695 处 `getDb()` 调用一行都不用改 —— 租户解析全部收敛在这里。
// ══════════════════════════════════════════════════════════════════════════

/** 已就绪的租户连接（tenantId → 连接） */
const _tenantConnections = new Map<string, InstanceType<typeof Database>>();

/**
 * 建表/迁移期间临时登记的连接。
 *
 * ⚠️ 顺序至关重要：**必须先登记，再迁移**。
 * `openTenantDatabase()` 的主体里，辅助函数（enforcePreMigrationBackup /
 * reportKnownForeignKeyOrphans / createPreMigrationBackup → getRouterStateInternal
 * / tableExists）会间接经 `getDb()` 取连接。若先迁移后登记，getDb() 查不到连接
 * 就会重入 → 再次 new Database + 再跑一遍建表 → **无限递归**：租户库文件被建
 * 出来却永远建不完表，请求无响应也不抛错（hc-base 实测卡死 >2 分钟，表数恒为 0）。
 * 先登记后，迁移期的重入会命中这里，直接复用同一句柄。
 */
const _openingConns = new Map<string, InstanceType<typeof Database>>();

/**
 * 解析「当前异步上下文」应该用哪条连接；解析不到返回 undefined（不抛）。
 * 顺序：本租户已就绪 → 本租户正在建表 → private 兜底 default → 最后的物理句柄。
 */
function tryResolveBareDb(): InstanceType<typeof Database> | undefined {
  const t = currentTenant();
  if (t !== undefined) {
    const conn = _tenantConnections.get(t) ?? _openingConns.get(t);
    return conn?.open ? conn : undefined;
  }
  // 🔴 没有租户上下文时，只有 private（开了单租户兜底）才允许回落 default。
  // SaaS 下**绝不**回落任何连接 —— 回落等于「忘记绑定上下文的路径」静默读写
  // 某个租户的库（可能是最后被打开的那个），这是最危险的跨租户形态：
  // 不报错、不留痕、数据直接串。宁可抛错让问题立刻暴露。
  if (!isDefaultTenantFallbackEnabled()) return undefined;
  const conn =
    _tenantConnections.get(DEFAULT_TENANT_ID) ??
    _openingConns.get(DEFAULT_TENANT_ID);
  if (conn?.open) return conn;
  return _rawDb?.open ? _rawDb : undefined;
}

function resolveBareDb(): InstanceType<typeof Database> {
  const conn = tryResolveBareDb();
  if (!conn) {
    if (isDefaultTenantFallbackEnabled()) {
      throw new Error('Database not initialized');
    }
    throw new Error(
      'No tenant context bound and default-tenant fallback is disabled (SaaS mode). ' +
        'Refusing to pick an arbitrary tenant connection.',
    );
  }
  return conn;
}

/**
 * 模块级 `db`：**按当前异步上下文解析租户**的只读代理。
 *
 * 为什么必须是代理，而不是一个普通变量：
 *   库级隔离下一个进程服务 N 个租户，而 db.ts 内部有 458 处裸 `db.prepare(...)`。
 *   如果 `db` 是可变变量，两个租户的请求并发时会互相改写它 —— A 的请求在 await
 *   之后可能用到 B 的连接，**静默读到别的租户的库**（hc-base 2026-10-13 真实事故：
 *   重启后 mingyang 的会话查询一直去 sanshi 库找，/api/auth/me 永久 401）。
 *   用 Proxy 让每次属性访问都按 AsyncLocalStorage 里的租户重新解析，并发安全，
 *   且这 458 处调用点一行都不用改。
 *
 * 代价：每次属性访问多一次 Map 查找 + 函数 bind。相对 better-sqlite3 的
 * prepare/exec 开销可忽略（实测构建产出与私有模式行为完全一致）。
 */
const db: InstanceType<typeof Database> = new Proxy(
  {} as InstanceType<typeof Database>,
  {
    get(_target, prop) {
      const conn = resolveBareDb() as unknown as Record<string | symbol, any>;
      const value = conn[prop as string];
      return typeof value === 'function' ? value.bind(conn) : value;
    },
    set(_target, prop, value) {
      const conn = resolveBareDb() as unknown as Record<string | symbol, any>;
      conn[prop as string] = value;
      return true;
    },
    has(_target, prop) {
      const conn = tryResolveBareDb();
      return conn ? prop in (conn as unknown as object) : false;
    },
  },
);

/** 租户模式相关的全局开关只接一次（幂等，任何入口调 initDatabase 都安全） */
let _tenantModeWired = false;
function ensureTenantModeWired(): void {
  if (_tenantModeWired) return;
  _tenantModeWired = true;
  if (IS_SAAS) {
    // SaaS：信任网关注入的 X-HC-Tenant，且**不开**单租户兜底
    // （开了等于取消租户校验，忘带上下文就会静默读写 default 租户）。
    setSaasMode(true);
    setGatewayManaged(true);
    return;
  }
  // private：无上下文时回落到 default，保持历史单库行为。
  enableDefaultTenantFallback();
}

/**
 * 该租户库的物理路径。
 *
 * private 模式下 default 租户**沿用历史路径** `data/db/messages.db`，
 * 因此升级本身不搬动任何现有数据文件（零迁移风险）。
 * SaaS 模式下每个租户独立目录 `data/tenants/<id>/db/messages.db`。
 */
export function tenantDatabasePath(tenantId: string): string {
  if (!IS_SAAS && tenantId === DEFAULT_TENANT_ID) {
    return dataDirPath('db', 'messages.db');
  }
  return path.join(tenantsRootDir(), tenantId, 'db', 'messages.db');
}

/**
 * 确定「本模块当前作用于哪个租户」。
 * - 有请求上下文 → 用它；
 * - 无上下文且开了单租户兜底（private）→ DEFAULT_TENANT_ID；
 * - 都没有（saas）→ `requireTenant()` 抛错，**绝不静默回落**。
 */
function currentTenantForDb(): string {
  const t = currentTenant();
  if (t !== undefined) return t;
  if (isDefaultTenantFallbackEnabled()) return DEFAULT_TENANT_ID;
  return requireTenant('opening a database connection');
}

/** 清空某租户（或全部）的预编译语句缓存 */
function clearStatementCaches(tenantId?: string): void {
  if (tenantId === undefined) {
    _stmtCacheByTenant.clear();
    _newMsgStmtCacheByTenant.clear();
    return;
  }
  _stmtCacheByTenant.delete(tenantId);
  _newMsgStmtCacheByTenant.delete(tenantId);
}

/**
 * Exported so migration tests can assert "an old database reaches head" without
 * restating the number. Hardcoding it meant every schema bump edited a dozen
 * unrelated test files, which is churn that hides real assertion changes.
 */
export { CURRENT_SCHEMA_VERSION };

export function isDatabaseInitialized(): boolean {
  // 有明确租户上下文时，问的是「那个租户的库好了没」；
  // 无上下文（private 启动早期 / 单测）时保持历史语义：看模块级句柄。
  const t = currentTenant();
  if (t !== undefined) {
    const conn = _tenantConnections.get(t) ?? _openingConns.get(t);
    return Boolean(conn?.open);
  }
  return Boolean(tryResolveBareDb()?.open);
}

/**
 * Raw database handle for module-scoped tables (business modules etc.).
 * Callers must only use it after initDatabase(); prepared statements are
 * not cached here.
 *
 * 🔴 ADR-07 锚定规则（hc-base 2026-10-13 真实事故）：
 * 本模块内部的 458 处裸 `db.xxx()` 全部走「按上下文解析租户」的代理，
 * 因此不需要（也不应该）在返回前改写任何模块级变量 —— 并发请求之间不会互相
 * 覆盖连接。历史上的做法是「返回前把模块级 db 指向本租户连接」，那在并发下
 * 仍会串：A 的请求在 await 之后可能用到 B 刚写进去的连接，表现为 A 的会话查询
 * 稳定落到 B 的库、/api/auth/me 永久 401。代理从根上消除了这一类问题。
 */
export function getDb(): InstanceType<typeof Database> {
  const tenant = currentTenantForDb();
  const conn = _tenantConnections.get(tenant) ?? _openingConns.get(tenant);
  if (conn && conn.open) {
    return conn;
  }
  return getOrOpenTenantDb(tenant);
}

/**
 * 【权限双模式】组织权限模式查询（无 org / 表未建 / 脏值 → 'full' 原模式兜底）。
 * full = 满权限原模式（能力位判定恒通过，全员全流程仅账号隔离）
 * caps = 能力位细分管控
 */
export function getOrgPermissionMode(orgId?: string | null): 'full' | 'caps' {
  if (!orgId) return 'full';
  try {
    const row = db
      .prepare('SELECT permission_mode FROM client_orgs WHERE id = ?')
      .get(orgId) as { permission_mode?: string | null } | undefined;
    return row && row.permission_mode === 'caps' ? 'caps' : 'full';
  } catch {
    return 'full';
  }
}

// Prepared statement cache — 每租户一份。
// better-sqlite3 的语句对象绑定在「创建它的那条连接」上；跨租户复用会把查询
// 发到别的租户的库（见 getDb 的锚定注释），所以缓存键必须是租户。
interface StmtBundle {
  storeMessageSelect: any;
  storeMessageInsert: any;
  insertUsageInsert: any;
  insertUsageUpsert: any;
  getSessionWithUser: any;
  deleteSession: any;
  updateSessionLastActive: any;
  updateTokenUsageById: any;
  updateTokenUsageLatest: any;
  getMessagesSince: any;
  getExpiredSessionIds: any;
}

const _stmtCacheByTenant = new Map<string, StmtBundle>();

/** 按租户隔离的动态 SQL 缓存（内层键是 jidCount，带 LRU 上限） */
const _newMsgStmtCacheByTenant = new Map<string, Map<number, any>>();

function stmts(): StmtBundle {
  const tenant = currentTenantForDb();
  const cached = _stmtCacheByTenant.get(tenant);
  if (cached) return cached;
  // 锚定：确保下面 db.prepare 用的是本租户的连接（并顺带惰性建库）
  getDb();
  const bundle: StmtBundle = {
      storeMessageSelect: db.prepare(
        `SELECT id FROM messages
         WHERE chat_jid = ? AND turn_id = ?
           AND source_kind IN ('sdk_final','truncation_continue','scheduled_task_result',
                               'compact_partial','overflow_partial','auto_continue')
         ORDER BY timestamp DESC LIMIT 1`,
      ),
      storeMessageInsert: db.prepare(
        `INSERT OR REPLACE INTO messages (
          id, chat_jid, source_jid, sender, sender_name, content, timestamp, is_from_me,
          attachments, token_usage, channel_context, turn_id, session_id, sdk_message_uuid, source_kind, finalization_reason, task_id,
          delivery_mode, delivery_status, delivery_run_id, delivery_priority, delivery_updated_at,
          history_recovery_allowed
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          COALESCE((
            SELECT history_recovery_allowed FROM messages
            WHERE id = ? AND chat_jid = ?
          ), 1)
        )`,
      ),
      insertUsageInsert: db.prepare(
        `INSERT INTO usage_records (id, event_id, user_id, group_folder, agent_id, message_id, model,
          input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
          reasoning_output_tokens,
          cost_usd, provider_estimated_cost_usd, billed_cost_usd,
          duration_ms, num_turns, source, usage_date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      insertUsageUpsert: db.prepare(
        `INSERT INTO usage_daily_summary (user_id, model, date,
          total_input_tokens, total_output_tokens,
          total_cache_read_tokens, total_cache_creation_tokens,
          total_reasoning_tokens, total_cost_usd, request_count, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))
        ON CONFLICT(user_id, model, date) DO UPDATE SET
          total_input_tokens = total_input_tokens + excluded.total_input_tokens,
          total_output_tokens = total_output_tokens + excluded.total_output_tokens,
          total_cache_read_tokens = total_cache_read_tokens + excluded.total_cache_read_tokens,
          total_cache_creation_tokens = total_cache_creation_tokens + excluded.total_cache_creation_tokens,
          total_reasoning_tokens = total_reasoning_tokens + excluded.total_reasoning_tokens,
          total_cost_usd = total_cost_usd + excluded.total_cost_usd,
          request_count = request_count + 1,
          updated_at = datetime('now')`,
      ),
      getSessionWithUser: db.prepare(
        `SELECT s.*, u.username, u.role, u.status, u.display_name, u.permissions, u.must_change_password,
                u.data_scope
         FROM user_sessions s
         JOIN users u ON s.user_id = u.id
         WHERE s.id = ?`,
      ),
      deleteSession: db.prepare('DELETE FROM user_sessions WHERE id = ?'),
      updateSessionLastActive: db.prepare(
        'UPDATE user_sessions SET last_active_at = ? WHERE id = ?',
      ),
      updateTokenUsageById: db.prepare(
        `UPDATE messages SET token_usage = ?, cost_usd = ? WHERE id = ? AND chat_jid = ?`,
      ),
      updateTokenUsageLatest: db.prepare(
        `UPDATE messages SET token_usage = ?, cost_usd = ?
         WHERE rowid = (
           SELECT rowid FROM messages
           WHERE chat_jid = ? AND is_from_me = 1 AND token_usage IS NULL
             AND COALESCE(source_kind, 'legacy') != 'sdk_send_message'
           ORDER BY timestamp DESC LIMIT 1
         )`,
      ),
      getMessagesSince: db.prepare(
        `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
                m.attachments, m.channel_context, m.source_kind, m.task_id,
                m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
                m.delivery_updated_at, seq.sequence AS ingest_sequence
         FROM message_ingest_sequences seq
         JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
         WHERE m.chat_jid = ? AND seq.sequence > ? AND m.is_from_me = 0
           AND COALESCE(m.delivery_status, '') NOT IN ('queued', 'promoting', 'cancelled', 'awaiting_companion', 'subsumed')
         ORDER BY seq.sequence ASC`,
      ),
      getExpiredSessionIds: db.prepare(
        'SELECT id FROM user_sessions WHERE expires_at < ?',
      ),
  };
  _stmtCacheByTenant.set(tenant, bundle);
  return bundle;
}

function getNewMessagesStmt(jidCount: number): any {
  const tenant = currentTenantForDb();
  let cache = _newMsgStmtCacheByTenant.get(tenant);
  if (!cache) {
    cache = new Map<number, any>();
    _newMsgStmtCacheByTenant.set(tenant, cache);
  }
  let s = cache.get(jidCount);
  if (!s) {
    const placeholders = Array(jidCount).fill('?').join(',');
    s = db.prepare(
      `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.attachments, m.channel_context, m.source_kind, m.task_id,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE seq.sequence > ?
         AND m.chat_jid IN (${placeholders})
         AND m.is_from_me = 0
         AND COALESCE(m.source_kind, '') NOT IN ('user_command', 'scheduled_task_prompt')
         AND COALESCE(m.delivery_status, '') NOT IN ('queued', 'promoting', 'cancelled', 'awaiting_companion', 'subsumed')
       ORDER BY seq.sequence ASC`,
    );
    // Cap cache size to avoid unbounded growth in deployments where the
    // distinct jidCount values shift over time. better-sqlite3 does not
    // explicitly require finalization for prepared statements (it relies on
    // GC), so dropping the reference is safe. 64 entries covers any plausible
    // workload (the cache key is # of jids polled in one batch, normally 1..32).
    if (cache.size >= 64) {
      const firstKey = cache.keys().next().value as number | undefined;
      if (firstKey !== undefined) cache.delete(firstKey);
    }
    cache.set(jidCount, s);
  } else {
    // touch — LRU: re-insert to move to end (Map preserves insertion order).
    cache.delete(jidCount);
    cache.set(jidCount, s);
  }
  return s;
}

interface StoredMessageMeta {
  turnId?: string | null;
  sessionId?: string | null;
  sdkMessageUuid?: string | null;
  sourceKind?: MessageSourceKind | null;
  finalizationReason?: MessageFinalizationReason | null;
  taskId?: string | null;
  deliveryMode?: FollowUpMode | null;
  deliveryStatus?: FollowUpStatus | null;
  deliveryRunId?: string | null;
  deliveryPriority?: number | null;
  deliveryUpdatedAt?: string | null;
}

function hasColumn(tableName: string, columnName: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  return columns.some((column) => column.name === columnName);
}

function ensureColumn(
  tableName: string,
  columnName: string,
  sqlTypeWithDefault: string,
): void {
  // 表还没建的时候直接跳过：该列会随后面的 CREATE TABLE 一起建出来。
  // 不跳过会在**全新建库**时抛 "no such table"（原线上代码就带着这个隐患：
  // 补列语句写在 trade_* 建表之前，生产库是存量库所以一直没暴露，
  // 但新客户首次启动必崩）。两条路都要通：
  //   存量库 → 表已存在，走 ALTER TABLE 补列；
  //   全新库 → 表未建，跳过；CREATE TABLE 里已包含该列。
  if (!tableExists(tableName)) return;
  if (hasColumn(tableName, columnName)) return;
  db.exec(
    `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${sqlTypeWithDefault}`,
  );
}

function assertSchema(
  tableName: string,
  requiredColumns: string[],
  forbiddenColumns: string[] = [],
): void {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  const names = new Set(columns.map((c) => c.name));

  const missing = requiredColumns.filter((c) => !names.has(c));
  const forbidden = forbiddenColumns.filter((c) => names.has(c));

  if (missing.length > 0 || forbidden.length > 0) {
    throw new Error(
      `Incompatible DB schema in table "${tableName}". Missing: [${missing.join(', ')}], forbidden: [${forbidden.join(', ')}]. ` +
        'Please remove data/db/messages.db (or legacy store/messages.db) and restart.',
    );
  }
}

/** Internal helper — reads router_state before initDatabase exports are available. */
function getRouterStateInternal(key: string): string | undefined {
  try {
    const row = db
      .prepare('SELECT value FROM router_state WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value;
  } catch {
    return undefined; // Table may not exist yet on first run
  }
}

function tableExists(tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return !!row;
}

/**
 * Give every persisted message an immutable host-side arrival position.
 *
 * The sequence lives in a separate table so upgrading an existing installation
 * never rebuilds the large messages table. The mapping intentionally survives
 * message deletion and INSERT OR REPLACE: re-observing the same provider
 * message remains idempotent and cannot jump past a committed cursor.
 */
function ensureMessageIngestSequenceSchema(backfill: boolean): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS message_ingest_sequences (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        UNIQUE (chat_jid, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_message_ingest_sequences_chat_sequence
        ON message_ingest_sequences(chat_jid, sequence);
    `);

    if (backfill) {
      // rowid reflects the host's historical insertion order. ORDER BY makes
      // the AUTOINCREMENT backfill deterministic for an upgraded database.
      db.exec(`
        INSERT OR IGNORE INTO message_ingest_sequences (chat_jid, message_id)
        SELECT chat_jid, id
        FROM messages
        ORDER BY rowid ASC;
      `);
    }
    db.exec(`
      DROP TRIGGER IF EXISTS messages_assign_ingest_sequence;
      CREATE TRIGGER messages_assign_ingest_sequence
      AFTER INSERT ON messages
      BEGIN
        INSERT INTO message_ingest_sequences (chat_jid, message_id)
        VALUES (NEW.chat_jid, NEW.id)
        ON CONFLICT(chat_jid, message_id) DO NOTHING;
      END;
    `);
  })();
}

function reportKnownForeignKeyOrphans(): void {
  if (!tableExists('users')) return;
  const specs: Array<{
    childTable: string;
    childColumn: string;
    parentTable: string;
    parentColumn: string;
  }> = [
    {
      childTable: 'user_balances',
      childColumn: 'user_id',
      parentTable: 'users',
      parentColumn: 'id',
    },
    {
      childTable: 'user_sessions',
      childColumn: 'user_id',
      parentTable: 'users',
      parentColumn: 'id',
    },
    {
      childTable: 'user_subscriptions',
      childColumn: 'user_id',
      parentTable: 'users',
      parentColumn: 'id',
    },
    {
      childTable: 'balance_transactions',
      childColumn: 'user_id',
      parentTable: 'users',
      parentColumn: 'id',
    },
  ];

  for (const spec of specs) {
    if (!tableExists(spec.childTable) || !tableExists(spec.parentTable)) {
      continue;
    }
    const result = db
      .prepare(
        `SELECT COUNT(*) AS count FROM ${spec.childTable}
         WHERE ${spec.childColumn} IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM ${spec.parentTable}
             WHERE ${spec.parentTable}.${spec.parentColumn} = ${spec.childTable}.${spec.childColumn}
           )`,
      )
      .get() as { count: number };
    if (result.count > 0) {
      logger.warn(
        {
          table: spec.childTable,
          parentTable: spec.parentTable,
          rows: result.count,
        },
        'Preserving orphaned rows for operator review before foreign-key enforcement',
      );
    }
  }
}

function sqliteStringLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Create a self-contained, consistent snapshot before upgrading an existing
 * database. VACUUM INTO reads through SQLite's transaction layer, so committed
 * WAL pages are included. This function intentionally runs before any schema
 * or data-reconciliation write; a backup failure aborts startup.
 */
function createPreMigrationBackup(dbPath: string, schemaVersion: number): void {
  const skipBackup = ['1', 'true'].includes(
    (process.env.HAPPYCLAW_SKIP_MIGRATION_BACKUP ?? '').trim().toLowerCase(),
  );
  if (skipBackup) {
    logger.warn(
      {
        fromVersion: schemaVersion,
        toVersion: CURRENT_SCHEMA_VERSION,
        environmentOverride: 'HAPPYCLAW_SKIP_MIGRATION_BACKUP',
      },
      'Skipping pre-migration SQLite backup by explicit operator policy',
    );
    return;
  }
  const configuredDir = process.env.HAPPYCLAW_MIGRATION_BACKUP_DIR;
  const backupDir = configuredDir
    ? path.resolve(configuredDir)
    : path.join(path.dirname(dbPath), 'migration-backups');
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const backupPath = path.join(
    backupDir,
    `messages-v${schemaVersion}-to-v${CURRENT_SCHEMA_VERSION}-${timestamp}-${process.pid}.db`,
  );

  let probe: InstanceType<typeof Database> | undefined;
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    db.exec(`VACUUM INTO ${sqliteStringLiteral(backupPath)}`);
    probe = new Database(backupPath);
    const result = probe.pragma('quick_check', { simple: true });
    if (result !== 'ok') {
      throw new Error(`quick_check returned ${String(result)}`);
    }
    probe.close();
    probe = undefined;
    fs.chmodSync(backupPath, 0o600);
    logger.info(
      {
        backupPath,
        fromVersion: schemaVersion,
        toVersion: CURRENT_SCHEMA_VERSION,
      },
      'Created pre-migration SQLite backup',
    );
  } catch (error) {
    try {
      probe?.close();
    } catch {
      // Preserve the original backup/validation error.
    }
    for (const candidate of [
      backupPath,
      `${backupPath}-wal`,
      `${backupPath}-shm`,
    ]) {
      try {
        fs.rmSync(candidate, { force: true });
      } catch {
        // Cleanup must not hide the backup failure that blocks migration.
      }
    }
    throw new Error(
      `Refusing database migration v${schemaVersion}→v${CURRENT_SCHEMA_VERSION}: pre-migration backup failed`,
      { cause: error },
    );
  }
}

function enforcePreMigrationBackup(dbPath: string): void {
  const rawVersion = getRouterStateInternal('schema_version');
  if (rawVersion === undefined) {
    // Pre-versioned installations (and partially damaged router_state rows)
    // can still carry the legacy memory chunk index. v67 drops those tables,
    // so treat their presence as an upgrade even without a version marker.
    // A genuinely fresh database has neither table and must not create an
    // empty, misleading migration backup.
    if (tableExists('memory_chunks') || tableExists('memory_chunks_fts')) {
      createPreMigrationBackup(dbPath, 0);
    }
    return;
  }

  const schemaVersion = Number(rawVersion);
  if (!Number.isInteger(schemaVersion) || schemaVersion < 0) {
    throw new Error(`Invalid database schema version: ${rawVersion}`);
  }
  if (schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Database schema v${schemaVersion} is newer than supported v${CURRENT_SCHEMA_VERSION}; refusing downgrade`,
    );
  }
  if (schemaVersion >= 39 && schemaVersion < CURRENT_SCHEMA_VERSION) {
    createPreMigrationBackup(dbPath, schemaVersion);
  }
}

/**
 * 释放当前连接：清空所有绑定在该连接上的缓存（预编译语句 / 子模块句柄）并 close()。
 *
 * `initDatabase()` 与 `closeDatabase()` 共用，保证「同一个进程里只会有一个活的
 * better-sqlite3 句柄」：
 *   - 重复 `initDatabase()`（热重载、测试注入、多次启动流程、运维脚本）如果不先
 *     关旧连接，旧句柄会同时泄漏**文件锁与内存**，Windows 上随后删库/迁移文件时报
 *     EBUSY；
 *   - 先清缓存再关，避免下次用到绑定旧连接的 prepared statement。
 *
 * 幂等：未初始化或已关闭时是 no-op（close 失败也只忽略，不阻断重新初始化）。
 */
function releaseCurrentDatabase(): void {
  clearStatementCaches();
  _openingConns.clear();
  bindChannelReliabilityDatabase(null);
  bindWorkspaceMemoryDatabase(null);
  bindOwnerProfileDatabase(null);
  for (const [, conn] of _tenantConnections) {
    try {
      if (conn.open) conn.close();
    } catch {
      /* 已经关闭或句柄已失效：忽略，不影响重新初始化 */
    }
  }
  _tenantConnections.clear();
  _rawDb = undefined;
}

/**
 * 只释放某一个租户的连接（重复 initDatabase 同一租户时用）。
 * 不能顺手把别的租户也关掉 —— 那会让其他正在服务的租户下次请求时才懒重建，
 * 期间在途请求会拿到已关闭的句柄。
 */
function releaseTenant(tenantId: string): void {
  clearStatementCaches(tenantId);
  _openingConns.delete(tenantId);
  const existing = _tenantConnections.get(tenantId);
  if (!existing) return;
  _tenantConnections.delete(tenantId);
  const wasCurrent = _rawDb === existing;
  if (wasCurrent) {
    // 这三个 store 目前是单槽绑定（多租户化在 A4 处理）；释放当前连接时同步解绑。
    bindChannelReliabilityDatabase(null);
    bindWorkspaceMemoryDatabase(null);
    bindOwnerProfileDatabase(null);
    _rawDb = undefined;
  }
  try {
    if (existing.open) existing.close();
  } catch {
    /* 已经关闭或句柄已失效：忽略 */
  }
}

/**
 * 取（或首次创建）某租户的连接，含建目录、建表与迁移。
 * 首次访问时惰性创建：SaaS 模式下启动期无法预知会有哪些租户。
 */
function getOrOpenTenantDb(
  tenantId: string,
): InstanceType<typeof Database> {
  const existing = _tenantConnections.get(tenantId);
  if (existing && existing.open) return existing;

  if (_openingConns.has(tenantId)) {
    throw new Error(
      `Tenant database "${tenantId}" is being opened and re-entered through getDb(). ` +
        'A helper called from openTenantDatabase must use the module-level `db`, not getDb().',
    );
  }
  openTenantDatabase(tenantId);
  const opened = _tenantConnections.get(tenantId);
  if (!opened || !opened.open) {
    throw new Error(`Tenant database "${tenantId}" failed to open`);
  }
  return opened;
}

/**
 * 打开「当前上下文租户」的库，并跑完整建表 / 迁移。
 *
 * - private：上下文缺失 → default 租户 → **历史路径** `data/db/messages.db`，
 *   所以升级本版本不会搬动任何现有数据文件；
 * - saas：上下文缺失 → `requireTenant()` 抛错（绝不静默回落 default 租户）。
 *
 * 重复调用幂等：先释放同租户旧连接再重开。
 */
export function initDatabase(
  options: { requireCurrentSchema?: boolean } = {},
): void {
  ensureTenantModeWired();

  // 1) 已有租户上下文（单测 / 运维脚本 / 按租户启动任务）：开这个租户的库。
  const ctxTenant = currentTenant();
  if (ctxTenant !== undefined) {
    openTenantDatabase(ctxTenant, options);
    return;
  }

  // 2) private 单租户：保持「启动即就绪」的历史语义，开 default 租户。
  if (!IS_SAAS) {
    openTenantDatabase(DEFAULT_TENANT_ID, options);
    return;
  }

  // 3) saas 且启动期无上下文：**不预开任何租户库**。
  //    一个进程服务 N 家，启动时根本不知道会来哪些租户；真正的库在首个带租户
  //    上下文的请求（或按租户启动任务）到来时惰性打开。
  //    🔴 这里绝不能回落 default —— 那会让「忘记绑定上下文」的路径静默读写
  //       default 租户的库，造成跨租户串数据。
  fs.mkdirSync(tenantsRootDir(), { recursive: true });
  logger.info(
    '[db] saas mode: tenant databases open lazily on first request with tenant context',
  );
}

/**
 * 按租户打开库的**包装层**：只负责「建表过程中的临时登记」的清理。
 *
 * 用 try/finally 而不是把 try 塞进 3900 行主体里：主体内部有 3 处
 * `db.close(); throw` 的早期校验失败路径，包一层外围就能保证无论成功失败，
 * `_openingConns` 都不会残留（残留会让下次重试直接报「re-entered」而不是重开）。
 */
function openTenantDatabase(
  tenantId: string,
  options: { requireCurrentSchema?: boolean } = {},
): void {
  try {
    openTenantDatabaseInner(tenantId, options);
  } finally {
    _openingConns.delete(tenantId);
  }
}

/**
 * 建库主体：建表、索引与 schema 迁移，对**给定租户的库**各跑一次。
 *
 * 这是原 `initDatabase()` 的函数体，只改了三处：
 *   1. 库路径：`dataDirPath('db', ...)` → `tenantDatabasePath(tenantId)`
 *   2. 释放范围：`releaseCurrentDatabase()` → `releaseTenant(tenantId)`（不误伤其他租户）
 *   3. 连接登记：new Database 后登记 `_openingConns`（防递归重入），
 *      结尾登记 `_tenantConnections`（供 getDb 复用 / 供 closeDatabase 关闭）
 *
 * 其余数千行建表与迁移语句原样保留 —— 它们通过模块级 `db` 操作本连接。
 *
 * 库级隔离的固有代价：schema 变更后每个租户库都要迁移一次（相比给 67 张表加
 * tenant_id 的行级大手术，量级完全不同）。
 */
function openTenantDatabaseInner(
  tenantId: string,
  options: { requireCurrentSchema?: boolean } = {},
): void {
  const dbPath = tenantDatabasePath(tenantId);
  assertDatabaseMaintenanceAccess(dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  // 关闭本租户上一次的连接：必须放在维护访问校验**之后**（校验失败时不能把正在
  // 用的连接关掉），且必须在 new Database() 之前（否则旧句柄被覆盖后永远关不掉）。
  releaseTenant(tenantId);

  _rawDb = new Database(dbPath);
  // ⚠️ 先登记再迁移：下方主体里的辅助函数会经 getDb() 重入，命中这里复用同一句柄。
  // 若反过来（先跑建表、后登记）会无限递归：库文件建出来了但表永远建不完，
  // 请求无响应也不抛错（hc-base 实测卡死 >2 分钟，表数恒为 0）。
  _openingConns.set(tenantId, _rawDb);
  try {
    // Close the check→open race with the repair CLI: if it acquired its guard
    // after our first check, this process must close the just-opened handle
    // before the repair's lsof preflight can proceed.
    assertDatabaseMaintenanceAccess(dbPath);
  } catch (error) {
    _rawDb?.close();
    throw error;
  }

  db.exec('PRAGMA busy_timeout = 5000');
  const rawSchemaVersionBeforeInit =
    getRouterStateInternal('schema_version') ?? null;
  if (
    options.requireCurrentSchema &&
    rawSchemaVersionBeforeInit !== String(CURRENT_SCHEMA_VERSION)
  ) {
    _rawDb?.close();
    throw new Error(
      `Database must already be schema v${CURRENT_SCHEMA_VERSION}; refusing maintenance bootstrap for ${rawSchemaVersionBeforeInit === null ? 'an unversioned database' : `schema v${rawSchemaVersionBeforeInit}`}`,
    );
  }
  try {
    enforcePreMigrationBackup(dbPath);
  } catch (error) {
    _rawDb?.close();
    throw error;
  }

  // Enable WAL mode for better concurrency and performance only after the
  // upgrade backup gate has completed without mutating the source schema.
  db.exec('PRAGMA journal_mode = WAL');
  // WAL + NORMAL is the documented safe pairing: commits stop fsyncing the
  // WAL on every transaction (measured 21x on this driver's synchronous
  // writes) while checkpoints still sync. Worst case on power loss is losing
  // the last instants of committed work, never corruption.
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA temp_store = MEMORY');
  reportKnownForeignKeyOrphans();
  // Enable foreign-key enforcement. SQLite defaults to OFF for backward
  // compatibility, so all FK declarations on existing schemas are silent
  // no-ops without this PRAGMA. `messages → chats` orphans are the residue of
  // an interrupted chat-deletion cascade, so completing that cascade here is
  // safe and keeps enforcement on. Any other violation class (e.g. billing
  // rows deliberately preserved for operator review) still resets enforcement
  // to OFF, because turning it on with violations would refuse the next write.
  try {
    db.exec('PRAGMA foreign_keys = ON');
    let violations = db.prepare('PRAGMA foreign_key_check').all() as Array<{
      table: string;
      rowid: number;
      parent: string;
      fkid: number;
    }>;
    const messageOrphans = violations.filter(
      (v) => v.table === 'messages' && v.parent === 'chats',
    );
    if (messageOrphans.length > 0 && tableExists('chats')) {
      const repaired = db
        .prepare(
          'DELETE FROM messages WHERE chat_jid NOT IN (SELECT jid FROM chats)',
        )
        .run().changes;
      logger.info(
        { repaired },
        'Removed orphaned messages left behind by an interrupted chat deletion',
      );
      violations = db
        .prepare('PRAGMA foreign_key_check')
        .all() as typeof violations;
    }
    if (violations.length > 0) {
      const summary = violations
        .slice(0, 10)
        .map((v) => `${v.table} → ${v.parent}`)
        .join(', ');
      logger.warn(
        { violationCount: violations.length, sample: summary },
        'Foreign-key violations detected; disabling enforcement to avoid blocking writes. Clean up orphans (PRAGMA foreign_key_check) and restart to re-enable.',
      );
      db.exec('PRAGMA foreign_keys = OFF');
    }
  } catch (err) {
    logger.error({ err }, 'Failed to enable foreign-key enforcement');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS chats (
      jid TEXT PRIMARY KEY,
      name TEXT,
      last_message_time TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT,
      chat_jid TEXT,
      source_jid TEXT,
      sender TEXT,
      sender_name TEXT,
      content TEXT,
      timestamp TEXT,
      is_from_me INTEGER,
      attachments TEXT,
      token_usage TEXT,
      channel_context TEXT,
      turn_id TEXT,
      session_id TEXT,
      sdk_message_uuid TEXT,
      source_kind TEXT,
      finalization_reason TEXT,
      delivery_mode TEXT,
      delivery_status TEXT,
      delivery_run_id TEXT,
      delivery_priority INTEGER NOT NULL DEFAULT 0,
      delivery_updated_at TEXT,
      history_recovery_allowed INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (id, chat_jid),
      FOREIGN KEY (chat_jid) REFERENCES chats(jid)
    );
    CREATE INDEX IF NOT EXISTS idx_timestamp ON messages(timestamp);
    CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages(chat_jid, timestamp);

    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      group_folder TEXT NOT NULL,
      chat_jid TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule_type TEXT NOT NULL,
      schedule_value TEXT NOT NULL,
      context_mode TEXT DEFAULT 'isolated',
      execution_type TEXT DEFAULT 'agent',
      script_command TEXT,
      next_run TEXT,
      last_run TEXT,
      last_result TEXT,
      status TEXT DEFAULT 'active',
      created_at TEXT NOT NULL,
      created_by TEXT,
      notify_channels TEXT,
      running_until TEXT,
      runner_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT '',
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_next_run ON scheduled_tasks(next_run);
    CREATE INDEX IF NOT EXISTS idx_status ON scheduled_tasks(status);

    CREATE TABLE IF NOT EXISTS task_run_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      run_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      error TEXT,
      FOREIGN KEY (task_id) REFERENCES scheduled_tasks(id)
    );
    CREATE INDEX IF NOT EXISTS idx_task_run_logs ON task_run_logs(task_id, run_at);

    CREATE TABLE IF NOT EXISTS task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      occurrence_key TEXT NOT NULL UNIQUE,
      trigger_type TEXT NOT NULL,
      idempotency_key TEXT,
      scheduled_for TEXT NOT NULL,
      definition_revision INTEGER NOT NULL,
      definition_snapshot TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      available_at TEXT NOT NULL,
      lease_owner TEXT,
      lease_token INTEGER NOT NULL DEFAULT 0,
      lease_expires_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      result TEXT,
      error TEXT,
      notification_status TEXT NOT NULL DEFAULT 'pending',
      notification_error TEXT,
      notification_summary TEXT,
      notification_payload TEXT,
      notification_attempt INTEGER NOT NULL DEFAULT 0,
      notification_available_at TEXT,
      notification_lease_owner TEXT,
      notification_lease_token INTEGER NOT NULL DEFAULT 0,
      notification_lease_expires_at TEXT,
      notification_lease_payload TEXT,
      notification_generation INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (task_id) REFERENCES scheduled_tasks(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_task_runs_manual_idempotency
      ON task_runs(task_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_task_runs_one_nonterminal
      ON task_runs(task_id)
      WHERE status IN ('queued', 'running', 'retry_wait');
    CREATE INDEX IF NOT EXISTS idx_task_runs_due
      ON task_runs(status, available_at, lease_expires_at);
    CREATE INDEX IF NOT EXISTS idx_task_runs_task_created
      ON task_runs(task_id, created_at DESC);
  `);

  // State tables (replacing JSON files)
  db.exec(`
    CREATE TABLE IF NOT EXISTS router_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      group_folder TEXT NOT NULL,
      session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (group_folder, agent_id)
    );
    CREATE TABLE IF NOT EXISTS registered_groups (
      jid TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      folder TEXT NOT NULL,
      added_at TEXT NOT NULL,
      container_config TEXT,
      created_by TEXT,
      is_home INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS channel_accounts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      name TEXT NOT NULL,
      secret_ref TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      is_legacy_default INTEGER NOT NULL DEFAULT 0,
      auth_mode TEXT NOT NULL DEFAULT 'credentials',
      auth_status TEXT NOT NULL DEFAULT 'draft',
      transport_status TEXT NOT NULL DEFAULT 'disconnected',
      status TEXT NOT NULL DEFAULT 'disconnected',
      default_agent_profile_id TEXT,
      default_workspace_jid TEXT,
      last_error TEXT,
      connected_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(owner_user_id, provider, name)
    );
    CREATE INDEX IF NOT EXISTS idx_channel_accounts_owner_provider
      ON channel_accounts(owner_user_id, provider, updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_accounts_one_default
      ON channel_accounts(owner_user_id, provider) WHERE is_default = 1;
    CREATE TABLE IF NOT EXISTS wechat_context_tokens (
      channel_account_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      context_token TEXT NOT NULL,
      refreshed_at_ms INTEGER NOT NULL,
      source_message_id TEXT,
      source_sequence INTEGER,
      send_count INTEGER NOT NULL DEFAULT 0,
      last_sent_at_ms INTEGER,
      PRIMARY KEY (channel_account_id, user_id),
      FOREIGN KEY (channel_account_id) REFERENCES channel_accounts(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_wechat_context_tokens_refreshed
      ON wechat_context_tokens(refreshed_at_ms);
    CREATE TABLE IF NOT EXISTS im_context_bindings (
      source_jid TEXT NOT NULL,
      context_type TEXT NOT NULL,
      context_id TEXT NOT NULL,
      workspace_jid TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      root_message_id TEXT,
      title TEXT,
      last_active_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_jid, context_type, context_id)
    );
    CREATE INDEX IF NOT EXISTS idx_icb_workspace ON im_context_bindings(workspace_jid);
    CREATE INDEX IF NOT EXISTS idx_icb_agent ON im_context_bindings(agent_id);
    CREATE TABLE IF NOT EXISTS channel_mounts (
      channel_jid TEXT PRIMARY KEY,
      channel_type TEXT NOT NULL,
      workspace_jid TEXT NOT NULL,
      session_id TEXT,
      routing_mode TEXT NOT NULL DEFAULT 'single_session',
      reply_policy TEXT NOT NULL DEFAULT 'source_only',
      activation_mode TEXT NOT NULL DEFAULT 'auto',
      audience_mode TEXT NOT NULL DEFAULT 'everyone',
      owner_im_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_channel_mounts_workspace ON channel_mounts(workspace_jid);
    CREATE INDEX IF NOT EXISTS idx_channel_mounts_session ON channel_mounts(session_id);
    CREATE INDEX IF NOT EXISTS idx_channel_mounts_type ON channel_mounts(channel_type);
    CREATE TABLE IF NOT EXISTS workspaces (
      jid TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      owner_user_id TEXT,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      is_home INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspaces_folder ON workspaces(folder);
    CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_user_id, status);
    -- Runtime resume state projected from the legacy sessions table. This is
    -- deliberately not named sessions: product conversation Sessions live in
    -- agents, while these rows only track SDK/provider resume metadata.
    CREATE TABLE IF NOT EXISTS workspace_runtime_sessions (
      group_folder TEXT NOT NULL,
      runtime_agent_id TEXT NOT NULL DEFAULT '',
      workspace_jid TEXT NOT NULL,
      sdk_session_id TEXT NOT NULL DEFAULT '',
      provider_id TEXT,
      agent_profile_id TEXT,
      agent_profile_version INTEGER,
      identity_hash TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (group_folder, runtime_agent_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_runtime_sessions_workspace ON workspace_runtime_sessions(workspace_jid);
    CREATE INDEX IF NOT EXISTS idx_workspace_runtime_sessions_profile ON workspace_runtime_sessions(agent_profile_id);
    CREATE TABLE IF NOT EXISTS agent_channel_mounts (
      channel_jid TEXT PRIMARY KEY,
      agent_profile_id TEXT,
      owner_user_id TEXT,
      channel_type TEXT NOT NULL,
      workspace_jid TEXT NOT NULL,
      workspace_folder TEXT,
      session_id TEXT,
      routing_mode TEXT NOT NULL DEFAULT 'single_session',
      reply_policy TEXT NOT NULL DEFAULT 'source_only',
      activation_mode TEXT NOT NULL DEFAULT 'auto',
      audience_mode TEXT NOT NULL DEFAULT 'everyone',
      owner_im_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_channel_mounts_profile ON agent_channel_mounts(agent_profile_id);
    CREATE INDEX IF NOT EXISTS idx_agent_channel_mounts_workspace ON agent_channel_mounts(workspace_jid);
    CREATE INDEX IF NOT EXISTS idx_agent_channel_mounts_session ON agent_channel_mounts(session_id);
  `);

  // v64 -> v65: Workspace is the only durable memory continuity boundary.
  // Create and bind this before canonical projection reconciliation because
  // that pass can delete ghost workspaces and must also purge their memory
  // even when legacy FK violations forced foreign_keys=OFF.
  createWorkspaceMemorySchema(db);
  bindWorkspaceMemoryDatabase(db);

  // Auth tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'active',
      permissions TEXT NOT NULL DEFAULT '[]',
      must_change_password INTEGER NOT NULL DEFAULT 0,
      disable_reason TEXT,
      notes TEXT,
      avatar_emoji TEXT,
      avatar_color TEXT,
      ai_name TEXT,
      ai_avatar_emoji TEXT,
      ai_avatar_color TEXT,
      ai_avatar_url TEXT,
      default_require_mention INTEGER NOT NULL DEFAULT 0,
      confirm_mode INTEGER NOT NULL DEFAULT 0,
      data_scope TEXT NOT NULL DEFAULT 'self',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      code TEXT PRIMARY KEY,
      created_by TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      permission_template TEXT,
      permissions TEXT NOT NULL DEFAULT '[]',
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS auth_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      username TEXT NOT NULL,
      actor_username TEXT,
      ip_address TEXT,
      user_agent TEXT,
      details TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_audit_created ON auth_audit_log(created_at);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_users_status_role ON users(status, role);
    CREATE INDEX IF NOT EXISTS idx_users_created_at ON users(created_at);
    CREATE INDEX IF NOT EXISTS idx_invites_created_at ON invite_codes(created_at);
  `);

  // User pinned groups (per-user workspace pinning)
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_pinned_groups (
      user_id TEXT NOT NULL,
      jid TEXT NOT NULL,
      pinned_at TEXT NOT NULL,
      PRIMARY KEY (user_id, jid)
    );
  `);

  // v65 -> v66: HappyClaw Owner Profile remains a reserved Workspace Memory
  // item; this table tracks only its one-shot onboarding lifecycle. Duplicate
  // legacy items must be reconciled before the reserved-key unique index is
  // installed.
  createOwnerProfileSchema(db);
  bindOwnerProfileDatabase(db);
  if (
    rawSchemaVersionBeforeInit !== null &&
    Number(rawSchemaVersionBeforeInit) < 66
  ) {
    reconcileLegacyOwnerProfileMemory();
  } else {
    // Fresh and already-v66 databases need the structural invariant, but must
    // not re-run legacy sentinel inference on every normal restart.
    enforceHappyClawOwnerAddressCanonicalInvariant();
  }

  // Sub-agents table for multi-agent parallel execution
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      group_folder TEXT NOT NULL,
      chat_jid TEXT NOT NULL,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      created_by TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      result_summary TEXT,
      last_im_jid TEXT,
      spawned_from_jid TEXT,
      source_kind TEXT,
      thread_id TEXT,
      root_message_id TEXT,
      title_source TEXT,
      last_active_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_agents_group ON agents(group_folder);
    CREATE INDEX IF NOT EXISTS idx_agents_jid ON agents(chat_jid);
    CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status);
  `);

  // Top-level Agent Profiles: runtime identities/personas that own workspaces.
  // Do not confuse this with the legacy `agents` table above, which stores
  // workspace-scoped conversation/task/spawn agents.
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_profiles (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      identity_prompt TEXT NOT NULL DEFAULT '',
      soul_prompt TEXT NOT NULL DEFAULT '',
      agents_prompt TEXT NOT NULL DEFAULT '',
      tools_prompt TEXT NOT NULL DEFAULT '',
      prompt_mode TEXT NOT NULL DEFAULT 'append',
      include_claude_preset INTEGER NOT NULL DEFAULT 1,
      avatar_emoji TEXT,
      avatar_color TEXT,
      avatar_url TEXT,
      model_config_id TEXT,
      runtime_policy TEXT NOT NULL DEFAULT '{}',
      identity_hash TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_profiles_default
      ON agent_profiles(owner_user_id)
      WHERE is_default = 1 AND status = 'active';
    CREATE INDEX IF NOT EXISTS idx_agent_profiles_owner
      ON agent_profiles(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS agent_profile_prompt_versions (
      id TEXT PRIMARY KEY,
      agent_profile_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      identity_prompt TEXT NOT NULL DEFAULT '',
      soul_prompt TEXT NOT NULL DEFAULT '',
      agents_prompt TEXT NOT NULL DEFAULT '',
      tools_prompt TEXT NOT NULL DEFAULT '',
      prompt_mode TEXT NOT NULL DEFAULT 'append',
      identity_hash TEXT NOT NULL,
      change_source TEXT NOT NULL DEFAULT 'update',
      restored_from_version INTEGER,
      created_at TEXT NOT NULL,
      UNIQUE(agent_profile_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_profile_prompt_versions_profile
      ON agent_profile_prompt_versions(agent_profile_id, version DESC);

    CREATE TABLE IF NOT EXISTS agent_builder_drafts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      source_group TEXT NOT NULL,
      source_chat_jid TEXT NOT NULL,
      target_agent_profile_id TEXT,
      base_agent_version INTEGER,
      revision INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'ready',
      definition_json TEXT NOT NULL,
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      prepared_turn_id TEXT,
      confirmation_phrase TEXT NOT NULL DEFAULT '',
      published_agent_profile_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_builder_drafts_owner
      ON agent_builder_drafts(owner_user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS workspace_agent_profiles (
      group_folder TEXT PRIMARY KEY,
      agent_profile_id TEXT NOT NULL,
      interaction_mode TEXT NOT NULL DEFAULT 'assistant'
        CHECK (interaction_mode IN ('assistant', 'proactive')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_agent_profiles_profile
      ON workspace_agent_profiles(agent_profile_id);
  `);

  // Billing tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      tier INTEGER NOT NULL DEFAULT 0,
      monthly_cost_usd REAL NOT NULL DEFAULT 0,
      monthly_token_quota INTEGER,
      monthly_cost_quota REAL,
      daily_cost_quota REAL,
      weekly_cost_quota REAL,
      daily_token_quota INTEGER,
      weekly_token_quota INTEGER,
      rate_multiplier REAL NOT NULL DEFAULT 1.0,
      trial_days INTEGER,
      sort_order INTEGER NOT NULL DEFAULT 0,
      display_price TEXT,
      highlight INTEGER NOT NULL DEFAULT 0,
      max_groups INTEGER,
      max_concurrent_containers INTEGER,
      max_im_channels INTEGER,
      max_mcp_servers INTEGER,
      max_storage_mb INTEGER,
      allow_overage INTEGER NOT NULL DEFAULT 0,
      features TEXT NOT NULL DEFAULT '[]',
      is_default INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      started_at TEXT NOT NULL,
      expires_at TEXT,
      cancelled_at TEXT,
      trial_ends_at TEXT,
      notes TEXT,
      auto_renew INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (plan_id) REFERENCES billing_plans(id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_sub_user ON user_subscriptions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sub_status ON user_subscriptions(status);

    CREATE TABLE IF NOT EXISTS user_balances (
      user_id TEXT PRIMARY KEY,
      balance_usd REAL NOT NULL DEFAULT 0,
      total_deposited_usd REAL NOT NULL DEFAULT 0,
      total_consumed_usd REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS balance_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      amount_usd REAL NOT NULL,
      balance_after REAL NOT NULL,
      description TEXT,
      reference_type TEXT,
      reference_id TEXT,
      actor_id TEXT,
      source TEXT NOT NULL DEFAULT 'system_adjustment',
      operator_type TEXT NOT NULL DEFAULT 'system',
      notes TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bal_tx_user ON balance_transactions(user_id);
    CREATE INDEX IF NOT EXISTS idx_bal_tx_created ON balance_transactions(created_at);

    CREATE TABLE IF NOT EXISTS monthly_usage (
      user_id TEXT NOT NULL,
      month TEXT NOT NULL,
      total_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, month)
    );

    CREATE TABLE IF NOT EXISTS redeem_codes (
      code TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      value_usd REAL,
      plan_id TEXT,
      duration_days INTEGER,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_by TEXT NOT NULL,
      notes TEXT,
      batch_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS redeem_code_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      redeemed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_redeem_usage_user ON redeem_code_usage(user_id);

    CREATE TABLE IF NOT EXISTS billing_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      user_id TEXT NOT NULL,
      actor_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bill_audit_user ON billing_audit_log(user_id);
    CREATE INDEX IF NOT EXISTS idx_bill_audit_created ON billing_audit_log(created_at);

    CREATE TABLE IF NOT EXISTS daily_usage (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      total_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_usage_date ON daily_usage(date);
    CREATE INDEX IF NOT EXISTS idx_daily_usage_user_date ON daily_usage(user_id, date);

    -- ===== 积分系统（并行新账本，与旧 USD 钱包互不干扰）=====
    -- 费率配置（版本化；当前生效 = 最大 version；变更仅影响新请求）
    CREATE TABLE IF NOT EXISTS credit_rate_config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version INTEGER NOT NULL,
      peak_input_per_m REAL NOT NULL,
      peak_input_cached_per_m REAL NOT NULL,
      peak_output_per_m REAL NOT NULL,
      valley_input_per_m REAL NOT NULL,
      valley_input_cached_per_m REAL NOT NULL,
      valley_output_per_m REAL NOT NULL,
      peak_start_hour INTEGER NOT NULL,
      peak_end_hour INTEGER NOT NULL,
      daily_cap_credits REAL NOT NULL,
      low_balance_threshold REAL NOT NULL,
      output_token_cap INTEGER NOT NULL,
      effective_from TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL
    );

    -- 积分钱包（多席位：org 键 + granted_balance 分账；老库由 org-migration 重建搬迁）
    -- org_id 语义 = 钱包键：有组织 = 组织 id；兼容窗口期无 org 用户 = user_id（一期口径兜底）
    CREATE TABLE IF NOT EXISTS credit_wallets (
      org_id TEXT PRIMARY KEY,
      balance REAL NOT NULL DEFAULT 0,
      granted_balance REAL NOT NULL DEFAULT 0,
      total_granted REAL NOT NULL DEFAULT 0,
      total_consumed REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    -- 积分流水（请求级明细；event_id 幂等键；org_id+user_id 双维度）
    CREATE TABLE IF NOT EXISTS credit_transactions (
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
    CREATE INDEX IF NOT EXISTS idx_credit_tx_user_time ON credit_transactions(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_credit_tx_type_time ON credit_transactions(type, created_at);

    -- 日汇总（日上限判定 + 报表；date 为 Asia/Shanghai 自然日）
    CREATE TABLE IF NOT EXISTS credit_daily_usage (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      peak_credits REAL NOT NULL DEFAULT 0,
      valley_credits REAL NOT NULL DEFAULT 0,
      total_credits REAL NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, date)
    );

    -- 兑换码批次
    CREATE TABLE IF NOT EXISTS credit_redeem_batches (
      id TEXT PRIMARY KEY,
      face_value REAL NOT NULL,
      quantity INTEGER NOT NULL,
      note TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 兑换码（一码一用）
    CREATE TABLE IF NOT EXISTS credit_redeem_codes (
      code TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      face_value REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'unused' CHECK(status IN ('unused','used','voided')),
      expires_at TEXT NOT NULL,
      redeemed_by TEXT,
      redeemed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_credit_codes_batch ON credit_redeem_codes(batch_id);
    CREATE INDEX IF NOT EXISTS idx_credit_codes_status ON credit_redeem_codes(status);

    -- 低余额告警跟进标记（余额回升自动移出=按阈值实时查询；此表只记"已跟进"）
    CREATE TABLE IF NOT EXISTS credit_alert_handled (
      user_id TEXT PRIMARY KEY,
      handled_by TEXT NOT NULL,
      note TEXT,
      handled_at TEXT NOT NULL
    );

    -- ===== 多席位体系（组织 + 席位 + 版本档位）=====
    -- 客户组织（售卖与记账单元）
    CREATE TABLE IF NOT EXISTS client_orgs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'standard'
        CHECK(plan IN ('free','standard','upgrade','flagship')),
      extra_seats INTEGER NOT NULL DEFAULT 0 CHECK(extra_seats BETWEEN 0 AND 3),
      valid_from TEXT,
      valid_to TEXT,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active','read_only','disabled')),
      status_changed_at TEXT,
      crm_sharing_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_client_orgs_owner ON client_orgs(owner_user_id);
    CREATE INDEX IF NOT EXISTS idx_client_orgs_status ON client_orgs(status, valid_to);

    -- 版本操作与状态流转留痕
    CREATE TABLE IF NOT EXISTS org_plan_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN (
        'open','change_plan','renew','set_extra_seats','status_change','manual_edit')),
      before_plan TEXT,
      after_plan TEXT,
      before_valid_to TEXT,
      after_valid_to TEXT,
      note TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_org_plan_events_org ON org_plan_events(org_id, created_at);

    -- 席位月度用量（闸门判定键 org_id+user_id+月份；月份为上海自然月）
    CREATE TABLE IF NOT EXISTS credit_monthly_usage (
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      month TEXT NOT NULL,
      credits_used REAL NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id, month)
    );

    -- 海关解锁去重账本（同买家解锁后期内可反复查看不重复计数）
    CREATE TABLE IF NOT EXISTS customs_unlocks (
      org_id TEXT NOT NULL,
      buyer_id TEXT NOT NULL,
      month TEXT NOT NULL,
      unlocked_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (org_id, buyer_id)
    );
    CREATE INDEX IF NOT EXISTS idx_customs_unlocks_month ON customs_unlocks(org_id, month);
  `);

  // 多席位加列（幂等）：users.org_id/org_role、invite_codes.org_id/org_kind、
  // credit_transactions.org_id（老库无此列时补列；CHECK 重建加 'expire' 由
  // org-migration 在启动迁移时完成）
  ensureColumn('users', 'org_id', 'TEXT');
  ensureColumn(
    'users',
    'org_role',
    "TEXT CHECK(org_role IS NULL OR org_role IN ('org_owner','member','org_manager'))",
  );
  // 【能力位】席位职能勾选（JSON 数组：trade/purchase/production/finance）；
  // NULL = 仅业务（向后兼容存量账号）
  ensureColumn('users', 'capabilities', 'TEXT');
  // 【能力位·跨职能协作】询价协作转交承接人（业务员 → 采购）
  ensureColumn('trade_inquiries', 'assigned_to_user_id', 'TEXT');
  // 【能力位·流程串联】订单 → 采购合同 / 排产 关联留痕：
  // trade_sales_orders.procurement_po_id（转采购单）、production_plan_json（排产单快照）
  ensureColumn('trade_sales_orders', 'procurement_po_id', 'TEXT');
  ensureColumn('trade_sales_orders', 'production_plan_json', 'TEXT');
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_users_org ON users(org_id, status)",
  );
  ensureColumn('invite_codes', 'org_id', 'TEXT');
  ensureColumn('invite_codes', 'org_kind', "TEXT CHECK(org_kind IS NULL OR org_kind = 'free_trial')");
  ensureColumn('credit_transactions', 'org_id', 'TEXT');

  // ===== 端云分工（edge）T01：组织开关/恢复码留痕/本地计数复核（幂等） =====
  // client_orgs 加列：masking_enabled / pure_local_chat / recovery_code_rv
  ensureColumn('client_orgs', 'masking_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('client_orgs', 'pure_local_chat', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('client_orgs', 'recovery_code_rv', 'INTEGER NOT NULL DEFAULT 0');
  // T02b：ODK wrap 存储位（§1.3：{v,kid,iv,tag,ct}；主密钥 wrap，二期组织自持预留 kid）
  ensureColumn('client_orgs', 'chat_enc_kv', 'TEXT');
  // T03（D2）：组织级过渡开关（默认开、仅超管可改、可设 30-90 天到期、留痕）
  ensureColumn('client_orgs', 'force_local_vault', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('client_orgs', 'force_local_vault_until', 'TEXT');
  // 赠送积分（2026-10-21 定稿）：开户一次性送 N 个月额度，覆盖到 gift_covered_until；
  // gift_seats_basis = 已计入赠送额度的席位数（加席补发用，防重复）。
  ensureColumn('client_orgs', 'gift_covered_until', 'TEXT');
  ensureColumn('client_orgs', 'gift_seats_basis', 'INTEGER NOT NULL DEFAULT 0');
  // 【权限双模式】full = 满权限原模式（全员全流程，仅账号数据隔离，默认）；
  // caps = 能力位细分管控模式。默认 full 保证存量组织与开箱行为不变。
  ensureColumn('client_orgs', 'permission_mode', "TEXT NOT NULL DEFAULT 'full' CHECK(permission_mode IN ('full','caps'))");
  // T03（Q5 聊天副本加密）：enc_content 设置后 content 置空串；local_only=纯本地模式标记行
  ensureColumn('messages', 'enc_content', 'TEXT');
  ensureColumn('messages', 'local_only', 'INTEGER NOT NULL DEFAULT 0');
  // T03（D2 下迁）：组织级迁移状态（pending/migrating/completed/rolled_back + 只读防双写）
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_migrate_state (
      org_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'idle'
        CHECK(status IN ('idle','migrating','completed','rolled_back')),
      started_at TEXT, completed_at TEXT,
      read_only_from TEXT,
      last_batch_cursor TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS org_migrate_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT,
      actor_user_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_org_migrate_events ON org_migrate_events(org_id, created_at);
  `);
  // 留痕与复核表（org_owner 域读写；member 只读本人相关行）
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_switch_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id TEXT NOT NULL,
      switch_key TEXT NOT NULL,
      before_val INTEGER,
      after_val INTEGER,
      actor_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_org_switch_events_org ON org_switch_events(org_id, created_at);

    CREATE TABLE IF NOT EXISTS recovery_requests (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','issued','used','expired','cancelled')),
      note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recovery_requests_org ON recovery_requests(org_id, status, created_at);

    CREATE TABLE IF NOT EXISTS recovery_tickets (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      target_user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      request_id TEXT,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      revoked_at TEXT,
      issued_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recovery_tickets_org ON recovery_tickets(org_id, created_at);

    CREATE TABLE IF NOT EXISTS recovery_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      recovery_code_rv INTEGER NOT NULL,
      result TEXT NOT NULL CHECK(result IN ('success','wrong_code','ticket_invalid')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recovery_audit_org ON recovery_audit(org_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_recovery_audit_user ON recovery_audit(user_id, created_at);

    CREATE TABLE IF NOT EXISTS local_count_report (
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      date_key TEXT NOT NULL,
      local_private_count INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id, date_key)
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_events_org ON outbox_events(org_id, received_at);

    CREATE TABLE IF NOT EXISTS edge_client_status (
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      health TEXT NOT NULL DEFAULT 'unknown',
      capacity_bytes INTEGER NOT NULL DEFAULT 0,
      client_version TEXT,
      platform TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id)
    );

    -- T02b（D1）：云端文档管道（文件本体密文落盘 data/edge-docs/，DB 只存指纹）
    CREATE TABLE IF NOT EXISTS edge_docs (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('excel_customer','pdf_customs')),
      file_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      cipher_path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_edge_docs_sha ON edge_docs(org_id, sha256);
    CREATE INDEX IF NOT EXISTS idx_edge_docs_org ON edge_docs(org_id, created_at);

    CREATE TABLE IF NOT EXISTS edge_doc_fragments (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      fragment_index INTEGER NOT NULL,
      content_sealed TEXT NOT NULL,
      est_tokens INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(doc_id, fragment_index)
    );
    -- T04（D2 docs 迁移批）：edge_docs 下迁标记
    -- （建表段尾 ensureColumn 不适用于同块内新表——此处直接进 CREATE 定义外的补列）
  `);
  // edge_docs 于 T02b 建表（无 migrated_local）；T04 docs 迁移批需要（幂等）
  ensureColumn('edge_docs', 'migrated_local', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_credit_tx_org_time ON credit_transactions(org_id, created_at)',
  );
  // 老库 credit_wallets 补 org_id/granted_balance 语义列（键型重建由
  // org-migration 的 M3 完成；此处仅保证列存在，防迁移前读写报错）
  ensureColumn('credit_wallets', 'org_id', 'TEXT');
  ensureColumn('credit_wallets', 'granted_balance', 'REAL NOT NULL DEFAULT 0');

  // Token usage tracking tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_records (
      id TEXT PRIMARY KEY,
      event_id TEXT,
      user_id TEXT NOT NULL,
      group_folder TEXT NOT NULL,
      agent_id TEXT,
      message_id TEXT,
      model TEXT NOT NULL DEFAULT 'unknown',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      provider_estimated_cost_usd REAL NOT NULL DEFAULT 0,
      billed_cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER DEFAULT 0,
      num_turns INTEGER DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'agent',
      usage_date TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_usage_user_date ON usage_records(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_group_date ON usage_records(group_folder, created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_model_date ON usage_records(model, created_at);
    CREATE TABLE IF NOT EXISTS usage_events (
      event_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      group_folder TEXT NOT NULL,
      agent_id TEXT,
      message_id TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_output_tokens INTEGER NOT NULL DEFAULT 0,
      provider_estimated_cost_usd REAL NOT NULL DEFAULT 0,
      billed_cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      num_turns INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'agent',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_usage_events_user_date
      ON usage_events(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_events_group_date
      ON usage_events(group_folder, created_at);
    CREATE INDEX IF NOT EXISTS idx_usage_events_agent_date
      ON usage_events(agent_id, created_at);

    CREATE TABLE IF NOT EXISTS usage_daily_summary (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      model TEXT NOT NULL,
      date TEXT NOT NULL,
      total_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      total_cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      total_reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, model, date)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_user_date ON usage_daily_summary(user_id, date);

    CREATE TABLE IF NOT EXISTS user_quotas (
      user_id TEXT PRIMARY KEY,
      monthly_cost_limit_usd REAL NOT NULL DEFAULT -1,
      monthly_token_limit INTEGER NOT NULL DEFAULT -1,
      daily_cost_limit_usd REAL NOT NULL DEFAULT -1,
      daily_request_limit INTEGER NOT NULL DEFAULT -1,
      billing_cycle_start TEXT,
      subscription_tier TEXT,
      subscription_expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ===== 数字员工业务模块（轻量 CRM / 项目管理 / 方案库 / 数据看板）=====
    -- 全部为内置数据表，不对接外部系统；owner_user_id 隔离多用户数据。
    CREATE TABLE IF NOT EXISTS crm_customers (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      company_type TEXT DEFAULT '其他',
      industry TEXT,
      region TEXT,
      contact_name TEXT,
      contact_title TEXT,
      contact_phone TEXT,
      source TEXT,
      stage TEXT DEFAULT '初步接触',
      intent_product TEXT DEFAULT 'AI智能体部署',
      budget_estimate TEXT,
      key_requirements TEXT,
      follow_up_records TEXT,
      next_follow_up_at TEXT,
      tags TEXT DEFAULT '[]',
      attachments TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_customers_owner
      ON crm_customers(owner_user_id, stage);

    CREATE TABLE IF NOT EXISTS biz_projects (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      customer_id TEXT,
      stage TEXT DEFAULT '启动准备',
      owner_person TEXT,
      plan_start TEXT,
      plan_end TEXT,
      deliverables TEXT,
      status TEXT DEFAULT '进行中',
      acceptance_milestones TEXT,
      risk_notes TEXT,
      attachments TEXT DEFAULT '[]',
      task_list TEXT DEFAULT '[]',
      proposal_ids TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_biz_projects_owner
      ON biz_projects(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS biz_proposals (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      industry TEXT,
      customer_type TEXT,
      version TEXT DEFAULT 'V1.0',
      content TEXT,
      quote TEXT,
      tags TEXT DEFAULT '[]',
      related_project_id TEXT,
      related_customer_id TEXT,
      file_path TEXT,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_biz_proposals_owner
      ON biz_proposals(owner_user_id, industry);

    -- ===== 待办事项中心 =====
    -- AI 自动归集 + 手动创建；kind 区分三类板块 + 智能排序字段。
    CREATE TABLE IF NOT EXISTS biz_todos (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'work',        -- work=我的待办 | approval=待审批 | notice=公告通知
      title TEXT NOT NULL,
      detail TEXT,
      source_module TEXT,                       -- 来源模块：agent/project/crm/system
      ref_id TEXT,                              -- 关联实体 ID（客户/项目/方案）
      priority TEXT DEFAULT 'normal',           -- urgent | high | normal | low
      due_at TEXT,                              -- 截止时间（逾期标红）
      status TEXT DEFAULT 'open',               -- open | done | approved | rejected
      customer_value TEXT,                      -- 客户价值标签（高价值客户任务优先）
      remark TEXT,                              -- 处理备注（审批意见等）
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_biz_todos_owner
      ON biz_todos(owner_user_id, kind, status);

    -- ===== 双节点架构：本地设备中心 =====
    -- 员工电脑 Runner 注册为设备；owner_user_id 隔离（admin 全部 / member 仅自己）。
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      capability TEXT DEFAULT '["file_write","screenshot","gui_click"]',  -- 能力白名单
      shell_enabled INTEGER NOT NULL DEFAULT 0,   -- shell 默认关闭，需管理员逐台显式开启
      confirm_enabled INTEGER NOT NULL DEFAULT 1, -- 试运行期任务执行本机确认弹窗
      confirm_mode INTEGER NOT NULL DEFAULT 0,    -- 0=严格确认(每次弹窗) 1=按需确认(5分钟同类型免弹) 2=完全放开(不弹窗)
      token_hash TEXT NOT NULL,                   -- 设备 Token 的 SHA-256 哈希（明文不落库）
      status TEXT NOT NULL DEFAULT 'offline',     -- online | offline
      last_seen_at TEXT,
      paired_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices(owner_user_id, status);

    -- 设备任务（含离线排队）；排队逻辑复用现有调度语义：queued 等待在线投递。
    CREATE TABLE IF NOT EXISTS device_tasks (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      chat_jid TEXT,                              -- 来源会话（设备页直接下发时可空）
      request_type TEXT NOT NULL,                 -- file_write | screenshot | gui_click | shell
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',      -- queued | assigned | running | success | failed | timeout | canceled
      result TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      assigned_at TEXT,
      finished_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_device_tasks_device ON device_tasks(device_id, status);
    CREATE INDEX IF NOT EXISTS idx_device_tasks_status ON device_tasks(status, created_at);

    -- 数字员工 ↔ 设备绑定（一个智能体可映射一台/多台设备；staff_id 为前端预制标识）
    CREATE TABLE IF NOT EXISTS staff_device_bindings (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL,                     -- 数字员工标识（如 staff-3）
      device_id TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(staff_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS idx_staff_bindings_staff ON staff_device_bindings(staff_id);
    CREATE INDEX IF NOT EXISTS idx_staff_bindings_device ON staff_device_bindings(device_id);
  `);

  // ===== CRM 客户 360° 全景档案扩展列（增量迁移，不重建表）=====
  // 企业工商背调 / 决策链 / 沟通纪要 / 需求卡点 / 竞品 / 意向评估 / 生命周期阶段时序
  ensureColumn('crm_customers', 'business_profile', "TEXT DEFAULT ''"); // 工商背调（注册资本/成立年限/规模/主营）
  ensureColumn('crm_customers', 'decision_chain', "TEXT DEFAULT '[]'"); // 组织决策链 [{name,role,attitude}]
  ensureColumn('crm_customers', 'comm_records', "TEXT DEFAULT '[]'"); // 沟通纪要时序 [{date,channel,summary}]
  ensureColumn('crm_customers', 'risk_notes_360', "TEXT DEFAULT ''"); // 需求卡点/风险备注
  ensureColumn('crm_customers', 'competitor_info', "TEXT DEFAULT ''"); // 竞品信息
  ensureColumn('crm_customers', 'intent_level', "TEXT DEFAULT '中'"); // 意向等级：高/中/低
  ensureColumn('crm_customers', 'deal_probability', 'INTEGER DEFAULT 50'); // 成交概率 0-100
  ensureColumn('crm_customers', 'lifecycle_stage', "TEXT DEFAULT '线索'"); // 线索→已开发→意向→方案→洽谈→落地→续约（rules.ts）
  ensureColumn('crm_customers', 'stage_history', "TEXT DEFAULT '[]'"); // 阶段流转时序 [{stage,at,note}]
  ensureColumn('crm_customers', 'deleted_at', 'TEXT'); // 软删除时间（NULL=有效；删除后可恢复）
  // P0-10 多席位：CRM 组织共享标记（1=已共享到组织共享池，默认 0=各自私有）
  ensureColumn('crm_customers', 'org_shared', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_crm_customers_org_shared ON crm_customers(org_shared)',
  );
  // ===== 端云分工（edge）T03：共享池加密（Q5 定稿：结构明文 + 敏感 enc_fields + 盲索引） =====
  ensureColumn('crm_customers', 'enc_fields', 'TEXT');            // JSON：敏感字段密文包
  ensureColumn('crm_customers', 'name_blind_idx', 'TEXT');        // HMAC(ODK, normalize(name))
  ensureColumn('crm_customers', 'migrated_local', 'INTEGER NOT NULL DEFAULT 0'); // 存量下迁标记

  // ===== v75→v76 外贸业务后端扩展（CRM 补齐 / 订单 / 自动化 / 邮件 / 知识 / 会议 / 设备授权）=====
  // 全部为增量 CREATE TABLE IF NOT EXISTS + ensureColumn，可重复执行不破坏数据。
  // 隔离模型与现有业务表一致：owner_user_id 隔离（admin 全局可见在既有路由内裁决）。
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_contacts (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      title TEXT,
      email TEXT,
      phone TEXT,
      language TEXT,
      is_primary INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_crm_contacts_customer ON crm_contacts(customer_id, deleted_at);

    CREATE TABLE IF NOT EXISTS crm_timeline_events (      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      event_type TEXT NOT NULL,             -- note|email|call|task|quotation|order|ownership|automation|stage|import
      summary TEXT NOT NULL,
      detail TEXT,
      ref_module TEXT,
      ref_id TEXT,
      operator_kind TEXT DEFAULT 'user',    -- user|agent|automation|system
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_timeline_customer ON crm_timeline_events(customer_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS crm_transfer_requests (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      from_user_id TEXT NOT NULL,
      to_user_id TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pending',   -- pending|approved|rejected|canceled
      approver_id TEXT,
      decision_note TEXT,
      decided_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_transfer_to ON crm_transfer_requests(to_user_id, status);

    CREATE TABLE IF NOT EXISTS crm_pool_policies (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL UNIQUE,   -- 每个租户（这里=admin 用户域）一条策略
      recycle_days INTEGER NOT NULL DEFAULT 30,
      protection_days INTEGER NOT NULL DEFAULT 7,
      max_holdings INTEGER NOT NULL DEFAULT 50,
      claim_cooldown_days INTEGER NOT NULL DEFAULT 1,
      auto_recycle_enabled INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 跟进任务（客户 360 / 今日待办）：每个客户的下一次跟进动作与到期提醒
    CREATE TABLE IF NOT EXISTS crm_follow_ups (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      title TEXT NOT NULL,
      due_at TEXT,                           -- 到期时间（本地 ISO 字符串），空=仅记录不提醒
      status TEXT NOT NULL DEFAULT '待跟进', -- 待跟进|已完成|已取消
      done_at TEXT,
      remark TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_follow_ups_owner
      ON crm_follow_ups(owner_user_id, status, due_at);
    CREATE INDEX IF NOT EXISTS idx_crm_follow_ups_customer
      ON crm_follow_ups(customer_id, status);

    -- 跨模块审计：归属/审批/状态/外发/设备/发布等敏感动作统一留痕（§5 审计）
    CREATE TABLE IF NOT EXISTS biz_audit_log (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_kind TEXT NOT NULL DEFAULT 'user',  -- user|agent|automation|system
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      action TEXT NOT NULL,
      before_summary TEXT,
      after_summary TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_biz_audit_object ON biz_audit_log(object_type, object_id, created_at DESC);

    -- ===== 外贸订单中心 =====
    CREATE TABLE IF NOT EXISTS trade_inquiries (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      customer_id TEXT,
      inquiry_no TEXT NOT NULL,
      title TEXT NOT NULL,
      source TEXT,
      channel TEXT,
      status TEXT NOT NULL DEFAULT '新建',   -- 新建|已分配|跟进中|已报价|已转订单|已丢失
      expected_qty TEXT,
      currency TEXT DEFAULT 'USD',
      items TEXT DEFAULT '[]',               -- [{name,qty,unit,remark}]
      remark TEXT,
      converted_quotation_id TEXT,
      idempotency_key TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      -- 【能力位·跨职能协作】转交承接的采购（业务员 → 采购）。存量库由
      -- ensureColumn 补列；全新库由这里直接建出来。
      assigned_to_user_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trade_inquiries_owner ON trade_inquiries(owner_user_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_trade_inquiries_idem
      ON trade_inquiries(owner_user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS trade_quotations (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      inquiry_id TEXT,
      customer_id TEXT,
      quotation_no TEXT NOT NULL,
      currency TEXT DEFAULT 'USD',
      exchange_rate REAL DEFAULT 1,
      total_amount REAL NOT NULL DEFAULT 0,
      valid_until TEXT,
      status TEXT NOT NULL DEFAULT '草稿',   -- 草稿|待审批|已批准|已发送|已接受|已拒绝|已过期
      current_version INTEGER NOT NULL DEFAULT 1,
      converted_order_id TEXT,
      idempotency_key TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trade_quotations_owner ON trade_quotations(owner_user_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_trade_quotations_idem
      ON trade_quotations(owner_user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS trade_quotation_versions (
      id TEXT PRIMARY KEY,
      quotation_id TEXT NOT NULL,
      version_no INTEGER NOT NULL,
      snapshot TEXT NOT NULL,               -- 不可变全量快照 JSON（条款+items）
      status TEXT NOT NULL DEFAULT '草稿',
      approved_by TEXT,
      approved_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(quotation_id, version_no)
    );

    CREATE TABLE IF NOT EXISTS trade_sales_orders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      customer_id TEXT,
      quotation_id TEXT,
      order_no TEXT NOT NULL,
      currency TEXT DEFAULT 'USD',
      exchange_rate REAL DEFAULT 1,
      total_amount REAL NOT NULL DEFAULT 0,
      cost_amount REAL DEFAULT 0,
      status TEXT NOT NULL DEFAULT '草稿',   -- 草稿|待确认|待定金|履约中|待尾款|待出运|已出运|已完成|已取消
      customer_po TEXT,
      delivery_term TEXT,
      payment_term TEXT,
      ship_date TEXT,
      items TEXT DEFAULT '[]',               -- [{name,qty,unit,price,remark}]
      remark TEXT,
      idempotency_key TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      -- 【能力位·流程串联】订单 → 采购合同 / 排产 关联留痕。
      -- 存量库由 ensureColumn 补列；全新库由这里直接建出来。
      procurement_po_id TEXT,
      production_plan_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trade_orders_owner ON trade_sales_orders(owner_user_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_trade_orders_idem
      ON trade_sales_orders(owner_user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS trade_samples (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      inquiry_id TEXT,
      customer_id TEXT,
      name TEXT NOT NULL,
      qty TEXT DEFAULT '1',
      courier TEXT,
      tracking_no TEXT,
      sent_at TEXT,
      received_at TEXT,
      feedback TEXT,
      status TEXT NOT NULL DEFAULT '申请',   -- 申请|已寄送|已签收|已反馈|已转订单|已取消
      remark TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trade_samples_owner ON trade_samples(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS trade_order_milestones (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      name TEXT NOT NULL,
      planned_at TEXT,
      completed_at TEXT,
      status TEXT NOT NULL DEFAULT 'pending',  -- pending|done|skipped
      note TEXT,
      sort INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_trade_milestones_order ON trade_order_milestones(order_id, sort);

    CREATE TABLE IF NOT EXISTS trade_shipments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      shipment_no TEXT,
      carrier TEXT,
      bl_no TEXT,
      etd TEXT,
      eta TEXT,
      status TEXT DEFAULT '筹备中',
      remark TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_trade_shipments_order ON trade_shipments(order_id);

    CREATE TABLE IF NOT EXISTS trade_receivables (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'plan',     -- plan=回款计划 | actual=实收
      stage TEXT,
      due_date TEXT,
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT DEFAULT 'USD',
      paid_at TEXT,
      status TEXT DEFAULT 'pending',         -- pending|paid|overdue|canceled
      remark TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_trade_receivables_order ON trade_receivables(order_id, kind);

    CREATE TABLE IF NOT EXISTS trade_order_documents (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      doc_type TEXT,
      name TEXT NOT NULL,
      file_ref TEXT,                          -- 受控引用（files/:id），不接受任意本地路径
      status TEXT DEFAULT 'draft',
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_trade_documents_order ON trade_order_documents(order_id);

    CREATE TABLE IF NOT EXISTS trade_order_events (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      summary TEXT,
      operator_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_trade_events_order ON trade_order_events(order_id, created_at DESC);

    -- ===== 采购申请（2026-11-06）：订单确认后自动生成，采购选供应商再推 Odoo RFQ =====
    -- 为什么不在引擎直接建 purchase.order：Odoo 的 partner_id 必填，而业务下单时
    -- 不知道供应商（采购价也是采购谈的）。硬建只会得到一堆「待定供应商」脏单。
    CREATE TABLE IF NOT EXISTS trade_purchase_requests (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,                 -- trade_sales_orders.id（影子行）
      order_no TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 1,         -- 一张订单可拆多张 PR（分供应商）
      vendor_partner_id TEXT,                 -- 采购选定后回填（odoo:<id>）
      currency TEXT DEFAULT 'USD',
      items_json TEXT NOT NULL DEFAULT '[]',
      total_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT '待处理',   -- 待处理|已下单|已到货|已取消
      po_id TEXT,                             -- odoo:<purchase.order id>
      po_name TEXT,
      requested_by TEXT,
      assigned_to TEXT,
      remark TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (order_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_trade_pr_order ON trade_purchase_requests(order_id);
    CREATE INDEX IF NOT EXISTS idx_trade_pr_status ON trade_purchase_requests(status);

    -- ===== 站内待办（2026-11-06）：通知的「事实」，飞书只是提醒 =====
    CREATE TABLE IF NOT EXISTS business_todos (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,                     -- purchase_request|quote_expiring|...
      title TEXT NOT NULL,
      body TEXT,
      ref_type TEXT,                          -- trade_purchase_request|trade_sales_order|sale_order
      ref_id TEXT,
      status TEXT NOT NULL DEFAULT 'open',    -- open|done|canceled
      read_at TEXT,
      due_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_business_todos_user ON business_todos(user_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_business_todos_ref ON business_todos(ref_type, ref_id);

    -- ===== 业务自动化层（执行复用现有 scheduled_tasks 调度器）=====
    CREATE TABLE IF NOT EXISTS business_automations (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      goal TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'manual',  -- manual|schedule
      schedule_expr TEXT,
      timezone TEXT DEFAULT 'Asia/Shanghai',
      risk_level TEXT DEFAULT '中',
      status TEXT NOT NULL DEFAULT 'draft',   -- draft|pending_approval|published|paused|archived
      current_version INTEGER NOT NULL DEFAULT 1,
      scheduled_task_id TEXT,
      last_run_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_business_automations_owner ON business_automations(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS business_automation_versions (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      version_no INTEGER NOT NULL,
      definition TEXT NOT NULL,             -- 不可变 JSON：steps/filters/limits/stop_conditions/tool_whitelist
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(automation_id, version_no)
    );

    CREATE TABLE IF NOT EXISTS business_automation_approvals (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'publish',  -- publish|step
      status TEXT NOT NULL DEFAULT 'pending', -- pending|approved|rejected
      requester_id TEXT NOT NULL,
      approver_id TEXT,
      reason TEXT,
      decision_note TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_business_approvals_automation ON business_automation_approvals(automation_id, status);

    CREATE TABLE IF NOT EXISTS business_automation_step_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      task_run_id TEXT,
      step_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending|running|success|failed|skipped
      input_summary TEXT,
      output_summary TEXT,
      error TEXT,
      retries INTEGER NOT NULL DEFAULT 0,
      started_at TEXT,
      finished_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_business_step_runs_automation ON business_automation_step_runs(automation_id, created_at DESC);

    -- 统一关联对象（customer/order/quotation/inquiry/email/knowledge/task/device...）
    CREATE TABLE IF NOT EXISTS business_object_links (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      related_type TEXT NOT NULL,
      related_id TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(object_type, object_id, related_type, related_id)
    );
    CREATE INDEX IF NOT EXISTS idx_business_links_object ON business_object_links(object_type, object_id);

    -- ===== 邮件业务层 =====
    -- 凭据安全：SMTP 密码 AES-256-GCM 加密存储（credential_* 三元组），任何接口不回传。
    CREATE TABLE IF NOT EXISTS mail_accounts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      email_address TEXT NOT NULL,
      display_name TEXT,
      provider TEXT,
      smtp_host TEXT,
      smtp_port INTEGER,
      smtp_secure INTEGER DEFAULT 1,
      imap_host TEXT,
      imap_port INTEGER,
      username TEXT,
      credential_cipher TEXT,
      credential_iv TEXT,
      credential_tag TEXT,
      webmail_url TEXT,
      status TEXT NOT NULL DEFAULT 'active',  -- active|disabled
      last_sync_at TEXT,
      last_test_at TEXT,
      last_test_ok INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_accounts_owner ON mail_accounts(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS mail_campaigns (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      account_id TEXT,
      name TEXT NOT NULL,
      subject TEXT,
      body TEXT,
      status TEXT NOT NULL DEFAULT 'draft',   -- draft|pending_approval|approved|queued|paused|completed|canceled
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      daily_limit INTEGER DEFAULT 200,
      per_minute_limit INTEGER DEFAULT 10,
      scheduled_at TEXT,
      scheduled_start_at TEXT,                -- 【T17-B2】定时开始（worker 只发已到点的）
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_campaigns_owner ON mail_campaigns(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS mail_campaign_recipients (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL,
      customer_id TEXT,
      email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending|suppressed|sent|failed
      reason TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_recipients_campaign ON mail_campaign_recipients(campaign_id, status);

    CREATE TABLE IF NOT EXISTS mail_messages (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      account_id TEXT,
      direction TEXT NOT NULL DEFAULT 'out',  -- out|in
      message_id TEXT,
      thread_id TEXT,
      customer_id TEXT,
      campaign_id TEXT,
      to_addr TEXT,
      from_addr TEXT,
      subject TEXT,
      snippet TEXT,
      body TEXT,                              -- 来信解码后全文（收件箱展开阅读）
      status TEXT DEFAULT 'sent',             -- queued|sent|failed|bounced|replied
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mail_messages_owner ON mail_messages(owner_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mail_messages_inbox ON mail_messages(owner_user_id, direction, created_at DESC);

    CREATE TABLE IF NOT EXISTS mail_delivery_events (
      id TEXT PRIMARY KEY,
      message_id TEXT,
      campaign_id TEXT,
      event_type TEXT NOT NULL,               -- sent|delivered|opened|clicked|replied|bounced|failed|unsubscribed
      detail TEXT,
      occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_mail_events_campaign ON mail_delivery_events(campaign_id, occurred_at DESC);

    CREATE TABLE IF NOT EXISTS mail_suppressions (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'manual',  -- unsubscribe|complaint|hard_bounce|manual
      customer_id TEXT,
      note TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_user_id, email)
    );

    -- ===== 知识与素材业务层 =====
    CREATE TABLE IF NOT EXISTS knowledge_items (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      type TEXT NOT NULL,                     -- 文档|模板|案例|图片|视频|链接
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',   -- draft|published|archived
      permission_scope TEXT DEFAULT 'private',-- private|team|public
      tags TEXT DEFAULT '[]',
      latest_version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_items_owner ON knowledge_items(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS knowledge_item_versions (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      version_no INTEGER NOT NULL,
      content TEXT,
      summary TEXT,
      reviewed_by TEXT,
      reviewed_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(item_id, version_no)
    );

    CREATE TABLE IF NOT EXISTS knowledge_drafts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      item_id TEXT,
      title TEXT NOT NULL,
      content TEXT,
      source_kind TEXT DEFAULT 'agent',       -- agent|automation|user
      agent_profile_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending', -- pending|approved|rejected
      reviewer_id TEXT,
      review_note TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_drafts_owner ON knowledge_drafts(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS knowledge_relations (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(item_id, object_type, object_id)
    );

    -- ===== 专家会议编排 =====
    CREATE TABLE IF NOT EXISTS expert_meetings (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      context TEXT,
      status TEXT NOT NULL DEFAULT 'open',    -- open|concluded|closed
      conclusion TEXT,
      bot_group_jid TEXT,                     -- 复用现有 Bot 群聊（专家会议）执行通道
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expert_meeting_participants (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL,
      agent_profile_id TEXT,
      staff_name TEXT NOT NULL,
      role_in_meeting TEXT DEFAULT 'expert',  -- host|expert
      opinion TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_expert_participants_meeting ON expert_meeting_participants(meeting_id);

    -- 数字员工派发台账：用户在「数字员工团队 → 详情 → 发起任务」里每次派活记一行。
    -- 详情页的"真实任务量"就来自这张表（此前页面上是前端编的演示数字）。
    -- 只有派发那一刻的事实（谁、什么目标、派到哪个会话、有没有送出去），
    -- 完成情况不臆造——由读取时看该会话此后是否出现回复来推断。
    CREATE TABLE IF NOT EXISTS agent_task_ledger (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      role_id TEXT NOT NULL,                  -- 团队名册 role id（staff-finance 等）
      agent_profile_id TEXT,                  -- 落库 profile id（{owner}::{role_id}）
      task_kind TEXT NOT NULL,                -- 数字员工任务类型标签
      goal TEXT NOT NULL,                     -- 用户填的任务目标原文
      business_object TEXT,                   -- 用户填的业务对象
      chat_jid TEXT,                          -- 派发到的会话
      delivered INTEGER NOT NULL DEFAULT 0,   -- 指令是否成功送达工作台
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_task_ledger_owner_role
      ON agent_task_ledger(owner_user_id, role_id, created_at);

    CREATE TABLE IF NOT EXISTS expert_meeting_outputs (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'action',    -- conclusion|divergence|action
      content TEXT NOT NULL,
      confirmed INTEGER NOT NULL DEFAULT 0,
      todo_id TEXT,
      confirmed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_expert_outputs_meeting ON expert_meeting_outputs(meeting_id);

    -- ===== 设备授权关系（主体=数字员工/自动化 → 设备）=====
    CREATE TABLE IF NOT EXISTS device_grants (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      principal_type TEXT NOT NULL,           -- staff|automation
      principal_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      scope TEXT DEFAULT '["screenshot"]',    -- JSON：screenshot|file_write|gui_click|shell
      risk_level TEXT DEFAULT '低',
      status TEXT NOT NULL DEFAULT 'pending', -- pending|active|disabled
      note TEXT,
      requested_by TEXT,
      approver_id TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(principal_type, principal_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS idx_device_grants_owner ON device_grants(owner_user_id, status);
  `);

  // ===== 端云分工（edge）T03：crm_contacts 加密列（crm_contacts 建表于 v76 块内） =====
  ensureColumn('crm_contacts', 'enc_fields', 'TEXT');
  ensureColumn('crm_contacts', 'migrated_local', 'INTEGER NOT NULL DEFAULT 0');

  // ===== 端云分工（edge）T04：任务运行位置 + 延迟队列（§3.2） =====
  ensureColumn('scheduled_tasks', 'run_location', "TEXT NOT NULL DEFAULT 'cloud' CHECK(run_location IN ('cloud','device'))");
  ensureColumn('scheduled_tasks', 'catchup_policy', "TEXT NOT NULL DEFAULT 'last' CHECK(catchup_policy IN ('last','all'))");
  ensureColumn('scheduled_tasks', 'last_deferred_at', 'TEXT');
  ensureColumn('task_runs', 'defer_reason', 'TEXT');   // offline_device | catchup
  ensureColumn('task_runs', 'catchup_of', 'TEXT');     // 补跑对应的 missed occurrence/task_run
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_defer_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      task_run_id TEXT NOT NULL,
      occurrence_key TEXT NOT NULL,
      reason TEXT NOT NULL,
      replayed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_defer_log_task ON task_defer_log(task_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_task_defer_occurrence ON task_defer_log(task_id, occurrence_key);
  `);

  // ===== v76→v77 外贸 ERP（往来单位 / 产品 / 销售订单 / 发票）=====
  // 全部为增量 CREATE TABLE IF NOT EXISTS，可重复执行不破坏数据。
  // 可见性模型与 crm_customers 一致：owner_user_id 归属 + tags 含「公海」标记 = 全员可见可认领。
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_partners (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      partner_type TEXT DEFAULT '客户',      -- 客户 | 供应商 | 客户+供应商
      contact_name TEXT,
      contact_phone TEXT,
      contact_email TEXT,
      address TEXT,
      country TEXT,
      tax_no TEXT,                          -- 税号 / 统一社会信用代码 / VAT
      currency TEXT DEFAULT 'USD',          -- 默认结算币种
      payment_terms TEXT,                   -- 结算条款
      bank_info TEXT,                       -- 银行信息（外贸收付款）
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_partners_owner
      ON erp_partners(owner_user_id, partner_type);

    CREATE TABLE IF NOT EXISTS erp_products (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      sku TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT,
      unit TEXT DEFAULT '件',
      hs_code TEXT,                         -- HS 编码（报关用）
      spec TEXT,                            -- 规格描述
      unit_price REAL NOT NULL DEFAULT 0,
      currency TEXT DEFAULT 'USD',
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_products_owner
      ON erp_products(owner_user_id, sku);

    CREATE TABLE IF NOT EXISTS erp_orders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      order_no TEXT NOT NULL,
      partner_id TEXT NOT NULL,
      order_date TEXT NOT NULL,
      delivery_date TEXT,
      incoterm TEXT,                        -- FOB / CIF / EXW 等
      currency TEXT DEFAULT 'USD',
      status TEXT DEFAULT '草稿',           -- 草稿|已确认|生产中|已发货|已完成|已取消
      total_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_orders_owner
      ON erp_orders(owner_user_id, status);
    CREATE INDEX IF NOT EXISTS idx_erp_orders_partner
      ON erp_orders(partner_id);

    CREATE TABLE IF NOT EXISTS erp_order_lines (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      product_id TEXT,
      product_name TEXT NOT NULL,           -- 冗余快照，产品改名/删除不影响历史订单
      qty REAL NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_order_lines_order
      ON erp_order_lines(order_id, sort_order);

    CREATE TABLE IF NOT EXISTS erp_invoices (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      invoice_no TEXT NOT NULL,
      order_id TEXT,                        -- 关联订单（可选，允许无订单单独开票）
      partner_id TEXT NOT NULL,
      invoice_date TEXT NOT NULL,
      due_date TEXT,
      currency TEXT DEFAULT 'USD',
      status TEXT DEFAULT '未付款',         -- 未付款|部分付款|已付清|已作废
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_invoices_owner
      ON erp_invoices(owner_user_id, status);
    CREATE INDEX IF NOT EXISTS idx_erp_invoices_partner
      ON erp_invoices(partner_id);
    CREATE INDEX IF NOT EXISTS idx_erp_invoices_order
      ON erp_invoices(order_id);

    CREATE TABLE IF NOT EXISTS erp_invoice_lines (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL,
      product_id TEXT,
      product_name TEXT NOT NULL,
      qty REAL NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_invoice_lines_invoice
      ON erp_invoice_lines(invoice_id, sort_order);
  `);

  // ===== v77→v78 ERP 扩展（采购订单 / 出入库流水 / 收付款台账）=====
  // 领域模型参照 Odoo 社区版（purchase.order / stock.move / account.payment），
  // 并沿用本模块既有约定：owner_user_id 归属 + tags 含「公海」标记 = 全员可见可认领。
  // 依旧全部为增量 CREATE TABLE IF NOT EXISTS，可重复执行不破坏数据。
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_purchase_orders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      order_no TEXT NOT NULL,
      partner_id TEXT NOT NULL,             -- 供应商（往来单位 partner_type 含供应商）
      order_date TEXT NOT NULL,
      expected_date TEXT,                   -- 预计到货日
      currency TEXT DEFAULT 'USD',
      status TEXT DEFAULT '草稿',           -- 草稿|已确认|已入库|已完成|已取消
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,  -- 由 erp_payments（付款）累计
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_purchase_orders_owner
      ON erp_purchase_orders(owner_user_id, status);
    CREATE INDEX IF NOT EXISTS idx_erp_purchase_orders_partner
      ON erp_purchase_orders(partner_id);

    CREATE TABLE IF NOT EXISTS erp_purchase_order_lines (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      product_id TEXT,
      product_name TEXT NOT NULL,
      qty REAL NOT NULL DEFAULT 0,
      received_qty REAL NOT NULL DEFAULT 0, -- 已入库数量（由入库动作累加）
      unit_price REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_purchase_order_lines_order
      ON erp_purchase_order_lines(order_id, sort_order);

    -- 出入库流水：入库/出库/调整 三类；qty 恒为正数，方向由 move_type 决定。
    -- 库存余额 = SUM(入库) - SUM(出库) + SUM(调整)，按可见性过滤后实时聚合，不做冗余库存表。
    CREATE TABLE IF NOT EXISTS erp_stock_moves (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      move_type TEXT NOT NULL,              -- 入库|出库|调整
      qty REAL NOT NULL DEFAULT 0,
      move_date TEXT NOT NULL,
      ref_type TEXT DEFAULT 'manual',       -- purchase|sales|manual
      ref_id TEXT,                          -- 来源采购单/销售单 id
      ref_no TEXT,                          -- 来源单号（冗余快照，便于追溯）
      note TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_stock_moves_owner
      ON erp_stock_moves(owner_user_id, product_id);
    CREATE INDEX IF NOT EXISTS idx_erp_stock_moves_product
      ON erp_stock_moves(product_id, move_date);

    -- 收付款台账：收款=客户付我（关联发票），付款=我付供应商（关联采购单），
    -- 也允许不关联单据的独立流水。发票/采购单的 paid_amount 由本表推导维护。
    CREATE TABLE IF NOT EXISTS erp_payments (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      direction TEXT NOT NULL,              -- 收款 | 付款
      partner_id TEXT,
      invoice_id TEXT,
      purchase_id TEXT,
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT DEFAULT 'USD',
      pay_date TEXT NOT NULL,
      method TEXT,                          -- T/T | L/C | PayPal 等
      ref_no TEXT,
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_payments_owner
      ON erp_payments(owner_user_id, direction);
    CREATE INDEX IF NOT EXISTS idx_erp_payments_invoice
      ON erp_payments(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_erp_payments_purchase
      ON erp_payments(purchase_id);
  `);

  // crm_customers 外贸业务扩展列（§4.1）
  ensureColumn('crm_customers', 'country', "TEXT DEFAULT ''");
  ensureColumn('crm_customers', 'language', "TEXT DEFAULT ''");
  ensureColumn('crm_customers', 'timezone', "TEXT DEFAULT ''");
  ensureColumn('crm_customers', 'website', "TEXT DEFAULT ''");
  ensureColumn('crm_customers', 'pool_entered_at', 'TEXT');
  ensureColumn('crm_customers', 'claimed_at', 'TEXT');
  ensureColumn('crm_customers', 'expected_recycle_at', 'TEXT');
  ensureColumn('crm_customers', 'contact_basis', "TEXT DEFAULT ''"); // 联系依据（合规）
  ensureColumn('crm_customers', 'unsubscribe_status', "TEXT DEFAULT 'none'"); // none|unsubscribed|complained
  ensureColumn('crm_customers', 'do_not_contact', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('crm_customers', 'version', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('crm_customers', 'source_import', 'TEXT'); // 导入批次幂等键（§4.1）

  // ===== v78→v79 邮件自动化闭环 =====
  // 开发信场景：收件人取自公海（有主联系人邮箱者），发送成功后自动认领进私海
  // 并写入生命周期阶段。默认关闭（auto_claim=0），不影响既有手工活动。
  ensureColumn('mail_campaigns', 'auto_claim', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('mail_campaigns', 'claim_target_user_id', 'TEXT'); // 缺省 = 活动 owner_user_id
  ensureColumn('mail_campaigns', 'post_send_stage', "TEXT DEFAULT ''"); // 缺省 = 不改 lifecycle_stage

  // ===== v79 多步自动跟进（线上 T+第三批）+ 来信正文列（T+第四批）=====
  // 首触开发信发出 N 天未回 → 自动发跟进（≤3 步）；客户回信即停（mail_followups
  // worker 扫描时检查线程）。默认 0 步 = 不跟进，不影响既有活动。
  // body：解码后的正文全文（截 20000 字符）。老库来信此列为 NULL——原始 MIME 未存，
  // 不回补（回源会破坏 message_id 幂等红线）；收件箱对空 body 回落 snippet。
  ensureColumn('mail_campaigns', 'followup_steps', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('mail_campaigns', 'followup_gap_days', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn('mail_campaigns', 'followup_subject', "TEXT DEFAULT ''");
  ensureColumn('mail_campaigns', 'followup_body', "TEXT DEFAULT ''");
  ensureColumn('mail_messages', 'body', 'TEXT');

  // ===== v79→v80 ERP 产品结构化 + 供应商价格台账（报价自动化地基）=====
  // 法兰/管件外贸报价链：规格（标准/等级/口径/材质/密封面）→ 单件重量 → 成本与运费。
  // 产品表从自由文本 spec 升级为结构化列；报价按件，销售价锚定供应商报价台账，
  // 价格梳理 = 追加新报价记录（带生效区间），不改历史，保证报价可追溯。
  ensureColumn('erp_products', 'std', "TEXT DEFAULT ''"); // 尺寸标准 ASME B16.5 / EN 1092-1 / GB/T 9119
  ensureColumn('erp_products', 'material', "TEXT DEFAULT ''"); // 材质 A105 / 316L / A234 WPB
  ensureColumn('erp_products', 'pressure_class', "TEXT DEFAULT ''"); // 压力等级 Class 150 / PN16
  ensureColumn('erp_products', 'size_spec', "TEXT DEFAULT ''"); // 公称口径 DN80 / 3"
  ensureColumn('erp_products', 'wall_sched', "TEXT DEFAULT ''"); // 壁厚系列 Sch40 / Std / XS
  ensureColumn('erp_products', 'facing', "TEXT DEFAULT ''"); // 密封面 RF / FF / RTJ
  ensureColumn('erp_products', 'net_weight_kg', 'REAL'); // 单件净重 kg（未知存 NULL，不用 0 冒充）
  ensureColumn('erp_products', 'gross_weight_kg', 'REAL'); // 单件毛重 kg（含包装）
  ensureColumn('erp_products', 'pack_volume_m3', 'REAL'); // 单件包装体积 m³
  ensureColumn('erp_products', 'packing', "TEXT DEFAULT ''"); // 包装方式 免熏蒸木箱/纸箱
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_supplier_prices (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      partner_id TEXT,                      -- 供应商（erp_partners.id，可空=未指定供应商）
      product_id TEXT,                      -- 产品（erp_products.id，可空=仅按规格挂价）
      sku TEXT,                             -- 供应商侧货号/规格标识
      spec_text TEXT,                       -- 规格摘要（如 WN DN80 CL150 RF A105）
      currency TEXT DEFAULT 'CNY',
      unit_price REAL NOT NULL DEFAULT 0,   -- 按件采购价
      valid_from TEXT,                      -- 生效日
      valid_until TEXT,                     -- 失效日（价格梳理时追加新记录而非改历史）
      source TEXT,                          -- 报价单号/来源
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_supplier_prices_owner
      ON erp_supplier_prices(owner_user_id, product_id);
    CREATE INDEX IF NOT EXISTS idx_erp_supplier_prices_partner
      ON erp_supplier_prices(partner_id);
  `);

  // ===== v80→v81 报价引擎（报价单 + 明细，销售价 = 供应商进价 × (1+加价率) 汇率折算）=====
  // 报价按件；重量/体积来自产品主数据，仅用于运费与装箱。转订单落在 erp_orders，
  // 与既有销售出库/发票链复用同一套单据。
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_quotations (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      quote_no TEXT NOT NULL,
      partner_id TEXT,                      -- 客户（erp_partners.id，可空=未指定）
      quote_date TEXT DEFAULT '',
      valid_until TEXT DEFAULT '',
      incoterm TEXT DEFAULT '',
      port_loading TEXT DEFAULT '',
      port_destination TEXT DEFAULT '',
      currency TEXT DEFAULT 'USD',
      exchange_rate REAL DEFAULT 7.2,       -- 1 报价币种 = N 人民币（进价折算基准，可手工改）
      markup_percent REAL DEFAULT 18,       -- 进价→售价加价率 %，与刘总定期梳理（2026-09-27 定为 18%）
      freight_amount REAL NOT NULL DEFAULT 0,
      payment_terms TEXT DEFAULT '',
      lead_time TEXT DEFAULT '',
      status TEXT DEFAULT '草稿',
      notes TEXT DEFAULT '',
      total_amount REAL NOT NULL DEFAULT 0, -- 明细合计 + 运费（报价币种）
      total_gross_weight_kg REAL NOT NULL DEFAULT 0,
      total_pack_volume_m3 REAL NOT NULL DEFAULT 0,
      converted_order_id TEXT,              -- 一键转销售订单后的 erp_orders.id
      tags TEXT DEFAULT '[]',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS erp_quotation_lines (
      id TEXT PRIMARY KEY,
      quotation_id TEXT NOT NULL,
      product_id TEXT,
      product_name TEXT NOT NULL DEFAULT '',
      spec_text TEXT DEFAULT '',            -- 规格快照（标准+等级+口径+材质+密封面）
      std TEXT DEFAULT '',
      material TEXT DEFAULT '',
      unit TEXT DEFAULT '件',
      qty REAL NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL DEFAULT 0,    -- 台账进价快照（cost_currency 计价）
      cost_currency TEXT DEFAULT 'CNY',
      unit_price REAL NOT NULL DEFAULT 0,   -- 售价（报价币种，可手工覆盖）
      line_gross_weight_kg REAL NOT NULL DEFAULT 0,
      line_pack_volume_m3 REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_erp_quotations_owner
      ON erp_quotations(owner_user_id);
    CREATE INDEX IF NOT EXISTS idx_erp_quotation_lines_quote
      ON erp_quotation_lines(quotation_id);
  `);

  // ===== v81→v82 外贸单 → ERP 订单桥接（单一履约事实源在 ERP 侧）=====
  // trade_sales_orders 推送到 ERP 后互相回写对方 id；单向桥（贸易单 → ERP 单），
  // ERP 侧的出库/发票/收款链以 erp_orders 为准，避免两套应收并行漂移。
  ensureColumn('erp_orders', 'source_trade_order_id', 'TEXT');
  ensureColumn('trade_sales_orders', 'erp_order_id', 'TEXT');
  // 【T10】Trade 域组织化：询盘公海标记（对齐 CRM PUBLIC_POOL_TAG='公海' 语义）
  ensureColumn('trade_inquiries', 'tags', "TEXT DEFAULT '[]'");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_erp_orders_source_trade
      ON erp_orders(source_trade_order_id);
    CREATE INDEX IF NOT EXISTS idx_trade_sales_orders_erp
      ON trade_sales_orders(erp_order_id);
  `);

  // v51 usage event ledger columns. These must be added before creating the
  // event/model uniqueness index because existing databases already have the
  // usage_records table.
  ensureColumn('usage_records', 'event_id', 'TEXT');
  ensureColumn(
    'usage_records',
    'provider_estimated_cost_usd',
    'REAL NOT NULL DEFAULT 0',
  );
  ensureColumn('usage_records', 'billed_cost_usd', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('usage_records', 'usage_date', 'TEXT');
  // v70 -> v71: distinguish an exact getUpdates replay from a different
  // inbound message whose provider timestamp falls in the same millisecond.
  // Unconditional ensureColumn also repairs production databases already
  // stamped v70 before this process starts.
  ensureColumn('wechat_context_tokens', 'source_message_id', 'TEXT');
  ensureColumn('wechat_context_tokens', 'source_sequence', 'INTEGER');
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_event_model
      ON usage_records(event_id, model) WHERE event_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_usage_date ON usage_records(usage_date);
    CREATE INDEX IF NOT EXISTS idx_usage_user_usage_date
      ON usage_records(user_id, usage_date);
  `);

  // Lightweight migrations for existing DBs
  ensureColumn('users', 'permissions', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
  // v85: 确认模式从「设备级」提升为「账号级偏好」。devices.confirm_mode 保留（运行时仍以设备
  // 为载体），写入账号偏好时同步写该用户名下所有设备，见 setUserConfirmMode()。
  // 全新库由 users 建表语句直接带该列。
  ensureColumn('users', 'confirm_mode', 'INTEGER NOT NULL DEFAULT 0');
  // v86: 数据范围（业务岗 self 隔离 / 职能岗 all 全览）。存量库一律回填 'self'，
  // 保持历史「按负责人隔离」的行为不变；采购等职能岗由管理端显式改 'all'。
  ensureColumn('users', 'data_scope', "TEXT NOT NULL DEFAULT 'self'");
  ensureColumn('users', 'disable_reason', 'TEXT');
  ensureColumn('users', 'notes', 'TEXT');
  ensureColumn('users', 'deleted_at', 'TEXT');
  ensureColumn('invite_codes', 'permission_template', 'TEXT');
  ensureColumn('invite_codes', 'permissions', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('users', 'avatar_emoji', 'TEXT');
  ensureColumn('users', 'avatar_color', 'TEXT');
  ensureColumn(
    'registered_groups',
    'execution_mode',
    "TEXT DEFAULT 'container'",
  );
  ensureColumn('registered_groups', 'custom_cwd', 'TEXT');
  ensureColumn('registered_groups', 'init_source_path', 'TEXT');
  ensureColumn('registered_groups', 'init_git_url', 'TEXT');
  ensureColumn('messages', 'attachments', 'TEXT');
  ensureColumn('messages', 'source_jid', 'TEXT');
  // v74 -> v75: 待办派发留痕——owner_user_id 是执行人（待办落在谁的列表），
  // created_by 记录创建/派发人，派活人据此看到「派出去的活」的完成情况。
  ensureColumn('biz_todos', 'created_by', 'TEXT');
  // v73 -> v74: provider timestamps and random provider IDs are display and
  // idempotency fields, not a safe durable consumption order.
  ensureMessageIngestSequenceSchema(
    rawSchemaVersionBeforeInit === null ||
      Number(rawSchemaVersionBeforeInit) < 74,
  );
  ensureColumn('registered_groups', 'created_by', 'TEXT');
  ensureColumn('registered_groups', 'is_home', 'INTEGER DEFAULT 0');
  // v56 -> v57: cache provider chat avatars so binding lists do not need an
  // N+1 provider lookup on every open. Provider sync refreshes this URL.
  ensureColumn('registered_groups', 'avatar_url', 'TEXT');
  ensureColumn('users', 'avatar_url', 'TEXT');
  ensureColumn('users', 'ai_name', 'TEXT');
  ensureColumn('users', 'ai_avatar_emoji', 'TEXT');
  ensureColumn('users', 'ai_avatar_color', 'TEXT');
  ensureColumn('users', 'ai_avatar_url', 'TEXT');
  ensureColumn(
    'users',
    'default_require_mention',
    'INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn('scheduled_tasks', 'created_by', 'TEXT');
  ensureColumn('scheduled_tasks', 'execution_type', "TEXT DEFAULT 'agent'");
  ensureColumn('scheduled_tasks', 'script_command', 'TEXT');
  ensureColumn('scheduled_tasks', 'notify_channels', 'TEXT');
  ensureColumn('scheduled_tasks', 'execution_mode', 'TEXT');
  ensureColumn('scheduled_tasks', 'workspace_jid', 'TEXT');
  ensureColumn('scheduled_tasks', 'workspace_folder', 'TEXT');
  ensureColumn('scheduled_tasks', 'running_until', 'TEXT');
  ensureColumn('scheduled_tasks', 'runner_id', 'TEXT');
  ensureColumn('scheduled_tasks', 'revision', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('scheduled_tasks', 'updated_at', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('scheduled_tasks', 'deleted_at', 'TEXT');
  // v62 -> v63: a task stored only the workspace-level `chat_jid`, so execution
  // had to re-derive its target and fell back to "any group in this folder,
  // preferring web:". Capture the concrete delivery route instead — HappyClaw's
  // JID already encodes provider, external chat, channel account and Feishu
  // thread/root, so one column carries the whole binding. Existing rows are
  // backfilled from `chat_jid`, which is exactly the route they used before.
  ensureColumn('scheduled_tasks', 'delivery_route_jid', 'TEXT');
  db.prepare(
    `UPDATE scheduled_tasks
     SET delivery_route_jid = chat_jid
     WHERE delivery_route_jid IS NULL AND chat_jid IS NOT NULL`,
  ).run();
  ensureColumn('task_runs', 'notification_summary', 'TEXT');
  ensureColumn('task_runs', 'notification_payload', 'TEXT');
  ensureColumn(
    'task_runs',
    'notification_attempt',
    'INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn('task_runs', 'notification_available_at', 'TEXT');
  ensureColumn('task_runs', 'notification_lease_owner', 'TEXT');
  ensureColumn(
    'task_runs',
    'notification_lease_token',
    'INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn('task_runs', 'notification_lease_expires_at', 'TEXT');
  ensureColumn('task_runs', 'notification_lease_payload', 'TEXT');
  ensureColumn(
    'task_runs',
    'notification_generation',
    'INTEGER NOT NULL DEFAULT 0',
  );
  // Old rows predate updated_at; created_at is the least-surprising baseline.
  db.prepare(
    "UPDATE scheduled_tasks SET updated_at = created_at WHERE updated_at = '' OR updated_at IS NULL",
  ).run();
  ensureColumn('registered_groups', 'selected_skills', 'TEXT');
  ensureColumn('sessions', 'agent_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('agents', 'kind', "TEXT NOT NULL DEFAULT 'task'");
  ensureColumn('registered_groups', 'target_agent_id', 'TEXT');
  ensureColumn('registered_groups', 'target_main_jid', 'TEXT');
  ensureColumn(
    'registered_groups',
    'reply_policy',
    "TEXT DEFAULT 'source_only'",
  );
  ensureColumn('registered_groups', 'require_mention', 'INTEGER DEFAULT 0');
  ensureColumn('registered_groups', 'mcp_mode', "TEXT DEFAULT 'inherit'");
  ensureColumn('registered_groups', 'selected_mcps', 'TEXT');
  ensureColumn('registered_groups', 'activation_mode', "TEXT DEFAULT 'auto'");
  ensureColumn(
    'registered_groups',
    'audience_mode',
    "TEXT NOT NULL DEFAULT 'everyone'",
  );
  ensureColumn('registered_groups', 'owner_im_id', 'TEXT');
  ensureColumn('registered_groups', 'owner_claim_source', 'TEXT');
  // Existing owner anchors predate provenance and may include credentials that
  // were transferred between HappyClaw users. Keep them usable for legacy
  // owner-only commands, but never let an ordinary DM silently turn them into
  // Agent Builder trust; the user must re-pair or configure the owner in Web.
  db.prepare(
    `UPDATE registered_groups
     SET owner_claim_source = 'explicit'
     WHERE owner_im_id IS NOT NULL AND owner_im_id <> ''
       AND (owner_claim_source IS NULL OR owner_claim_source = '')`,
  ).run();
  ensureColumn(
    'registered_groups',
    'conversation_source',
    "TEXT DEFAULT 'manual'",
  );
  ensureColumn(
    'registered_groups',
    'conversation_nav_mode',
    "TEXT DEFAULT 'horizontal'",
  );
  ensureColumn(
    'registered_groups',
    'binding_mode',
    "TEXT DEFAULT 'single_context'",
  );
  ensureColumn(
    'registered_groups',
    'native_context_type',
    "TEXT DEFAULT 'none'",
  );
  ensureColumn('registered_groups', 'feishu_chat_mode', 'TEXT');
  ensureColumn('registered_groups', 'feishu_group_message_type', 'TEXT');
  ensureColumn('registered_groups', 'sender_allowlist', 'TEXT');
  ensureColumn(
    'channel_mounts',
    'audience_mode',
    "TEXT NOT NULL DEFAULT 'everyone'",
  );
  ensureColumn(
    'agent_channel_mounts',
    'audience_mode',
    "TEXT NOT NULL DEFAULT 'everyone'",
  );
  // v57 -> v58: split Feishu's composite owner_mentioned setting into two
  // orthogonal policies. Other providers keep their legacy mode until their
  // connector implements the same audience gate. This is a one-time semantic
  // migration: replaying it on every startup would overwrite a later explicit
  // user choice of audience_mode='everyone' whenever the durable owner anchor
  // (sender_allowlist) is still present.
  const audiencePolicySchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (audiencePolicySchemaVersion < 58) {
    db.exec(`
      UPDATE registered_groups
      SET activation_mode = 'when_mentioned', audience_mode = 'owner_only', require_mention = 1
      WHERE jid LIKE 'feishu:%' AND activation_mode = 'owner_mentioned';
      UPDATE registered_groups
      SET audience_mode = 'owner_only'
      WHERE jid LIKE 'feishu:%' AND sender_allowlist IS NOT NULL;
      UPDATE channel_mounts
      SET activation_mode = 'when_mentioned', audience_mode = 'owner_only'
      WHERE channel_type = 'feishu' AND activation_mode = 'owner_mentioned';
      UPDATE agent_channel_mounts
      SET activation_mode = 'when_mentioned', audience_mode = 'owner_only'
      WHERE channel_type = 'feishu' AND activation_mode = 'owner_mentioned';
    `);
  }
  // v58 -> v59: persist a sanitized, message-level channel context. Existing
  // rows intentionally remain NULL and continue to decode as context-less.
  ensureColumn('messages', 'token_usage', 'TEXT');
  ensureColumn('messages', 'channel_context', 'TEXT');
  ensureColumn('messages', 'turn_id', 'TEXT');
  ensureColumn('messages', 'session_id', 'TEXT');
  ensureColumn('messages', 'sdk_message_uuid', 'TEXT');
  ensureColumn('messages', 'source_kind', 'TEXT');
  ensureColumn('messages', 'finalization_reason', 'TEXT');
  ensureColumn('messages', 'task_id', 'TEXT');
  ensureColumn('messages', 'delivery_mode', 'TEXT');
  ensureColumn('messages', 'delivery_status', 'TEXT');
  ensureColumn('messages', 'delivery_run_id', 'TEXT');
  ensureColumn('messages', 'delivery_priority', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('messages', 'delivery_updated_at', 'TEXT');
  // v72 -> v73: fence legacy workspace transcript rows that mixed private and
  // group messages without trusting provider-controlled timestamps. Existing
  // rows can be disabled for model recovery while future rows default to safe.
  ensureColumn(
    'messages',
    'history_recovery_allowed',
    'INTEGER NOT NULL DEFAULT 1',
  );
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_follow_up_queue
      ON messages(chat_jid, delivery_status, delivery_priority, timestamp, id);
    CREATE INDEX IF NOT EXISTS idx_messages_history_recovery
      ON messages(chat_jid, history_recovery_allowed, timestamp);
  `);
  // A process may have crashed after reserving a queued message for a card
  // action but before injecting it. Reservations are process-local, so make
  // those rows claimable again on startup.
  db.prepare(
    `UPDATE messages
     SET delivery_status = 'queued', delivery_updated_at = ?
     WHERE delivery_status = 'promoting'`,
  ).run(new Date().toISOString());
  ensureColumn('agents', 'source_kind', 'TEXT');
  ensureColumn('agents', 'thread_id', 'TEXT');
  ensureColumn('agents', 'root_message_id', 'TEXT');
  ensureColumn('agents', 'title_source', 'TEXT');
  ensureColumn('agents', 'last_active_at', 'TEXT');

  // Add index on target_agent_id for fast lookup of IM bindings
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_rg_target_agent ON registered_groups(target_agent_id)',
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_rg_target_main ON registered_groups(target_main_jid)',
  );

  // Migration: remove UNIQUE constraint from registered_groups.folder
  // Multiple groups (web:main + feishu chats) share folder='main' by design.
  // The old UNIQUE constraint caused INSERT OR REPLACE to silently delete
  // the conflicting row, making web:main and feishu groups mutually exclusive.
  const hasUniqueFolder =
    (
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM sqlite_master
         WHERE type='index' AND tbl_name='registered_groups'
         AND name='sqlite_autoindex_registered_groups_2'`,
        )
        .get() as { cnt: number }
    ).cnt > 0;
  if (hasUniqueFolder) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE registered_groups_new (
          jid TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          folder TEXT NOT NULL,
          added_at TEXT NOT NULL,
          avatar_url TEXT,
          container_config TEXT,
          execution_mode TEXT DEFAULT 'container',
          custom_cwd TEXT,
          init_source_path TEXT,
          init_git_url TEXT,
          created_by TEXT,
          owner_claim_source TEXT,
          is_home INTEGER DEFAULT 0
        );
        INSERT INTO registered_groups_new SELECT jid, name, folder, added_at, avatar_url, container_config, execution_mode, custom_cwd, NULL, NULL, NULL, NULL, 0 FROM registered_groups;
        DROP TABLE registered_groups;
        ALTER TABLE registered_groups_new RENAME TO registered_groups;
      `);
    })();
  }

  // v19→v20 migration: add token_usage column to messages
  ensureColumn('messages', 'token_usage', 'TEXT');
  assertSchema('messages', [
    'id',
    'chat_jid',
    'source_jid',
    'sender',
    'sender_name',
    'content',
    'timestamp',
    'is_from_me',
    'attachments',
    'token_usage',
    'channel_context',
  ]);
  assertSchema('scheduled_tasks', [
    'id',
    'group_folder',
    'chat_jid',
    'prompt',
    'schedule_type',
    'schedule_value',
    'context_mode',
    'next_run',
    'last_run',
    'last_result',
    'status',
    'created_at',
    'created_by',
    'revision',
    'updated_at',
    'deleted_at',
  ]);
  assertSchema(
    'registered_groups',
    [
      'jid',
      'name',
      'folder',
      'added_at',
      'avatar_url',
      'container_config',
      'execution_mode',
      'custom_cwd',
      'init_source_path',
      'init_git_url',
      'created_by',
      'is_home',
      'selected_skills',
      'target_agent_id',
      'target_main_jid',
      'reply_policy',
    ],
    ['trigger_pattern', 'requires_trigger'],
  );

  assertSchema('users', [
    'id',
    'username',
    'password_hash',
    'display_name',
    'role',
    'status',
    'permissions',
    'must_change_password',
    'disable_reason',
    'notes',
    'avatar_emoji',
    'avatar_color',
    'avatar_url',
    'ai_name',
    'ai_avatar_emoji',
    'ai_avatar_color',
    'ai_avatar_url',
    'default_require_mention',
    'created_at',
    'updated_at',
    'last_login_at',
    'deleted_at',
  ]);
  assertSchema('user_sessions', [
    'id',
    'user_id',
    'ip_address',
    'user_agent',
    'created_at',
    'expires_at',
    'last_active_at',
  ]);
  assertSchema('invite_codes', [
    'code',
    'created_by',
    'role',
    'permission_template',
    'permissions',
    'max_uses',
    'used_count',
    'expires_at',
    'created_at',
  ]);
  assertSchema('auth_audit_log', [
    'id',
    'event_type',
    'username',
    'actor_username',
    'ip_address',
    'user_agent',
    'details',
    'created_at',
  ]);

  // Store schema version after all migrations complete
  // Migrate existing web groups: assign to first admin
  db.exec(`
    UPDATE registered_groups SET created_by = (
      SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY created_at ASC LIMIT 1
    ) WHERE jid LIKE 'web:%' AND folder != 'main' AND created_by IS NULL
  `);

  // Backfill owner for legacy web:main if missing.
  db.exec(`
    UPDATE registered_groups SET created_by = (
      SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY created_at ASC LIMIT 1
    ) WHERE jid = 'web:main' AND created_by IS NULL
  `);

  // Backfill created_by for feishu/telegram groups by matching sibling groups in the same folder.
  // Only backfill when the folder has exactly one distinct owner; otherwise
  // keep NULL to avoid misrouting ambiguous legacy data.
  db.exec(`
    UPDATE registered_groups
    SET created_by = (
      SELECT MIN(rg2.created_by)
      FROM registered_groups rg2
      WHERE rg2.folder = registered_groups.folder
        AND rg2.created_by IS NOT NULL
    )
    WHERE (jid LIKE 'feishu:%' OR jid LIKE 'telegram:%')
      AND created_by IS NULL
      AND (
        SELECT COUNT(DISTINCT rg3.created_by)
        FROM registered_groups rg3
        WHERE rg3.folder = registered_groups.folder
          AND rg3.created_by IS NOT NULL
      ) = 1
  `);

  // v13 migration: mark existing web:main group as is_home=1
  db.exec(`
    UPDATE registered_groups SET is_home = 1
    WHERE jid = 'web:main' AND folder = 'main' AND is_home = 0
  `);

  // v16→v17 migration: rebuild sessions table with composite primary key
  // Old PK was (group_folder), which cannot store multiple agent sessions per folder.
  // New PK is (group_folder, COALESCE(agent_id, '')) to support per-agent sessions.
  const curVer = getRouterStateInternal('schema_version');
  if (curVer && parseInt(curVer, 10) < 17) {
    db.transaction(() => {
      // Check if the old table has single-column PK by inspecting table_info
      const pkCols = (
        db.prepare("PRAGMA table_info('sessions')").all() as Array<{
          name: string;
          pk: number;
        }>
      ).filter((c) => c.pk > 0);
      // Old schema: single PK column 'group_folder'. New schema: composite PK needs rebuild.
      if (pkCols.length === 1 && pkCols[0].name === 'group_folder') {
        db.exec(`
          CREATE TABLE sessions_new (
            group_folder TEXT NOT NULL,
            session_id TEXT NOT NULL,
            agent_id TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (group_folder, agent_id)
          );
          INSERT OR IGNORE INTO sessions_new (group_folder, session_id, agent_id)
            SELECT group_folder, session_id, COALESCE(agent_id, '') FROM sessions;
          DROP TABLE sessions;
          ALTER TABLE sessions_new RENAME TO sessions;
        `);
      }
    })();
  }

  // v22: Fix target_main_jid that used folder-based JID (web:${folder})
  // instead of actual registered group JID (web:${uuid}).
  // Only affects non-home workspaces where folder != uuid.
  if (curVer && parseInt(curVer, 10) < 22) {
    const rows = db
      .prepare(
        "SELECT jid, target_main_jid FROM registered_groups WHERE target_main_jid IS NOT NULL AND target_main_jid != ''",
      )
      .all() as Array<{ jid: string; target_main_jid: string }>;
    for (const row of rows) {
      const targetJid = row.target_main_jid;
      // Check if target_main_jid is a real registered group JID
      const exists = db
        .prepare('SELECT 1 FROM registered_groups WHERE jid = ?')
        .get(targetJid);
      if (exists) continue;
      // Not a valid JID — try to resolve via folder
      if (!targetJid.startsWith('web:')) continue;
      const folder = targetJid.slice(4);
      const candidates = db
        .prepare(
          "SELECT jid FROM registered_groups WHERE folder = ? AND jid LIKE 'web:%'",
        )
        .all(folder) as Array<{ jid: string }>;
      if (candidates.length === 1) {
        db.prepare(
          'UPDATE registered_groups SET target_main_jid = ? WHERE jid = ?',
        ).run(candidates[0].jid, row.jid);
      }
    }
  }

  // v23→v24 migration: billing system initialization
  ensureColumn('users', 'subscription_plan_id', 'TEXT');
  const v24Ver = getRouterStateInternal('schema_version');
  if (!v24Ver || parseInt(v24Ver, 10) < 24) {
    db.transaction(() => {
      // Ensure a default free plan exists
      const existingDefault = db
        .prepare('SELECT id FROM billing_plans WHERE is_default = 1')
        .get();
      if (!existingDefault) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT OR IGNORE INTO billing_plans (id, name, description, tier, monthly_cost_usd, allow_overage, features, is_default, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run('free', '免费版', '基础免费套餐', 0, 0, 0, '[]', 1, 1, now, now);
      }

      // Initialize balances for all existing users
      const users = db
        .prepare("SELECT id FROM users WHERE status != 'deleted'")
        .all() as Array<{ id: string }>;
      const now = new Date().toISOString();
      for (const u of users) {
        db.prepare(
          'INSERT OR IGNORE INTO user_balances (user_id, balance_usd, total_deposited_usd, total_consumed_usd, updated_at) VALUES (?, 0, 0, 0, ?)',
        ).run(u.id, now);
      }

      // Create active subscriptions for existing users → free plan
      const freePlan = db
        .prepare('SELECT id FROM billing_plans WHERE is_default = 1')
        .get() as { id: string } | undefined;
      if (freePlan) {
        for (const u of users) {
          const existing = db
            .prepare(
              "SELECT id FROM user_subscriptions WHERE user_id = ? AND status = 'active'",
            )
            .get(u.id);
          if (!existing) {
            const subId = `sub_${u.id}_${Date.now()}`;
            db.prepare(
              `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, created_at)
               VALUES (?, ?, ?, 'active', ?, ?)`,
            ).run(subId, u.id, freePlan.id, now, now);
          }
        }
      }
    })();
  }

  // v24→v25 migration: billing system enhancement (daily/weekly quotas, rate_multiplier, trial)
  ensureColumn('billing_plans', 'daily_cost_quota', 'REAL');
  ensureColumn('billing_plans', 'weekly_cost_quota', 'REAL');
  ensureColumn('billing_plans', 'daily_token_quota', 'INTEGER');
  ensureColumn('billing_plans', 'weekly_token_quota', 'INTEGER');
  ensureColumn('billing_plans', 'rate_multiplier', 'REAL NOT NULL DEFAULT 1.0');
  ensureColumn('billing_plans', 'trial_days', 'INTEGER');
  ensureColumn('billing_plans', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('billing_plans', 'display_price', 'TEXT');
  ensureColumn('billing_plans', 'highlight', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('user_subscriptions', 'trial_ends_at', 'TEXT');
  ensureColumn('user_subscriptions', 'notes', 'TEXT');
  ensureColumn('redeem_codes', 'batch_id', 'TEXT');

  // v25→v26 migration: cost_usd on messages + idempotency key for balance transactions
  ensureColumn('messages', 'cost_usd', 'REAL');

  // idempotency key for balance transactions
  ensureColumn('balance_transactions', 'idempotency_key', 'TEXT');
  ensureColumn(
    'balance_transactions',
    'source',
    "TEXT NOT NULL DEFAULT 'system_adjustment'",
  );
  ensureColumn(
    'balance_transactions',
    'operator_type',
    "TEXT NOT NULL DEFAULT 'system'",
  );
  ensureColumn('balance_transactions', 'notes', 'TEXT');
  // Create unique index only if it doesn't exist
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_bal_tx_idempotency ON balance_transactions(idempotency_key) WHERE idempotency_key IS NOT NULL`,
  );

  // v26→v27 migration: wallet-first commercialization baseline
  const v27Ver = getRouterStateInternal('schema_version');
  if (!v27Ver || parseInt(v27Ver, 10) < 27) {
    db.transaction(() => {
      const now = new Date().toISOString();
      const users = db
        .prepare(
          "SELECT id, role FROM users WHERE status != 'deleted' AND role != 'admin'",
        )
        .all() as Array<{ id: string; role: UserRole }>;
      for (const user of users) {
        db.prepare(
          `INSERT OR IGNORE INTO user_balances (
            user_id, balance_usd, total_deposited_usd, total_consumed_usd, updated_at
          ) VALUES (?, 0, 0, 0, ?)`,
        ).run(user.id, now);
        db.prepare(
          `UPDATE user_balances
           SET balance_usd = 0, total_deposited_usd = 0, total_consumed_usd = 0, updated_at = ?
           WHERE user_id = ?`,
        ).run(now, user.id);

        const hasOpening = db
          .prepare(
            "SELECT 1 FROM balance_transactions WHERE user_id = ? AND source = 'migration_opening' LIMIT 1",
          )
          .get(user.id);
        if (!hasOpening) {
          db.prepare(
            `INSERT INTO balance_transactions (
              user_id, type, amount_usd, balance_after, description, reference_type,
              reference_id, actor_id, source, operator_type, notes, idempotency_key, created_at
            ) VALUES (?, 'adjustment', 0, 0, ?, NULL, NULL, NULL, 'migration_opening', 'system', ?, NULL, ?)`,
          ).run(
            user.id,
            '商业化计费上线初始化',
            '上线迁移：普通用户默认余额归零，需充值后使用',
            now,
          );
        }
      }
    })();
  }

  // v27→v28: Token usage tables + history migration
  const v28Check = getRouterStateInternal('schema_version');
  if (!v28Check || parseInt(v28Check, 10) < 28) {
    db.transaction(() => {
      // Count messages with token_usage for logging
      const countBefore = (
        db
          .prepare(
            "SELECT COUNT(*) as cnt FROM messages WHERE token_usage IS NOT NULL AND json_extract(token_usage, '$.modelUsage') IS NOT NULL",
          )
          .get() as { cnt: number }
      ).cnt;

      // Migrate from messages.token_usage modelUsage into usage_records
      db.exec(`
        INSERT OR IGNORE INTO usage_records (id, user_id, group_folder, message_id, model,
          input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
          cost_usd, duration_ms, num_turns, source, created_at)
        SELECT
          lower(hex(randomblob(16))),
          COALESCE(rg.created_by, 'system'),
          COALESCE(rg.folder, m.chat_jid),
          m.id,
          COALESCE(jme.key, 'unknown'),
          COALESCE(json_extract(jme.value, '$.inputTokens'), 0),
          COALESCE(json_extract(jme.value, '$.outputTokens'), 0),
          COALESCE(json_extract(jme.value, '$.cacheReadInputTokens'), 0),
          COALESCE(json_extract(jme.value, '$.cacheCreationInputTokens'), 0),
          COALESCE(json_extract(jme.value, '$.costUSD'), 0),
          COALESCE(json_extract(m.token_usage, '$.durationMs'), 0),
          COALESCE(json_extract(m.token_usage, '$.numTurns'), 0),
          'agent',
          m.timestamp
        FROM messages m
          JOIN json_each(json_extract(m.token_usage, '$.modelUsage')) jme
          LEFT JOIN registered_groups rg ON rg.jid = m.chat_jid
        WHERE m.token_usage IS NOT NULL
          AND json_extract(m.token_usage, '$.modelUsage') IS NOT NULL
      `);

      // Migrate messages without modelUsage (legacy) using root-level fields
      db.exec(`
        INSERT OR IGNORE INTO usage_records (id, user_id, group_folder, message_id, model,
          input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
          cost_usd, duration_ms, num_turns, source, created_at)
        SELECT
          lower(hex(randomblob(16))),
          COALESCE(rg.created_by, 'system'),
          COALESCE(rg.folder, m.chat_jid),
          m.id,
          'legacy-unknown',
          COALESCE(json_extract(m.token_usage, '$.inputTokens'), 0),
          COALESCE(json_extract(m.token_usage, '$.outputTokens'), 0),
          COALESCE(json_extract(m.token_usage, '$.cacheReadInputTokens'), 0),
          COALESCE(json_extract(m.token_usage, '$.cacheCreationInputTokens'), 0),
          COALESCE(json_extract(m.token_usage, '$.costUSD'), 0),
          COALESCE(json_extract(m.token_usage, '$.durationMs'), 0),
          COALESCE(json_extract(m.token_usage, '$.numTurns'), 0),
          'agent',
          m.timestamp
        FROM messages m
          LEFT JOIN registered_groups rg ON rg.jid = m.chat_jid
        WHERE m.token_usage IS NOT NULL
          AND (json_extract(m.token_usage, '$.modelUsage') IS NULL
               OR json_type(json_extract(m.token_usage, '$.modelUsage')) != 'object')
      `);

      // Build daily summary from usage_records
      db.exec(`
        INSERT OR REPLACE INTO usage_daily_summary (user_id, model, date,
          total_input_tokens, total_output_tokens,
          total_cache_read_tokens, total_cache_creation_tokens,
          total_cost_usd, request_count, updated_at)
        SELECT
          user_id, model, date(created_at, 'localtime'),
          SUM(input_tokens), SUM(output_tokens),
          SUM(cache_read_input_tokens), SUM(cache_creation_input_tokens),
          SUM(cost_usd), COUNT(*), datetime('now')
        FROM usage_records
        GROUP BY user_id, model, date(created_at, 'localtime')
      `);

      const countAfter = (
        db.prepare('SELECT COUNT(*) as cnt FROM usage_records').get() as {
          cnt: number;
        }
      ).cnt;
      logger.info(
        { countBefore, countAfter },
        'Token usage migration v27→v28 completed',
      );
    })();
  }

  // v29 → v30: Add last_im_jid to agents table (#225)
  if (
    !db
      .prepare("PRAGMA table_info('agents')")
      .all()
      .some((c: any) => c.name === 'last_im_jid')
  ) {
    db.exec('ALTER TABLE agents ADD COLUMN last_im_jid TEXT');
  }

  // v31 → v32: Add spawned_from_jid to agents table (spawn parallel tasks)
  if (
    !db
      .prepare("PRAGMA table_info('agents')")
      .all()
      .some((c: any) => c.name === 'spawned_from_jid')
  ) {
    db.exec('ALTER TABLE agents ADD COLUMN spawned_from_jid TEXT');
  }

  // v36 → v37: Add provider_id to sessions table for sticky provider binding.
  // Prevents "Invalid signature in thinking block" errors when a Claude session
  // resumed across container restarts gets routed to a different OAuth account.
  if (
    !db
      .prepare("PRAGMA table_info('sessions')")
      .all()
      .some((c: any) => c.name === 'provider_id')
  ) {
    db.exec('ALTER TABLE sessions ADD COLUMN provider_id TEXT');
  }

  // v60 → v61: Add confirm_mode to devices — 本机确认三档：
  // 0=严格确认(每次弹窗) / 1=按需确认(同类型 5 分钟免弹) / 2=完全放开(不弹窗)。
  // shell 仍独立由 shell_enabled 门禁，不受该档位影响。
  ensureColumn('devices', 'confirm_mode', 'INTEGER NOT NULL DEFAULT 0');

  // v39 → v40: Track the top-level AgentProfile identity used by each Claude
  // session. When a profile prompt changes, callers can detect the hash mismatch
  // and start a fresh SDK session without losing HappyClaw message history.
  ensureColumn('sessions', 'agent_profile_id', 'TEXT');
  ensureColumn('sessions', 'identity_hash', 'TEXT');
  ensureColumn('sessions', 'agent_profile_version', 'INTEGER');

  // v40 → v41: Allow each AgentProfile to opt out of the Claude Code
  // built-in system prompt preset and use only HappyClaw/Agent prompts.
  ensureColumn(
    'agent_profiles',
    'include_claude_preset',
    'INTEGER NOT NULL DEFAULT 1',
  );

  // v43 → v44: AgentProfile runtime policy moves provider/tool/skill/MCP
  // intent from workspace-level compatibility fields into the top-level Agent.
  ensureColumn(
    'agent_profiles',
    'runtime_policy',
    "TEXT NOT NULL DEFAULT '{}'",
  );
  // v46 → v47: profile-level avatar overrides. Null means inherit the
  // globally configured main HappyClaw avatar.
  ensureColumn('agent_profiles', 'avatar_emoji', 'TEXT');
  ensureColumn('agent_profiles', 'avatar_color', 'TEXT');
  ensureColumn('agent_profiles', 'avatar_url', 'TEXT');
  // v67 -> v68: a top-level Agent can pin one complete model/Provider
  // configuration. Null deliberately means "follow the system default".
  ensureColumn('agent_profiles', 'model_config_id', 'TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_profiles_model_config
      ON agent_profiles(model_config_id)
      WHERE model_config_id IS NOT NULL;
  `);
  // v68 -> v69: make reasoning effort an explicit Agent runtime policy. The
  // inherited default preserves every existing Provider/SDK behavior, so this
  // migration normalizes JSON only and deliberately does not bump Agent
  // identity/version metadata.
  if (
    rawSchemaVersionBeforeInit !== null &&
    Number(rawSchemaVersionBeforeInit) < 69
  ) {
    migrateAgentProfileEffortPolicy();
  }

  // v47 → v48: split the legacy all-in-one Agent prompt into the four
  // IDENTITY / SOUL / AGENTS / TOOLS sections. The legacy prompt represented
  // general operating instructions, so migrate it losslessly into AGENTS.
  const promptSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  ensureColumn('agent_profiles', 'soul_prompt', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('agent_profiles', 'agents_prompt', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('agent_profiles', 'tools_prompt', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(
    'agent_profiles',
    'prompt_mode',
    "TEXT NOT NULL DEFAULT 'append'",
  );
  ensureColumn(
    'agent_builder_drafts',
    'confirmation_phrase',
    "TEXT NOT NULL DEFAULT ''",
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_profile_prompt_versions (
      id TEXT PRIMARY KEY,
      agent_profile_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      identity_prompt TEXT NOT NULL DEFAULT '',
      soul_prompt TEXT NOT NULL DEFAULT '',
      agents_prompt TEXT NOT NULL DEFAULT '',
      tools_prompt TEXT NOT NULL DEFAULT '',
      prompt_mode TEXT NOT NULL DEFAULT 'append',
      identity_hash TEXT NOT NULL,
      change_source TEXT NOT NULL DEFAULT 'update',
      restored_from_version INTEGER,
      created_at TEXT NOT NULL,
      UNIQUE(agent_profile_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_profile_prompt_versions_profile
      ON agent_profile_prompt_versions(agent_profile_id, version DESC);
  `);
  if (promptSchemaVersion < 48) {
    const legacyRows = db
      .prepare('SELECT * FROM agent_profiles')
      .all() as Array<Record<string, unknown>>;
    db.transaction(() => {
      for (const row of legacyRows) {
        const legacyPrompt = String(row.identity_prompt ?? '');
        const includePreset = Number(row.include_claude_preset ?? 1) === 1;
        const prompts = normalizeAgentProfilePrompts({
          identity_prompt: '',
          soul_prompt: String(row.soul_prompt ?? ''),
          agents_prompt: String(row.agents_prompt ?? '') || legacyPrompt,
          tools_prompt: String(row.tools_prompt ?? ''),
          prompt_mode: promptModeFromLegacyPreset(includePreset),
        });
        const runtimePolicy = parseAgentProfileRuntimePolicy(
          row.runtime_policy,
        );
        const identityHash = computeAgentProfileIdentityHash(
          prompts,
          runtimePolicy,
          String(row.name ?? ''),
        );
        db.prepare(
          `UPDATE agent_profiles
           SET identity_prompt = ?, soul_prompt = ?, agents_prompt = ?, tools_prompt = ?,
               prompt_mode = ?, include_claude_preset = ?, identity_hash = ?
           WHERE id = ?`,
        ).run(
          prompts.identity_prompt,
          prompts.soul_prompt,
          prompts.agents_prompt,
          prompts.tools_prompt,
          prompts.prompt_mode,
          includeClaudePresetForMode(prompts.prompt_mode) ? 1 : 0,
          identityHash,
          String(row.id),
        );
        insertAgentProfilePromptVersionSnapshot({
          profileId: String(row.id),
          version: Number(row.version ?? 1),
          name: String(row.name ?? ''),
          prompts,
          identityHash,
          changeSource: 'migration',
          createdAt: String(
            row.updated_at ?? row.created_at ?? new Date().toISOString(),
          ),
        });
      }
    })();
  }

  // v48 → v49: first-class channel accounts. Credentials are stored outside
  // SQLite behind secret_ref; routing projections retain the account ID so
  // two bots in the same external chat cannot share a JID/mount accidentally.
  ensureColumn('registered_groups', 'channel_account_id', 'TEXT');
  ensureColumn('channel_mounts', 'channel_account_id', 'TEXT');
  ensureColumn('agent_channel_mounts', 'channel_account_id', 'TEXT');
  ensureColumn(
    'channel_accounts',
    'is_legacy_default',
    'INTEGER NOT NULL DEFAULT 0',
  );
  // v49 → v50: model authorization separately from the live transport.
  // QR protocols may have a socket running while still waiting for a scan;
  // that must never be published as a connected account.
  ensureColumn(
    'channel_accounts',
    'auth_mode',
    "TEXT NOT NULL DEFAULT 'credentials'",
  );
  ensureColumn(
    'channel_accounts',
    'auth_status',
    "TEXT NOT NULL DEFAULT 'draft'",
  );
  ensureColumn(
    'channel_accounts',
    'transport_status',
    "TEXT NOT NULL DEFAULT 'disconnected'",
  );
  db.exec(`
    UPDATE channel_accounts SET auth_mode = CASE
      WHEN provider IN ('wechat', 'whatsapp') THEN 'qr_session'
      WHEN provider IN ('telegram', 'discord') THEN 'bot_token'
      ELSE 'credentials'
    END
    WHERE auth_mode IS NULL OR auth_mode = '' OR auth_mode = 'credentials';
    UPDATE channel_accounts SET auth_status = CASE
      WHEN status = 'connected' THEN 'authorized'
      WHEN status = 'error' THEN 'error'
      ELSE auth_status
    END;
    UPDATE channel_accounts SET transport_status = status
      WHERE transport_status = 'disconnected' AND status != 'disconnected';
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_rg_channel_account
      ON registered_groups(channel_account_id);
    CREATE INDEX IF NOT EXISTS idx_channel_mounts_account
      ON channel_mounts(channel_account_id);
    CREATE INDEX IF NOT EXISTS idx_agent_channel_mounts_account
      ON agent_channel_mounts(channel_account_id);
  `);

  // v44 → v45: make the SDK resume-state projection explicit. The former
  // `workspace_sessions` name looked like a product conversation model even
  // though it only mirrored `sessions` provider/SDK metadata.
  if (tableExists('workspace_sessions')) {
    db.transaction(() => {
      db.exec(`
        INSERT OR REPLACE INTO workspace_runtime_sessions (
          group_folder, runtime_agent_id, workspace_jid, sdk_session_id,
          provider_id, agent_profile_id, agent_profile_version, identity_hash,
          created_at, updated_at
        )
        SELECT group_folder, session_agent_id, workspace_jid, claude_session_id,
          provider_id, agent_profile_id, agent_profile_version, identity_hash,
          created_at, updated_at
        FROM workspace_sessions
      `);
      db.exec('DROP TABLE workspace_sessions');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_workspace_runtime_sessions_workspace
          ON workspace_runtime_sessions(workspace_jid);
        CREATE INDEX IF NOT EXISTS idx_workspace_runtime_sessions_profile
          ON workspace_runtime_sessions(agent_profile_id);
      `);
    })();
  }

  // v37 → v38: Added users.default_require_mention column (per-user default
  // for require_mention on auto-registered IM group chats). The actual
  // ensureColumn migration runs above with the other users.* additions —
  // its position before assertSchema('users', …) matters because the
  // schema check would otherwise reject pre-v38 databases on startup.

  // v38 → v39: Lowercase usernames + add COLLATE NOCASE uniqueness.
  // R1 added `username.toLowerCase()` to login/register/setup/admin-create/
  // profile-update routes for case-insensitive auth; without this migration
  // any pre-existing mixed-case username (e.g. 'Admin') is permanently
  // locked out (login lowercases input → DB lookup misses → 401).
  // We only run UPDATE; the existing UNIQUE constraint already prevents
  // future mixed-case inserts because the routes lowercase before INSERT.
  // Conflicts (e.g. both 'admin' and 'Admin' rows already exist) are rare
  // because the original UNIQUE was case-sensitive, so they exist only when
  // the operator manually inserted both. We log the conflict and refuse to
  // mutate that row, leaving the operator to clean up by hand.
  {
    const v = getRouterStateInternal('schema_version');
    const numV = v ? parseInt(v, 10) : 0;
    if (numV < 39 || !v) {
      const mixedCaseRows = db
        .prepare(
          // ORDER BY 让多次 dry-run 结果稳定 + 让"早创建的真账号"优先被
          // lowercase 化，避免后注册的混淆账号顶替原账号。
          'SELECT id, username FROM users WHERE username != lower(username) ORDER BY created_at ASC, id ASC',
        )
        .all() as Array<{ id: string; username: string }>;
      if (mixedCaseRows.length > 0) {
        const txn = db.transaction(() => {
          for (const row of mixedCaseRows) {
            const lower = row.username.toLowerCase();
            const conflict = db
              .prepare('SELECT id FROM users WHERE id != ? AND username = ?')
              .get(row.id, lower) as { id: string } | undefined;
            if (conflict) {
              logger.error(
                {
                  userId: row.id,
                  username: row.username,
                  conflictUserId: conflict.id,
                },
                'Username case-normalization migration: conflict, leaving row as-is',
              );
              continue;
            }
            db.prepare('UPDATE users SET username = ? WHERE id = ?').run(
              lower,
              row.id,
            );
          }
        });
        txn();
        logger.info(
          { rows: mixedCaseRows.length },
          'Username case-normalization migration v39 completed',
        );
      }
    }
  }

  // v42 → v43: top-level Agent ownership and canonical workspace/channel
  // projections. Tables are created with CREATE IF NOT EXISTS above; this
  // pass backfills sources and removes any projection-only ghosts.
  // v45 → v46: workspace sharing was removed. Drop the legacy membership
  // table so stale grants cannot survive an upgrade.
  // v60 -> v61: interaction behavior belongs to the Workspace↔Agent binding,
  // not the reusable AgentProfile. This column must exist before the generic
  // AgentProfile workspace backfill below: that backfill reads existing
  // bindings through getWorkspaceAgentProfileId(), whose row projection now
  // includes interaction_mode.
  ensureColumn(
    'workspace_agent_profiles',
    'interaction_mode',
    "TEXT NOT NULL DEFAULT 'assistant'",
  );

  // v61 -> v62: "persona" conflated identity with reply delivery. The mode is
  // now named "proactive": the Agent explicitly decides when to call
  // send_message, while its identity remains owned by AgentProfile.
  const replyModeSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (replyModeSchemaVersion < 62) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE workspace_agent_profiles_v62 (
          group_folder TEXT PRIMARY KEY,
          agent_profile_id TEXT NOT NULL,
          interaction_mode TEXT NOT NULL DEFAULT 'assistant'
            CHECK (interaction_mode IN ('assistant', 'proactive')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO workspace_agent_profiles_v62 (
          group_folder, agent_profile_id, interaction_mode, created_at, updated_at
        )
        SELECT
          group_folder,
          agent_profile_id,
          CASE
            WHEN interaction_mode IN ('persona', 'proactive') THEN 'proactive'
            ELSE 'assistant'
          END,
          created_at,
          updated_at
        FROM workspace_agent_profiles;
        DROP TABLE workspace_agent_profiles;
        ALTER TABLE workspace_agent_profiles_v62
          RENAME TO workspace_agent_profiles;
        CREATE INDEX idx_workspace_agent_profiles_profile
          ON workspace_agent_profiles(agent_profile_id);
      `);
    })();
  }
  db.prepare(
    `UPDATE workspace_agent_profiles
     SET interaction_mode = 'assistant'
     WHERE interaction_mode IS NULL
        OR interaction_mode NOT IN ('assistant', 'proactive')`,
  ).run();

  db.exec('DROP TABLE IF EXISTS group_members');
  backfillAgentProfileDefaultsAndWorkspaceMappings();
  removeLegacyAgentToolPolicies();
  reconcileCanonicalRuntimeProjections();

  // v50 -> v51: make usage a first-class, idempotent event ledger. Historical
  // rows predate event IDs, so each row becomes one explicitly marked legacy
  // event; we do not guess which old model rows belonged to the same run.
  // v55 -> v56: Kaboo-compatible reasoning is a fifth, independently visible
  // token class. Historical HappyClaw rows kept Claude thinking folded into
  // output, so they remain reasoning=0 rather than being guessed retroactively.
  ensureColumn(
    'usage_records',
    'reasoning_output_tokens',
    'INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(
    'usage_events',
    'reasoning_output_tokens',
    'INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(
    'usage_daily_summary',
    'total_reasoning_tokens',
    'INTEGER NOT NULL DEFAULT 0',
  );
  const v51Check = getRouterStateInternal('schema_version');
  if (!v51Check || parseInt(v51Check, 10) < 51) {
    db.transaction(() => {
      db.exec(`
        UPDATE usage_records
        SET provider_estimated_cost_usd = cost_usd
        WHERE provider_estimated_cost_usd = 0 AND cost_usd != 0;

        UPDATE usage_records
        SET usage_date = date(created_at, 'localtime')
        WHERE usage_date IS NULL OR usage_date = '';

        UPDATE usage_records
        SET user_id = COALESCE((
          SELECT rg.created_by FROM registered_groups rg
          WHERE rg.folder = usage_records.group_folder
            AND rg.created_by IS NOT NULL
          LIMIT 1
        ), user_id)
        WHERE user_id = 'system';

        UPDATE usage_records
        SET event_id = 'legacy:' || id
        WHERE event_id IS NULL OR event_id = '';

        INSERT OR IGNORE INTO usage_events (
          event_id, user_id, group_folder, agent_id, message_id,
          input_tokens, output_tokens, cache_read_input_tokens,
          cache_creation_input_tokens, reasoning_output_tokens,
          provider_estimated_cost_usd,
          billed_cost_usd, duration_ms, num_turns, source, created_at
        )
        SELECT event_id, user_id, group_folder, agent_id, message_id,
          input_tokens, output_tokens, cache_read_input_tokens,
          cache_creation_input_tokens, reasoning_output_tokens,
          provider_estimated_cost_usd,
          billed_cost_usd, duration_ms, num_turns, source, created_at
        FROM usage_records;
      `);
    })();
  }
  // Idempotent repair for installations that briefly ran an early v51 build
  // before usage_date was added to the finalized migration.
  db.exec(`
    UPDATE usage_records
    SET usage_date = date(created_at, 'localtime')
    WHERE usage_date IS NULL OR usage_date = '';
  `);

  // v59 -> v60: durable, provider-neutral channel inbox / Agent turn /
  // per-artifact outbox / streaming-card state. The store module owns the
  // schema and fenced APIs; db.ts only binds it to this process connection.
  createChannelReliabilitySchema(db);
  bindChannelReliabilityDatabase(db);

  // v63 -> v64: early Feishu reply enrichment embedded quoted ancestors in
  // messages.content, leaking prompt scaffolding into Web history and then
  // duplicating it again during fresh-session recovery. Clean only rows whose
  // direct parent is safely present in the same logical conversation; rows
  // whose quoted context is the sole surviving copy remain untouched.
  const embeddedReferenceSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (embeddedReferenceSchemaVersion < 64) {
    const candidates = db
      .prepare(
        `SELECT id, chat_jid, content, channel_context
         FROM messages
         WHERE content LIKE ?`,
      )
      .all('[引用消息链（最早到最近）]\n%') as Array<{
      id: string;
      chat_jid: string;
      content: string;
      channel_context: unknown;
    }>;
    const findParent = db.prepare(
      `SELECT sender_name, content
       FROM messages
       WHERE id = ? AND chat_jid = ?
       LIMIT 1`,
    );
    const updateMessage = db.prepare(
      `UPDATE messages
       SET content = ?, channel_context = ?
       WHERE id = ? AND chat_jid = ? AND content = ?`,
    );
    let migratedRows = 0;
    db.transaction(() => {
      for (const candidate of candidates) {
        const split = splitLegacyEmbeddedReferenceContent(candidate.content);
        const context = parseChannelTurnContext(candidate.channel_context);
        const parentId = context?.message?.parentId;
        if (!split || !context?.message || !parentId) continue;
        const parent = findParent.get(parentId, candidate.chat_jid) as
          | { sender_name: string | null; content: string }
          | undefined;
        if (!parent) continue;

        const parentText =
          splitLegacyEmbeddedReferenceContent(String(parent.content))
            ?.currentContent ?? String(parent.content);
        const referencedMessages = context.message.referencedMessages?.length
          ? context.message.referencedMessages
          : [
              {
                id: parentId,
                ...(parent.sender_name
                  ? { sender: String(parent.sender_name) }
                  : {}),
                text: parentText,
              },
            ];
        const migratedContext: ChannelTurnContext = {
          ...context,
          message: {
            ...context.message,
            referencedMessages,
          },
        };
        const result = updateMessage.run(
          split.currentContent,
          JSON.stringify(migratedContext),
          candidate.id,
          candidate.chat_jid,
          candidate.content,
        );
        migratedRows += Number(result.changes ?? 0);
      }
    })();
    if (migratedRows > 0) {
      logger.info(
        { migratedRows },
        'Separated legacy Feishu quoted context from canonical message content',
      );
    }
  }

  // v66 -> v67: drop the legacy pre-v65 memory chunk index. Workspace Memory
  // v2 (workspace_memory_* tables) replaced it; no code path reads or writes
  // memory_chunks anymore, yet with its FTS shadow tables it dominated
  // production database size (65% of the file, zero writes for months).
  const memoryChunksSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (memoryChunksSchemaVersion < 67) {
    const hadLegacyChunks = tableExists('memory_chunks');
    db.exec(`
      DROP TABLE IF EXISTS memory_chunks_fts;
      DROP TABLE IF EXISTS memory_chunks;
    `);
    if (hadLegacyChunks) {
      logger.info(
        'Dropped legacy memory_chunks tables superseded by Workspace Memory v2',
      );
    }
  }

  // v71 -> v72: WeCom 1:1 chats that were registration-fallback bound to a
  // workspace main session shared that workspace's channel-owner slot with
  // any group in the same workspace. Move those DMs onto dedicated
  // channel_direct sessions. Groups, manual session binds, and missing
  // workspaces are left untouched. Idempotent for already-migrated rows.
  const wecomDirectMountSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (wecomDirectMountSchemaVersion < 72) {
    migrateWecomDirectWorkspaceMountsToSessions();
  }

  // v72 -> v73: #654 already made new registration kind-aware and migrated
  // leftover WeCom DMs. Pre-#654 chats on other JID-classifiable channels
  // (QQ / DingTalk / Discord / WhatsApp / Telegram / WeChat) can still sit
  // on target_main_jid and share channel_session_owner:{folder}:main with a
  // group in the same workspace — including a WeChat DM stealing owner from
  // a group on another channel. Classify from the JID only; Feishu stays
  // unknown here and is not migrated. Do not rewrite the v72 WeCom block.
  const classifiableDirectMountSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (classifiableDirectMountSchemaVersion < 73) {
    migrateClassifiableDirectWorkspaceMountsToSessions();
  }

  // ===== R1-a 数据底座：海关交易数据 / 买家画像 / 信号 / 配额账本 =====
  // 全部 IF NOT EXISTS，可重复执行；不破坏既有数据。
  // 归属模型沿用 owner_user_id（本项目无 tenant_id 列），平台级隔离由配额
  // 表的 scope/scope_id 表达（platform / tenant / user 三种口径）。
  db.exec(`
    -- 海关交易明细（一行 = 一次进出口船期记录）
    CREATE TABLE IF NOT EXISTS customs_shipments (
      id TEXT PRIMARY KEY,
      record_no TEXT,
      direction TEXT NOT NULL DEFAULT 'import',   -- import|export
      buyer_name TEXT,
      buyer_name_norm TEXT,
      buyer_country TEXT,
      supplier_name TEXT,
      supplier_name_norm TEXT,
      hs_code_raw TEXT,
      hs6 TEXT,
      product_desc TEXT,
      quantity REAL,
      quantity_unit TEXT,
      amount_usd REAL,
      currency TEXT,
      shipment_date TEXT,                          -- YYYY-MM-DD
      port TEXT,
      source TEXT NOT NULL DEFAULT 'VENDOR:GUOMAOTONG',
      source_batch_id TEXT,
      as_of TEXT,
      fingerprint TEXT NOT NULL UNIQUE,            -- 去重指纹（见 services/customs/normalize.ts）
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customs_shipments_buyer
      ON customs_shipments(buyer_name_norm, buyer_country);
    CREATE INDEX IF NOT EXISTS idx_customs_shipments_supplier
      ON customs_shipments(supplier_name_norm);
    CREATE INDEX IF NOT EXISTS idx_customs_shipments_hs6
      ON customs_shipments(hs6);
    CREATE INDEX IF NOT EXISTS idx_customs_shipments_date
      ON customs_shipments(shipment_date);
    CREATE INDEX IF NOT EXISTS idx_customs_shipments_batch
      ON customs_shipments(source_batch_id);

    -- 买家画像（按 buyer_name_norm + country 聚合）
    CREATE TABLE IF NOT EXISTS customs_buyer_profiles (
      id TEXT PRIMARY KEY,
      buyer_name_norm TEXT NOT NULL,
      buyer_name TEXT,
      country TEXT,
      domain TEXT,
      total_shipments INTEGER NOT NULL DEFAULT 0,
      total_amount_usd REAL NOT NULL DEFAULT 0,
      first_seen TEXT,
      last_seen TEXT,
      supplier_count INTEGER NOT NULL DEFAULT 0,
      top_hs6 TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(buyer_name_norm, country)
    );
    CREATE INDEX IF NOT EXISTS idx_customs_profiles_amount
      ON customs_buyer_profiles(total_amount_usd DESC);
    CREATE INDEX IF NOT EXISTS idx_customs_profiles_last_seen
      ON customs_buyer_profiles(last_seen DESC);
    CREATE INDEX IF NOT EXISTS idx_customs_profiles_domain
      ON customs_buyer_profiles(domain);

    -- 买家信号（新买家 / 换供应商 / 采购激增）
    CREATE TABLE IF NOT EXISTS customs_buyer_signals (
      id TEXT PRIMARY KEY,
      buyer_profile_id TEXT NOT NULL,
      signal_type TEXT NOT NULL,                   -- new_buyer|supplier_switch|surge
      confidence REAL NOT NULL DEFAULT 0,
      evidence TEXT NOT NULL DEFAULT '{}',         -- JSON
      generated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customs_signals_profile
      ON customs_buyer_signals(buyer_profile_id, signal_type);
    CREATE INDEX IF NOT EXISTS idx_customs_signals_type
      ON customs_buyer_signals(signal_type, generated_at DESC);

    -- 决策人（本轮只建表，在线技能接入前不写入）
    CREATE TABLE IF NOT EXISTS customs_decision_makers (
      id TEXT PRIMARY KEY,
      buyer_profile_id TEXT NOT NULL,
      name TEXT,
      title TEXT,
      email TEXT,
      phone TEXT,
      source TEXT,
      obtained_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customs_dm_profile
      ON customs_decision_makers(buyer_profile_id);

    -- 导入批次（preview 不落此表；commit 时写入，rollback 置为 rolled_back）
    CREATE TABLE IF NOT EXISTS customs_import_batches (
      id TEXT PRIMARY KEY,
      filename TEXT,
      source TEXT NOT NULL DEFAULT 'VENDOR:GUOMAOTONG',
      sheet TEXT,
      total_rows INTEGER NOT NULL DEFAULT 0,
      inserted INTEGER NOT NULL DEFAULT 0,
      duplicated INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'preview',      -- preview|committed|rolled_back
      mapping TEXT NOT NULL DEFAULT '{}',          -- JSON
      error_summary TEXT NOT NULL DEFAULT '{}',    -- JSON
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      committed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_customs_batches_status
      ON customs_import_batches(status, created_at DESC);

    -- 数据配额账本（日维度 platform/tenant；小时维度 user，用 quota_date 存 YYYY-MM-DDTHH）
    CREATE TABLE IF NOT EXISTS data_quota_daily (
      id TEXT PRIMARY KEY,
      quota_date TEXT NOT NULL,                    -- platform/tenant: YYYY-MM-DD；user: YYYY-MM-DDTHH
      scope TEXT NOT NULL,                         -- platform|tenant|user
      scope_id TEXT NOT NULL DEFAULT '',
      used INTEGER NOT NULL DEFAULT 0,
      limit_value INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(quota_date, scope, scope_id)
    );
    CREATE INDEX IF NOT EXISTS idx_data_quota_scope
      ON data_quota_daily(scope, scope_id, quota_date);

    -- 数据查询审计（cost=0 的本地查询也要留痕，便于回溯谁查了谁）
    CREATE TABLE IF NOT EXISTS data_query_log (
      id TEXT PRIMARY KEY,
      quota_date TEXT NOT NULL,
      scope TEXT NOT NULL,
      scope_id TEXT NOT NULL DEFAULT '',
      endpoint TEXT NOT NULL DEFAULT '',
      target TEXT,
      cost INTEGER NOT NULL DEFAULT 0,
      allowed INTEGER NOT NULL DEFAULT 1,
      reason TEXT,
      user_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_data_query_log_date
      ON data_query_log(quota_date, scope, scope_id);
    CREATE INDEX IF NOT EXISTS idx_data_query_log_user
      ON data_query_log(user_id, created_at DESC);
  `);

  // ===== v83→v84 报关单证板块 P0 =====
  // 设计依据：docs/报关单证板块设计方案.md §5.2 / §5.3。
  // 原则：不建平行表、不双写——只给 trade_order_documents 加可空列，
  // 旧接口（doc_type/name/file_ref/status）全部保持原语义可用。
  // 全部可空（除了带默认值的计数列），旧行不受影响。
  ensureColumn('trade_order_documents', 'customer_id', 'TEXT');
  ensureColumn('trade_order_documents', 'doc_no', 'TEXT');
  ensureColumn('trade_order_documents', 'doc_date', 'TEXT');
  ensureColumn('trade_order_documents', 'issuer', 'TEXT');
  ensureColumn('trade_order_documents', 'issued_at', 'TEXT');
  ensureColumn('trade_order_documents', 'expires_at', 'TEXT');
  ensureColumn(
    'trade_order_documents',
    'review_status',
    "TEXT DEFAULT 'draft'",
  );
  ensureColumn('trade_order_documents', 'reviewed_by', 'TEXT');
  ensureColumn('trade_order_documents', 'reviewed_at', 'TEXT');
  ensureColumn('trade_order_documents', 'reject_reason', 'TEXT');
  ensureColumn('trade_order_documents', 'meta_json', 'TEXT');
  ensureColumn(
    'trade_order_documents',
    'local_only',
    'INTEGER NOT NULL DEFAULT 0',
  );
  ensureColumn(
    'trade_order_documents',
    'version',
    'INTEGER NOT NULL DEFAULT 1',
  );
  ensureColumn('trade_order_documents', 'superseded_by', 'TEXT');
  ensureColumn('trade_order_documents', 'updated_at', 'TEXT');
  ensureColumn('trade_order_documents', 'deleted_at', 'TEXT');
  // P0-1②：无法识别的历史 doc_type 归入 other，原值保留到这里（不丢数据）
  ensureColumn('trade_order_documents', 'legacy_doc_type', 'TEXT');

  // 单证未齐时强制请款的留痕（应收侧可读，用于列表「系单证未齐时强制提交」标记）
  ensureColumn('trade_receivables', 'doc_override_reason', 'TEXT');
  ensureColumn('trade_receivables', 'doc_override_at', 'TEXT');

  // 【2026-11-06】实收回款改为记账到 Odoo。本地这一行只作为「履约侧凭据」，
  // 必须记住它在 Odoo 落了哪张收款单 / 核销了哪张发票，否则对账时无从追溯。
  // 历史行留空 = 未经 Odoo（旧口径），页面据此显示「未记账」。
  ensureColumn('trade_receivables', 'odoo_payment_id', 'TEXT');
  ensureColumn('trade_receivables', 'odoo_invoice_id', 'TEXT');

  // 【2026-11-06 决定】询盘/报价的**单据本体在 Odoo**（草稿 sale.order），
  // 本地这张表只留业务状态机与引擎侧扩展（Odoo 没有「跟进中/已丢失」这些状态）。
  // erp_id 是两边唯一的锚点：`odoo:<sale.order id>`。空值 = 历史遗留的纯本地单据。
  ensureColumn('trade_inquiries', 'erp_id', 'TEXT');
  ensureColumn('trade_inquiries', 'erp_no', 'TEXT');
  ensureColumn('trade_inquiries', 'voided_at', 'TEXT');
  ensureColumn('trade_quotations', 'erp_id', 'TEXT');
  ensureColumn('trade_quotations', 'erp_no', 'TEXT');
  ensureColumn('trade_quotations', 'voided_at', 'TEXT');
  // 作废原因：业务要求「只作废不删」，那就要能说清为什么作废
  ensureColumn('trade_inquiries', 'void_reason', 'TEXT');
  ensureColumn('trade_quotations', 'void_reason', 'TEXT');
  ensureColumn('trade_sales_orders', 'voided_at', 'TEXT');
  ensureColumn('trade_sales_orders', 'void_reason', 'TEXT');
  // 作废会覆盖 status，撤销时要能还原到作废前的状态
  ensureColumn('trade_inquiries', 'void_prev_status', 'TEXT');
  ensureColumn('trade_quotations', 'void_prev_status', 'TEXT');
  ensureColumn('trade_sales_orders', 'void_prev_status', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_trade_documents_customer
      ON trade_order_documents(customer_id);
    CREATE INDEX IF NOT EXISTS idx_trade_documents_expires
      ON trade_order_documents(expires_at);
    CREATE INDEX IF NOT EXISTS idx_trade_documents_review
      ON trade_order_documents(review_status);
    CREATE INDEX IF NOT EXISTS idx_trade_documents_order_type
      ON trade_order_documents(order_id, doc_type);

    -- 单证类型字典（后台可维护：新增/停用；停用类型不可新建但历史可读）
    CREATE TABLE IF NOT EXISTS trade_document_types (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      issuer_kind TEXT NOT NULL DEFAULT 'us',  -- us|forwarder|authority|third_party
      required_fields_json TEXT NOT NULL DEFAULT '[]',
      validity_days INTEGER,                    -- NULL=无有效期
      active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT
    );

    -- 齐套清单模板：按贸易术语 + 目的国
    CREATE TABLE IF NOT EXISTS trade_document_checklists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      trade_term TEXT,                          -- NULL/空 = 通用
      dest_country TEXT,                        -- NULL/空 = 通用
      required_json TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trade_doc_checklists_term
      ON trade_document_checklists(trade_term, dest_country);

    -- 每次齐套检查留一版结果（看板统计延误用）
    CREATE TABLE IF NOT EXISTS trade_document_checks (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      checklist_id TEXT,
      score REAL NOT NULL DEFAULT 0,
      missing_json TEXT NOT NULL DEFAULT '[]',
      expired_json TEXT NOT NULL DEFAULT '[]',
      mismatch_json TEXT NOT NULL DEFAULT '[]',
      issues_json TEXT NOT NULL DEFAULT '[]',   -- 六维问题明细（缺件/过期/信息不全/金额/日期/状态）
      checked_by TEXT,
      checked_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trade_doc_checks_order
      ON trade_document_checks(order_id, checked_at DESC);

    -- 单证全链路留痕
    CREATE TABLE IF NOT EXISTS trade_document_events (
      id TEXT PRIMARY KEY,
      document_id TEXT,
      order_id TEXT NOT NULL,
      action TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      note TEXT,
      actor_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trade_doc_events_order
      ON trade_document_events(order_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_trade_doc_events_doc
      ON trade_document_events(document_id, created_at DESC);

    -- 组织抬头档案（发票/装箱单的抬头、银行信息、签字人）
    CREATE TABLE IF NOT EXISTS org_doc_profiles (
      org_id TEXT PRIMARY KEY,
      company_name_en TEXT,
      address_en TEXT,
      tel TEXT,
      email TEXT,
      bank_json TEXT,
      signatory TEXT,
      updated_by TEXT,
      updated_at TEXT
    );

    -- 生成件（发票/装箱单 HTML）落盘登记：file_ref 记为 files/<id>
    CREATE TABLE IF NOT EXISTS trade_document_files (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'text/html; charset=utf-8',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      storage_path TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL
    );
  `);

  // 种子：10 类单证字典（幂等 INSERT OR IGNORE，不覆盖后台已有修改）
  db.exec(`
    INSERT OR IGNORE INTO trade_document_types
      (code, name, issuer_kind, required_fields_json, validity_days, active, sort)
    VALUES
      ('commercial_invoice','商业发票','us',
       '["doc_no","doc_date","buyer","seller","currency","amount","incoterm","origin_country"]',
       NULL,1,10),
      ('packing_list','装箱单','us',
       '["doc_no","doc_date","cartons","gross_weight","net_weight","volume","marks"]',
       NULL,1,20),
      ('bill_of_lading','提单 B/L','forwarder',
       '["bl_no","vessel_voyage","port_of_loading","port_of_discharge","on_board_date","packages","gross_weight"]',
       NULL,1,30),
      ('certificate_of_origin','原产地证 CO','authority',
       '["co_no","issuing_authority","issue_date","expiry_date","hs","origin_country"]',
       365,1,40),
      ('form_a','普惠制原产地证','authority',
       '["co_no","issuing_authority","issue_date","expiry_date","hs","beneficiary_country"]',
       365,1,50),
      ('customs_declaration','报关单','authority',
       '["declaration_no","declare_date","trade_mode","settlement_mode","currency","amount"]',
       NULL,1,60),
      ('inspection_certificate','商检单','third_party',
       '["cert_no","inspect_date","result"]',
       NULL,1,70),
      ('insurance_policy','保险单','third_party',
       '["policy_no","insurer","insured_amount","coverage"]',
       NULL,1,80),
      ('export_license','出口许可证','authority',
       '["license_no","valid_until","licensed_qty"]',
       NULL,1,90),
      ('other','其他','third_party',
       '["doc_no","doc_date"]',
       NULL,1,100);
  `);

  // 种子：齐套清单模板（FOB / CFR / CIF / 欧盟 CO 追加规则）
  // CFR 是 2026-11-20 补的：Odoo 侧有 37 单是 CFR，没有对应模板时会回落到 FOB 默认清单，
  // 齐套口径看起来"通过"，实际少了运费/保险口径的区分（见 docs/104 §10.3）。
  db.exec(`
    INSERT OR IGNORE INTO trade_document_checklists
      (id, name, trade_term, dest_country, required_json, active, updated_at)
    VALUES
      ('cl-fob-default','FOB 默认清单','FOB',NULL,
       '["commercial_invoice","packing_list","bill_of_lading","customs_declaration"]',1,NULL),
      ('cl-cfr-default','CFR 清单','CFR',NULL,
       '["commercial_invoice","packing_list","bill_of_lading","customs_declaration"]',1,NULL),
      ('cl-cif-default','CIF 清单','CIF',NULL,
       '["commercial_invoice","packing_list","bill_of_lading","insurance_policy","customs_declaration"]',1,NULL),
      ('cl-eu-co','欧盟原产地证追加','*','EU',
       '["certificate_of_origin"]',1,NULL);
  `);

  // 存量数据兼容（一次性语义迁移，按 schema_version 判据避免每次启动重放）：
  //   free-text doc_type → 字典 code；无法识别的归 other，原值进 legacy_doc_type。
  //   review_status 用旧 status 对齐（旧值只有 draft 语义）。
  const documentSchemaVersion = Number(
    getRouterStateInternal('schema_version') ?? '0',
  );
  if (documentSchemaVersion < 84) {
    db.exec(`
      UPDATE trade_order_documents
      SET legacy_doc_type = doc_type,
          doc_type = 'other'
      WHERE doc_type IS NOT NULL
        AND doc_type <> ''
        AND doc_type NOT IN (
          'commercial_invoice','packing_list','bill_of_lading',
          'certificate_of_origin','form_a','customs_declaration',
          'inspection_certificate','insurance_policy','export_license','other'
        );

      UPDATE trade_order_documents
      SET review_status = COALESCE(NULLIF(review_status, ''), 'draft'),
          version = COALESCE(version, 1),
          updated_at = COALESCE(updated_at, created_at),
          local_only = COALESCE(local_only, 0);
    `);
  }

  db.prepare(
    'INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)',
  ).run('schema_version', String(CURRENT_SCHEMA_VERSION));

  // 建表 / 迁移全部完成，才把连接登记为「该租户可用」。
  // 前面任何一步 throw 都不会走到这里，半成品不会留在 _tenantConnections 里。
  if (!_rawDb) {
    throw new Error(`Tenant database "${tenantId}" connection vanished during schema setup`);
  }
  _tenantConnections.set(tenantId, _rawDb);
}

/**
 * Move WeCom DMs off a shared workspace main mount onto a dedicated
 * conversation session. Existing `target_agent_id` binds (manual or
 * already-migrated) and every group chat are left alone. If the workspace
 * main owner slot still points at the DM, clear it so a later group
 * message cannot keep delivering into that private chat.
 */
export function migrateWecomDirectWorkspaceMountsToSessions(): number {
  return db
    .transaction(() => {
      const groups = getAllRegisteredGroups();
      let migrated = 0;
      const affectedWorkspaces = new Map<string, RegisteredGroup>();
      const cutoff = new Date().toISOString();

      for (const [jid, group] of Object.entries(groups)) {
        if (!jid.startsWith('wecom:c2c:')) continue;
        if (!group.target_main_jid || group.target_agent_id) continue;

        const workspaceJid = resolveWorkspaceJidForMount(group.target_main_jid);
        if (!workspaceJid) continue;
        const workspace = getRegisteredGroup(workspaceJid);
        if (!workspace) continue;

        const conversationJid = channelConversationJid(jid);
        const reusable = listAgentsByJid(workspaceJid).find(
          (agent) =>
            agent.source_kind === 'channel_direct' &&
            agent.last_im_jid &&
            (agent.last_im_jid === conversationJid ||
              channelConversationJid(agent.last_im_jid) === conversationJid),
        );

        const now = new Date().toISOString();
        const agent =
          reusable ??
          (() => {
            const created: SubAgent = {
              id: crypto.randomUUID(),
              group_folder: workspace.folder,
              chat_jid: workspaceJid,
              name: group.name || conversationJid,
              prompt: '',
              status: 'idle',
              kind: 'conversation',
              created_by: group.created_by ?? workspace.created_by ?? null,
              created_at: now,
              completed_at: null,
              result_summary: null,
              last_im_jid: conversationJid,
              spawned_from_jid: null,
              source_kind: 'channel_direct',
              last_active_at: now,
            };
            createAgent(created);
            const virtualChatJid = `${workspaceJid}#agent:${created.id}`;
            ensureChatExists(virtualChatJid);
            updateChatName(virtualChatJid, created.name);
            return created;
          })();

        setRegisteredGroup(jid, {
          ...group,
          target_agent_id: agent.id,
          target_main_jid: undefined,
          binding_mode: 'single_context',
        });

        affectedWorkspaces.set(workspaceJid, workspace);

        migrated += 1;
      }

      let isolated = 0;
      for (const [workspaceJid, workspace] of affectedWorkspaces) {
        if (
          isolateLegacyDirectWorkspaceMain(
            workspaceJid,
            workspace.folder,
            cutoff,
          )
        ) {
          isolated += 1;
        }
      }

      if (migrated > 0) {
        logger.info(
          { migrated, isolatedWorkspaces: isolated },
          'Migrated WeCom direct chats off shared workspace main mounts',
        );
      }
      return migrated;
    })
    .immediate();
}

/**
 * Move leftover JID-classifiable DMs off a shared workspace main mount.
 * Same skip rules as v72: already-bound sessions (manual or v72 WeCom),
 * groups, unknown/unclassifiable JIDs (including Feishu without metadata),
 * and missing workspaces stay untouched. If the workspace main owner still
 * points at the DM, clear it so a later group message cannot keep
 * delivering into that private chat.
 */
export function migrateClassifiableDirectWorkspaceMountsToSessions(): number {
  return db
    .transaction(() => {
      const groups = getAllRegisteredGroups();
      let migrated = 0;
      const affectedWorkspaces = new Map<string, RegisteredGroup>();
      const cutoff = new Date().toISOString();

      for (const [jid, group] of Object.entries(groups)) {
        if (resolveChannelConversationKind(jid) !== 'direct') continue;
        if (!group.target_main_jid || group.target_agent_id) continue;

        const workspaceJid = resolveWorkspaceJidForMount(group.target_main_jid);
        if (!workspaceJid) continue;
        const workspace = getRegisteredGroup(workspaceJid);
        if (!workspace) continue;

        const conversationJid = channelConversationJid(jid);
        const reusable = listAgentsByJid(workspaceJid).find(
          (agent) =>
            agent.source_kind === 'channel_direct' &&
            agent.last_im_jid &&
            (agent.last_im_jid === conversationJid ||
              channelConversationJid(agent.last_im_jid) === conversationJid),
        );

        const now = new Date().toISOString();
        const agent =
          reusable ??
          (() => {
            const created: SubAgent = {
              id: crypto.randomUUID(),
              group_folder: workspace.folder,
              chat_jid: workspaceJid,
              name: group.name || conversationJid,
              prompt: '',
              status: 'idle',
              kind: 'conversation',
              created_by: group.created_by ?? workspace.created_by ?? null,
              created_at: now,
              completed_at: null,
              result_summary: null,
              last_im_jid: conversationJid,
              spawned_from_jid: null,
              source_kind: 'channel_direct',
              last_active_at: now,
            };
            createAgent(created);
            const virtualChatJid = `${workspaceJid}#agent:${created.id}`;
            ensureChatExists(virtualChatJid);
            updateChatName(virtualChatJid, created.name);
            return created;
          })();

        setRegisteredGroup(jid, {
          ...group,
          target_agent_id: agent.id,
          target_main_jid: undefined,
          binding_mode: 'single_context',
        });

        affectedWorkspaces.set(workspaceJid, workspace);

        migrated += 1;
      }

      // A database already stamped v72 may have had its WeCom mount moved by
      // the old migration without invalidating the contaminated main SDK
      // session. Do not infer contamination merely from a dedicated session:
      // require a persisted inbound row whose workspace chat_jid and direct
      // source_jid prove that this DM previously entered main history.
      const persistedSourcesByWorkspace = new Map<string, Set<string>>();
      for (const [jid, group] of Object.entries(groups)) {
        if (resolveChannelConversationKind(jid) !== 'direct') continue;
        if (!group.target_agent_id || group.target_main_jid) continue;
        const agent = getAgent(group.target_agent_id);
        if (!agent || agent.source_kind !== 'channel_direct') continue;
        const workspaceJid = agent.chat_jid;
        const workspace = getRegisteredGroup(workspaceJid);
        if (!workspace) continue;
        const conversationJid = channelConversationJid(jid);
        let persistedSources = persistedSourcesByWorkspace.get(workspaceJid);
        if (!persistedSources) {
          const rows = db
            .prepare(
              `SELECT DISTINCT source_jid FROM messages
               WHERE chat_jid = ? AND is_from_me = 0 AND source_jid IS NOT NULL`,
            )
            .all(workspaceJid) as Array<{ source_jid: string }>;
          persistedSources = new Set(
            rows.map((row) => channelConversationJid(row.source_jid)),
          );
          persistedSourcesByWorkspace.set(workspaceJid, persistedSources);
        }
        if (persistedSources.has(conversationJid)) {
          affectedWorkspaces.set(workspaceJid, workspace);
        }
      }

      let isolated = 0;
      for (const [workspaceJid, workspace] of affectedWorkspaces) {
        if (
          isolateLegacyDirectWorkspaceMain(
            workspaceJid,
            workspace.folder,
            cutoff,
          )
        ) {
          isolated += 1;
        }
      }

      if (migrated > 0 || isolated > 0) {
        logger.info(
          { migrated, isolatedWorkspaces: isolated },
          'Migrated classifiable direct chats off shared workspace main mounts',
        );
      }
      return migrated;
    })
    .immediate();
}

/**
 * Store chat metadata only (no message content).
 * Used for all chats to enable group discovery without storing sensitive content.
 */
export function storeChatMetadata(
  chatJid: string,
  timestamp: string,
  name?: string,
): void {
  if (name) {
    // Update with name, preserving existing timestamp if newer
    db.prepare(
      `
      INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        name = excluded.name,
        last_message_time = MAX(last_message_time, excluded.last_message_time)
    `,
    ).run(chatJid, name, timestamp);
  } else {
    // Update timestamp only, preserve existing name if any
    db.prepare(
      `
      INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        last_message_time = MAX(last_message_time, excluded.last_message_time)
    `,
    ).run(chatJid, chatJid, timestamp);
  }
}

/**
 * Update chat name without changing timestamp for existing chats.
 * New chats get the current time as their initial timestamp.
 * Used during group metadata sync.
 */
export function updateChatName(chatJid: string, name: string): void {
  db.prepare(
    `
    INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET name = excluded.name
  `,
  ).run(chatJid, name, new Date().toISOString());
}

export interface ChatInfo {
  jid: string;
  name: string;
  last_message_time: string;
}

/**
 * Get all known chats, ordered by most recent activity.
 */
export function getAllChats(): ChatInfo[] {
  return db
    .prepare(
      `
    SELECT jid, name, last_message_time
    FROM chats
    ORDER BY last_message_time DESC
  `,
    )
    .all() as ChatInfo[];
}

/**
 * Get timestamp of last group metadata sync.
 */
export function getLastGroupSync(): string | null {
  // Store sync time in a special chat entry
  const row = db
    .prepare(`SELECT last_message_time FROM chats WHERE jid = '__group_sync__'`)
    .get() as { last_message_time: string } | undefined;
  return row?.last_message_time || null;
}

/**
 * Record that group metadata was synced.
 */
export function setLastGroupSync(): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO chats (jid, name, last_message_time) VALUES ('__group_sync__', '__group_sync__', ?)`,
  ).run(now);
}

/**
 * Coerce a value flowing through a TEXT-affinity column into a JS string.
 *
 * SQLite is dynamically typed: a TEXT column will silently accept a
 * Buffer/Uint8Array binding and store it as BLOB. better-sqlite3 reads such
 * cells back as Buffer, which propagates through JSON.stringify as
 * `{type:"Buffer",data:[…]}` and breaks any consumer expecting a string.
 *
 * Wraps both write paths (where `warnField` surfaces the offending caller)
 * and read paths (no `warnField`, silent normalization of legacy bad data).
 */
function toUtf8String(value: unknown, warnField?: string): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const decoded = Buffer.from(value as Uint8Array).toString('utf8');
    if (warnField) {
      logger.warn(
        {
          field: warnField,
          byteLen: (value as Uint8Array).byteLength,
          sample: decoded.slice(0, 80),
        },
        'toUtf8String: Buffer on TEXT column, decoded as UTF-8',
      );
    }
    return decoded;
  }
  const coerced = String(value);
  if (warnField) {
    logger.warn(
      { field: warnField, jsType: typeof value, sample: coerced.slice(0, 80) },
      'toUtf8String: non-string on TEXT column, coerced via String()',
    );
  }
  return coerced;
}

/** Variant that preserves null (vs the default '' fallback). */
function toUtf8StringOrNull(value: unknown): string | null {
  return value == null ? null : toUtf8String(value);
}

/** Normalize a raw message row from sqlite: decode content + boolify is_from_me.
 *  The is_from_me overload must come first — TS overload resolution stops at
 *  the first match and `NewMessage & { is_from_me: number }` is a subtype of
 *  `NewMessage`. */
type RawMessageRow = Omit<NewMessage, 'channel_context'> & {
  channel_context?: unknown;
  is_from_me?: number;
};

function parseChannelTurnContext(
  value: unknown,
): ChannelTurnContext | undefined {
  if (!value) return undefined;
  if (typeof value === 'object') return value as ChannelTurnContext;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object'
      ? (parsed as ChannelTurnContext)
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeMessageRow(
  row: RawMessageRow & { is_from_me: number },
): NewMessage & { is_from_me: boolean };
function normalizeMessageRow(row: RawMessageRow): NewMessage;
function normalizeMessageRow(
  row: RawMessageRow,
): NewMessage & { is_from_me?: boolean } {
  const { is_from_me, content, channel_context, ...rest } = row;
  const parsedChannelContext = parseChannelTurnContext(channel_context);
  const out: NewMessage & { is_from_me?: boolean } = {
    ...rest,
    content: toUtf8String(content),
    ...(parsedChannelContext ? { channel_context: parsedChannelContext } : {}),
  };
  if (typeof is_from_me === 'number') {
    out.is_from_me = is_from_me === 1;
  }
  return out;
}

/**
 * Ensure a chat row exists in the chats table (avoids FK violation on messages insert).
 */
export function ensureChatExists(chatJid: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)`,
  ).run(chatJid, chatJid, new Date().toISOString());
}

/**
 * Store a message with full content (channel-agnostic).
 * Only call this for registered groups where message history is needed.
 */
export function storeMessageDirect(
  msgId: string,
  chatJid: string,
  sender: string,
  senderName: string,
  content: string,
  timestamp: string,
  isFromMe: boolean,
  opts?: {
    attachments?: string;
    tokenUsage?: string;
    sourceJid?: string;
    /**
     * 渠道轮次上下文。业务卡片只需 `{ bizCard: { cards } }` 这一段，
     * 不需要 IM 渠道的完整字段 ⇒ 用 Partial 放宽，避免为了放一张卡而伪造 provider/sourceJid。
     */
    channelContext?: Partial<ChannelTurnContext>;
    meta?: StoredMessageMeta;
  },
): string {
  const { attachments, tokenUsage, sourceJid, channelContext, meta } =
    opts ?? {};
  // SDK/continuation/scheduled terminals share one logical final-answer row.
  // A scheduled terminal must upgrade an earlier held sdk_final checkpoint,
  // while replay of scheduled_task_result must remain idempotent.
  //
  // 压缩链路的分段（compact_partial / overflow_partial / auto_continue）也必须在
  // 这张表里：它们是同一条回复的不同段，不是新回复。漏掉它们时 `storeMessageSelect`
  // 查不到旧行 ⇒ 每段都用新 uuid 插一行 ⇒ 一条回复裂成 N 个气泡，且每个气泡尾巴
  // 都带「⚠️ 上下文压缩中，稍后自动继续」，界面看起来就是"卡住、得刷新"（docs/110）。
  const existingFinalRow =
    (meta?.sourceKind === 'sdk_final' ||
      meta?.sourceKind === 'truncation_continue' ||
      meta?.sourceKind === 'scheduled_task_result' ||
      meta?.sourceKind === 'compact_partial' ||
      meta?.sourceKind === 'overflow_partial' ||
      meta?.sourceKind === 'auto_continue') &&
    meta.turnId
      ? (stmts().storeMessageSelect.get(chatJid, meta.turnId) as
          | { id: string }
          | undefined)
      : undefined;
  const effectiveMsgId = existingFinalRow?.id || msgId;
  stmts().storeMessageInsert.run(
    effectiveMsgId,
    chatJid,
    sourceJid ?? chatJid,
    sender,
    senderName,
    toUtf8String(content, 'messages.content'),
    timestamp,
    isFromMe ? 1 : 0,
    attachments ?? null,
    tokenUsage ?? null,
    channelContext ? JSON.stringify(channelContext) : null,
    meta?.turnId ?? null,
    meta?.sessionId ?? null,
    meta?.sdkMessageUuid ?? null,
    meta?.sourceKind ?? null,
    meta?.finalizationReason ?? null,
    meta?.taskId ?? null,
    meta?.deliveryMode ?? null,
    meta?.deliveryStatus ?? null,
    meta?.deliveryRunId ?? null,
    meta?.deliveryPriority ?? 0,
    meta?.deliveryUpdatedAt ?? null,
    effectiveMsgId,
    chatJid,
  );
  // T03（Q5 聊天副本静态加密）：组织消息落库后内容加密进 enc_content（content 置空）。
  // 纯本地模式行（local_only=1）由调用方决定不落库，此处天然跳过。
  // 惰性加载防循环依赖（sync-scopes → db）；require 失败（测试 TS 直跑）回落 import()。
  try {
    afterMessageStoredHook(sender, effectiveMsgId);
  } catch {
    // 加密挂钩失败不阻断消息链路（兜底：明文行留给后台加密迁移任务）
  }
  return effectiveMsgId;
}

/** 消息加密挂钩（sync-scopes 惰性解析；模块级缓存） */
let cachedAfterMessageStored: ((userId: string, msgId: string) => void) | null | undefined;
function afterMessageStoredHook(userId: string, msgId: string): void {
  if (cachedAfterMessageStored === undefined) {
    try {
      // 编译产物（dist）：CJS require
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cachedAfterMessageStored = (require('./services/edge/sync-scopes.js') as typeof import('./services/edge/sync-scopes.js')).afterMessageStored;
    } catch {
      // vitest 直跑 TS：require 不解析 .js → 同步降级（加密由调用方/后台补）
      cachedAfterMessageStored = null;
    }
  }
  cachedAfterMessageStored?.(userId, msgId);
}

/**
 * Overwrite the `attachments` JSON column for a single message row.
 *
 * Used by the plugin-command expander to persist the expanded-prompt
 * sentinel after inline `!` commands run successfully (P1 round-14
 * crash-safety): the next recovery pass reads the sentinel and reuses
 * the stored prompt instead of re-executing inline.
 */
export function updateMessageAttachments(
  chatJid: string,
  msgId: string,
  attachmentsJson: string,
): void {
  db.prepare(
    `UPDATE messages SET attachments = ? WHERE id = ? AND chat_jid = ?`,
  ).run(attachmentsJson, msgId, chatJid);
}

/** Return the sanitized provider context bound to one exact persisted turn. */
export function getMessageChannelTurnContext(
  chatJid: string,
  messageId: string,
): ChannelTurnContext | null {
  const row = db
    .prepare(
      `SELECT channel_context FROM messages
       WHERE id = ? AND chat_jid = ? LIMIT 1`,
    )
    .get(messageId, chatJid) as { channel_context?: unknown } | undefined;
  return parseChannelTurnContext(row?.channel_context) ?? null;
}

export interface ForwardBundleRootMaterial {
  id: string;
  content: string;
  senderName: string;
  attachments: string | null;
  channelContext: ChannelTurnContext;
}

/** Reuse an already-normalized forward root instead of calling Feishu again. */
export function getForwardBundleRootMaterial(
  chatJid: string,
  bundleId: string,
  sender: string,
): ForwardBundleRootMaterial | null {
  const row = db
    .prepare(
      `SELECT id, content, sender_name, attachments, channel_context
       FROM messages
       WHERE id = ? AND chat_jid = ? AND sender = ? AND is_from_me = 0
         AND channel_context IS NOT NULL AND json_valid(channel_context)
         AND json_extract(channel_context, '$.message.contentLink.kind') = 'forward_bundle'
         AND json_extract(channel_context, '$.message.contentLink.bundleId') = ?
         AND json_extract(channel_context, '$.message.contentLink.role') = 'forwarded_content'
         AND json_extract(channel_context, '$.message.contentLink.materialResolved') = 1
         AND COALESCE(delivery_status, '') <> 'cancelled'
       LIMIT 1`,
    )
    .get(bundleId, chatJid, sender, bundleId) as
    | {
        id: string;
        content: string;
        sender_name: string;
        attachments: string | null;
        channel_context: unknown;
      }
    | undefined;
  if (!row) return null;
  const channelContext = parseChannelTurnContext(row.channel_context);
  if (!channelContext) return null;
  return {
    id: row.id,
    content: toUtf8String(row.content),
    senderName: toUtf8String(row.sender_name),
    attachments: row.attachments,
    channelContext,
  };
}

/**
 * Release a held forward root into the companion's exact execution family.
 * No active query means the root becomes an ordinary pending input; an
 * unrelated active query keeps root and note together in the durable queue.
 */
export function releaseAwaitingForwardBundleRoot(input: {
  chatJid: string;
  bundleId: string;
  sender: string;
  queuedRunId?: string | null;
  subsumedByMessageId?: string | null;
  updatedAt?: string;
}): boolean {
  const subsumed = Boolean(input.subsumedByMessageId);
  const queued = Boolean(input.queuedRunId);
  const changed = db
    .prepare(
      `UPDATE messages
       SET delivery_mode = ?, delivery_status = ?, delivery_run_id = ?,
           delivery_updated_at = ?
       WHERE id = ? AND chat_jid = ? AND sender = ? AND is_from_me = 0
         AND delivery_status = 'awaiting_companion'
         AND channel_context IS NOT NULL AND json_valid(channel_context)
         AND json_extract(channel_context, '$.message.contentLink.kind') = 'forward_bundle'
         AND json_extract(channel_context, '$.message.contentLink.bundleId') = ?
         AND json_extract(channel_context, '$.message.contentLink.role') = 'forwarded_content'`,
    )
    .run(
      queued ? 'queue' : null,
      subsumed ? 'subsumed' : queued ? 'queued' : null,
      subsumed ? input.subsumedByMessageId : queued ? input.queuedRunId : null,
      input.updatedAt ?? new Date().toISOString(),
      input.bundleId,
      input.chatJid,
      input.sender,
      input.bundleId,
    );
  return changed.changes === 1;
}

/** Stop exposing a held root as runnable after bounded material lookup fails. */
export function cancelAwaitingForwardBundleRoot(input: {
  chatJid: string;
  bundleId: string;
  sender: string;
  updatedAt?: string;
}): boolean {
  const changed = db
    .prepare(
      `UPDATE messages
       SET delivery_mode = NULL, delivery_status = 'cancelled',
           delivery_run_id = NULL, delivery_updated_at = ?
       WHERE id = ? AND chat_jid = ? AND sender = ? AND is_from_me = 0
         AND delivery_status = 'awaiting_companion'
         AND channel_context IS NOT NULL AND json_valid(channel_context)
         AND json_extract(channel_context, '$.message.contentLink.kind') = 'forward_bundle'
         AND json_extract(channel_context, '$.message.contentLink.bundleId') = ?
         AND json_extract(channel_context, '$.message.contentLink.role') = 'forwarded_content'`,
    )
    .run(
      input.updatedAt ?? new Date().toISOString(),
      input.bundleId,
      input.chatJid,
      input.sender,
      input.bundleId,
    );
  return changed.changes === 1;
}

/**
 * Find a previously admitted note that already carries the complete material
 * for this physical merged-forward root. This durable lookup lets a root event
 * that arrives after its note remain visible in history without scheduling a
 * redundant Agent turn. Merely sharing a bundle id is not enough: enrichment
 * must have persisted the provider-fetched root as forwarded material.
 */
export function findForwardBundleCoveringComment(
  chatJid: string,
  bundleId: string,
  sender: string,
): string | null {
  const rows = db
    .prepare(
      `SELECT id, channel_context
       FROM messages
       WHERE chat_jid = ? AND sender = ? AND is_from_me = 0
         AND channel_context IS NOT NULL
         AND COALESCE(delivery_status, '') <> 'cancelled'
         AND json_valid(channel_context)
         AND json_extract(channel_context, '$.message.contentLink.kind') = 'forward_bundle'
         AND json_extract(channel_context, '$.message.contentLink.bundleId') = ?
         AND json_extract(channel_context, '$.message.contentLink.role') = 'forwarder_comment'
       ORDER BY timestamp DESC, id DESC`,
    )
    .all(chatJid, sender, bundleId) as Array<{
    id: string;
    channel_context?: unknown;
  }>;
  for (const row of rows) {
    const context = parseChannelTurnContext(row.channel_context);
    if (!context) continue;
    const link = context.message.contentLink;
    if (
      link?.kind !== 'forward_bundle' ||
      link.bundleId !== bundleId ||
      link.role !== 'forwarder_comment'
    ) {
      continue;
    }
    const coversRoot = context.message.referencedMessages?.some(
      (reference) =>
        reference.id === bundleId &&
        reference.materialResolved === true &&
        reference.contentLink?.kind === 'forward_bundle' &&
        reference.contentLink.bundleId === bundleId &&
        reference.contentLink.role === 'forwarded_content',
    );
    if (coversRoot) return String(row.id);
  }
  return null;
}

/** Find any already-persisted companion note for a provider bundle, including
 * a note that was cancelled or whose quoted material was incomplete. The
 * result is used only to recognize a root event that arrived out of provider
 * order; delivery eligibility remains the responsibility of the covering
 * lookup above. The raw direct-parent shape is included because a best-effort
 * note-first OAPI probe can return no item, leaving no link to persist even
 * though the later root proves the relation. */
export function findForwardBundleCommentTail(
  chatJid: string,
  bundleId: string,
  sender: string,
  rootTimestamp: string,
): { id: string; timestamp: string } | null {
  const rootMs = Date.parse(rootTimestamp);
  const latestCompanionTimestamp = Number.isFinite(rootMs)
    ? new Date(rootMs + 60_000).toISOString()
    : rootTimestamp;
  const row = db
    .prepare(
      `SELECT id, timestamp
       FROM messages
       WHERE chat_jid = ? AND sender = ? AND is_from_me = 0
         AND channel_context IS NOT NULL
         AND json_valid(channel_context)
         AND timestamp >= ? AND timestamp <= ?
         AND (
           (
             json_extract(channel_context, '$.message.contentLink.kind') = 'forward_bundle'
             AND json_extract(channel_context, '$.message.contentLink.bundleId') = ?
             AND json_extract(channel_context, '$.message.contentLink.role') = 'forwarder_comment'
           ) OR (
             json_extract(channel_context, '$.message.rootId') = ?
             AND json_extract(channel_context, '$.message.parentId') = ?
             AND json_extract(channel_context, '$.message.type') IN ('text', 'post')
           )
         )
       ORDER BY timestamp DESC, id DESC
       LIMIT 1`,
    )
    .get(
      chatJid,
      sender,
      rootTimestamp,
      latestCompanionTimestamp,
      bundleId,
      bundleId,
      bundleId,
    ) as { id: string; timestamp: string } | undefined;
  return row ?? null;
}

/** Preserve actual admission order for a provider event known to have arrived
 * late. Cursor readers are intentionally monotonic in `(timestamp,id)`; using
 * the root's older provider create_time here would make a complete late root
 * permanently invisible after its newer note committed. */
export function sequenceInboundTimestampAfterChatTail(
  chatJid: string,
  proposedTimestamp: string,
): string {
  const row = db
    .prepare(
      `SELECT timestamp FROM messages
       WHERE chat_jid = ? AND is_from_me = 0
       ORDER BY timestamp DESC, id DESC LIMIT 1`,
    )
    .get(chatJid) as { timestamp?: string } | undefined;
  const tail = row?.timestamp;
  if (!tail || proposedTimestamp > tail) return proposedTimestamp;
  const tailMs = Date.parse(tail);
  if (!Number.isFinite(tailMs)) return proposedTimestamp;
  return new Date(tailMs + 1).toISOString();
}

function normalizeQueuedFollowUpRow(
  row: Record<string, unknown>,
): QueuedFollowUp {
  return {
    id: String(row.id),
    chat_jid: String(row.chat_jid),
    ingest_sequence:
      typeof row.ingest_sequence === 'number' ? row.ingest_sequence : undefined,
    source_jid: row.source_jid ? String(row.source_jid) : undefined,
    sender: String(row.sender ?? ''),
    sender_name: String(row.sender_name ?? ''),
    content: toUtf8String(row.content, 'messages.content'),
    timestamp: String(row.timestamp),
    attachments: row.attachments ? String(row.attachments) : undefined,
    channel_context: parseChannelTurnContext(row.channel_context),
    delivery_mode: (row.delivery_mode === 'steer'
      ? 'steer'
      : 'queue') as FollowUpMode,
    delivery_status:
      row.delivery_status === 'promoting' ? 'promoting' : 'queued',
    delivery_run_id: row.delivery_run_id ? String(row.delivery_run_id) : null,
    delivery_priority: Number(row.delivery_priority ?? 0),
  };
}

const FOLLOW_UP_SELECT = `
  SELECT id, chat_jid, source_jid, sender, sender_name, content, timestamp,
         attachments, channel_context, delivery_mode, delivery_status, delivery_run_id,
         delivery_priority,
         (SELECT sequence FROM message_ingest_sequences seq
          WHERE seq.chat_jid = messages.chat_jid AND seq.message_id = messages.id)
           AS ingest_sequence
  FROM messages
`;

export function setMessageFollowUp(
  chatJid: string,
  messageId: string,
  input: {
    mode: FollowUpMode;
    status: FollowUpStatus;
    runId?: string | null;
    priority?: number;
  },
): boolean {
  const result = db
    .prepare(
      `UPDATE messages
       SET delivery_mode = ?, delivery_status = ?, delivery_run_id = ?,
           delivery_priority = ?, delivery_updated_at = ?
       WHERE chat_jid = ? AND id = ? AND is_from_me = 0`,
    )
    .run(
      input.mode,
      input.status,
      input.runId ?? null,
      input.priority ?? 0,
      new Date().toISOString(),
      chatJid,
      messageId,
    );
  return result.changes === 1;
}

export function listQueuedFollowUps(chatJid: string): QueuedFollowUp[] {
  const rows = db
    .prepare(
      `${FOLLOW_UP_SELECT}
       WHERE chat_jid = ? AND delivery_status IN ('queued', 'promoting')
       ORDER BY delivery_priority ASC, ingest_sequence ASC`,
    )
    .all(chatJid) as Array<Record<string, unknown>>;
  return rows.map(normalizeQueuedFollowUpRow);
}

export function getQueuedFollowUp(
  chatJid: string,
  messageId: string,
): QueuedFollowUp | null {
  const row = db
    .prepare(
      `${FOLLOW_UP_SELECT}
       WHERE chat_jid = ? AND id = ?
         AND delivery_status IN ('queued', 'promoting')
       LIMIT 1`,
    )
    .get(chatJid, messageId) as Record<string, unknown> | undefined;
  return row ? normalizeQueuedFollowUpRow(row) : null;
}

export function getQueuedFollowUpChatJids(): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT chat_jid FROM messages
       WHERE delivery_status IN ('queued', 'promoting')
       ORDER BY chat_jid`,
    )
    .all() as Array<{ chat_jid: string }>;
  return rows.map((row) => row.chat_jid);
}

/**
 * Move a queued message to the front as an explicit steer request.
 *
 * Steering is deliberately represented as a durable queued row until the
 * active SDK query has acknowledged its interrupt.  This avoids injecting the
 * message as a weak `queued_command` attachment into the turn being stopped,
 * and also makes the hand-off recoverable if the host or runner exits between
 * the interrupt request and the next query.
 */
export function prioritizeQueuedFollowUp(
  chatJid: string,
  messageId: string,
  runId: string,
): QueuedFollowUp | null {
  const select = db.prepare(
    `${FOLLOW_UP_SELECT}
     WHERE chat_jid = ? AND id = ? AND delivery_status = 'queued'
     LIMIT 1`,
  );
  const selectMinPriority = db.prepare(
    `SELECT MIN(delivery_priority) AS min_priority
     FROM messages
     WHERE chat_jid = ? AND delivery_status IN ('queued', 'promoting')`,
  );
  const update = db.prepare(
    `UPDATE messages
     SET delivery_mode = 'steer', delivery_run_id = ?,
         delivery_priority = ?, delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ? AND delivery_status = 'queued'`,
  );
  return db.transaction(() => {
    const current = select.get(chatJid, messageId) as
      | Record<string, unknown>
      | undefined;
    if (!current) return null;
    const priorityRow = selectMinPriority.get(chatJid) as
      | { min_priority?: number | null }
      | undefined;
    const minPriority = Number(priorityRow?.min_priority ?? 0);
    const priority = Math.max(Number.MIN_SAFE_INTEGER, minPriority - 1);
    const result = update.run(
      runId,
      priority,
      new Date().toISOString(),
      chatJid,
      messageId,
    );
    if (result.changes !== 1) return null;
    const updated = select.get(chatJid, messageId) as
      | Record<string, unknown>
      | undefined;
    return updated ? normalizeQueuedFollowUpRow(updated) : null;
  })();
}

/** Update the text of a message that is still waiting in the normal queue. */
export function updateQueuedFollowUpContent(
  chatJid: string,
  messageId: string,
  content: string,
): QueuedFollowUp | null {
  const normalizedContent = content.trim();
  if (!normalizedContent) return null;
  const result = db
    .prepare(
      `UPDATE messages
       SET content = ?, delivery_updated_at = ?
       WHERE chat_jid = ? AND id = ?
         AND delivery_status = 'queued' AND delivery_mode = 'queue'`,
    )
    .run(normalizedContent, new Date().toISOString(), chatJid, messageId);
  return result.changes === 1 ? getQueuedFollowUp(chatJid, messageId) : null;
}

/** Move a normal queued message one place while preserving durable FIFO order. */
export function moveQueuedFollowUp(
  chatJid: string,
  messageId: string,
  direction: 'up' | 'down',
): QueuedFollowUp | null {
  const select = db.prepare(
    `${FOLLOW_UP_SELECT}
     WHERE chat_jid = ? AND delivery_status = 'queued'
       AND delivery_mode = 'queue'
     ORDER BY delivery_priority ASC, ingest_sequence ASC`,
  );
  const update = db.prepare(
    `UPDATE messages
     SET delivery_priority = ?, delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ?
       AND delivery_status = 'queued' AND delivery_mode = 'queue'`,
  );

  return db.transaction(() => {
    const rows = select.all(chatJid) as Array<Record<string, unknown>>;
    const currentIndex = rows.findIndex((row) => String(row.id) === messageId);
    if (currentIndex < 0) return null;
    const targetIndex =
      direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= rows.length) return null;

    [rows[currentIndex], rows[targetIndex]] = [
      rows[targetIndex],
      rows[currentIndex],
    ];
    const updatedAt = new Date().toISOString();
    for (const [priority, row] of rows.entries()) {
      update.run(priority, updatedAt, chatJid, String(row.id));
    }
    return getQueuedFollowUp(chatJid, messageId);
  })();
}

function transitionFollowUp(
  chatJid: string,
  messageId: string,
  from: Array<'queued' | 'promoting'>,
  to: FollowUpStatus,
  opts?: {
    runId?: string | null;
    priority?: number;
    updatedAt?: string;
  },
): QueuedFollowUp | null {
  const placeholders = from.map(() => '?').join(',');
  const update = db.prepare(
    `UPDATE messages
     SET delivery_status = ?,
         delivery_run_id = COALESCE(?, delivery_run_id),
         delivery_priority = COALESCE(?, delivery_priority),
         delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ?
       AND delivery_status IN (${placeholders})`,
  );
  const select = db.prepare(
    `${FOLLOW_UP_SELECT} WHERE chat_jid = ? AND id = ? LIMIT 1`,
  );
  return db.transaction(() => {
    const current = select.get(chatJid, messageId) as
      | Record<string, unknown>
      | undefined;
    if (
      !current ||
      !from.includes(current.delivery_status as 'queued' | 'promoting')
    ) {
      return null;
    }
    const result = update.run(
      to,
      opts?.runId ?? null,
      opts?.priority ?? null,
      opts?.updatedAt ?? new Date().toISOString(),
      chatJid,
      messageId,
      ...from,
    );
    return result.changes === 1 ? normalizeQueuedFollowUpRow(current) : null;
  })();
}

export function claimNextQueuedFollowUp(
  chatJid: string,
  runId: string,
): QueuedFollowUp | null {
  const select = db.prepare(
    `${FOLLOW_UP_SELECT}
     WHERE chat_jid = ? AND delivery_status = 'queued'
     ORDER BY delivery_priority ASC, ingest_sequence ASC
     LIMIT 1`,
  );
  const update = db.prepare(
    `UPDATE messages
     SET delivery_status = 'promoting', delivery_run_id = ?,
         delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ? AND delivery_status = 'queued'`,
  );
  return db.transaction(() => {
    const row = select.get(chatJid) as Record<string, unknown> | undefined;
    if (!row) return null;
    const result = update.run(
      runId,
      new Date().toISOString(),
      chatJid,
      String(row.id),
    );
    return result.changes === 1 ? normalizeQueuedFollowUpRow(row) : null;
  })();
}

/**
 * Atomically snapshot the next durable follow-up turn.
 *
 * All messages waiting in one Session are drained together in the user-visible
 * queue order so a burst received while an Agent loop is active becomes one
 * subsequent Agent turn. A `/steer` changes the active generation, not this
 * batching rule: messages already pending at the cutoff remain in the same
 * next batch. Rows admitted after this transaction are intentionally left for
 * the next snapshot.
 */
export function claimNextQueuedFollowUpBatch(
  chatJid: string,
  runId: string,
): QueuedFollowUp[] {
  const select = db.prepare(
    `${FOLLOW_UP_SELECT}
     WHERE chat_jid = ? AND delivery_status = 'queued'
     ORDER BY delivery_priority ASC, ingest_sequence ASC`,
  );
  const update = db.prepare(
    `UPDATE messages
     SET delivery_status = 'promoting', delivery_run_id = ?,
         delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ? AND delivery_status = 'queued'`,
  );
  return db.transaction(() => {
    const rows = select.all(chatJid) as Array<Record<string, unknown>>;
    if (rows.length === 0) return [];
    const claimed = selectChannelReplyBatch(
      rows.map(normalizeQueuedFollowUpRow),
    );
    const updatedAt = new Date().toISOString();
    for (const item of claimed) {
      const result = update.run(runId, updatedAt, chatJid, item.id);
      if (result.changes !== 1) {
        throw new Error(
          `Failed to claim queued follow-up batch row ${item.id}`,
        );
      }
    }
    return claimed;
  })();
}

export function releaseQueuedFollowUp(
  chatJid: string,
  messageId: string,
  runId: string,
  updatedAt?: string,
): QueuedFollowUp | null {
  return transitionFollowUp(
    chatJid,
    messageId,
    ['queued', 'promoting'],
    'released',
    {
      runId,
      updatedAt,
    },
  );
}

export function releaseQueuedFollowUpBatch(
  items: Array<Pick<QueuedFollowUp, 'chat_jid' | 'id'>>,
  runId: string,
  updatedAt = new Date().toISOString(),
): boolean {
  if (items.length === 0) return false;
  const update = db.prepare(
    `UPDATE messages
     SET delivery_status = 'released', delivery_run_id = ?,
         delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ?
       AND delivery_status IN ('queued', 'promoting')`,
  );
  try {
    return db.transaction(() => {
      for (const item of items) {
        const result = update.run(runId, updatedAt, item.chat_jid, item.id);
        if (result.changes !== 1) {
          throw new Error(`Failed to release follow-up batch row ${item.id}`);
        }
      }
      return true;
    })();
  } catch {
    return false;
  }
}

export function restorePromotingFollowUpBatch(
  items: Array<Pick<QueuedFollowUp, 'chat_jid' | 'id'>>,
): boolean {
  if (items.length === 0) return false;
  const update = db.prepare(
    `UPDATE messages
     SET delivery_status = 'queued', delivery_updated_at = ?
     WHERE chat_jid = ? AND id = ? AND delivery_status = 'promoting'`,
  );
  try {
    return db.transaction(() => {
      const updatedAt = new Date().toISOString();
      for (const item of items) {
        const result = update.run(updatedAt, item.chat_jid, item.id);
        if (result.changes !== 1) {
          throw new Error(`Failed to restore follow-up batch row ${item.id}`);
        }
      }
      return true;
    })();
  } catch {
    return false;
  }
}

export function cancelQueuedFollowUp(
  chatJid: string,
  messageId: string,
  updatedAt?: string,
): QueuedFollowUp | null {
  // A late physical forward root can be durably covered by this note. Once
  // that happens, cancelling only the note would hide both inputs. Treat the
  // pair as already admitted; a cancel that wins before root arrival remains
  // allowed, and the later root is then scheduled normally.
  const coversSubsumedRoot = db
    .prepare(
      `SELECT 1 FROM messages
       WHERE chat_jid = ? AND delivery_status = 'subsumed'
         AND delivery_run_id = ?
       LIMIT 1`,
    )
    .get(chatJid, messageId);
  if (coversSubsumedRoot) return null;
  return transitionFollowUp(
    chatJid,
    messageId,
    ['queued', 'promoting'],
    'cancelled',
    { updatedAt },
  );
}

/**
 * Atomically cancel the durable follow-up cutoff captured by `/break`.
 * Rows arriving after this synchronous transaction are not part of the
 * cutoff and continue through the normal queue. A covered late-forward root
 * is cancelled with its owning note so the audit trail does not leave half a
 * bundle hidden as `subsumed`.
 */
export function cancelQueuedFollowUpsAtCutoff(
  chatJid: string,
  updatedAt = new Date().toISOString(),
): QueuedFollowUp[] {
  return db.transaction(() => {
    const items = listQueuedFollowUps(chatJid);
    if (items.length === 0) return [];
    const cancelQueued = db.prepare(
      `UPDATE messages
       SET delivery_status = 'cancelled', delivery_updated_at = ?
       WHERE chat_jid = ? AND id = ?
         AND delivery_status IN ('queued', 'promoting')`,
    );
    const cancelCoveredRoot = db.prepare(
      `UPDATE messages
       SET delivery_status = 'cancelled', delivery_updated_at = ?
       WHERE chat_jid = ? AND delivery_status = 'subsumed'
         AND delivery_run_id = ?`,
    );
    for (const item of items) {
      const result = cancelQueued.run(updatedAt, chatJid, item.id);
      if (result.changes !== 1) {
        throw new Error(`Failed to cancel follow-up cutoff row ${item.id}`);
      }
      cancelCoveredRoot.run(updatedAt, chatJid, item.id);
    }
    return items;
  })();
}

/**
 * Read the `attachments` JSON column for a single message row, or null
 * if the row is missing (caller treats null as "no persisted state").
 */
export function getMessageAttachments(
  chatJid: string,
  msgId: string,
): string | null {
  const row = db
    .prepare(
      `SELECT attachments FROM messages WHERE id = ? AND chat_jid = ? LIMIT 1`,
    )
    .get(msgId, chatJid) as { attachments: string | null } | undefined;
  if (!row) return null;
  return row.attachments ?? null;
}

/**
 * Update the token_usage field on a specific agent message, or fall back to
 * the most recent agent message without token_usage for the given chat.
 * When msgId is provided, uses precise `WHERE id = ? AND chat_jid = ?` match
 * to avoid race conditions in concurrent scenarios.
 */
export function updateLatestMessageTokenUsage(
  chatJid: string,
  tokenUsage: string,
  msgId?: string,
  costUsd?: number,
): void {
  if (msgId) {
    stmts().updateTokenUsageById.run(
      tokenUsage,
      costUsd ?? null,
      msgId,
      chatJid,
    );
  } else {
    stmts().updateTokenUsageLatest.run(tokenUsage, costUsd ?? null, chatJid);
  }
}

/**
 * Rebuild a message's cumulative usage snapshot from the immutable event
 * ledger. This keeps legacy message consumers accurate when one visible reply
 * receives multiple incremental SDK usage events.
 */
export function rebuildMessageTokenUsageFromLedger(
  chatJid: string,
  groupFolder: string,
  messageId: string,
): void {
  const total = db
    .prepare(
      `SELECT COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(cache_read_input_tokens), 0) AS cacheReadInputTokens,
        COALESCE(SUM(cache_creation_input_tokens), 0) AS cacheCreationInputTokens,
        COALESCE(SUM(reasoning_output_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(provider_estimated_cost_usd), 0) AS costUSD,
        COALESCE(SUM(duration_ms), 0) AS durationMs,
        COALESCE(SUM(num_turns), 0) AS numTurns
       FROM usage_events WHERE group_folder = ? AND message_id = ?`,
    )
    .get(groupFolder, messageId) as Record<string, number>;
  const modelRows = db
    .prepare(
      `SELECT model, COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(cache_read_input_tokens), 0) AS cacheReadInputTokens,
        COALESCE(SUM(cache_creation_input_tokens), 0) AS cacheCreationInputTokens,
        COALESCE(SUM(reasoning_output_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(provider_estimated_cost_usd), 0) AS costUSD
       FROM usage_records WHERE group_folder = ? AND message_id = ?
       GROUP BY model ORDER BY model`,
    )
    .all(groupFolder, messageId) as Array<Record<string, unknown>>;
  const modelUsage = Object.fromEntries(
    modelRows.map((row) => [
      String(row.model),
      {
        inputTokens: Number(row.inputTokens) || 0,
        outputTokens: Number(row.outputTokens) || 0,
        cacheReadInputTokens: Number(row.cacheReadInputTokens) || 0,
        cacheCreationInputTokens: Number(row.cacheCreationInputTokens) || 0,
        reasoningTokens: Number(row.reasoningTokens) || 0,
        costUSD: Number(row.costUSD) || 0,
      },
    ]),
  );
  const tokenUsage = {
    inputTokens: Number(total.inputTokens) || 0,
    outputTokens: Number(total.outputTokens) || 0,
    cacheReadInputTokens: Number(total.cacheReadInputTokens) || 0,
    cacheCreationInputTokens: Number(total.cacheCreationInputTokens) || 0,
    reasoningTokens: Number(total.reasoningTokens) || 0,
    costUSD: Number(total.costUSD) || 0,
    durationMs: Number(total.durationMs) || 0,
    numTurns: Number(total.numTurns) || 0,
    modelUsage,
  };
  updateLatestMessageTokenUsage(
    chatJid,
    JSON.stringify(tokenUsage),
    messageId,
    tokenUsage.costUSD,
  );
}

/**
 * Get a local timezone date string (YYYY-MM-DD) from a Date or ISO string.
 */
function toLocalDateString(date?: Date | string): string {
  const d = date ? new Date(date) : new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getUsageDateWindow(
  days: number,
  now: Date = new Date(),
): { from: string; to: string; days: number; timezone: string } {
  const normalizedDays = Math.min(Math.max(Math.trunc(days) || 1, 1), 365);
  const to = new Date(now);
  const from = new Date(now);
  from.setHours(12, 0, 0, 0);
  from.setDate(from.getDate() - (normalizedDays - 1));
  return {
    from: toLocalDateString(from),
    to: toLocalDateString(to),
    days: normalizedDays,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
}

export interface UsageModelRecordInput {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  reasoningTokens?: number;
  providerEstimatedCostUSD: number;
  billedCostUSD: number;
}

export interface UsagePricingBucketTotals {
  bucketStart: string;
  bucketEnd: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  reasoningTokens: number;
}

export function getRecordedUsageEventCost(
  eventId: string,
): { providerEstimatedCostUSD: number; billedCostUSD: number } | null {
  const row = db
    .prepare(
      `SELECT provider_estimated_cost_usd AS providerEstimatedCostUSD,
        billed_cost_usd AS billedCostUSD
       FROM usage_events WHERE event_id = ? LIMIT 1`,
    )
    .get(eventId) as Record<string, number> | undefined;
  return row
    ? {
        providerEstimatedCostUSD: Number(row.providerEstimatedCostUSD) || 0,
        billedCostUSD: Number(row.billedCostUSD) || 0,
      }
    : null;
}

/**
 * Return the existing raw-model usage in Kaboo's UTC 30-minute pricing bucket.
 * Cost is intentionally excluded: callers recompute both the old and new
 * bucket headline from tokens so an SDK-reported legacy cost cannot influence
 * Kaboo-aligned accounting.
 */
export function getUsagePricingBucketTotals(input: {
  userId: string;
  groupFolder: string;
  source: string;
  model: string;
  createdAt: string;
}): UsagePricingBucketTotals {
  const timestamp = new Date(input.createdAt);
  const safeTimestamp = Number.isFinite(timestamp.getTime())
    ? timestamp
    : new Date();
  const bucketStartMs =
    Math.floor(safeTimestamp.getTime() / (30 * 60 * 1000)) * (30 * 60 * 1000);
  const bucketStart = new Date(bucketStartMs).toISOString();
  const bucketEnd = new Date(bucketStartMs + 30 * 60 * 1000).toISOString();
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(cache_read_input_tokens), 0) AS cacheReadInputTokens,
        COALESCE(SUM(cache_creation_input_tokens), 0) AS cacheCreationInputTokens,
        COALESCE(SUM(reasoning_output_tokens), 0) AS reasoningTokens
       FROM usage_records
       WHERE user_id = ? AND group_folder = ? AND source = ? AND model = ?
         AND created_at >= ? AND created_at < ?`,
    )
    .get(
      input.userId,
      input.groupFolder,
      input.source,
      input.model,
      bucketStart,
      bucketEnd,
    ) as Record<string, number>;
  return {
    bucketStart,
    bucketEnd,
    inputTokens: Number(row.inputTokens) || 0,
    outputTokens: Number(row.outputTokens) || 0,
    cacheReadInputTokens: Number(row.cacheReadInputTokens) || 0,
    cacheCreationInputTokens: Number(row.cacheCreationInputTokens) || 0,
    reasoningTokens: Number(row.reasoningTokens) || 0,
  };
}

export interface UsageEventRecordInput {
  eventId: string;
  userId: string;
  groupFolder: string;
  agentId?: string | null;
  messageId?: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  reasoningTokens?: number;
  providerEstimatedCostUSD: number;
  billedCostUSD: number;
  durationMs?: number;
  numTurns?: number;
  source?: string;
  createdAt?: string;
  models: UsageModelRecordInput[];
  /** Update the quota/billing period ledgers in the same transaction. */
  trackBillingUsage?: boolean;
  /** Atomically deduct the already-rated billedCostUSD from the user wallet. */
  chargeBalance?: boolean;
}

/**
 * Persist one logical Agent run and all of its per-model calls atomically.
 * Replaying the same eventId is a no-op, including quota counters.
 */
export function recordUsageEventBatch(input: UsageEventRecordInput): {
  inserted: boolean;
} {
  if (!input.eventId.trim()) throw new Error('usage eventId is required');
  if (!input.userId.trim()) throw new Error('usage userId is required');
  if (!input.groupFolder.trim())
    throw new Error('usage groupFolder is required');

  const nonNegative = (value: number | undefined) => {
    const numeric = value ?? 0;
    return Number.isFinite(numeric) ? Math.max(0, numeric) : 0;
  };
  const createdAt = input.createdAt || new Date().toISOString();
  const localDate = toLocalDateString(createdAt);
  const source = input.source?.trim() || 'agent';
  const models = input.models.length
    ? input.models
    : [
        {
          model: 'unknown',
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          cacheReadInputTokens: input.cacheReadInputTokens,
          cacheCreationInputTokens: input.cacheCreationInputTokens,
          reasoningTokens: input.reasoningTokens,
          providerEstimatedCostUSD: input.providerEstimatedCostUSD,
          billedCostUSD: input.billedCostUSD,
        },
      ];

  return db.transaction(() => {
    const eventInsert = db
      .prepare(
        `INSERT OR IGNORE INTO usage_events (
          event_id, user_id, group_folder, agent_id, message_id,
          input_tokens, output_tokens, cache_read_input_tokens,
          cache_creation_input_tokens, reasoning_output_tokens,
          provider_estimated_cost_usd,
          billed_cost_usd, duration_ms, num_turns, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId,
        input.userId,
        input.groupFolder,
        input.agentId ?? null,
        input.messageId ?? null,
        nonNegative(input.inputTokens),
        nonNegative(input.outputTokens),
        nonNegative(input.cacheReadInputTokens),
        nonNegative(input.cacheCreationInputTokens),
        nonNegative(input.reasoningTokens),
        nonNegative(input.providerEstimatedCostUSD),
        nonNegative(input.billedCostUSD),
        nonNegative(input.durationMs ?? 0),
        nonNegative(input.numTurns ?? 0),
        source,
        createdAt,
      );

    if (eventInsert.changes === 0) return { inserted: false };

    for (const modelUsage of models) {
      const model = modelUsage.model.trim() || 'unknown';
      const estimated = nonNegative(modelUsage.providerEstimatedCostUSD);
      const billed = nonNegative(modelUsage.billedCostUSD);
      stmts().insertUsageInsert.run(
        crypto.randomUUID(),
        input.eventId,
        input.userId,
        input.groupFolder,
        input.agentId ?? null,
        input.messageId ?? null,
        model,
        nonNegative(modelUsage.inputTokens),
        nonNegative(modelUsage.outputTokens),
        nonNegative(modelUsage.cacheReadInputTokens),
        nonNegative(modelUsage.cacheCreationInputTokens),
        nonNegative(modelUsage.reasoningTokens),
        estimated,
        estimated,
        billed,
        nonNegative(input.durationMs ?? 0),
        nonNegative(input.numTurns ?? 0),
        source,
        localDate,
        createdAt,
      );
      stmts().insertUsageUpsert.run(
        input.userId,
        model,
        localDate,
        nonNegative(modelUsage.inputTokens),
        nonNegative(modelUsage.outputTokens),
        nonNegative(modelUsage.cacheReadInputTokens),
        nonNegative(modelUsage.cacheCreationInputTokens),
        nonNegative(modelUsage.reasoningTokens),
        estimated,
      );
    }

    if (input.trackBillingUsage) {
      const d = new Date(createdAt);
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const billableInput =
        nonNegative(input.inputTokens) +
        nonNegative(input.cacheReadInputTokens) +
        nonNegative(input.cacheCreationInputTokens);
      const billableOutput =
        nonNegative(input.outputTokens) + nonNegative(input.reasoningTokens);
      incrementUsageBoth(
        input.userId,
        month,
        localDate,
        billableInput,
        billableOutput,
        nonNegative(input.billedCostUSD),
      );
    }

    if (input.chargeBalance && nonNegative(input.billedCostUSD) > 0) {
      adjustUserBalance(
        input.userId,
        -nonNegative(input.billedCostUSD),
        'deduction',
        'AI 调用消费扣费',
        'usage_event',
        input.eventId,
        null,
        `usage_event_${input.eventId}`,
        {
          source: 'usage_charge',
          operatorType: 'system',
          notes: `用量事件消费扣费: ${input.eventId}`,
          allowNegative: true,
        },
      );
    }

    return { inserted: true };
  })();
}

export interface UsageQueryFilters {
  from: string;
  to: string;
  userId?: string;
  model?: string;
  agentId?: string;
  groupFolder?: string;
  source?: string;
}

function buildUsageWhere(filters: UsageQueryFilters): {
  sql: string;
  params: unknown[];
} {
  const conditions = ['r.usage_date >= ?', 'r.usage_date <= ?'];
  const params: unknown[] = [filters.from, filters.to];
  const add = (column: string, value?: string) => {
    if (!value) return;
    conditions.push(`${column} = ?`);
    params.push(value);
  };
  add('r.user_id', filters.userId);
  add('r.model', filters.model);
  if (filters.agentId === '__main__') {
    conditions.push('r.agent_id IS NULL');
  } else {
    add('r.agent_id', filters.agentId);
  }
  add('r.group_folder', filters.groupFolder);
  add('r.source', filters.source);
  return { sql: conditions.join(' AND '), params };
}

export interface UsageAttributionItem {
  key: string;
  name: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  providerEstimatedCostUSD: number;
  billedCostUSD: number;
  runCount: number;
  modelCallCount: number;
}

export function getUsageAnalytics(filters: UsageQueryFilters): {
  summary: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    reasoningTokens: number;
    totalTokens: number;
    providerEstimatedCostUSD: number;
    billedCostUSD: number;
    runCount: number;
    modelCallCount: number;
    activeDays: number;
  };
  breakdown: Array<{
    date: string;
    model: string;
    user_id: string;
    agent_id: string | null;
    group_folder: string;
    source: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_creation_tokens: number;
    reasoning_tokens: number;
    provider_estimated_cost_usd: number;
    cost_usd: number;
    billed_cost_usd: number;
    run_count: number;
    model_call_count: number;
  }>;
  daily: Array<{
    date: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_creation_tokens: number;
    reasoning_tokens: number;
    provider_estimated_cost_usd: number;
    cost_usd: number;
    billed_cost_usd: number;
    run_count: number;
    model_call_count: number;
  }>;
  attributions: {
    models: UsageAttributionItem[];
    agents: UsageAttributionItem[];
    workspaces: UsageAttributionItem[];
    sources: UsageAttributionItem[];
  };
} {
  const where = buildUsageWhere(filters);
  const aggregateSelect = `
    COALESCE(SUM(r.input_tokens), 0) AS input_tokens,
    COALESCE(SUM(r.output_tokens), 0) AS output_tokens,
    COALESCE(SUM(r.cache_read_input_tokens), 0) AS cache_read_tokens,
    COALESCE(SUM(r.cache_creation_input_tokens), 0) AS cache_creation_tokens,
    COALESCE(SUM(r.reasoning_output_tokens), 0) AS reasoning_tokens,
    COALESCE(SUM(r.provider_estimated_cost_usd), 0) AS provider_cost,
    COALESCE(SUM(r.billed_cost_usd), 0) AS billed_cost,
    COUNT(DISTINCT r.event_id) AS run_count,
    COUNT(*) AS model_call_count`;
  const summaryRow = db
    .prepare(
      `SELECT ${aggregateSelect},
        COUNT(DISTINCT r.usage_date) AS active_days
       FROM usage_records r WHERE ${where.sql}`,
    )
    .get(...where.params) as Record<string, number>;

  const breakdown = db
    .prepare(
      `SELECT r.usage_date AS date, r.model, r.user_id,
        r.agent_id, r.group_folder, r.source, ${aggregateSelect}
       FROM usage_records r WHERE ${where.sql}
       GROUP BY r.usage_date, r.model, r.user_id,
         r.agent_id, r.group_folder, r.source
       ORDER BY date ASC, r.model ASC`,
    )
    .all(...where.params)
    .map((row: any) => ({
      date: String(row.date),
      model: String(row.model),
      user_id: String(row.user_id),
      agent_id: row.agent_id == null ? null : String(row.agent_id),
      group_folder: String(row.group_folder),
      source: String(row.source),
      input_tokens: Number(row.input_tokens) || 0,
      output_tokens: Number(row.output_tokens) || 0,
      cache_read_tokens: Number(row.cache_read_tokens) || 0,
      cache_creation_tokens: Number(row.cache_creation_tokens) || 0,
      reasoning_tokens: Number(row.reasoning_tokens) || 0,
      provider_estimated_cost_usd: Number(row.provider_cost) || 0,
      cost_usd: Number(row.provider_cost) || 0,
      billed_cost_usd: Number(row.billed_cost) || 0,
      run_count: Number(row.run_count) || 0,
      model_call_count: Number(row.model_call_count) || 0,
    }));

  const daily = db
    .prepare(
      `SELECT r.usage_date AS date, ${aggregateSelect}
       FROM usage_records r WHERE ${where.sql}
       GROUP BY r.usage_date
       ORDER BY date ASC`,
    )
    .all(...where.params)
    .map((row: any) => ({
      date: String(row.date),
      input_tokens: Number(row.input_tokens) || 0,
      output_tokens: Number(row.output_tokens) || 0,
      cache_read_tokens: Number(row.cache_read_tokens) || 0,
      cache_creation_tokens: Number(row.cache_creation_tokens) || 0,
      reasoning_tokens: Number(row.reasoning_tokens) || 0,
      provider_estimated_cost_usd: Number(row.provider_cost) || 0,
      cost_usd: Number(row.provider_cost) || 0,
      billed_cost_usd: Number(row.billed_cost) || 0,
      run_count: Number(row.run_count) || 0,
      model_call_count: Number(row.model_call_count) || 0,
    }));

  const attribution = (
    column: 'model' | 'agent_id' | 'group_folder' | 'source',
  ): UsageAttributionItem[] => {
    const keyExpression =
      column === 'agent_id'
        ? `COALESCE(CAST(r.agent_id AS TEXT), '__main__')`
        : `COALESCE(CAST(r.${column} AS TEXT), 'unassigned')`;
    const nameExpression =
      column === 'agent_id'
        ? `COALESCE(
            (SELECT a.name FROM agents a WHERE a.id = r.agent_id LIMIT 1),
            (SELECT ap.name FROM agent_profiles ap WHERE ap.id = r.agent_id LIMIT 1),
            CAST(r.agent_id AS TEXT), 'Sanshi AI')`
        : column === 'group_folder'
          ? `COALESCE(
              (SELECT rg.name FROM registered_groups rg
               WHERE rg.folder = r.group_folder LIMIT 1),
              CAST(r.group_folder AS TEXT), 'unassigned')`
          : `COALESCE(CAST(r.${column} AS TEXT), 'unassigned')`;
    const rows = db
      .prepare(
        `SELECT ${keyExpression} AS key,
          ${nameExpression} AS name,
          ${aggregateSelect}
         FROM usage_records r WHERE ${where.sql}
         GROUP BY r.${column}
         ORDER BY provider_cost DESC, key ASC`,
      )
      .all(...where.params) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const input = Number(row.input_tokens) || 0;
      const output = Number(row.output_tokens) || 0;
      const cacheRead = Number(row.cache_read_tokens) || 0;
      const cacheCreation = Number(row.cache_creation_tokens) || 0;
      const reasoning = Number(row.reasoning_tokens) || 0;
      const key = String(row.key);
      return {
        key,
        name: String(row.name || key),
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        cacheCreationTokens: cacheCreation,
        reasoningTokens: reasoning,
        totalTokens: input + output + cacheRead + cacheCreation + reasoning,
        providerEstimatedCostUSD: Number(row.provider_cost) || 0,
        billedCostUSD: Number(row.billed_cost) || 0,
        runCount: Number(row.run_count) || 0,
        modelCallCount: Number(row.model_call_count) || 0,
      };
    });
  };

  const inputTokens = Number(summaryRow.input_tokens) || 0;
  const outputTokens = Number(summaryRow.output_tokens) || 0;
  const cacheReadTokens = Number(summaryRow.cache_read_tokens) || 0;
  const cacheCreationTokens = Number(summaryRow.cache_creation_tokens) || 0;
  const reasoningTokens = Number(summaryRow.reasoning_tokens) || 0;
  return {
    summary: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      reasoningTokens,
      totalTokens:
        inputTokens +
        outputTokens +
        cacheReadTokens +
        cacheCreationTokens +
        reasoningTokens,
      providerEstimatedCostUSD: Number(summaryRow.provider_cost) || 0,
      billedCostUSD: Number(summaryRow.billed_cost) || 0,
      runCount: Number(summaryRow.run_count) || 0,
      modelCallCount: Number(summaryRow.model_call_count) || 0,
      activeDays: Number(summaryRow.active_days) || 0,
    },
    breakdown,
    daily,
    attributions: {
      models: attribution('model'),
      agents: attribution('agent_id'),
      workspaces: attribution('group_folder'),
      sources: attribution('source'),
    },
  };
}

export function getUsageModelsForFilters(filters: UsageQueryFilters): string[] {
  const where = buildUsageWhere({ ...filters, model: undefined });
  return (
    db
      .prepare(
        `SELECT DISTINCT r.model FROM usage_records r
         WHERE ${where.sql} ORDER BY r.model`,
      )
      .all(...where.params) as Array<{ model: string }>
  ).map((row) => row.model);
}

export function getUsageRecordsPage(
  filters: UsageQueryFilters,
  page: number,
  pageSize: number,
): { records: Array<Record<string, unknown>>; total: number } {
  const where = buildUsageWhere(filters);
  const safePage = Math.max(1, Math.trunc(page) || 1);
  // Public JSON routes cap this at 500. The higher internal ceiling is used by
  // the authenticated CSV export to avoid silently truncating downloads.
  const safePageSize = Math.min(
    Math.max(1, Math.trunc(pageSize) || 50),
    100_000,
  );
  const total = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS count FROM usage_records r WHERE ${where.sql}`,
        )
        .get(...where.params) as { count: number }
    ).count,
  );
  const records = db
    .prepare(
      `SELECT r.event_id AS eventId, r.user_id AS userId,
        r.group_folder AS groupFolder, r.agent_id AS agentId,
        r.message_id AS messageId, r.model,
        r.input_tokens AS inputTokens, r.output_tokens AS outputTokens,
        r.cache_read_input_tokens AS cacheReadTokens,
        r.cache_creation_input_tokens AS cacheCreationTokens,
        r.reasoning_output_tokens AS reasoningTokens,
        r.provider_estimated_cost_usd AS providerEstimatedCostUSD,
        r.billed_cost_usd AS billedCostUSD, r.duration_ms AS durationMs,
        r.num_turns AS numTurns, r.source, r.created_at AS createdAt
       FROM usage_records r WHERE ${where.sql}
       ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...where.params, safePageSize, (safePage - 1) * safePageSize) as Array<
    Record<string, unknown>
  >;
  return { records, total };
}

/**
 * Get list of users that have usage data.
 */
export function getUsageUsers(): Array<{ id: string; username: string }> {
  const rows = db
    .prepare(
      `
    SELECT DISTINCT r.user_id as id, COALESCE(u.username, r.user_id) as username
    FROM usage_records r
    LEFT JOIN users u ON u.id = r.user_id
    ORDER BY u.username
  `,
    )
    .all() as Array<{ id: string; username: string }>;
  return rows;
}

export function getNewMessages(
  jids: string[],
  cursor: MessageCursor,
): { messages: NewMessage[]; newCursor: MessageCursor } {
  if (jids.length === 0) return { messages: [], newCursor: cursor };

  const resolvedCursor = resolveMessageCursorSequence(cursor);
  const rawRows = getNewMessagesStmt(jids.length).all(
    resolvedCursor.sequence,
    ...jids,
  ) as NewMessage[];
  const rows = rawRows.map((r) => normalizeMessageRow(r));
  const last = rows[rows.length - 1];
  return {
    messages: rows,
    newCursor: last
      ? {
          timestamp: last.timestamp,
          id: last.id,
          sequence: last.ingest_sequence,
        }
      : resolvedCursor,
  };
}

export function getMessagesSince(
  chatJid: string,
  cursor: MessageCursor,
): NewMessage[] {
  const resolvedCursor = resolveMessageCursorSequence(cursor, chatJid);
  const rows = stmts().getMessagesSince.all(
    chatJid,
    resolvedCursor.sequence,
  ) as NewMessage[];
  return rows.map((row) => normalizeMessageRow(row));
}

/**
 * Upgrade a legacy `(timestamp,id)` cursor to the immutable host sequence.
 * Exact message identity is authoritative. If the old anchor was deleted or
 * malformed, replay from zero rather than guessing from a provider clock and
 * silently losing work.
 */
export function resolveMessageCursorSequence(
  cursor: MessageCursor,
  chatJid?: string,
): MessageCursor & { sequence: number } {
  if (
    typeof cursor.sequence === 'number' &&
    Number.isSafeInteger(cursor.sequence) &&
    cursor.sequence >= 0
  ) {
    return { ...cursor, sequence: cursor.sequence };
  }

  let row: { sequence: number } | undefined;
  if (cursor.id) {
    if (chatJid) {
      row = db
        .prepare(
          `SELECT sequence FROM message_ingest_sequences
           WHERE chat_jid = ? AND message_id = ?`,
        )
        .get(chatJid, cursor.id) as { sequence: number } | undefined;
    } else {
      row = db
        .prepare(
          `SELECT seq.sequence
           FROM message_ingest_sequences seq
           JOIN messages m
             ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
           WHERE m.id = ? AND m.timestamp = ?
           ORDER BY seq.sequence DESC
           LIMIT 1`,
        )
        .get(cursor.id, cursor.timestamp) as { sequence: number } | undefined;
    }
  }
  return { ...cursor, sequence: row?.sequence ?? 0 };
}

/** Exact stable cursor for a persisted message, used by immediate Web paths. */
export function getMessageCursor(
  chatJid: string,
  messageId: string,
): MessageCursor | null {
  const row = db
    .prepare(
      `SELECT m.timestamp, seq.sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid = ? AND m.id = ?`,
    )
    .get(chatJid, messageId) as
    | { timestamp: string; sequence: number }
    | undefined;
  return row
    ? { timestamp: row.timestamp, id: messageId, sequence: row.sequence }
    : null;
}

type CreateTaskInput = Omit<
  ScheduledTask,
  'last_run' | 'last_result' | 'revision' | 'updated_at' | 'deleted_at'
> &
  Partial<Pick<ScheduledTask, 'revision' | 'updated_at' | 'deleted_at'>>;

export function createTask(task: CreateTaskInput): void {
  const updatedAt = task.updated_at ?? task.created_at;
  db.prepare(
    `
    INSERT INTO scheduled_tasks (id, group_folder, chat_jid, prompt, schedule_type, schedule_value, context_mode, execution_type, script_command, execution_mode, next_run, status, created_at, created_by, notify_channels, revision, updated_at, deleted_at, delivery_route_jid, run_location, catchup_policy)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    task.id,
    task.group_folder,
    task.chat_jid,
    toUtf8String(task.prompt, 'scheduled_tasks.prompt'),
    task.schedule_type,
    task.schedule_value,
    task.context_mode || 'isolated',
    task.execution_type || 'agent',
    task.script_command == null
      ? null
      : toUtf8String(task.script_command, 'scheduled_tasks.script_command'),
    task.execution_mode ?? null,
    task.next_run,
    task.status,
    task.created_at,
    task.created_by ?? null,
    task.notify_channels != null ? JSON.stringify(task.notify_channels) : null,
    task.revision ?? 1,
    updatedAt,
    task.deleted_at ?? null,
    // Fall back to chat_jid so a caller that has no concrete route still records
    // an explicit binding rather than leaving execution to re-derive one.
    task.delivery_route_jid ?? task.chat_jid,
    // 【T04】运行位置与补跑策略（缺省 cloud/last——旧调用方零改动）
    (task as { run_location?: 'cloud' | 'device' }).run_location ?? 'cloud',
    (task as { catchup_policy?: 'last' | 'all' }).catchup_policy ?? 'last',
  );
}

/** Parse notify_channels from JSON string stored in DB and normalize new fields */
function mapTaskRow(row: unknown): ScheduledTask {
  const r = row as any;
  if (typeof r.notify_channels === 'string') {
    try {
      r.notify_channels = JSON.parse(r.notify_channels);
    } catch {
      r.notify_channels = null;
    }
  } else if (r.notify_channels === undefined) {
    r.notify_channels = null;
  }
  // Normalize new nullable fields
  if (r.execution_mode === undefined) r.execution_mode = null;
  if (r.workspace_jid === undefined) r.workspace_jid = null;
  if (r.workspace_folder === undefined) r.workspace_folder = null;
  if (!Number.isInteger(r.revision) || r.revision < 1) r.revision = 1;
  if (!r.updated_at) r.updated_at = r.created_at;
  if (r.deleted_at === undefined) r.deleted_at = null;
  // Rows written before the column existed behave as if bound to chat_jid,
  // which is the route they actually used.
  if (r.delivery_route_jid === undefined || r.delivery_route_jid === null) {
    r.delivery_route_jid = r.chat_jid ?? null;
  }
  // Defensive: legacy BLOB cells in TEXT-affinity columns come back as Buffer.
  r.prompt = toUtf8String(r.prompt);
  if (r.script_command !== undefined)
    r.script_command = toUtf8StringOrNull(r.script_command);
  return r as ScheduledTask;
}

export function getTaskById(id: string): ScheduledTask | undefined {
  const row = db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id);
  return row ? mapTaskRow(row) : undefined;
}

export function getAllTasks(): ScheduledTask[] {
  return db
    .prepare(
      'SELECT * FROM scheduled_tasks WHERE deleted_at IS NULL ORDER BY created_at DESC',
    )
    .all()
    .map(mapTaskRow);
}

export function getDeletedTasks(): ScheduledTask[] {
  return db
    .prepare(
      'SELECT * FROM scheduled_tasks WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC',
    )
    .all()
    .map(mapTaskRow);
}

export interface WorkspaceTaskRebuildPause {
  groupFolder: string;
  tasks: Array<{
    id: string;
    originalStatus: ScheduledTask['status'];
    originalNextRun: string | null;
    preparedRevision: number;
  }>;
  activeRunIds: string[];
}

/**
 * Freeze every runnable task definition before workspace rebuild performs its
 * first await. Completed tasks cannot run, and genuinely parsing tasks must
 * keep their revision so an in-flight parser is not orphaned if rebuild later
 * rolls back. Failure recovery restores changed rows with CAS.
 */
export function pauseWorkspaceTasksForRebuild(
  groupFolder: string,
): WorkspaceTaskRebuildPause {
  return db
    .transaction((): WorkspaceTaskRebuildPause => {
      const tasks = db
        .prepare(
          `SELECT * FROM scheduled_tasks
           WHERE group_folder = ? AND deleted_at IS NULL
           ORDER BY id`,
        )
        .all(groupFolder)
        .map(mapTaskRow);
      const now = new Date().toISOString();
      const pause = db.prepare(
        `UPDATE scheduled_tasks
         SET status = 'parsing', next_run = NULL, running_until = NULL,
             runner_id = NULL, revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
      );
      const snapshots: WorkspaceTaskRebuildPause['tasks'] = [];
      for (const task of tasks) {
        if (task.status === 'completed' || task.status === 'parsing') continue;
        const result = pause.run(now, task.id, task.revision);
        if (result.changes !== 1) {
          throw new Error(
            `Scheduled task changed while preparing workspace rebuild: ${task.id}`,
          );
        }
        snapshots.push({
          id: task.id,
          originalStatus: task.status,
          originalNextRun: task.next_run,
          preparedRevision: task.revision + 1,
        });
      }
      const activeRunIds = (
        db
          .prepare(
            `SELECT tr.id
             FROM task_runs tr
             JOIN scheduled_tasks st ON st.id = tr.task_id
             WHERE st.group_folder = ?
               AND (
                 tr.status IN ('queued','running','retry_wait')
                 OR (
                   tr.status = 'delivered'
                   AND json_valid(tr.definition_snapshot)
                   AND json_extract(
                     tr.definition_snapshot,
                     '$.context_mode'
                   ) = 'group'
                 )
               )
             ORDER BY tr.created_at, tr.id`,
          )
          .all(groupFolder) as Array<{ id: string }>
      ).map((row) => row.id);
      return { groupFolder, tasks: snapshots, activeRunIds };
    })
    .immediate();
}

/**
 * Best-effort CAS rollback for the preparatory task pause. A concurrent task
 * edit wins rather than being overwritten by rebuild failure recovery.
 */
export function restoreWorkspaceTasksAfterFailedRebuild(
  pause: WorkspaceTaskRebuildPause,
): { restored: string[]; conflicts: string[] } {
  return db
    .transaction(() => {
      const restored: string[] = [];
      const conflicts: string[] = [];
      const now = new Date().toISOString();
      const restore = db.prepare(
        `UPDATE scheduled_tasks
         SET status = ?, next_run = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
      );
      for (const task of pause.tasks) {
        const result = restore.run(
          task.originalStatus,
          task.originalNextRun,
          now,
          task.id,
          task.preparedRevision,
        );
        if (result.changes === 1) restored.push(task.id);
        else conflicts.push(task.id);
      }
      return { restored, conflicts };
    })
    .immediate();
}

export function updateTask(
  id: string,
  updates: Partial<
    Pick<
      ScheduledTask,
      | 'prompt'
      | 'schedule_type'
      | 'schedule_value'
      | 'context_mode'
      | 'execution_type'
      | 'execution_mode'
      | 'script_command'
      | 'next_run'
      | 'status'
      | 'notify_channels'
      | 'chat_jid'
      | 'delivery_route_jid'
      | 'group_folder'
    >
  >,
): void {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.prompt !== undefined) {
    fields.push('prompt = ?');
    values.push(toUtf8String(updates.prompt, 'scheduled_tasks.prompt'));
  }
  if (updates.schedule_type !== undefined) {
    fields.push('schedule_type = ?');
    values.push(updates.schedule_type);
  }
  if (updates.schedule_value !== undefined) {
    fields.push('schedule_value = ?');
    values.push(updates.schedule_value);
  }
  if (updates.context_mode !== undefined) {
    fields.push('context_mode = ?');
    values.push(updates.context_mode);
  }
  if (updates.execution_type !== undefined) {
    fields.push('execution_type = ?');
    values.push(updates.execution_type);
  }
  if (updates.execution_mode !== undefined) {
    fields.push('execution_mode = ?');
    values.push(updates.execution_mode);
  }
  if (updates.script_command !== undefined) {
    fields.push('script_command = ?');
    values.push(
      updates.script_command == null
        ? null
        : toUtf8String(
            updates.script_command,
            'scheduled_tasks.script_command',
          ),
    );
  }
  if (updates.next_run !== undefined) {
    fields.push('next_run = ?');
    values.push(updates.next_run);
  }
  if (updates.status !== undefined) {
    fields.push('status = ?');
    values.push(updates.status);
  }
  if (updates.notify_channels !== undefined) {
    fields.push('notify_channels = ?');
    values.push(
      updates.notify_channels != null
        ? JSON.stringify(updates.notify_channels)
        : null,
    );
  }
  if (updates.chat_jid !== undefined) {
    fields.push('chat_jid = ?');
    values.push(updates.chat_jid);
  }
  if (updates.delivery_route_jid !== undefined) {
    fields.push('delivery_route_jid = ?');
    values.push(updates.delivery_route_jid);
  }
  if (updates.group_folder !== undefined) {
    fields.push('group_folder = ?');
    values.push(updates.group_folder);
  }

  if (fields.length === 0) return;

  fields.push('revision = revision + 1');
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());

  values.push(id);
  db.prepare(
    `UPDATE scheduled_tasks SET ${fields.join(', ')} WHERE id = ? AND deleted_at IS NULL`,
  ).run(...values);
}

export type TaskRevisionMutationResult =
  | { status: 'updated'; task: ScheduledTask }
  | { status: 'conflict'; task: ScheduledTask }
  | { status: 'not_found' };

export type TaskSoftDeleteMutationResult =
  | TaskRevisionMutationResult
  | { status: 'active_run'; task: ScheduledTask; run: TaskRun };

export type TaskPermanentDeleteMutationResult =
  | { status: 'deleted'; task_ids: string[] }
  | { status: 'conflict'; task: ScheduledTask }
  | { status: 'not_deleted'; task: ScheduledTask }
  | { status: 'active_run'; task: ScheduledTask; run: TaskRun }
  | { status: 'not_found'; task_id: string };

/**
 * Optimistic mutation used by V2 REST/MCP callers. Legacy updateTask remains
 * available while all in-process clients migrate to this contract.
 */
export function updateTaskWithRevision(
  id: string,
  expectedRevision: number,
  updates: Parameters<typeof updateTask>[1],
): TaskRevisionMutationResult {
  const current = getTaskById(id);
  if (!current || current.deleted_at) return { status: 'not_found' };
  if (current.revision !== expectedRevision) {
    return { status: 'conflict', task: current };
  }

  const fields: string[] = [];
  const values: unknown[] = [];
  const pushText = (field: string, value: unknown) => {
    fields.push(`${field} = ?`);
    values.push(value);
  };
  if (updates.prompt !== undefined)
    pushText('prompt', toUtf8String(updates.prompt, 'scheduled_tasks.prompt'));
  if (updates.schedule_type !== undefined)
    pushText('schedule_type', updates.schedule_type);
  if (updates.schedule_value !== undefined)
    pushText('schedule_value', updates.schedule_value);
  if (updates.context_mode !== undefined)
    pushText('context_mode', updates.context_mode);
  if (updates.execution_type !== undefined)
    pushText('execution_type', updates.execution_type);
  if (updates.execution_mode !== undefined)
    pushText('execution_mode', updates.execution_mode);
  if (updates.script_command !== undefined) {
    pushText(
      'script_command',
      updates.script_command == null
        ? null
        : toUtf8String(
            updates.script_command,
            'scheduled_tasks.script_command',
          ),
    );
  }
  if (updates.next_run !== undefined) pushText('next_run', updates.next_run);
  if (updates.status !== undefined) pushText('status', updates.status);
  if (updates.notify_channels !== undefined) {
    pushText(
      'notify_channels',
      updates.notify_channels == null
        ? null
        : JSON.stringify(updates.notify_channels),
    );
  }
  if (updates.chat_jid !== undefined) pushText('chat_jid', updates.chat_jid);
  if (updates.delivery_route_jid !== undefined)
    pushText('delivery_route_jid', updates.delivery_route_jid);
  if (updates.group_folder !== undefined)
    pushText('group_folder', updates.group_folder);

  if (fields.length === 0) return { status: 'updated', task: current };
  fields.push('revision = revision + 1', 'updated_at = ?');
  values.push(new Date().toISOString(), id, expectedRevision);
  const result = db
    .prepare(
      `UPDATE scheduled_tasks SET ${fields.join(', ')}
       WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
    )
    .run(...values);
  const latest = getTaskById(id);
  if (result.changes === 1 && latest)
    return { status: 'updated', task: latest };
  if (!latest || latest.deleted_at) return { status: 'not_found' };
  return { status: 'conflict', task: latest };
}

export function softDeleteTaskWithRevision(
  id: string,
  expectedRevision: number,
): TaskSoftDeleteMutationResult {
  return db
    .transaction((): TaskSoftDeleteMutationResult => {
      const current = getTaskById(id);
      if (!current || current.deleted_at) return { status: 'not_found' };
      if (current.revision !== expectedRevision) {
        return { status: 'conflict', task: current };
      }
      const activeRun = getActiveTaskRunForTask(id);
      if (activeRun) {
        return { status: 'active_run', task: current, run: activeRun };
      }
      const now = new Date().toISOString();
      const result = db
        .prepare(
          `UPDATE scheduled_tasks
           SET deleted_at = ?, status = 'paused', next_run = NULL,
               revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ? AND deleted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM task_runs
               WHERE task_id = scheduled_tasks.id
                 AND status IN ('queued','running','retry_wait')
             )`,
        )
        .run(now, now, id, expectedRevision);
      const latest = getTaskById(id);
      if (result.changes === 1 && latest) {
        return { status: 'updated', task: latest };
      }
      if (!latest || latest.deleted_at) return { status: 'not_found' };
      const racedRun = getActiveTaskRunForTask(id);
      if (racedRun) {
        return { status: 'active_run', task: latest, run: racedRun };
      }
      return { status: 'conflict', task: latest };
    })
    .immediate();
}

/** Restore only the definition/history; the user must explicitly resume it. */
export function restoreTaskWithRevision(
  id: string,
  expectedRevision: number,
): TaskRevisionMutationResult {
  return db
    .transaction((): TaskRevisionMutationResult => {
      const current = getTaskById(id);
      if (!current) return { status: 'not_found' };
      if (current.revision !== expectedRevision) {
        return { status: 'conflict', task: current };
      }
      if (!current.deleted_at) return { status: 'updated', task: current };
      const now = new Date().toISOString();
      const result = db
        .prepare(
          `UPDATE scheduled_tasks
           SET deleted_at = NULL, status = 'paused', next_run = NULL,
               revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ? AND deleted_at IS NOT NULL`,
        )
        .run(now, id, expectedRevision);
      const latest = getTaskById(id);
      if (result.changes === 1 && latest)
        return { status: 'updated', task: latest };
      if (!latest) return { status: 'not_found' };
      return { status: 'conflict', task: latest };
    })
    .immediate();
}

/**
 * Permanently remove soft-deleted task definitions and their run history.
 * The whole batch is atomic: a stale revision, restored task, or active run
 * aborts the operation so "empty recycle bin" cannot silently skip records.
 */
export function permanentlyDeleteTasksWithRevisions(
  tasks: Array<{ id: string; expectedRevision: number }>,
): TaskPermanentDeleteMutationResult {
  return db
    .transaction((): TaskPermanentDeleteMutationResult => {
      const currentTasks: ScheduledTask[] = [];
      for (const requested of tasks) {
        const current = getTaskById(requested.id);
        if (!current) {
          return { status: 'not_found', task_id: requested.id };
        }
        if (current.revision !== requested.expectedRevision) {
          return { status: 'conflict', task: current };
        }
        if (!current.deleted_at) {
          return { status: 'not_deleted', task: current };
        }
        const activeRun = getActiveTaskRunForTask(requested.id);
        if (activeRun) {
          return { status: 'active_run', task: current, run: activeRun };
        }
        currentTasks.push(current);
      }

      const deleteRunLogs = db.prepare(
        'DELETE FROM task_run_logs WHERE task_id = ?',
      );
      const deleteRuns = db.prepare('DELETE FROM task_runs WHERE task_id = ?');
      const deleteDefinition = db.prepare(
        `DELETE FROM scheduled_tasks
         WHERE id = ? AND revision = ? AND deleted_at IS NOT NULL`,
      );
      for (const task of currentTasks) {
        deleteRunLogs.run(task.id);
        deleteRuns.run(task.id);
        const result = deleteDefinition.run(task.id, task.revision);
        if (result.changes !== 1) {
          throw new Error(
            `Failed to permanently delete task ${task.id} after validation`,
          );
        }
      }

      return {
        status: 'deleted',
        task_ids: currentTasks.map((task) => task.id),
      };
    })
    .immediate();
}

export function updateTaskWorkspace(
  id: string,
  workspaceJid: string,
  workspaceFolder: string,
): void {
  db.prepare(
    'UPDATE scheduled_tasks SET workspace_jid = ?, workspace_folder = ? WHERE id = ?',
  ).run(workspaceJid, workspaceFolder, id);
}

export function deleteTask(id: string): void {
  // Delete child records first (FK constraint)
  db.prepare('DELETE FROM task_runs WHERE task_id = ?').run(id);
  db.prepare('DELETE FROM task_run_logs WHERE task_id = ?').run(id);
  db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
}

export function getDueTasks(): ScheduledTask[] {
  const now = new Date().toISOString();
  return db
    .prepare(
      `
	    SELECT * FROM scheduled_tasks
	    WHERE status = 'active'
	      AND deleted_at IS NULL
	      AND next_run IS NOT NULL
	      AND next_run <= ?
	      AND (running_until IS NULL OR running_until <= ?)
	    ORDER BY next_run
	  `,
    )
    .all(now, now)
    .map(mapTaskRow);
}

/** V2 ignores the legacy definition-level lease; ownership lives on task_runs. */
export function getDueTaskDefinitionsV2(limit = 100): ScheduledTask[] {
  const now = new Date().toISOString();
  return db
    .prepare(
      `SELECT * FROM scheduled_tasks
       WHERE status = 'active' AND deleted_at IS NULL
         AND next_run IS NOT NULL AND next_run <= ?
       ORDER BY next_run LIMIT ?`,
    )
    .all(now, limit)
    .map(mapTaskRow);
}

// Clear every task's run lease (running_until/runner_id) unconditionally.
// Must be called once at scheduler process startup, before the first
// getDueTasks() poll: a lease held in the DB can only have been acquired by
// a runner process that no longer exists (this process just started, and
// its own in-memory runningTaskIds is freshly cleared too), so any lease
// still on disk is stale by definition — leaving it in place would hide a
// crash-interrupted task from getDueTasks() until the lease's absolute
// expiry, and if that expiry lands past the backfill grace window the
// interrupted run is silently skipped forever instead of retried.
export function clearStaleTaskLeases(): number {
  const result = db
    .prepare(
      `
    UPDATE scheduled_tasks
    SET running_until = NULL, runner_id = NULL
    WHERE running_until IS NOT NULL OR runner_id IS NOT NULL
  `,
    )
    .run();
  return result.changes;
}

export function claimTaskForRun(
  id: string,
  runnerId: string,
  leaseMs: number,
): boolean {
  const now = new Date();
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + leaseMs).toISOString();
  const result = db
    .prepare(
      `
    UPDATE scheduled_tasks
    SET runner_id = ?, running_until = ?
    WHERE id = ?
      AND status = 'active'
      AND next_run IS NOT NULL
      AND next_run <= ?
      AND (running_until IS NULL OR running_until <= ?)
  `,
    )
    .run(runnerId, leaseUntil, id, nowIso, nowIso);
  return result.changes === 1;
}

export function updateTaskAfterRun(
  id: string,
  nextRun: string | null,
  lastResult: string,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `
    UPDATE scheduled_tasks
	    SET next_run = ?, last_run = ?, last_result = ?, status = CASE WHEN ? IS NULL THEN 'completed' ELSE status END,
	        running_until = NULL, runner_id = NULL
    WHERE id = ?
  `,
  ).run(nextRun, now, lastResult, nextRun, id);
}

// Advance next_run for a task we deliberately did NOT execute (e.g. overdue
// beyond the backfill grace window). Does not touch last_run, so the task
// detail view continues to reflect the last *actual* run.
export function advanceSkippedTask(id: string, nextRun: string | null): void {
  db.prepare(
    `
    UPDATE scheduled_tasks
	    SET next_run = ?, status = CASE WHEN ? IS NULL THEN 'completed' ELSE status END,
	        running_until = NULL, runner_id = NULL
    WHERE id = ?
  `,
  ).run(nextRun, nextRun, id);
}

// Pause a recurring task that just ran but whose schedule produces no next_run
// (corrupted schedule_value, cron parse failure). Unlike updateTaskAfterRun(null)
// it does NOT flip status to 'completed' (which would silently disable it);
// it records THIS run's last_run/last_result so the task detail view is accurate
// and clears next_run so the owner can fix the schedule and re-activate.
export function pauseTaskAfterRun(id: string, lastResult: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `
    UPDATE scheduled_tasks
	    SET next_run = NULL, last_run = ?, last_result = ?, status = 'paused',
	        running_until = NULL, runner_id = NULL
    WHERE id = ?
  `,
  ).run(now, lastResult, id);
}

interface TaskRunRow {
  id: string;
  task_id: string;
  occurrence_key: string;
  trigger_type: TaskRunTrigger;
  idempotency_key: string | null;
  scheduled_for: string;
  definition_revision: number;
  definition_snapshot: string;
  status: TaskRunStatus;
  attempt: number;
  available_at: string;
  lease_owner: string | null;
  lease_token: number;
  lease_expires_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  duration_ms: number;
  result: string | null;
  error: string | null;
  notification_status: TaskRunNotificationStatus;
  notification_error: string | null;
  notification_summary: string | null;
  notification_payload: string | null;
  notification_attempt: number;
  notification_available_at: string | null;
  notification_lease_owner: string | null;
  notification_lease_token: number;
  notification_lease_expires_at: string | null;
  notification_lease_payload: string | null;
  notification_generation: number;
}

function taskDefinitionSnapshot(
  task: ScheduledTask,
): TaskRunDefinitionSnapshot {
  return {
    prompt: task.prompt,
    group_folder: task.group_folder,
    chat_jid: task.chat_jid,
    delivery_route_jid: task.delivery_route_jid ?? task.chat_jid,
    context_mode: task.context_mode,
    execution_type: task.execution_type,
    execution_mode: task.execution_mode ?? null,
    script_command: task.script_command,
    notify_channels: task.notify_channels ?? null,
  };
}

function mapTaskRunRow(row: TaskRunRow): TaskRun {
  let snapshot: TaskRunDefinitionSnapshot;
  try {
    snapshot = JSON.parse(row.definition_snapshot) as TaskRunDefinitionSnapshot;
    if (snapshot.delivery_route_jid === undefined) {
      snapshot.delivery_route_jid = snapshot.chat_jid || null;
    }
  } catch {
    snapshot = {
      prompt: '',
      group_folder: '',
      chat_jid: '',
      delivery_route_jid: null,
      context_mode: 'isolated',
      execution_type: 'agent',
      execution_mode: null,
      script_command: null,
      notify_channels: null,
    };
  }
  let notificationSummary: TaskRunNotificationSummary | null = null;
  if (row.notification_summary) {
    try {
      notificationSummary = JSON.parse(
        row.notification_summary,
      ) as TaskRunNotificationSummary;
    } catch {
      notificationSummary = null;
    }
  }
  return {
    ...row,
    definition_snapshot: snapshot,
    notification_summary: notificationSummary,
  };
}

function insertTaskRunRow(
  task: ScheduledTask,
  input: {
    id: string;
    occurrenceKey: string;
    triggerType: TaskRunTrigger;
    idempotencyKey: string | null;
    scheduledFor: string;
    status: 'queued' | 'missed';
    availableAt: string;
    result?: string | null;
    error?: string | null;
  },
): void {
  const now = new Date().toISOString();
  const terminal = input.status === 'missed' ? now : null;
  db.prepare(
    `INSERT INTO task_runs (
       id, task_id, occurrence_key, trigger_type, idempotency_key,
       scheduled_for, definition_revision, definition_snapshot, status,
       attempt, available_at, lease_owner, lease_token, lease_expires_at,
       started_at, completed_at, created_at, updated_at, duration_ms,
       result, error, notification_status, notification_error,
       notification_summary, notification_payload, notification_attempt,
       notification_available_at, notification_lease_owner,
       notification_lease_token, notification_lease_expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 0, NULL,
               NULL, ?, ?, ?, 0, ?, ?, ?, NULL,
               NULL, NULL, 0, NULL, NULL, 0, NULL)`,
  ).run(
    input.id,
    task.id,
    input.occurrenceKey,
    input.triggerType,
    input.idempotencyKey,
    input.scheduledFor,
    task.revision,
    JSON.stringify(taskDefinitionSnapshot(task)),
    input.status,
    input.availableAt,
    terminal,
    now,
    now,
    input.result ?? null,
    input.error ?? null,
    input.status === 'missed' ? 'skipped' : 'pending',
  );
}

export interface CreateTaskRunInput {
  task: ScheduledTask;
  triggerType: TaskRunTrigger;
  scheduledFor?: string;
  idempotencyKey?: string | null;
  availableAt?: string;
}

export interface CreateTaskRunResult {
  created: boolean;
  reason?: 'duplicate' | 'active_conflict';
  run: TaskRun;
}

/**
 * Create a manual occurrence. Scheduled/backfill occurrences should normally
 * use materializeTaskOccurrence so cursor advancement is atomic with creation.
 */
export function createTaskRun(input: CreateTaskRunInput): CreateTaskRunResult {
  const task = input.task;
  if (task.deleted_at)
    throw new Error('Cannot create a run for a deleted task');
  const scheduledFor = input.scheduledFor ?? new Date().toISOString();
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const id = crypto.randomUUID();
  const occurrenceKey =
    input.triggerType === 'manual'
      ? `${task.id}:manual:${idempotencyKey ?? id}`
      : `${task.id}:${scheduledFor}`;
  const availableAt = input.availableAt ?? new Date().toISOString();

  return db.transaction(() => {
    const existing = db
      .prepare('SELECT * FROM task_runs WHERE occurrence_key = ?')
      .get(occurrenceKey) as TaskRunRow | undefined;
    if (existing) {
      return {
        created: false,
        reason: 'duplicate' as const,
        run: mapTaskRunRow(existing),
      };
    }
    if (idempotencyKey) {
      const idempotent = db
        .prepare(
          'SELECT * FROM task_runs WHERE task_id = ? AND idempotency_key = ?',
        )
        .get(task.id, idempotencyKey) as TaskRunRow | undefined;
      if (idempotent) {
        return {
          created: false,
          reason: 'duplicate' as const,
          run: mapTaskRunRow(idempotent),
        };
      }
    }
    const active = db
      .prepare(
        `SELECT * FROM task_runs
         WHERE task_id = ? AND status IN ('queued','running','retry_wait')
         ORDER BY created_at LIMIT 1`,
      )
      .get(task.id) as TaskRunRow | undefined;
    if (active) {
      return {
        created: false,
        reason: 'active_conflict' as const,
        run: mapTaskRunRow(active),
      };
    }
    insertTaskRunRow(task, {
      id,
      occurrenceKey,
      triggerType: input.triggerType,
      idempotencyKey,
      scheduledFor,
      status: 'queued',
      availableAt,
    });
    return {
      created: true,
      run: getTaskRunById(id)!,
    };
  })();
}

export interface MaterializeTaskOccurrenceInput {
  taskId: string;
  scheduledFor: string;
  nextRun: string | null;
  triggerType: 'scheduled' | 'backfill';
  /** Intentionally skipped occurrences are persisted as terminal missed rows. */
  missedReason?: string;
}

/**
 * Atomically materialize one due occurrence and advance its definition cursor.
 * A still-active previous occurrence never overlaps: this occurrence is
 * recorded as missed and the schedule continues.
 */
export function materializeTaskOccurrence(
  input: MaterializeTaskOccurrenceInput,
): CreateTaskRunResult | undefined {
  return db.transaction(() => {
    const row = db
      .prepare(
        `SELECT * FROM scheduled_tasks
         WHERE id = ? AND deleted_at IS NULL AND status = 'active'
           AND next_run = ?`,
      )
      .get(input.taskId, input.scheduledFor);
    if (!row) return undefined;
    const task = mapTaskRow(row);
    const occurrenceKey = `${task.id}:${input.scheduledFor}`;
    const existing = db
      .prepare('SELECT * FROM task_runs WHERE occurrence_key = ?')
      .get(occurrenceKey) as TaskRunRow | undefined;
    if (existing) {
      return {
        created: false,
        reason: 'duplicate' as const,
        run: mapTaskRunRow(existing),
      };
    }
    const active = db
      .prepare(
        `SELECT * FROM task_runs
         WHERE task_id = ? AND status IN ('queued','running','retry_wait')
         ORDER BY created_at LIMIT 1`,
      )
      .get(task.id) as TaskRunRow | undefined;
    const missedReason =
      input.missedReason ??
      (active
        ? `Skipped: previous occurrence ${active.id} is still active`
        : null);
    const status = missedReason ? 'missed' : 'queued';
    const runId = crypto.randomUUID();
    insertTaskRunRow(task, {
      id: runId,
      occurrenceKey,
      triggerType: input.triggerType,
      idempotencyKey: null,
      scheduledFor: input.scheduledFor,
      status,
      availableAt: new Date().toISOString(),
      error: missedReason,
    });
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE scheduled_tasks
       SET next_run = ?, updated_at = ?
       WHERE id = ? AND next_run = ? AND deleted_at IS NULL`,
    ).run(input.nextRun, now, task.id, input.scheduledFor);
    if (
      status === 'missed' &&
      task.schedule_type === 'once' &&
      input.nextRun === null
    ) {
      db.prepare(
        `UPDATE scheduled_tasks SET status = 'completed', updated_at = ?
         WHERE id = ? AND status = 'active' AND next_run IS NULL`,
      ).run(now, task.id);
    }
    return { created: true, run: getTaskRunById(runId)! };
  })();
}

export function getTaskRunById(id: string): TaskRun | undefined {
  const row = db.prepare('SELECT * FROM task_runs WHERE id = ?').get(id) as
    | TaskRunRow
    | undefined;
  return row ? mapTaskRunRow(row) : undefined;
}

export function getActiveTaskRunForTask(taskId: string): TaskRun | undefined {
  const row = db
    .prepare(
      `SELECT * FROM task_runs
       WHERE task_id = ?
         AND (
           status IN ('queued','running','retry_wait')
           OR (
             status = 'delivered'
             AND json_valid(definition_snapshot)
             AND json_extract(definition_snapshot, '$.context_mode') = 'group'
           )
         )
       ORDER BY
         CASE WHEN status IN ('queued','running','retry_wait') THEN 0 ELSE 1 END,
         created_at
       LIMIT 1`,
    )
    .get(taskId) as TaskRunRow | undefined;
  return row ? mapTaskRunRow(row) : undefined;
}

export function getTaskRunsForTask(taskId: string, limit = 20): TaskRun[] {
  return (
    db
      .prepare(
        `SELECT * FROM task_runs WHERE task_id = ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(taskId, limit) as TaskRunRow[]
  ).map(mapTaskRunRow);
}

export function getTaskRunsByStatus(
  statuses: TaskRunStatus[],
  limit = 100,
): TaskRun[] {
  if (statuses.length === 0) return [];
  const placeholders = statuses.map(() => '?').join(',');
  return (
    db
      .prepare(
        `SELECT * FROM task_runs WHERE status IN (${placeholders})
         ORDER BY available_at, created_at LIMIT ?`,
      )
      .all(...statuses, limit) as TaskRunRow[]
  ).map(mapTaskRunRow);
}

export function claimNextTaskRun(
  owner: string,
  leaseMs: number,
): ClaimedTaskRun | undefined {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + leaseMs).toISOString();
  return db.transaction(() => {
    const candidate = db
      .prepare(
        `SELECT * FROM task_runs
         WHERE (
           status IN ('queued','retry_wait') AND available_at <= ?
         ) OR (
           status = 'running' AND lease_expires_at IS NOT NULL
             AND lease_expires_at <= ? AND started_at IS NULL
         )
         ORDER BY available_at, scheduled_for, created_at LIMIT 1`,
      )
      .get(nowIso, nowIso) as TaskRunRow | undefined;
    if (!candidate) return undefined;
    const nextToken = candidate.lease_token + 1;
    const result = db
      .prepare(
        `UPDATE task_runs
         SET status = 'running', lease_owner = ?, lease_token = ?,
             lease_expires_at = ?, attempt = attempt + 1,
             updated_at = ?
         WHERE id = ? AND (
           (status IN ('queued','retry_wait') AND available_at <= ?)
           OR (status = 'running' AND lease_expires_at IS NOT NULL
               AND lease_expires_at <= ? AND started_at IS NULL)
         )`,
      )
      .run(owner, nextToken, expiresAt, nowIso, candidate.id, nowIso, nowIso);
    if (result.changes !== 1) return undefined;
    return getTaskRunById(candidate.id) as ClaimedTaskRun;
  })();
}

/** Mark the irreversible execution boundary before invoking Agent/script/group. */
export function markTaskRunExecutionStarted(
  id: string,
  owner: string,
  token: number,
): boolean {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE task_runs SET started_at = COALESCE(started_at, ?), updated_at = ?
       WHERE id = ? AND status = 'running' AND lease_owner = ?
         AND lease_token = ? AND lease_expires_at > ?
         AND EXISTS (
           SELECT 1 FROM scheduled_tasks
           WHERE scheduled_tasks.id = task_runs.task_id
             AND scheduled_tasks.deleted_at IS NULL
             AND scheduled_tasks.status IN ('active','paused')
         )`,
    )
    .run(now, now, id, owner, token, now);
  return result.changes === 1;
}

/**
 * A process crash after execution started is not known-safe to replay. Record
 * it as interrupted instead of blindly repeating possible external effects.
 */
export function failExpiredStartedTaskRuns(): number {
  const now = new Date().toISOString();
  return db.transaction(() => {
    const expired = db
      .prepare(
        `SELECT id, task_id FROM task_runs
         WHERE status = 'running' AND started_at IS NOT NULL
           AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`,
      )
      .all(now) as Array<{ id: string; task_id: string }>;
    if (expired.length === 0) return 0;
    const failOne = db.prepare(
      `UPDATE task_runs
       SET status = 'failed', completed_at = ?, updated_at = ?,
           error = COALESCE(error, 'Process stopped after execution began; not retried to avoid duplicate side effects'),
           notification_status = CASE
             WHEN notification_status = 'pending'
                  AND notification_payload IS NULL THEN 'skipped'
             ELSE notification_status
           END,
           notification_lease_owner = NULL,
           notification_lease_expires_at = NULL,
           notification_lease_payload = NULL,
           lease_owner = NULL, lease_expires_at = NULL,
           lease_token = lease_token + 1
       WHERE id = ? AND status = 'running' AND started_at IS NOT NULL
         AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`,
    );
    let changed = 0;
    const taskIdSet = new Set<string>();
    for (const run of expired) {
      const result = failOne.run(now, now, run.id, now);
      if (result.changes === 1) {
        changed++;
        taskIdSet.add(run.task_id);
      }
    }
    const taskIds = [...taskIdSet];
    if (taskIds.length === 0) return 0;
    const taskPlaceholders = taskIds.map(() => '?').join(',');
    db.prepare(
      `UPDATE scheduled_tasks SET status = 'completed', updated_at = ?
       WHERE id IN (${taskPlaceholders}) AND schedule_type = 'once'
         AND next_run IS NULL AND status IN ('active','paused')`,
    ).run(now, ...taskIds);
    return changed;
  })();
}

/**
 * Lease expiry decides who may *take over*, never who may *commit*.
 *
 * `renew`/`release`/`complete` fence on `lease_owner` + `lease_token` only. A
 * worker whose lease lapsed while nobody claimed it still owns its result and
 * can settle it; the moment another owner claims the row the token advances and
 * every write from the old worker is rejected. Gating these writes on
 * `lease_expires_at > now` as well produced the opposite failure: a run that had
 * actually finished — possibly after already sending its output to the user —
 * could not be committed, stayed `running`, and was later marked `failed` by
 * `failExpiredStartedTaskRuns`. Because started runs are deliberately
 * at-most-once, that lost the execution outright and raised a false failure
 * alert.
 *
 * Every takeover path (`claimNextTaskRun`, `cancelTaskRun`,
 * `failExpiredStartedTaskRuns`) increments `lease_token`, so dropping the time
 * condition does not open a double-write window.
 */
export function renewTaskRunLease(
  id: string,
  owner: string,
  token: number,
  leaseMs: number,
): boolean {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + leaseMs).toISOString();
  const result = db
    .prepare(
      `UPDATE task_runs SET lease_expires_at = ?, updated_at = ?
       WHERE id = ? AND status = 'running' AND lease_owner = ?
         AND lease_token = ?`,
    )
    .run(expiresAt, nowIso, id, owner, token);
  return result.changes === 1;
}

/**
 * `attempt` is incremented by `claimNextTaskRun`, so it counts claims. A
 * release that is not the run's own fault must give that budget back, otherwise
 * process shutdown burns the pre-execution retry allowance: five ordinary
 * restarts would permanently fail an occurrence that never executed once.
 * Mirrors the reference runtime's `incrementFailure=false` release.
 */
export function releaseTaskRunForRetry(
  id: string,
  owner: string,
  token: number,
  availableAt: string,
  error: string,
  options: { countsAsAttempt?: boolean } = {},
): boolean {
  const now = new Date().toISOString();
  const attemptExpr =
    options.countsAsAttempt === false ? 'MAX(0, attempt - 1)' : 'attempt';
  const result = db
    .prepare(
      `UPDATE task_runs
       SET status = 'retry_wait', available_at = ?, error = ?,
           attempt = ${attemptExpr},
           lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
       WHERE id = ? AND status = 'running' AND lease_owner = ?
         AND lease_token = ?`,
    )
    .run(availableAt, error, now, id, owner, token);
  return result.changes === 1;
}

export interface CompleteTaskRunInput {
  status: Extract<
    TaskRunStatus,
    'success' | 'failed' | 'cancelled' | 'delivered'
  >;
  result?: string | null;
  error?: string | null;
  notificationStatus?: TaskRunNotificationStatus;
  notificationError?: string | null;
}

export function completeTaskRun(
  id: string,
  owner: string,
  token: number,
  input: CompleteTaskRunInput,
): boolean {
  const now = new Date().toISOString();
  return db.transaction(() => {
    const current = db
      .prepare('SELECT * FROM task_runs WHERE id = ?')
      .get(id) as TaskRunRow | undefined;
    // Fencing is owner+token only; see renewTaskRunLease for why an expired
    // but unclaimed lease must still be able to settle its own result.
    if (
      !current ||
      current.status !== 'running' ||
      current.lease_owner !== owner ||
      current.lease_token !== token
    ) {
      return false;
    }
    const startedAt = current.started_at
      ? new Date(current.started_at).getTime()
      : new Date(current.created_at).getTime();
    const durationMs = Math.max(0, Date.now() - startedAt);
    // IPC delivery can finish before the Agent process exits. Do not replace a
    // real receipt with the isolated-run fallback `pending` value.
    const requestedNotificationStatus =
      input.notificationStatus ?? current.notification_status;
    const effectiveNotificationStatus = current.notification_payload
      ? requestedNotificationStatus === 'success' ||
        requestedNotificationStatus === 'skipped'
        ? current.notification_status === 'pending'
          ? 'failed'
          : current.notification_status
        : requestedNotificationStatus === 'pending' &&
            current.notification_status !== 'pending'
          ? current.notification_status
          : requestedNotificationStatus
      : requestedNotificationStatus === 'pending' &&
          current.notification_status !== 'pending'
        ? current.notification_status
        : requestedNotificationStatus;
    const effectiveNotificationError =
      effectiveNotificationStatus === current.notification_status &&
      current.notification_status !== 'pending'
        ? current.notification_error
        : (input.notificationError ?? null);
    const changed = db
      .prepare(
        `UPDATE task_runs
         SET status = ?, result = ?, error = ?, notification_status = ?,
             notification_error = ?, duration_ms = ?, completed_at = ?,
             lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND status = 'running' AND lease_owner = ?
           AND lease_token = ?`,
      )
      .run(
        input.status,
        input.result ?? null,
        input.error ?? null,
        effectiveNotificationStatus,
        effectiveNotificationError,
        durationMs,
        now,
        now,
        id,
        owner,
        token,
      );
    if (changed.changes !== 1) return false;
    const summary = input.error
      ? `Error: ${input.error}`
      : input.result?.slice(0, 200) ||
        (input.status === 'delivered' ? 'Delivered' : 'Completed');
    db.prepare(
      `UPDATE scheduled_tasks
       SET last_run = ?, last_result = ?,
           status = CASE
             WHEN schedule_type = 'once' AND next_run IS NULL THEN 'completed'
             ELSE status
           END,
           updated_at = ?
       WHERE id = ?`,
    ).run(now, summary, now, current.task_id);
    return true;
  })();
}

/**
 * Atomically terminalize one fenced isolated execution and enqueue its
 * canonical Web workspace result.
 *
 * The Agent may already have performed arbitrary tool side effects by this
 * point, so persisting the execution terminal separately from the Web repair
 * intent would create an avoidable replay window. The notification worker
 * performs only the idempotent workspace projection; it never reruns Agent
 * work or interprets Agent-owned tools such as feishu-cli.
 */
export function completeIsolatedTaskRunWithWorkspaceResultIntent(input: {
  runId: string;
  taskId: string;
  leaseOwner: string;
  leaseToken: number;
  status: 'success' | 'failed';
  result?: string | null;
  error?: string | null;
  payload: TaskRunTextNotificationPayload;
}): boolean {
  if (
    input.payload.kind !== 'workspace_result' ||
    input.payload.groupRunId ||
    input.payload.groupTaskId ||
    input.payload.options?.sourceKind !== 'scheduled_task_result' ||
    input.payload.options.messageId !== `scheduled-task-result:${input.runId}`
  ) {
    return false;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  return db.transaction(() => {
    const current = db
      .prepare('SELECT * FROM task_runs WHERE id = ?')
      .get(input.runId) as TaskRunRow | undefined;
    if (
      !current ||
      current.task_id !== input.taskId ||
      current.status !== 'running' ||
      current.lease_owner !== input.leaseOwner ||
      current.lease_token !== input.leaseToken
    ) {
      return false;
    }

    let currentPayload: TaskRunNotificationPayload | null = null;
    let currentSummary: TaskRunNotificationSummary = {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      failed_channels: [],
    };
    try {
      currentPayload = current.notification_payload
        ? (JSON.parse(
            current.notification_payload,
          ) as TaskRunNotificationPayload)
        : null;
      currentSummary = current.notification_summary
        ? (JSON.parse(
            current.notification_summary,
          ) as TaskRunNotificationSummary)
        : currentSummary;
    } catch {
      return false;
    }

    const mergedPayload = mergeTaskRunNotificationPayloads(
      currentPayload,
      input.payload,
    );
    if (!mergedPayload) return false;
    const notificationStatus: TaskRunNotificationStatus =
      current.notification_status === 'failed' ||
      current.notification_status === 'partial_failed' ||
      current.notification_status === 'uncertain'
        ? current.notification_status
        : 'pending';
    const startedAt = current.started_at
      ? new Date(current.started_at).getTime()
      : new Date(current.created_at).getTime();
    const durationMs = Math.max(0, now.getTime() - startedAt);
    const availableAt =
      current.notification_available_at &&
      current.notification_available_at < nowIso
        ? current.notification_available_at
        : nowIso;
    const changed = db
      .prepare(
        `UPDATE task_runs
         SET status = ?, result = ?, error = ?,
             notification_status = ?, notification_error = ?,
             notification_summary = ?, notification_payload = ?,
             notification_attempt = CASE
               WHEN notification_lease_owner IS NULL THEN 0
               ELSE notification_attempt
             END,
             notification_available_at = ?,
             notification_generation = notification_generation + 1,
             duration_ms = ?, completed_at = ?,
             lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND task_id = ? AND status = 'running'
           AND lease_owner = ? AND lease_token = ?`,
      )
      .run(
        input.status,
        input.result ?? null,
        input.error ?? null,
        notificationStatus,
        current.notification_error,
        JSON.stringify(currentSummary),
        JSON.stringify(mergedPayload),
        availableAt,
        durationMs,
        nowIso,
        nowIso,
        input.runId,
        input.taskId,
        input.leaseOwner,
        input.leaseToken,
      );
    if (changed.changes !== 1) return false;

    const summary = input.error
      ? `Error: ${input.error}`
      : input.result?.slice(0, 200) || 'Completed';
    db.prepare(
      `UPDATE scheduled_tasks
       SET last_run = ?, last_result = ?,
           status = CASE
             WHEN schedule_type = 'once' AND next_run IS NULL THEN 'completed'
             ELSE status
           END,
           updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, summary, nowIso, input.taskId);
    return true;
  })();
}

export interface StoreScheduledGroupPromptInput {
  runId: string;
  taskId: string;
  leaseOwner: string;
  leaseToken: number;
  messageId: string;
  chatJid: string;
  senderId: string;
  senderName: string;
  text: string;
  queuedResult: string;
  interactionMode: InteractionMode;
}

/**
 * Atomically cross the group-mode execution boundary.
 *
 * Persisting the prompt and releasing the run lease in separate transactions
 * leaves a crash window where the workspace later executes the prompt while
 * lease recovery marks its run failed. Keeping both writes under one SQLite
 * transaction makes either the prompt+delivered hand-off visible together or
 * neither visible.
 */
export function storeScheduledGroupPromptAndCompleteRun(
  input: StoreScheduledGroupPromptInput,
): string {
  if (
    input.interactionMode !== 'assistant' &&
    input.interactionMode !== 'proactive'
  ) {
    throw new Error('Invalid scheduled group interaction mode');
  }
  return db.transaction(() => {
    const run = db
      .prepare(
        `SELECT task_id, status, lease_owner, lease_token, started_at, created_at,
                definition_snapshot
         FROM task_runs WHERE id = ?`,
      )
      .get(input.runId) as
      | Pick<
          TaskRunRow,
          | 'task_id'
          | 'status'
          | 'lease_owner'
          | 'lease_token'
          | 'started_at'
          | 'created_at'
          | 'definition_snapshot'
        >
      | undefined;
    if (!run || run.task_id !== input.taskId) {
      throw new Error(
        `Group task run ${input.runId} does not belong to task ${input.taskId}`,
      );
    }

    let definitionSnapshot: TaskRunDefinitionSnapshot;
    try {
      definitionSnapshot = JSON.parse(
        run.definition_snapshot,
      ) as TaskRunDefinitionSnapshot;
    } catch {
      throw new Error(
        `Group task run ${input.runId} has an invalid definition snapshot`,
      );
    }
    if (definitionSnapshot.context_mode !== 'group') {
      throw new Error(`Task run ${input.runId} is not a group-mode occurrence`);
    }
    definitionSnapshot.interaction_mode = input.interactionMode;

    ensureChatExists(input.chatJid);
    const messageId = storeMessageDirect(
      input.messageId,
      input.chatJid,
      input.senderId,
      input.senderName,
      input.text,
      new Date().toISOString(),
      false,
      {
        meta: {
          sourceKind: 'scheduled_task_prompt',
          taskId: input.taskId,
        },
      },
    );

    const now = new Date().toISOString();
    const startedAt = run.started_at
      ? new Date(run.started_at).getTime()
      : new Date(run.created_at).getTime();
    const durationMs = Math.max(0, Date.now() - startedAt);
    const changed = db
      .prepare(
        `UPDATE task_runs
         SET status = 'delivered', result = ?, error = NULL,
             definition_snapshot = ?,
             notification_status = 'skipped', notification_error = NULL,
             duration_ms = ?, completed_at = ?,
             lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND task_id = ? AND status = 'running'
           AND lease_owner = ? AND lease_token = ?`,
      )
      .run(
        input.queuedResult,
        JSON.stringify(definitionSnapshot),
        durationMs,
        now,
        now,
        input.runId,
        input.taskId,
        input.leaseOwner,
        input.leaseToken,
      );
    if (changed.changes !== 1) {
      throw new Error(
        `Group task run ${input.runId} lost its execution fence during prompt delivery`,
      );
    }
    db.prepare(
      `UPDATE scheduled_tasks
       SET last_run = ?, last_result = ?,
           status = CASE
             WHEN schedule_type = 'once' AND next_run IS NULL THEN 'completed'
             ELSE status
           END,
           updated_at = ?
       WHERE id = ?`,
    ).run(now, input.queuedResult.slice(0, 200), now, input.taskId);
    return messageId;
  })();
}

/**
 * Replace a group-mode run's queue acknowledgement with the exact Assistant
 * outcome produced by that scheduler-owned prompt.
 *
 * Group execution crosses an asynchronous workspace queue boundary, so its
 * lease is intentionally released as `delivered` after prompt injection. The
 * stable prompt message id later identifies this exact run. Only that terminal
 * hand-off state may be upgraded; ordinary conversations and another
 * occurrence of the same task cannot overwrite it.
 */
export function finalizeDeliveredGroupTaskRun(
  id: string,
  taskId: string,
  input: {
    status?: 'success' | 'failed' | 'cancelled';
    result?: string | null;
    error?: string | null;
  },
): boolean {
  return db.transaction(() =>
    finalizeDeliveredGroupTaskRunInTransaction(id, taskId, input),
  )();
}

function finalizeDeliveredGroupTaskRunInTransaction(
  id: string,
  taskId: string,
  input: {
    status?: 'success' | 'failed' | 'cancelled';
    result?: string | null;
    error?: string | null;
  },
): boolean {
  const resultText = input.result?.trim() || null;
  const errorText = input.error?.trim() || null;
  const status = input.status ?? (errorText ? 'failed' : 'success');
  const now = new Date().toISOString();
  const current = db
    .prepare(
      `SELECT task_id, status, result, error, completed_at
         FROM task_runs WHERE id = ?`,
    )
    .get(id) as
    | Pick<
        TaskRunRow,
        'task_id' | 'status' | 'result' | 'error' | 'completed_at'
      >
    | undefined;
  if (!current || current.task_id !== taskId) return false;

  // Duplicate SDK terminal frames and replay-safe Web writes are no-ops.
  if (
    current.status === status &&
    current.result === resultText &&
    current.error === errorText
  ) {
    return true;
  }
  if (current.status !== 'delivered') return false;

  const changed = db
    .prepare(
      `UPDATE task_runs
         SET status = ?, result = ?, error = ?, completed_at = ?,
             duration_ms = CASE
               WHEN started_at IS NULL THEN duration_ms
               ELSE MAX(0, CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER))
             END,
             updated_at = ?
         WHERE id = ? AND task_id = ? AND status = 'delivered'`,
    )
    .run(status, resultText, errorText, now, now, now, id, taskId);
  if (changed.changes !== 1) return false;

  const summary = errorText
    ? `Error: ${errorText}`
    : resultText?.slice(0, 200) || 'Completed';
  // Do not let a late result from an older group occurrence overwrite a
  // newer run's task-list summary.
  db.prepare(
    `UPDATE scheduled_tasks
       SET last_run = ?, last_result = ?, updated_at = ?
       WHERE id = ?
         AND (last_run = ? OR last_run IS NULL)`,
  ).run(now, summary, now, taskId, current.completed_at);
  return true;
}

export interface ScheduledGroupWorkspaceFinalization {
  runId: string;
  taskId: string;
  status?: 'success' | 'failed' | 'cancelled';
  result?: string | null;
  error?: string | null;
}

export interface StoreScheduledGroupWorkspaceResultInput {
  messageId: string;
  chatJid: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: string;
  messageMeta?: {
    turnId?: string;
    sessionId?: string;
    sdkMessageUuid?: string;
    sourceKind?: MessageSourceKind;
    finalizationReason?: MessageFinalizationReason;
  };
  finalizations: ScheduledGroupWorkspaceFinalization[];
}

/**
 * Atomically persist one canonical group result and terminalize every exact
 * scheduler occurrence represented by that result.
 *
 * The WebSocket broadcast deliberately happens at the caller after this
 * transaction commits. A crash before commit leaves both message and runs
 * untouched; a crash after commit leaves a durable message that polling can
 * recover while the stable scheduler prompts are already terminal.
 */
export function storeScheduledGroupWorkspaceResultAndFinalize(
  input: StoreScheduledGroupWorkspaceResultInput,
): string {
  if (input.finalizations.length === 0) {
    throw new Error('Scheduled group workspace result has no run finalization');
  }
  return db.transaction(() => {
    ensureChatExists(input.chatJid);
    const messageId = storeMessageDirect(
      input.messageId,
      input.chatJid,
      input.senderId,
      input.senderName,
      input.text,
      input.timestamp,
      true,
      { meta: input.messageMeta },
    );
    for (const finalization of input.finalizations) {
      if (
        !finalizeDeliveredGroupTaskRunInTransaction(
          finalization.runId,
          finalization.taskId,
          {
            status: finalization.status,
            result: finalization.result,
            error: finalization.error,
          },
        )
      ) {
        throw new Error(
          `Group task run ${finalization.runId} could not atomically accept its workspace result`,
        );
      }
    }
    return messageId;
  })();
}

/** Cancellation increments the fencing token so a late worker cannot commit. */
export function cancelTaskRun(
  id: string,
  reason = 'Cancelled by user',
): boolean {
  const now = new Date().toISOString();
  return db.transaction(() => {
    const current = db
      .prepare(
        `SELECT task_id FROM task_runs
         WHERE id = ? AND status IN ('queued','running','retry_wait')`,
      )
      .get(id) as { task_id: string } | undefined;
    if (!current) return false;
    const result = db
      .prepare(
        `UPDATE task_runs
         SET status = 'cancelled', error = ?, completed_at = ?, updated_at = ?,
             notification_status = 'skipped', notification_error = NULL,
             notification_payload = NULL, notification_available_at = NULL,
             notification_lease_owner = NULL,
             notification_lease_expires_at = NULL,
             notification_lease_payload = NULL,
             lease_owner = NULL, lease_expires_at = NULL,
             lease_token = lease_token + 1
         WHERE id = ? AND status IN ('queued','running','retry_wait')`,
      )
      .run(reason, now, now, id);
    if (result.changes !== 1) return false;
    db.prepare(
      `UPDATE scheduled_tasks SET status = 'completed', updated_at = ?
       WHERE id = ? AND schedule_type = 'once' AND next_run IS NULL
         AND status IN ('active','paused')`,
    ).run(now, current.task_id);
    return true;
  })();
}

/**
 * Cancel a group occurrence after its prompt crossed the workspace queue
 * boundary. `delivered` is terminal only for the scheduler worker; the Agent
 * still owes a business result, so user cancellation must remain available.
 *
 * The cancelled business terminal and its canonical Web projection intent are
 * committed together. The notification worker may then idempotently store and
 * broadcast the cancellation result without replaying Agent work.
 */
export function cancelDeliveredGroupTaskRunWithWorkspaceIntent(input: {
  runId: string;
  taskId: string;
  reason: string;
  payload: TaskRunTextNotificationPayload;
}): boolean {
  if (
    input.payload.kind !== 'workspace_result' ||
    input.payload.groupRunId !== input.runId ||
    input.payload.groupTaskId !== input.taskId ||
    input.payload.groupStatus !== 'cancelled' ||
    input.payload.groupResult !== null ||
    input.payload.groupError !== input.reason ||
    input.payload.options?.sourceKind !== 'scheduled_task_result' ||
    input.payload.options.messageId !==
      `scheduled-group-terminal:${input.runId}`
  ) {
    return false;
  }
  const payloadOptions = input.payload.options;

  const now = new Date().toISOString();
  return db.transaction(() => {
    const current = db
      .prepare(
        `SELECT task_id, definition_snapshot
           FROM task_runs
          WHERE id = ? AND task_id = ? AND status = 'delivered'`,
      )
      .get(input.runId, input.taskId) as
      | Pick<TaskRunRow, 'task_id' | 'definition_snapshot'>
      | undefined;
    if (!current) return false;

    let snapshot: TaskRunDefinitionSnapshot;
    try {
      snapshot = JSON.parse(
        current.definition_snapshot,
      ) as TaskRunDefinitionSnapshot;
    } catch {
      return false;
    }
    const deliveryRouteJid = snapshot.delivery_route_jid || snapshot.chat_jid;
    if (
      snapshot.context_mode !== 'group' ||
      input.payload.chatJid !== deliveryRouteJid ||
      payloadOptions.workspaceFolder !== snapshot.group_folder
    ) {
      return false;
    }

    const summary: TaskRunNotificationSummary = {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      failed_channels: [],
    };
    const changed = db
      .prepare(
        `UPDATE task_runs
            SET status = 'cancelled', result = NULL, error = ?,
                completed_at = ?, updated_at = ?,
                duration_ms = CASE
                  WHEN started_at IS NULL THEN duration_ms
                  ELSE MAX(0, CAST((julianday(?) - julianday(started_at)) * 86400000 AS INTEGER))
                END,
                notification_status = 'pending',
                notification_error = NULL,
                notification_summary = ?,
                notification_payload = ?,
                notification_attempt = 0,
                notification_available_at = ?,
                notification_lease_owner = NULL,
                notification_lease_expires_at = NULL,
                notification_lease_payload = NULL,
                notification_generation = notification_generation + 1,
                lease_owner = NULL, lease_expires_at = NULL,
                lease_token = lease_token + 1
          WHERE id = ? AND task_id = ? AND status = 'delivered'`,
      )
      .run(
        input.reason,
        now,
        now,
        now,
        JSON.stringify(summary),
        JSON.stringify(input.payload),
        now,
        input.runId,
        input.taskId,
      );
    if (changed.changes !== 1) return false;

    db.prepare(
      `UPDATE scheduled_tasks SET status = 'completed', updated_at = ?
       WHERE id = ? AND schedule_type = 'once' AND next_run IS NULL
         AND status IN ('active','paused')`,
    ).run(now, input.taskId);
    return true;
  })();
}

export function updateTaskRunNotification(
  id: string,
  status: TaskRunNotificationStatus,
  error: string | null = null,
  summary: TaskRunNotificationSummary | null = null,
): boolean {
  return db.transaction(() => {
    const current = db
      .prepare(
        `SELECT status, notification_status, notification_error,
                notification_summary, notification_payload
         FROM task_runs WHERE id = ?`,
      )
      .get(id) as
      | Pick<
          TaskRunRow,
          | 'status'
          | 'notification_status'
          | 'notification_error'
          | 'notification_summary'
          | 'notification_payload'
        >
      | undefined;
    if (
      !current ||
      current.status === 'cancelled' ||
      current.status === 'missed'
    ) {
      return false;
    }

    // A queued retry is authoritative evidence that delivery is unfinished.
    // Never let a late/coarse status-only write hide durable retry work.
    const preserveRetryState =
      current.notification_payload !== null &&
      (status === 'success' || status === 'skipped');
    const effectiveStatus = preserveRetryState
      ? current.notification_status === 'success' ||
        current.notification_status === 'skipped'
        ? 'failed'
        : current.notification_status
      : status;
    const effectiveError = preserveRetryState
      ? current.notification_error
      : error;
    const effectiveSummary = preserveRetryState
      ? current.notification_summary
      : summary
        ? JSON.stringify(summary)
        : null;

    const result = db
      .prepare(
        `UPDATE task_runs SET notification_status = ?, notification_error = ?,
           notification_summary = ?,
           notification_generation = notification_generation + 1,
           updated_at = ? WHERE id = ? AND status NOT IN ('cancelled','missed')`,
      )
      .run(
        effectiveStatus,
        effectiveError,
        effectiveSummary,
        new Date().toISOString(),
        id,
      );
    return result.changes === 1;
  })();
}

export interface TaskRunTextNotificationPayload {
  kind: 'store_result_and_notify' | 'send_message' | 'workspace_result';
  chatJid: string;
  text: string;
  /** Optional group-mode terminal transition completed after Web persistence. */
  groupRunId?: string;
  groupTaskId?: string;
  groupStatus?: 'success' | 'failed' | 'cancelled';
  groupResult?: string | null;
  groupError?: string | null;
  options?: {
    ownerId?: string;
    notifyChannels?: string[] | null;
    sourceKind?: string;
    /** Stable id for replay-safe Web workspace projection. */
    messageId?: string;
    skipStore?: boolean;
    workspaceFolder?: string;
    /** The source IM received this exact message through a prior strict ACK. */
    sourceAlreadyDelivered?: boolean;
  };
  sendOptions?: { source?: string };
}

export interface TaskRunImMessageNotificationPayload {
  kind: 'im_message';
  targetJid: string;
  text: string;
  localImagePaths: string[];
}

export interface TaskRunImImageNotificationPayload {
  kind: 'im_image';
  targetJid: string;
  workspaceFolder: string;
  filePath: string;
  mimeType: string;
  caption?: string;
  fileName?: string;
}

export interface TaskRunImFileNotificationPayload {
  kind: 'im_file';
  targetJid: string;
  workspaceFolder: string;
  filePath: string;
  fileName: string;
}

interface TaskRunImChannelNotificationBase {
  /** Resolve the current binding for this channel again on durable retry. */
  targetChannel: string;
  ownerId: string;
  workspaceFolder: string;
}

export interface TaskRunImChannelMessageNotificationPayload extends TaskRunImChannelNotificationBase {
  kind: 'im_channel_message';
  text: string;
}

export interface TaskRunImChannelImageNotificationPayload extends TaskRunImChannelNotificationBase {
  kind: 'im_channel_image';
  filePath: string;
  mimeType: string;
  caption?: string;
  fileName?: string;
}

export interface TaskRunImChannelFileNotificationPayload extends TaskRunImChannelNotificationBase {
  kind: 'im_channel_file';
  filePath: string;
  fileName: string;
}

export type TaskRunAtomicNotificationPayload =
  | TaskRunTextNotificationPayload
  | TaskRunImMessageNotificationPayload
  | TaskRunImImageNotificationPayload
  | TaskRunImFileNotificationPayload
  | TaskRunImChannelMessageNotificationPayload
  | TaskRunImChannelImageNotificationPayload
  | TaskRunImChannelFileNotificationPayload;

export type TaskRunNotificationPayload =
  | TaskRunAtomicNotificationPayload
  | { kind: 'batch'; items: TaskRunAtomicNotificationPayload[] };

export interface TaskRunNotificationReceipt {
  status: Exclude<TaskRunNotificationStatus, 'pending'>;
  summary: TaskRunNotificationSummary;
  error?: string | null;
}

export interface ClaimedTaskRunNotification {
  runId: string;
  payload: TaskRunNotificationPayload;
  attempt: number;
  owner: string;
  token: number;
  expiresAt: string;
  generation: number;
  notificationStatus: TaskRunNotificationStatus;
  notificationSummary: TaskRunNotificationSummary | null;
  notificationError: string | null;
}

const MAX_TASK_NOTIFICATION_ATTEMPTS = 5;
const FINAL_NOTIFICATION_UNKNOWN_ERROR =
  'Final notification attempt expired; delivery outcome is unknown';
const PENDING_NOTIFICATION_RETRY_ERROR =
  'Notification retry work remains pending delivery';

function mergeTaskRunNotificationPayloads(
  current: TaskRunNotificationPayload | null,
  next: TaskRunNotificationPayload | undefined,
): TaskRunNotificationPayload | null {
  if (!next) return current;
  const currentItems = !current
    ? []
    : current.kind === 'batch'
      ? current.items
      : [current];
  const nextItems = next.kind === 'batch' ? next.items : [next];
  const items = [
    ...new Map(
      [...currentItems, ...nextItems].map((item) => [
        JSON.stringify(item),
        item,
      ]),
    ).values(),
  ];
  return items.length === 1 ? items[0] : { kind: 'batch', items };
}

function notificationPayloadAddsNewWork(
  current: TaskRunNotificationPayload | null,
  next: TaskRunNotificationPayload | undefined,
): boolean {
  if (!next) return false;
  const existing = new Set(
    taskRunNotificationPayloadItems(current).map((item) =>
      JSON.stringify(item),
    ),
  );
  return taskRunNotificationPayloadItems(next).some(
    (item) => !existing.has(JSON.stringify(item)),
  );
}

function taskRunNotificationPayloadItems(
  payload: TaskRunNotificationPayload | null | undefined,
): TaskRunAtomicNotificationPayload[] {
  if (!payload) return [];
  return payload.kind === 'batch' ? payload.items : [payload];
}

function notificationPayloadOwnsCancelledGroupWorkspaceRun(
  payload: TaskRunNotificationPayload | null | undefined,
  runId: string,
): boolean {
  return taskRunNotificationPayloadItems(payload).some(
    (item) =>
      item.kind === 'workspace_result' &&
      item.groupRunId === runId &&
      Boolean(item.groupTaskId) &&
      item.groupStatus === 'cancelled',
  );
}

function cancelledGroupWorkspaceRetryPayload(
  payload: TaskRunNotificationPayload | null | undefined,
  runId: string,
): TaskRunNotificationPayload | null {
  const items = taskRunNotificationPayloadItems(payload).filter(
    (item) =>
      item.kind === 'workspace_result' &&
      item.groupRunId === runId &&
      Boolean(item.groupTaskId) &&
      item.groupStatus === 'cancelled',
  );
  return items.length === 0
    ? null
    : items.length === 1
      ? items[0]
      : { kind: 'batch', items };
}

/**
 * Notification exhaustion must not leave the asynchronous group execution in
 * `delivered` forever. Execution and projection status remain independent:
 * settle the exact business outcome carried by the payload while the
 * notification row keeps its failed/unknown delivery audit.
 */
function settleDiscardedGroupWorkspaceResults(
  runId: string,
  payload: TaskRunNotificationPayload | null | undefined,
): number {
  let settled = 0;
  for (const item of taskRunNotificationPayloadItems(payload)) {
    if (
      item.kind !== 'workspace_result' ||
      item.groupRunId !== runId ||
      !item.groupTaskId
    ) {
      continue;
    }
    if (
      finalizeDeliveredGroupTaskRunInTransaction(runId, item.groupTaskId, {
        status: item.groupStatus,
        result: item.groupResult,
        error: item.groupError,
      })
    ) {
      settled++;
    }
  }
  return settled;
}

/** Remove exactly the atomic work owned by one claim from the latest queue. */
function subtractTaskRunNotificationPayload(
  current: TaskRunNotificationPayload | null,
  claimed: TaskRunNotificationPayload,
): TaskRunNotificationPayload | null {
  const claimedCounts = new Map<string, number>();
  for (const item of taskRunNotificationPayloadItems(claimed)) {
    const key = JSON.stringify(item);
    claimedCounts.set(key, (claimedCounts.get(key) ?? 0) + 1);
  }
  const remaining = taskRunNotificationPayloadItems(current).filter((item) => {
    const key = JSON.stringify(item);
    const count = claimedCounts.get(key) ?? 0;
    if (count <= 0) return true;
    claimedCounts.set(key, count - 1);
    return false;
  });
  return remaining.length === 0
    ? null
    : remaining.length === 1
      ? remaining[0]
      : { kind: 'batch', items: remaining };
}

function notificationPayloadChannels(
  payload: TaskRunNotificationPayload | null,
): string[] {
  return [
    ...new Set(
      taskRunNotificationPayloadItems(payload).map((item) =>
        'targetJid' in item
          ? item.targetJid.split(':', 1)[0] || item.targetJid
          : 'targetChannel' in item
            ? item.targetChannel
            : (item.options?.notifyChannels?.[0] ?? item.chatJid),
      ),
    ),
  ];
}

function subtractNotificationSummary(
  current: TaskRunNotificationSummary | null,
  baseline: TaskRunNotificationSummary | null,
  remainingPayload: TaskRunNotificationPayload | null,
): TaskRunNotificationSummary {
  const attempted = Math.max(
    0,
    (current?.attempted ?? 0) - (baseline?.attempted ?? 0),
  );
  const succeeded = Math.max(
    0,
    (current?.succeeded ?? 0) - (baseline?.succeeded ?? 0),
  );
  const failed = Math.max(0, (current?.failed ?? 0) - (baseline?.failed ?? 0));
  const uncertain = Math.max(
    0,
    (current?.uncertain ?? 0) - (baseline?.uncertain ?? 0),
  );
  let failedChannels: string[] = [];
  if (failed > 0) {
    const baselineChannels = new Set(baseline?.failed_channels ?? []);
    failedChannels = (current?.failed_channels ?? []).filter(
      (channel) => !baselineChannels.has(channel),
    );
    if (failedChannels.length === 0) {
      failedChannels = notificationPayloadChannels(remainingPayload);
    }
    if (failedChannels.length === 0) {
      failedChannels = [...(current?.failed_channels ?? [])];
    }
  }
  const baselineUncertainChannels = new Set(baseline?.uncertain_channels ?? []);
  const uncertainChannels = (current?.uncertain_channels ?? []).filter(
    (channel) => !baselineUncertainChannels.has(channel),
  );
  return {
    attempted,
    succeeded,
    failed,
    failed_channels: failedChannels,
    ...(uncertain > 0
      ? {
          uncertain,
          uncertain_channels:
            uncertainChannels.length > 0
              ? uncertainChannels
              : [...(current?.uncertain_channels ?? [])],
        }
      : {}),
  };
}

function subtractNotificationError(
  current: string | null,
  baseline: string | null,
): string | null {
  if (!current || current === baseline) return null;
  if (baseline && current.startsWith(`${baseline}; `)) {
    return current.slice(baseline.length + 2) || null;
  }
  return current;
}

function removeNotificationError(
  current: string | null,
  removed: string | null | undefined,
): string | null {
  if (!current || !removed) return current;
  if (current === removed) return null;
  if (current.startsWith(`${removed}; `)) {
    return current.slice(removed.length + 2) || null;
  }
  if (current.endsWith(`; ${removed}`)) {
    return current.slice(0, -(removed.length + 2)) || null;
  }
  const marker = `; ${removed}; `;
  const index = current.indexOf(marker);
  if (index >= 0) {
    return `${current.slice(0, index)}; ${current.slice(index + marker.length)}`;
  }
  return current;
}

function notificationStatusForSummary(
  summary: TaskRunNotificationSummary,
): TaskRunNotificationReceipt['status'] {
  return (summary.uncertain ?? 0) > 0
    ? 'uncertain'
    : summary.failed === 0
      ? summary.attempted === 0
        ? 'skipped'
        : 'success'
      : summary.succeeded > 0
        ? 'partial_failed'
        : 'failed';
}

function mergeTaskRunNotificationReceipts(
  currentStatus: TaskRunNotificationStatus,
  currentSummary: TaskRunNotificationSummary | null,
  currentError: string | null,
  next: TaskRunNotificationReceipt,
): TaskRunNotificationReceipt {
  if (!currentSummary || currentStatus === 'pending') return next;
  const summary: TaskRunNotificationSummary = {
    attempted: currentSummary.attempted + next.summary.attempted,
    succeeded: currentSummary.succeeded + next.summary.succeeded,
    failed: currentSummary.failed + next.summary.failed,
    failed_channels: [
      ...new Set([
        ...currentSummary.failed_channels,
        ...next.summary.failed_channels,
      ]),
    ],
    ...((currentSummary.uncertain ?? 0) + (next.summary.uncertain ?? 0) > 0
      ? {
          uncertain:
            (currentSummary.uncertain ?? 0) + (next.summary.uncertain ?? 0),
          uncertain_channels: [
            ...new Set([
              ...(currentSummary.uncertain_channels ?? []),
              ...(next.summary.uncertain_channels ?? []),
            ]),
          ],
        }
      : {}),
  };
  return {
    status: notificationStatusForSummary(summary),
    summary,
    error: [currentError, next.error].filter(Boolean).join('; ') || null,
  };
}

function keepRetryWorkNonSuccessful(
  receipt: TaskRunNotificationReceipt,
  payload: TaskRunNotificationPayload | null,
): TaskRunNotificationReceipt {
  if (
    !payload ||
    (receipt.status !== 'success' && receipt.status !== 'skipped')
  ) {
    return receipt;
  }
  return {
    ...receipt,
    status: 'failed',
    error: receipt.error || PENDING_NOTIFICATION_RETRY_ERROR,
  };
}

/** Persist an immediate delivery receipt; failures become notification-only retry work. */
export function recordTaskRunNotificationReceipt(
  runId: string,
  receipt: TaskRunNotificationReceipt,
  retryPayload?: TaskRunNotificationPayload,
): boolean {
  return db.transaction(() =>
    recordTaskRunNotificationReceiptInTransaction(runId, receipt, retryPayload),
  )();
}

function recordTaskRunNotificationReceiptInTransaction(
  runId: string,
  receipt: TaskRunNotificationReceipt,
  retryPayload?: TaskRunNotificationPayload,
  allowCancelledWorkspaceRun = false,
): boolean {
  const now = new Date();
  const row = db
    .prepare(
      `SELECT status, notification_status, notification_error,
                notification_summary, notification_payload,
                notification_available_at,
                notification_lease_owner,
                notification_generation
         FROM task_runs WHERE id = ?`,
    )
    .get(runId) as
    | Pick<
        TaskRunRow,
        | 'status'
        | 'notification_status'
        | 'notification_error'
        | 'notification_summary'
        | 'notification_payload'
        | 'notification_available_at'
        | 'notification_lease_owner'
        | 'notification_generation'
      >
    | undefined;
  // Cancellation/misfire is authoritative. Late IPC files must not notify
  // the user or resurrect notification-only retry work.
  if (
    !row ||
    (row.status === 'cancelled' && !allowCancelledWorkspaceRun) ||
    row.status === 'missed'
  ) {
    return false;
  }
  let currentSummary: TaskRunNotificationSummary | null = null;
  let currentPayload: TaskRunNotificationPayload | null = null;
  try {
    currentSummary = row.notification_summary
      ? (JSON.parse(row.notification_summary) as TaskRunNotificationSummary)
      : null;
    currentPayload = row.notification_payload
      ? (JSON.parse(row.notification_payload) as TaskRunNotificationPayload)
      : null;
  } catch {
    // A new valid receipt repairs malformed legacy/internal JSON.
  }
  let mergedReceipt = mergeTaskRunNotificationReceipts(
    row.notification_status,
    currentSummary,
    row.notification_error,
    receipt,
  );
  const shouldRetry =
    (receipt.status === 'failed' ||
      receipt.status === 'partial_failed' ||
      receipt.status === 'uncertain') &&
    !!retryPayload;
  const mergedPayload = mergeTaskRunNotificationPayloads(
    currentPayload,
    shouldRetry ? retryPayload : undefined,
  );
  mergedReceipt = keepRetryWorkNonSuccessful(mergedReceipt, mergedPayload);
  const addedNewRetryWork = notificationPayloadAddsNewWork(
    currentPayload,
    shouldRetry ? retryPayload : undefined,
  );
  const retryAt = new Date(now.getTime() + 1_000).toISOString();
  const availableAt = mergedPayload
    ? [
        currentPayload && !row.notification_lease_owner
          ? row.notification_available_at
          : null,
        shouldRetry ? retryAt : null,
      ]
        .filter((value): value is string => !!value)
        .sort()[0] || retryAt
    : null;
  const result = db
    .prepare(
      `UPDATE task_runs
         SET notification_status = ?, notification_error = ?,
             notification_summary = ?, notification_payload = ?,
             notification_attempt = CASE WHEN ? AND notification_lease_owner IS NULL THEN 0
                                         ELSE notification_attempt END,
             notification_available_at = ?,
             notification_generation = notification_generation + 1,
             updated_at = ?
         WHERE id = ?
           AND (
             status NOT IN ('cancelled','missed')
             OR (? = 1 AND status = 'cancelled')
           )`,
    )
    .run(
      mergedReceipt.status,
      mergedReceipt.error ?? null,
      JSON.stringify(mergedReceipt.summary),
      mergedPayload ? JSON.stringify(mergedPayload) : null,
      addedNewRetryWork ? 1 : 0,
      availableAt,
      now.toISOString(),
      runId,
      allowCancelledWorkspaceRun ? 1 : 0,
    );
  return result.changes === 1;
}

/**
 * Atomically persist canonical Web projection repair work and settle the exact
 * group execution outcome. Neither the notification repair nor the business
 * terminal is allowed to become visible alone across a crash.
 */
export function recordGroupWorkspaceProjectionFailureAndFinalize(input: {
  runId: string;
  taskId: string;
  receipt: TaskRunNotificationReceipt;
  payload: TaskRunTextNotificationPayload;
  status?: 'success' | 'failed' | 'cancelled';
  result?: string | null;
  error?: string | null;
}): boolean {
  if (
    input.payload.kind !== 'workspace_result' ||
    input.payload.groupRunId !== input.runId ||
    input.payload.groupTaskId !== input.taskId
  ) {
    return false;
  }
  try {
    return db.transaction(() => {
      if (
        !recordTaskRunNotificationReceiptInTransaction(
          input.runId,
          input.receipt,
          input.payload,
          input.status === 'cancelled',
        )
      ) {
        return false;
      }
      if (
        !finalizeDeliveredGroupTaskRunInTransaction(input.runId, input.taskId, {
          status: input.status,
          result: input.result,
          error: input.error,
        })
      ) {
        throw new Error(
          `Group task run ${input.runId} could not atomically settle its workspace projection failure`,
        );
      }
      return true;
    })();
  } catch {
    return false;
  }
}

/**
 * Atomically supersede one provisional failure with its fallback outcome.
 * The exact retry item is consumed, while unrelated IPC/channel failures stay
 * durable. This is used when a strict source send fails but the normal owner
 * notification fallback subsequently succeeds (or yields better retry work).
 */
export function replaceTaskRunNotificationReceipt(
  runId: string,
  previousReceipt: TaskRunNotificationReceipt,
  previousPayload: TaskRunNotificationPayload,
  nextReceipt: TaskRunNotificationReceipt,
  nextRetryPayload?: TaskRunNotificationPayload,
): boolean {
  const now = new Date();
  return db.transaction(() => {
    const row = db
      .prepare(
        `SELECT status, notification_status, notification_error,
                notification_summary, notification_payload,
                notification_attempt, notification_available_at,
                notification_generation
         FROM task_runs WHERE id = ?`,
      )
      .get(runId) as
      | Pick<
          TaskRunRow,
          | 'status'
          | 'notification_status'
          | 'notification_error'
          | 'notification_summary'
          | 'notification_payload'
          | 'notification_attempt'
          | 'notification_available_at'
          | 'notification_generation'
        >
      | undefined;
    if (
      !row ||
      row.status === 'cancelled' ||
      row.status === 'missed' ||
      !row.notification_payload ||
      !row.notification_summary
    ) {
      return false;
    }

    let currentPayload: TaskRunNotificationPayload;
    let currentSummary: TaskRunNotificationSummary;
    try {
      currentPayload = JSON.parse(
        row.notification_payload,
      ) as TaskRunNotificationPayload;
      currentSummary = JSON.parse(
        row.notification_summary,
      ) as TaskRunNotificationSummary;
    } catch {
      return false;
    }
    const previousItems = taskRunNotificationPayloadItems(previousPayload);
    const remainingPayload = subtractTaskRunNotificationPayload(
      currentPayload,
      previousPayload,
    );
    if (
      taskRunNotificationPayloadItems(currentPayload).length -
        taskRunNotificationPayloadItems(remainingPayload).length !==
      previousItems.length
    ) {
      return false;
    }

    const baseSummary: TaskRunNotificationSummary = {
      attempted: Math.max(
        0,
        currentSummary.attempted - previousReceipt.summary.attempted,
      ),
      succeeded: Math.max(
        0,
        currentSummary.succeeded - previousReceipt.summary.succeeded,
      ),
      failed: Math.max(
        0,
        currentSummary.failed - previousReceipt.summary.failed,
      ),
      failed_channels: [],
      uncertain: Math.max(
        0,
        (currentSummary.uncertain ?? 0) -
          (previousReceipt.summary.uncertain ?? 0),
      ),
      uncertain_channels: [],
    };
    if (baseSummary.failed > 0) {
      const removedChannels = new Set(previousReceipt.summary.failed_channels);
      const remainingChannels = notificationPayloadChannels(remainingPayload);
      baseSummary.failed_channels = [
        ...new Set([
          ...currentSummary.failed_channels.filter(
            (channel) => !removedChannels.has(channel),
          ),
          ...remainingChannels,
        ]),
      ];
      if (baseSummary.failed_channels.length === 0) {
        baseSummary.failed_channels = [...currentSummary.failed_channels];
      }
    }
    if ((baseSummary.uncertain ?? 0) > 0) {
      const removedUncertainChannels = new Set(
        previousReceipt.summary.uncertain_channels ?? [],
      );
      baseSummary.uncertain_channels = (
        currentSummary.uncertain_channels ?? []
      ).filter((channel) => !removedUncertainChannels.has(channel));
    } else {
      delete baseSummary.uncertain;
      delete baseSummary.uncertain_channels;
    }
    const baseError = removeNotificationError(
      row.notification_error,
      previousReceipt.error,
    );
    const baseReceipt: TaskRunNotificationReceipt = {
      status: notificationStatusForSummary(baseSummary),
      summary: baseSummary,
      error: baseError,
    };
    let mergedReceipt =
      baseSummary.attempted === 0
        ? nextReceipt
        : mergeTaskRunNotificationReceipts(
            baseReceipt.status,
            baseReceipt.summary,
            baseReceipt.error ?? null,
            nextReceipt,
          );
    const shouldRetryNext =
      (nextReceipt.status === 'failed' ||
        nextReceipt.status === 'partial_failed' ||
        nextReceipt.status === 'uncertain') &&
      !!nextRetryPayload;
    const mergedPayload = mergeTaskRunNotificationPayloads(
      remainingPayload,
      shouldRetryNext ? nextRetryPayload : undefined,
    );
    mergedReceipt = keepRetryWorkNonSuccessful(mergedReceipt, mergedPayload);
    const addedNewRetryWork = notificationPayloadAddsNewWork(
      remainingPayload,
      shouldRetryNext ? nextRetryPayload : undefined,
    );
    const retryAt = new Date(now.getTime() + 1_000).toISOString();
    const availableCandidates = [
      remainingPayload ? row.notification_available_at : null,
      shouldRetryNext ? retryAt : null,
    ].filter((value): value is string => !!value);
    const result = db
      .prepare(
        `UPDATE task_runs
         SET notification_status = ?, notification_error = ?,
             notification_summary = ?, notification_payload = ?,
             notification_attempt = CASE WHEN ? THEN 0
                                         ELSE notification_attempt END,
             notification_available_at = ?,
             notification_generation = notification_generation + 1,
             updated_at = ?
         WHERE id = ? AND notification_generation = ?
           AND status NOT IN ('cancelled','missed')`,
      )
      .run(
        mergedReceipt.status,
        mergedReceipt.error ?? null,
        JSON.stringify(mergedReceipt.summary),
        mergedPayload ? JSON.stringify(mergedPayload) : null,
        addedNewRetryWork ? 1 : 0,
        mergedPayload ? (availableCandidates.sort()[0] ?? retryAt) : null,
        now.toISOString(),
        runId,
        row.notification_generation,
      );
    return result.changes === 1;
  })();
}

/** Mark a completed isolated run with no outbound IPC as intentionally skipped. */
export function finalizeTaskRunNotificationIfPending(runId: string): boolean {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE task_runs
       SET notification_status = 'skipped', notification_error = NULL,
           notification_summary = ?,
           notification_generation = notification_generation + 1,
           updated_at = ?
       WHERE id = ? AND notification_status = 'pending'
         AND notification_payload IS NULL
         AND status NOT IN ('cancelled','missed')`,
    )
    .run(
      JSON.stringify({
        attempted: 0,
        succeeded: 0,
        failed: 0,
        failed_channels: [],
      } satisfies TaskRunNotificationSummary),
      now,
      runId,
    );
  return result.changes === 1;
}

export function claimNextTaskRunNotification(
  owner: string,
  leaseMs: number,
): ClaimedTaskRunNotification | undefined {
  return claimTaskRunNotification(owner, leaseMs);
}

/** Claim notification work for one known run (used by targeted recovery/tests). */
export function claimTaskRunNotificationById(
  runId: string,
  owner: string,
  leaseMs: number,
): ClaimedTaskRunNotification | undefined {
  return claimTaskRunNotification(owner, leaseMs, runId);
}

function claimTaskRunNotification(
  owner: string,
  leaseMs: number,
  runId?: string,
): ClaimedTaskRunNotification | undefined {
  finalizeExpiredTaskRunNotificationAttempts();
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + leaseMs).toISOString();
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, status, notification_payload, notification_attempt,
                notification_lease_token, notification_generation,
                notification_status, notification_summary,
                notification_error
         FROM task_runs
         WHERE notification_payload IS NOT NULL
           AND (? IS NULL OR id = ?)
           AND (
             status IN ('success','failed','delivered')
             OR (
               status = 'cancelled'
               AND CASE
                 WHEN json_valid(notification_payload) THEN (
                   (
                     json_extract(notification_payload, '$.kind') = 'workspace_result'
                     AND json_extract(notification_payload, '$.groupRunId') = id
                     AND json_extract(notification_payload, '$.groupTaskId') IS NOT NULL
                     AND json_extract(notification_payload, '$.groupStatus') = 'cancelled'
                   )
                   OR (
                     json_extract(notification_payload, '$.kind') = 'batch'
                     AND EXISTS (
                       SELECT 1
                       FROM json_each(notification_payload, '$.items') AS item
                       WHERE json_extract(item.value, '$.kind') = 'workspace_result'
                         AND json_extract(item.value, '$.groupRunId') = id
                         AND json_extract(item.value, '$.groupTaskId') IS NOT NULL
                         AND json_extract(item.value, '$.groupStatus') = 'cancelled'
                     )
                   )
                 )
                 ELSE 0
               END
             )
           )
           AND notification_attempt < ?
           AND (
             (notification_status IN ('failed','partial_failed','uncertain','pending')
               AND notification_available_at IS NOT NULL
               AND notification_available_at <= ?
               AND notification_lease_owner IS NULL)
             OR (notification_lease_expires_at IS NOT NULL
                 AND notification_lease_expires_at <= ?)
           )
         ORDER BY CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END,
                  notification_available_at, completed_at, created_at
         LIMIT 32`,
      )
      .all(
        runId ?? null,
        runId ?? null,
        MAX_TASK_NOTIFICATION_ATTEMPTS,
        nowIso,
        nowIso,
      ) as Array<{
      id: string;
      status: TaskRunStatus;
      notification_payload: string;
      notification_attempt: number;
      notification_lease_token: number;
      notification_generation: number;
      notification_status: TaskRunNotificationStatus;
      notification_summary: string | null;
      notification_error: string | null;
    }>;
    for (const row of rows) {
      let payload: TaskRunNotificationPayload;
      try {
        payload = JSON.parse(
          row.notification_payload,
        ) as TaskRunNotificationPayload;
      } catch {
        db.prepare(
          `UPDATE task_runs SET notification_status='failed',
             notification_error='Invalid persisted notification payload',
             notification_payload=NULL, notification_available_at=NULL,
             notification_lease_owner=NULL,
             notification_lease_expires_at=NULL,
             notification_lease_payload=NULL, updated_at=?
           WHERE id=? AND notification_lease_token=?`,
        ).run(nowIso, row.id, row.notification_lease_token);
        continue;
      }
      if (
        row.status === 'cancelled' &&
        !notificationPayloadOwnsCancelledGroupWorkspaceRun(payload, row.id)
      ) {
        continue;
      }

      const token = row.notification_lease_token + 1;
      const changed = db
        .prepare(
          `UPDATE task_runs
         SET notification_lease_owner = ?, notification_lease_token = ?,
             notification_lease_expires_at = ?,
             notification_lease_payload = notification_payload,
             notification_attempt = notification_attempt + 1,
             updated_at = ?
         WHERE id = ? AND notification_lease_token = ?`,
        )
        .run(
          owner,
          token,
          expiresAt,
          nowIso,
          row.id,
          row.notification_lease_token,
        );
      if (changed.changes !== 1) continue;
      try {
        return {
          runId: row.id,
          payload,
          attempt: row.notification_attempt + 1,
          owner,
          token,
          expiresAt,
          generation: row.notification_generation,
          notificationStatus: row.notification_status,
          notificationSummary: row.notification_summary
            ? (JSON.parse(
                row.notification_summary,
              ) as TaskRunNotificationSummary)
            : null,
          notificationError: row.notification_error,
        };
      } catch {
        db.prepare(
          `UPDATE task_runs SET notification_status='failed',
             notification_error='Invalid persisted notification payload',
             notification_payload=NULL, notification_available_at=NULL,
             notification_lease_owner=NULL,
             notification_lease_expires_at=NULL,
             notification_lease_payload=NULL, updated_at=?
           WHERE id=? AND notification_lease_owner=?
             AND notification_lease_token=?`,
        ).run(nowIso, row.id, owner, token);
      }
    }
    return undefined;
  })();
}

/** A crashed final notification attempt has an unknowable delivery outcome.
 * Fence it terminally instead of replaying (duplicate risk) or busy-looping. */
export function finalizeExpiredTaskRunNotificationAttempts(): number {
  const now = new Date().toISOString();
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id, status, notification_error, notification_summary,
                notification_payload, notification_attempt,
                notification_available_at, notification_lease_owner,
                notification_lease_token, notification_lease_expires_at,
                notification_lease_payload, notification_generation
         FROM task_runs
         WHERE notification_payload IS NOT NULL
           AND notification_attempt >= ?
           AND notification_lease_owner IS NOT NULL
           AND notification_lease_expires_at IS NOT NULL
           AND notification_lease_expires_at <= ?`,
      )
      .all(MAX_TASK_NOTIFICATION_ATTEMPTS, now) as Array<
      Pick<
        TaskRunRow,
        | 'id'
        | 'status'
        | 'notification_error'
        | 'notification_summary'
        | 'notification_payload'
        | 'notification_attempt'
        | 'notification_available_at'
        | 'notification_lease_owner'
        | 'notification_lease_token'
        | 'notification_lease_expires_at'
        | 'notification_lease_payload'
        | 'notification_generation'
      >
    >;
    let changed = 0;
    for (const row of rows) {
      let currentPayload: TaskRunNotificationPayload;
      let claimedPayload: TaskRunNotificationPayload;
      let currentSummary: TaskRunNotificationSummary | null = null;
      try {
        currentPayload = JSON.parse(
          row.notification_payload!,
        ) as TaskRunNotificationPayload;
      } catch {
        // Invalid work cannot be retried safely. Treat the whole opaque value as
        // the expired claim so this row becomes terminal below.
        currentPayload = { kind: 'batch', items: [] };
      }
      try {
        // A v53 process may have crashed with a lease immediately before the
        // v54 upgrade. With no snapshot, fail closed by treating all current
        // work as the unknown final claim instead of replaying it.
        claimedPayload = JSON.parse(
          row.notification_lease_payload!,
        ) as TaskRunNotificationPayload;
      } catch {
        claimedPayload = currentPayload;
      }
      try {
        currentSummary = row.notification_summary
          ? (JSON.parse(row.notification_summary) as TaskRunNotificationSummary)
          : null;
      } catch {
        currentSummary = null;
      }
      let remainingPayload = subtractTaskRunNotificationPayload(
        currentPayload,
        claimedPayload,
      );
      const ownsCancelledGroupWorkspaceRun =
        row.status === 'cancelled' &&
        notificationPayloadOwnsCancelledGroupWorkspaceRun(
          claimedPayload,
          row.id,
        );
      if (ownsCancelledGroupWorkspaceRun) {
        // Cancellation is authoritative. Late notification-only work appended
        // before the cancellation became visible must not keep a cancelled
        // run reclaimable forever.
        remainingPayload = null;
      }
      const summary: TaskRunNotificationSummary = {
        attempted: (currentSummary?.attempted ?? 0) + 1,
        succeeded: currentSummary?.succeeded ?? 0,
        failed: (currentSummary?.failed ?? 0) + 1,
        failed_channels: [
          ...new Set([
            ...(currentSummary?.failed_channels ?? []),
            ...notificationPayloadChannels(claimedPayload),
          ]),
        ],
      };
      const error = [row.notification_error, FINAL_NOTIFICATION_UNKNOWN_ERROR]
        .filter(Boolean)
        .join('; ');
      const result = db
        .prepare(
          `UPDATE task_runs
           SET notification_status = ?, notification_error = ?,
               notification_summary = ?, notification_payload = ?,
               notification_attempt = ?, notification_available_at = ?,
               notification_lease_owner = NULL,
               notification_lease_expires_at = NULL,
               notification_lease_payload = NULL,
               notification_generation = notification_generation + 1,
               updated_at = ?
           WHERE id = ? AND notification_lease_owner = ?
             AND notification_lease_token = ?
             AND notification_lease_expires_at <= ?
             AND notification_generation = ?
             AND (
               status NOT IN ('cancelled','missed')
               OR (? = 1 AND status = 'cancelled')
             )`,
        )
        .run(
          notificationStatusForSummary(summary),
          error,
          JSON.stringify(summary),
          remainingPayload ? JSON.stringify(remainingPayload) : null,
          remainingPayload ? 0 : row.notification_attempt,
          remainingPayload
            ? (row.notification_available_at ??
                new Date(Date.now() + 1_000).toISOString())
            : null,
          now,
          row.id,
          row.notification_lease_owner,
          row.notification_lease_token,
          now,
          row.notification_generation,
          ownsCancelledGroupWorkspaceRun ? 1 : 0,
        );
      if (result.changes === 1) {
        settleDiscardedGroupWorkspaceResults(row.id, claimedPayload);
      }
      changed += result.changes;
    }
    return changed;
  })();
}

/** Extend one notification delivery lease without changing its fencing token. */
export function renewTaskRunNotificationLease(
  claim: ClaimedTaskRunNotification,
  leaseMs: number,
): boolean {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + leaseMs).toISOString();
  const result = db
    .prepare(
      `UPDATE task_runs SET notification_lease_expires_at = ?, updated_at = ?
       WHERE id = ? AND notification_payload IS NOT NULL
         AND notification_lease_owner = ? AND notification_lease_token = ?
         AND notification_lease_expires_at > ?`,
    )
    .run(expiresAt, nowIso, claim.runId, claim.owner, claim.token, nowIso);
  if (result.changes === 1) claim.expiresAt = expiresAt;
  return result.changes === 1;
}

export function completeTaskRunNotificationAttempt(
  claim: ClaimedTaskRunNotification,
  receipt: TaskRunNotificationReceipt,
  retryPayload?: TaskRunNotificationPayload,
): boolean {
  const now = new Date();
  const nowIso = now.toISOString();
  const workerRetryable =
    (receipt.status === 'failed' ||
      receipt.status === 'partial_failed' ||
      receipt.status === 'uncertain') &&
    claim.attempt < MAX_TASK_NOTIFICATION_ATTEMPTS &&
    !!retryPayload;
  const delayMs = Math.min(60_000, 1_000 * 2 ** Math.max(0, claim.attempt - 1));
  const workerAvailableAt = workerRetryable
    ? new Date(now.getTime() + delayMs).toISOString()
    : null;
  const ownsCancelledGroupWorkspaceRun =
    notificationPayloadOwnsCancelledGroupWorkspaceRun(
      claim.payload,
      claim.runId,
    );
  return db.transaction(() => {
    const row = db
      .prepare(
        `SELECT status, notification_status, notification_error,
                notification_summary, notification_payload,
                notification_attempt, notification_available_at,
                notification_lease_owner, notification_lease_token,
                notification_lease_expires_at, notification_generation
         FROM task_runs WHERE id = ?`,
      )
      .get(claim.runId) as
      | Pick<
          TaskRunRow,
          | 'status'
          | 'notification_status'
          | 'notification_error'
          | 'notification_summary'
          | 'notification_payload'
          | 'notification_attempt'
          | 'notification_available_at'
          | 'notification_lease_owner'
          | 'notification_lease_token'
          | 'notification_lease_expires_at'
          | 'notification_generation'
        >
      | undefined;
    if (
      !row ||
      (row.status === 'cancelled' && !ownsCancelledGroupWorkspaceRun) ||
      row.status === 'missed' ||
      row.notification_lease_owner !== claim.owner ||
      row.notification_lease_token !== claim.token ||
      !row.notification_lease_expires_at ||
      row.notification_lease_expires_at <= nowIso
    ) {
      return false;
    }

    let currentPayload: TaskRunNotificationPayload | null = null;
    let currentSummary: TaskRunNotificationSummary | null = null;
    try {
      currentPayload = row.notification_payload
        ? (JSON.parse(row.notification_payload) as TaskRunNotificationPayload)
        : null;
      currentSummary = row.notification_summary
        ? (JSON.parse(row.notification_summary) as TaskRunNotificationSummary)
        : null;
    } catch {
      return false;
    }

    const concurrentWrite = row.notification_generation !== claim.generation;
    const latePayload = concurrentWrite
      ? subtractTaskRunNotificationPayload(currentPayload, claim.payload)
      : null;
    const cancelledAuthoritative =
      row.status === 'cancelled' && ownsCancelledGroupWorkspaceRun;
    const nextPayload = cancelledAuthoritative
      ? workerRetryable
        ? cancelledGroupWorkspaceRetryPayload(retryPayload, claim.runId)
        : null
      : mergeTaskRunNotificationPayloads(
          latePayload,
          workerRetryable ? retryPayload : undefined,
        );

    // A final-attempt crash is terminal historical evidence: later work may
    // succeed, but it cannot retroactively prove that unknown delivery A did
    // not happen. Preserve that audit receipt while settling fresh batch B.
    const claimedSummaryIsHistoricalSuccess =
      !!claim.notificationSummary &&
      claim.notificationSummary.failed === 0 &&
      (claim.notificationStatus === 'pending' ||
        claim.notificationError === PENDING_NOTIFICATION_RETRY_ERROR);
    const claimedSummaryHasUncertainty =
      claim.notificationStatus === 'uncertain' &&
      !!claim.notificationSummary &&
      (claim.notificationSummary.uncertain ?? 0) > 0;
    let nextReceipt =
      currentSummary &&
      row.notification_error?.includes(FINAL_NOTIFICATION_UNKNOWN_ERROR)
        ? mergeTaskRunNotificationReceipts(
            row.notification_status,
            currentSummary,
            row.notification_error,
            receipt,
          )
        : claimedSummaryHasUncertainty && claim.notificationSummary
          ? mergeTaskRunNotificationReceipts(
              'uncertain',
              claim.notificationSummary,
              claim.notificationError,
              receipt,
            )
          : claimedSummaryIsHistoricalSuccess && claim.notificationSummary
            ? mergeTaskRunNotificationReceipts(
                notificationStatusForSummary(claim.notificationSummary),
                claim.notificationSummary,
                null,
                receipt,
              )
            : receipt;
    if (concurrentWrite) {
      const lateSummary = subtractNotificationSummary(
        currentSummary,
        claim.notificationSummary,
        latePayload,
      );
      if (
        lateSummary.attempted > 0 ||
        lateSummary.succeeded > 0 ||
        lateSummary.failed > 0
      ) {
        nextReceipt = mergeTaskRunNotificationReceipts(
          nextReceipt.status,
          nextReceipt.summary,
          nextReceipt.error ?? null,
          {
            status: notificationStatusForSummary(lateSummary),
            summary: lateSummary,
            error: subtractNotificationError(
              row.notification_error,
              claim.notificationError,
            ),
          },
        );
      }
    }
    nextReceipt = keepRetryWorkNonSuccessful(nextReceipt, nextPayload);

    const availableCandidates = [
      latePayload ? row.notification_available_at : null,
      workerRetryable ? workerAvailableAt : null,
    ].filter((value): value is string => !!value);
    const nextAvailableAt = nextPayload
      ? (availableCandidates.sort()[0] ??
        new Date(now.getTime() + 1_000).toISOString())
      : null;
    // The late payload was appended after this claim began and has not itself
    // consumed an attempt. Reset the shared batch counter so its next claim is
    // attempt 1 (and the merged batch receives a complete retry budget).
    const nextAttempt =
      latePayload && !cancelledAuthoritative ? 0 : row.notification_attempt;
    const result = db
      .prepare(
        `UPDATE task_runs
         SET notification_status = ?, notification_error = ?,
             notification_summary = ?, notification_payload = ?,
             notification_attempt = ?, notification_available_at = ?,
             notification_lease_owner = NULL,
             notification_lease_expires_at = NULL,
             notification_lease_payload = NULL,
             notification_generation = notification_generation + 1,
             updated_at = ?
         WHERE id = ? AND notification_lease_owner = ?
           AND notification_lease_token = ?
           AND notification_lease_expires_at > ?
           AND notification_generation = ?
           AND (
             status NOT IN ('cancelled','missed')
             OR (? = 1 AND status = 'cancelled')
           )`,
      )
      .run(
        nextReceipt.status,
        nextReceipt.error ?? null,
        JSON.stringify(nextReceipt.summary),
        nextPayload ? JSON.stringify(nextPayload) : null,
        nextAttempt,
        nextAvailableAt,
        nowIso,
        claim.runId,
        claim.owner,
        claim.token,
        nowIso,
        row.notification_generation,
        ownsCancelledGroupWorkspaceRun ? 1 : 0,
      );
    const discardedPayload =
      !workerRetryable &&
      (receipt.status === 'failed' ||
        receipt.status === 'partial_failed' ||
        receipt.status === 'uncertain')
        ? (retryPayload ?? claim.payload)
        : null;
    if (result.changes === 1 && discardedPayload) {
      settleDiscardedGroupWorkspaceResults(claim.runId, discardedPayload);
    }
    return result.changes === 1;
  })();
}

/** Earliest retry/queued admission or expired running lease. */
export function getNextTaskRunWakeAt(): string | null {
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT MIN(wake_at) AS wake_at FROM (
         SELECT available_at AS wake_at FROM task_runs
           WHERE status IN ('queued','retry_wait')
         UNION ALL
         SELECT lease_expires_at AS wake_at FROM task_runs
           WHERE status = 'running' AND lease_expires_at IS NOT NULL
         UNION ALL
         SELECT notification_available_at AS wake_at FROM task_runs
           WHERE notification_payload IS NOT NULL
             AND notification_attempt < 5
             AND notification_available_at IS NOT NULL
             AND notification_lease_owner IS NULL
             AND status IN ('success','failed','delivered')
             AND notification_status IN ('failed','partial_failed','uncertain','pending')
         UNION ALL
         SELECT notification_lease_expires_at AS wake_at FROM task_runs
           WHERE notification_lease_owner IS NOT NULL
             AND notification_lease_expires_at IS NOT NULL
             AND (notification_attempt < 5 OR notification_lease_expires_at > ?)
       )`,
    )
    .get(now) as { wake_at: string | null };
  const cancelledWorkspaceRows = db
    .prepare(
      `SELECT id, notification_payload, notification_available_at
       FROM task_runs
       WHERE status = 'cancelled'
         AND notification_payload IS NOT NULL
         AND notification_attempt < ?
         AND notification_available_at IS NOT NULL
         AND notification_lease_owner IS NULL
         AND notification_status IN ('failed','partial_failed','uncertain','pending')`,
    )
    .all(MAX_TASK_NOTIFICATION_ATTEMPTS) as Array<{
    id: string;
    notification_payload: string;
    notification_available_at: string;
  }>;
  let cancelledWakeAt: string | null = null;
  for (const candidate of cancelledWorkspaceRows) {
    try {
      const payload = JSON.parse(
        candidate.notification_payload,
      ) as TaskRunNotificationPayload;
      if (
        !notificationPayloadOwnsCancelledGroupWorkspaceRun(
          payload,
          candidate.id,
        )
      ) {
        continue;
      }
      if (
        !cancelledWakeAt ||
        candidate.notification_available_at < cancelledWakeAt
      ) {
        cancelledWakeAt = candidate.notification_available_at;
      }
    } catch {
      // Invalid cancelled payloads are not scheduler-owned repair work.
    }
  }
  return (
    [row.wake_at, cancelledWakeAt]
      .filter((value): value is string => !!value)
      .sort()[0] ?? null
  );
}

export function getNextScheduledTaskWakeAt(): string | null {
  const row = db
    .prepare(
      `SELECT MIN(next_run) AS wake_at FROM scheduled_tasks
       WHERE status = 'active' AND deleted_at IS NULL AND next_run IS NOT NULL`,
    )
    .get() as { wake_at: string | null };
  return row.wake_at ?? null;
}

export function logTaskRun(log: TaskRunLog): void {
  db.prepare(
    `
    INSERT INTO task_run_logs (task_id, run_at, duration_ms, status, result, error)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(
    log.task_id,
    log.run_at,
    log.duration_ms,
    log.status,
    log.result,
    log.error,
  );
}

export function logTaskRunStart(taskId: string): number {
  const result = db
    .prepare(
      `
    INSERT INTO task_run_logs (task_id, run_at, duration_ms, status, result, error)
    VALUES (?, ?, 0, 'running', NULL, NULL)
  `,
    )
    .run(taskId, new Date().toISOString());
  return Number(result.lastInsertRowid);
}

export function updateTaskRunLog(
  id: number,
  updates: {
    duration_ms: number;
    status: 'success' | 'error';
    result: string | null;
    error: string | null;
  },
): void {
  db.prepare(
    `
    UPDATE task_run_logs SET duration_ms = ?, status = ?, result = ?, error = ?
    WHERE id = ?
  `,
  ).run(updates.duration_ms, updates.status, updates.result, updates.error, id);
}

export function cleanupStaleRunningLogs(): number {
  const result = db
    .prepare(
      `
    UPDATE task_run_logs SET status = 'error', error = 'Process crashed before completion'
    WHERE status = 'running'
  `,
    )
    .run();
  return result.changes;
}

export function cleanupOldTaskRunLogs(retentionDays = 30): number {
  const cutoff = new Date(
    Date.now() - retentionDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  const result = db
    .prepare(`DELETE FROM task_run_logs WHERE run_at < ?`)
    .run(cutoff);
  const durable = db
    .prepare(
      `DELETE FROM task_runs
       WHERE completed_at IS NOT NULL AND completed_at < ?
         AND status IN ('success','failed','cancelled','missed')`,
    )
    .run(cutoff);
  return result.changes + durable.changes;
}

export function cleanupOldDailyUsage(retentionDays = 90): number {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const result = db
    .prepare('DELETE FROM daily_usage WHERE date < ?')
    .run(cutoff);
  return result.changes;
}

export function cleanupOldBillingAuditLog(retentionDays = 365): number {
  const cutoff = new Date(
    Date.now() - retentionDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  const result = db
    .prepare('DELETE FROM billing_audit_log WHERE created_at < ?')
    .run(cutoff);
  return result.changes;
}

// --- Router state accessors ---

export function getRouterState(key: string): string | undefined {
  const row = db
    .prepare('SELECT value FROM router_state WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function setRouterState(key: string, value: string): void {
  db.prepare(
    'INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)',
  ).run(key, value);
}

/**
 * Persist several router_state keys in one transaction. The cursor save path
 * runs on every processed message batch; four independent auto-committed
 * writes meant four WAL syncs where one suffices.
 */
export function setRouterStateBatch(
  entries: ReadonlyArray<readonly [key: string, value: string]>,
): void {
  if (entries.length === 0) return;
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)',
  );
  db.transaction(() => {
    for (const [key, value] of entries) stmt.run(key, value);
  })();
}

/** All chat JIDs currently present, for cursor-map pruning. */
export function getAllChatJids(): string[] {
  return (
    db.prepare('SELECT jid FROM chats').all() as Array<{ jid: string }>
  ).map((row) => row.jid);
}

export function deleteRouterState(key: string): void {
  db.prepare('DELETE FROM router_state WHERE key = ?').run(key);
}

export function getRouterStateByPrefix(
  prefix: string,
): Array<{ key: string; value: string }> {
  return db
    .prepare('SELECT key, value FROM router_state WHERE key LIKE ?')
    .all(`${prefix}%`) as Array<{ key: string; value: string }>;
}

// --- Session accessors ---

export function getSession(
  groupFolder: string,
  agentId?: string | null,
): string | undefined {
  const effectiveAgentId = agentId || '';
  const row = db
    .prepare(
      'SELECT session_id FROM sessions WHERE group_folder = ? AND agent_id = ?',
    )
    .get(groupFolder, effectiveAgentId) as { session_id: string } | undefined;
  return row?.session_id;
}

function sessionChannelOwnerKey(
  groupFolder: string,
  agentId?: string | null,
): string {
  return `channel_session_owner:${groupFolder}:${agentId || 'main'}`;
}

const CONVERSATION_HISTORY_ISOLATION_PREFIX = 'conversation_history_isolation:';

/**
 * Durable marker written after a legacy direct mount proves the workspace main
 * history may contain private conversation content. The Web transcript remains
 * intact; affected rows are unavailable only to model-context recovery.
 */
export function getConversationHistoryIsolationMarker(
  chatJid: string,
): string | undefined {
  return getRouterState(`${CONVERSATION_HISTORY_ISOLATION_PREFIX}${chatJid}`);
}

/**
 * Atomically invalidate a workspace main resume lifecycle once. The marker
 * makes this idempotent: a later retry must not delete a clean session that the
 * workspace created after this migration completed.
 */
function isolateLegacyDirectWorkspaceMain(
  workspaceJid: string,
  groupFolder: string,
  isolationStartedAt: string,
): boolean {
  const inserted = db
    .prepare('INSERT OR IGNORE INTO router_state (key, value) VALUES (?, ?)')
    .run(
      `${CONVERSATION_HISTORY_ISOLATION_PREFIX}${workspaceJid}`,
      isolationStartedAt,
    );
  if (inserted.changes === 0) return false;

  db.prepare(
    'UPDATE messages SET history_recovery_allowed = 0 WHERE chat_jid = ?',
  ).run(workspaceJid);
  db.prepare(
    "DELETE FROM sessions WHERE group_folder = ? AND agent_id = ''",
  ).run(groupFolder);
  db.prepare(
    "DELETE FROM workspace_runtime_sessions WHERE group_folder = ? AND runtime_agent_id = ''",
  ).run(groupFolder);
  db.prepare('DELETE FROM router_state WHERE key = ?').run(
    sessionChannelOwnerKey(groupFolder, null),
  );
  return true;
}

/**
 * Force a new conversation-history isolation generation for a workspace main
 * lifecycle. Unlike `isolateLegacyDirectWorkspaceMain`, this overwrites an
 * existing marker and re-fences every current main-history row, including
 * post-marker leaks. Used by the one-time leftover-DM repair tool — not by
 * schema migrations.
 */
export function resetWorkspaceMainIsolationGeneration(
  workspaceJid: string,
  groupFolder: string,
  isolationStartedAt = new Date().toISOString(),
): string {
  db.prepare(
    'INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)',
  ).run(
    `${CONVERSATION_HISTORY_ISOLATION_PREFIX}${workspaceJid}`,
    isolationStartedAt,
  );
  db.prepare(
    'UPDATE messages SET history_recovery_allowed = 0 WHERE chat_jid = ?',
  ).run(workspaceJid);
  db.prepare(
    "DELETE FROM sessions WHERE group_folder = ? AND agent_id = ''",
  ).run(groupFolder);
  db.prepare(
    "DELETE FROM workspace_runtime_sessions WHERE group_folder = ? AND runtime_agent_id = ''",
  ).run(groupFolder);
  db.prepare('DELETE FROM router_state WHERE key = ?').run(
    sessionChannelOwnerKey(groupFolder, null),
  );
  return isolationStartedAt;
}

export function runImmediateTransaction<T>(fn: () => T): T {
  return db.transaction(fn).immediate();
}

/** Distinct inbound sources still eligible for model-context recovery. */
export function listRecoverableInboundSourceJids(chatJid: string): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT source_jid FROM messages
         WHERE chat_jid = ? AND is_from_me = 0 AND history_recovery_allowed = 1
           AND source_jid IS NOT NULL`,
      )
      .all(chatJid) as Array<{ source_jid: string }>
  ).map((row) => row.source_jid);
}

/** Recoverable inbound rows whose source is one of the given JIDs. */
export function countRecoverableInboundMessagesFromSources(
  chatJid: string,
  sourceJids: readonly string[],
): number {
  const unique = [...new Set(sourceJids.filter(Boolean))];
  if (unique.length === 0) return 0;
  const placeholders = unique.map(() => '?').join(', ');
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM messages
       WHERE chat_jid = ? AND is_from_me = 0 AND history_recovery_allowed = 1
         AND source_jid IN (${placeholders})`,
    )
    .get(chatJid, ...unique) as { n: number };
  return Number(row.n);
}

/** The first native transport that owns a logical warm Session. */
export function getSessionChannelOwner(
  groupFolder: string,
  agentId?: string | null,
): string | undefined {
  return getRouterState(sessionChannelOwnerKey(groupFolder, agentId));
}

/** Persist-once: later Web or sibling IM inputs cannot steal ownership. */
export function setSessionChannelOwnerOnce(
  groupFolder: string,
  agentId: string | null | undefined,
  sourceJid: string,
): string {
  const key = sessionChannelOwnerKey(groupFolder, agentId);
  db.prepare(
    'INSERT OR IGNORE INTO router_state (key, value) VALUES (?, ?)',
  ).run(key, sourceJid);
  return getRouterState(key) ?? sourceJid;
}

export function setSession(
  groupFolder: string,
  sessionId: string,
  agentId?: string | null,
  agentIdentity?: {
    agentProfileId?: string | null;
    agentProfileVersion?: number | null;
    identityHash?: string | null;
  },
): void {
  const effectiveAgentId = agentId || '';
  db.transaction(() => {
    db.prepare(
      `INSERT INTO sessions (group_folder, session_id, agent_id) VALUES (?, ?, ?)
       ON CONFLICT(group_folder, agent_id) DO UPDATE SET session_id = excluded.session_id`,
    ).run(groupFolder, sessionId, effectiveAgentId);
    if (agentIdentity) {
      db.prepare(
        `UPDATE sessions
         SET agent_profile_id = ?, agent_profile_version = ?, identity_hash = ?
         WHERE group_folder = ? AND agent_id = ?`,
      ).run(
        agentIdentity.agentProfileId ?? null,
        agentIdentity.agentProfileVersion ?? null,
        agentIdentity.identityHash ?? null,
        groupFolder,
        effectiveAgentId,
      );
    }
    syncWorkspaceRuntimeSessionProjection(groupFolder, effectiveAgentId);
  })();
}

export function deleteSession(
  groupFolder: string,
  agentId?: string | null,
): void {
  const effectiveAgentId = agentId || '';
  db.transaction(() => {
    db.prepare(
      'DELETE FROM sessions WHERE group_folder = ? AND agent_id = ?',
    ).run(groupFolder, effectiveAgentId);
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE group_folder = ? AND runtime_agent_id = ?',
    ).run(groupFolder, effectiveAgentId);
  })();
}

/**
 * Forget the transport identity of a logical conversation. SDK/provider resume
 * resets must not call this: the first native channel remains the Session
 * owner across model/profile recovery. Only explicit conversation deletion or
 * user-requested reset starts a new channel-ownership lifecycle.
 */
export function clearSessionChannelOwner(
  groupFolder: string,
  agentId?: string | null,
): void {
  db.prepare('DELETE FROM router_state WHERE key = ?').run(
    sessionChannelOwnerKey(groupFolder, agentId),
  );
}

/** Invalidate every SDK resume token associated with a workspace. */
export function deleteWorkspaceSessions(groupFolder: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE group_folder = ?').run(groupFolder);
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE group_folder = ?',
    ).run(groupFolder);
  })();
}

/**
 * Get the provider_id bound to a session (group_folder + agent_id).
 * Returns undefined if no row or no binding recorded.
 *
 * Used by ProviderPool sticky-selection: when resuming a Claude session that
 * already produced thinking blocks, route back to the same provider/account so
 * thinking-block signatures validate.
 */
export function getSessionProviderId(
  groupFolder: string,
  agentId?: string | null,
): string | undefined {
  const effectiveAgentId = agentId || '';
  const row = db
    .prepare(
      'SELECT provider_id FROM sessions WHERE group_folder = ? AND agent_id = ?',
    )
    .get(groupFolder, effectiveAgentId) as
    | { provider_id: string | null }
    | undefined;
  return row?.provider_id ?? undefined;
}

/**
 * Bind a session to a specific provider_id, or clear the binding (provider_id=null).
 * Upserts a sessions row if one does not yet exist (with empty session_id).
 */
export function setSessionProviderId(
  groupFolder: string,
  agentId: string | null | undefined,
  providerId: string | null,
): void {
  const effectiveAgentId = agentId || '';
  db.transaction(() => {
    db.prepare(
      `INSERT INTO sessions (group_folder, session_id, agent_id, provider_id)
       VALUES (?, '', ?, ?)
       ON CONFLICT(group_folder, agent_id) DO UPDATE SET provider_id = excluded.provider_id`,
    ).run(groupFolder, effectiveAgentId, providerId);
    syncWorkspaceRuntimeSessionProjection(groupFolder, effectiveAgentId);
  })();
}

/** Persisted session namespaces currently bound to one Provider account. */
export function listSessionNamespacesForProviderId(providerId: string): Array<{
  groupFolder: string;
  agentId: string | null;
}> {
  if (!isDatabaseInitialized()) return [];
  const rows = db
    .prepare(
      `SELECT group_folder, agent_id
       FROM sessions
       WHERE provider_id = ?`,
    )
    .all(providerId) as Array<{
    group_folder: string;
    agent_id: string | null;
  }>;
  return rows.map((row) => ({
    groupFolder: row.group_folder,
    agentId: row.agent_id || null,
  }));
}

export function deleteAllSessionsForFolder(groupFolder: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE group_folder = ?').run(groupFolder);
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE group_folder = ?',
    ).run(groupFolder);
    db.prepare('DELETE FROM router_state WHERE key LIKE ?').run(
      `channel_session_owner:${groupFolder}:%`,
    );
  })();
}

export interface SessionAgentIdentity {
  agent_profile_id: string | null;
  agent_profile_version: number | null;
  identity_hash: string | null;
}

export function getSessionAgentIdentity(
  groupFolder: string,
  agentId?: string | null,
): SessionAgentIdentity | undefined {
  const effectiveAgentId = agentId || '';
  const row = db
    .prepare(
      `SELECT agent_profile_id, agent_profile_version, identity_hash
       FROM sessions
       WHERE group_folder = ? AND agent_id = ?`,
    )
    .get(groupFolder, effectiveAgentId) as SessionAgentIdentity | undefined;
  return row;
}

const DEFAULT_AGENT_PROFILE_RUNTIME_POLICY: AgentProfileRuntimePolicy = {
  reasoning: { effort: 'inherit' },
  context: {
    source: 'managed',
    auto_compact_window: 0,
    auto_compact_percentage: 0,
  },
  skills: { mode: 'inherit', ids: [] },
  mcp: { mode: 'inherit', ids: [] },
};

type RuntimePolicyInput = Partial<{
  reasoning: Partial<AgentProfileRuntimePolicy['reasoning']> | null;
  context: Partial<AgentProfileRuntimePolicy['context']> | null;
  skills:
    | (Partial<Omit<AgentProfileRuntimePolicy['skills'], 'host'>> & {
        host?: Partial<
          NonNullable<AgentProfileRuntimePolicy['skills']['host']>
        > | null;
      })
    | null;
  mcp: Partial<AgentProfileRuntimePolicy['mcp']> | null;
}>;

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeMode<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

export function normalizeAgentProfileRuntimePolicy(
  input?: RuntimePolicyInput | AgentProfileRuntimePolicy | null,
): AgentProfileRuntimePolicy {
  const raw = (input ?? {}) as RuntimePolicyInput | AgentProfileRuntimePolicy;
  const normalized: AgentProfileRuntimePolicy = {
    reasoning: {
      effort: normalizeAgentEffort(raw.reasoning?.effort),
    },
    context: {
      source: normalizeMode(
        raw.context?.source,
        ['managed', 'host_claude'] as const,
        'managed',
      ),
      auto_compact_window: (() => {
        const value = raw.context?.auto_compact_window;
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value <= 0
        ) {
          return 0;
        }
        return Math.min(1_000_000, Math.max(100_000, Math.floor(value)));
      })(),
      auto_compact_percentage: (() => {
        const value = raw.context?.auto_compact_percentage;
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value <= 0
        ) {
          return 0;
        }
        return Math.min(90, Math.max(50, Math.floor(value)));
      })(),
    },
    skills: {
      mode: normalizeMode(
        raw.skills?.mode,
        ['inherit', 'custom', 'disabled'] as const,
        'inherit',
      ),
      ids: normalizeIdList(raw.skills?.ids),
      ...(raw.skills?.host
        ? {
            host: {
              mode: normalizeMode(
                raw.skills.host.mode,
                ['inherit', 'custom', 'disabled'] as const,
                'disabled',
              ),
              ids: normalizeIdList(raw.skills.host.ids),
            },
          }
        : {}),
    },
    mcp: {
      mode: normalizeMode(
        raw.mcp?.mode,
        ['inherit', 'custom', 'disabled'] as const,
        'inherit',
      ),
      ids: normalizeIdList(raw.mcp?.ids),
    },
  };
  if (normalized.context.auto_compact_percentage > 0) {
    normalized.context.auto_compact_window = 0;
  }
  return normalized;
}

/** Merge a PATCH-shaped policy without resetting omitted sibling fields. */
export function mergeAgentProfileRuntimePolicy(
  current: AgentProfileRuntimePolicy,
  patch: RuntimePolicyInput | AgentProfileRuntimePolicy | null,
): AgentProfileRuntimePolicy {
  if (patch === null) return normalizeAgentProfileRuntimePolicy();
  const has = (key: keyof RuntimePolicyInput) =>
    Object.prototype.hasOwnProperty.call(patch, key);
  const mergeCapability = <T extends 'skills' | 'mcp'>(key: T) => {
    const value = patch[key];
    if (value === null) return DEFAULT_AGENT_PROFILE_RUNTIME_POLICY[key];
    const merged = {
      mode: value?.mode ?? current[key].mode,
      ids: value?.ids ?? current[key].ids,
    };
    if (key !== 'skills') return merged;
    const skillsValue = value as RuntimePolicyInput['skills'];
    if (skillsValue?.host === null) return merged;
    const currentHost = current.skills.host;
    if (skillsValue?.host !== undefined) {
      return {
        ...merged,
        host: {
          mode: skillsValue.host.mode ?? currentHost?.mode ?? 'disabled',
          ids: skillsValue.host.ids ?? currentHost?.ids ?? [],
        },
      };
    }
    return currentHost ? { ...merged, host: currentHost } : merged;
  };

  return normalizeAgentProfileRuntimePolicy({
    reasoning: has('reasoning')
      ? patch.reasoning === null
        ? DEFAULT_AGENT_PROFILE_RUNTIME_POLICY.reasoning
        : {
            effort: patch.reasoning?.effort ?? current.reasoning.effort,
          }
      : current.reasoning,
    context: has('context')
      ? patch.context === null
        ? DEFAULT_AGENT_PROFILE_RUNTIME_POLICY.context
        : {
            source: patch.context?.source ?? current.context.source,
            auto_compact_window:
              patch.context?.auto_compact_window ??
              current.context.auto_compact_window,
            auto_compact_percentage:
              patch.context?.auto_compact_percentage ??
              current.context.auto_compact_percentage,
          }
      : current.context,
    skills: has('skills') ? mergeCapability('skills') : current.skills,
    mcp: has('mcp') ? mergeCapability('mcp') : current.mcp,
  });
}

export function serializeAgentProfileRuntimePolicy(
  input?: RuntimePolicyInput | AgentProfileRuntimePolicy | null,
): string {
  return JSON.stringify(normalizeAgentProfileRuntimePolicy(input));
}

/** Persist the v69 inherited effort default into legacy runtime-policy JSON. */
export function migrateAgentProfileEffortPolicy(): number {
  const rows = db
    .prepare('SELECT id, runtime_policy FROM agent_profiles')
    .all() as Array<{ id: string; runtime_policy: unknown }>;
  const update = db.prepare(
    'UPDATE agent_profiles SET runtime_policy = ? WHERE id = ?',
  );
  let migrated = 0;
  db.transaction(() => {
    for (const row of rows) {
      let next: Record<string, unknown> | AgentProfileRuntimePolicy;
      try {
        const parsed =
          typeof row.runtime_policy === 'string'
            ? JSON.parse(row.runtime_policy)
            : row.runtime_policy;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Legacy Agent runtime policy is not an object');
        }
        const raw = parsed as Record<string, unknown>;
        const rawReasoning =
          raw.reasoning &&
          typeof raw.reasoning === 'object' &&
          !Array.isArray(raw.reasoning)
            ? (raw.reasoning as Record<string, unknown>)
            : {};
        next = {
          ...raw,
          reasoning: {
            ...rawReasoning,
            effort: normalizeAgentEffort(rawReasoning.effort),
          },
        };
      } catch {
        // Invalid legacy JSON is normalized to the safe inherited default.
        next = normalizeAgentProfileRuntimePolicy();
      }
      const serialized = JSON.stringify(next);
      if (serialized === row.runtime_policy) continue;
      update.run(serialized, row.id);
      migrated += 1;
    }
  })();
  return migrated;
}

/**
 * Remove the retired Agent-level tool boundary from persisted profiles.
 * Profiles that previously restricted tools receive a new identity version so
 * their next run cannot resume a session created under the old restriction.
 */
function removeLegacyAgentToolPolicies(): void {
  const rows = db.prepare('SELECT * FROM agent_profiles').all() as Array<
    Record<string, unknown>
  >;
  const legacyRows = rows.filter((row) => {
    try {
      const parsed =
        typeof row.runtime_policy === 'string'
          ? JSON.parse(row.runtime_policy)
          : row.runtime_policy;
      return (
        parsed !== null &&
        typeof parsed === 'object' &&
        Object.prototype.hasOwnProperty.call(parsed, 'tools')
      );
    } catch {
      return false;
    }
  });
  if (legacyRows.length === 0) return;

  const update = db.prepare(
    `UPDATE agent_profiles
     SET runtime_policy = ?, identity_hash = ?, version = ?, updated_at = ?
     WHERE id = ?`,
  );
  const now = new Date().toISOString();
  db.transaction(() => {
    for (const row of legacyRows) {
      const profile = mapAgentProfileRow(row);
      const identityHash = computeAgentProfileIdentityHash(
        profile,
        profile.runtime_policy,
        profile.name,
      );
      const identityChanged = identityHash !== profile.identity_hash;
      update.run(
        serializeAgentProfileRuntimePolicy(profile.runtime_policy),
        identityHash,
        identityChanged ? profile.version + 1 : profile.version,
        identityChanged ? now : profile.updated_at,
        profile.id,
      );
    }
  })();
  logger.info(
    { rows: legacyRows.length },
    'Removed retired Agent tool policies from persisted profiles',
  );
}

export function migrateAgentProfileAutoCompactWindow(
  legacyValue: number | undefined,
): number {
  if (legacyValue === undefined) return 0;
  const value = Math.min(1_000_000, Math.max(100_000, Math.floor(legacyValue)));
  const rows = db
    .prepare(
      'SELECT id, runtime_policy FROM agent_profiles WHERE is_default = 0',
    )
    .all() as Array<{ id: string; runtime_policy: unknown }>;
  const update = db.prepare(
    'UPDATE agent_profiles SET runtime_policy = ? WHERE id = ?',
  );
  let migrated = 0;
  db.transaction(() => {
    for (const row of rows) {
      let raw: Record<string, unknown> = {};
      try {
        const parsed =
          typeof row.runtime_policy === 'string'
            ? JSON.parse(row.runtime_policy)
            : row.runtime_policy;
        if (parsed && typeof parsed === 'object') {
          raw = parsed as Record<string, unknown>;
        }
      } catch {
        // Invalid legacy policy is normalized below.
      }
      const rawContext =
        raw.context && typeof raw.context === 'object'
          ? (raw.context as Record<string, unknown>)
          : {};
      if (
        Object.prototype.hasOwnProperty.call(rawContext, 'auto_compact_window')
      ) {
        continue;
      }
      const normalized = normalizeAgentProfileRuntimePolicy(
        raw as RuntimePolicyInput,
      );
      normalized.context.auto_compact_window = value;
      update.run(JSON.stringify(normalized), row.id);
      migrated += 1;
    }
  })();
  return migrated;
}

function parseAgentProfileRuntimePolicy(
  raw: unknown,
): AgentProfileRuntimePolicy {
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as RuntimePolicyInput;
      return normalizeAgentProfileRuntimePolicy(parsed);
    } catch {
      return normalizeAgentProfileRuntimePolicy();
    }
  }
  if (raw && typeof raw === 'object') {
    return normalizeAgentProfileRuntimePolicy(raw as RuntimePolicyInput);
  }
  return normalizeAgentProfileRuntimePolicy();
}

export function computeAgentProfileIdentityHash(
  identityPrompt: string,
  includeClaudePreset?: boolean,
  runtimePolicy?: RuntimePolicyInput | AgentProfileRuntimePolicy | null,
  name?: string,
): string;
export function computeAgentProfileIdentityHash(
  prompts: AgentProfilePrompts,
  runtimePolicy?: RuntimePolicyInput | AgentProfileRuntimePolicy | null,
  name?: string,
): string;
export function computeAgentProfileIdentityHash(
  promptsOrIdentity: string | AgentProfilePrompts,
  includeOrRuntime:
    | boolean
    | RuntimePolicyInput
    | AgentProfileRuntimePolicy
    | null = true,
  runtimeOrName?:
    | RuntimePolicyInput
    | AgentProfileRuntimePolicy
    | null
    | string,
  legacyName = '',
): string {
  const legacyCall = typeof promptsOrIdentity === 'string';
  const prompts = legacyCall
    ? normalizeAgentProfilePrompts({
        identity_prompt: promptsOrIdentity,
        prompt_mode: promptModeFromLegacyPreset(
          typeof includeOrRuntime === 'boolean' ? includeOrRuntime : true,
        ),
      })
    : normalizeAgentProfilePrompts(promptsOrIdentity);
  const runtimePolicy = legacyCall
    ? (runtimeOrName as
        | RuntimePolicyInput
        | AgentProfileRuntimePolicy
        | null
        | undefined)
    : (includeOrRuntime as
        | RuntimePolicyInput
        | AgentProfileRuntimePolicy
        | null
        | undefined);
  const name = legacyCall
    ? legacyName
    : typeof runtimeOrName === 'string'
      ? runtimeOrName
      : '';
  const normalizedPolicy = normalizeAgentProfileRuntimePolicy(runtimePolicy);
  const payload: {
    prompts: AgentProfilePrompts;
    runtimePolicy?: Record<string, unknown>;
    name?: string;
  } = { prompts };
  const identityPolicy = {
    ...(normalizedPolicy.reasoning.effort === 'inherit'
      ? {}
      : { reasoning: normalizedPolicy.reasoning }),
    context: { source: normalizedPolicy.context.source },
    skills: normalizedPolicy.skills,
    mcp: normalizedPolicy.mcp,
  };
  const defaultIdentityPolicy = {
    context: { source: DEFAULT_AGENT_PROFILE_RUNTIME_POLICY.context.source },
    skills: DEFAULT_AGENT_PROFILE_RUNTIME_POLICY.skills,
    mcp: DEFAULT_AGENT_PROFILE_RUNTIME_POLICY.mcp,
  };
  if (name) payload.name = name;
  if (
    JSON.stringify(identityPolicy) !== JSON.stringify(defaultIdentityPolicy)
  ) {
    payload.runtimePolicy = identityPolicy;
  }
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
}

function mapAgentProfilePromptVersionRow(
  row: Record<string, unknown>,
): AgentProfilePromptVersion {
  return {
    id: String(row.id),
    agent_profile_id: String(row.agent_profile_id),
    version: Number(row.version),
    name: String(row.name),
    identity_prompt: String(row.identity_prompt ?? ''),
    soul_prompt: String(row.soul_prompt ?? ''),
    agents_prompt: String(row.agents_prompt ?? ''),
    tools_prompt: String(row.tools_prompt ?? ''),
    prompt_mode: row.prompt_mode === 'replace' ? 'replace' : 'append',
    identity_hash: String(row.identity_hash),
    change_source:
      row.change_source === 'create' ||
      row.change_source === 'restore' ||
      row.change_source === 'migration'
        ? row.change_source
        : 'update',
    restored_from_version:
      row.restored_from_version == null
        ? null
        : Number(row.restored_from_version),
    created_at: String(row.created_at),
  };
}

function insertAgentProfilePromptVersionSnapshot(input: {
  profileId: string;
  version: number;
  name: string;
  prompts: AgentProfilePrompts;
  identityHash: string;
  changeSource: AgentProfilePromptVersion['change_source'];
  restoredFromVersion?: number | null;
  createdAt?: string;
}): void {
  db.prepare(
    `INSERT OR IGNORE INTO agent_profile_prompt_versions (
      id, agent_profile_id, version, name,
      identity_prompt, soul_prompt, agents_prompt, tools_prompt, prompt_mode,
      identity_hash, change_source, restored_from_version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    input.profileId,
    input.version,
    input.name,
    input.prompts.identity_prompt,
    input.prompts.soul_prompt,
    input.prompts.agents_prompt,
    input.prompts.tools_prompt,
    input.prompts.prompt_mode,
    input.identityHash,
    input.changeSource,
    input.restoredFromVersion ?? null,
    input.createdAt ?? new Date().toISOString(),
  );
}

export function listAgentProfilePromptVersions(
  profileId: string,
  ownerUserId: string,
): AgentProfilePromptVersion[] {
  const profile = getAgentProfileForUser(profileId, ownerUserId);
  if (!profile) return [];
  const rows = db
    .prepare(
      `SELECT * FROM agent_profile_prompt_versions
       WHERE agent_profile_id = ? ORDER BY version DESC`,
    )
    .all(profileId) as Array<Record<string, unknown>>;
  return rows.map(mapAgentProfilePromptVersionRow);
}

export function getAgentProfilePromptVersion(
  profileId: string,
  ownerUserId: string,
  version: number,
): AgentProfilePromptVersion | undefined {
  const profile = getAgentProfileForUser(profileId, ownerUserId);
  if (!profile) return undefined;
  const row = db
    .prepare(
      `SELECT * FROM agent_profile_prompt_versions
       WHERE agent_profile_id = ? AND version = ?`,
    )
    .get(profileId, version) as Record<string, unknown> | undefined;
  return row ? mapAgentProfilePromptVersionRow(row) : undefined;
}

function mapAgentProfileRow(row: Record<string, unknown>): AgentProfile {
  const name = String(row.name);
  const persistedIncludeClaudePreset =
    Number(row.include_claude_preset ?? 1) === 1;
  const prompts = normalizeAgentProfilePrompts({
    identity_prompt: String(row.identity_prompt ?? ''),
    soul_prompt: String(row.soul_prompt ?? ''),
    agents_prompt: String(row.agents_prompt ?? ''),
    tools_prompt: String(row.tools_prompt ?? ''),
    prompt_mode:
      row.prompt_mode === 'replace' || row.prompt_mode === 'append'
        ? row.prompt_mode
        : promptModeFromLegacyPreset(persistedIncludeClaudePreset),
  });
  const includeClaudePreset = includeClaudePresetForMode(prompts.prompt_mode);
  const runtimePolicy = parseAgentProfileRuntimePolicy(row.runtime_policy);
  return {
    id: String(row.id),
    owner_user_id: String(row.owner_user_id),
    name,
    ...prompts,
    include_claude_preset: includeClaudePreset,
    avatar_emoji:
      typeof row.avatar_emoji === 'string' ? row.avatar_emoji : null,
    avatar_color:
      typeof row.avatar_color === 'string' ? row.avatar_color : null,
    avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url : null,
    model_config_id:
      typeof row.model_config_id === 'string' && row.model_config_id
        ? row.model_config_id
        : null,
    runtime_policy: runtimePolicy,
    identity_hash: String(
      row.identity_hash ??
        computeAgentProfileIdentityHash(prompts, runtimePolicy, name),
    ),
    version: Number(row.version ?? 1),
    is_default: Number(row.is_default ?? 0) === 1,
    status: row.status === 'archived' ? 'archived' : 'active',
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function getAgentProfile(profileId: string): AgentProfile | undefined {
  const row = db
    .prepare('SELECT * FROM agent_profiles WHERE id = ?')
    .get(profileId) as Record<string, unknown> | undefined;
  return row ? mapAgentProfileRow(row) : undefined;
}

export function getAgentProfileForUser(
  profileId: string,
  userId: string,
): AgentProfile | undefined {
  const row = db
    .prepare(
      "SELECT * FROM agent_profiles WHERE id = ? AND owner_user_id = ? AND status = 'active'",
    )
    .get(profileId, userId) as Record<string, unknown> | undefined;
  return row ? mapAgentProfileRow(row) : undefined;
}

function mapAgentBuilderDraftRow(
  row: Record<string, unknown>,
): AgentBuilderDraft {
  let definition: AgentBuilderDefinition;
  let assumptions: string[];
  try {
    definition = JSON.parse(String(row.definition_json));
  } catch {
    throw new Error(
      `Invalid Agent Builder draft definition: ${String(row.id)}`,
    );
  }
  try {
    const parsed = JSON.parse(String(row.assumptions_json ?? '[]'));
    assumptions = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    assumptions = [];
  }
  return {
    id: String(row.id),
    owner_user_id: String(row.owner_user_id),
    source_group: String(row.source_group),
    source_chat_jid: String(row.source_chat_jid),
    target_agent_profile_id:
      typeof row.target_agent_profile_id === 'string'
        ? row.target_agent_profile_id
        : null,
    base_agent_version:
      row.base_agent_version == null ? null : Number(row.base_agent_version),
    revision: Number(row.revision),
    state:
      row.state === 'published' || row.state === 'discarded'
        ? row.state
        : 'ready',
    definition,
    assumptions,
    prepared_turn_id:
      typeof row.prepared_turn_id === 'string' ? row.prepared_turn_id : null,
    confirmation_phrase:
      typeof row.confirmation_phrase === 'string'
        ? row.confirmation_phrase
        : '',
    published_agent_profile_id:
      typeof row.published_agent_profile_id === 'string'
        ? row.published_agent_profile_id
        : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function getAgentBuilderDraftForUser(
  draftId: string,
  ownerUserId: string,
): AgentBuilderDraft | undefined {
  const row = db
    .prepare(
      'SELECT * FROM agent_builder_drafts WHERE id = ? AND owner_user_id = ?',
    )
    .get(draftId, ownerUserId) as Record<string, unknown> | undefined;
  return row ? mapAgentBuilderDraftRow(row) : undefined;
}

export function listReadyAgentBuilderDraftsForUser(
  ownerUserId: string,
): AgentBuilderDraft[] {
  const rows = db
    .prepare(
      `SELECT * FROM agent_builder_drafts
       WHERE owner_user_id = ? AND state = 'ready'
       ORDER BY updated_at DESC LIMIT 20`,
    )
    .all(ownerUserId) as Array<Record<string, unknown>>;
  return rows.map(mapAgentBuilderDraftRow);
}

export function saveAgentBuilderDraft(input: {
  id?: string;
  ownerUserId: string;
  sourceGroup: string;
  sourceChatJid: string;
  targetAgentProfileId: string | null;
  baseAgentVersion: number | null;
  expectedRevision?: number;
  definition: AgentBuilderDefinition;
  assumptions?: string[];
  preparedTurnId?: string | null;
  confirmationPhrase: string;
}): AgentBuilderDraft | undefined {
  const now = new Date().toISOString();
  if (input.id) {
    const current = getAgentBuilderDraftForUser(input.id, input.ownerUserId);
    if (
      !current ||
      current.state !== 'ready' ||
      input.expectedRevision === undefined ||
      current.revision !== input.expectedRevision
    ) {
      return undefined;
    }
    const nextRevision = current.revision + 1;
    const result = db
      .prepare(
        `UPDATE agent_builder_drafts
         SET source_group = ?, source_chat_jid = ?, target_agent_profile_id = ?,
             base_agent_version = ?, revision = ?, definition_json = ?,
             assumptions_json = ?, prepared_turn_id = ?,
             confirmation_phrase = ?, updated_at = ?
         WHERE id = ? AND owner_user_id = ? AND revision = ? AND state = 'ready'`,
      )
      .run(
        input.sourceGroup,
        input.sourceChatJid,
        input.targetAgentProfileId,
        input.baseAgentVersion,
        nextRevision,
        JSON.stringify(input.definition),
        JSON.stringify(input.assumptions ?? []),
        input.preparedTurnId ?? null,
        input.confirmationPhrase,
        now,
        input.id,
        input.ownerUserId,
        current.revision,
      );
    if (result.changes === 0) return undefined;
    return getAgentBuilderDraftForUser(input.id, input.ownerUserId);
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_builder_drafts (
      id, owner_user_id, source_group, source_chat_jid,
      target_agent_profile_id, base_agent_version, revision, state,
      definition_json, assumptions_json, prepared_turn_id,
      confirmation_phrase, published_agent_profile_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 'ready', ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    input.ownerUserId,
    input.sourceGroup,
    input.sourceChatJid,
    input.targetAgentProfileId,
    input.baseAgentVersion,
    JSON.stringify(input.definition),
    JSON.stringify(input.assumptions ?? []),
    input.preparedTurnId ?? null,
    input.confirmationPhrase,
    now,
    now,
  );
  return getAgentBuilderDraftForUser(id, input.ownerUserId);
}

export function discardAgentBuilderDraft(
  draftId: string,
  ownerUserId: string,
  expectedRevision: number,
): AgentBuilderDraft | undefined {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE agent_builder_drafts
       SET state = 'discarded', updated_at = ?
       WHERE id = ? AND owner_user_id = ? AND revision = ? AND state = 'ready'`,
    )
    .run(now, draftId, ownerUserId, expectedRevision);
  return result.changes > 0
    ? getAgentBuilderDraftForUser(draftId, ownerUserId)
    : undefined;
}

export function commitAgentBuilderDraft(
  draftId: string,
  ownerUserId: string,
  expectedRevision: number,
  commit: (draft: AgentBuilderDraft) => AgentProfile,
): { draft: AgentBuilderDraft; profile: AgentProfile } | undefined {
  return db.transaction(() => {
    const draft = getAgentBuilderDraftForUser(draftId, ownerUserId);
    if (
      !draft ||
      draft.state !== 'ready' ||
      draft.revision !== expectedRevision
    ) {
      return undefined;
    }
    const profile = commit(draft);
    const now = new Date().toISOString();
    const result = db
      .prepare(
        `UPDATE agent_builder_drafts
         SET state = 'published', published_agent_profile_id = ?, updated_at = ?
         WHERE id = ? AND owner_user_id = ? AND revision = ? AND state = 'ready'`,
      )
      .run(profile.id, now, draftId, ownerUserId, expectedRevision);
    if (result.changes === 0) throw new Error('Agent Builder draft changed');
    return {
      draft: getAgentBuilderDraftForUser(draftId, ownerUserId)!,
      profile,
    };
  })();
}

const DEFAULT_AGENT_PROFILE_NAME = '三施智造';
const LEGACY_DEFAULT_AGENT_PROFILE_NAME = 'Default Agent';

export function getOrCreateDefaultAgentProfile(userId: string): AgentProfile {
  const existing = db
    .prepare(
      "SELECT * FROM agent_profiles WHERE owner_user_id = ? AND is_default = 1 AND status = 'active' LIMIT 1",
    )
    .get(userId) as Record<string, unknown> | undefined;
  if (existing) {
    const profile = mapAgentProfileRow(existing);
    const migrateName = profile.name === LEGACY_DEFAULT_AGENT_PROFILE_NAME;
    if (!migrateName) return profile;

    const now = new Date().toISOString();
    const name = migrateName ? DEFAULT_AGENT_PROFILE_NAME : profile.name;
    const runtimePolicy = profile.runtime_policy;
    const identityHash = computeAgentProfileIdentityHash(
      profile,
      runtimePolicy,
      name,
    );
    const nextVersion = profile.version + 1;
    db.transaction(() => {
      db.prepare(
        `UPDATE agent_profiles
         SET name = ?, runtime_policy = ?, identity_hash = ?, version = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        name,
        serializeAgentProfileRuntimePolicy(runtimePolicy),
        identityHash,
        nextVersion,
        now,
        profile.id,
      );
    })();
    return getAgentProfile(profile.id)!;
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const name = DEFAULT_AGENT_PROFILE_NAME;
  const prompts = normalizeAgentProfilePrompts();
  const runtimePolicy = normalizeAgentProfileRuntimePolicy();
  const identityHash = computeAgentProfileIdentityHash(
    prompts,
    runtimePolicy,
    name,
  );
  const runtimePolicyJson = serializeAgentProfileRuntimePolicy(runtimePolicy);
  db.transaction(() => {
    db.prepare(
      `INSERT INTO agent_profiles (
        id, owner_user_id, name,
        identity_prompt, soul_prompt, agents_prompt, tools_prompt, prompt_mode,
        include_claude_preset, runtime_policy, identity_hash, version,
        is_default, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'active', ?, ?)`,
    ).run(
      id,
      userId,
      name,
      prompts.identity_prompt,
      prompts.soul_prompt,
      prompts.agents_prompt,
      prompts.tools_prompt,
      prompts.prompt_mode,
      includeClaudePresetForMode(prompts.prompt_mode) ? 1 : 0,
      runtimePolicyJson,
      identityHash,
      now,
      now,
    );
    insertAgentProfilePromptVersionSnapshot({
      profileId: id,
      version: 1,
      name,
      prompts,
      identityHash,
      changeSource: 'create',
      createdAt: now,
    });
  })();
  return getAgentProfile(id)!;
}

export function listAgentProfilesForUser(userId: string): AgentProfile[] {
  getOrCreateDefaultAgentProfile(userId);
  const rows = db
    .prepare(
      `SELECT * FROM agent_profiles
       WHERE owner_user_id = ? AND status = 'active'
       ORDER BY is_default DESC, updated_at DESC, created_at ASC`,
    )
    .all(userId) as Array<Record<string, unknown>>;
  return rows.map(mapAgentProfileRow);
}

export function createAgentProfile(input: {
  profileId?: string;
  ownerUserId: string;
  name: string;
  identityPrompt?: string;
  soulPrompt?: string;
  agentsPrompt?: string;
  toolsPrompt?: string;
  promptMode?: AgentProfilePromptMode;
  includeClaudePreset?: boolean;
  avatarEmoji?: string | null;
  avatarColor?: string | null;
  avatarUrl?: string | null;
  modelConfigId?: string | null;
  runtimePolicy?: RuntimePolicyInput | AgentProfileRuntimePolicy | null;
}): AgentProfile {
  const now = new Date().toISOString();
  const id = input.profileId ?? crypto.randomUUID();
  const prompts = normalizeAgentProfilePrompts({
    identity_prompt: input.identityPrompt ?? '',
    soul_prompt: input.soulPrompt ?? '',
    agents_prompt: input.agentsPrompt ?? '',
    tools_prompt: input.toolsPrompt ?? '',
    prompt_mode:
      input.promptMode ??
      promptModeFromLegacyPreset(input.includeClaudePreset ?? true),
  });
  const runtimePolicy = normalizeAgentProfileRuntimePolicy(input.runtimePolicy);
  const runtimePolicyJson = serializeAgentProfileRuntimePolicy(runtimePolicy);
  const identityHash = computeAgentProfileIdentityHash(
    prompts,
    runtimePolicy,
    input.name,
  );
  db.transaction(() => {
    db.prepare(
      `INSERT INTO agent_profiles (
        id, owner_user_id, name,
        identity_prompt, soul_prompt, agents_prompt, tools_prompt, prompt_mode,
        include_claude_preset, avatar_emoji, avatar_color, avatar_url, model_config_id, runtime_policy, identity_hash, version,
        is_default, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'active', ?, ?)`,
    ).run(
      id,
      input.ownerUserId,
      input.name,
      prompts.identity_prompt,
      prompts.soul_prompt,
      prompts.agents_prompt,
      prompts.tools_prompt,
      prompts.prompt_mode,
      includeClaudePresetForMode(prompts.prompt_mode) ? 1 : 0,
      input.avatarEmoji ?? null,
      input.avatarColor ?? null,
      input.avatarUrl ?? null,
      input.modelConfigId ?? null,
      runtimePolicyJson,
      identityHash,
      now,
      now,
    );
    insertAgentProfilePromptVersionSnapshot({
      profileId: id,
      version: 1,
      name: input.name,
      prompts,
      identityHash,
      changeSource: 'create',
      createdAt: now,
    });
  })();
  return getAgentProfile(id)!;
}

export function updateAgentProfile(
  profileId: string,
  ownerUserId: string,
  updates: {
    name?: string;
    identityPrompt?: string;
    soulPrompt?: string;
    agentsPrompt?: string;
    toolsPrompt?: string;
    promptMode?: AgentProfilePromptMode;
    includeClaudePreset?: boolean;
    avatarEmoji?: string | null;
    avatarColor?: string | null;
    avatarUrl?: string | null;
    modelConfigId?: string | null;
    runtimePolicy?: RuntimePolicyInput | AgentProfileRuntimePolicy | null;
    changeSource?: AgentProfilePromptVersion['change_source'];
    restoredFromVersion?: number | null;
  },
): AgentProfile | undefined {
  const existing = getAgentProfileForUser(profileId, ownerUserId);
  if (!existing) return undefined;
  const nextName = updates.name ?? existing.name;
  const nextPromptMode =
    updates.promptMode ??
    (updates.includeClaudePreset === undefined
      ? existing.prompt_mode
      : promptModeFromLegacyPreset(updates.includeClaudePreset));
  const nextPrompts = normalizeAgentProfilePrompts({
    identity_prompt: updates.identityPrompt ?? existing.identity_prompt,
    soul_prompt: updates.soulPrompt ?? existing.soul_prompt,
    agents_prompt: updates.agentsPrompt ?? existing.agents_prompt,
    tools_prompt: updates.toolsPrompt ?? existing.tools_prompt,
    prompt_mode: nextPromptMode,
  });
  const nextRuntimePolicy =
    updates.runtimePolicy !== undefined
      ? mergeAgentProfileRuntimePolicy(
          existing.runtime_policy,
          updates.runtimePolicy,
        )
      : existing.runtime_policy;
  const nextAvatarEmoji =
    updates.avatarEmoji === undefined
      ? existing.avatar_emoji
      : updates.avatarEmoji;
  const nextAvatarColor =
    updates.avatarColor === undefined
      ? existing.avatar_color
      : updates.avatarColor;
  const nextAvatarUrl =
    updates.avatarUrl === undefined ? existing.avatar_url : updates.avatarUrl;
  const nextModelConfigId =
    updates.modelConfigId === undefined
      ? existing.model_config_id
      : updates.modelConfigId;
  const modelConfigChanged = nextModelConfigId !== existing.model_config_id;
  const nextHash = computeAgentProfileIdentityHash(
    nextPrompts,
    nextRuntimePolicy,
    nextName,
  );
  const identityChanged = nextHash !== existing.identity_hash;
  const promptChanged =
    nextPrompts.identity_prompt !== existing.identity_prompt ||
    nextPrompts.soul_prompt !== existing.soul_prompt ||
    nextPrompts.agents_prompt !== existing.agents_prompt ||
    nextPrompts.tools_prompt !== existing.tools_prompt ||
    nextPrompts.prompt_mode !== existing.prompt_mode;
  const nextVersion =
    identityChanged || modelConfigChanged
      ? existing.version + 1
      : existing.version;
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE agent_profiles
       SET name = ?, identity_prompt = ?, soul_prompt = ?, agents_prompt = ?, tools_prompt = ?,
           prompt_mode = ?, include_claude_preset = ?, avatar_emoji = ?, avatar_color = ?, avatar_url = ?, model_config_id = ?,
           runtime_policy = ?, identity_hash = ?, version = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ? AND status = 'active'`,
    ).run(
      nextName,
      nextPrompts.identity_prompt,
      nextPrompts.soul_prompt,
      nextPrompts.agents_prompt,
      nextPrompts.tools_prompt,
      nextPrompts.prompt_mode,
      includeClaudePresetForMode(nextPrompts.prompt_mode) ? 1 : 0,
      nextAvatarEmoji,
      nextAvatarColor,
      nextAvatarUrl,
      nextModelConfigId,
      serializeAgentProfileRuntimePolicy(nextRuntimePolicy),
      nextHash,
      nextVersion,
      now,
      profileId,
      ownerUserId,
    );
    // Runtime identity versions intentionally also advance for name and
    // capability-policy changes so existing SDK sessions are invalidated.
    // Prompt history, however, is a history of the four prompt sections and
    // prompt mode only; recording unrelated identity versions here would show
    // duplicate prompt revisions in the editor.
    if (promptChanged) {
      insertAgentProfilePromptVersionSnapshot({
        profileId,
        version: nextVersion,
        name: nextName,
        prompts: nextPrompts,
        identityHash: nextHash,
        changeSource: updates.changeSource ?? 'update',
        restoredFromVersion: updates.restoredFromVersion,
        createdAt: now,
      });
    }
  })();
  return getAgentProfile(profileId);
}

export function countAgentProfilesByModelConfigId(
  modelConfigId: string,
): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM agent_profiles
       WHERE model_config_id = ? AND status = 'active'`,
    )
    .get(modelConfigId) as { count: number };
  return Number(row.count ?? 0);
}

export function archiveAgentProfile(
  profileId: string,
  ownerUserId: string,
): 'ok' | 'not_found' | 'is_default' | 'has_workspaces' | 'has_mounts' {
  const existing = getAgentProfileForUser(profileId, ownerUserId);
  if (!existing) return 'not_found';
  if (existing.is_default) return 'is_default';
  const count = countWorkspaceAgentProfileMappings(profileId);
  if (count > 0) return 'has_workspaces';
  if (countAgentChannelMountsForProfile(profileId) > 0) return 'has_mounts';
  db.prepare(
    "UPDATE agent_profiles SET status = 'archived', updated_at = ? WHERE id = ? AND owner_user_id = ?",
  ).run(new Date().toISOString(), profileId, ownerUserId);
  return 'ok';
}

export function assignWorkspaceAgentProfile(
  groupFolder: string,
  profileId: string,
  interactionMode?: InteractionMode,
): void {
  const now = new Date().toISOString();
  db.transaction(() => {
    const home = db
      .prepare(
        `SELECT created_by
         FROM registered_groups
         WHERE folder = ? AND jid LIKE 'web:%' AND is_home = 1
         ORDER BY added_at ASC
         LIMIT 1`,
      )
      .get(groupFolder) as { created_by: string | null } | undefined;
    if (home?.created_by) {
      const defaultProfile = getOrCreateDefaultAgentProfile(home.created_by);
      if (profileId !== defaultProfile.id) {
        throw new Error(
          'Home Workspace must remain bound to the built-in Agent',
        );
      }
    }
    db.prepare(
      `INSERT INTO workspace_agent_profiles (
        group_folder, agent_profile_id, interaction_mode, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(group_folder) DO UPDATE SET
        agent_profile_id = excluded.agent_profile_id,
        interaction_mode = CASE
          WHEN ? IS NULL THEN workspace_agent_profiles.interaction_mode
          ELSE excluded.interaction_mode
        END,
        updated_at = excluded.updated_at`,
    ).run(
      groupFolder,
      profileId,
      interactionMode ?? 'assistant',
      now,
      now,
      interactionMode ?? null,
    );
    syncAgentChannelMountsForWorkspaceFolder(groupFolder);
  })();
}

function parseInteractionMode(
  value: unknown,
  groupFolder: string,
): InteractionMode {
  if (value === 'proactive' || value === 'persona') return 'proactive';
  if (value !== 'assistant' && value != null && value !== '') {
    logger.warn(
      { groupFolder, interactionMode: value },
      'Invalid workspace interaction mode; falling back to assistant',
    );
  }
  return 'assistant';
}

export function getWorkspaceAgentProfileBinding(
  groupFolder: string,
): WorkspaceAgentProfileBinding | undefined {
  const row = db
    .prepare(
      `SELECT group_folder, agent_profile_id, interaction_mode, created_at, updated_at
       FROM workspace_agent_profiles
       WHERE group_folder = ?`,
    )
    .get(groupFolder) as
    | {
        group_folder: string;
        agent_profile_id: string;
        interaction_mode: unknown;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  if (!row) return undefined;
  return {
    group_folder: row.group_folder,
    agent_profile_id: row.agent_profile_id,
    interaction_mode: parseInteractionMode(
      row.interaction_mode,
      row.group_folder,
    ),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getWorkspaceAgentProfileId(
  groupFolder: string,
): string | undefined {
  return getWorkspaceAgentProfileBinding(groupFolder)?.agent_profile_id;
}

export function getWorkspaceInteractionMode(
  groupFolder: string,
): InteractionMode {
  return (
    getWorkspaceAgentProfileBinding(groupFolder)?.interaction_mode ??
    'assistant'
  );
}

export function setWorkspaceInteractionMode(
  groupFolder: string,
  interactionMode: InteractionMode,
): boolean {
  const result = db
    .prepare(
      `UPDATE workspace_agent_profiles
       SET interaction_mode = ?, updated_at = ?
       WHERE group_folder = ?`,
    )
    .run(interactionMode, new Date().toISOString(), groupFolder);
  return result.changes > 0;
}

export function deleteWorkspaceAgentProfile(groupFolder: string): void {
  db.transaction(() => {
    db.prepare(
      'DELETE FROM workspace_agent_profiles WHERE group_folder = ?',
    ).run(groupFolder);
    syncAgentChannelMountsForWorkspaceFolder(groupFolder);
  })();
}

export function countWorkspaceAgentProfileMappings(profileId: string): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) as count FROM workspace_agent_profiles WHERE agent_profile_id = ?',
    )
    .get(profileId) as { count: number };
  return row.count;
}

/**
 * Read-only projection of getAgentProfileForWorkspace for list/GET endpoints.
 * The full resolver self-heals (materializes a default profile, repairs the
 * workspace binding) inside write transactions — correct for runtime paths,
 * but a GET such as /api/groups must never open a write transaction as a side
 * effect of listing. Startup backfill and runtime resolution keep ownership
 * of the repairs; this variant only reports current state.
 */
export function peekAgentProfileForWorkspace(
  groupFolder: string,
  ownerUserId?: string | null,
): AgentProfile | undefined {
  const readDefaultProfile = (userId: string): AgentProfile | undefined => {
    const row = db
      .prepare(
        "SELECT * FROM agent_profiles WHERE owner_user_id = ? AND is_default = 1 AND status = 'active' LIMIT 1",
      )
      .get(userId) as Record<string, unknown> | undefined;
    return row ? mapAgentProfileRow(row) : undefined;
  };
  const home = db
    .prepare(
      `SELECT created_by
       FROM registered_groups
       WHERE folder = ? AND jid LIKE 'web:%' AND is_home = 1
       ORDER BY added_at ASC
       LIMIT 1`,
    )
    .get(groupFolder) as { created_by: string | null } | undefined;
  if (home?.created_by) return readDefaultProfile(home.created_by);
  const mappedId = getWorkspaceAgentProfileId(groupFolder);
  if (mappedId) {
    const mapped = getAgentProfile(mappedId);
    if (mapped?.status === 'active') return mapped;
  }
  if (!ownerUserId) return undefined;
  return readDefaultProfile(ownerUserId);
}

export function getAgentProfileForWorkspace(
  groupFolder: string,
  ownerUserId?: string | null,
): AgentProfile | undefined {
  const home = db
    .prepare(
      `SELECT created_by
       FROM registered_groups
       WHERE folder = ? AND jid LIKE 'web:%' AND is_home = 1
       ORDER BY added_at ASC
       LIMIT 1`,
    )
    .get(groupFolder) as { created_by: string | null } | undefined;
  if (home?.created_by) {
    const defaultProfile = getOrCreateDefaultAgentProfile(home.created_by);
    if (getWorkspaceAgentProfileId(groupFolder) !== defaultProfile.id) {
      assignWorkspaceAgentProfile(groupFolder, defaultProfile.id);
    }
    return defaultProfile;
  }
  const mappedId = getWorkspaceAgentProfileId(groupFolder);
  if (mappedId) {
    const mapped = getAgentProfile(mappedId);
    if (mapped?.status === 'active') return mapped;
  }
  if (!ownerUserId) return undefined;
  const fallback = getOrCreateDefaultAgentProfile(ownerUserId);
  // Runtime fallback may materialize a previously-unmapped default ownership,
  // but Agent PATCH snapshots use the same default fallback before this write.
  // Therefore the workspace is already included in the default profile lock's
  // quiesce set; it cannot appear as a new membership outside that snapshot.
  assignWorkspaceAgentProfile(groupFolder, fallback.id);
  return fallback;
}

export function backfillAgentProfileDefaultsAndWorkspaceMappings(): void {
  // initDatabase invokes this before the web server publishes routes or starts
  // runners, so no process-local profile membership lock is necessary here.
  const tx = db.transaction(() => {
    const users = db
      .prepare("SELECT id FROM users WHERE status != 'deleted'")
      .all() as Array<{ id: string }>;
    for (const user of users) {
      getOrCreateDefaultAgentProfile(user.id);
    }

    const webWorkspaces = db
      .prepare(
        `SELECT folder, created_by, MAX(is_home) AS is_home
         FROM registered_groups
         WHERE jid LIKE 'web:%' AND created_by IS NOT NULL
         GROUP BY folder, created_by`,
      )
      .all() as Array<{
      folder: string;
      created_by: string;
      is_home: number;
    }>;
    for (const ws of webWorkspaces) {
      const profile = getOrCreateDefaultAgentProfile(ws.created_by);
      if (ws.is_home) {
        assignWorkspaceAgentProfile(ws.folder, profile.id);
        continue;
      }
      if (getWorkspaceAgentProfileId(ws.folder)) continue;
      assignWorkspaceAgentProfile(ws.folder, profile.id);
    }
  });
  tx();
}

/**
 * Delete all session rows bound to the given provider_id.
 *
 * Used when a provider's protocol-level fields (anthropicBaseUrl /
 * anthropicModel) change: any session whose history contains thinking blocks /
 * model-specific framing produced by this provider must restart fresh,
 * otherwise resuming under the new config can fail with "Invalid signature in
 * thinking block" or "model mismatch" errors. Sessions bound to *other*
 * providers are left intact so unrelated sticky bindings survive a partial
 * config update — see issue #476.
 *
 * Returns the affected `group_folder` values so callers can also evict the
 * in-memory sessions cache and the row count for telemetry.
 */
function deleteSessionsByProviderIdInCurrentTransaction(
  providerId: string,
  options?: { includeUnboundFolders?: string[] },
): {
  deletedCount: number;
  affectedFolders: string[];
} {
  const includeUnboundFolders = Array.from(
    new Set(
      (options?.includeUnboundFolders ?? []).filter(
        (folder): folder is string => typeof folder === 'string' && !!folder,
      ),
    ),
  );
  const placeholders = includeUnboundFolders.map(() => '?').join(', ');
  const unboundClause = includeUnboundFolders.length
    ? ` OR (provider_id IS NULL AND group_folder IN (${placeholders}))`
    : '';
  const params = [providerId, ...includeUnboundFolders];
  const rows = db
    .prepare(
      `SELECT DISTINCT group_folder FROM sessions WHERE provider_id = ?${unboundClause}`,
    )
    .all(...params) as Array<{ group_folder: string }>;
  db.prepare(
    `DELETE FROM workspace_runtime_sessions WHERE provider_id = ?${unboundClause}`,
  ).run(...params);
  const result = db
    .prepare(`DELETE FROM sessions WHERE provider_id = ?${unboundClause}`)
    .run(...params);
  return {
    deletedCount: result.changes,
    affectedFolders: rows.map((r) => r.group_folder),
  };
}

export function deleteSessionsByProviderId(
  providerId: string,
  options?: { includeUnboundFolders?: string[] },
): {
  deletedCount: number;
  affectedFolders: string[];
} {
  return db.transaction(() =>
    deleteSessionsByProviderIdInCurrentTransaction(providerId, options),
  )();
}

/**
 * Delete attributable provider sessions and execute a synchronous config
 * commit in one SQLite transaction. If config validation/persistence throws,
 * session deletion rolls back, so an invalid provider PATCH cannot destroy a
 * still-valid resume token.
 */
export function deleteSessionsByProviderIdAroundCommit<T>(
  providerId: string,
  options: { includeUnboundFolders?: string[] } | undefined,
  commit: () => T,
): {
  value: T;
  deletedCount: number;
  affectedFolders: string[];
} {
  return db.transaction(() => {
    const cleanup = deleteSessionsByProviderIdInCurrentTransaction(
      providerId,
      options,
    );
    const value = commit();
    return { value, ...cleanup };
  })();
}

export function getAllSessions(): Record<string, string> {
  const rows = db
    .prepare(
      "SELECT group_folder, session_id FROM sessions WHERE agent_id = ''",
    )
    .all() as Array<{ group_folder: string; session_id: string }>;
  const result: Record<string, string> = {};
  for (const row of rows) {
    result[row.group_folder] = row.session_id;
  }
  return result;
}

// --- Registered group accessors ---

function parseExecutionMode(
  raw: string | null,
  context: string,
): ExecutionMode {
  if (raw === 'container' || raw === 'host') return raw;
  if (raw !== null && raw !== '') {
    console.warn(
      `Invalid execution_mode "${raw}" for ${context}, falling back to "container"`,
    );
  }
  return 'container';
}

/** Raw row shape from registered_groups table — single source of truth for column mapping. */
type RegisteredGroupRow = {
  jid: string;
  name: string;
  folder: string;
  added_at: string;
  avatar_url: string | null;
  container_config: string | null;
  execution_mode: string | null;
  custom_cwd: string | null;
  init_source_path: string | null;
  init_git_url: string | null;
  created_by: string | null;
  channel_account_id: string | null;
  is_home: number;
  selected_skills: string | null;
  target_agent_id: string | null;
  target_main_jid: string | null;
  reply_policy: string | null;
  require_mention: number;
  activation_mode: string | null;
  audience_mode: string | null;
  owner_im_id: string | null;
  owner_claim_source: string | null;
  mcp_mode: string | null;
  selected_mcps: string | null;
  conversation_source: string | null;
  conversation_nav_mode: string | null;
  binding_mode: string | null;
  native_context_type: string | null;
  feishu_chat_mode: string | null;
  feishu_group_message_type: string | null;
  sender_allowlist: string | null;
};

function parsePersistedContainerConfig(
  jid: string,
  raw: string | null,
): Pick<RegisteredGroup, 'containerConfig' | 'containerConfigError'> {
  if (!raw) return {};

  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch (err) {
    const containerConfigError = 'container_config contains malformed JSON';
    logger.warn(
      { jid, err, raw: raw.slice(0, 200) },
      'parseGroupRow: malformed container_config retained as a runtime safety block',
    );
    return { containerConfigError };
  }

  const parsed = parseContainerConfig(decoded);
  if (parsed.error) {
    logger.warn(
      { jid, error: parsed.error },
      'parseGroupRow: invalid container_config retained as a runtime safety block',
    );
    return { containerConfigError: parsed.error };
  }
  return parsed.config ? { containerConfig: parsed.config } : {};
}

/** Convert a raw DB row into a RegisteredGroup domain object. */
function parseGroupRow(
  row: RegisteredGroupRow,
): RegisteredGroup & { jid: string } {
  // Invalid container config must not be silently dropped: doing so could turn
  // a corrupt persisted authorization boundary into an apparently safe group.
  const parsedContainerConfig = parsePersistedContainerConfig(
    row.jid,
    row.container_config,
  );
  let senderAllowlist: string[] | undefined;
  if (row.sender_allowlist != null) {
    try {
      const parsed = JSON.parse(row.sender_allowlist) as unknown;
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')) {
        senderAllowlist = parsed as string[];
      } else {
        // Fail-closed：semantics 层把 [] 视为「禁止所有发送者」。坏数据回退
        // 到 [] 比 undefined（=允许全部）更安全 —— 与 R0 的 owner-only 默认
        // 一致，不会把限制群默默改成开放群。
        senderAllowlist = [];
        logger.warn(
          { jid: row.jid },
          'parseGroupRow: sender_allowlist not a string[], falling back to [] (fail-closed)',
        );
      }
    } catch (err) {
      // 解析失败同样 fail-closed：[] = 禁止所有，等待运维修复。
      senderAllowlist = [];
      logger.warn(
        { jid: row.jid, err, raw: row.sender_allowlist.slice(0, 200) },
        'parseGroupRow: sender_allowlist JSON malformed, falling back to [] (fail-closed)',
      );
    }
  }
  return {
    jid: row.jid,
    name: row.name,
    folder: row.folder,
    added_at: row.added_at,
    avatar_url: row.avatar_url ?? undefined,
    ...parsedContainerConfig,
    executionMode: parseExecutionMode(row.execution_mode, `group ${row.jid}`),
    customCwd: row.custom_cwd ?? undefined,
    initSourcePath: row.init_source_path ?? undefined,
    initGitUrl: row.init_git_url ?? undefined,
    created_by: row.created_by ?? undefined,
    channel_account_id: row.channel_account_id ?? undefined,
    is_home: row.is_home === 1,
    target_agent_id: row.target_agent_id ?? undefined,
    target_main_jid: row.target_main_jid ?? undefined,
    reply_policy: row.reply_policy === 'mirror' ? 'mirror' : 'source_only',
    require_mention: row.require_mention === 1,
    activation_mode: parseActivationMode(row.activation_mode),
    audience_mode: parseAudienceMode(row.audience_mode),
    owner_im_id: row.owner_im_id ?? undefined,
    owner_claim_source:
      row.owner_claim_source === 'explicit' ||
      row.owner_claim_source === 'configured' ||
      row.owner_claim_source === 'trusted_direct' ||
      row.owner_claim_source === 'auto_feishu' ||
      row.owner_claim_source === 'transfer_reset'
        ? row.owner_claim_source
        : undefined,
    conversation_source:
      row.conversation_source === 'native_thread' ||
      row.conversation_source === 'feishu_thread'
        ? row.conversation_source
        : 'manual',
    conversation_nav_mode:
      row.conversation_nav_mode === 'vertical_threads'
        ? 'vertical_threads'
        : 'horizontal',
    binding_mode:
      row.binding_mode === 'thread_map' ? 'thread_map' : 'single_context',
    native_context_type:
      row.native_context_type === 'thread' ? 'thread' : 'none',
    feishu_chat_mode: row.feishu_chat_mode ?? undefined,
    feishu_group_message_type: row.feishu_group_message_type ?? undefined,
    sender_allowlist: senderAllowlist,
  };
}

export const VALID_ACTIVATION_MODES = new Set([
  'auto',
  'always',
  'when_mentioned',
  'owner_mentioned',
  'disabled',
]);

function parseActivationMode(
  raw: string | null,
): 'auto' | 'always' | 'when_mentioned' | 'owner_mentioned' | 'disabled' {
  if (raw && VALID_ACTIVATION_MODES.has(raw))
    return raw as
      | 'auto'
      | 'always'
      | 'when_mentioned'
      | 'owner_mentioned'
      | 'disabled';
  return 'auto';
}

export interface WorkspaceRecord {
  jid: string;
  folder: string;
  owner_user_id: string | null;
  name: string;
  status: 'active' | 'archived';
  is_home: boolean;
  created_at: string;
  updated_at: string;
}

/** SDK/provider resume state. This is not a user-visible product Session. */
export interface WorkspaceRuntimeSessionRecord {
  group_folder: string;
  runtime_agent_id: string;
  workspace_jid: string;
  sdk_session_id: string;
  provider_id: string | null;
  agent_profile_id: string | null;
  agent_profile_version: number | null;
  identity_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentChannelMountRecord extends ChannelMount {
  agent_profile_id: string | null;
  owner_user_id: string | null;
  workspace_folder: string | null;
}

function parseWorkspaceRecord(row: Record<string, unknown>): WorkspaceRecord {
  return {
    jid: String(row.jid),
    folder: String(row.folder),
    owner_user_id:
      typeof row.owner_user_id === 'string' ? row.owner_user_id : null,
    name: String(row.name),
    status: row.status === 'archived' ? 'archived' : 'active',
    is_home: Number(row.is_home ?? 0) === 1,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function parseWorkspaceRuntimeSessionRecord(
  row: Record<string, unknown>,
): WorkspaceRuntimeSessionRecord {
  return {
    group_folder: String(row.group_folder),
    runtime_agent_id: String(row.runtime_agent_id ?? ''),
    workspace_jid: String(row.workspace_jid),
    sdk_session_id: String(row.sdk_session_id ?? ''),
    provider_id: typeof row.provider_id === 'string' ? row.provider_id : null,
    agent_profile_id:
      typeof row.agent_profile_id === 'string' ? row.agent_profile_id : null,
    agent_profile_version:
      typeof row.agent_profile_version === 'number'
        ? row.agent_profile_version
        : row.agent_profile_version == null
          ? null
          : Number(row.agent_profile_version),
    identity_hash:
      typeof row.identity_hash === 'string' ? row.identity_hash : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function parseAgentChannelMountRecord(
  row: ChannelMountRow & Record<string, unknown>,
): AgentChannelMountRecord {
  return {
    ...parseChannelMountRow(row),
    agent_profile_id:
      typeof row.agent_profile_id === 'string' ? row.agent_profile_id : null,
    owner_user_id:
      typeof row.owner_user_id === 'string' ? row.owner_user_id : null,
    workspace_folder:
      typeof row.workspace_folder === 'string' ? row.workspace_folder : null,
  };
}

function getWorkspaceJidForFolder(groupFolder: string): string | null {
  const row = db
    .prepare(
      "SELECT jid FROM registered_groups WHERE folder = ? AND jid LIKE 'web:%' ORDER BY is_home DESC, added_at ASC LIMIT 1",
    )
    .get(groupFolder) as { jid: string } | undefined;
  return row?.jid ?? null;
}

function syncWorkspaceFromRegisteredGroup(
  jid: string,
  group: RegisteredGroup,
): void {
  if (!jid.startsWith('web:')) return;
  const now = new Date().toISOString();
  const existing = getWorkspaceRecord(jid);
  db.prepare(
    `INSERT INTO workspaces (
      jid, folder, owner_user_id, name, status, is_home, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET
      folder = excluded.folder,
      owner_user_id = excluded.owner_user_id,
      name = excluded.name,
      status = 'active',
      is_home = excluded.is_home,
      updated_at = excluded.updated_at`,
  ).run(
    jid,
    group.folder,
    group.created_by ?? null,
    group.name,
    group.is_home ? 1 : 0,
    existing?.created_at ?? group.added_at ?? now,
    now,
  );
}

function deleteWorkspaceMirror(jid: string, folder?: string): void {
  deleteWorkspaceMemoryData(jid);
  db.prepare('DELETE FROM workspaces WHERE jid = ?').run(jid);
  db.prepare(
    'DELETE FROM workspace_runtime_sessions WHERE workspace_jid = ?',
  ).run(jid);
  db.prepare('DELETE FROM agent_channel_mounts WHERE workspace_jid = ?').run(
    jid,
  );
  db.prepare('DELETE FROM channel_mounts WHERE workspace_jid = ?').run(jid);
  if (folder) {
    const replacementJid = getWorkspaceJidForFolder(folder);
    if (replacementJid) {
      const rows = db
        .prepare('SELECT agent_id FROM sessions WHERE group_folder = ?')
        .all(folder) as Array<{ agent_id: string | null }>;
      for (const row of rows) {
        syncWorkspaceRuntimeSessionProjection(folder, row.agent_id ?? '');
      }
    } else {
      db.prepare(
        'DELETE FROM workspace_runtime_sessions WHERE group_folder = ?',
      ).run(folder);
    }
  }
}

function syncWorkspaceRuntimeSessionProjection(
  groupFolder: string,
  agentId?: string | null,
): void {
  const effectiveAgentId = agentId || '';
  const row = db
    .prepare(
      `SELECT session_id, provider_id, agent_profile_id, agent_profile_version, identity_hash
       FROM sessions
       WHERE group_folder = ? AND agent_id = ?`,
    )
    .get(groupFolder, effectiveAgentId) as
    | {
        session_id: string;
        provider_id: string | null;
        agent_profile_id: string | null;
        agent_profile_version: number | null;
        identity_hash: string | null;
      }
    | undefined;
  if (!row) {
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE group_folder = ? AND runtime_agent_id = ?',
    ).run(groupFolder, effectiveAgentId);
    return;
  }
  const workspaceJid = getWorkspaceJidForFolder(groupFolder);
  if (!workspaceJid) {
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE group_folder = ? AND runtime_agent_id = ?',
    ).run(groupFolder, effectiveAgentId);
    return;
  }
  const now = new Date().toISOString();
  const existing = getWorkspaceRuntimeSession(groupFolder, effectiveAgentId);
  db.prepare(
    `INSERT INTO workspace_runtime_sessions (
      group_folder, runtime_agent_id, workspace_jid, sdk_session_id,
      provider_id, agent_profile_id, agent_profile_version, identity_hash,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(group_folder, runtime_agent_id) DO UPDATE SET
      workspace_jid = excluded.workspace_jid,
      sdk_session_id = excluded.sdk_session_id,
      provider_id = excluded.provider_id,
      agent_profile_id = excluded.agent_profile_id,
      agent_profile_version = excluded.agent_profile_version,
      identity_hash = excluded.identity_hash,
      updated_at = excluded.updated_at`,
  ).run(
    groupFolder,
    effectiveAgentId,
    workspaceJid,
    row.session_id,
    row.provider_id ?? null,
    row.agent_profile_id ?? null,
    row.agent_profile_version ?? null,
    row.identity_hash ?? null,
    existing?.created_at ?? now,
    now,
  );
}

function syncWorkspaceRuntimeSessionsForFolder(groupFolder: string): void {
  const rows = db
    .prepare('SELECT agent_id FROM sessions WHERE group_folder = ?')
    .all(groupFolder) as Array<{ agent_id: string | null }>;
  for (const row of rows) {
    syncWorkspaceRuntimeSessionProjection(groupFolder, row.agent_id ?? '');
  }
}

function syncAgentChannelMountFromMount(mount: ChannelMount): void {
  const workspace = getRegisteredGroup(mount.workspace_jid);
  const agentProfileId = workspace
    ? (getWorkspaceAgentProfileId(workspace.folder) ?? null)
    : null;
  db.prepare(
    `INSERT INTO agent_channel_mounts (
      channel_jid, channel_account_id, agent_profile_id, owner_user_id, channel_type,
      workspace_jid, workspace_folder, session_id, routing_mode, reply_policy,
      activation_mode, audience_mode, owner_im_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_jid) DO UPDATE SET
      channel_account_id = excluded.channel_account_id,
      agent_profile_id = excluded.agent_profile_id,
      owner_user_id = excluded.owner_user_id,
      channel_type = excluded.channel_type,
      workspace_jid = excluded.workspace_jid,
      workspace_folder = excluded.workspace_folder,
      session_id = excluded.session_id,
      routing_mode = excluded.routing_mode,
      reply_policy = excluded.reply_policy,
      activation_mode = excluded.activation_mode,
      audience_mode = excluded.audience_mode,
      owner_im_id = excluded.owner_im_id,
      updated_at = excluded.updated_at`,
  ).run(
    mount.channel_jid,
    mount.channel_account_id ?? null,
    agentProfileId,
    workspace?.created_by ?? null,
    mount.channel_type,
    mount.workspace_jid,
    workspace?.folder ?? null,
    mount.session_id ?? null,
    mount.routing_mode,
    mount.reply_policy,
    mount.activation_mode,
    mount.audience_mode,
    mount.owner_im_id ?? null,
    mount.created_at,
    mount.updated_at,
  );
}

function syncAgentChannelMountsForWorkspaceFolder(groupFolder: string): void {
  const rows = db
    .prepare(
      "SELECT jid FROM registered_groups WHERE folder = ? AND jid LIKE 'web:%'",
    )
    .all(groupFolder) as Array<{ jid: string }>;
  for (const row of rows) {
    const mounts = listChannelMountsByWorkspace(row.jid);
    for (const mount of mounts) {
      syncAgentChannelMountFromMount(mount);
    }
  }
}

function syncAgentChannelMountsForWorkspaceJid(workspaceJid: string): void {
  for (const mount of listChannelMountsByWorkspace(workspaceJid)) {
    syncAgentChannelMountFromMount(mount);
  }
}

export function getWorkspaceRecord(jid: string): WorkspaceRecord | undefined {
  const row = db.prepare('SELECT * FROM workspaces WHERE jid = ?').get(jid) as
    | Record<string, unknown>
    | undefined;
  return row ? parseWorkspaceRecord(row) : undefined;
}

export function listWorkspaceRecords(): WorkspaceRecord[] {
  const rows = db
    .prepare('SELECT * FROM workspaces ORDER BY updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(parseWorkspaceRecord);
}

export function getWorkspaceRuntimeSession(
  groupFolder: string,
  agentId?: string | null,
): WorkspaceRuntimeSessionRecord | undefined {
  const row = db
    .prepare(
      'SELECT * FROM workspace_runtime_sessions WHERE group_folder = ? AND runtime_agent_id = ?',
    )
    .get(groupFolder, agentId || '') as Record<string, unknown> | undefined;
  return row ? parseWorkspaceRuntimeSessionRecord(row) : undefined;
}

export function listWorkspaceRuntimeSessionsByWorkspace(
  workspaceJid: string,
): WorkspaceRuntimeSessionRecord[] {
  const rows = db
    .prepare(
      'SELECT * FROM workspace_runtime_sessions WHERE workspace_jid = ? ORDER BY updated_at DESC',
    )
    .all(workspaceJid) as Array<Record<string, unknown>>;
  return rows.map(parseWorkspaceRuntimeSessionRecord);
}

export function getAgentChannelMount(
  channelJid: string,
): AgentChannelMountRecord | undefined {
  const row = db
    .prepare('SELECT * FROM agent_channel_mounts WHERE channel_jid = ?')
    .get(channelJid) as (ChannelMountRow & Record<string, unknown>) | undefined;
  return row ? parseAgentChannelMountRecord(row) : undefined;
}

export function listAgentChannelMountsForProfile(
  agentProfileId: string,
): AgentChannelMountRecord[] {
  const rows = db
    .prepare(
      'SELECT * FROM agent_channel_mounts WHERE agent_profile_id = ? ORDER BY updated_at DESC',
    )
    .all(agentProfileId) as Array<ChannelMountRow & Record<string, unknown>>;
  return rows.map(parseAgentChannelMountRecord);
}

export function listAgentChannelMountsByWorkspace(
  workspaceJid: string,
): AgentChannelMountRecord[] {
  const rows = db
    .prepare(
      'SELECT * FROM agent_channel_mounts WHERE workspace_jid = ? ORDER BY updated_at DESC',
    )
    .all(workspaceJid) as Array<ChannelMountRow & Record<string, unknown>>;
  return rows.map(parseAgentChannelMountRecord);
}

export function countAgentChannelMountsForProfile(
  agentProfileId: string,
): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) as count FROM agent_channel_mounts WHERE agent_profile_id = ?',
    )
    .get(agentProfileId) as { count: number };
  return row.count;
}

export function syncAllWorkspacesFromRegisteredGroups(): void {
  const rows = db
    .prepare("SELECT * FROM registered_groups WHERE jid LIKE 'web:%'")
    .all() as RegisteredGroupRow[];
  for (const row of rows) {
    syncWorkspaceFromRegisteredGroup(row.jid, parseGroupRow(row));
  }
}

export function syncAllWorkspaceRuntimeSessionsFromSessions(): void {
  const rows = db
    .prepare('SELECT group_folder, agent_id FROM sessions')
    .all() as Array<{ group_folder: string; agent_id: string | null }>;
  for (const row of rows) {
    syncWorkspaceRuntimeSessionProjection(row.group_folder, row.agent_id ?? '');
  }
}

/**
 * Rebuild compatibility projections from their authoritative source tables.
 * The whole pass is atomic and removes projection-only ghosts left by crashes
 * or historical non-transactional dual writes.
 */
export function reconcileCanonicalRuntimeProjections(): void {
  db.transaction(() => {
    const ghostWorkspaces = db
      .prepare(
        `SELECT jid FROM workspaces
         WHERE NOT EXISTS (
           SELECT 1 FROM registered_groups rg
           WHERE rg.jid = workspaces.jid AND rg.jid LIKE 'web:%'
         )`,
      )
      .all() as Array<{ jid: string }>;
    for (const workspace of ghostWorkspaces) {
      deleteWorkspaceMemoryData(workspace.jid);
    }
    db.exec(`
      DELETE FROM workspaces
      WHERE NOT EXISTS (
        SELECT 1 FROM registered_groups rg
        WHERE rg.jid = workspaces.jid AND rg.jid LIKE 'web:%'
      )
    `);
    syncAllWorkspacesFromRegisteredGroups();
    db.exec(`
      DELETE FROM workspace_agent_profiles
      WHERE NOT EXISTS (
        SELECT 1 FROM workspaces w
        WHERE w.folder = workspace_agent_profiles.group_folder
      )
    `);

    db.exec(`
      DELETE FROM workspace_runtime_sessions
      WHERE NOT EXISTS (
        SELECT 1 FROM sessions s
        WHERE s.group_folder = workspace_runtime_sessions.group_folder
          AND s.agent_id = workspace_runtime_sessions.runtime_agent_id
      )
      OR NOT EXISTS (
        SELECT 1 FROM registered_groups rg
        WHERE rg.jid = workspace_runtime_sessions.workspace_jid
          AND rg.jid LIKE 'web:%'
          AND rg.folder = workspace_runtime_sessions.group_folder
      )
    `);
    syncAllWorkspaceRuntimeSessionsFromSessions();

    // Channel projections are cheap to rebuild and their source can change
    // shape (workspace vs product Session target), so a full replace is safer
    // than trying to infer every stale-target case.
    syncAllChannelMountsFromRegisteredGroups();
  })();
}

export function getRegisteredGroup(
  jid: string,
): (RegisteredGroup & { jid: string }) | undefined {
  const row = db
    .prepare('SELECT * FROM registered_groups WHERE jid = ?')
    .get(jid) as RegisteredGroupRow | undefined;
  if (!row) return undefined;
  return parseGroupRow(row);
}

type ChannelAccountRow = {
  id: string;
  owner_user_id: string;
  provider: string;
  name: string;
  secret_ref: string;
  enabled: number;
  is_default: number;
  is_legacy_default: number;
  auth_mode: string;
  auth_status: string;
  transport_status: string;
  status: string;
  default_agent_profile_id: string | null;
  default_workspace_jid: string | null;
  last_error: string | null;
  connected_at: string | null;
  created_at: string;
  updated_at: string;
};

function parseChannelAccountRow(row: ChannelAccountRow): ChannelAccount {
  const transportStatus = [
    'connecting',
    'reconnecting',
    'connected',
    'error',
  ].includes(row.transport_status || row.status)
    ? ((row.transport_status ||
        row.status) as ChannelAccount['transport_status'])
    : 'disconnected';
  const authMode = ['bot_token', 'qr_session'].includes(row.auth_mode)
    ? (row.auth_mode as ChannelAccount['auth_mode'])
    : 'credentials';
  const authStatus = [
    'awaiting_scan',
    'authorized',
    'revoked',
    'error',
  ].includes(row.auth_status)
    ? (row.auth_status as ChannelAccount['auth_status'])
    : 'draft';
  return {
    id: row.id,
    owner_user_id: row.owner_user_id,
    provider: row.provider as ChannelProvider,
    name: row.name,
    secret_ref: row.secret_ref,
    enabled: row.enabled === 1,
    is_default: row.is_default === 1,
    is_legacy_default: row.is_legacy_default === 1,
    auth_mode: authMode,
    auth_status: authStatus,
    transport_status: transportStatus,
    status: transportStatus,
    default_agent_profile_id: row.default_agent_profile_id,
    default_workspace_jid: row.default_workspace_jid,
    last_error: row.last_error,
    connected_at: row.connected_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createChannelAccount(input: {
  id?: string;
  owner_user_id: string;
  provider: ChannelProvider;
  name: string;
  secret_ref: string;
  enabled?: boolean;
  is_default?: boolean;
  is_legacy_default?: boolean;
  auth_mode?: ChannelAccount['auth_mode'];
  auth_status?: ChannelAccount['auth_status'];
  default_agent_profile_id?: string | null;
  default_workspace_jid?: string | null;
}): ChannelAccount {
  return db.transaction(() => {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const wantsDefault = input.is_default === true;
    const existingCount = db
      .prepare(
        'SELECT COUNT(*) AS count FROM channel_accounts WHERE owner_user_id = ? AND provider = ?',
      )
      .get(input.owner_user_id, input.provider) as { count: number };
    const isDefault = wantsDefault || existingCount.count === 0;
    if (isDefault) {
      db.prepare(
        'UPDATE channel_accounts SET is_default = 0, updated_at = ? WHERE owner_user_id = ? AND provider = ?',
      ).run(now, input.owner_user_id, input.provider);
    }
    db.prepare(
      `INSERT INTO channel_accounts (
        id, owner_user_id, provider, name, secret_ref, enabled, is_default, is_legacy_default,
        auth_mode, auth_status, transport_status, status, default_agent_profile_id, default_workspace_jid,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'disconnected', 'disconnected', ?, ?, ?, ?)`,
    ).run(
      id,
      input.owner_user_id,
      input.provider,
      input.name.trim(),
      input.secret_ref,
      input.enabled === false ? 0 : 1,
      isDefault ? 1 : 0,
      input.is_legacy_default === true ? 1 : 0,
      input.auth_mode ?? 'credentials',
      input.auth_status ?? 'draft',
      input.default_agent_profile_id ?? null,
      input.default_workspace_jid ?? null,
      now,
      now,
    );
    return getChannelAccount(id)!;
  })();
}

export function getChannelAccount(id: string): ChannelAccount | undefined {
  const row = db
    .prepare('SELECT * FROM channel_accounts WHERE id = ?')
    .get(id) as ChannelAccountRow | undefined;
  return row ? parseChannelAccountRow(row) : undefined;
}

export function getChannelAccountForUser(
  id: string,
  ownerUserId: string,
): ChannelAccount | undefined {
  const row = db
    .prepare(
      'SELECT * FROM channel_accounts WHERE id = ? AND owner_user_id = ?',
    )
    .get(id, ownerUserId) as ChannelAccountRow | undefined;
  return row ? parseChannelAccountRow(row) : undefined;
}

export function getDefaultChannelAccount(
  ownerUserId: string,
  provider: ChannelProvider,
): ChannelAccount | undefined {
  const row = db
    .prepare(
      'SELECT * FROM channel_accounts WHERE owner_user_id = ? AND provider = ? ORDER BY is_default DESC, created_at ASC LIMIT 1',
    )
    .get(ownerUserId, provider) as ChannelAccountRow | undefined;
  return row ? parseChannelAccountRow(row) : undefined;
}

/** The account that owns historical unscoped JIDs, independent of UI default. */
export function getLegacyChannelAccount(
  ownerUserId: string,
  provider: ChannelProvider,
): ChannelAccount | undefined {
  const row = db
    .prepare(
      'SELECT * FROM channel_accounts WHERE owner_user_id = ? AND provider = ? AND is_legacy_default = 1 ORDER BY created_at ASC LIMIT 1',
    )
    .get(ownerUserId, provider) as ChannelAccountRow | undefined;
  return row ? parseChannelAccountRow(row) : undefined;
}

export interface StoredWeChatContextToken {
  channel_account_id: string;
  user_id: string;
  context_token: string;
  refreshed_at_ms: number;
  source_message_id: string | null;
  source_sequence: number | null;
  send_count: number;
  last_sent_at_ms: number | null;
}

export type WeChatContextTokenClaimResult =
  | { status: 'claimed'; record: StoredWeChatContextToken }
  | { status: 'missing' | 'changed' | 'expired' | 'quota_exhausted' };

export type WeChatContextTokenReleaseResult =
  | { status: 'released'; record: StoredWeChatContextToken }
  | { status: 'missing' | 'changed' };

/** List only one channel account's reply credentials; tokens never cross accounts. */
export function listWeChatContextTokens(
  channelAccountId: string,
): StoredWeChatContextToken[] {
  return db
    .prepare(
      `SELECT channel_account_id, user_id, context_token, refreshed_at_ms,
              source_message_id, source_sequence, send_count, last_sent_at_ms
       FROM wechat_context_tokens
       WHERE channel_account_id = ?`,
    )
    .all(channelAccountId) as StoredWeChatContextToken[];
}

/** A new authorized inbound message refreshes both lifetime and send budget. */
export function upsertWeChatContextToken(input: {
  channelAccountId: string;
  userId: string;
  contextToken: string;
  refreshedAtMs: number;
  sourceMessageId?: string | null;
  sourceSequence?: number | null;
}): StoredWeChatContextToken {
  db.prepare(
    `INSERT INTO wechat_context_tokens (
       channel_account_id, user_id, context_token, refreshed_at_ms,
       source_message_id, source_sequence, send_count, last_sent_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL)
     ON CONFLICT(channel_account_id, user_id) DO UPDATE SET
       context_token = excluded.context_token,
       refreshed_at_ms = excluded.refreshed_at_ms,
       source_message_id = excluded.source_message_id,
       source_sequence = excluded.source_sequence,
       send_count = 0,
       last_sent_at_ms = NULL
     WHERE (
       excluded.source_message_id IS NULL
       AND wechat_context_tokens.source_message_id IS NULL
       AND excluded.refreshed_at_ms > wechat_context_tokens.refreshed_at_ms
     ) OR (
       excluded.source_message_id IS NOT NULL
       AND wechat_context_tokens.source_message_id IS NOT NULL
       AND excluded.source_message_id <> wechat_context_tokens.source_message_id
       AND (
         (
           excluded.source_sequence IS NOT NULL
           AND wechat_context_tokens.source_sequence IS NOT NULL
           AND excluded.source_sequence > wechat_context_tokens.source_sequence
         ) OR (
           excluded.source_sequence IS NOT NULL
           AND wechat_context_tokens.source_sequence IS NULL
           AND excluded.refreshed_at_ms >= wechat_context_tokens.refreshed_at_ms
         ) OR (
           excluded.source_sequence IS NULL
           AND wechat_context_tokens.source_sequence IS NOT NULL
           AND excluded.refreshed_at_ms > wechat_context_tokens.refreshed_at_ms
         ) OR (
           excluded.source_sequence IS NULL
           AND wechat_context_tokens.source_sequence IS NULL
           AND excluded.refreshed_at_ms >= wechat_context_tokens.refreshed_at_ms
         )
       )
     ) OR (
       excluded.source_message_id IS NOT NULL
       AND wechat_context_tokens.source_message_id IS NULL
       AND (
         excluded.refreshed_at_ms > wechat_context_tokens.refreshed_at_ms
         OR (
           excluded.refreshed_at_ms = wechat_context_tokens.refreshed_at_ms
           AND excluded.context_token <> wechat_context_tokens.context_token
         )
       )
     )`,
  ).run(
    input.channelAccountId,
    input.userId,
    input.contextToken,
    input.refreshedAtMs,
    input.sourceMessageId ?? null,
    input.sourceSequence ?? null,
  );
  return db
    .prepare(
      `SELECT channel_account_id, user_id, context_token, refreshed_at_ms,
              source_message_id, source_sequence, send_count, last_sent_at_ms
       FROM wechat_context_tokens
       WHERE channel_account_id = ? AND user_id = ?`,
    )
    .get(input.channelAccountId, input.userId) as StoredWeChatContextToken;
}

/**
 * Atomically reserve one or more sendmessage calls against a specific token
 * generation. Reserving before network I/O is deliberately conservative: a
 * crash can consume local budget, but can never make us exceed iLink's limit.
 */
export function claimWeChatContextToken(input: {
  channelAccountId: string;
  userId: string;
  expectedToken: string;
  expectedRefreshedAtMs: number;
  expectedSourceMessageId?: string | null;
  claimCount: number;
  maxSendCount: number;
  maxAgeMs: number;
  nowMs: number;
}): WeChatContextTokenClaimResult {
  if (!Number.isInteger(input.claimCount) || input.claimCount <= 0) {
    throw new Error('WeChat context_token claimCount must be positive');
  }
  return db
    .transaction((): WeChatContextTokenClaimResult => {
      const record = db
        .prepare(
          `SELECT channel_account_id, user_id, context_token, refreshed_at_ms,
                  source_message_id, source_sequence, send_count, last_sent_at_ms
           FROM wechat_context_tokens
           WHERE channel_account_id = ? AND user_id = ?`,
        )
        .get(input.channelAccountId, input.userId) as
        | StoredWeChatContextToken
        | undefined;
      if (!record) return { status: 'missing' };
      if (
        record.context_token !== input.expectedToken ||
        record.refreshed_at_ms !== input.expectedRefreshedAtMs ||
        (input.expectedSourceMessageId !== undefined &&
          record.source_message_id !== input.expectedSourceMessageId)
      ) {
        return { status: 'changed' };
      }
      if (input.nowMs - record.refreshed_at_ms >= input.maxAgeMs) {
        return { status: 'expired' };
      }
      if (record.send_count + input.claimCount > input.maxSendCount) {
        return { status: 'quota_exhausted' };
      }
      const sendCount = record.send_count + input.claimCount;
      db.prepare(
        `UPDATE wechat_context_tokens
         SET send_count = ?, last_sent_at_ms = ?
         WHERE channel_account_id = ? AND user_id = ?
           AND context_token = ? AND refreshed_at_ms = ?`,
      ).run(
        sendCount,
        input.nowMs,
        input.channelAccountId,
        input.userId,
        input.expectedToken,
        input.expectedRefreshedAtMs,
      );
      return {
        status: 'claimed',
        record: {
          ...record,
          send_count: sendCount,
          last_sent_at_ms: input.nowMs,
        },
      };
    })
    .immediate();
}

/**
 * Low-level rollback for a reservation proven not to have reached the provider.
 * HTTP/transport/ACK uncertainty must never call this: those attempts remain
 * charged. Compare-and-swap prevents a stale rollback from rewriting a refresh.
 */
export function releaseWeChatContextToken(input: {
  channelAccountId: string;
  userId: string;
  expectedToken: string;
  expectedRefreshedAtMs: number;
  expectedSourceMessageId?: string | null;
  releaseCount: number;
}): WeChatContextTokenReleaseResult {
  if (!Number.isInteger(input.releaseCount) || input.releaseCount <= 0) {
    throw new Error('WeChat context_token releaseCount must be positive');
  }
  return db
    .transaction((): WeChatContextTokenReleaseResult => {
      const record = db
        .prepare(
          `SELECT channel_account_id, user_id, context_token, refreshed_at_ms,
                  source_message_id, source_sequence, send_count, last_sent_at_ms
           FROM wechat_context_tokens
           WHERE channel_account_id = ? AND user_id = ?`,
        )
        .get(input.channelAccountId, input.userId) as
        | StoredWeChatContextToken
        | undefined;
      if (!record) return { status: 'missing' };
      if (
        record.context_token !== input.expectedToken ||
        record.refreshed_at_ms !== input.expectedRefreshedAtMs ||
        (input.expectedSourceMessageId !== undefined &&
          record.source_message_id !== input.expectedSourceMessageId)
      ) {
        return { status: 'changed' };
      }
      if (record.send_count < input.releaseCount) {
        return { status: 'changed' };
      }
      const sendCount = record.send_count - input.releaseCount;
      db.prepare(
        `UPDATE wechat_context_tokens
         SET send_count = ?
         WHERE channel_account_id = ? AND user_id = ?
           AND context_token = ? AND refreshed_at_ms = ?`,
      ).run(
        sendCount,
        input.channelAccountId,
        input.userId,
        input.expectedToken,
        input.expectedRefreshedAtMs,
      );
      return {
        status: 'released',
        record: {
          ...record,
          send_count: sendCount,
        },
      };
    })
    .immediate();
}

/** Compare-and-delete prevents an old failed request from erasing a refresh. */
export function deleteWeChatContextToken(input: {
  channelAccountId: string;
  userId: string;
  expectedToken?: string;
  expectedRefreshedAtMs?: number;
  expectedSourceMessageId?: string | null;
}): boolean {
  const withGeneration =
    input.expectedToken !== undefined &&
    input.expectedRefreshedAtMs !== undefined;
  const result = db
    .prepare(
      withGeneration
        ? input.expectedSourceMessageId !== undefined
          ? `DELETE FROM wechat_context_tokens
             WHERE channel_account_id = ? AND user_id = ?
               AND context_token = ? AND refreshed_at_ms = ?
               AND source_message_id IS ?`
          : `DELETE FROM wechat_context_tokens
             WHERE channel_account_id = ? AND user_id = ?
               AND context_token = ? AND refreshed_at_ms = ?`
        : `DELETE FROM wechat_context_tokens
           WHERE channel_account_id = ? AND user_id = ?`,
    )
    .run(
      input.channelAccountId,
      input.userId,
      ...(withGeneration
        ? [
            input.expectedToken,
            input.expectedRefreshedAtMs,
            ...(input.expectedSourceMessageId !== undefined
              ? [input.expectedSourceMessageId]
              : []),
          ]
        : []),
    );
  return result.changes > 0;
}

export function listChannelAccountsForUser(
  ownerUserId: string,
): ChannelAccount[] {
  const rows = db
    .prepare(
      'SELECT * FROM channel_accounts WHERE owner_user_id = ? ORDER BY provider, is_default DESC, created_at ASC',
    )
    .all(ownerUserId) as ChannelAccountRow[];
  return rows.map(parseChannelAccountRow);
}

export function listEnabledChannelAccounts(): ChannelAccount[] {
  return (
    db
      .prepare(
        'SELECT * FROM channel_accounts WHERE enabled = 1 ORDER BY owner_user_id, provider, created_at',
      )
      .all() as ChannelAccountRow[]
  ).map(parseChannelAccountRow);
}

export function updateChannelAccount(
  id: string,
  ownerUserId: string,
  patch: Partial<
    Pick<
      ChannelAccount,
      | 'name'
      | 'enabled'
      | 'is_default'
      | 'default_agent_profile_id'
      | 'default_workspace_jid'
    >
  >,
): ChannelAccount | undefined {
  return db.transaction(() => {
    const current = getChannelAccountForUser(id, ownerUserId);
    if (!current) return undefined;
    const now = new Date().toISOString();
    if (patch.is_default === true) {
      db.prepare(
        'UPDATE channel_accounts SET is_default = 0, updated_at = ? WHERE owner_user_id = ? AND provider = ? AND id != ?',
      ).run(now, ownerUserId, current.provider, id);
    }
    db.prepare(
      `UPDATE channel_accounts SET
        name = ?, enabled = ?, is_default = ?, default_agent_profile_id = ?,
        default_workspace_jid = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ?`,
    ).run(
      patch.name?.trim() ?? current.name,
      (patch.enabled ?? current.enabled) ? 1 : 0,
      (patch.is_default ?? current.is_default) ? 1 : 0,
      patch.default_agent_profile_id === undefined
        ? current.default_agent_profile_id
        : patch.default_agent_profile_id,
      patch.default_workspace_jid === undefined
        ? current.default_workspace_jid
        : patch.default_workspace_jid,
      now,
      id,
      ownerUserId,
    );
    if (current.is_default && patch.is_default === false) {
      const replacement = db
        .prepare(
          'SELECT id FROM channel_accounts WHERE owner_user_id = ? AND provider = ? AND id != ? ORDER BY created_at ASC LIMIT 1',
        )
        .get(ownerUserId, current.provider, id) as { id: string } | undefined;
      if (replacement) {
        db.prepare(
          'UPDATE channel_accounts SET is_default = 1, updated_at = ? WHERE id = ?',
        ).run(now, replacement.id);
      } else {
        db.prepare(
          'UPDATE channel_accounts SET is_default = 1, updated_at = ? WHERE id = ?',
        ).run(now, id);
      }
    }
    return getChannelAccountForUser(id, ownerUserId);
  })();
}

export function updateChannelAccountStatus(
  id: string,
  status: ChannelAccount['status'],
  error?: string | null,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE channel_accounts SET
       transport_status = ?, status = ?, last_error = ?,
       connected_at = CASE
         WHEN ? = 'connected' THEN ?
         WHEN ? = 'reconnecting' THEN connected_at
         ELSE NULL
       END,
       updated_at = ?
     WHERE id = ?`,
  ).run(status, status, error ?? null, status, now, status, now, id);
}

export function updateChannelAccountAuthStatus(
  id: string,
  authStatus: ChannelAccount['auth_status'],
  error?: string | null,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE channel_accounts SET auth_status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
  ).run(authStatus, error ?? null, now, id);
}

export function countChannelAccountBindings(id: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count FROM (
        SELECT jid AS key FROM registered_groups WHERE channel_account_id = ?
        UNION SELECT channel_jid AS key FROM channel_mounts WHERE channel_account_id = ?
        UNION SELECT channel_jid AS key FROM agent_channel_mounts WHERE channel_account_id = ?
      )`,
    )
    .get(id, id, id) as { count: number };
  return row.count;
}

export function deleteChannelAccount(id: string, ownerUserId: string): boolean {
  return db.transaction(() => {
    const current = getChannelAccountForUser(id, ownerUserId);
    if (!current) return false;
    // Keep cleanup correct even on legacy databases where foreign-key
    // enforcement had to be disabled because of unrelated historical orphans.
    db.prepare(
      'DELETE FROM wechat_context_tokens WHERE channel_account_id = ?',
    ).run(id);
    const result = db
      .prepare(
        'DELETE FROM channel_accounts WHERE id = ? AND owner_user_id = ?',
      )
      .run(id, ownerUserId);
    if (result.changes > 0 && current.is_default) {
      const replacement = db
        .prepare(
          'SELECT id FROM channel_accounts WHERE owner_user_id = ? AND provider = ? ORDER BY created_at ASC LIMIT 1',
        )
        .get(ownerUserId, current.provider) as { id: string } | undefined;
      if (replacement) {
        db.prepare(
          'UPDATE channel_accounts SET is_default = 1, updated_at = ? WHERE id = ?',
        ).run(new Date().toISOString(), replacement.id);
      }
    }
    return result.changes > 0;
  })();
}

export function setRegisteredGroup(jid: string, group: RegisteredGroup): void {
  if (group.containerConfigError) {
    throw new Error(
      `Refusing to persist group with invalid container config: ${group.containerConfigError}`,
    );
  }
  const parsedContainerConfig = parseContainerConfig(group.containerConfig);
  if (parsedContainerConfig.error) {
    throw new Error(
      `Invalid container config for group "${jid}": ${parsedContainerConfig.error}`,
    );
  }

  db.transaction(() => {
    const existing = getRegisteredGroup(jid);
    db.prepare(
      `INSERT INTO registered_groups (jid, name, folder, added_at, avatar_url, container_config, execution_mode, custom_cwd, init_source_path, init_git_url, created_by, channel_account_id, is_home, selected_skills, target_agent_id, target_main_jid, reply_policy, require_mention, activation_mode, audience_mode, owner_im_id, owner_claim_source, mcp_mode, selected_mcps, conversation_source, conversation_nav_mode, binding_mode, native_context_type, feishu_chat_mode, feishu_group_message_type, sender_allowlist)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(jid) DO UPDATE SET
         name = excluded.name,
         folder = excluded.folder,
         added_at = excluded.added_at,
         avatar_url = COALESCE(excluded.avatar_url, registered_groups.avatar_url),
         container_config = excluded.container_config,
         execution_mode = excluded.execution_mode,
         custom_cwd = excluded.custom_cwd,
         init_source_path = excluded.init_source_path,
         init_git_url = excluded.init_git_url,
         created_by = excluded.created_by,
         channel_account_id = excluded.channel_account_id,
         is_home = excluded.is_home,
         selected_skills = excluded.selected_skills,
         target_agent_id = excluded.target_agent_id,
         target_main_jid = excluded.target_main_jid,
         reply_policy = excluded.reply_policy,
         require_mention = excluded.require_mention,
         activation_mode = excluded.activation_mode,
         audience_mode = excluded.audience_mode,
         owner_im_id = excluded.owner_im_id,
         owner_claim_source = excluded.owner_claim_source,
         mcp_mode = excluded.mcp_mode,
         selected_mcps = excluded.selected_mcps,
         conversation_source = excluded.conversation_source,
         conversation_nav_mode = excluded.conversation_nav_mode,
         binding_mode = excluded.binding_mode,
         native_context_type = excluded.native_context_type,
         feishu_chat_mode = excluded.feishu_chat_mode,
         feishu_group_message_type = excluded.feishu_group_message_type,
         sender_allowlist = excluded.sender_allowlist`,
    ).run(
      jid,
      group.name,
      group.folder,
      group.added_at,
      group.avatar_url ?? null,
      parsedContainerConfig.config
        ? JSON.stringify(parsedContainerConfig.config)
        : null,
      group.executionMode ?? 'container',
      group.customCwd ?? null,
      group.initSourcePath ?? null,
      group.initGitUrl ?? null,
      group.created_by ?? null,
      group.channel_account_id ?? null,
      group.is_home ? 1 : 0,
      null, // selected_skills: deprecated, always null (user-level skills apply globally)
      group.target_agent_id ?? null,
      group.target_main_jid ?? null,
      group.reply_policy ?? 'source_only',
      group.require_mention === true ? 1 : 0,
      group.activation_mode ?? 'auto',
      parseAudienceMode(group.audience_mode),
      group.owner_im_id ?? null,
      group.owner_claim_source ?? null,
      'inherit', // mcp_mode: deprecated, always inherit (user-level MCP applies globally)
      null, // selected_mcps: deprecated, always null
      group.conversation_source ?? 'manual',
      group.conversation_nav_mode ?? 'horizontal',
      group.binding_mode ?? 'single_context',
      group.native_context_type ?? 'none',
      group.feishu_chat_mode ?? null,
      group.feishu_group_message_type ?? null,
      group.sender_allowlist != null
        ? JSON.stringify(group.sender_allowlist)
        : null,
    );
    syncWorkspaceFromRegisteredGroup(jid, group);
    syncChannelMountFromRegisteredGroup(jid, group);
    if (jid.startsWith('web:')) {
      if (existing?.folder && existing.folder !== group.folder) {
        syncWorkspaceRuntimeSessionsForFolder(existing.folder);
      }
      syncWorkspaceRuntimeSessionsForFolder(group.folder);
      syncAgentChannelMountsForWorkspaceJid(jid);
    }
  })();
}

/**
 * Persist a channel reroute and release a stale workspace-main owner in one
 * transaction. The owner is cleared only when it belongs to the same canonical
 * direct conversation, so unrelated channels cannot lose their sticky route.
 */
export function setRegisteredGroupAndClearMatchingMainOwner(
  jid: string,
  group: RegisteredGroup,
  previousWorkspaceFolder: string,
): void {
  db.transaction(() => {
    setRegisteredGroup(jid, group);
    const ownerJid = getSessionChannelOwner(previousWorkspaceFolder, null);
    if (
      ownerJid &&
      channelConversationJid(ownerJid) === channelConversationJid(jid)
    ) {
      clearSessionChannelOwner(previousWorkspaceFolder, null);
    }
  })();
}

/**
 * Refresh the provider-hosted avatar for an already registered external chat.
 * Discovery invokes onNewChat first, so a missing row means the chat was not
 * admitted and must not be created as a side effect of avatar synchronization.
 */
export function updateRegisteredGroupAvatar(
  jid: string,
  avatarUrl: string,
): boolean {
  const normalized = avatarUrl.trim();
  if (!normalized) return false;
  const result = db
    .prepare(
      `UPDATE registered_groups
       SET avatar_url = ?
       WHERE jid = ? AND COALESCE(avatar_url, '') <> ?`,
    )
    .run(normalized, jid, normalized);
  return result.changes > 0;
}

export function deleteRegisteredGroup(jid: string): void {
  db.transaction(() => {
    const existing = getRegisteredGroup(jid);
    deleteChannelMount(jid);
    db.prepare('DELETE FROM registered_groups WHERE jid = ?').run(jid);
    if (jid.startsWith('web:')) {
      db.prepare(
        `UPDATE registered_groups
         SET target_main_jid = NULL, binding_mode = 'single_context'
         WHERE target_main_jid = ? OR target_main_jid = ?`,
      ).run(jid, existing?.folder ? `web:${existing.folder}` : jid);
      deleteWorkspaceMirror(jid, existing?.folder);
      if (existing?.folder && !getWorkspaceJidForFolder(existing.folder)) {
        db.prepare(
          'DELETE FROM workspace_agent_profiles WHERE group_folder = ?',
        ).run(existing.folder);
      }
    }
  })();
}

/**
 * Find Feishu groups that still need owner learning: either their allowlist is
 * the empty-array "owner-locked trap", or owner_im_id was never populated.
 */
export function findEmptyAllowlistFeishuGroupsForUser(
  userId: string,
): string[] {
  const rows = db
    .prepare(
      `SELECT jid FROM registered_groups
       WHERE created_by = ? AND jid LIKE 'feishu:%'
         AND COALESCE(owner_claim_source, '') <> 'transfer_reset'
         AND (sender_allowlist = '[]' OR owner_im_id IS NULL OR owner_im_id = '')`,
    )
    .all(userId) as Array<{ jid: string }>;
  return rows.map((r) => r.jid);
}

/**
 * Persist the owner learned from a trusted Feishu P2P DM and replace an empty
 * allowlist with that owner. Existing non-empty owner/allowlist values are not
 * overwritten. Returns all changed JIDs so the caller can refresh its cache.
 */
export function backfillEmptyAllowlistsForUser(
  userId: string,
  ownerOpenId: string,
): string[] {
  const jids = findEmptyAllowlistFeishuGroupsForUser(userId);
  return persistLearnedFeishuOwner(jids, ownerOpenId);
}

/**
 * Persist owner learning through the canonical group writer so the legacy
 * group row and both channel-mount projections change together.
 */
function persistLearnedFeishuOwner(
  jids: string[],
  ownerOpenId: string,
): string[] {
  const normalizedOwner = ownerOpenId.trim();
  if (!normalizedOwner) return [];
  const changed: string[] = [];
  for (const jid of jids) {
    const group = getRegisteredGroup(jid);
    if (!group || group.owner_claim_source === 'transfer_reset') continue;
    const ownerMissing = !group.owner_im_id?.trim();
    const emptyAllowlist =
      Array.isArray(group.sender_allowlist) &&
      group.sender_allowlist.length === 0;
    if (!ownerMissing && !emptyAllowlist) continue;
    setRegisteredGroup(jid, {
      ...group,
      ...(ownerMissing
        ? {
            owner_im_id: normalizedOwner,
            owner_claim_source: 'auto_feishu' as const,
          }
        : {}),
      ...(emptyAllowlist ? { sender_allowlist: [normalizedOwner] } : {}),
    });
    changed.push(jid);
  }
  return changed;
}

/** Account-scoped counterpart used by first-class Feishu bots. */
export function backfillEmptyAllowlistsForChannelAccount(
  userId: string,
  channelAccountId: string,
  ownerOpenId: string,
): string[] {
  const rows = db
    .prepare(
      `SELECT jid FROM registered_groups
       WHERE created_by = ? AND channel_account_id = ?
         AND jid LIKE 'feishu:%'
         AND COALESCE(owner_claim_source, '') <> 'transfer_reset'
         AND (sender_allowlist = '[]' OR owner_im_id IS NULL OR owner_im_id = '')`,
    )
    .all(userId, channelAccountId) as Array<{ jid: string }>;
  if (!rows.length) return [];
  return persistLearnedFeishuOwner(
    rows.map((row) => row.jid),
    ownerOpenId,
  );
}

/**
 * Clear `sender_allowlist` for a single group (set to NULL = unrestricted).
 * Used as a manual escape hatch from the owner-locked trap.
 */
export function clearSenderAllowlist(jid: string): void {
  db.prepare(
    'UPDATE registered_groups SET sender_allowlist = NULL WHERE jid = ?',
  ).run(jid);
}

/** Get all JIDs that share the same folder (e.g., all JIDs with folder='main'). */
export function getJidsByFolder(folder: string): string[] {
  const rows = db
    .prepare('SELECT jid FROM registered_groups WHERE folder = ?')
    .all(folder) as Array<{ jid: string }>;
  return rows.map((r) => r.jid);
}

/** Check if any registered group uses container execution mode (efficient targeted query). */
export function hasContainerModeGroups(): boolean {
  const row = db
    .prepare(
      "SELECT 1 FROM registered_groups WHERE execution_mode = 'container' OR execution_mode IS NULL LIMIT 1",
    )
    .get();
  return row !== undefined;
}

export interface AdminHostOnlyMigrationResult {
  affectedGroups: Array<{ jid: string; folder: string }>;
  affectedFolders: string[];
  migratedTaskIds: string[];
}

function forceRuntimesToHostForFolderQuery(
  folderQuery: string,
  params: unknown[] = [],
): AdminHostOnlyMigrationResult {
  const affectedGroups = db
    .prepare(
      `SELECT jid, folder
       FROM registered_groups
       WHERE folder IN (${folderQuery})
         AND COALESCE(execution_mode, 'container') <> 'host'
       ORDER BY jid`,
    )
    .all(...params) as Array<{ jid: string; folder: string }>;
  const affectedTasks = db
    .prepare(
      `SELECT id, group_folder
       FROM scheduled_tasks
       WHERE group_folder IN (${folderQuery})
         AND COALESCE(execution_mode, 'container') <> 'host'
       ORDER BY id`,
    )
    .all(...params) as Array<{ id: string; group_folder: string }>;
  const migratedTaskIds = affectedTasks.map((row) => row.id);
  const affectedFolders = Array.from(
    new Set([
      ...affectedGroups.map((group) => group.folder),
      ...affectedTasks.map((task) => task.group_folder),
    ]),
  ).sort();

  db.prepare(
    `UPDATE registered_groups
     SET execution_mode = 'host'
     WHERE folder IN (${folderQuery})
       AND COALESCE(execution_mode, 'container') <> 'host'`,
  ).run(...params);

  if (migratedTaskIds.length > 0) {
    db.prepare(
      `UPDATE scheduled_tasks
       SET execution_mode = 'host',
           revision = revision + 1,
           updated_at = ?
       WHERE group_folder IN (${folderQuery})
         AND COALESCE(execution_mode, 'container') <> 'host'`,
    ).run(new Date().toISOString(), ...params);
  }

  return { affectedGroups, affectedFolders, migratedTaskIds };
}

/**
 * Persist the admin host-only policy across every runtime record owned by an
 * active administrator. Folder matching intentionally includes legacy IM rows
 * without created_by when they share an administrator-owned Workspace folder.
 *
 * The setting itself lives in system-settings.json; callers must quiesce the
 * returned folders before invoking this mutation and save the setting in the
 * same commit callback.
 */
export function forceActiveAdminRuntimesToHost(): AdminHostOnlyMigrationResult {
  return db
    .transaction((): AdminHostOnlyMigrationResult => {
      const adminFolderSql = `
        SELECT DISTINCT rg.folder
        FROM registered_groups rg
        JOIN users u ON u.id = rg.created_by
        WHERE u.role = 'admin' AND u.status = 'active'
      `;
      return forceRuntimesToHostForFolderQuery(adminFolderSql);
    })
    .immediate();
}

export function getAllRegisteredGroups(): Record<string, RegisteredGroup> {
  const rows = db
    .prepare('SELECT * FROM registered_groups')
    .all() as RegisteredGroupRow[];
  const result: Record<string, RegisteredGroup> = {};
  for (const row of rows) {
    result[row.jid] = parseGroupRow(row);
  }
  return result;
}

/**
 * Get all registered groups that route to a specific conversation agent.
 * Returns array of { jid, group } for each IM group targeting the given agentId.
 */
export function getGroupsByTargetAgent(
  agentId: string,
): Array<{ jid: string; group: RegisteredGroup }> {
  const rows = db
    .prepare('SELECT * FROM registered_groups WHERE target_agent_id = ?')
    .all(agentId) as RegisteredGroupRow[];
  return rows.map((row) => ({ jid: row.jid, group: parseGroupRow(row) }));
}

/**
 * Get all registered groups that route to a specific workspace's main conversation.
 */
export function getGroupsByTargetMainJid(
  webJid: string,
): Array<{ jid: string; group: RegisteredGroup }> {
  const rows = db
    .prepare('SELECT * FROM registered_groups WHERE target_main_jid = ?')
    .all(webJid) as RegisteredGroupRow[];
  return rows.map((row) => ({ jid: row.jid, group: parseGroupRow(row) }));
}

type ChannelMountRow = {
  channel_jid: string;
  channel_account_id: string | null;
  channel_type: string;
  workspace_jid: string;
  session_id: string | null;
  routing_mode: string | null;
  reply_policy: string | null;
  activation_mode: string | null;
  audience_mode: string | null;
  owner_im_id: string | null;
  created_at: string;
  updated_at: string;
};

function parseChannelMountRow(row: ChannelMountRow): ChannelMount {
  return {
    channel_jid: row.channel_jid,
    channel_account_id: row.channel_account_id,
    channel_type: row.channel_type,
    workspace_jid: row.workspace_jid,
    session_id: row.session_id,
    routing_mode:
      row.routing_mode === 'thread_map' ? 'thread_map' : 'single_session',
    reply_policy: row.reply_policy === 'mirror' ? 'mirror' : 'source_only',
    activation_mode: parseActivationMode(row.activation_mode),
    audience_mode: parseAudienceMode(row.audience_mode),
    owner_im_id: row.owner_im_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function resolveWorkspaceJidForMount(targetMainJid?: string): string | null {
  if (!targetMainJid) return null;
  const exists = db
    .prepare('SELECT 1 FROM registered_groups WHERE jid = ?')
    .get(targetMainJid);
  if (exists) return targetMainJid;
  if (!targetMainJid.startsWith('web:')) return null;
  const folder = targetMainJid.slice(4);
  const row = db
    .prepare(
      "SELECT jid FROM registered_groups WHERE folder = ? AND jid LIKE 'web:%' ORDER BY is_home DESC, added_at ASC LIMIT 1",
    )
    .get(folder) as { jid: string } | undefined;
  return row?.jid ?? null;
}

function channelMountFromRegisteredGroup(
  channelJid: string,
  group: RegisteredGroup,
): Omit<ChannelMount, 'created_at' | 'updated_at'> | null {
  const channelType = getChannelFromJid(channelJid);
  if (channelType === 'web') return null;

  if (group.target_agent_id) {
    const agent = getAgent(group.target_agent_id);
    if (!agent?.chat_jid) return null;
    return {
      channel_jid: channelJid,
      channel_account_id: group.channel_account_id ?? null,
      channel_type: channelType,
      workspace_jid: agent.chat_jid,
      session_id: group.target_agent_id,
      routing_mode: 'single_session',
      reply_policy: group.reply_policy === 'mirror' ? 'mirror' : 'source_only',
      activation_mode: group.activation_mode ?? 'auto',
      audience_mode: parseAudienceMode(group.audience_mode),
      owner_im_id: group.owner_im_id ?? null,
    };
  }

  if (group.target_main_jid) {
    const workspaceJid = resolveWorkspaceJidForMount(group.target_main_jid);
    if (!workspaceJid) return null;
    return {
      channel_jid: channelJid,
      channel_account_id: group.channel_account_id ?? null,
      channel_type: channelType,
      workspace_jid: workspaceJid,
      session_id: null,
      routing_mode:
        group.binding_mode === 'thread_map' ? 'thread_map' : 'single_session',
      reply_policy: group.reply_policy === 'mirror' ? 'mirror' : 'source_only',
      activation_mode: group.activation_mode ?? 'auto',
      audience_mode: parseAudienceMode(group.audience_mode),
      owner_im_id: group.owner_im_id ?? null,
    };
  }

  return null;
}

export function upsertChannelMount(
  mount: Omit<ChannelMount, 'created_at' | 'updated_at'> &
    Partial<Pick<ChannelMount, 'created_at' | 'updated_at'>>,
): ChannelMount {
  return db.transaction(() => {
    const now = new Date().toISOString();
    const existing = getChannelMount(mount.channel_jid);
    const createdAt = mount.created_at ?? existing?.created_at ?? now;
    const updatedAt = mount.updated_at ?? now;
    db.prepare(
      `INSERT INTO channel_mounts (
        channel_jid, channel_account_id, channel_type, workspace_jid, session_id, routing_mode,
        reply_policy, activation_mode, audience_mode, owner_im_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_jid) DO UPDATE SET
        channel_account_id = excluded.channel_account_id,
        channel_type = excluded.channel_type,
        workspace_jid = excluded.workspace_jid,
        session_id = excluded.session_id,
        routing_mode = excluded.routing_mode,
        reply_policy = excluded.reply_policy,
        activation_mode = excluded.activation_mode,
        audience_mode = excluded.audience_mode,
        owner_im_id = excluded.owner_im_id,
        updated_at = excluded.updated_at`,
    ).run(
      mount.channel_jid,
      mount.channel_account_id ?? null,
      mount.channel_type,
      mount.workspace_jid,
      mount.session_id ?? null,
      mount.routing_mode,
      mount.reply_policy,
      mount.activation_mode,
      mount.audience_mode ?? 'everyone',
      mount.owner_im_id ?? null,
      createdAt,
      updatedAt,
    );
    const saved = getChannelMount(mount.channel_jid)!;
    syncAgentChannelMountFromMount(saved);
    return saved;
  })();
}

export function deleteChannelMount(channelJid: string): void {
  if (!tryResolveBareDb()) return;
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM channel_mounts WHERE channel_jid = ?').run(
        channelJid,
      );
      db.prepare('DELETE FROM agent_channel_mounts WHERE channel_jid = ?').run(
        channelJid,
      );
    })();
  } catch {
    // Startup can call legacy group deletion paths before a pre-v42 DB has
    // created channel_mounts. The next init pass will create and backfill it.
  }
}

export function getChannelMount(channelJid: string): ChannelMount | undefined {
  const row = db
    .prepare('SELECT * FROM channel_mounts WHERE channel_jid = ?')
    .get(channelJid) as ChannelMountRow | undefined;
  return row ? parseChannelMountRow(row) : undefined;
}

export function listChannelMountsByWorkspace(
  workspaceJid: string,
): ChannelMount[] {
  const rows = db
    .prepare(
      'SELECT * FROM channel_mounts WHERE workspace_jid = ? ORDER BY updated_at DESC',
    )
    .all(workspaceJid) as ChannelMountRow[];
  return rows.map(parseChannelMountRow);
}

export function listChannelMountsBySession(sessionId: string): ChannelMount[] {
  const rows = db
    .prepare(
      'SELECT * FROM channel_mounts WHERE session_id = ? ORDER BY updated_at DESC',
    )
    .all(sessionId) as ChannelMountRow[];
  return rows.map(parseChannelMountRow);
}

export function syncChannelMountFromRegisteredGroup(
  channelJid: string,
  group: RegisteredGroup,
): void {
  if (getChannelFromJid(channelJid) === 'web') {
    deleteChannelMount(channelJid);
    return;
  }
  const mount = channelMountFromRegisteredGroup(channelJid, group);
  if (!mount) {
    deleteChannelMount(channelJid);
    return;
  }
  upsertChannelMount(mount);
}

export function syncAllChannelMountsFromRegisteredGroups(): void {
  db.prepare('DELETE FROM channel_mounts').run();
  db.prepare('DELETE FROM agent_channel_mounts').run();
  const rows = db
    .prepare('SELECT * FROM registered_groups')
    .all() as RegisteredGroupRow[];
  for (const row of rows) {
    syncChannelMountFromRegisteredGroup(row.jid, parseGroupRow(row));
  }
}

function mapImContextBindingRow(
  row: Record<string, unknown>,
): ImContextBinding {
  return {
    source_jid: String(row.source_jid),
    context_type: 'thread',
    context_id: String(row.context_id),
    workspace_jid: String(row.workspace_jid),
    agent_id: String(row.agent_id),
    root_message_id:
      typeof row.root_message_id === 'string' ? row.root_message_id : null,
    title: typeof row.title === 'string' ? row.title : null,
    last_active_at: String(row.last_active_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function getImContextBinding(
  sourceJid: string,
  contextType: 'thread',
  contextId: string,
): ImContextBinding | undefined {
  const row = db
    .prepare(
      'SELECT * FROM im_context_bindings WHERE source_jid = ? AND context_type = ? AND context_id = ?',
    )
    .get(sourceJid, contextType, contextId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapImContextBindingRow(row) : undefined;
}

/**
 * Resolve a context whose canonical ID was created before Feishu returned a
 * thread_id. The root message remains stable across root and follow-up events.
 */
export function getImContextBindingByRootMessageId(
  sourceJid: string,
  contextType: 'thread',
  rootMessageId: string,
): ImContextBinding | undefined {
  const row = db
    .prepare(
      `SELECT * FROM im_context_bindings
       WHERE source_jid = ? AND context_type = ? AND root_message_id = ?
       ORDER BY updated_at DESC
       LIMIT 1`,
    )
    .get(sourceJid, contextType, rootMessageId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapImContextBindingRow(row) : undefined;
}

export function upsertImContextBinding(binding: ImContextBinding): void {
  db.prepare(
    `INSERT INTO im_context_bindings (
      source_jid, context_type, context_id, workspace_jid, agent_id,
      root_message_id, title, last_active_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_jid, context_type, context_id) DO UPDATE SET
      workspace_jid = excluded.workspace_jid,
      agent_id = excluded.agent_id,
      -- COALESCE: 首条消息设定 root_message_id/title 后，后续消息传 null 不会覆盖
      root_message_id = COALESCE(excluded.root_message_id, im_context_bindings.root_message_id),
      title = COALESCE(excluded.title, im_context_bindings.title),
      last_active_at = excluded.last_active_at,
      updated_at = excluded.updated_at`,
  ).run(
    binding.source_jid,
    binding.context_type,
    binding.context_id,
    binding.workspace_jid,
    binding.agent_id,
    binding.root_message_id,
    binding.title,
    binding.last_active_at,
    binding.created_at,
    binding.updated_at,
  );
}

export function listImContextBindingsByWorkspace(
  workspaceJid: string,
): ImContextBinding[] {
  const rows = db
    .prepare(
      'SELECT * FROM im_context_bindings WHERE workspace_jid = ? ORDER BY last_active_at DESC, created_at DESC',
    )
    .all(workspaceJid) as Record<string, unknown>[];
  return rows.map(mapImContextBindingRow);
}

export function listImContextBindingsByAgent(
  agentId: string,
): ImContextBinding[] {
  const rows = db
    .prepare(
      'SELECT * FROM im_context_bindings WHERE agent_id = ? ORDER BY last_active_at DESC, created_at DESC',
    )
    .all(agentId) as Record<string, unknown>[];
  return rows.map(mapImContextBindingRow);
}

export function deleteImContextBindingsByAgent(agentId: string): void {
  db.prepare('DELETE FROM im_context_bindings WHERE agent_id = ?').run(agentId);
}

/** Lightweight update: only touch last_active_at + updated_at on an existing binding. */
export function touchImContextBindingActivity(
  sourceJid: string,
  contextType: 'thread',
  contextId: string,
  lastActiveAt: string,
): void {
  db.prepare(
    'UPDATE im_context_bindings SET last_active_at = ?, updated_at = ? WHERE source_jid = ? AND context_type = ? AND context_id = ?',
  ).run(lastActiveAt, lastActiveAt, sourceJid, contextType, contextId);
}

/**
 * Find a user's home group (is_home=1 + created_by=userId).
 */
export function getUserHomeGroup(
  userId: string,
): (RegisteredGroup & { jid: string }) | undefined {
  const row = db
    .prepare(
      'SELECT * FROM registered_groups WHERE is_home = 1 AND created_by = ?',
    )
    .get(userId) as RegisteredGroupRow | undefined;
  if (!row) return undefined;
  return parseGroupRow(row);
}

/**
 * 列出「属于非管理员、却还挂在 container 模式」的 home 工作区。
 *
 * 存在的意义：这台机器没有 Docker 时，container 模式不是「隔离更严」而是
 * 「消息必然 spawn 失败」。调用方（index.ts 启动阶段）在确认 Docker 不可用后
 * 用它做一次性降级，见 docs/108 §2.2。
 */
export function findMemberHomeGroupsInContainerMode(): Array<{
  jid: string;
  group: RegisteredGroup;
}> {
  const rows = db
    .prepare("SELECT * FROM registered_groups WHERE is_home = 1 AND execution_mode <> 'host'")
    .all() as RegisteredGroupRow[];
  const out: Array<{ jid: string; group: RegisteredGroup }> = [];
  for (const row of rows) {
    const group = parseGroupRow(row);
    const owner = group.created_by ? getUserById(group.created_by) : undefined;
    if (owner?.role === 'admin') continue;
    out.push({ jid: row.jid, group });
  }
  return out;
}

/**
 * Ensure the on-disk workspace directory for a group folder exists, mirroring
 * what registerGroup() does for non-home workspaces. Home groups created via
 * ensureUserHomeGroup() historically only wrote the DB row, which left
 * ENOENT traps for any filesystem access (e.g. file uploads) before the
 * first Agent run lazily created the directory. Failure here must not block
 * the login/registration path that calls this, so it only warns.
 */
function ensureGroupDirExists(folder: string): void {
  if (!isValidWorkspaceFolderName(folder)) {
    logger.warn({ folder }, 'Skipping group dir creation: invalid folder name');
    return;
  }
  try {
    fs.mkdirSync(dataDirPath('groups', folder, 'logs'), { recursive: true });
  } catch (err) {
    logger.warn({ err, folder }, 'Failed to ensure group directory exists');
  }
}

/**
 * Ensure a user has a home group. If not, create one.
 * The first admin keeps the legacy web:main home. Every other account gets an
 * owner-specific home workspace. Admin homes use host execution; member homes
 * use container execution.
 * Returns the JID of the home group.
 */
export function ensureUserHomeGroup(
  userId: string,
  role: 'admin' | 'member',
  username?: string,
): string {
  const existing = getUserHomeGroup(userId);
  if (existing) {
    ensureGroupDirExists(existing.folder);
    assignWorkspaceAgentProfile(
      existing.folder,
      getOrCreateDefaultAgentProfile(userId).id,
    );
    return existing.jid;
  }

  const now = new Date().toISOString();
  const isAdmin = role === 'admin';
  const existingMain = isAdmin ? getRegisteredGroup('web:main') : undefined;
  const useLegacyMain = isAdmin && (!existingMain || !existingMain.created_by);
  const jid = useLegacyMain ? 'web:main' : `web:home-${userId}`;
  const folder = useLegacyMain ? 'main' : `home-${userId}`;

  const name = username ? `${username} Home` : isAdmin ? 'Main' : 'Home';

  const group: RegisteredGroup = {
    name,
    folder,
    added_at: now,
    executionMode: isAdmin ? 'host' : 'container',
    created_by: userId,
    is_home: true,
  };

  setRegisteredGroup(jid, group);
  ensureGroupDirExists(folder);
  assignWorkspaceAgentProfile(
    folder,
    getOrCreateDefaultAgentProfile(userId).id,
  );

  // Ensure chat row exists
  ensureChatExists(jid);

  return jid;
}

export function deleteChatHistory(chatJid: string): void {
  const tx = db.transaction((jid: string) => {
    db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(jid);
    db.prepare('DELETE FROM chats WHERE jid = ?').run(jid);
  });
  tx(chatJid);
}

/**
 * Clear all knowledge owned by a retained workspace during a content rebuild.
 * The generic Memory lineage and the hidden Home Owner Profile lifecycle are
 * reset atomically, while the workspace identity/configuration remains intact.
 */
export function resetWorkspaceKnowledgeForRebuild(workspaceJid: string): void {
  db.transaction(() => {
    const workspace = db
      .prepare('SELECT is_home FROM workspaces WHERE jid = ?')
      .get(workspaceJid) as { is_home: number } | undefined;
    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceJid}`);
    }

    resetWorkspaceMemoryData(workspaceJid);
    db.prepare(
      `DELETE FROM workspace_onboarding_states
       WHERE workspace_jid = ? AND flow_key = ?`,
    ).run(workspaceJid, HAPPYCLAW_OWNER_INTRODUCTION_FLOW_KEY);

    if (workspace.is_home === 1) {
      const at = new Date().toISOString();
      db.prepare(
        `INSERT INTO workspace_onboarding_states (
          workspace_jid, flow_key, state, revision, lease_owner, lease_token,
          lease_expires_at, first_wake_at, completed_at, skipped_at,
          created_at, updated_at
        ) VALUES (?, ?, 'pending', 0, NULL, 0, NULL, NULL, NULL, NULL, ?, ?)`,
      ).run(workspaceJid, HAPPYCLAW_OWNER_INTRODUCTION_FLOW_KEY, at, at);
    }
  })();
}

export class WorkspaceRebuildPersistentStateError extends Error {
  constructor(
    public readonly code: 'workspace_missing' | 'active_task_runs',
    message: string,
    public readonly activeRunIds: string[] = [],
  ) {
    super(message);
    this.name = 'WorkspaceRebuildPersistentStateError';
  }
}

export interface WorkspaceRebuildPersistentStateResult {
  deletedAgentIds: string[];
  recycledTaskIds: string[];
}

/**
 * Commit every SQLite-owned part of a workspace rebuild as one transaction.
 * Filesystem staging is handled by the route before this call; throwing here
 * leaves all database state untouched so the route can restore staged files.
 */
export function rebuildWorkspacePersistentState(input: {
  groupFolder: string;
  workspaceJids: string[];
  siblingJids: string[];
}): WorkspaceRebuildPersistentStateResult {
  return db
    .transaction((): WorkspaceRebuildPersistentStateResult => {
      const workspaceJids = [...new Set(input.workspaceJids)];
      const siblingJids = [...new Set(input.siblingJids)];
      for (const workspaceJid of workspaceJids) {
        const workspace = db
          .prepare('SELECT folder FROM workspaces WHERE jid = ?')
          .get(workspaceJid) as { folder: string } | undefined;
        if (!workspace || workspace.folder !== input.groupFolder) {
          throw new WorkspaceRebuildPersistentStateError(
            'workspace_missing',
            `Workspace changed while rebuilding: ${workspaceJid}`,
          );
        }
      }

      const activeRunIds = (
        db
          .prepare(
            `SELECT tr.id
             FROM task_runs tr
             JOIN scheduled_tasks st ON st.id = tr.task_id
             WHERE st.group_folder = ?
               AND (
                 tr.status IN ('queued','running','retry_wait')
                 OR (
                   tr.status = 'delivered'
                   AND json_valid(tr.definition_snapshot)
                   AND json_extract(
                     tr.definition_snapshot,
                     '$.context_mode'
                   ) = 'group'
                 )
               )
             ORDER BY tr.created_at, tr.id`,
          )
          .all(input.groupFolder) as Array<{ id: string }>
      ).map((row) => row.id);
      if (activeRunIds.length > 0) {
        throw new WorkspaceRebuildPersistentStateError(
          'active_task_runs',
          'Scheduled task runs are still active during workspace rebuild',
          activeRunIds,
        );
      }

      const recycledTaskIds = (
        db
          .prepare(
            `SELECT id FROM scheduled_tasks
             WHERE group_folder = ? AND deleted_at IS NULL
             ORDER BY id`,
          )
          .all(input.groupFolder) as Array<{ id: string }>
      ).map((row) => row.id);
      if (recycledTaskIds.length > 0) {
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE task_run_logs
           SET status = 'error',
               error = COALESCE(error, 'Workspace rebuilt while task was running')
           WHERE status = 'running'
             AND task_id IN (
               SELECT id FROM scheduled_tasks
               WHERE group_folder = ? AND deleted_at IS NULL
             )`,
        ).run(input.groupFolder);
        db.prepare(
          `UPDATE scheduled_tasks
           SET deleted_at = ?, status = 'paused', next_run = NULL,
               running_until = NULL, runner_id = NULL,
               workspace_jid = NULL, workspace_folder = NULL,
               revision = revision + 1, updated_at = ?
           WHERE group_folder = ? AND deleted_at IS NULL`,
        ).run(now, now, input.groupFolder);
      }

      const agents = db
        .prepare(
          `SELECT id, chat_jid FROM agents
             WHERE group_folder = ?
             ORDER BY id`,
        )
        .all(input.groupFolder) as Array<{
        id: string;
        chat_jid: string;
      }>;
      const deletedAgentIds = agents.map((agent) => agent.id);

      db.prepare('DELETE FROM sessions WHERE group_folder = ?').run(
        input.groupFolder,
      );
      db.prepare(
        'DELETE FROM workspace_runtime_sessions WHERE group_folder = ?',
      ).run(input.groupFolder);
      db.prepare('DELETE FROM router_state WHERE key = ?').run(
        sessionChannelOwnerKey(input.groupFolder),
      );
      for (const agentId of deletedAgentIds) {
        db.prepare('DELETE FROM router_state WHERE key = ?').run(
          sessionChannelOwnerKey(input.groupFolder, agentId),
        );
      }

      for (const workspaceJid of workspaceJids) {
        resetWorkspaceKnowledgeForRebuild(workspaceJid);
        db.prepare(
          'DELETE FROM im_context_bindings WHERE workspace_jid = ?',
        ).run(workspaceJid);
      }

      for (const siblingJid of siblingJids) {
        db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(siblingJid);
        db.prepare('DELETE FROM chats WHERE jid = ?').run(siblingJid);
      }
      for (const agent of agents) {
        const virtualJid = `${agent.chat_jid}#agent:${agent.id}`;
        db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(virtualJid);
        db.prepare('DELETE FROM chats WHERE jid = ?').run(virtualJid);
      }

      if (deletedAgentIds.length > 0) {
        const placeholders = deletedAgentIds.map(() => '?').join(', ');
        db.prepare(
          `UPDATE registered_groups
           SET target_agent_id = NULL, binding_mode = 'single_context'
           WHERE target_agent_id IN (${placeholders})`,
        ).run(...deletedAgentIds);
        db.prepare(
          `DELETE FROM channel_mounts
           WHERE session_id IN (${placeholders})`,
        ).run(...deletedAgentIds);
        db.prepare(
          `DELETE FROM agent_channel_mounts
           WHERE session_id IN (${placeholders})`,
        ).run(...deletedAgentIds);
        db.prepare(
          `DELETE FROM im_context_bindings
           WHERE agent_id IN (${placeholders})`,
        ).run(...deletedAgentIds);
      }
      db.prepare('DELETE FROM agents WHERE group_folder = ?').run(
        input.groupFolder,
      );

      for (const siblingJid of siblingJids) {
        ensureChatExists(siblingJid);
      }
      return { deletedAgentIds, recycledTaskIds };
    })
    .immediate();
}

/**
 * Delete an IM group's registered_groups entry and all jid-scoped data
 * (messages, chat record, pinned references). Does NOT touch folder-scoped
 * data (sessions, scheduled_tasks) because IM groups typically
 * share their folder with the owner's home workspace.
 *
 * Used when an IM group is detected as dead (bot removed, group disbanded,
 * health-check unreachable, or repeated send failures) and for the manual
 * "delete this IM binding" UI button.
 */
export function deleteImGroupRecord(jid: string): void {
  const tx = db.transaction(() => {
    const conversationJid = channelConversationJid(jid);
    const replyAgents = db
      .prepare(
        'SELECT id, last_im_jid FROM agents WHERE last_im_jid IS NOT NULL',
      )
      .all() as Array<{ id: string; last_im_jid: string }>;
    const clearLastImJid = db.prepare(
      'UPDATE agents SET last_im_jid = NULL WHERE id = ?',
    );
    for (const agent of replyAgents) {
      if (channelConversationJid(agent.last_im_jid) === conversationJid) {
        clearLastImJid.run(agent.id);
      }
    }
    db.prepare('DELETE FROM channel_mounts WHERE channel_jid = ?').run(jid);
    db.prepare('DELETE FROM agent_channel_mounts WHERE channel_jid = ?').run(
      jid,
    );
    db.prepare('DELETE FROM registered_groups WHERE jid = ?').run(jid);
    db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(jid);
    db.prepare('DELETE FROM chats WHERE jid = ?').run(jid);
    db.prepare('DELETE FROM user_pinned_groups WHERE jid = ?').run(jid);
    db.prepare('DELETE FROM im_context_bindings WHERE source_jid = ?').run(jid);
    // Feishu thread agents (source_kind='feishu_thread') and other chat-scoped
    // agents reference this jid via agents.chat_jid — without this, deleting
    // an IM group leaves orphan agent rows visible in the agents list.
    db.prepare(
      `DELETE FROM workspace_runtime_sessions
       WHERE runtime_agent_id IN (SELECT id FROM agents WHERE chat_jid = ?)`,
    ).run(jid);
    db.prepare(
      `DELETE FROM sessions
       WHERE agent_id IN (SELECT id FROM agents WHERE chat_jid = ?)`,
    ).run(jid);
    db.prepare('DELETE FROM agents WHERE chat_jid = ?').run(jid);
    db.prepare(
      'UPDATE scheduled_tasks SET workspace_jid = NULL, workspace_folder = NULL WHERE workspace_jid = ?',
    ).run(jid);
  });
  tx();
}

export function deleteGroupData(
  jid: string,
  folder: string,
  options: {
    /**
     * Channel reroutes committed atomically with the workspace deletion.
     * Callers update their live routing cache only after this transaction
     * succeeds.
     */
    channelUpdates?:
      | Array<{ jid: string; group: RegisteredGroup }>
      | (() => Array<{ jid: string; group: RegisteredGroup }>);
  } = {},
): void {
  const tx = db.transaction(() => {
    const legacyMainJid = `web:${folder}`;
    const channelUpdates =
      typeof options.channelUpdates === 'function'
        ? options.channelUpdates()
        : (options.channelUpdates ?? []);
    for (const update of channelUpdates) {
      setRegisteredGroup(update.jid, update.group);
    }
    db.prepare(
      `UPDATE channel_accounts
       SET default_workspace_jid = (
             SELECT home.jid
             FROM registered_groups AS home
             WHERE home.created_by = channel_accounts.owner_user_id
               AND home.is_home = 1
               AND home.jid != ?
             ORDER BY home.added_at ASC
             LIMIT 1
           ),
           updated_at = ?
       WHERE default_workspace_jid = ? OR default_workspace_jid = ?`,
    ).run(jid, new Date().toISOString(), jid, legacyMainJid);
    db.prepare(
      `UPDATE registered_groups
       SET target_main_jid = NULL, binding_mode = 'single_context'
       WHERE target_main_jid = ? OR target_main_jid = ?`,
    ).run(jid, legacyMainJid);
    db.prepare(
      `UPDATE registered_groups
       SET target_agent_id = NULL, binding_mode = 'single_context'
       WHERE target_agent_id IN (
         SELECT id FROM agents WHERE group_folder = ? OR chat_jid = ?
       )`,
    ).run(folder, jid);
    db.prepare('DELETE FROM channel_mounts WHERE workspace_jid = ?').run(jid);
    db.prepare('DELETE FROM agent_channel_mounts WHERE workspace_jid = ?').run(
      jid,
    );
    db.prepare('DELETE FROM im_context_bindings WHERE workspace_jid = ?').run(
      jid,
    );
    // 1. 删除定时任务运行日志 + 定时任务
    db.prepare(
      'DELETE FROM task_runs WHERE task_id IN (SELECT id FROM scheduled_tasks WHERE group_folder = ?)',
    ).run(folder);
    db.prepare(
      'DELETE FROM task_run_logs WHERE task_id IN (SELECT id FROM scheduled_tasks WHERE group_folder = ?)',
    ).run(folder);
    db.prepare('DELETE FROM scheduled_tasks WHERE group_folder = ?').run(
      folder,
    );
    // 2. 删除 workspace -> AgentProfile 归属映射
    db.prepare(
      'DELETE FROM workspace_agent_profiles WHERE group_folder = ?',
    ).run(folder);
    // 3b. 删除 canonical workspace/session 镜像
    deleteWorkspaceMemoryData(jid);
    db.prepare('DELETE FROM workspaces WHERE jid = ?').run(jid);
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE group_folder = ?',
    ).run(folder);
    // 4. 删除注册信息
    db.prepare('DELETE FROM registered_groups WHERE jid = ?').run(jid);
    // 5. 删除会话与 workspace-owned agents
    db.prepare('DELETE FROM sessions WHERE group_folder = ?').run(folder);
    db.prepare('DELETE FROM agents WHERE group_folder = ? OR chat_jid = ?').run(
      folder,
      jid,
    );
    // 6. 删除聊天记录
    db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(jid);
    db.prepare('DELETE FROM messages WHERE chat_jid LIKE ?').run(
      `${jid}#agent:%`,
    );
    db.prepare('DELETE FROM chats WHERE jid = ?').run(jid);
    db.prepare('DELETE FROM chats WHERE jid LIKE ?').run(`${jid}#agent:%`);
    // 7. 删除 pin 记录
    db.prepare('DELETE FROM user_pinned_groups WHERE jid = ?').run(jid);
    // 8. 清除定时任务的工作区关联（任务本身不删，只断开绑定）
    db.prepare(
      'UPDATE scheduled_tasks SET workspace_jid = NULL, workspace_folder = NULL WHERE workspace_jid = ?',
    ).run(jid);
  });
  tx();
}

// --- User pinned groups ---

export function getUserPinnedGroups(userId: string): Record<string, string> {
  const rows = db
    .prepare('SELECT jid, pinned_at FROM user_pinned_groups WHERE user_id = ?')
    .all(userId) as Array<{ jid: string; pinned_at: string }>;
  const result: Record<string, string> = {};
  for (const row of rows) result[row.jid] = row.pinned_at;
  return result;
}

export function pinGroup(userId: string, jid: string): string {
  const pinned_at = new Date().toISOString();
  db.prepare(
    'INSERT OR REPLACE INTO user_pinned_groups (user_id, jid, pinned_at) VALUES (?, ?, ?)',
  ).run(userId, jid, pinned_at);
  return pinned_at;
}

export function unpinGroup(userId: string, jid: string): void {
  db.prepare(
    'DELETE FROM user_pinned_groups WHERE user_id = ? AND jid = ?',
  ).run(userId, jid);
}

// --- Web API accessors ---

/**
 * Get paginated messages for a chat, cursor-based pagination.
 * Returns messages in descending timestamp order (newest first).
 */
export function getMessagesPage(
  chatJid: string,
  before?: string,
  limit = 50,
  beforeSequence?: number,
): Array<NewMessage & { is_from_me: boolean }> {
  const stableSequence =
    typeof beforeSequence === 'number' &&
    Number.isSafeInteger(beforeSequence) &&
    beforeSequence >= 0
      ? beforeSequence
      : undefined;
  const sql =
    stableSequence !== undefined
      ? `
      SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
             m.is_from_me, m.attachments, m.token_usage, m.channel_context,
             m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
             m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
             m.delivery_updated_at, seq.sequence AS ingest_sequence
      FROM message_ingest_sequences seq
      JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
      WHERE m.chat_jid = ? AND seq.sequence < ?
      ORDER BY seq.sequence DESC
      LIMIT ?
    `
      : before
        ? `
      SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
             m.is_from_me, m.attachments, m.token_usage, m.channel_context,
             m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
             m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
             m.delivery_updated_at, seq.sequence AS ingest_sequence
      FROM message_ingest_sequences seq
      JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
      WHERE m.chat_jid = ? AND m.timestamp < ?
      ORDER BY m.timestamp DESC, seq.sequence DESC
      LIMIT ?
    `
        : `
      SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
             m.is_from_me, m.attachments, m.token_usage, m.channel_context,
             m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
             m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
             m.delivery_updated_at, seq.sequence AS ingest_sequence
      FROM message_ingest_sequences seq
      JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
      WHERE m.chat_jid = ?
      ORDER BY seq.sequence DESC
      LIMIT ?
    `;

  const params =
    stableSequence !== undefined
      ? [chatJid, stableSequence, limit]
      : before
        ? [chatJid, before, limit]
        : [chatJid, limit];
  const rows = db.prepare(sql).all(...params) as Array<
    NewMessage & { is_from_me: number }
  >;

  return rows.map((row) => normalizeMessageRow(row));
}

/** Exact persisted rows for one logical input turn, newest first. */
export function getMessagesForTurn(
  chatJid: string,
  turnId: string,
): Array<NewMessage & { is_from_me: boolean }> {
  const normalizedTurnId = turnId.trim();
  if (!normalizedTurnId) return [];
  const rows = db
    .prepare(
      `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid = ? AND m.turn_id = ?
       ORDER BY seq.sequence DESC`,
    )
    .all(chatJid, normalizedTurnId) as Array<
    NewMessage & { is_from_me: number }
  >;
  return rows.map((row) => normalizeMessageRow(row));
}

/**
 * Recent persisted messages that are safe to replay into a fresh model
 * session. Privacy migrations leave the Web transcript untouched and fence
 * only legacy mixed-history rows. Current cold-run messages are excluded in
 * SQL so a large pending batch cannot consume the entire recovery window.
 */
export function getConversationHistoryMessagesPage(
  chatJid: string,
  excludedMessageIds: ReadonlySet<string>,
  limit = 50,
): Array<NewMessage & { is_from_me: boolean }> {
  const excluded = [...excludedMessageIds].filter(Boolean);
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid = ? AND m.history_recovery_allowed = 1
         AND m.id NOT IN (SELECT value FROM json_each(?))
       ORDER BY seq.sequence DESC
       LIMIT ?`,
    )
    .all(chatJid, JSON.stringify(excluded), safeLimit) as Array<
    NewMessage & { is_from_me: number }
  >;
  return rows.map((row) => normalizeMessageRow(row));
}

/**
 * Get messages after a given timestamp (for polling new messages).
 * Returns in ASC order (oldest first).
 */
export function getMessagesAfter(
  chatJid: string,
  after = '',
  limit = 50,
  afterSequence?: number,
): Array<NewMessage & { is_from_me: boolean }> {
  const stableSequence =
    typeof afterSequence === 'number' &&
    Number.isSafeInteger(afterSequence) &&
    afterSequence >= 0
      ? afterSequence
      : undefined;
  const sql =
    stableSequence !== undefined
      ? `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid = ? AND seq.sequence > ?
       ORDER BY seq.sequence ASC
       LIMIT ?`
      : `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid = ? AND m.timestamp > ?
       ORDER BY m.timestamp ASC, seq.sequence ASC
       LIMIT ?`;
  const rows = db
    .prepare(sql)
    .all(chatJid, stableSequence ?? after, limit) as Array<
    NewMessage & { is_from_me: number }
  >;

  return rows.map((row) => normalizeMessageRow(row));
}

/**
 * 多 JID 分页查询（用于主容器合并 web:main + feishu:xxx 消息）。
 */
/**
 * Latest-message preview per chat. Callers previously shared one global
 * top-N window over all requested chats, which a single busy chat exhausts —
 * 13 of 18 production workspaces silently lost their sidebar preview.
 * Partitioning by chat fixes that, and previews deliberately skip the
 * attachments column: it is irrelevant for a preview yet dominated row bytes
 * in production (single rows up to 6.4MB of embedded attachment JSON).
 */
export function getLatestMessagePreviewPerChat(
  chatJids: string[],
): Map<string, { content: string; timestamp: string }> {
  const result = new Map<string, { content: string; timestamp: string }>();
  if (chatJids.length === 0) return result;
  const placeholders = chatJids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT chat_jid, content, timestamp FROM (
         SELECT chat_jid, content, timestamp,
                ROW_NUMBER() OVER (
                  PARTITION BY chat_jid ORDER BY timestamp DESC, id DESC
                ) AS rn
         FROM messages
         WHERE chat_jid IN (${placeholders})
       ) WHERE rn = 1`,
    )
    .all(...chatJids) as Array<{
    chat_jid: string;
    content: unknown;
    timestamp: string;
  }>;
  for (const row of rows) {
    result.set(row.chat_jid, {
      content: toUtf8String(row.content),
      timestamp: row.timestamp,
    });
  }
  return result;
}

export function getMessagesPageMulti(
  chatJids: string[],
  before?: string,
  limit = 50,
  beforeSequence?: number,
): Array<NewMessage & { is_from_me: boolean }> {
  if (chatJids.length === 0) return [];
  if (chatJids.length === 1)
    return getMessagesPage(chatJids[0], before, limit, beforeSequence);

  const placeholders = chatJids.map(() => '?').join(',');
  const stableSequence =
    typeof beforeSequence === 'number' &&
    Number.isSafeInteger(beforeSequence) &&
    beforeSequence >= 0
      ? beforeSequence
      : undefined;
  const sql =
    stableSequence !== undefined
      ? `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid IN (${placeholders}) AND seq.sequence < ?
       ORDER BY seq.sequence DESC
       LIMIT ?`
      : before
        ? `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
                m.is_from_me, m.attachments, m.token_usage, m.channel_context,
                m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
                m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
                m.delivery_updated_at, seq.sequence AS ingest_sequence
         FROM message_ingest_sequences seq
         JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
         WHERE m.chat_jid IN (${placeholders}) AND m.timestamp < ?
         ORDER BY m.timestamp DESC, seq.sequence DESC
         LIMIT ?`
        : `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid IN (${placeholders})
       ORDER BY seq.sequence DESC
       LIMIT ?`;

  const params =
    stableSequence !== undefined
      ? [...chatJids, stableSequence, limit]
      : before
        ? [...chatJids, before, limit]
        : [...chatJids, limit];
  const rows = db.prepare(sql).all(...params) as Array<
    NewMessage & { is_from_me: number }
  >;

  return rows.map((row) => normalizeMessageRow(row));
}

/**
 * 多 JID 增量查询（用于主容器轮询合并消息）。
 */
export function getMessagesAfterMulti(
  chatJids: string[],
  after = '',
  limit = 50,
  afterSequence?: number,
): Array<NewMessage & { is_from_me: boolean }> {
  if (chatJids.length === 0) return [];
  if (chatJids.length === 1)
    return getMessagesAfter(chatJids[0], after, limit, afterSequence);

  const placeholders = chatJids.map(() => '?').join(',');
  const stableSequence =
    typeof afterSequence === 'number' &&
    Number.isSafeInteger(afterSequence) &&
    afterSequence >= 0
      ? afterSequence
      : undefined;
  const sql =
    stableSequence !== undefined
      ? `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid IN (${placeholders}) AND seq.sequence > ?
       ORDER BY seq.sequence ASC
       LIMIT ?`
      : `SELECT m.id, m.chat_jid, m.source_jid, m.sender, m.sender_name, m.content, m.timestamp,
              m.is_from_me, m.attachments, m.token_usage, m.channel_context,
              m.turn_id, m.session_id, m.sdk_message_uuid, m.source_kind, m.finalization_reason,
              m.delivery_mode, m.delivery_status, m.delivery_run_id, m.delivery_priority,
              m.delivery_updated_at, seq.sequence AS ingest_sequence
       FROM message_ingest_sequences seq
       JOIN messages m ON m.chat_jid = seq.chat_jid AND m.id = seq.message_id
       WHERE m.chat_jid IN (${placeholders}) AND m.timestamp > ?
       ORDER BY m.timestamp ASC, seq.sequence ASC
       LIMIT ?`;
  const rows = db
    .prepare(sql)
    .all(...chatJids, stableSequence ?? after, limit) as Array<
    NewMessage & { is_from_me: number }
  >;

  return rows.map((row) => normalizeMessageRow(row));
}

/**
 * Get task run logs for a specific task, ordered by most recent first.
 */
export function getTaskRunLogs(taskId: string, limit = 20): TaskRunLog[] {
  return db
    .prepare(
      `
    SELECT id, task_id, run_at, duration_ms, status, result, error
    FROM task_run_logs
    WHERE task_id = ?
    ORDER BY run_at DESC
    LIMIT ?
  `,
    )
    .all(taskId, limit) as TaskRunLog[];
}

/**
 * Get all registered groups owned by a specific user.
 */
export function getGroupsByOwner(
  userId: string,
): Array<RegisteredGroup & { jid: string }> {
  const rows = db
    .prepare('SELECT * FROM registered_groups WHERE created_by = ?')
    .all(userId) as RegisteredGroupRow[];

  return rows.map(parseGroupRow);
}

// ===================== Auth CRUD =====================

function parseUserRole(value: unknown): UserRole {
  return value === 'admin' ? 'admin' : 'member';
}

function parseUserStatus(value: unknown): UserStatus {
  if (value === 'deleted') return 'deleted';
  if (value === 'disabled') return 'disabled';
  return 'active';
}

function parsePermissionsFromDb(raw: unknown, role: UserRole): Permission[] {
  if (typeof raw === 'string') {
    try {
      const parsed = normalizePermissions(JSON.parse(raw));
      if (parsed.length > 0) return parsed;
    } catch {
      // ignore and fall back to role defaults
    }
  }
  return getDefaultPermissions(role);
}

function parseJsonDetails(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mapUserRow(row: Record<string, unknown>): User {
  const role = parseUserRole(row.role);
  const status = parseUserStatus(row.status);
  return {
    id: String(row.id),
    username: String(row.username),
    password_hash: String(row.password_hash),
    display_name: String(row.display_name ?? ''),
    role,
    status,
    permissions: parsePermissionsFromDb(row.permissions, role),
    must_change_password: !!row.must_change_password,
    disable_reason:
      typeof row.disable_reason === 'string' ? row.disable_reason : null,
    notes: typeof row.notes === 'string' ? row.notes : null,
    avatar_emoji:
      typeof row.avatar_emoji === 'string' ? row.avatar_emoji : null,
    avatar_color:
      typeof row.avatar_color === 'string' ? row.avatar_color : null,
    avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url : null,
    ai_name: typeof row.ai_name === 'string' ? row.ai_name : null,
    ai_avatar_emoji:
      typeof row.ai_avatar_emoji === 'string' ? row.ai_avatar_emoji : null,
    ai_avatar_color:
      typeof row.ai_avatar_color === 'string' ? row.ai_avatar_color : null,
    ai_avatar_url:
      typeof row.ai_avatar_url === 'string' ? row.ai_avatar_url : null,
    default_require_mention: !!row.default_require_mention,
    confirm_mode: Number(row.confirm_mode ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    last_login_at:
      typeof row.last_login_at === 'string' ? row.last_login_at : null,
    deleted_at: typeof row.deleted_at === 'string' ? row.deleted_at : null,
    org_id: typeof row.org_id === 'string' ? row.org_id : null,
    org_role: typeof row.org_role === 'string' ? row.org_role : null,
    capabilities: typeof row.capabilities === 'string' ? row.capabilities : null,
    data_scope: row.data_scope === 'all' ? 'all' : 'self',
  };
}

function toUserPublic(user: User, lastActiveAt: string | null): UserPublic {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    role: user.role,
    status: user.status,
    permissions: user.permissions,
    must_change_password: user.must_change_password,
    disable_reason: user.disable_reason,
    notes: user.notes,
    avatar_emoji: user.avatar_emoji,
    avatar_color: user.avatar_color,
    avatar_url: user.avatar_url,
    ai_name: user.ai_name,
    ai_avatar_emoji: user.ai_avatar_emoji,
    ai_avatar_color: user.ai_avatar_color,
    ai_avatar_url: user.ai_avatar_url,
    default_require_mention: user.default_require_mention,
    confirm_mode: user.confirm_mode,
    org_id: user.org_id,
    org_role: user.org_role,
    capabilities: (() => {
      // 【权限双模式】full 模式组织/管理角色/无组织个人 → 全 4 位；
      // caps 模式按勾选（空 = 仅业务）。与 capabilities.js effectiveCaps 同口径。
      try {
        const isAdmin = user.role === 'admin';
        const isOrgManager =
          user.org_role === 'org_owner' || user.org_role === 'org_manager';
        if (isAdmin || isOrgManager || getOrgPermissionMode(user.org_id) === 'full')
          return ['trade', 'purchase', 'production', 'finance'];
      } catch { /* 解析失败按勾选呈现 */ }      if (!user.capabilities) return ['trade'];
      try {
        const parsed = JSON.parse(user.capabilities);
        return Array.isArray(parsed) ? parsed.map(String) : ['trade'];
      } catch {
        return ['trade'];
      }
    })(),
    data_scope: user.role === 'admin' ? 'all' : (user.data_scope ?? 'self'),
    created_at: user.created_at,
    last_login_at: user.last_login_at,
    last_active_at: lastActiveAt,
    deleted_at: user.deleted_at,
  };
}

// --- Users ---

export interface CreateUserInput {
  id: string;
  username: string;
  password_hash: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
  created_at: string;
  updated_at: string;
  permissions?: Permission[];
  must_change_password?: boolean;
  disable_reason?: string | null;
  notes?: string | null;
  last_login_at?: string | null;
  deleted_at?: string | null;
}

function initializeBillingForUser(
  userId: string,
  role: UserRole,
  createdAt: string,
): void {
  const now = createdAt || new Date().toISOString();
  db.prepare(
    'INSERT OR IGNORE INTO user_balances (user_id, balance_usd, total_deposited_usd, total_consumed_usd, updated_at) VALUES (?, 0, 0, 0, ?)',
  ).run(userId, now);

  if (role === 'admin') return;

  const defaultPlan = getDefaultBillingPlan();
  if (!defaultPlan) return;

  const activeSubscription = db
    .prepare(
      "SELECT id FROM user_subscriptions WHERE user_id = ? AND status = 'active'",
    )
    .get(userId) as { id: string } | undefined;
  if (activeSubscription) return;

  const subId = `sub_${userId}_${Date.now()}`;
  db.prepare(
    `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, created_at)
     VALUES (?, ?, ?, 'active', ?, ?)`,
  ).run(subId, userId, defaultPlan.id, now, now);
  db.prepare('UPDATE users SET subscription_plan_id = ? WHERE id = ?').run(
    defaultPlan.id,
    userId,
  );

  const hasOpening = db
    .prepare(
      "SELECT 1 FROM balance_transactions WHERE user_id = ? AND source = 'migration_opening' LIMIT 1",
    )
    .get(userId);
  if (!hasOpening) {
    db.prepare(
      `INSERT INTO balance_transactions (
        user_id, type, amount_usd, balance_after, description, reference_type,
        reference_id, actor_id, source, operator_type, notes, idempotency_key, created_at
      ) VALUES (?, 'adjustment', 0, 0, ?, NULL, NULL, NULL, 'migration_opening', 'system', ?, NULL, ?)`,
    ).run(
      userId,
      '用户钱包初始化',
      '新用户默认余额为 0，需管理员充值或兑换后方可消费',
      now,
    );
  }
}

export function createUser(user: CreateUserInput): void {
  const permissions = normalizePermissions(
    user.permissions ?? getDefaultPermissions(user.role),
  );
  db.prepare(
    `INSERT INTO users (
      id, username, password_hash, display_name, role, status, permissions, must_change_password,
      disable_reason, notes, created_at, updated_at, last_login_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    user.id,
    user.username,
    user.password_hash,
    user.display_name,
    user.role,
    user.status,
    JSON.stringify(permissions),
    user.must_change_password ? 1 : 0,
    user.disable_reason ?? null,
    user.notes ?? null,
    user.created_at,
    user.updated_at,
    user.last_login_at ?? null,
    user.deleted_at ?? null,
  );
  initializeBillingForUser(user.id, user.role, user.created_at);
  getOrCreateDefaultAgentProfile(user.id);
}

export type CreateInitialAdminResult =
  | { ok: true }
  | { ok: false; reason: 'already_initialized' | 'username_taken' };

export function createInitialAdminUser(
  user: CreateUserInput,
): CreateInitialAdminResult {
  const tx = db.transaction(
    (input: CreateUserInput): CreateInitialAdminResult => {
      const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as {
        count: number;
      };
      if (row.count > 0) return { ok: false, reason: 'already_initialized' };
      createUser(input);
      return { ok: true };
    },
  );

  try {
    return tx(user);
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes('UNIQUE constraint failed: users.username')
    ) {
      return { ok: false, reason: 'username_taken' };
    }
    throw err;
  }
}

export function getUserById(id: string): User | undefined {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapUserRow(row) : undefined;
}

export function getUserByUsername(username: string): User | undefined {
  const row = db
    .prepare('SELECT * FROM users WHERE username = ?')
    .get(username) as Record<string, unknown> | undefined;
  return row ? mapUserRow(row) : undefined;
}

export interface ListUsersOptions {
  query?: string;
  role?: UserRole | 'all';
  status?: UserStatus | 'all';
  page?: number;
  pageSize?: number;
}

export interface ListUsersResult {
  users: UserPublic[];
  total: number;
  page: number;
  pageSize: number;
}

export function listUsers(options: ListUsersOptions = {}): ListUsersResult {
  const role = options.role && options.role !== 'all' ? options.role : null;
  const status =
    options.status && options.status !== 'all' ? options.status : null;
  const query = options.query?.trim() || '';
  const page = Math.max(1, Math.floor(options.page || 1));
  const pageSize = Math.min(
    200,
    Math.max(1, Math.floor(options.pageSize || 50)),
  );
  const offset = (page - 1) * pageSize;

  const whereParts: string[] = [];
  const params: unknown[] = [];
  if (role) {
    whereParts.push('u.role = ?');
    params.push(role);
  }
  if (status) {
    whereParts.push('u.status = ?');
    params.push(status);
  } else {
    whereParts.push("u.status != 'deleted'");
  }
  if (query) {
    whereParts.push(
      "(u.username LIKE ? OR u.display_name LIKE ? OR COALESCE(u.notes, '') LIKE ?)",
    );
    const like = `%${query}%`;
    params.push(like, like, like);
  }

  const whereClause =
    whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const totalRow = db
    .prepare(`SELECT COUNT(*) as count FROM users u ${whereClause}`)
    .get(...params) as { count: number };

  const rows = db
    .prepare(
      `
      SELECT u.*, MAX(s.last_active_at) AS last_active_at,
             o.id AS org_id_joined, o.name AS org_name,
             o.plan AS org_plan, o.valid_to AS org_valid_to
      FROM users u
      LEFT JOIN user_sessions s ON s.user_id = u.id
      LEFT JOIN client_orgs o ON o.id = u.org_id
      ${whereClause}
      GROUP BY u.id
      ORDER BY
        CASE u.status
          WHEN 'active' THEN 0
          WHEN 'disabled' THEN 1
          ELSE 2
        END,
        u.created_at DESC
      LIMIT ? OFFSET ?
      `,
    )
    .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

  return {
    users: rows.map((row) => {
      const user = mapUserRow(row);
      const lastActiveAt =
        typeof row.last_active_at === 'string' ? row.last_active_at : null;
      return {
        ...toUserPublic(user, lastActiveAt),
        org_id: typeof row.org_id_joined === 'string' ? row.org_id_joined : null,
        org_name: typeof row.org_name === 'string' ? row.org_name : null,
        org_plan:
          typeof row.org_plan === 'string' ? (row.org_plan as OrgPlan) : null,
        org_valid_to:
          typeof row.org_valid_to === 'string' ? row.org_valid_to : null,
      };
    }),
    total: totalRow.count,
    page,
    pageSize,
  };
}

export function getAllUsers(): UserPublic[] {
  return listUsers({ role: 'all', status: 'all', page: 1, pageSize: 1000 })
    .users;
}

export function getUserCount(includeDeleted = false): number {
  const row = includeDeleted
    ? (db.prepare('SELECT COUNT(*) as count FROM users').get() as {
        count: number;
      })
    : (db
        .prepare('SELECT COUNT(*) as count FROM users WHERE status != ?')
        .get('deleted') as { count: number });
  return row.count;
}

export function getActiveAdminCount(): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) as count
       FROM users
       WHERE role = 'admin' AND status = 'active'`,
    )
    .get() as { count: number };
  return row.count;
}

export type UserFieldUpdates = Partial<
  Pick<
    User,
    | 'username'
    | 'display_name'
    | 'role'
    | 'status'
    | 'password_hash'
    | 'last_login_at'
    | 'permissions'
    | 'must_change_password'
    | 'disable_reason'
    | 'notes'
    | 'avatar_emoji'
    | 'avatar_color'
    | 'avatar_url'
    | 'ai_name'
    | 'ai_avatar_emoji'
    | 'ai_avatar_color'
    | 'ai_avatar_url'
    | 'default_require_mention'
    | 'deleted_at'
  >
>;

export function updateUserFields(id: string, updates: UserFieldUpdates): void {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.username !== undefined) {
    fields.push('username = ?');
    values.push(updates.username);
  }
  if (updates.display_name !== undefined) {
    fields.push('display_name = ?');
    values.push(updates.display_name);
  }
  if (updates.role !== undefined) {
    fields.push('role = ?');
    values.push(updates.role);
  }
  if (updates.status !== undefined) {
    fields.push('status = ?');
    values.push(updates.status);
  }
  if (updates.password_hash !== undefined) {
    fields.push('password_hash = ?');
    values.push(updates.password_hash);
  }
  if (updates.last_login_at !== undefined) {
    fields.push('last_login_at = ?');
    values.push(updates.last_login_at);
  }
  if (updates.permissions !== undefined) {
    fields.push('permissions = ?');
    values.push(JSON.stringify(normalizePermissions(updates.permissions)));
  }
  if (updates.must_change_password !== undefined) {
    fields.push('must_change_password = ?');
    values.push(updates.must_change_password ? 1 : 0);
  }
  if (updates.disable_reason !== undefined) {
    fields.push('disable_reason = ?');
    values.push(updates.disable_reason);
  }
  if (updates.notes !== undefined) {
    fields.push('notes = ?');
    values.push(updates.notes);
  }
  if (updates.avatar_emoji !== undefined) {
    fields.push('avatar_emoji = ?');
    values.push(updates.avatar_emoji);
  }
  if (updates.avatar_color !== undefined) {
    fields.push('avatar_color = ?');
    values.push(updates.avatar_color);
  }
  if (updates.avatar_url !== undefined) {
    fields.push('avatar_url = ?');
    values.push(updates.avatar_url);
  }
  if (updates.ai_name !== undefined) {
    fields.push('ai_name = ?');
    values.push(updates.ai_name);
  }
  if (updates.ai_avatar_emoji !== undefined) {
    fields.push('ai_avatar_emoji = ?');
    values.push(updates.ai_avatar_emoji);
  }
  if (updates.ai_avatar_color !== undefined) {
    fields.push('ai_avatar_color = ?');
    values.push(updates.ai_avatar_color);
  }
  if (updates.ai_avatar_url !== undefined) {
    fields.push('ai_avatar_url = ?');
    values.push(updates.ai_avatar_url);
  }
  if (updates.default_require_mention !== undefined) {
    fields.push('default_require_mention = ?');
    values.push(updates.default_require_mention ? 1 : 0);
  }
  if (updates.deleted_at !== undefined) {
    fields.push('deleted_at = ?');
    values.push(updates.deleted_at);
  }

  if (fields.length === 0) return;

  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);

  db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(
    ...values,
  );
}

/**
 * Promote/reactivate a user and enforce the admin host-only runtime projection
 * in one SQLite transaction. The caller still owns runner quiescing and the
 * system-settings policy check.
 */
/**
 * 写入账号级确认模式偏好（0=严格确认 1=按需确认 2=完全放开）。
 *
 * 账号偏好是新的唯一入口；为了不让运行时判定逻辑分叉，这里顺手把该用户名下
 * **所有设备**的 confirm_mode 一起写成同一个值——执行链路仍按设备取（见
 * routes/groups.ts 的 local-task 组装），只是两边永远一致。
 *
 * 名下没有设备时只落账号偏好，等绑定设备后由绑定流程/下次修改同步（绑定处暂不强制写）。
 */
export function setUserConfirmMode(userId: string, mode: number): void {
  const now = new Date().toISOString();
  const tx = db.transaction((uid: string, m: number) => {
    db.prepare(
      'UPDATE users SET confirm_mode = ?, updated_at = ? WHERE id = ?',
    ).run(m, now, uid);
    db.prepare(
      'UPDATE devices SET confirm_mode = ?, updated_at = ? WHERE owner_user_id = ?',
    ).run(m, now, uid);
  });
  tx(userId, mode);
}

export function updateUserFieldsAndForceRuntimesToHost(
  id: string,
  updates: UserFieldUpdates,
): AdminHostOnlyMigrationResult {
  return db
    .transaction(() => {
      updateUserFields(id, updates);
      const folderQuery =
        'SELECT DISTINCT folder FROM registered_groups WHERE created_by = ?';
      const migration = forceRuntimesToHostForFolderQuery(folderQuery, [id]);
      db.prepare(
        `DELETE FROM sessions WHERE group_folder IN (${folderQuery})`,
      ).run(id);
      db.prepare(
        `DELETE FROM workspace_runtime_sessions
         WHERE group_folder IN (${folderQuery})`,
      ).run(id);
      return migration;
    })
    .immediate();
}

export function deleteUser(id: string): void {
  const now = new Date().toISOString();
  const tx = db.transaction((userId: string) => {
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
    db.prepare(
      `UPDATE users
       SET status = 'deleted', deleted_at = ?, disable_reason = COALESCE(disable_reason, 'deleted_by_admin'), updated_at = ?
       WHERE id = ?`,
    ).run(now, now, userId);
  });
  tx(id);
}

export function restoreUser(id: string): void {
  db.prepare(
    `UPDATE users
     SET status = 'disabled', deleted_at = NULL, disable_reason = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(new Date().toISOString(), id);
}

// --- User Sessions ---

export function createUserSession(session: UserSession): void {
  db.prepare(
    `INSERT INTO user_sessions (id, user_id, ip_address, user_agent, created_at, expires_at, last_active_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    session.id,
    session.user_id,
    session.ip_address,
    session.user_agent,
    session.created_at,
    session.expires_at,
    session.last_active_at,
  );
}

export function getSessionWithUser(
  sessionId: string,
): UserSessionWithUser | undefined {
  const row = stmts().getSessionWithUser.get(sessionId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return undefined;
  const role = parseUserRole(row.role);
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    ip_address: typeof row.ip_address === 'string' ? row.ip_address : null,
    user_agent: typeof row.user_agent === 'string' ? row.user_agent : null,
    created_at: String(row.created_at),
    expires_at: String(row.expires_at),
    last_active_at: String(row.last_active_at),
    username: String(row.username),
    role,
    status: parseUserStatus(row.status),
    display_name: String(row.display_name ?? ''),
    permissions: parsePermissionsFromDb(row.permissions, role),
    must_change_password: !!row.must_change_password,
    data_scope: row.data_scope === 'all' ? 'all' : 'self',
  };
}

export function getUserSessions(userId: string): UserSession[] {
  return db
    .prepare(
      `SELECT * FROM user_sessions WHERE user_id = ? ORDER BY last_active_at DESC`,
    )
    .all(userId) as UserSession[];
}

export function deleteUserSession(sessionId: string): void {
  stmts().deleteSession.run(sessionId);
}

export function deleteUserSessionsByUserId(userId: string): void {
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
}

export function updateSessionLastActive(sessionId: string): void {
  stmts().updateSessionLastActive.run(new Date().toISOString(), sessionId);
}

export function getExpiredSessionIds(): string[] {
  const now = new Date().toISOString();
  return (stmts().getExpiredSessionIds.all(now) as { id: string }[]).map(
    (r) => r.id,
  );
}

export function deleteExpiredSessions(): number {
  const now = new Date().toISOString();
  const result = db
    .prepare('DELETE FROM user_sessions WHERE expires_at < ?')
    .run(now);
  return result.changes;
}

// --- Invite Codes ---

export function createInviteCode(invite: InviteCode): void {
  const permissions = normalizePermissions(invite.permissions);
  db.prepare(
    `INSERT INTO invite_codes (code, created_by, role, permission_template, permissions, max_uses, used_count, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    invite.code,
    invite.created_by,
    invite.role,
    invite.permission_template ?? null,
    JSON.stringify(permissions),
    invite.max_uses,
    invite.used_count,
    invite.expires_at,
    invite.created_at,
  );
}

export function getInviteCode(code: string): InviteCode | undefined {
  const row = db
    .prepare('SELECT * FROM invite_codes WHERE code = ?')
    .get(code) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const role = parseUserRole(row.role);
  return {
    code: String(row.code),
    created_by: String(row.created_by),
    role,
    permission_template:
      typeof row.permission_template === 'string'
        ? (row.permission_template as PermissionTemplateKey)
        : null,
    permissions: parsePermissionsFromDb(row.permissions, role),
    max_uses: Number(row.max_uses),
    used_count: Number(row.used_count),
    expires_at: typeof row.expires_at === 'string' ? row.expires_at : null,
    created_at: String(row.created_at),
  };
}

export type RegisterUserWithInviteResult =
  | { ok: true; role: UserRole; permissions: Permission[] }
  | {
      ok: false;
      reason:
        | 'invalid_or_expired_invite'
        | 'invite_exhausted'
        | 'username_taken'
        | 'org_seat_full';
    };

/** 席位原子校验（注册事务内第二道防线，防并发超卖）。 */
function checkAndCountOrgSeat(orgId: string): { ok: boolean; used: number } {
  const orgRow = db
    .prepare('SELECT plan, extra_seats FROM client_orgs WHERE id = ?')
    .get(orgId) as { plan: string; extra_seats: number } | undefined;
  if (!orgRow) return { ok: false, used: 0 };
  const baseSeats =
    orgRow.plan === 'upgrade' ? 3 : orgRow.plan === 'flagship' ? 5 : 1;
  const limit = baseSeats + Number(orgRow.extra_seats || 0);
  const used = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND status = 'active'",
      )
      .get(orgId) as { n: number }
  ).n;
  return { ok: used < limit, used };
}

export function registerUserWithInvite(input: {
  id: string;
  username: string;
  password_hash: string;
  display_name: string;
  invite_code: string;
  created_at: string;
  updated_at: string;
}): RegisterUserWithInviteResult {
  const tx = db.transaction(
    (params: typeof input): RegisterUserWithInviteResult => {
      const inviteRow = db
        .prepare(
          `SELECT code, role, permissions, max_uses, expires_at, org_id, org_kind
         FROM invite_codes
         WHERE code = ?`,
        )
        .get(params.invite_code) as Record<string, unknown> | undefined;

      if (!inviteRow) return { ok: false, reason: 'invalid_or_expired_invite' };
      const inviteRole = parseUserRole(inviteRow.role);
      const invitePermissions = parsePermissionsFromDb(
        inviteRow.permissions,
        inviteRole,
      );
      const inviteExpiresAt =
        typeof inviteRow.expires_at === 'string' ? inviteRow.expires_at : null;

      if (inviteExpiresAt) {
        const expiresAt = Date.parse(inviteExpiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
          return { ok: false, reason: 'invalid_or_expired_invite' };
        }
      }

      const existing = db
        .prepare('SELECT id FROM users WHERE username = ?')
        .get(params.username) as { id: string } | undefined;
      if (existing) return { ok: false, reason: 'username_taken' };

      // 多席位：org 邀请在注册事务内原子复核席位（两道校验的第二道）
      const inviteOrgId =
        typeof inviteRow.org_id === 'string' && inviteRow.org_id
          ? inviteRow.org_id
          : null;
      const inviteOrgKind =
        inviteRow.org_kind === 'free_trial' ? 'free_trial' : null;
      if (inviteOrgId) {
        const seat = checkAndCountOrgSeat(inviteOrgId);
        if (!seat.ok) return { ok: false, reason: 'org_seat_full' };
      }

      const inviteUsage = db
        .prepare(
          `UPDATE invite_codes
         SET used_count = used_count + 1
         WHERE code = ?
           AND (max_uses = 0 OR used_count < max_uses)`,
        )
        .run(params.invite_code);
      if (inviteUsage.changes === 0) {
        return { ok: false, reason: 'invite_exhausted' };
      }

      const permissions = normalizePermissions(invitePermissions);
      // 多席位归属：org 邀请 → 入组织 member；free_trial → 建单人 free 组织 owner
      let userOrgId: string | null = null;
      let userOrgRole: string | null = null;
      if (inviteOrgId) {
        userOrgId = inviteOrgId;
        userOrgRole = 'member';
      } else if (inviteOrgKind === 'free_trial') {
        const nowIso = params.created_at;
        const orgId = `org_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        db.prepare(
          `INSERT INTO client_orgs (
            id, name, owner_user_id, plan, extra_seats, valid_from, valid_to,
            status, status_changed_at, crm_sharing_enabled, created_at, updated_at
          ) VALUES (?, ?, ?, 'free', 0, NULL, NULL, 'active', NULL, 1, ?, ?)`,
        ).run(orgId, params.display_name || params.username, params.id, nowIso, nowIso);
        userOrgId = orgId;
        userOrgRole = 'org_owner';
      }
      db.prepare(
        `INSERT INTO users (
        id, username, password_hash, display_name, role, status, permissions, must_change_password,
        disable_reason, notes, created_at, updated_at, last_login_at, deleted_at, org_id, org_role
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        params.id,
        params.username,
        params.password_hash,
        params.display_name,
        inviteRole,
        'active',
        JSON.stringify(permissions),
        0,
        null,
        null,
        params.created_at,
        params.updated_at,
        null,
        null,
        userOrgId,
        userOrgRole,
      );
      initializeBillingForUser(params.id, inviteRole, params.created_at);
      getOrCreateDefaultAgentProfile(params.id);

      return { ok: true, role: inviteRole, permissions };
    },
  );

  try {
    return tx(input);
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes('UNIQUE constraint failed: users.username')
    ) {
      return { ok: false, reason: 'username_taken' };
    }
    throw err;
  }
}

export type RegisterUserWithoutInviteResult =
  | { ok: true; role: UserRole; permissions: Permission[] }
  | { ok: false; reason: 'username_taken' };

export function registerUserWithoutInvite(input: {
  id: string;
  username: string;
  password_hash: string;
  display_name: string;
  created_at: string;
  updated_at: string;
}): RegisterUserWithoutInviteResult {
  const role: UserRole = 'member';
  const permissions: Permission[] = [];

  try {
    db.prepare(
      `INSERT INTO users (
        id, username, password_hash, display_name, role, status, permissions, must_change_password,
        disable_reason, notes, created_at, updated_at, last_login_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id,
      input.username,
      input.password_hash,
      input.display_name,
      role,
      'active',
      JSON.stringify(permissions),
      0,
      null,
      null,
      input.created_at,
      input.updated_at,
      null,
      null,
    );
    initializeBillingForUser(input.id, role, input.created_at);
    getOrCreateDefaultAgentProfile(input.id);
    return { ok: true, role, permissions };
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes('UNIQUE constraint failed: users.username')
    ) {
      return { ok: false, reason: 'username_taken' };
    }
    throw err;
  }
}

export function getAllInviteCodes(): InviteCodeWithCreator[] {
  const rows = db
    .prepare(
      `SELECT i.*, u.username as creator_username
       FROM invite_codes i
       JOIN users u ON i.created_by = u.id
       ORDER BY i.created_at DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const role = parseUserRole(row.role);
    return {
      code: String(row.code),
      created_by: String(row.created_by),
      creator_username: String(row.creator_username),
      role,
      permission_template:
        typeof row.permission_template === 'string'
          ? (row.permission_template as PermissionTemplateKey)
          : null,
      permissions: parsePermissionsFromDb(row.permissions, role),
      max_uses: Number(row.max_uses),
      used_count: Number(row.used_count),
      expires_at: typeof row.expires_at === 'string' ? row.expires_at : null,
      created_at: String(row.created_at),
    };
  });
}

export function deleteInviteCode(code: string): void {
  db.prepare('DELETE FROM invite_codes WHERE code = ?').run(code);
}

// --- Auth Audit Log ---

export function logAuthEvent(event: {
  event_type: AuthEventType;
  username: string;
  actor_username?: string | null;
  ip_address?: string | null;
  user_agent?: string | null;
  details?: Record<string, unknown> | null;
}): void {
  db.prepare(
    `INSERT INTO auth_audit_log (event_type, username, actor_username, ip_address, user_agent, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.event_type,
    event.username,
    event.actor_username ?? null,
    event.ip_address ?? null,
    event.user_agent ?? null,
    event.details ? JSON.stringify(event.details) : null,
    new Date().toISOString(),
  );
}

export interface AuthAuditLogQuery {
  limit?: number;
  offset?: number;
  event_type?: AuthEventType | 'all';
  username?: string;
  actor_username?: string;
  from?: string;
  to?: string;
}

export interface AuthAuditLogPage {
  logs: AuthAuditLog[];
  total: number;
  limit: number;
  offset: number;
}

export function queryAuthAuditLogs(
  query: AuthAuditLogQuery = {},
): AuthAuditLogPage {
  const limit = Math.min(500, Math.max(1, Math.floor(query.limit || 100)));
  const offset = Math.max(0, Math.floor(query.offset || 0));

  const whereParts: string[] = [];
  const params: unknown[] = [];
  if (query.event_type && query.event_type !== 'all') {
    whereParts.push('event_type = ?');
    params.push(query.event_type);
  }
  if (query.username?.trim()) {
    whereParts.push('username LIKE ?');
    params.push(`%${query.username.trim()}%`);
  }
  if (query.actor_username?.trim()) {
    whereParts.push('actor_username LIKE ?');
    params.push(`%${query.actor_username.trim()}%`);
  }
  if (query.from) {
    whereParts.push('created_at >= ?');
    params.push(query.from);
  }
  if (query.to) {
    whereParts.push('created_at <= ?');
    params.push(query.to);
  }
  const whereClause =
    whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const total = (
    db
      .prepare(`SELECT COUNT(*) as count FROM auth_audit_log ${whereClause}`)
      .get(...params) as {
      count: number;
    }
  ).count;

  const rows = db
    .prepare(
      `SELECT * FROM auth_audit_log ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Array<Record<string, unknown>>;

  const logs = rows.map((row) => ({
    id: Number(row.id),
    event_type: row.event_type as AuthEventType,
    username: String(row.username),
    actor_username:
      typeof row.actor_username === 'string' ? row.actor_username : null,
    ip_address: typeof row.ip_address === 'string' ? row.ip_address : null,
    user_agent: typeof row.user_agent === 'string' ? row.user_agent : null,
    details: parseJsonDetails(row.details),
    created_at: String(row.created_at),
  }));

  return { logs, total, limit, offset };
}

// ===================== Sub-Agent CRUD =====================

export function createAgent(agent: SubAgent): void {
  db.prepare(
    `INSERT INTO agents (id, group_folder, chat_jid, name, prompt, status, kind, created_by, created_at, completed_at, result_summary, spawned_from_jid, source_kind, thread_id, root_message_id, title_source, last_active_at, last_im_jid)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    agent.id,
    agent.group_folder,
    agent.chat_jid,
    agent.name,
    agent.prompt,
    agent.status,
    agent.kind || 'task',
    agent.created_by ?? null,
    agent.created_at,
    agent.completed_at ?? null,
    agent.result_summary ?? null,
    agent.spawned_from_jid ?? null,
    agent.source_kind ?? null,
    agent.thread_id ?? null,
    agent.root_message_id ?? null,
    agent.title_source ?? null,
    agent.last_active_at ?? null,
    agent.last_im_jid ?? null,
  );
}

export function getAgent(id: string): SubAgent | undefined {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return undefined;
  return mapAgentRow(row);
}

export function listAgentsByJid(chatJid: string): SubAgent[] {
  const rows = db
    .prepare('SELECT * FROM agents WHERE chat_jid = ? ORDER BY created_at DESC')
    .all(chatJid) as Array<Record<string, unknown>>;
  return rows.map(mapAgentRow);
}

/**
 * Rooms attached to a conversation = its spawn records (docs/113).
 * A spawn links back to its parent conversation two ways:
 *   chat_jid          = homeChatJid (web:xxx), for web-originated spawns
 *   spawned_from_jid  = the exact jid results are injected back into
 * Matching both covers web + IM origins, and historical spawns whose
 * source_kind is null (no dedicated room-creation entry yet).
 */
export function listRoomsByConversation(chatJid: string): SubAgent[] {
  const rows = db
    .prepare(
      `SELECT * FROM agents
       WHERE kind = 'spawn'
         AND (chat_jid = ? OR spawned_from_jid = ?)
       ORDER BY created_at DESC`,
    )
    .all(chatJid, chatJid) as Array<Record<string, unknown>>;
  return rows.map(mapAgentRow);
}

export function updateAgentStatus(
  id: string,
  status: AgentStatus,
  resultSummary?: string,
): void {
  const completedAt =
    status !== 'running' && status !== 'idle' ? new Date().toISOString() : null;
  db.prepare(
    'UPDATE agents SET status = ?, completed_at = ?, result_summary = ? WHERE id = ?',
  ).run(status, completedAt, resultSummary ?? null, id);
}

export function updateAgentLastImJid(
  id: string,
  lastImJid: string | null,
): void {
  db.prepare('UPDATE agents SET last_im_jid = ? WHERE id = ?').run(
    lastImJid,
    id,
  );
}

export function updateAgentInfo(
  id: string,
  name: string,
  prompt: string,
): void {
  db.prepare('UPDATE agents SET name = ?, prompt = ? WHERE id = ?').run(
    name,
    prompt,
    id,
  );
}

export function updateAgentContextInfo(
  id: string,
  updates: Partial<
    Pick<
      SubAgent,
      | 'name'
      | 'source_kind'
      | 'thread_id'
      | 'root_message_id'
      | 'title_source'
      | 'last_active_at'
    >
  >,
): void {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (updates.name !== undefined) {
    fields.push('name = ?');
    values.push(updates.name);
  }
  if (updates.source_kind !== undefined) {
    fields.push('source_kind = ?');
    values.push(updates.source_kind);
  }
  if (updates.thread_id !== undefined) {
    fields.push('thread_id = ?');
    values.push(updates.thread_id);
  }
  if (updates.root_message_id !== undefined) {
    fields.push('root_message_id = ?');
    values.push(updates.root_message_id);
  }
  if (updates.title_source !== undefined) {
    fields.push('title_source = ?');
    values.push(updates.title_source);
  }
  if (updates.last_active_at !== undefined) {
    fields.push('last_active_at = ?');
    values.push(updates.last_active_at);
  }
  if (fields.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`).run(
    ...values,
  );
}

export function deleteCompletedAgents(beforeTimestamp: string): number {
  const result = db
    .prepare(
      "DELETE FROM agents WHERE kind IN ('task', 'spawn') AND status IN ('completed', 'error') AND completed_at IS NOT NULL AND completed_at < ?",
    )
    .run(beforeTimestamp);
  return result.changes;
}

/**
 * Archive conversation/spawn sessions with no activity since the cutoff.
 * Rows stay resolvable (thread bindings keep pointing at them), so a new
 * message in an old topic still revives the same session; archived rows just
 * stop participating in startup recovery, which otherwise grows unboundedly.
 */
export function archiveInactiveConversationAgents(
  beforeTimestamp: string,
): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE agents SET status = 'completed', completed_at = ?
       WHERE kind IN ('conversation', 'spawn') AND status IN ('running', 'idle')
         AND COALESCE(last_active_at, created_at) < ?`,
    )
    .run(now, beforeTimestamp);
  return result.changes;
}

/**
 * 把「DB 标 running、但服务端已无对应活跃 run」的 conversation agent 归位 idle。
 * docs/114：runner 挂起 / 异常中断时 processAgentConversation 的 finally 可能执行不到，
 * 留下 status='running' 僵尸（前端据此永久显示「生成中」转圈）。启动恢复用天级阈值、
 * 且只在开机跑一次，管不到运行期新产生的僵尸；这里按权威 run 集合精确归位。
 *
 * @param authoritativeRunningJids 服务端 queue 里 queryInFlight && queryId 的虚拟 jid 集合
 *                                 （形如 `web:main#agent:<id>`）
 * @returns 归位条数
 *
 * 判定用 `#agent:<id>` 后缀匹配（与 chat.ts handleActiveRunSnapshot 同款），
 * 不依赖 chat_jid 前缀格式，避免 normalizeHomeJid 差异导致误判。
 * 只处理 kind='conversation' && status='running'；归位成 idle 保留会话可继续对话。
 */
export function reconcileStaleRunningAgents(
  authoritativeRunningJids: readonly string[],
): number {
  const rows = db
    .prepare(
      "SELECT id, chat_jid FROM agents WHERE kind = 'conversation' AND status = 'running'",
    )
    .all() as Array<{ id: string; chat_jid: string }>;
  let reconciled = 0;
  for (const row of rows) {
    const suffix = `#agent:${row.id}`;
    const isActive = authoritativeRunningJids.some((jid) => jid.endsWith(suffix));
    if (isActive) continue;
    updateAgentStatus(row.id, 'idle');
    reconciled += 1;
  }
  return reconciled;
}

export function getRunningTaskAgentsByChat(chatJid: string): SubAgent[] {
  const rows = db
    .prepare(
      "SELECT * FROM agents WHERE chat_jid = ? AND kind = 'task' AND status = 'running'",
    )
    .all(chatJid) as Array<Record<string, unknown>>;
  return rows.map(mapAgentRow);
}

export function markRunningTaskAgentsAsError(chatJid: string): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      "UPDATE agents SET status = 'error', completed_at = ? WHERE chat_jid = ? AND kind = 'task' AND status = 'running'",
    )
    .run(now, chatJid);
  return result.changes;
}

export function markAllRunningTaskAgentsAsError(
  summary = '进程重启，任务中断',
): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      "UPDATE agents SET status = 'error', completed_at = ?, result_summary = COALESCE(result_summary, ?) WHERE kind = 'task' AND status = 'running'",
    )
    .run(now, summary);
  return result.changes;
}

/**
 * Mark stale spawn agents (idle/running) as error at startup.
 * After a process restart, spawn agents that were idle or running can never
 * resume — their in-memory task callbacks are lost. Mark them as error so
 * they don't render as "正在思考..." in the frontend.
 */
export function markStaleSpawnAgentsAsError(
  summary = '进程重启，并行任务中断',
): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      "UPDATE agents SET status = 'error', completed_at = ?, result_summary = COALESCE(result_summary, ?) WHERE kind = 'spawn' AND status IN ('idle', 'running')",
    )
    .run(now, summary);
  return result.changes;
}

export function listActiveConversationAgents(): SubAgent[] {
  return (
    db
      .prepare(
        "SELECT * FROM agents WHERE kind IN ('conversation', 'spawn') AND status IN ('running', 'idle')",
      )
      .all() as Record<string, unknown>[]
  ).map(mapAgentRow);
}

export function deleteAgent(id: string): void {
  db.transaction(() => {
    // A product Session can own an SDK runtime resume row and channel mounts;
    // clear all three projections together so direct DB callers cannot leave
    // routable ghosts behind.
    db.prepare(
      `UPDATE registered_groups
       SET target_agent_id = NULL, binding_mode = 'single_context'
       WHERE target_agent_id = ?`,
    ).run(id);
    db.prepare('DELETE FROM channel_mounts WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM agent_channel_mounts WHERE session_id = ?').run(id);
    db.prepare(
      'DELETE FROM workspace_runtime_sessions WHERE runtime_agent_id = ?',
    ).run(id);
    db.prepare('DELETE FROM sessions WHERE agent_id = ?').run(id);
    deleteImContextBindingsByAgent(id);
    db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  })();
}

function mapAgentRow(row: Record<string, unknown>): SubAgent {
  return {
    id: String(row.id),
    group_folder: String(row.group_folder),
    chat_jid: String(row.chat_jid),
    name: String(row.name),
    prompt: String(row.prompt),
    status: (row.status as AgentStatus) || 'running',
    kind: (row.kind as AgentKind) || 'task',
    created_by: typeof row.created_by === 'string' ? row.created_by : null,
    created_at: String(row.created_at),
    completed_at:
      typeof row.completed_at === 'string' ? row.completed_at : null,
    result_summary:
      typeof row.result_summary === 'string' ? row.result_summary : null,
    last_im_jid: typeof row.last_im_jid === 'string' ? row.last_im_jid : null,
    spawned_from_jid:
      typeof row.spawned_from_jid === 'string' ? row.spawned_from_jid : null,
    source_kind:
      typeof row.source_kind === 'string'
        ? (row.source_kind as
            | 'manual'
            | 'native_thread'
            | 'feishu_thread'
            | 'auto_im'
            | 'channel_direct'
            | 'room')
        : null,
    thread_id: typeof row.thread_id === 'string' ? row.thread_id : null,
    root_message_id:
      typeof row.root_message_id === 'string' ? row.root_message_id : null,
    title_source:
      typeof row.title_source === 'string'
        ? (row.title_source as
            | 'manual'
            | 'native_root'
            | 'feishu_root'
            | 'auto'
            | 'auto_pending')
        : null,
    last_active_at:
      typeof row.last_active_at === 'string' ? row.last_active_at : null,
  };
}

export function deleteMessagesForChatJid(chatJid: string): void {
  db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(chatJid);
  db.prepare('DELETE FROM chats WHERE jid = ?').run(chatJid);
}

export function getMessage(
  chatJid: string,
  messageId: string,
): {
  id: string;
  chat_jid: string;
  sender: string | null;
  is_from_me: number;
} | null {
  const row = db
    .prepare(
      'SELECT id, chat_jid, sender, is_from_me FROM messages WHERE id = ? AND chat_jid = ?',
    )
    .get(messageId, chatJid) as
    | {
        id: string;
        chat_jid: string;
        sender: string | null;
        is_from_me: number;
      }
    | undefined;
  return row ?? null;
}

/** Read only the durable payload needed to resume post-persist channel effects. */
export function getMessagePayload(
  chatJid: string,
  messageId: string,
): { content: string; attachments: string | null } | null {
  const row = db
    .prepare(
      'SELECT content, attachments FROM messages WHERE id = ? AND chat_jid = ?',
    )
    .get(messageId, chatJid) as
    | { content: string; attachments: string | null }
    | undefined;
  return row ?? null;
}

/** Read the host-persisted human input used to authorize Agent Builder calls. */
export function getAgentBuilderInputMessage(
  chatJid: string,
  messageId: string,
): {
  id: string;
  chat_jid: string;
  content: string;
  sender: string | null;
  source_jid: string | null;
  is_from_me: number;
  source_kind: string | null;
  task_id: string | null;
} | null {
  const row = db
    .prepare(
      `SELECT id, chat_jid, content, sender, source_jid, is_from_me, source_kind, task_id
       FROM messages WHERE id = ? AND chat_jid = ? LIMIT 1`,
    )
    .get(messageId, chatJid) as
    | {
        id: string;
        chat_jid: string;
        content: unknown;
        sender: string | null;
        source_jid: string | null;
        is_from_me: number;
        source_kind: string | null;
        task_id: string | null;
      }
    | undefined;
  return row
    ? {
        ...row,
        content: toUtf8String(row.content),
      }
    : null;
}

export function deleteMessage(chatJid: string, messageId: string): boolean {
  const result = db
    .prepare('DELETE FROM messages WHERE id = ? AND chat_jid = ?')
    .run(messageId, chatJid);
  return result.changes > 0;
}

// --- Billing CRUD functions ---

export function getBillingPlan(id: string): BillingPlan | undefined {
  const row = db.prepare('SELECT * FROM billing_plans WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapBillingPlanRow(row) : undefined;
}

export function getActiveBillingPlans(): BillingPlan[] {
  return (
    db
      .prepare(
        'SELECT * FROM billing_plans WHERE is_active = 1 ORDER BY tier ASC, name ASC',
      )
      .all() as Record<string, unknown>[]
  ).map(mapBillingPlanRow);
}

export function getAllBillingPlans(): BillingPlan[] {
  return (
    db
      .prepare('SELECT * FROM billing_plans ORDER BY tier ASC, name ASC')
      .all() as Record<string, unknown>[]
  ).map(mapBillingPlanRow);
}

export function getDefaultBillingPlan(): BillingPlan | undefined {
  const row = db
    .prepare('SELECT * FROM billing_plans WHERE is_default = 1')
    .get() as Record<string, unknown> | undefined;
  return row ? mapBillingPlanRow(row) : undefined;
}

export function createBillingPlan(plan: BillingPlan): void {
  db.transaction(() => {
    // Clear old default BEFORE inserting the new plan to avoid brief dual-default
    if (plan.is_default) {
      db.prepare(
        'UPDATE billing_plans SET is_default = 0 WHERE is_default = 1',
      ).run();
    }
    db.prepare(
      `INSERT INTO billing_plans (id, name, description, tier, monthly_cost_usd, monthly_token_quota, monthly_cost_quota,
       daily_cost_quota, weekly_cost_quota, daily_token_quota, weekly_token_quota,
       rate_multiplier, trial_days, sort_order, display_price, highlight,
       max_groups, max_concurrent_containers, max_im_channels, max_mcp_servers, max_storage_mb,
       allow_overage, features, is_default, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      plan.id,
      plan.name,
      plan.description,
      plan.tier,
      plan.monthly_cost_usd,
      plan.monthly_token_quota,
      plan.monthly_cost_quota,
      plan.daily_cost_quota,
      plan.weekly_cost_quota,
      plan.daily_token_quota,
      plan.weekly_token_quota,
      plan.rate_multiplier,
      plan.trial_days,
      plan.sort_order,
      plan.display_price,
      plan.highlight ? 1 : 0,
      plan.max_groups,
      plan.max_concurrent_containers,
      plan.max_im_channels,
      plan.max_mcp_servers,
      plan.max_storage_mb,
      plan.allow_overage ? 1 : 0,
      JSON.stringify(plan.features),
      plan.is_default ? 1 : 0,
      plan.is_active ? 1 : 0,
      plan.created_at,
      plan.updated_at,
    );
  })();
}

export function updateBillingPlan(
  id: string,
  updates: Partial<Omit<BillingPlan, 'id' | 'created_at'>>,
): void {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.name !== undefined) {
    fields.push('name = ?');
    values.push(updates.name);
  }
  if (updates.description !== undefined) {
    fields.push('description = ?');
    values.push(updates.description);
  }
  if (updates.tier !== undefined) {
    fields.push('tier = ?');
    values.push(updates.tier);
  }
  if (updates.monthly_cost_usd !== undefined) {
    fields.push('monthly_cost_usd = ?');
    values.push(updates.monthly_cost_usd);
  }
  if (updates.monthly_token_quota !== undefined) {
    fields.push('monthly_token_quota = ?');
    values.push(updates.monthly_token_quota);
  }
  if (updates.monthly_cost_quota !== undefined) {
    fields.push('monthly_cost_quota = ?');
    values.push(updates.monthly_cost_quota);
  }
  if (updates.daily_cost_quota !== undefined) {
    fields.push('daily_cost_quota = ?');
    values.push(updates.daily_cost_quota);
  }
  if (updates.weekly_cost_quota !== undefined) {
    fields.push('weekly_cost_quota = ?');
    values.push(updates.weekly_cost_quota);
  }
  if (updates.daily_token_quota !== undefined) {
    fields.push('daily_token_quota = ?');
    values.push(updates.daily_token_quota);
  }
  if (updates.weekly_token_quota !== undefined) {
    fields.push('weekly_token_quota = ?');
    values.push(updates.weekly_token_quota);
  }
  if (updates.rate_multiplier !== undefined) {
    fields.push('rate_multiplier = ?');
    values.push(updates.rate_multiplier);
  }
  if (updates.trial_days !== undefined) {
    fields.push('trial_days = ?');
    values.push(updates.trial_days);
  }
  if (updates.sort_order !== undefined) {
    fields.push('sort_order = ?');
    values.push(updates.sort_order);
  }
  if (updates.display_price !== undefined) {
    fields.push('display_price = ?');
    values.push(updates.display_price);
  }
  if (updates.highlight !== undefined) {
    fields.push('highlight = ?');
    values.push(updates.highlight ? 1 : 0);
  }
  if (updates.max_groups !== undefined) {
    fields.push('max_groups = ?');
    values.push(updates.max_groups);
  }
  if (updates.max_concurrent_containers !== undefined) {
    fields.push('max_concurrent_containers = ?');
    values.push(updates.max_concurrent_containers);
  }
  if (updates.max_im_channels !== undefined) {
    fields.push('max_im_channels = ?');
    values.push(updates.max_im_channels);
  }
  if (updates.max_mcp_servers !== undefined) {
    fields.push('max_mcp_servers = ?');
    values.push(updates.max_mcp_servers);
  }
  if (updates.max_storage_mb !== undefined) {
    fields.push('max_storage_mb = ?');
    values.push(updates.max_storage_mb);
  }
  if (updates.allow_overage !== undefined) {
    fields.push('allow_overage = ?');
    values.push(updates.allow_overage ? 1 : 0);
  }
  if (updates.features !== undefined) {
    fields.push('features = ?');
    values.push(JSON.stringify(updates.features));
  }
  if (updates.is_default !== undefined) {
    fields.push('is_default = ?');
    values.push(updates.is_default ? 1 : 0);
  }
  if (updates.is_active !== undefined) {
    fields.push('is_active = ?');
    values.push(updates.is_active ? 1 : 0);
  }

  if (fields.length === 0) return;

  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);

  db.transaction(() => {
    // Clear old default BEFORE setting new one to avoid brief dual-default state
    if (updates.is_default) {
      db.prepare('UPDATE billing_plans SET is_default = 0 WHERE id != ?').run(
        id,
      );
    }
    db.prepare(
      `UPDATE billing_plans SET ${fields.join(', ')} WHERE id = ?`,
    ).run(...values);
  })();
}

export function deleteBillingPlan(id: string): boolean {
  // Don't delete if any subscription (any status) references this plan.
  // PRAGMA foreign_keys=ON 会因 cancelled/expired 残留行让 DELETE 抛
  // SQLITE_CONSTRAINT_FOREIGNKEY 把请求 500；先在应用层校验给 caller 一个
  // 干净的 false 返回，运维需要手动迁移残留订阅再删 plan。
  const hasReferences = db
    .prepare('SELECT COUNT(*) as cnt FROM user_subscriptions WHERE plan_id = ?')
    .get(id) as { cnt: number };
  if (hasReferences.cnt > 0) return false;
  const result = db.prepare('DELETE FROM billing_plans WHERE id = ?').run(id);
  return result.changes > 0;
}

function mapBillingPlanRow(row: Record<string, unknown>): BillingPlan {
  return {
    id: String(row.id),
    name: String(row.name),
    description: typeof row.description === 'string' ? row.description : null,
    tier: Number(row.tier) || 0,
    monthly_cost_usd: Number(row.monthly_cost_usd) || 0,
    monthly_token_quota:
      row.monthly_token_quota != null ? Number(row.monthly_token_quota) : null,
    monthly_cost_quota:
      row.monthly_cost_quota != null ? Number(row.monthly_cost_quota) : null,
    daily_cost_quota:
      row.daily_cost_quota != null ? Number(row.daily_cost_quota) : null,
    weekly_cost_quota:
      row.weekly_cost_quota != null ? Number(row.weekly_cost_quota) : null,
    daily_token_quota:
      row.daily_token_quota != null ? Number(row.daily_token_quota) : null,
    weekly_token_quota:
      row.weekly_token_quota != null ? Number(row.weekly_token_quota) : null,
    rate_multiplier: Number(row.rate_multiplier) || 1.0,
    trial_days: row.trial_days != null ? Number(row.trial_days) : null,
    sort_order: Number(row.sort_order) || 0,
    display_price:
      typeof row.display_price === 'string' ? row.display_price : null,
    highlight: !!(row.highlight as number),
    max_groups: row.max_groups != null ? Number(row.max_groups) : null,
    max_concurrent_containers:
      row.max_concurrent_containers != null
        ? Number(row.max_concurrent_containers)
        : null,
    max_im_channels:
      row.max_im_channels != null ? Number(row.max_im_channels) : null,
    max_mcp_servers:
      row.max_mcp_servers != null ? Number(row.max_mcp_servers) : null,
    max_storage_mb:
      row.max_storage_mb != null ? Number(row.max_storage_mb) : null,
    allow_overage: !!(row.allow_overage as number),
    features: safeParseJsonArray(row.features),
    is_default: !!(row.is_default as number),
    is_active: !!(row.is_active as number),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function safeParseJsonArray(val: unknown): string[] {
  if (typeof val !== 'string') return [];
  try {
    const parsed = JSON.parse(val);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// --- User Subscriptions ---

export function getUserActiveSubscription(
  userId: string,
): (UserSubscription & { plan: BillingPlan }) | undefined {
  const row = db
    .prepare(
      `SELECT s.*, p.name as plan_name FROM user_subscriptions s
       JOIN billing_plans p ON s.plan_id = p.id
       WHERE s.user_id = ? AND s.status = 'active'
       ORDER BY s.created_at DESC LIMIT 1`,
    )
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const plan = getBillingPlan(String(row.plan_id));
  if (!plan) return undefined;
  return { ...mapSubscriptionRow(row), plan };
}

export function createUserSubscription(sub: UserSubscription): void {
  // Wrap in a transaction so partial failure can't leave the user without an
  // active subscription (cancel succeeded, insert/update failed). Same shape
  // as expireSubscriptions / batchAssignPlan elsewhere in this file.
  const txn = db.transaction(() => {
    // Cancel existing active subscriptions
    db.prepare(
      "UPDATE user_subscriptions SET status = 'cancelled', cancelled_at = ? WHERE user_id = ? AND status = 'active'",
    ).run(new Date().toISOString(), sub.user_id);

    db.prepare(
      `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, cancelled_at, trial_ends_at, notes, auto_renew, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      sub.id,
      sub.user_id,
      sub.plan_id,
      sub.status,
      sub.started_at,
      sub.expires_at,
      sub.cancelled_at,
      sub.trial_ends_at,
      sub.notes,
      sub.auto_renew ? 1 : 0,
      sub.created_at,
    );

    // Update user's subscription_plan_id
    db.prepare('UPDATE users SET subscription_plan_id = ? WHERE id = ?').run(
      sub.plan_id,
      sub.user_id,
    );
  });
  txn();
}

export function cancelUserSubscription(userId: string): void {
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE user_subscriptions SET status = 'cancelled', cancelled_at = ? WHERE user_id = ? AND status = 'active'",
  ).run(now, userId);
  db.prepare('UPDATE users SET subscription_plan_id = NULL WHERE id = ?').run(
    userId,
  );
}

export function expireSubscriptions(): number {
  const now = new Date().toISOString();

  // Phase 1: Handle auto_renew=1 subscriptions — renew them instead of expiring
  const renewableRows = db
    .prepare(
      "SELECT * FROM user_subscriptions WHERE status = 'active' AND auto_renew = 1 AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .all(now) as Record<string, unknown>[];

  let renewed = 0;
  for (const row of renewableRows) {
    const userId = String(row.user_id);
    const planId = String(row.plan_id);
    const oldId = String(row.id);
    const oldStarted = String(row.started_at);
    const oldExpires = String(row.expires_at);

    // Calculate same duration as original subscription
    const startMs = new Date(oldStarted).getTime();
    const expiresMs = new Date(oldExpires).getTime();
    const durationMs = expiresMs - startMs;
    if (durationMs <= 0) continue;

    const plan = getBillingPlan(planId);
    if (!plan || !plan.is_active) {
      // Plan no longer active, expire instead
      continue;
    }

    // Check if user has sufficient balance for paid plans
    if (plan.monthly_cost_usd > 0) {
      const balance = getUserBalance(userId);
      if (balance.balance_usd < plan.monthly_cost_usd) {
        // Insufficient balance, expire instead
        logBillingAudit('subscription_expired', userId, null, {
          planId,
          planName: plan.name,
          reason: 'insufficient_balance_for_renewal',
          balance: balance.balance_usd,
          required: plan.monthly_cost_usd,
        });
        continue;
      }
    }

    // Wrap the entire renewal in a transaction for atomicity
    const renewTx = db.transaction(() => {
      // Deduct subscription cost (if paid plan)
      if (plan.monthly_cost_usd > 0) {
        adjustUserBalance(
          userId,
          -plan.monthly_cost_usd,
          'deduction',
          `自动续费: ${plan.name}`,
          'subscription',
          oldId,
          null,
          null,
          {
            source: 'subscription_renewal',
            operatorType: 'system',
            notes: `自动续费扣款: ${plan.name}`,
          },
        );
      }

      // Expire old subscription
      db.prepare(
        "UPDATE user_subscriptions SET status = 'expired' WHERE id = ?",
      ).run(oldId);

      // Create new subscription with same duration
      const newNow = new Date();
      const newExpires = new Date(newNow.getTime() + durationMs).toISOString();
      const newSub = {
        id: `sub_${userId}_${Date.now()}_renew`,
        user_id: userId,
        plan_id: planId,
        status: 'active',
        started_at: newNow.toISOString(),
        expires_at: newExpires,
        cancelled_at: null,
        trial_ends_at: null,
        notes: '自动续费',
        auto_renew: 1,
        created_at: newNow.toISOString(),
      };

      db.prepare(
        `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, cancelled_at, trial_ends_at, notes, auto_renew, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        newSub.id,
        newSub.user_id,
        newSub.plan_id,
        newSub.status,
        newSub.started_at,
        newSub.expires_at,
        newSub.cancelled_at,
        newSub.trial_ends_at,
        newSub.notes,
        newSub.auto_renew,
        newSub.created_at,
      );

      logBillingAudit('subscription_assigned', userId, null, {
        planId,
        planName: plan.name,
        autoRenew: true,
        renewedFrom: oldId,
      });
    });

    try {
      renewTx();
      renewed++;
    } catch (err) {
      logBillingAudit('subscription_expired', userId, null, {
        planId,
        planName: plan.name,
        reason: 'renewal_transaction_failed',
        error: String(err),
      });
    }
  }

  // Phase 2: Expire remaining (non-auto-renew or failed renewal)
  const result = db
    .prepare(
      "UPDATE user_subscriptions SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .run(now);
  return result.changes + renewed;
}

function mapSubscriptionRow(row: Record<string, unknown>): UserSubscription {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    plan_id: String(row.plan_id),
    status: String(row.status) as UserSubscription['status'],
    started_at: String(row.started_at),
    expires_at: typeof row.expires_at === 'string' ? row.expires_at : null,
    cancelled_at:
      typeof row.cancelled_at === 'string' ? row.cancelled_at : null,
    trial_ends_at:
      typeof row.trial_ends_at === 'string' ? row.trial_ends_at : null,
    notes: typeof row.notes === 'string' ? row.notes : null,
    auto_renew: !!(row.auto_renew as number),
    created_at: String(row.created_at),
  };
}

// --- User Balances ---

export function getUserBalance(userId: string): UserBalance {
  const row = db
    .prepare('SELECT * FROM user_balances WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) {
    // Auto-init balance
    const now = new Date().toISOString();
    db.prepare(
      'INSERT OR IGNORE INTO user_balances (user_id, balance_usd, total_deposited_usd, total_consumed_usd, updated_at) VALUES (?, 0, 0, 0, ?)',
    ).run(userId, now);
    return {
      user_id: userId,
      balance_usd: 0,
      total_deposited_usd: 0,
      total_consumed_usd: 0,
      updated_at: now,
    };
  }
  return {
    user_id: String(row.user_id),
    balance_usd: Number(row.balance_usd) || 0,
    total_deposited_usd: Number(row.total_deposited_usd) || 0,
    total_consumed_usd: Number(row.total_consumed_usd) || 0,
    updated_at: String(row.updated_at),
  };
}

export function adjustUserBalance(
  userId: string,
  amount: number,
  type: BalanceTransactionType,
  description: string | null,
  referenceType: BalanceReferenceType | null,
  referenceId: string | null,
  actorId: string | null,
  idempotencyKey?: string | null,
  options?: {
    source?: BalanceTransactionSource;
    operatorType?: BalanceOperatorType;
    notes?: string | null;
    allowNegative?: boolean;
  },
): BalanceTransaction {
  const source = options?.source ?? 'system_adjustment';
  const operatorType = options?.operatorType ?? 'system';
  const notes = options?.notes ?? description ?? null;
  const allowNegative = options?.allowNegative ?? false;

  // Idempotency check: if key already used, return the existing transaction
  if (idempotencyKey) {
    const existing = db
      .prepare('SELECT * FROM balance_transactions WHERE idempotency_key = ?')
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    if (existing) {
      return {
        id: Number(existing.id),
        user_id: String(existing.user_id),
        type: String(existing.type) as BalanceTransactionType,
        amount_usd: Number(existing.amount_usd),
        balance_after: Number(existing.balance_after),
        description:
          typeof existing.description === 'string'
            ? existing.description
            : null,
        reference_type:
          typeof existing.reference_type === 'string'
            ? (existing.reference_type as BalanceReferenceType)
            : null,
        reference_id:
          typeof existing.reference_id === 'string'
            ? existing.reference_id
            : null,
        actor_id:
          typeof existing.actor_id === 'string' ? existing.actor_id : null,
        source:
          typeof existing.source === 'string'
            ? (existing.source as BalanceTransactionSource)
            : 'system_adjustment',
        operator_type:
          typeof existing.operator_type === 'string'
            ? (existing.operator_type as BalanceOperatorType)
            : 'system',
        notes: typeof existing.notes === 'string' ? existing.notes : null,
        idempotency_key:
          typeof existing.idempotency_key === 'string'
            ? existing.idempotency_key
            : null,
        created_at: String(existing.created_at),
      };
    }
  }

  const now = new Date().toISOString();

  // Wrap read-check-update-record in a transaction for atomicity
  const txFn = db.transaction(() => {
    // Ensure balance row exists
    db.prepare(
      'INSERT OR IGNORE INTO user_balances (user_id, balance_usd, total_deposited_usd, total_consumed_usd, updated_at) VALUES (?, 0, 0, 0, ?)',
    ).run(userId, now);

    const currentRow = db
      .prepare('SELECT balance_usd FROM user_balances WHERE user_id = ?')
      .get(userId) as { balance_usd: number };
    const currentBalance = Number(currentRow.balance_usd);
    const nextBalance = currentBalance + amount;
    if (!allowNegative && nextBalance < 0) {
      throw new Error(
        `Balance cannot be negative: current=${currentBalance.toFixed(2)} next=${nextBalance.toFixed(2)}`,
      );
    }

    // Update balance
    if (amount > 0) {
      db.prepare(
        'UPDATE user_balances SET balance_usd = balance_usd + ?, total_deposited_usd = total_deposited_usd + ?, updated_at = ? WHERE user_id = ?',
      ).run(amount, amount, now, userId);
    } else {
      db.prepare(
        'UPDATE user_balances SET balance_usd = balance_usd + ?, total_consumed_usd = total_consumed_usd + ?, updated_at = ? WHERE user_id = ?',
      ).run(amount, Math.abs(amount), now, userId);
    }

    // Read new balance within the same transaction
    const newRow = db
      .prepare('SELECT balance_usd FROM user_balances WHERE user_id = ?')
      .get(userId) as { balance_usd: number };
    const balanceAfter = Number(newRow.balance_usd);

    // Record transaction
    const result = db
      .prepare(
        `INSERT INTO balance_transactions (
        user_id, type, amount_usd, balance_after, description, reference_type,
        reference_id, actor_id, source, operator_type, notes, created_at, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        type,
        amount,
        balanceAfter,
        description,
        referenceType,
        referenceId,
        actorId,
        source,
        operatorType,
        notes,
        now,
        idempotencyKey ?? null,
      );

    return {
      id: Number(result.lastInsertRowid),
      balanceAfter,
    };
  });

  const { id: txId, balanceAfter } = txFn();

  return {
    id: txId,
    user_id: userId,
    type,
    amount_usd: amount,
    balance_after: balanceAfter,
    description,
    reference_type: referenceType,
    reference_id: referenceId,
    actor_id: actorId,
    source,
    operator_type: operatorType,
    notes,
    idempotency_key: idempotencyKey ?? null,
    created_at: now,
  };
}

export function getBalanceTransactions(
  userId: string,
  limit = 50,
  offset = 0,
): { transactions: BalanceTransaction[]; total: number } {
  const total = (
    db
      .prepare(
        'SELECT COUNT(*) as cnt FROM balance_transactions WHERE user_id = ?',
      )
      .get(userId) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(
      'SELECT * FROM balance_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
    )
    .all(userId, limit, offset) as Record<string, unknown>[];

  return {
    transactions: rows.map((r) => ({
      id: Number(r.id),
      user_id: String(r.user_id),
      type: String(r.type) as BalanceTransactionType,
      amount_usd: Number(r.amount_usd),
      balance_after: Number(r.balance_after),
      description: typeof r.description === 'string' ? r.description : null,
      reference_type:
        typeof r.reference_type === 'string'
          ? (r.reference_type as BalanceReferenceType)
          : null,
      reference_id: typeof r.reference_id === 'string' ? r.reference_id : null,
      actor_id: typeof r.actor_id === 'string' ? r.actor_id : null,
      source:
        typeof r.source === 'string'
          ? (r.source as BalanceTransactionSource)
          : 'system_adjustment',
      operator_type:
        typeof r.operator_type === 'string'
          ? (r.operator_type as BalanceOperatorType)
          : 'system',
      notes: typeof r.notes === 'string' ? r.notes : null,
      idempotency_key:
        typeof r.idempotency_key === 'string' ? r.idempotency_key : null,
      created_at: String(r.created_at),
    })),
    total,
  };
}

// --- Monthly Usage ---

function mapMonthlyUsageRow(row: Record<string, unknown>): MonthlyUsage {
  return {
    user_id: String(row.user_id),
    month: String(row.month),
    total_input_tokens: Number(row.total_input_tokens) || 0,
    total_output_tokens: Number(row.total_output_tokens) || 0,
    total_cost_usd: Number(row.total_cost_usd) || 0,
    message_count: Number(row.message_count) || 0,
    updated_at: String(row.updated_at),
  };
}

export function getMonthlyUsage(
  userId: string,
  month: string,
): MonthlyUsage | undefined {
  const row = db
    .prepare('SELECT * FROM monthly_usage WHERE user_id = ? AND month = ?')
    .get(userId, month) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return mapMonthlyUsageRow(row);
}

export function incrementMonthlyUsage(
  userId: string,
  month: string,
  inputTokens: number,
  outputTokens: number,
  costUsd: number,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO monthly_usage (user_id, month, total_input_tokens, total_output_tokens, total_cost_usd, message_count, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(user_id, month) DO UPDATE SET
       total_input_tokens = total_input_tokens + excluded.total_input_tokens,
       total_output_tokens = total_output_tokens + excluded.total_output_tokens,
       total_cost_usd = total_cost_usd + excluded.total_cost_usd,
       message_count = message_count + 1,
       updated_at = excluded.updated_at`,
  ).run(userId, month, inputTokens, outputTokens, costUsd, now);
}

/**
 * Atomic monthly+daily usage increment. Wraps the two UPSERTs in a single
 * SQLite transaction so a crash between them can't leave the two tables
 * divergent for that turn (silent drift over time). billing.ts uses this
 * instead of calling the two helpers in sequence.
 */
export function incrementUsageBoth(
  userId: string,
  month: string,
  date: string,
  inputTokens: number,
  outputTokens: number,
  costUsd: number,
): void {
  const txn = db.transaction(() => {
    incrementMonthlyUsage(userId, month, inputTokens, outputTokens, costUsd);
    incrementDailyUsage(userId, date, inputTokens, outputTokens, costUsd);
  });
  txn();
}

export function getUserMonthlyUsageHistory(
  userId: string,
  months = 6,
): MonthlyUsage[] {
  return (
    db
      .prepare(
        'SELECT * FROM monthly_usage WHERE user_id = ? ORDER BY month DESC LIMIT ?',
      )
      .all(userId, months) as Record<string, unknown>[]
  ).map(mapMonthlyUsageRow);
}

// --- Redeem Codes ---

export function getRedeemCode(code: string): RedeemCode | undefined {
  const row = db
    .prepare('SELECT * FROM redeem_codes WHERE code = ?')
    .get(code) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return mapRedeemCodeRow(row);
}

export function getAllRedeemCodes(): RedeemCode[] {
  return (
    db
      .prepare('SELECT * FROM redeem_codes ORDER BY created_at DESC')
      .all() as Record<string, unknown>[]
  ).map(mapRedeemCodeRow);
}

export function createRedeemCode(code: RedeemCode): void {
  db.prepare(
    `INSERT INTO redeem_codes (code, type, value_usd, plan_id, duration_days, max_uses, used_count, expires_at, created_by, notes, batch_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    code.code,
    code.type,
    code.value_usd,
    code.plan_id,
    code.duration_days,
    code.max_uses,
    code.used_count,
    code.expires_at,
    code.created_by,
    code.notes,
    code.batch_id,
    code.created_at,
  );
}

export function deleteRedeemCode(code: string): boolean {
  const result = db
    .prepare('DELETE FROM redeem_codes WHERE code = ?')
    .run(code);
  return result.changes > 0;
}

export function hasUserRedeemedCode(userId: string, code: string): boolean {
  const row = db
    .prepare(
      'SELECT COUNT(*) as cnt FROM redeem_code_usage WHERE user_id = ? AND code = ?',
    )
    .get(userId, code) as { cnt: number };
  return row.cnt > 0;
}

function mapRedeemCodeRow(row: Record<string, unknown>): RedeemCode {
  return {
    code: String(row.code),
    type: String(row.type) as RedeemCode['type'],
    value_usd: row.value_usd != null ? Number(row.value_usd) : null,
    plan_id: typeof row.plan_id === 'string' ? row.plan_id : null,
    duration_days: row.duration_days != null ? Number(row.duration_days) : null,
    max_uses: Number(row.max_uses) || 1,
    used_count: Number(row.used_count) || 0,
    expires_at: typeof row.expires_at === 'string' ? row.expires_at : null,
    created_by: String(row.created_by),
    notes: typeof row.notes === 'string' ? row.notes : null,
    batch_id: typeof row.batch_id === 'string' ? row.batch_id : null,
    created_at: String(row.created_at),
  };
}

// --- Billing Audit Log ---

export function logBillingAudit(
  eventType: BillingAuditEventType,
  userId: string,
  actorId: string | null,
  details: Record<string, unknown> | null,
): void {
  db.prepare(
    'INSERT INTO billing_audit_log (event_type, user_id, actor_id, details, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(
    eventType,
    userId,
    actorId,
    details ? JSON.stringify(details) : null,
    new Date().toISOString(),
  );
}

export function getBillingAuditLog(
  limit = 50,
  offset = 0,
  userId?: string,
  eventType?: string,
): { logs: BillingAuditLog[]; total: number } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (userId) {
    conditions.push('user_id = ?');
    params.push(userId);
  }
  if (eventType) {
    conditions.push('event_type = ?');
    params.push(eventType);
  }
  const where =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const total = (
    db
      .prepare(`SELECT COUNT(*) as cnt FROM billing_audit_log ${where}`)
      .get(...params) as { cnt: number }
  ).cnt;

  const rows = db
    .prepare(
      `SELECT * FROM billing_audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Record<string, unknown>[];

  return {
    logs: rows.map((r) => ({
      id: Number(r.id),
      event_type: String(r.event_type) as BillingAuditEventType,
      user_id: String(r.user_id),
      actor_id: typeof r.actor_id === 'string' ? r.actor_id : null,
      // 防御性 parse：单行损坏不应让整个审计 API 500（事故排查的关键时刻
      // 不能因一行坏数据看不到日志）。parseJsonDetails 出错时返回 null。
      details: parseJsonDetails(r.details),
      created_at: String(r.created_at),
    })),
    total,
  };
}

// --- Billing summary helpers ---

export function getUserGroupCount(userId: string): number {
  const row = db
    .prepare(
      "SELECT COUNT(DISTINCT rg.folder) as cnt FROM registered_groups rg WHERE rg.created_by = ? AND rg.jid LIKE 'web:%'",
    )
    .get(userId) as { cnt: number };
  return row.cnt;
}

export function getAllUserBillingOverview(): Array<{
  user_id: string;
  username: string;
  display_name: string;
  role: string;
  plan_id: string | null;
  plan_name: string | null;
  balance_usd: number;
  current_month_cost: number;
}> {
  const month = new Date().toISOString().slice(0, 7);
  return db
    .prepare(
      `SELECT u.id as user_id, u.username, u.display_name, u.role,
              s.plan_id, p.name as plan_name,
              COALESCE(b.balance_usd, 0) as balance_usd,
              COALESCE(mu.total_cost_usd, 0) as current_month_cost
       FROM users u
       LEFT JOIN user_subscriptions s ON s.user_id = u.id AND s.status = 'active'
       LEFT JOIN billing_plans p ON p.id = s.plan_id
       LEFT JOIN user_balances b ON b.user_id = u.id
       LEFT JOIN monthly_usage mu ON mu.user_id = u.id AND mu.month = ?
       WHERE u.status != 'deleted'
       ORDER BY u.created_at ASC`,
    )
    .all(month) as Array<{
    user_id: string;
    username: string;
    display_name: string;
    role: string;
    plan_id: string | null;
    plan_name: string | null;
    balance_usd: number;
    current_month_cost: number;
  }>;
}

export function getRevenueStats(): {
  totalDeposited: number;
  totalConsumed: number;
  activeSubscriptions: number;
  currentMonthRevenue: number;
} {
  const month = new Date().toISOString().slice(0, 7);
  const deposited = (
    db
      .prepare(
        'SELECT COALESCE(SUM(total_deposited_usd), 0) as total FROM user_balances',
      )
      .get() as { total: number }
  ).total;
  const consumed = (
    db
      .prepare(
        'SELECT COALESCE(SUM(total_consumed_usd), 0) as total FROM user_balances',
      )
      .get() as { total: number }
  ).total;
  const activeSubs = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM user_subscriptions WHERE status = 'active'",
      )
      .get() as { cnt: number }
  ).cnt;
  const monthRevenue = (
    db
      .prepare(
        'SELECT COALESCE(SUM(total_cost_usd), 0) as total FROM monthly_usage WHERE month = ?',
      )
      .get(month) as { total: number }
  ).total;
  return {
    totalDeposited: deposited,
    totalConsumed: consumed,
    activeSubscriptions: activeSubs,
    currentMonthRevenue: monthRevenue,
  };
}

// --- Daily Usage ---

function mapDailyUsageRow(row: Record<string, unknown>): DailyUsage {
  return {
    user_id: String(row.user_id),
    date: String(row.date),
    total_input_tokens: Number(row.total_input_tokens) || 0,
    total_output_tokens: Number(row.total_output_tokens) || 0,
    total_cost_usd: Number(row.total_cost_usd) || 0,
    message_count: Number(row.message_count) || 0,
  };
}

export function incrementDailyUsage(
  userId: string,
  date: string,
  inputTokens: number,
  outputTokens: number,
  costUsd: number,
): void {
  db.prepare(
    `INSERT INTO daily_usage (user_id, date, total_input_tokens, total_output_tokens, total_cost_usd, message_count)
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(user_id, date) DO UPDATE SET
       total_input_tokens = total_input_tokens + excluded.total_input_tokens,
       total_output_tokens = total_output_tokens + excluded.total_output_tokens,
       total_cost_usd = total_cost_usd + excluded.total_cost_usd,
       message_count = message_count + 1`,
  ).run(userId, date, inputTokens, outputTokens, costUsd);
}

export function getDailyUsage(
  userId: string,
  date: string,
): DailyUsage | undefined {
  const row = db
    .prepare('SELECT * FROM daily_usage WHERE user_id = ? AND date = ?')
    .get(userId, date) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return mapDailyUsageRow(row);
}

export function getWeeklyUsageSummary(userId: string): {
  totalCost: number;
  totalTokens: number;
} {
  // Align to calendar week (Monday–Sunday) to match checkQuota() reset logic
  const now = new Date();
  const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon, ...
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const monday = new Date(now);
  monday.setDate(now.getDate() - daysSinceMonday);
  const startDate = monday.toISOString().slice(0, 10);

  const row = db
    .prepare(
      `SELECT COALESCE(SUM(total_cost_usd), 0) as totalCost,
              COALESCE(SUM(total_input_tokens + total_output_tokens), 0) as totalTokens
       FROM daily_usage WHERE user_id = ? AND date >= ?`,
    )
    .get(userId, startDate) as { totalCost: number; totalTokens: number };
  return { totalCost: row.totalCost, totalTokens: row.totalTokens };
}

export function getUserDailyUsageHistory(
  userId: string,
  days = 14,
): DailyUsage[] {
  return (
    db
      .prepare(
        'SELECT * FROM daily_usage WHERE user_id = ? ORDER BY date DESC LIMIT ?',
      )
      .all(userId, days) as Record<string, unknown>[]
  ).map(mapDailyUsageRow);
}

export function getDailyUsageSumForMonth(
  userId: string,
  month: string,
): {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCost: number;
  messageCount: number;
} {
  const startDate = `${month}-01`;
  // End date: first day of next month
  const [y, m] = month.split('-').map(Number);
  const nextMonth =
    m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const endDate = `${nextMonth}-01`;

  const row = db
    .prepare(
      `SELECT COALESCE(SUM(total_input_tokens), 0) as totalInputTokens,
              COALESCE(SUM(total_output_tokens), 0) as totalOutputTokens,
              COALESCE(SUM(total_cost_usd), 0) as totalCost,
              COALESCE(SUM(message_count), 0) as messageCount
       FROM daily_usage WHERE user_id = ? AND date >= ? AND date < ?`,
    )
    .get(userId, startDate, endDate) as {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCost: number;
    messageCount: number;
  };
  return row;
}

export function correctMonthlyUsage(
  userId: string,
  month: string,
  inputTokens: number,
  outputTokens: number,
  costUsd: number,
  messageCount: number,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO monthly_usage (user_id, month, total_input_tokens, total_output_tokens, total_cost_usd, message_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, month) DO UPDATE SET
       total_input_tokens = excluded.total_input_tokens,
       total_output_tokens = excluded.total_output_tokens,
       total_cost_usd = excluded.total_cost_usd,
       message_count = excluded.message_count,
       updated_at = excluded.updated_at`,
  ).run(userId, month, inputTokens, outputTokens, costUsd, messageCount, now);
}

export function getSubscriptionHistory(
  userId: string,
): (UserSubscription & { plan_name: string })[] {
  return (
    db
      .prepare(
        `SELECT s.*, p.name as plan_name FROM user_subscriptions s
         JOIN billing_plans p ON s.plan_id = p.id
         WHERE s.user_id = ?
         ORDER BY s.created_at DESC`,
      )
      .all(userId) as Record<string, unknown>[]
  ).map((row) => ({
    ...mapSubscriptionRow(row),
    plan_name: String(row.plan_name),
  }));
}

export function getRedeemCodeUsageDetails(
  code: string,
): Array<{ user_id: string; username: string; redeemed_at: string }> {
  return db
    .prepare(
      `SELECT rcu.user_id, u.username, rcu.redeemed_at
       FROM redeem_code_usage rcu
       LEFT JOIN users u ON u.id = rcu.user_id
       WHERE rcu.code = ?
       ORDER BY rcu.redeemed_at DESC`,
    )
    .all(code) as Array<{
    user_id: string;
    username: string;
    redeemed_at: string;
  }>;
}

export function getDashboardStats(): {
  activeUsers: number;
  totalUsers: number;
  planDistribution: Array<{ plan_name: string; count: number }>;
  todayCost: number;
  monthCost: number;
  activeSubscriptions: number;
} {
  const today = new Date().toISOString().slice(0, 10);
  const month = new Date().toISOString().slice(0, 7);

  const totalUsers = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM users WHERE status != 'deleted'")
      .get() as { cnt: number }
  ).cnt;

  const activeUsers = (
    db
      .prepare(
        'SELECT COUNT(DISTINCT user_id) as cnt FROM daily_usage WHERE date = ?',
      )
      .get(today) as { cnt: number }
  ).cnt;

  const planDistribution = db
    .prepare(
      `SELECT COALESCE(p.name, '无套餐') as plan_name, COUNT(*) as count
       FROM users u
       LEFT JOIN user_subscriptions s ON s.user_id = u.id AND s.status = 'active'
       LEFT JOIN billing_plans p ON p.id = s.plan_id
       WHERE u.status != 'deleted'
       GROUP BY p.name
       ORDER BY count DESC`,
    )
    .all() as Array<{ plan_name: string; count: number }>;

  const todayCost = (
    db
      .prepare(
        'SELECT COALESCE(SUM(total_cost_usd), 0) as total FROM daily_usage WHERE date = ?',
      )
      .get(today) as { total: number }
  ).total;

  const monthCost = (
    db
      .prepare(
        'SELECT COALESCE(SUM(total_cost_usd), 0) as total FROM monthly_usage WHERE month = ?',
      )
      .get(month) as { total: number }
  ).total;

  const activeSubscriptions = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM user_subscriptions WHERE status = 'active'",
      )
      .get() as { cnt: number }
  ).cnt;

  return {
    activeUsers,
    totalUsers,
    planDistribution,
    todayCost,
    monthCost,
    activeSubscriptions,
  };
}

export function getRevenueTrend(
  months = 6,
): Array<{ month: string; revenue: number; users: number }> {
  return db
    .prepare(
      `SELECT month, SUM(total_cost_usd) as revenue, COUNT(DISTINCT user_id) as users
       FROM monthly_usage
       GROUP BY month
       ORDER BY month DESC
       LIMIT ?`,
    )
    .all(months) as Array<{ month: string; revenue: number; users: number }>;
}

export function batchAssignPlan(
  userIds: string[],
  planId: string,
  actorId: string,
  durationDays?: number,
): number {
  const plan = getBillingPlan(planId);
  if (!plan) throw new Error(`Plan not found: ${planId}`);

  const now = new Date();
  const expiresAt = durationDays
    ? new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString()
    : null;

  let count = 0;
  const txn = db.transaction(() => {
    for (const userId of userIds) {
      // Cancel existing
      db.prepare(
        "UPDATE user_subscriptions SET status = 'cancelled', cancelled_at = ? WHERE user_id = ? AND status = 'active'",
      ).run(now.toISOString(), userId);

      const subId = `sub_${userId}_${Date.now()}_${count}`;
      db.prepare(
        `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, auto_renew, created_at)
         VALUES (?, ?, ?, 'active', ?, ?, 0, ?)`,
      ).run(
        subId,
        userId,
        planId,
        now.toISOString(),
        expiresAt,
        now.toISOString(),
      );

      db.prepare('UPDATE users SET subscription_plan_id = ? WHERE id = ?').run(
        planId,
        userId,
      );

      logBillingAudit('subscription_assigned', userId, actorId, {
        planId,
        planName: plan.name,
        durationDays: durationDays ?? null,
        batch: true,
      });
      count++;
    }
  });
  txn();
  return count;
}

export function getAllPlanSubscriberCounts(): Record<string, number> {
  const rows = db
    .prepare(
      "SELECT plan_id, COUNT(*) as cnt FROM user_subscriptions WHERE status = 'active' GROUP BY plan_id",
    )
    .all() as Array<{ plan_id: string; cnt: number }>;
  const result: Record<string, number> = {};
  for (const row of rows) {
    result[row.plan_id] = row.cnt;
  }
  return result;
}

/**
 * Atomically increment redeem code usage with optimistic locking.
 * Returns true if the increment succeeded (used_count < max_uses).
 */
export function tryIncrementRedeemCodeUsage(
  code: string,
  userId: string,
): boolean {
  const now = new Date().toISOString();
  return db.transaction(() => {
    const result = db
      .prepare(
        'UPDATE redeem_codes SET used_count = used_count + 1 WHERE code = ? AND used_count < max_uses',
      )
      .run(code);
    if (result.changes === 0) return false;
    db.prepare(
      'INSERT INTO redeem_code_usage (code, user_id, redeemed_at) VALUES (?, ?, ?)',
    ).run(code, userId, now);
    return true;
  })();
}

// ─────────────── 数字员工派发台账（agent_task_ledger） ───────────────
//
// 「数字员工团队 → 详情 → 执行记录」此前是前端写死的演示数据（成功率、运行次数、
// 假执行步骤）。合并改版时改成真实台账：只记派发那一刻确实发生的事，
// 完成情况不臆造——用「该会话此后有没有 agent 回复」来推断，界面上如实标注口径。

/** Agent 回复在 messages 表里的 sender 值（见 index.ts 的落库处）。 */
const AGENT_SENDER = 'happyclaw-agent';
/** 系统提示（"服务已重启…"）也带 is_from_me=1，不算 agent 回复，要排除。 */
const SYSTEM_SENDERS = ['system', '__system__'];

export interface AgentTaskLedgerRow {
  id: string;
  owner_user_id: string;
  role_id: string;
  agent_profile_id: string | null;
  task_kind: string;
  goal: string;
  business_object: string | null;
  chat_jid: string | null;
  delivered: number;
  created_at: string;
}

/** 记一条派发（发生在指令送进工作台之后，delivered 表示是否真的送出）。 */
export function createAgentTaskRecord(input: {
  ownerUserId: string;
  roleId: string;
  agentProfileId?: string | null;
  taskKind: string;
  goal: string;
  businessObject?: string | null;
  chatJid?: string | null;
  delivered: boolean;
}): AgentTaskLedgerRow {
  const row: AgentTaskLedgerRow = {
    id: crypto.randomUUID(),
    owner_user_id: input.ownerUserId,
    role_id: input.roleId,
    agent_profile_id: input.agentProfileId ?? null,
    task_kind: input.taskKind,
    goal: input.goal,
    business_object: input.businessObject ?? null,
    chat_jid: input.chatJid ?? null,
    delivered: input.delivered ? 1 : 0,
    created_at: new Date().toISOString(),
  };
  db.prepare(
    `INSERT INTO agent_task_ledger (
       id, owner_user_id, role_id, agent_profile_id, task_kind, goal,
       business_object, chat_jid, delivered, created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id,
    row.owner_user_id,
    row.role_id,
    row.agent_profile_id,
    row.task_kind,
    row.goal,
    row.business_object,
    row.chat_jid,
    row.delivered,
    row.created_at,
  );
  return row;
}

/** 某岗位的派发记录（新的在前）。roleIds 传多个时合并取（合并角色会有别名）。 */
export function listAgentTaskRecords(
  ownerUserId: string,
  roleIds: string[],
  limit = 50,
): AgentTaskLedgerRow[] {
  if (roleIds.length === 0) return [];
  const placeholders = roleIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT * FROM agent_task_ledger
       WHERE owner_user_id = ? AND role_id IN (${placeholders})
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(ownerUserId, ...roleIds, limit) as AgentTaskLedgerRow[];
}

/**
 * 派发之后该会话里是否出现过 agent 回复。
 *
 * 这是"完成情况"的推断口径：指令进了工作台，agent 在同一个会话里回复就说明被处理过。
 * 一条回复只能说明"至少有一件被处理"，所以界面上写的是「已回复」，不写"成功"。
 */
export function hasAgentReplyAfter(
  chatJid: string | null,
  isoTimestamp: string,
): boolean {
  if (!chatJid) return false;
  const placeholders = SYSTEM_SENDERS.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT 1 AS hit FROM messages
       WHERE chat_jid = ? AND timestamp > ? AND is_from_me = 1
         AND sender = ? AND sender NOT IN (${placeholders})
       LIMIT 1`,
    )
    .get(chatJid, isoTimestamp, AGENT_SENDER, ...SYSTEM_SENDERS) as
    | { hit: number }
    | undefined;
  return Boolean(row?.hit);
}

/** 各岗位的专家会议参会次数（按 profile id 统计，来自真实会议记录）。 */
export function countExpertMeetingParticipations(
  ownerUserId: string,
  profileIds: string[],
): Map<string, { count: number; lastAt: string | null }> {
  const result = new Map<string, { count: number; lastAt: string | null }>();
  if (profileIds.length === 0) return result;
  const placeholders = profileIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT p.agent_profile_id AS profile_id,
              COUNT(*) AS count,
              MAX(m.created_at) AS last_at
       FROM expert_meeting_participants p
       JOIN expert_meetings m ON m.id = p.meeting_id
       WHERE m.owner_user_id = ? AND p.agent_profile_id IN (${placeholders})
       GROUP BY p.agent_profile_id`,
    )
    .all(ownerUserId, ...profileIds) as Array<{
    profile_id: string;
    count: number;
    last_at: string | null;
  }>;
  for (const row of rows) {
    result.set(row.profile_id, { count: Number(row.count), lastAt: row.last_at });
  }
  return result;
}

/**
 * Close the database connection.
 * Should be called during graceful shutdown.
 *
 * 与 `initDatabase()` 里的重复-init 清理共用 `releaseCurrentDatabase()`，
 * 保证「关库」只有一套实现（清预编译语句缓存 + 解绑子模块 + 关句柄）。
 */
export function closeDatabase(tenantId?: string): void {
  // 指定租户时只关它；不指定时关全部（停机 / 测试收尾）。
  if (tenantId) {
    releaseTenant(tenantId);
    return;
  }
  releaseCurrentDatabase();
}

/** 该租户库是否已打开（诊断 / 测试用） */
export function isTenantDatabaseOpen(tenantId: string): boolean {
  const conn = _tenantConnections.get(tenantId);
  return Boolean(conn && conn.open);
}

/** 当前已打开连接的租户列表（诊断 / 运维用；A4 的常驻循环遍历它会用到） */
export function listOpenTenantIds(): string[] {
  return [..._tenantConnections.keys()];
}

// =====================================================================
// 积分系统仓储（credit_* 表）。所有积分变更必须走这里的统一事务函数
// applyCreditLedgerChange（或兑换原子占位路径），禁止直接 UPDATE credit_wallets。
// =====================================================================

import type {
  CreditDailyUsage,
  CreditRedeemBatch,
  CreditRedeemCode,
  CreditTransaction,
  CreditWallet,
} from './types.js';

function rowToCreditWallet(row: Record<string, unknown>): CreditWallet {
  return {
    user_id: String(row.org_id),
    org_id: String(row.org_id),
    balance: Number(row.balance),
    granted_balance: Number(row.granted_balance || 0),
    total_granted: Number(row.total_granted),
    total_consumed: Number(row.total_consumed),
    updated_at: String(row.updated_at),
  };
}

/**
 * 钱包主键查询。多席位后钱包键 = org_id；无 org 兼容期键 = user_id
 * （一期口径回落，multiseatEnabled=false 时唯一键型）。
 */
export function getCreditWalletByKey(ownerKey: string): CreditWallet | null {
  const row = db
    .prepare('SELECT * FROM credit_wallets WHERE org_id = ?')
    .get(ownerKey) as Record<string, unknown> | undefined;
  return row ? rowToCreditWallet(row) : null;
}

/** 一期兼容：按 user_id 键读钱包（迁移后多席位用户钱包已挂 org 键）。 */
export function getCreditWallet(userId: string): CreditWallet | null {
  return getCreditWalletByKey(userId);
}

export function getCreditDailyUsage(
  userId: string,
  date: string,
): CreditDailyUsage | null {
  const row = db
    .prepare('SELECT * FROM credit_daily_usage WHERE user_id = ? AND date = ?')
    .get(userId, date) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    user_id: String(row.user_id),
    date: String(row.date),
    peak_credits: Number(row.peak_credits),
    valley_credits: Number(row.valley_credits),
    total_credits: Number(row.total_credits),
    request_count: Number(row.request_count),
    updated_at: String(row.updated_at),
  };
}

export function getCreditTransactionByEventId(
  eventId: string,
): CreditTransaction | null {
  const row = db
    .prepare('SELECT * FROM credit_transactions WHERE event_id = ?')
    .get(eventId) as Record<string, unknown> | undefined;
  return row ? mapCreditTransactionRow(row) : null;
}

function mapCreditTransactionRow(
  row: Record<string, unknown>,
): CreditTransaction {
  return {
    id: Number(row.id),
    event_id: typeof row.event_id === 'string' ? row.event_id : null,
    org_id: typeof row.org_id === 'string' ? row.org_id : null,
    user_id: String(row.user_id),
    type: String(row.type) as CreditTransaction['type'],
    amount: Number(row.amount),
    balance_after: Number(row.balance_after),
    phase:
      row.phase === 'peak' || row.phase === 'valley'
        ? (row.phase as 'peak' | 'valley')
        : null,
    input_tokens: Number(row.input_tokens || 0),
    cached_input_tokens: Number(row.cached_input_tokens || 0),
    output_tokens: Number(row.output_tokens || 0),
    rate_version:
      row.rate_version === null || row.rate_version === undefined
        ? null
        : Number(row.rate_version),
    rate_snapshot:
      typeof row.rate_snapshot === 'string' ? row.rate_snapshot : null,
    credits_input: Number(row.credits_input || 0),
    credits_cached_input: Number(row.credits_cached_input || 0),
    credits_output: Number(row.credits_output || 0),
    reason: String(row.reason ?? ''),
    reference_type:
      typeof row.reference_type === 'string' ? row.reference_type : null,
    reference_id:
      typeof row.reference_id === 'string' ? row.reference_id : null,
    actor_id: typeof row.actor_id === 'string' ? row.actor_id : null,
    created_at: String(row.created_at),
  };
}

export function getCreditTransactions(
  userId: string,
  limit = 50,
  offset = 0,
): { items: CreditTransaction[]; total: number } {
  const total = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM credit_transactions WHERE user_id = ?')
      .get(userId) as { cnt: number }
  ).cnt;
  const rows = db
    .prepare(
      'SELECT * FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    )
    .all(userId, limit, offset) as Record<string, unknown>[];
  return { items: rows.map(mapCreditTransactionRow), total };
}

export interface CreditLedgerChangeParams {
  event_id?: string | null;
  /** 记账归属（org_id；无 org 兼容期 = user_id，一期口径兜底）。 */
  org_id?: string | null;
  user_id: string;
  type: 'usage' | 'redeem' | 'admin_adjust' | 'grant' | 'expire';
  amount: number;
  phase?: 'peak' | 'valley' | null;
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  rate_version?: number | null;
  rate_snapshot?: string | null;
  credits_input?: number;
  credits_cached_input?: number;
  credits_output?: number;
  reason: string;
  reference_type?: string | null;
  reference_id?: string | null;
  actor_id?: string | null;
  created_at?: string;
  /** usage 类型：日汇总归属的上海自然日 */
  daily_date?: string;
  daily_peak?: number;
  daily_valley?: number;
  /** usage 类型：月用量归属的上海自然月 'YYYY-MM'（缺省时引擎层已解析） */
  monthly_month?: string;
}

/**
 * 积分账本统一变更事务（多席位版）：
 * 流水插入（org_id+user_id 双维度）+ 组织钱包 upsert（分账数学）+
 * （usage）日汇总与月用量 upsert。
 *
 * - event_id 幂等：同 eventId 已存在时直接返回已有流水（no-op）。
 * - 正数入账累计 total_granted；负数扣减累计 total_consumed。
 * - 分账数学（红线§8.4，只写死在此事务内，禁止绕行 UPDATE）：
 *   · balance = 充值部分 + granted_balance
 *   · 扣减先扣充值 (balance - granted_balance)，再扣赠送 (granted_balance)
 *   · type='grant'（含免费每日）只增 granted_balance
 *   · type='redeem'/'admin_adjust' 正向入账不动 granted_balance
 *   · type='expire' 恒 -granted_balance 且将其清零
 * - 全部在单个 SQLite 事务内提交。
 */
export function applyCreditLedgerChange(
  params: CreditLedgerChangeParams,
): CreditTransaction {
  const run = db.transaction((p: CreditLedgerChangeParams) => {
    if (p.event_id) {
      const existing = getCreditTransactionByEventId(p.event_id);
      if (existing) return existing;
    }
    const now = p.created_at || new Date().toISOString();
    // 钱包键：显式 org_id > 一期 user_id 兜底
    const walletKey = p.org_id ?? p.user_id;
    const walletRow = db
      .prepare('SELECT * FROM credit_wallets WHERE org_id = ?')
      .get(walletKey) as Record<string, unknown> | undefined;
    const before = walletRow ? Number(walletRow.balance) : 0;
    const beforeGranted = walletRow
      ? Number(walletRow.granted_balance || 0)
      : 0;
    const amount = Number(p.amount);
    const after = before + amount;

    // --- 分账数学（唯一实现点） ---
    let grantedAfter = beforeGranted;
    if (p.type === 'grant') {
      // 赠送只增 granted
      grantedAfter = beforeGranted + Math.max(0, amount);
    } else if (p.type === 'expire') {
      // 作废恒清零（amount 应 = -beforeGranted，由调用方保证；此处防御性取清零）
      grantedAfter = 0;
    } else if (amount < 0) {
      // 扣减：先扣充值 (balance - granted)，再扣赠送
      const paidPart = Math.max(0, before - beforeGranted);
      const deduct = Math.abs(amount);
      const fromPaid = Math.min(paidPart, deduct);
      grantedAfter = beforeGranted - (deduct - fromPaid);
      if (grantedAfter < 0) grantedAfter = 0;
    }
    // redeem/admin_adjust 正向入账：granted 不动

    const grantedBeforeTotal = walletRow
      ? Number(walletRow.total_granted)
      : 0;
    const consumedBeforeTotal = walletRow
      ? Number(walletRow.total_consumed)
      : 0;
    const insert = db
      .prepare(
        `INSERT INTO credit_transactions (
          event_id, org_id, user_id, type, amount, balance_after, phase,
          input_tokens, cached_input_tokens, output_tokens,
          rate_version, rate_snapshot,
          credits_input, credits_cached_input, credits_output,
          reason, reference_type, reference_id, actor_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.event_id ?? null,
        walletKey,
        p.user_id,
        p.type,
        amount,
        after,
        p.phase ?? null,
        p.input_tokens ?? 0,
        p.cached_input_tokens ?? 0,
        p.output_tokens ?? 0,
        p.rate_version ?? null,
        p.rate_snapshot ?? null,
        p.credits_input ?? 0,
        p.credits_cached_input ?? 0,
        p.credits_output ?? 0,
        p.reason,
        p.reference_type ?? null,
        p.reference_id ?? null,
        p.actor_id ?? null,
        now,
      );
    db.prepare(
      `INSERT INTO credit_wallets (org_id, balance, granted_balance, total_granted, total_consumed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(org_id) DO UPDATE SET
         balance = excluded.balance,
         granted_balance = excluded.granted_balance,
         total_granted = excluded.total_granted,
         total_consumed = excluded.total_consumed,
         updated_at = excluded.updated_at`,
    ).run(
      walletKey,
      after,
      grantedAfter,
      amount > 0 ? grantedBeforeTotal + amount : grantedBeforeTotal,
      amount < 0 ? consumedBeforeTotal - amount : consumedBeforeTotal,
      now,
    );
    if (p.type === 'usage' && p.daily_date) {
      db.prepare(
        `INSERT INTO credit_daily_usage (user_id, date, peak_credits, valley_credits, total_credits, request_count, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
           peak_credits = peak_credits + excluded.peak_credits,
           valley_credits = valley_credits + excluded.valley_credits,
           total_credits = total_credits + excluded.total_credits,
           request_count = request_count + 1,
           updated_at = excluded.updated_at`,
      ).run(
        p.user_id,
        p.daily_date,
        p.daily_peak ?? 0,
        p.daily_valley ?? 0,
        Math.abs(amount),
        now,
      );
      // 席位月用量 upsert（键 org_id+user_id+月份；org_id 缺省=一期口径不写月表）
      const monthKey =
        p.monthly_month ??
        (p.daily_date.length >= 7 ? p.daily_date.slice(0, 7) : null);
      if (walletKey !== p.user_id && monthKey) {
        db.prepare(
          `INSERT INTO credit_monthly_usage (org_id, user_id, month, credits_used, request_count, updated_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(org_id, user_id, month) DO UPDATE SET
             credits_used = credits_used + excluded.credits_used,
             request_count = request_count + 1,
             updated_at = excluded.updated_at`,
        ).run(walletKey, p.user_id, monthKey, Math.abs(amount), now);
      }
    }
    const row = db
      .prepare('SELECT * FROM credit_transactions WHERE id = ?')
      .get(Number(insert.lastInsertRowid)) as Record<string, unknown>;
    return mapCreditTransactionRow(row);
  });
  return run(params);
}

// --- 兑换码批次/码仓储 ---

function mapBatchRow(row: Record<string, unknown>): CreditRedeemBatch {
  return {
    id: String(row.id),
    face_value: Number(row.face_value),
    quantity: Number(row.quantity),
    note: String(row.note ?? ''),
    created_by: String(row.created_by),
    created_at: String(row.created_at),
  };
}

function mapCodeRow(row: Record<string, unknown>): CreditRedeemCode {
  return {
    code: String(row.code),
    batch_id: String(row.batch_id),
    face_value: Number(row.face_value),
    status: String(row.status) as CreditRedeemCode['status'],
    expires_at: String(row.expires_at),
    redeemed_by: typeof row.redeemed_by === 'string' ? row.redeemed_by : null,
    redeemed_at: typeof row.redeemed_at === 'string' ? row.redeemed_at : null,
    created_at: String(row.created_at),
  };
}

export function insertCreditRedeemBatch(
  batch: CreditRedeemBatch,
  codes: Array<Pick<CreditRedeemCode, 'code' | 'expires_at'>>,
): void {
  const run = db.transaction(
    (b: CreditRedeemBatch, list: Array<{ code: string; expires_at: string }>) => {
      db.prepare(
        'INSERT INTO credit_redeem_batches (id, face_value, quantity, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(b.id, b.face_value, b.quantity, b.note, b.created_by, b.created_at);
      const stmt = db.prepare(
        'INSERT INTO credit_redeem_codes (code, batch_id, face_value, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const item of list) {
        stmt.run(item.code, b.id, b.face_value, 'unused', item.expires_at, b.created_at);
      }
    },
  );
  run(batch, codes);
}

export function listCreditRedeemBatches(limit = 100): Array<
  CreditRedeemBatch & {
    used_count: number;
    voided_count: number;
    expired_count: number;
    unused_count: number;
  }
> {
  const rows = db
    .prepare(
      `SELECT b.*,
        SUM(CASE WHEN c.status = 'used' THEN 1 ELSE 0 END) AS used_count,
        SUM(CASE WHEN c.status = 'voided' THEN 1 ELSE 0 END) AS voided_count,
        SUM(CASE WHEN c.status = 'unused' AND c.expires_at <= ? THEN 1 ELSE 0 END) AS expired_count,
        SUM(CASE WHEN c.status = 'unused' AND c.expires_at > ? THEN 1 ELSE 0 END) AS unused_count
       FROM credit_redeem_batches b
       LEFT JOIN credit_redeem_codes c ON c.batch_id = b.id
       GROUP BY b.id
       ORDER BY b.created_at DESC
       LIMIT ?`,
    )
    .all(new Date().toISOString(), new Date().toISOString(), limit) as Array<
    Record<string, unknown>
  >;
  return rows.map((row) => ({
    ...mapBatchRow(row),
    used_count: Number(row.used_count || 0),
    voided_count: Number(row.voided_count || 0),
    expired_count: Number(row.expired_count || 0),
    unused_count: Number(row.unused_count || 0),
  }));
}

export function getCreditRedeemBatch(batchId: string): CreditRedeemBatch | null {
  const row = db
    .prepare('SELECT * FROM credit_redeem_batches WHERE id = ?')
    .get(batchId) as Record<string, unknown> | undefined;
  return row ? mapBatchRow(row) : null;
}

export function listCreditRedeemCodesByBatch(batchId: string): CreditRedeemCode[] {
  const rows = db
    .prepare(
      'SELECT * FROM credit_redeem_codes WHERE batch_id = ? ORDER BY rowid ASC',
    )
    .all(batchId) as Record<string, unknown>[];
  return rows.map(mapCodeRow);
}

export function getCreditRedeemCode(code: string): CreditRedeemCode | null {
  const row = db
    .prepare('SELECT * FROM credit_redeem_codes WHERE code = ?')
    .get(code) as Record<string, unknown> | undefined;
  return row ? mapCodeRow(row) : null;
}

/**
 * 兑换原子占位：UPDATE ... WHERE status='unused' 并检查 changes。
 * changes === 0 表示并发被抢先/状态不符。
 */
export function occupyCreditRedeemCode(
  code: string,
  userId: string,
  redeemedAt: string,
): boolean {
  const result = db
    .prepare(
      "UPDATE credit_redeem_codes SET status = 'used', redeemed_by = ?, redeemed_at = ? WHERE code = ? AND status = 'unused'",
    )
    .run(userId, redeemedAt, code);
  return result.changes === 1;
}

export function voidCreditRedeemCode(code: string): boolean {
  const result = db
    .prepare(
      "UPDATE credit_redeem_codes SET status = 'voided' WHERE code = ? AND status = 'unused'",
    )
    .run(code);
  return result.changes === 1;
}

export function listCreditRedeemRecords(
  query: { batchId?: string; userId?: string; limit?: number; offset?: number } = {},
): {
  items: Array<{
    code: string;
    batch_id: string;
    face_value: number;
    redeemed_by: string;
    redeemed_at: string;
    note: string;
    username: string | null;
  }>;
  total: number;
} {
  const conditions: string[] = ["c.status = 'used'"];
  const params: unknown[] = [];
  if (query.batchId) {
    conditions.push('c.batch_id = ?');
    params.push(query.batchId);
  }
  if (query.userId) {
    conditions.push('c.redeemed_by = ?');
    params.push(query.userId);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM credit_redeem_codes c ${where}`,
      )
      .get(...params) as { cnt: number }
  ).cnt;
  const rows = db
    .prepare(
      `SELECT c.code, c.batch_id, c.face_value, c.redeemed_by, c.redeemed_at, b.note,
              u.username AS username
       FROM credit_redeem_codes c
       JOIN credit_redeem_batches b ON b.id = c.batch_id
       LEFT JOIN users u ON u.id = c.redeemed_by
       ${where}
       ORDER BY c.redeemed_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, query.limit ?? 100, query.offset ?? 0) as Array<
    Record<string, unknown>
  >;
  return {
    items: rows.map((row) => ({
      code: String(row.code),
      batch_id: String(row.batch_id),
      face_value: Number(row.face_value),
      redeemed_by: String(row.redeemed_by),
      redeemed_at: String(row.redeemed_at),
      note: String(row.note ?? ''),
      username: typeof row.username === 'string' ? row.username : null,
    })),
    total,
  };
}

// --- 积分报表聚合 ---

export function creditDailyUsageRows(
  from: string,
  to: string,
  userId?: string,
): Array<{
  user_id: string;
  username: string | null;
  date: string;
  peak_credits: number;
  valley_credits: number;
  total_credits: number;
  request_count: number;
}> {
  const params: unknown[] = [from, to];
  let filter = '';
  if (userId) {
    filter = ' AND d.user_id = ?';
    params.push(userId);
  }
  const rows = db
    .prepare(
      `SELECT d.user_id, u.username, d.date, d.peak_credits, d.valley_credits, d.total_credits, d.request_count
       FROM credit_daily_usage d
       LEFT JOIN users u ON u.id = d.user_id
       WHERE d.date >= ? AND d.date <= ?${filter}
       ORDER BY d.date DESC, d.total_credits DESC
       LIMIT 1000`,
    )
    .all(...params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    user_id: String(row.user_id),
    username: typeof row.username === 'string' ? row.username : null,
    date: String(row.date),
    peak_credits: Number(row.peak_credits),
    valley_credits: Number(row.valley_credits),
    total_credits: Number(row.total_credits),
    request_count: Number(row.request_count),
  }));
}

export function creditCustomerSummaries(today: string): Array<{
  user_id: string;
  username: string;
  display_name: string;
  role: string;
  status: string;
  created_at: string;
  balance: number;
  total_granted: number;
  total_consumed: number;
  today_used: number;
  last_usage_at: string | null;
}> {
  const rows = db
    .prepare(
      `SELECT u.id AS user_id, u.username, u.display_name, u.role, u.status, u.created_at,
              COALESCE(w.balance, 0) AS balance,
              COALESCE(w.total_granted, 0) AS total_granted,
              COALESCE(w.total_consumed, 0) AS total_consumed,
              COALESCE(d.total_credits, 0) AS today_used,
              (SELECT MAX(t.created_at) FROM credit_transactions t WHERE t.user_id = u.id AND t.type = 'usage') AS last_usage_at
       FROM users u
       LEFT JOIN credit_wallets w ON w.org_id = COALESCE(u.org_id, u.id)
       LEFT JOIN credit_daily_usage d ON d.user_id = u.id AND d.date = ?
       WHERE u.deleted_at IS NULL AND u.role != 'admin'
       ORDER BY u.created_at DESC`,
    )
    .all(today) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    user_id: String(row.user_id),
    username: String(row.username),
    display_name: String(row.display_name ?? ''),
    role: String(row.role),
    status: String(row.status),
    created_at: String(row.created_at),
    balance: Number(row.balance),
    total_granted: Number(row.total_granted),
    total_consumed: Number(row.total_consumed),
    today_used: Number(row.today_used),
    last_usage_at:
      typeof row.last_usage_at === 'string' ? row.last_usage_at : null,
  }));
}

// --- 低余额告警跟进标记 ---

export function getCreditAlertHandled(
  userId: string,
): { handled_by: string; note: string | null; handled_at: string } | null {
  const row = db
    .prepare('SELECT * FROM credit_alert_handled WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    handled_by: String(row.handled_by),
    note: typeof row.note === 'string' ? row.note : null,
    handled_at: String(row.handled_at),
  };
}

export function upsertCreditAlertHandled(
  userId: string,
  handledBy: string,
  note: string | null,
): void {
  db.prepare(
    `INSERT INTO credit_alert_handled (user_id, handled_by, note, handled_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       handled_by = excluded.handled_by,
       note = excluded.note,
       handled_at = excluded.handled_at`,
  ).run(userId, handledBy, note, new Date().toISOString());
}

export function listCreditAlertHandled(): Map<
  string,
  { handled_by: string; note: string | null; handled_at: string }
> {
  const rows = db
    .prepare('SELECT * FROM credit_alert_handled')
    .all() as Array<Record<string, unknown>>;
  const map = new Map<
    string,
    { handled_by: string; note: string | null; handled_at: string }
  >();
  for (const row of rows) {
    map.set(String(row.user_id), {
      handled_by: String(row.handled_by),
      note: typeof row.note === 'string' ? row.note : null,
      handled_at: String(row.handled_at),
    });
  }
  return map;
}

// =====================================================================
// 多席位组织仓储（client_orgs / org_plan_events / credit_monthly_usage /
// customs_unlocks）。org 口径判定统一走 orgs/org-context.ts，
// 此处只做纯仓储读写。
// =====================================================================

import type {
  ClientOrg,
  CreditMonthlyUsage,
  OrgPlan,
  OrgPlanEvent,
  OrgStatus,
} from './types.js';

function rowToOrgPlanEvent(row: Record<string, unknown>): OrgPlanEvent {
  return {
    id: Number(row.id),
    org_id: String(row.org_id),
    action: String(row.action) as OrgPlanEvent['action'],
    before_plan:
      typeof row.before_plan === 'string' ? row.before_plan : null,
    after_plan: typeof row.after_plan === 'string' ? row.after_plan : null,
    before_valid_to:
      typeof row.before_valid_to === 'string' ? row.before_valid_to : null,
    after_valid_to:
      typeof row.after_valid_to === 'string' ? row.after_valid_to : null,
    note: typeof row.note === 'string' ? row.note : null,
    created_by: String(row.created_by),
    created_at: String(row.created_at),
  };
}

function rowToClientOrgRepo(row: Record<string, unknown>): ClientOrg {
  return {
    id: String(row.id),
    name: String(row.name),
    owner_user_id: String(row.owner_user_id),
    plan: String(row.plan) as OrgPlan,
    extra_seats: Number(row.extra_seats || 0),
    valid_from: typeof row.valid_from === 'string' ? row.valid_from : null,
    valid_to: typeof row.valid_to === 'string' ? row.valid_to : null,
    status: String(row.status) as OrgStatus,
    status_changed_at:
      typeof row.status_changed_at === 'string' ? row.status_changed_at : null,
    crm_sharing_enabled: Number(row.crm_sharing_enabled ?? 1),
    gift_covered_until:
      typeof row.gift_covered_until === 'string' ? row.gift_covered_until : null,
    gift_seats_basis: Number(row.gift_seats_basis || 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function insertClientOrg(org: ClientOrg): void {
  db.prepare(
    `INSERT INTO client_orgs (
      id, name, owner_user_id, plan, extra_seats, valid_from, valid_to,
      status, status_changed_at, crm_sharing_enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    org.id,
    org.name,
    org.owner_user_id,
    org.plan,
    org.extra_seats,
    org.valid_from,
    org.valid_to,
    org.status,
    org.status_changed_at,
    org.crm_sharing_enabled,
    org.created_at,
    org.updated_at,
  );
}

export function getClientOrgById(orgId: string): ClientOrg | null {
  const row = db
    .prepare('SELECT * FROM client_orgs WHERE id = ?')
    .get(orgId) as Record<string, unknown> | undefined;
  return row ? rowToClientOrgRepo(row) : null;
}

export function getClientOrgByOwner(userId: string): ClientOrg | null {
  const row = db
    .prepare('SELECT * FROM client_orgs WHERE owner_user_id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  return row ? rowToClientOrgRepo(row) : null;
}

export function updateClientOrgFields(
  orgId: string,
  fields: Partial<
    Pick<
      ClientOrg,
      | 'name'
      | 'plan'
      | 'extra_seats'
      | 'valid_from'
      | 'valid_to'
      | 'status'
      | 'status_changed_at'
      | 'crm_sharing_enabled'
    >
  > &
    Record<string, unknown>,
): void {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return;
  const sets = entries.map(([k]) => `${k} = ?`).join(', ');
  db.prepare(
    `UPDATE client_orgs SET ${sets}, updated_at = ? WHERE id = ?`,
  ).run(...entries.map(([, v]) => v), new Date().toISOString(), orgId);
}

export function listClientOrgs(): ClientOrg[] {
  const rows = db
    .prepare('SELECT * FROM client_orgs ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToClientOrgRepo);
}

/** 到期状态机扫描：status=from 且 valid_to 已过 threshold 的组织。 */
export function listClientOrgsForStatusTransition(
  from: OrgStatus,
  validToBefore: string,
): ClientOrg[] {
  const rows = db
    .prepare(
      `SELECT * FROM client_orgs WHERE status = ? AND valid_to IS NOT NULL AND valid_to < ?`,
    )
    .all(from, validToBefore) as Array<Record<string, unknown>>;
  return rows.map(rowToClientOrgRepo);
}

export function insertOrgPlanEvent(event: Omit<OrgPlanEvent, 'id'>): void {
  db.prepare(
    `INSERT INTO org_plan_events (
      org_id, action, before_plan, after_plan, before_valid_to, after_valid_to,
      note, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.org_id,
    event.action,
    event.before_plan,
    event.after_plan,
    event.before_valid_to,
    event.after_valid_to,
    event.note,
    event.created_by,
    event.created_at,
  );
}

export function listOrgPlanEvents(
  orgId: string,
  limit = 100,
): OrgPlanEvent[] {
  const rows = db
    .prepare(
      'SELECT * FROM org_plan_events WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    )
    .all(orgId, limit) as Array<Record<string, unknown>>;
  return rows.map(rowToOrgPlanEvent);
}

export function getCreditMonthlyUsage(
  orgId: string,
  userId: string,
  month: string,
): CreditMonthlyUsage | null {
  const row = db
    .prepare(
      'SELECT * FROM credit_monthly_usage WHERE org_id = ? AND user_id = ? AND month = ?',
    )
    .get(orgId, userId, month) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    org_id: String(row.org_id),
    user_id: String(row.user_id),
    month: String(row.month),
    credits_used: Number(row.credits_used || 0),
    request_count: Number(row.request_count || 0),
    updated_at: String(row.updated_at),
  };
}

/** 组织内全部成员的当月用量（org_owner 报表用）。 */
export function listCreditMonthlyUsageByOrg(
  orgId: string,
  month: string,
): CreditMonthlyUsage[] {
  const rows = db
    .prepare(
      'SELECT * FROM credit_monthly_usage WHERE org_id = ? AND month = ? ORDER BY credits_used DESC',
    )
    .all(orgId, month) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    org_id: String(row.org_id),
    user_id: String(row.user_id),
    month: String(row.month),
    credits_used: Number(row.credits_used || 0),
    request_count: Number(row.request_count || 0),
    updated_at: String(row.updated_at),
  }));
}

export function setUserOrg(
  userId: string,
  orgId: string | null,
  orgRole: string | null,
): void {
  db.prepare('UPDATE users SET org_id = ?, org_role = ?, updated_at = ? WHERE id = ?').run(
    orgId,
    orgRole,
    new Date().toISOString(),
    userId,
  );
}

/** 组织成员列表（含 owner；org_owner 管理页用）。 */
export function listOrgMembers(orgId: string): Array<{
  user_id: string;
  username: string;
  display_name: string;
  org_role: string | null;
  status: string;
  created_at: string;
}> {
  const rows = db
    .prepare(
      'SELECT id, username, display_name, org_role, status, created_at FROM users WHERE org_id = ? ORDER BY created_at ASC',
    )
    .all(orgId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    user_id: String(row.id),
    username: String(row.username),
    display_name: String(row.display_name ?? ''),
    org_role: typeof row.org_role === 'string' ? row.org_role : null,
    status: String(row.status),
    created_at: String(row.created_at),
  }));
}

/** 组织钱包流水（org 总账；org_owner 视图）。 */
export function getCreditTransactionsByOrg(
  orgId: string,
  limit = 50,
  offset = 0,
): { items: CreditTransaction[]; total: number } {
  const total = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM credit_transactions WHERE org_id = ?')
      .get(orgId) as { cnt: number }
  ).cnt;
  const rows = db
    .prepare(
      'SELECT * FROM credit_transactions WHERE org_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',
    )
    .all(orgId, limit, offset) as Array<Record<string, unknown>>;
  return { items: rows.map(mapCreditTransactionRow), total };
}

/** CRM 共享列（P0-10）：crm_customers.org_shared。 */
export function setCrmCustomerShared(
  customerId: string,
  shared: boolean,
): void {
  db.prepare(
    'UPDATE crm_customers SET org_shared = ?, updated_at = ? WHERE id = ?',
  ).run(shared ? 1 : 0, new Date().toISOString(), customerId);
}

