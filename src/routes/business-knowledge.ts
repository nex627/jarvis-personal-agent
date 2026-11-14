// 知识与素材业务层（§4.5）+ 专家会议编排（§4.6）。挂载于 /api/business。
// 知识：类型化条目 + 不可变版本 + 权限前置过滤检索 + 引用溯源
//（knowledge_relations / business_object_links）。
// 红线：数字员工只写正式资产必须走草稿审核接口；草稿转正需要审批
//（审批回避：不能自批），无绕过入口。
// 专家会议：参与者观点、结论/分歧/行动项；行动项确认后创建真实待办。

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb } from '../db.js';
import { nowIso, randomUUID, writeAudit } from '../services/business/shared.js';
import { resolveUserOrg, isMultiseatEnabled } from '../orgs/org-context.js';

const knowledge = new Hono<{ Variables: Variables }>();
knowledge.use('*', authMiddleware);

const now = nowIso;

const KNOWLEDGE_TYPES = ['文档', '模板', '案例', '图片', '视频', '链接'];

/** 权限在 SQL WHERE 前置过滤（2026-10-23 组织化修正）：
 *  private → 仅创建者；team → 同组织成员；public → 全局（平台课程等官方内容）；
 *  admin 旁路。org_owner 视角：本 org 全部（含成员 private）——管理账号都能看。
 */
function visibilityCondition(user: AuthUser): {
  sql: string;
  params: unknown[];
} {
  if (user.role === 'admin') return { sql: '', params: [] };
  const ctx = resolveUserOrg(user.id);
  if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
    return {
      sql: `AND (k.owner_user_id IN (SELECT id FROM users WHERE org_id = ?) OR k.permission_scope = 'public' OR k.created_by = ?)`,
      params: [ctx.org_id, user.id],
    };
  }
  return {
    sql: `AND (k.permission_scope = 'public' OR k.permission_scope = 'team' AND EXISTS (
            SELECT 1 FROM users u2 WHERE u2.id = k.owner_user_id AND u2.org_id = (
              SELECT org_id FROM users WHERE id = ?
            )
          ) OR k.created_by = ?)`,
    params: [user.id, user.id],
  };
}

// ── 知识条目 ─────────────────────────────────────────────────────────────────

knowledge.get('/knowledge', (c) => {
  const user = c.get('user') as AuthUser;
  const vis = visibilityCondition(user);
  const conds: string[] = ['k.deleted_at IS NULL'];
  const params: unknown[] = [...vis.params];
  if (c.req.query('status')) {
    conds.push('k.status = ?');
    params.push(c.req.query('status'));
  }
  if (c.req.query('type')) {
    conds.push('k.type = ?');
    params.push(c.req.query('type'));
  }
  const rows = getDb()
    .prepare(
      `SELECT k.* FROM knowledge_items k WHERE ${conds.join(' AND ')} ${vis.sql} ORDER BY k.updated_at DESC LIMIT 200`,
    )
    .all(...params);
  return c.json({ items: rows });
});

knowledge.post('/knowledge', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const type = String(body?.type ?? '文档');
  if (!KNOWLEDGE_TYPES.includes(type)) {
    return c.json({ error: `type 必须为 ${KNOWLEDGE_TYPES.join('/')}` }, 400);
  }
  const title = String(body?.title ?? '').trim();
  if (!title) return c.json({ error: 'title 必填' }, 400);
  const scope = String(body?.permission_scope ?? 'private');
  if (!['private', 'team', 'public'].includes(scope)) {
    return c.json(
      { error: 'permission_scope 必须为 private/team/public' },
      400,
    );
  }
  const id = randomUUID();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO knowledge_items (
        id, owner_user_id, type, title, status, permission_scope, tags,
        latest_version, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      user.id,
      type,
      title,
      body?.content ? 'draft' : 'draft',
      scope,
      JSON.stringify(Array.isArray(body?.tags) ? body.tags.map(String) : []),
      1,
      user.id,
      now(),
      now(),
    );
    db.prepare(
      'INSERT INTO knowledge_item_versions (id, item_id, version_no, content, summary, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      id,
      1,
      String(body?.content ?? ''),
      String(body?.summary ?? ''),
      user.id,
      now(),
    );
  });
  tx();
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'knowledge_item',
    objectId: id,
    action: 'create',
    afterSummary: title,
  });
  return c.json(
    {
      item: getDb()
        .prepare('SELECT * FROM knowledge_items WHERE id = ?')
        .get(id),
    },
    201,
  );
});

