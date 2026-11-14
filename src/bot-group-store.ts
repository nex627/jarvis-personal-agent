/**
 * Bot 群聊存储层。表结构与 CRUD 独立于 db.ts 管理，只通过 getDb() 拿连接。
 * 惰性建表：首次被 store / orchestrator 调用时幂等创建，不影响主启动流程。
 */
import { randomUUID } from 'node:crypto';
import { getDb } from './db.js';
import { DEFAULT_TENANT_ID, currentTenant } from './tenant-context.js';
import type {
  AgentModelBinding,
  BotGroup,
  BotGroupAttachment,
  BotGroupMember,
  BotGroupMessage,
  BotGroupTurn,
} from './bot-group-types.js';

/**
 * 已建过表的租户集合。
 *
 * 🔴 不能是模块级单个布尔：这些表**只在本文档里建**（db.ts 的建库流程没有它们），
 * 而 getDb() 是按当前租户解析连接。用单个 `schemaEnsured` 时，第一个访问的租户
 * 建完表就置 true —— **SaaS 下其余所有租户的库永远缺表**，之后任何 Bot 群操作
 * 都是 `no such table: bot_groups`（实测复现：A 建表后 B 库确实没有该表）。
 *
 * 键用 `currentTenant() ?? DEFAULT_TENANT_ID` 与 getDb() 的解析保持一致
 * （saas 无上下文时 getDb 会先 fail-closed 抛错，走不到置位）。
 */
const schemaEnsuredTenants = new Set<string>();

