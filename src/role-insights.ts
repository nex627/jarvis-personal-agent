/**
 * 经验沉淀服务（Context Distillation）。
 *
 * 用户定的方向：人物设定不一次性写死，而是从真实工作任务中持续长出来。
 * 链路：
 *   任务派发（台账 agent_task_ledger 记了 chat_jid）
 *     → 任务跑完（该会话出现 agent 回复）
 *     → 提炼（把「目标 + 该角色的回复」交给模型，抽出判断依据/红线/交接格式）
 *     → 人工采纳（draft 状态，用户在页面上确认才生效）
 *     → 注入（下次召唤/开会时，把已采纳的经验附进该角色的提示词）。
 *
 * 设计约束：
 *   - 提炼只读 messages / agent_task_ledger / bot_group_messages，不写业务表；
 *   - 经验表独立（agent_role_insights），不动 agent_profiles 的四段式提示词——
 *     注入是运行时拼接，改库里的 profile 会破坏 STAFF_LIBRARY_VERSION 的幂等同步；
 *   - draft → adopted 才注入；rejected 永久拉黑该条；模型不可用时提炼失败可重试。
 */

import crypto from 'node:crypto';
import { getDb } from './db.js';
import { sdkQuery } from './sdk-query.js';
import { logger } from './logger.js';

/** 惰性取 db 实例：本模块被 import 早于 initDatabase 时不能在模块级取。 */
function db() {
  return getDb();
}

/** 经验条目类型——对应人物设定手册五维里的 ③④⑤ 维。 */
export type InsightKind = 'judgment' | 'handoff' | 'redline' | 'style';

export const INSIGHT_KIND_LABELS: Record<InsightKind, string> = {
  judgment: '判断依据',
  handoff: '协作交接',
  redline: '判断红线',
  style: '表达风格',
};

export interface RoleInsightRow {
  id: string;
  owner_user_id: string;
  role_id: string;
  kind: InsightKind;
  content: string;
  source_task_id: string | null;
  status: 'draft' | 'adopted' | 'rejected';
  created_at: string;
  adopted_at: string | null;
}

export interface DistillResult {
  taskId: string;
  insights: Array<{ kind: InsightKind; content: string }>;
}

// ─────────────── 表 ───────────────

export function ensureRoleInsightsSchema(): void {
  db().exec(`
    CREATE TABLE IF NOT EXISTS agent_role_insights (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('judgment','handoff','redline','style')),
      content TEXT NOT NULL,
      source_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','adopted','rejected')),
      created_at TEXT NOT NULL,
      adopted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_role_insights_owner_role
      ON agent_role_insights(owner_user_id, role_id, status, created_at);
  `);
}

// ─────────────── 读取：拉某次任务的完整上下文 ───────────────

interface LedgerRow {
  id: string;
  role_id: string;
  goal: string;
  chat_jid: string | null;
  created_at: string;
}

interface MessageRow {
  sender: string;
  is_from_me: number;
  content: string;
  timestamp: string;
}

/** 取台账行（含任务目标 + 会话指向）。 */
function getLedgerRow(ownerUserId: string, taskId: string): LedgerRow | null {
  return (
    (db()
      .prepare(
        `SELECT id, role_id, goal, chat_jid, created_at
         FROM agent_task_ledger WHERE id = ? AND owner_user_id = ?`,
      )
      .get(taskId, ownerUserId) as LedgerRow | undefined) ?? null
  );
}

/** 取该任务之后的角色回复（同一会话、agent 发出、时间在派发之后），最多 3 条。 */
function getTaskConversation(row: LedgerRow): MessageRow[] {
  if (!row.chat_jid) return [];
  return db()
    .prepare(
      `SELECT sender, is_from_me, content, timestamp FROM messages
       WHERE chat_jid = ? AND timestamp >= ? AND is_from_me = 1
         AND sender = 'happyclaw-agent'
       ORDER BY timestamp ASC LIMIT 3`,
    )
    .all(row.chat_jid, row.created_at) as MessageRow[];
}

// ─────────────── 提炼：把上下文交给模型抽经验 ───────────────

const DISTILL_SYSTEM = `你是数字员工的"经验提炼器"。给你一个外贸岗位在某次任务里的目标与实际回复，请从中提炼这个岗位可复用的经验。
只输出 JSON 数组，每项 {"kind":"...","content":"..."}，kind 取值：
- judgment（判断依据）：这位员工做判断时依据什么（数据/标准/经验法则）
- handoff（协作交接）：他把什么交给了谁、要求什么格式
- redline（判断红线）：他明确拒绝或要求升级人的情况
- style（表达风格）：他说话的显著特征（只提可复用的，不提一次性内容）
要求：
1. 只提炼回复中真实体现的内容，不臆造；没有某类就不输出那类。
2. 每条 content 用第一人称、一段话、不超过 80 字，像写进员工手册。
3. 最多 4 条，宁缺毋滥。输出只能是 JSON 数组本身，无其他文字。`;