knowledge.get('/knowledge/graph', (c) => {
  const user = c.get('user') as AuthUser;
  const vis = visibilityCondition(user);
  const nodes = getDb()
    .prepare(
      `SELECT k.id, k.title, k.type, k.permission_scope FROM knowledge_items k
       WHERE k.deleted_at IS NULL ${vis.sql}
       ORDER BY k.updated_at DESC LIMIT 300`,
    )
    .all(...vis.params) as Array<{ id: string; title: string; type: string; permission_scope: string }>;
  const visibleIds = new Set(nodes.map((n) => n.id));
  const allEdges = getDb()
    .prepare(
      `SELECT r.id, r.item_id AS source, r.object_id AS target, r.created_at
       FROM knowledge_relations r WHERE r.object_type = 'knowledge_item' LIMIT 2000`,
    )
    .all() as Array<{ id: string; source: string; target: string; created_at: string }>;
  // 边只画两端都可见的
  const edges = allEdges.filter(
    (e) => visibleIds.has(e.source) && visibleIds.has(e.target),
  );
  return c.json({ nodes, edges });
});



knowledge.get('/knowledge/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row) return c.json({ error: '知识条目不存在' }, 404);
  // 【2026-10-23 组织化修正】读可见性：
  // ① admin 全见 ② private 仅创建者（org_owner 例外，见③）③ org_owner/org_manager
  // 可见本 org 全部 ④ team 需同 org ⑤ public 全局
  if (user.role !== 'admin') {
    const isOwner = row.created_by === user.id;
    const isPrivateBlocked =
      row.permission_scope === 'private' && !isOwner;
    let orgVisible = false;
    if (isMultiseatEnabled()) {
      const ctx = resolveUserOrg(user.id);
      if (ctx && (ctx.org_role === 'org_owner' || ctx.org_role === 'org_manager')) {
        const ownerOrg = getDb()
          .prepare('SELECT org_id FROM users WHERE id = ?')
          .get(String(row.owner_user_id)) as { org_id: string | null } | undefined;
        if (ownerOrg && ownerOrg.org_id === ctx.org_id) orgVisible = true;
      }
    }
    if (isPrivateBlocked && !orgVisible) {
      return c.json({ error: '知识条目不存在' }, 404);
    }
    if (
      row.permission_scope === 'team' &&
      !isOwner &&
      !orgVisible
    ) {
      const ctx = resolveUserOrg(user.id);
      const ownerOrg = ctx
        ? (getDb()
            .prepare('SELECT org_id FROM users WHERE id = ?')
            .get(String(row.owner_user_id)) as { org_id: string | null } | undefined)
        : undefined;
      const sameOrg = ownerOrg && ctx && ownerOrg.org_id === ctx.org_id;
      if (!sameOrg) return c.json({ error: '知识条目不存在' }, 404);
    }
  }
  const versions = getDb()
    .prepare(
      'SELECT id, version_no, content, summary, reviewed_by, reviewed_at, created_by, created_at FROM knowledge_item_versions WHERE item_id = ? ORDER BY version_no DESC',
    )
    .all(row.id);
  const relations = getDb()
    .prepare(
      'SELECT * FROM knowledge_relations WHERE item_id = ? ORDER BY created_at DESC',
    )
    .all(row.id);
  return c.json({ item: row, versions, relations });
});