export function ensureBotGroupSchema(): void {
  const tenantId = currentTenant() ?? DEFAULT_TENANT_ID;
  if (schemaEnsuredTenants.has(tenantId)) return;
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_model_bindings (
      profile_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      base_url TEXT,
      api_key TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_groups (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_groups_owner
      ON bot_groups(owner_user_id, status);

    CREATE TABLE IF NOT EXISTS bot_group_members (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      model TEXT,
      role TEXT NOT NULL DEFAULT '',
      is_host INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      UNIQUE(group_id, profile_id)
    );
    CREATE INDEX IF NOT EXISTS idx_bgm_group ON bot_group_members(group_id);

    CREATE TABLE IF NOT EXISTS bot_group_turns (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      request TEXT NOT NULL,
      context TEXT,
      moderator_profile_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      conclusion TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      error TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bgt_group ON bot_group_turns(group_id, created_at);

    CREATE TABLE IF NOT EXISTS bot_group_messages (
      id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      actor_profile_id TEXT NOT NULL,
      target_member_id TEXT,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      seq INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(turn_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_bgm_msg_turn ON bot_group_messages(turn_id, seq);

    CREATE TABLE IF NOT EXISTS bot_group_attachments (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      kind TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      text_content TEXT,
      text_truncated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bga_group
      ON bot_group_attachments(group_id, created_at);
  `);
  // 后加列：老库的 bot_group_turns 没有 attachment_ids，补上；已存在时 ALTER 会抛，
  // 幂等地吞掉。这里不能用 IF NOT EXISTS（SQLite 的 ADD COLUMN 不支持）。
  try {
    db.exec('ALTER TABLE bot_group_turns ADD COLUMN attachment_ids TEXT');
  } catch {
    /* 列已存在 */
  }
  schemaEnsuredTenants.add(tenantId);
}

/** 落库时存 JSON 字符串，读出来还原成 id 数组——上层不必关心存储格式。 */
function parseAttachmentIds(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function hydrateTurn(row: BotGroupTurn & { attachment_ids?: unknown }): BotGroupTurn {
  return { ...row, attachment_ids: parseAttachmentIds(row.attachment_ids) };
}

function now(): string {
  return new Date().toISOString();
}

// ─── Agent 模型绑定 ───────────────────────────────────────────

export function getAgentModelBinding(
  profileId: string,
): AgentModelBinding | undefined {
  ensureBotGroupSchema();
  const row = getDb()
    .prepare(
      `SELECT profile_id AS profile_id, model, base_url, api_key, updated_at
       FROM agent_model_bindings WHERE profile_id = ?`,
    )
    .get(profileId) as AgentModelBinding | undefined;
  return row;
}

export function setAgentModelBinding(binding: {
  profile_id: string;
  model: string;
  base_url?: string;
  api_key?: string;
}): void {
  ensureBotGroupSchema();
  getDb()
    .prepare(
      `INSERT INTO agent_model_bindings (profile_id, model, base_url, api_key, updated_at)
       VALUES (@profile_id, @model, @base_url, @api_key, @updated_at)
       ON CONFLICT(profile_id) DO UPDATE SET
         model = excluded.model,
         base_url = excluded.base_url,
         api_key = excluded.api_key,
         updated_at = excluded.updated_at`,
    )
    .run({
      profile_id: binding.profile_id,
      model: binding.model,
      base_url: binding.base_url ?? null,
      api_key: binding.api_key ?? null,
      updated_at: now(),
    });
}

// ─── 团队 CRUD ────────────────────────────────────────────────

export function createBotGroup(input: {
  owner_user_id: string;
  name: string;
  description?: string;
}): BotGroup {
  ensureBotGroupSchema();
  const ts = now();
  const group: BotGroup = {
    id: randomUUID(),
    owner_user_id: input.owner_user_id,
    name: input.name,
    description: input.description ?? '',
    status: 'active',
    created_at: ts,
    updated_at: ts,
  };
  getDb()
    .prepare(
      `INSERT INTO bot_groups (id, owner_user_id, name, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      group.id,
      group.owner_user_id,
      group.name,
      group.description,
      group.status,
      group.created_at,
      group.updated_at,
    );
  return group;
}

export function listBotGroups(ownerUserId: string): BotGroup[] {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, owner_user_id AS owner_user_id, name, description, status, created_at, updated_at
       FROM bot_groups WHERE owner_user_id = ? AND status = 'active'
       ORDER BY created_at DESC`,
    )
    .all(ownerUserId) as BotGroup[];
}

export function getBotGroup(id: string): BotGroup | undefined {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, owner_user_id AS owner_user_id, name, description, status, created_at, updated_at
       FROM bot_groups WHERE id = ?`,
    )
    .get(id) as BotGroup | undefined;
}

export function archiveBotGroup(id: string): void {
  ensureBotGroupSchema();
  getDb()
    .prepare(
      `UPDATE bot_groups SET status = 'archived', updated_at = ? WHERE id = ?`,
    )
    .run(now(), id);
}

export function renameBotGroup(id: string, name: string): void {
  ensureBotGroupSchema();
  getDb()
    .prepare(`UPDATE bot_groups SET name = ?, updated_at = ? WHERE id = ?`)
    .run(name, now(), id);
}

// ─── 团队内 Bot 成员 ─────────────────────────────────────────

export function addMember(input: {
  group_id: string;
  profile_id: string;
  model?: string;
  role?: string;
  is_host?: boolean;
  sort_order?: number;
}): BotGroupMember {
  ensureBotGroupSchema();
  const maxOrder = getDb()
    .prepare(
      `SELECT COALESCE(MAX(sort_order), 0) AS m FROM bot_group_members WHERE group_id = ?`,
    )
    .get(input.group_id) as { m: number };
  const member: BotGroupMember = {
    id: randomUUID(),
    group_id: input.group_id,
    profile_id: input.profile_id,
    model: input.model,
    role: input.role ?? '',
    is_host: input.is_host ? 1 : 0,
    sort_order: input.sort_order ?? maxOrder.m + 1,
    status: 'active',
    created_at: now(),
  };
  getDb()
    .prepare(
      `INSERT INTO bot_group_members (id, group_id, profile_id, model, role, is_host, sort_order, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      member.id,
      member.group_id,
      member.profile_id,
      member.model ?? null,
      member.role,
      member.is_host,
      member.sort_order,
      member.status,
      member.created_at,
    );
  return member;
}

/**
 * 把成员从一个 profile 换到另一个（角色合并时用）。
 *
 * 合并后同一个人只该有一个身份：老群里存的 expert-* 成员要换成对应的数字员工岗位。
 * 目标岗位已在同一群里时（同一人两份成员）不能硬改——UNIQUE(group_id, profile_id)
 * 会冲突——直接把旧的停用，避免群里出现两个"同一个人"。
 * 返回 { moved, dropped } 分别是换岗与去重的行数。
 */
export function reassignMemberProfile(
  fromProfileId: string,
  toProfileId: string,
  ownerUserId: string,
): { moved: number; dropped: number } {
  ensureBotGroupSchema();
  const db = getDb();
  const groups = db
    .prepare('SELECT id FROM bot_groups WHERE owner_user_id = ?')
    .all(ownerUserId) as Array<{ id: string }>;
  let moved = 0;
  let dropped = 0;
  const tx = db.transaction(() => {
    for (const group of groups) {
      const alreadyThere = getMembersByProfile(group.id, toProfileId);
      const upd = alreadyThere
        ? db
            .prepare(
              `UPDATE bot_group_members SET status = 'disabled'
               WHERE group_id = ? AND profile_id = ? AND status = 'active'`,
            )
            .run(group.id, fromProfileId)
        : db
            .prepare(
              `UPDATE bot_group_members SET profile_id = ?
               WHERE group_id = ? AND profile_id = ? AND status = 'active'`,
            )
            .run(toProfileId, group.id, fromProfileId);
      if (alreadyThere) dropped += upd.changes;
      else moved += upd.changes;
    }
  });
  tx();
  return { moved, dropped };
}

export function listMembers(groupId: string): BotGroupMember[] {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, group_id AS group_id, profile_id AS profile_id, model, role, is_host AS is_host,
              sort_order AS sort_order, status AS status, created_at AS created_at
       FROM bot_group_members WHERE group_id = ? AND status = 'active'
       ORDER BY sort_order ASC`,
    )
    .all(groupId) as BotGroupMember[];
}

export function getMembersByProfile(
  groupId: string,
  profileId: string,
): BotGroupMember | undefined {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, group_id AS group_id, profile_id AS profile_id, model, role, is_host AS is_host,
              sort_order AS sort_order, status AS status, created_at AS created_at
       FROM bot_group_members WHERE group_id = ? AND profile_id = ? AND status = 'active'`,
    )
    .get(groupId, profileId) as BotGroupMember | undefined;
}

/**
 * 停用团队成员。归属校验写在 UPDATE 条件里：只有成员所属团队归 ownerUserId 时才生效，
 * 避免按 memberId 直接改写他人团队的成员。返回是否真的改动了行。
 */
export function removeMember(memberId: string, ownerUserId: string): boolean {
  ensureBotGroupSchema();
  const r = getDb()
    .prepare(
      `UPDATE bot_group_members SET status = 'disabled'
       WHERE id = ?
         AND group_id IN (SELECT id FROM bot_groups WHERE owner_user_id = ?)`,
    )
    .run(memberId, ownerUserId);
  return r.changes > 0;
}

/**
 * 设置/转让主持人。归属校验与 removeMember 相同：成员必须属于 ownerUserId 名下的团队。
 * 设为主持人时先清掉同团队原有主持人，保证「一组至多一名主持人」不变式；取消主持人
 * （isHost=false）允许执行，但发起讨论仍要求团队保留一名主持人。
 * 返回是否真的改动了行（不存在与无权限同样返回 false，由路由统一转 404）。
 */
export function setMemberHost(
  memberId: string,
  ownerUserId: string,
  isHost: boolean,
): boolean {
  ensureBotGroupSchema();
  const db = getDb();
  const member = db
    .prepare(
      `SELECT m.id, m.group_id FROM bot_group_members AS m
       JOIN bot_groups AS g ON g.id = m.group_id
       WHERE m.id = ? AND g.owner_user_id = ? AND m.status = 'active'`,
    )
    .get(memberId, ownerUserId) as { id: string; group_id: string } | undefined;
  if (!member) return false;
  db.transaction(() => {
    if (isHost) {
      db.prepare(
        `UPDATE bot_group_members SET is_host = 0 WHERE group_id = ? AND is_host = 1`,
      ).run(member.group_id);
    }
    db.prepare(`UPDATE bot_group_members SET is_host = ? WHERE id = ?`).run(
      isHost ? 1 : 0,
      memberId,
    );
  })();
  return true;
}

/**
 * 改成员的角色标签（讨论流里显示的名字）。归属校验与 setMemberHost 相同：成员必须
 * 属于 ownerUserId 名下的团队；不存在与无权限同样返回 false，由路由统一转 404。
 * 空标签由路由拦下——否则讨论流里会退化成裸 profile id。
 */
export function updateMemberRole(
  memberId: string,
  ownerUserId: string,
  role: string,
): boolean {
  ensureBotGroupSchema();
  const r = getDb()
    .prepare(
      `UPDATE bot_group_members SET role = ?
       WHERE id = ? AND status = 'active'
         AND group_id IN (SELECT id FROM bot_groups WHERE owner_user_id = ?)`,
    )
    .run(role, memberId, ownerUserId);
  return r.changes > 0;
}

// ─── 群任务（讨论运行） ──────────────────────────────────────

export function createTurn(input: {
  group_id: string;
  request: string;
  context?: string;
  moderator_profile_id: string;
  attachment_ids?: string[];
}): BotGroupTurn {
  ensureBotGroupSchema();
  const ts = now();
  const attachmentIds = input.attachment_ids ?? [];
  const turn: BotGroupTurn = {
    id: randomUUID(),
    group_id: input.group_id,
    request: input.request,
    context: input.context,
    moderator_profile_id: input.moderator_profile_id,
    status: 'running',
    conclusion: '',
    summary: '',
    attachment_ids: attachmentIds,
    created_at: ts,
    started_at: ts,
  };
  getDb()
    .prepare(
      `INSERT INTO bot_group_turns (id, group_id, request, context, moderator_profile_id, status, conclusion, summary, attachment_ids, created_at, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      turn.id,
      turn.group_id,
      turn.request,
      turn.context ?? null,
      turn.moderator_profile_id,
      turn.status,
      turn.conclusion,
      turn.summary,
      attachmentIds.length > 0 ? JSON.stringify(attachmentIds) : null,
      turn.created_at,
      turn.started_at,
    );
  return turn;
}

export function getTurn(turnId: string): BotGroupTurn | undefined {
  ensureBotGroupSchema();
  const row = getDb()
    .prepare(
      `SELECT id, group_id AS group_id, request, context, moderator_profile_id AS moderator_profile_id,
              status AS status, conclusion, summary, error, attachment_ids,
              created_at AS created_at, started_at AS started_at, finished_at AS finished_at
       FROM bot_group_turns WHERE id = ?`,
    )
    .get(turnId) as (BotGroupTurn & { attachment_ids?: unknown }) | undefined;
  return row ? hydrateTurn(row) : undefined;
}

export function listTurns(groupId: string, limit = 20): BotGroupTurn[] {
  ensureBotGroupSchema();
  const rows = getDb()
    .prepare(
      `SELECT id, group_id AS group_id, request, context, moderator_profile_id AS moderator_profile_id,
              status AS status, conclusion, summary, error, attachment_ids,
              created_at AS created_at, started_at AS started_at, finished_at AS finished_at
       FROM bot_group_turns WHERE group_id = ? ORDER BY created_at DESC LIMIT ?`,
    )
    .all(groupId, limit) as Array<BotGroupTurn & { attachment_ids?: unknown }>;
  return rows.map(hydrateTurn);
}

/**
 * 跨团队的最近讨论（首屏「继续上次那场」用）。
 *
 * 首页需要一个"不管哪支队"的时间线，而 listTurns 是按团队查的；这里按 owner 连一次
 * bot_groups 取回全部，顺带带上队名——首屏卡片要显示「在哪支队聊的」，不然一排
 * 只有任务描述，用户认不出是哪场。
 */
export function listRecentTurnsForUser(
  ownerUserId: string,
  limit = 6,
): Array<BotGroupTurn & { group_name: string }> {
  ensureBotGroupSchema();
  const rows = getDb()
    .prepare(
      `SELECT t.id AS id, t.group_id AS group_id, t.request, t.context,
              t.moderator_profile_id AS moderator_profile_id, t.status AS status,
              t.conclusion, t.summary, t.error, t.attachment_ids,
              t.created_at AS created_at, t.started_at AS started_at, t.finished_at AS finished_at,
              g.name AS group_name
       FROM bot_group_turns t
       JOIN bot_groups g ON g.id = t.group_id
       WHERE g.owner_user_id = ? AND g.status = 'active'
       ORDER BY t.created_at DESC LIMIT ?`,
    )
    .all(ownerUserId, limit) as Array<
    BotGroupTurn & { group_name: string; attachment_ids?: unknown }
  >;
  return rows.map((row) => ({ ...hydrateTurn(row), group_name: row.group_name }));
}

// ─── 讨论材料（附件）────────────────────────────────────────

export function createAttachment(input: {
  group_id: string;
  owner_user_id: string;
  file_name: string;
  mime_type: string;
  size: number;
  kind: 'image' | 'text';
  stored_name: string;
  text_content?: string;
  text_truncated?: boolean;
}): BotGroupAttachment {
  ensureBotGroupSchema();
  const att: BotGroupAttachment = {
    id: randomUUID(),
    group_id: input.group_id,
    owner_user_id: input.owner_user_id,
    file_name: input.file_name,
    mime_type: input.mime_type,
    size: input.size,
    kind: input.kind,
    stored_name: input.stored_name,
    text_content: input.text_content,
    text_truncated: input.text_truncated ? 1 : 0,
    created_at: now(),
  };
  getDb()
    .prepare(
      `INSERT INTO bot_group_attachments
         (id, group_id, owner_user_id, file_name, mime_type, size, kind, stored_name, text_content, text_truncated, created_at)
       VALUES (@id, @group_id, @owner_user_id, @file_name, @mime_type, @size, @kind, @stored_name, @text_content, @text_truncated, @created_at)`,
    )
    .run({
      id: att.id,
      group_id: att.group_id,
      owner_user_id: att.owner_user_id,
      file_name: att.file_name,
      mime_type: att.mime_type,
      size: att.size,
      kind: att.kind,
      stored_name: att.stored_name,
      text_content: att.text_content ?? null,
      text_truncated: att.text_truncated,
      created_at: att.created_at,
    });
  return att;
}

export function getAttachment(id: string): BotGroupAttachment | undefined {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, group_id AS group_id, owner_user_id AS owner_user_id, file_name AS file_name,
              mime_type AS mime_type, size, kind, stored_name AS stored_name,
              text_content AS text_content, text_truncated AS text_truncated,
              created_at AS created_at
       FROM bot_group_attachments WHERE id = ?`,
    )
    .get(id) as BotGroupAttachment | undefined;
}

export function listGroupAttachments(groupId: string): BotGroupAttachment[] {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, group_id AS group_id, owner_user_id AS owner_user_id, file_name AS file_name,
              mime_type AS mime_type, size, kind, stored_name AS stored_name,
              text_content AS text_content, text_truncated AS text_truncated,
              created_at AS created_at
       FROM bot_group_attachments WHERE group_id = ? ORDER BY created_at ASC`,
    )
    .all(groupId) as BotGroupAttachment[];
}

/**
 * 按 id 批量取材料，并保持传入顺序、丢掉不属于该 group 的 id。
 * 调用方（发起讨论）用它把用户传来的 attachment_ids 收敛成可信清单。
 */
export function listAttachmentsByIds(
  groupId: string,
  ids: string[],
): BotGroupAttachment[] {
  if (ids.length === 0) return [];
  const byId = new Map(listGroupAttachments(groupId).map((a) => [a.id, a]));
  return ids
    .map((id) => byId.get(id))
    .filter((a): a is BotGroupAttachment => a !== undefined);
}

export function deleteAttachment(id: string): boolean {
  ensureBotGroupSchema();
  const r = getDb()
    .prepare('DELETE FROM bot_group_attachments WHERE id = ?')
    .run(id);
  return r.changes > 0;
}

/**
 * 把材料改挂到另一支团队名下。
 *
 * 用于自动组队：材料是在原队的材料架上挑的，但讨论可能开在一支**新建的**队里，
 * 不搬的话发起时会被归属校验静默滤掉——用户看到的是「图明明勾了，专家却没看见」。
 * 落盘路径不含 group_id，所以这里只改一行归属，不用动文件。
 */
export function moveAttachmentsToGroup(
  ids: string[],
  targetGroupId: string,
  ownerUserId: string,
): void {
  if (ids.length === 0) return;
  ensureBotGroupSchema();
  const stmt = getDb().prepare(
    'UPDATE bot_group_attachments SET group_id = ? WHERE id = ? AND owner_user_id = ?',
  );
  for (const id of ids) stmt.run(targetGroupId, id, ownerUserId);
}

export function finishTurn(
  turnId: string,
  input: {
    status: 'done' | 'failed' | 'aborted';
    conclusion?: string;
    summary?: string;
    error?: string;
  },
): void {
  ensureBotGroupSchema();
  getDb()
    .prepare(
      `UPDATE bot_group_turns
       SET status = ?, conclusion = ?, summary = ?, error = ?, finished_at = ?
       WHERE id = ?`,
    )
    .run(
      input.status,
      input.conclusion ?? '',
      input.summary ?? '',
      input.error ?? null,
      now(),
      turnId,
    );
}

// ─── 群广播流 ────────────────────────────────────────────────

export function appendTurnMessage(input: {
  turn_id: string;
  group_id: string;
  actor_profile_id: string;
  target_member_id?: string;
  kind: 'directive' | 'reply' | 'final';
  content: string;
}): BotGroupMessage {
  ensureBotGroupSchema();
  const ts = now();
  const last = getDb()
    .prepare(
      `SELECT COALESCE(MAX(seq), 0) AS m FROM bot_group_messages WHERE turn_id = ?`,
    )
    .get(input.turn_id) as { m: number };
  const seq = last.m + 1;
  const message: BotGroupMessage = {
    id: randomUUID(),
    turn_id: input.turn_id,
    group_id: input.group_id,
    actor_profile_id: input.actor_profile_id,
    target_member_id: input.target_member_id,
    kind: input.kind,
    content: input.content,
    seq,
    created_at: ts,
  };
  getDb()
    .prepare(
      `INSERT INTO bot_group_messages (id, turn_id, group_id, actor_profile_id, target_member_id, kind, content, seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      message.id,
      message.turn_id,
      message.group_id,
      message.actor_profile_id,
      message.target_member_id ?? null,
      message.kind,
      message.content,
      message.seq,
      message.created_at,
    );
  return message;
}

export function listTurnMessages(turnId: string): BotGroupMessage[] {
  ensureBotGroupSchema();
  return getDb()
    .prepare(
      `SELECT id, turn_id AS turn_id, group_id AS group_id, actor_profile_id AS actor_profile_id,
              target_member_id AS target_member_id, kind AS kind, content, seq, created_at AS created_at
       FROM bot_group_messages WHERE turn_id = ? ORDER BY seq ASC`,
    )
    .all(turnId) as BotGroupMessage[];
}