export async function distillTaskInsights(
  ownerUserId: string,
  taskId: string,
): Promise<DistillResult> {
  const row = getLedgerRow(ownerUserId, taskId);
  if (!row) throw new Error('任务不存在');
  const replies = getTaskConversation(row);
  if (replies.length === 0) {
    throw new Error('该任务还没有角色回复，无从提炼');
  }

  const transcript = replies
    .map((m, i) => `【回复${i + 1}】\n${m.content.slice(0, 4000)}`)
    .join('\n\n');
  const prompt = `岗位：${row.role_id}
任务目标：${row.goal}
${transcript}`;

  const raw = await sdkQuery(prompt, { system: DISTILL_SYSTEM, timeout: 90_000 });
  if (!raw) throw new Error('模型未返回结果，请稍后重试');

  let parsed: Array<{ kind?: string; content?: string }> = [];
  try {
    const jsonText = raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1);
    parsed = JSON.parse(jsonText) as typeof parsed;
  } catch {
    throw new Error('提炼结果解析失败，请重试');
  }

  const validKinds = new Set(Object.keys(INSIGHT_KIND_LABELS));
  const insights = parsed
    .filter(
      (it) =>
        it &&
        typeof it.content === 'string' &&
        it.content.trim().length >= 8 &&
        validKinds.has(String(it.kind)),
    )
    .slice(0, 4)
    .map((it) => ({
      kind: String(it.kind) as InsightKind,
      content: it.content!.trim().slice(0, 200),
    }));

  if (insights.length === 0) throw new Error('这次任务没有提炼出可用经验');

  // 幂等：同一任务重复提炼先清旧 draft
  db().prepare(
    `DELETE FROM agent_role_insights WHERE source_task_id = ? AND status = 'draft'`,
  ).run(taskId);

  const now = new Date().toISOString();
  for (const it of insights) {
    db().prepare(
      `INSERT INTO agent_role_insights (id, owner_user_id, role_id, kind, content, source_task_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`,
    ).run(crypto.randomUUID(), ownerUserId, row.role_id, it.kind, it.content, taskId, now);
  }
  logger.info({ taskId, roleId: row.role_id, count: insights.length }, 'role insights distilled');
  return { taskId, insights };
}

// ─────────────── 采纳 / 拒绝 / 查询 ───────────────

export function setInsightStatus(
  ownerUserId: string,
  insightId: string,
  status: 'adopted' | 'rejected',
): boolean {
  const res = db()
    .prepare(
      `UPDATE agent_role_insights SET status = ?, adopted_at = ?
       WHERE id = ? AND owner_user_id = ? AND status = 'draft'`,
    )
    .run(status, status === 'adopted' ? new Date().toISOString() : null, insightId, ownerUserId);
  return res.changes > 0;
}

export function listRoleInsights(
  ownerUserId: string,
  roleId: string,
  status?: 'draft' | 'adopted' | 'rejected',
): RoleInsightRow[] {
  ensureRoleInsightsSchema();
  const rows = status
    ? db()
        .prepare(
          `SELECT * FROM agent_role_insights
           WHERE owner_user_id = ? AND role_id = ? AND status = ?
           ORDER BY created_at DESC LIMIT 100`,
        )
        .all(ownerUserId, roleId, status)
    : db()
        .prepare(
          `SELECT * FROM agent_role_insights
           WHERE owner_user_id = ? AND role_id = ?
           ORDER BY created_at DESC LIMIT 100`,
        )
        .all(ownerUserId, roleId);
  return rows as RoleInsightRow[];
}

export function listPendingInsightCount(ownerUserId: string): number {
  ensureRoleInsightsSchema();
  const row = db()
    .prepare(
      `SELECT COUNT(*) AS n FROM agent_role_insights
       WHERE owner_user_id = ? AND status = 'draft'`,
    )
    .get(ownerUserId) as { n: number };
  return row.n;
}

// ─────────────── 注入：召唤/开会时拼接已采纳经验 ───────────────

/**
 * 拼接某角色的「已沉淀经验」提示词块（注入到召唤消息或会议成员 prompt）。
 * 只取 adopted；每类取最近 3 条；没有则返回空串。
 */
export function buildInsightPrompt(ownerUserId: string, roleId: string): string {
  ensureRoleInsightsSchema();
  const rows = db()
    .prepare(
      `SELECT kind, content FROM agent_role_insights
       WHERE owner_user_id = ? AND role_id = ? AND status = 'adopted'
       ORDER BY created_at DESC LIMIT 60`,
    )
    .all(ownerUserId, roleId) as Array<{ kind: InsightKind; content: string }>;
  if (rows.length === 0) return '';

  const byKind = new Map<InsightKind, string[]>();
  for (const r of rows) {
    const list = byKind.get(r.kind) ?? [];
    if (list.length < 3) list.push(r.content);
    byKind.set(r.kind, list);
  }
  const sections: string[] = ['【我在实际任务中沉淀的经验】'];
  for (const kind of ['judgment', 'handoff', 'redline', 'style'] as InsightKind[]) {
    const items = byKind.get(kind);
    if (!items?.length) continue;
    sections.push(
      `${INSIGHT_KIND_LABELS[kind]}：\n${items.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
    );
  }
  return sections.length > 1 ? sections.join('\n') : '';
}