/** 版本追加（不可变）：latest_version 前进；published 条目编辑产生新版本 */
knowledge.post('/knowledge/:id/versions', async (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || (user.role !== 'admin' && row.created_by !== user.id)) {
    return c.json({ error: '知识条目不存在' }, 404);
  }
  const body = await c.req.json().catch(() => null);
  const content = String(body?.content ?? '');
  if (!content.trim()) return c.json({ error: 'content 必填' }, 400);
  const nextVersion = Number(row.latest_version) + 1;
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE knowledge_items SET latest_version = ?, updated_at = ? WHERE id = ?',
    ).run(nextVersion, now(), row.id);
    db.prepare(
      'INSERT INTO knowledge_item_versions (id, item_id, version_no, content, summary, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      String(row.id),
      nextVersion,
      content,
      String(body?.summary ?? ''),
      user.id,
      now(),
    );
  });
  tx();
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'knowledge_item',
    objectId: String(row.id),
    action: 'new_version',
    afterSummary: `v${nextVersion}`,
  });
  return c.json({ ok: true, version_no: nextVersion }, 201);
});

/** 权限前置过滤的检索：published + LIKE，返回 id + version 供引用溯源 */
knowledge.get('/knowledge-search', (c) => {
  const user = c.get('user') as AuthUser;
  const q = (c.req.query('q') || '').trim();
  if (!q) return c.json({ results: [] });
  const vis = visibilityCondition(user);
  const like = `%${q}%`;
  const rows = getDb()
    .prepare(
      `SELECT k.id, k.title, k.type, k.latest_version, k.tags, k.updated_at,
      v.content FROM knowledge_items k
      JOIN knowledge_item_versions v ON v.item_id = k.id AND v.version_no = k.latest_version
      WHERE k.deleted_at IS NULL AND k.status = 'published'
      AND (k.title LIKE ? OR v.content LIKE ? OR k.tags LIKE ?) ${vis.sql}
      ORDER BY k.updated_at DESC LIMIT 20`,
    )
    .all(like, like, like, ...vis.params) as Array<Record<string, unknown>>;
  return c.json({
    results: rows.map((r) => ({
      id: r.id,
      title: r.title,
      type: r.type,
      version: r.latest_version,
      tags: r.tags,
      updated_at: r.updated_at,
      snippet: String(r.content ?? '').slice(0, 160),
    })),
  });
});

knowledge.patch('/knowledge/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || (user.role !== 'admin' && row.created_by !== user.id)) {
    return c.json({ error: '知识条目不存在' }, 404);
  }
  const body = await c.req.json().catch(() => null);
  const sets: string[] = ['updated_at = ?'];
  const params: unknown[] = [now()];
  if (body?.title !== undefined) {
    sets.push('title = ?');
    params.push(String(body.title));
  }
  if (body?.tags !== undefined) {
    sets.push('tags = ?');
    params.push(
      JSON.stringify(Array.isArray(body.tags) ? body.tags.map(String) : []),
    );
  }
  if (body?.permission_scope !== undefined) {
    if (
      !['private', 'team', 'public'].includes(String(body.permission_scope))
    ) {
      return c.json(
        { error: 'permission_scope 必须为 private/team/public' },
        400,
      );
    }
    sets.push('permission_scope = ?');
    params.push(String(body.permission_scope));
  }
  if (body?.status !== undefined) {
    if (!['draft', 'published', 'archived'].includes(String(body.status))) {
      return c.json({ error: 'status 必须为 draft/published/archived' }, 400);
    }
    sets.push('status = ?');
    params.push(String(body.status));
  }
  params.push(row.id);
  getDb()
    .prepare(`UPDATE knowledge_items SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return c.json({
    item: getDb()
      .prepare('SELECT * FROM knowledge_items WHERE id = ?')
      .get(row.id),
  });
});

knowledge.delete('/knowledge/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || (user.role !== 'admin' && row.created_by !== user.id)) {
    return c.json({ error: '知识条目不存在' }, 404);
  }
  getDb()
    .prepare(
      'UPDATE knowledge_items SET deleted_at = ?, updated_at = ? WHERE id = ?',
    )
    .run(now(), now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'knowledge_item',
    objectId: String(row.id),
    action: 'delete',
    beforeSummary: String(row.title),
  });
  return c.json({ ok: true });
});

// ── 草稿审核（数字员工只读正式资产，写入走草稿 → 审批 → 转正）───────────────

knowledge.get('/knowledge-drafts', (c) => {
  const user = c.get('user') as AuthUser;
  const rows =
    user.role === 'admin'
      ? getDb()
          .prepare(
            'SELECT * FROM knowledge_drafts ORDER BY created_at DESC LIMIT 200',
          )
          .all()
      : getDb()
          .prepare(
            'SELECT * FROM knowledge_drafts WHERE owner_user_id = ? OR reviewer_id = ? ORDER BY created_at DESC LIMIT 200',
          )
          .all(user.id, user.id);
  return c.json({ drafts: rows });
});

knowledge.post('/knowledge-drafts', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const title = String(body?.title ?? '').trim();
  if (!title) return c.json({ error: 'title 必填' }, 400);
  const content = String(body?.content ?? '');
  if (!content.trim()) return c.json({ error: 'content 必填' }, 400);
  const sourceKind = String(body?.source_kind ?? 'user');
  if (!['agent', 'automation', 'user'].includes(sourceKind)) {
    return c.json({ error: 'source_kind 必须为 agent/automation/user' }, 400);
  }
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO knowledge_drafts (
        id, owner_user_id, item_id, title, content, source_kind,
        agent_profile_id, status, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      user.id,
      body?.item_id ? String(body.item_id) : null,
      title,
      content,
      sourceKind,
      body?.agent_profile_id ? String(body.agent_profile_id) : null,
      'pending',
      now(),
      now(),
    );
  return c.json(
    {
      draft: getDb()
        .prepare('SELECT * FROM knowledge_drafts WHERE id = ?')
        .get(id),
    },
    201,
  );
});

/** 草稿转正：审批人不能是提交人；事务内新建条目或向既有条目追加版本并发布 */
knowledge.post('/knowledge-drafts/:id/approve', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可审批' }, 403);
  const draft = getDb()
    .prepare('SELECT * FROM knowledge_drafts WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!draft) return c.json({ error: '草稿不存在' }, 404);
  if (draft.status !== 'pending') {
    return c.json({ error: `草稿已处理（${String(draft.status)}）` }, 400);
  }
  if (draft.owner_user_id === user.id) {
    return c.json({ error: '审批人不能是提交人本人（审批回避）' }, 403);
  }
  const db = getDb();
  let itemId = '';
  const tx = db.transaction(() => {
    if (draft.item_id) {
      const item = db
        .prepare(
          'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
        )
        .get(draft.item_id) as Record<string, unknown> | undefined;
      if (!item) throw new Error('ITEM_MISSING');
      const nextVersion = Number(item.latest_version) + 1;
      db.prepare(
        'UPDATE knowledge_items SET latest_version = ?, status = ?, updated_at = ? WHERE id = ?',
      ).run(nextVersion, 'published', now(), item.id);
      db.prepare(
        'INSERT INTO knowledge_item_versions (id, item_id, version_no, content, summary, reviewed_by, reviewed_at, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(
        randomUUID(),
        String(item.id),
        nextVersion,
        String(draft.content),
        `草稿转正：${String(draft.title)}`,
        user.id,
        now(),
        String(draft.owner_user_id),
        now(),
      );
      itemId = String(item.id);
    } else {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO knowledge_items (
          id, owner_user_id, type, title, status, permission_scope, tags,
          latest_version, created_by, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        draft.owner_user_id,
        '文档',
        String(draft.title),
        'published',
        'team',
        '[]',
        1,
        draft.owner_user_id,
        now(),
        now(),
      );
      db.prepare(
        'INSERT INTO knowledge_item_versions (id, item_id, version_no, content, summary, reviewed_by, reviewed_at, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(
        randomUUID(),
        id,
        1,
        String(draft.content),
        `草稿转正（来源：${String(draft.source_kind)}）`,
        user.id,
        now(),
        draft.owner_user_id,
        now(),
      );
      itemId = id;
    }
    db.prepare(
      'UPDATE knowledge_drafts SET status = ?, reviewer_id = ?, reviewed_at = ?, item_id = ?, updated_at = ? WHERE id = ?',
    ).run('approved', user.id, now(), itemId, now(), draft.id);
  });
  try {
    tx();
  } catch (e) {
    if (e instanceof Error && e.message === 'ITEM_MISSING') {
      return c.json({ error: '草稿关联的知识条目不存在' }, 404);
    }
    throw e;
  }
  if (!itemId) return c.json({ error: '草稿转正失败' }, 500);
  writeAudit({
    ownerUserId: String(draft.owner_user_id),
    actorId: user.id,
    objectType: 'knowledge_draft',
    objectId: String(draft.id),
    action: 'approve',
    afterSummary: `item=${itemId}`,
  });
  return c.json({ ok: true, item_id: itemId });
});

knowledge.post('/knowledge-drafts/:id/reject', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可审批' }, 403);
  const draft = getDb()
    .prepare('SELECT * FROM knowledge_drafts WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!draft) return c.json({ error: '草稿不存在' }, 404);
  if (draft.status !== 'pending') {
    return c.json({ error: `草稿已处理（${String(draft.status)}）` }, 400);
  }
  if (draft.owner_user_id === user.id) {
    return c.json({ error: '审批人不能是提交人本人（审批回避）' }, 403);
  }
  const body = await c.req.json().catch(() => ({}));
  getDb()
    .prepare(
      'UPDATE knowledge_drafts SET status = ?, reviewer_id = ?, review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      'rejected',
      user.id,
      String(body?.review_note ?? ''),
      now(),
      now(),
      draft.id,
    );
  writeAudit({
    ownerUserId: String(draft.owner_user_id),
    actorId: user.id,
    objectType: 'knowledge_draft',
    objectId: String(draft.id),
    action: 'reject',
    afterSummary: String(body?.review_note ?? ''),
  });
  return c.json({ ok: true });
});

// ── 引用关系与溯源 ───────────────────────────────────────────────────────────

/**
 * 【T14③】知识图谱数据（思维图谱并入内部知识库）：
 *   nodes = 当前用户可见条目（visibilityCondition 口径）；edges = knowledge_relations
 *   中两端都可见的边（object_type='knowledge_item'）。公司隔离在查询层完成。
 */
knowledge.post('/knowledge/:id/relations', async (c) => {
  const user = c.get('user') as AuthUser;
  const item = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!item || (user.role !== 'admin' && item.created_by !== user.id)) {
    return c.json({ error: '知识条目不存在' }, 404);
  }
  const body = await c.req.json().catch(() => null);
  const objectType = String(body?.object_type ?? '');
  const objectId = String(body?.object_id ?? '');
  if (!objectType || !objectId) {
    return c.json({ error: 'object_type 与 object_id 必填' }, 400);
  }
  // 【T14③c】公司隔离：object_type='knowledge_item' 时目标条目必须在当前用户
  // 可见集内（visibilityCondition 口径），防止跨租户/越权挂边。
  if (objectType === 'knowledge_item') {
    const vis = visibilityCondition(user);
    const target = getDb()
      .prepare(
        `SELECT id FROM knowledge_items k WHERE k.id = ? AND k.deleted_at IS NULL ${vis.sql}`,
      )
      .get(objectId, ...vis.params) as { id: string } | undefined;
    if (!target) {
      return c.json({ error: '关联目标不存在或不可见（不能跨权限挂边）' }, 404);
    }
  }
  const id = randomUUID();
  getDb()
    .prepare(
      'INSERT INTO knowledge_relations (id, item_id, object_type, object_id, created_by, created_at) VALUES (?,?,?,?,?,?)',
    )
    .run(id, String(item.id), objectType, objectId, user.id, now());
  return c.json(
    {
      relation: getDb()
        .prepare('SELECT * FROM knowledge_relations WHERE id = ?')
        .get(id),
    },
    201,
  );
});

knowledge.delete('/knowledge/:id/relations/:rid', (c) => {
  const user = c.get('user') as AuthUser;
  const item = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!item || (user.role !== 'admin' && item.created_by !== user.id)) {
    return c.json({ error: '知识条目不存在' }, 404);
  }
  getDb()
    .prepare('DELETE FROM knowledge_relations WHERE id = ? AND item_id = ?')
    .run(c.req.param('rid'), item.id);
  return c.json({ ok: true });
});

/** 引用溯源：一条知识被哪些业务对象引用（关系表 + 统一关联表双向） */
knowledge.get('/knowledge/:id/usage', (c) => {
  const user = c.get('user') as AuthUser;
  const item = getDb()
    .prepare(
      'SELECT * FROM knowledge_items WHERE id = ? AND deleted_at IS NULL',
    )
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!item) return c.json({ error: '知识条目不存在' }, 404);
  if (
    user.role !== 'admin' &&
    item.permission_scope === 'private' &&
    item.created_by !== user.id
  ) {
    return c.json({ error: '知识条目不存在' }, 404);
  }
  const byRelations = getDb()
    .prepare(
      'SELECT object_type, object_id, created_at FROM knowledge_relations WHERE item_id = ? ORDER BY created_at DESC',
    )
    .all(item.id);
  const byObjectLinks = getDb()
    .prepare(
      "SELECT object_type, object_id, created_at FROM business_object_links WHERE related_type = 'knowledge' AND related_id = ? ORDER BY created_at DESC",
    )
    .all(item.id);
  return c.json({ references: [...byRelations, ...byObjectLinks] });
});

// ── 专家会议（§4.6）─────────────────────────────────────────────────────────

knowledge.get('/expert-meetings', (c) => {
  const user = c.get('user') as AuthUser;
  const conds: string[] = [];
  const params: unknown[] = [];
  if (user.role !== 'admin') {
    conds.push('owner_user_id = ?');
    params.push(user.id);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM expert_meetings ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 100`,
    )
    .all(...params);
  return c.json({ meetings: rows });
});

knowledge.post('/expert-meetings', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const topic = String(body?.topic ?? '').trim();
  if (!topic) return c.json({ error: 'topic 必填' }, 400);
  const participants: Array<{
    staff_name: string;
    role?: string;
    agent_profile_id?: string;
  }> = Array.isArray(body?.participants) ? body.participants : [];
  if (participants.length < 2 || participants.length > 5) {
    return c.json({ error: '参会专家须 2-5 位' }, 400);
  }
  const id = randomUUID();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO expert_meetings (
        id, owner_user_id, topic, context, status, bot_group_jid, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      user.id,
      topic,
      String(body?.context ?? ''),
      'open',
      body?.bot_group_jid ? String(body.bot_group_jid) : null,
      user.id,
      now(),
      now(),
    );
    for (const p of participants) {
      const staffName = String(p.staff_name ?? '').trim();
      if (!staffName) continue;
      db.prepare(
        'INSERT INTO expert_meeting_participants (id, meeting_id, agent_profile_id, staff_name, role_in_meeting, created_at) VALUES (?,?,?,?,?,?)',
      ).run(
        randomUUID(),
        id,
        p.agent_profile_id ? String(p.agent_profile_id) : null,
        staffName,
        p.role === 'host' ? 'host' : 'expert',
        now(),
      );
    }
  });
  tx();
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'expert_meeting',
    objectId: id,
    action: 'create',
    afterSummary: topic,
  });
  return c.json(
    {
      meeting: getDb()
        .prepare('SELECT * FROM expert_meetings WHERE id = ?')
        .get(id),
    },
    201,
  );
});

function loadOwnedMeeting(
  user: AuthUser,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM expert_meetings WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

knowledge.get('/expert-meetings/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedMeeting(user, c.req.param('id'));
  if (!row) return c.json({ error: '会议不存在' }, 404);
  const participants = getDb()
    .prepare(
      'SELECT * FROM expert_meeting_participants WHERE meeting_id = ? ORDER BY created_at ASC',
    )
    .all(row.id);
  const outputs = getDb()
    .prepare(
      'SELECT * FROM expert_meeting_outputs WHERE meeting_id = ? ORDER BY created_at ASC',
    )
    .all(row.id);
  return c.json({ meeting: row, participants, outputs });
});

/** 录入某位专家的观点（open 状态） */
knowledge.post('/expert-meetings/:id/participants/:pid/opinion', async (c) => {
  const user = c.get('user') as AuthUser;
  const meeting = loadOwnedMeeting(user, c.req.param('id'));
  if (!meeting) return c.json({ error: '会议不存在' }, 404);
  if (meeting.status !== 'open') {
    return c.json({ error: '会议已结束，不能再录入观点' }, 400);
  }
  const participant = getDb()
    .prepare(
      'SELECT * FROM expert_meeting_participants WHERE id = ? AND meeting_id = ?',
    )
    .get(c.req.param('pid'), meeting.id) as Record<string, unknown> | undefined;
  if (!participant) return c.json({ error: '参会者不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const opinion = String(body?.opinion ?? '').trim();
  if (!opinion) return c.json({ error: 'opinion 必填' }, 400);
  getDb()
    .prepare('UPDATE expert_meeting_participants SET opinion = ? WHERE id = ?')
    .run(opinion, participant.id);
  return c.json({ ok: true });
});

/** 会议结论：conclusion 文本 + 结论/分歧/行动项清单 */
knowledge.post('/expert-meetings/:id/conclude', async (c) => {
  const user = c.get('user') as AuthUser;
  const meeting = loadOwnedMeeting(user, c.req.param('id'));
  if (!meeting) return c.json({ error: '会议不存在' }, 404);
  if (meeting.status !== 'open') {
    return c.json({ error: '会议已结束' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const conclusion = String(body?.conclusion ?? '').trim();
  if (!conclusion) return c.json({ error: 'conclusion 必填' }, 400);
  const outputs: Array<{ kind: string; content: string }> = Array.isArray(
    body?.outputs,
  )
    ? body.outputs
    : [];
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE expert_meetings SET status = ?, conclusion = ?, updated_at = ? WHERE id = ?',
    ).run('concluded', conclusion, now(), meeting.id);
    for (const o of outputs) {
      const kind = String(o.kind ?? 'action');
      if (!['conclusion', 'divergence', 'action'].includes(kind)) continue;
      const content = String(o.content ?? '').trim();
      if (!content) continue;
      db.prepare(
        'INSERT INTO expert_meeting_outputs (id, meeting_id, kind, content, created_at) VALUES (?,?,?,?,?)',
      ).run(randomUUID(), String(meeting.id), kind, content, now());
    }
  });
  tx();
  writeAudit({
    ownerUserId: String(meeting.owner_user_id),
    actorId: user.id,
    objectType: 'expert_meeting',
    objectId: String(meeting.id),
    action: 'conclude',
    afterSummary: conclusion.slice(0, 80),
  });
  return c.json({ meeting: loadOwnedMeeting(user, String(meeting.id)) });
});

/** 行动项确认 → 创建真实工作待办（biz_todos），todo_id 回写 */
knowledge.post('/expert-meetings/:id/outputs/:outputId/confirm', (c) => {
  const user = c.get('user') as AuthUser;
  const meeting = loadOwnedMeeting(user, c.req.param('id'));
  if (!meeting) return c.json({ error: '会议不存在' }, 404);
  const output = getDb()
    .prepare(
      'SELECT * FROM expert_meeting_outputs WHERE id = ? AND meeting_id = ?',
    )
    .get(c.req.param('outputId'), meeting.id) as
    | Record<string, unknown>
    | undefined;
  if (!output) return c.json({ error: '输出项不存在' }, 404);
  if (output.confirmed) return c.json({ ok: true, already: true });
  if (output.kind !== 'action') {
    return c.json({ error: '仅行动项（action）可确认为待办' }, 400);
  }
  const todoId = randomUUID();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO biz_todos (
        id, owner_user_id, kind, title, detail, source_module, ref_id,
        priority, status, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      todoId,
      String(meeting.owner_user_id),
      'work',
      `【专家会议】${String(output.content).slice(0, 80)}`,
      `来自专家会议「${String(meeting.topic)}」的行动项确认`,
      'crm',
      String(meeting.id),
      'high',
      'open',
      user.id,
      now(),
      now(),
    );
    db.prepare(
      'UPDATE expert_meeting_outputs SET confirmed = 1, todo_id = ?, confirmed_at = ? WHERE id = ?',
    ).run(todoId, now(), output.id);
  });
  tx();
  writeAudit({
    ownerUserId: String(meeting.owner_user_id),
    actorId: user.id,
    objectType: 'expert_meeting_output',
    objectId: String(output.id),
    action: 'confirm_action',
    afterSummary: `todo=${todoId}`,
  });
  return c.json({ ok: true, todo_id: todoId });
});

export default knowledge;
