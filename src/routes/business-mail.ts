// 邮件业务后端（§4.4）：账户接入（凭据加密）、连接测试、消息索引、活动
//（submit → 抑制检查 → 人审 → 入队由 mail worker 限速发送，支持 scheduled_at
// 定时发送）、一对一沟通邮件、打开追踪配置与统计、抑制名单、
// 回复闭环（回复写客户时间线）。挂载于 /api/business/mail。
// 红线：任何接口不回传凭据；发送不在 HTTP 请求中同步批量执行；
// 打开数据只来自真实追踪像素（需配置 mail.public_base_url，未配置则无打开数，
// 不伪造）；点击追踪未实现，保持 not_enabled。

import http from 'node:http';
import https from 'node:https';

import { Hono } from 'hono';
import nodemailer from 'nodemailer';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import { getDb, getRouterState, setRouterState } from '../db.js';
import {
  nowIso,
  randomUUID,
  writeAudit,
  writeTimeline,
  encryptSecret,
} from '../services/business/shared.js';
import {
  suppressionReason,
  renderMailTemplate,
  isRfcishEmail,
} from '../services/business/rules.js';
// 多地址串取第一个有效地址：Odoo 里 49 条客户邮箱是多地址拼接，
// 分隔符有 `;` `；` `,` ` / `，直接塞给 SMTP 会失败（全角分号甚至能绕过校验）。
import { firstEmail } from '../services/business/email-addr.js';
// 收件人选取：数据源是 Odoo（与 CRM 页面同一套口径）
import { listMailAudience, resolveStageIds } from '../services/business/mail-audience.js';

const mail = new Hono<{ Variables: Variables }>();
mail.use('*', authMiddleware);

const now = nowIso;

/** 账户行脱敏：绝不返回 credential_* 三元组与用户名 */
function rowToAccount(row: Record<string, unknown>): Record<string, unknown> {
  const {
    credential_cipher,
    credential_iv,
    credential_tag,
    username,
    ...rest
  } = row;
  void credential_cipher;
  void credential_iv;
  void credential_tag;
  void username;
  return rest;
}

function loadOwnedAccount(
  user: AuthUser,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM mail_accounts WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

// ── 账户 ─────────────────────────────────────────────────────────────────────

mail.get('/accounts', (c) => {
  const user = c.get('user') as AuthUser;
  const conds: string[] = [];
  const params: unknown[] = [];
  if (user.role !== 'admin') {
    conds.push('owner_user_id = ?');
    params.push(user.id);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM mail_accounts ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY created_at DESC`,
    )
    .all(...params) as Array<Record<string, unknown>>;
  return c.json({ accounts: rows.map(rowToAccount) });
});

mail.post('/accounts', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const email = String(body?.email_address ?? '').trim();
  if (!isRfcishEmail(email)) {
    return c.json({ error: 'email_address 必须为合法邮箱' }, 400);
  }
  const smtpHost = String(body?.smtp_host ?? '').trim();
  if (!smtpHost) return c.json({ error: 'smtp_host 必填' }, 400);
  const password = String(body?.password ?? '');
  if (!password)
    return c.json({ error: 'password 必填（将加密存储，不回传）' }, 400);
  const webmailUrl = body?.webmail_url ? String(body.webmail_url) : null;
  if (webmailUrl && !webmailUrl.startsWith('https://')) {
    return c.json({ error: 'webmail_url 必须为 https 链接' }, 400);
  }
  const enc = encryptSecret(password);
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO mail_accounts (
        id, owner_user_id, email_address, display_name, provider,
        smtp_host, smtp_port, smtp_secure, imap_host, imap_port, username,
        credential_cipher, credential_iv, credential_tag, webmail_url,
        status, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      user.id,
      email,
      String(body?.display_name ?? ''),
      String(body?.provider ?? 'smtp'),
      smtpHost,
      Number(body?.smtp_port ?? 465) || 465,
      body?.smtp_secure === false ? 0 : 1,
      body?.imap_host ? String(body.imap_host) : null,
      body?.imap_port ? Number(body.imap_port) : null,
      String(body?.username ?? email),
      enc.cipher,
      enc.iv,
      enc.tag,
      webmailUrl,
      'active',
      now(),
      now(),
    );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'mail_account',
    objectId: id,
    action: 'create',
    afterSummary: email,
  });
  return c.json(
    {
      account: rowToAccount(
        getDb()
          .prepare('SELECT * FROM mail_accounts WHERE id = ?')
          .get(id) as Record<string, unknown>,
      ),
    },
    201,
  );
});

mail.patch('/accounts/:id', async (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账户不存在' }, 404);
  const body = await c.req.json().catch(() => null);
  const sets: string[] = ['updated_at = ?'];
  const params: unknown[] = [now()];
  for (const k of ['display_name', 'smtp_host', 'webmail_url']) {
    if (body?.[k] !== undefined) {
      if (
        k === 'webmail_url' &&
        body[k] &&
        !String(body[k]).startsWith('https://')
      ) {
        return c.json({ error: 'webmail_url 必须为 https 链接' }, 400);
      }
      sets.push(`${k} = ?`);
      params.push(body[k] === null ? null : String(body[k]));
    }
  }
  for (const k of ['smtp_port']) {
    if (body?.[k] !== undefined) {
      sets.push(`${k} = ?`);
      params.push(Number(body[k]) || 465);
    }
  }
  if (body?.smtp_secure !== undefined) {
    sets.push('smtp_secure = ?');
    params.push(body.smtp_secure ? 1 : 0);
  }
  if (body?.status !== undefined) {
    if (!['active', 'disabled'].includes(String(body.status))) {
      return c.json({ error: 'status 必须为 active / disabled' }, 400);
    }
    sets.push('status = ?');
    params.push(String(body.status));
  }
  if (body?.password) {
    const enc = encryptSecret(String(body.password));
    sets.push(
      'credential_cipher = ?',
      'credential_iv = ?',
      'credential_tag = ?',
    );
    params.push(enc.cipher, enc.iv, enc.tag);
  }
  params.push(row.id);
  getDb()
    .prepare(`UPDATE mail_accounts SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_account',
    objectId: String(row.id),
    action: 'update',
    afterSummary: Object.keys(body ?? {}).join(','),
  });
  return c.json({
    account: rowToAccount(
      getDb()
        .prepare('SELECT * FROM mail_accounts WHERE id = ?')
        .get(row.id) as Record<string, unknown>,
    ),
  });
});

mail.delete('/accounts/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账户不存在' }, 404);
  const used = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM mail_campaigns WHERE account_id = ? AND status IN ('queued','paused')",
    )
    .get(row.id) as { n: number };
  if (used.n > 0) {
    return c.json({ error: '该账户仍有排队中的邮件活动，请先取消活动' }, 409);
  }
  getDb().prepare('DELETE FROM mail_accounts WHERE id = ?').run(row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_account',
    objectId: String(row.id),
    action: 'delete',
    beforeSummary: String(row.email_address),
  });
  return c.json({ ok: true });
});

/** SMTP 连接测试（nodemailer verify）；错误信息脱敏，不回显凭据相关内容 */
mail.post('/accounts/:id/test', async (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账户不存在' }, 404);
  const { decryptSecret } = await import('../services/business/shared.js');
  const password = decryptSecret({
    cipher: row.credential_cipher as string | null,
    iv: row.credential_iv as string | null,
    tag: row.credential_tag as string | null,
  });
  if (!password) {
    return c.json(
      { ok: false, error: '凭据解密失败，请重新保存账户密码' },
      400,
    );
  }
  const transport = nodemailer.createTransport({
    host: String(row.smtp_host),
    port: Number(row.smtp_port ?? 465),
    secure: Number(row.smtp_secure ?? 1) === 1,
    auth: { user: String(row.username ?? row.email_address), pass: password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
  });
  try {
    await transport.verify();
    getDb()
      .prepare(
        'UPDATE mail_accounts SET last_test_at = ?, last_test_ok = 1, updated_at = ? WHERE id = ?',
      )
      .run(now(), now(), row.id);
    return c.json({ ok: true });
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    // 脱敏：只保留错误类目，不回显服务器回执细节（可能含账号信息）
    const safe = /auth|login|credential|password|535|530/i.test(raw)
      ? '认证失败：请检查用户名与授权码'
      : /timeout|ETIMEDOUT/i.test(raw)
        ? '连接超时：请检查 SMTP 地址与端口'
        : /ENOTFOUND|ECONNREFUSED/i.test(raw)
          ? '无法连接 SMTP 服务器'
          : '连接测试失败（详情见服务端日志）';
    getDb()
      .prepare(
        'UPDATE mail_accounts SET last_test_at = ?, last_test_ok = 0, updated_at = ? WHERE id = ?',
      )
      .run(now(), now(), row.id);
    return c.json({ ok: false, error: safe }, 400);
  } finally {
    transport.close();
  }
});

/** 收件同步：第一期不做 IMAP 拉取，如实返回未启用，不伪造收件数据 */
mail.post('/accounts/:id/sync', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedAccount(user, c.req.param('id'));
  if (!row) return c.json({ error: '账户不存在' }, 404);
  return c.json(
    {
      ok: false,
      note: 'IMAP 收件同步未启用（第一期仅支持发送与回复标记）。请通过「标记收到回复」维护回复状态。',
    },
    400,
  );
});

// ── 消息索引 ─────────────────────────────────────────────────────────────────

mail.get('/messages', (c) => {
  const user = c.get('user') as AuthUser;
  const conds: string[] = ['owner_user_id = ?'];
  const params: unknown[] = [user.id];
  if (user.role === 'admin' && c.req.query('all') === '1') {
    conds.length = 0;
    params.length = 0;
  }
  const direction = c.req.query('direction');
  if (direction) {
    conds.push('direction = ?');
    params.push(direction);
  }
  const customerId = c.req.query('customer_id');
  if (customerId) {
    conds.push('customer_id = ?');
    params.push(customerId);
  }
  const rows = getDb()
    .prepare(
      `SELECT m.*,
      (SELECT MIN(e.occurred_at) FROM mail_delivery_events e WHERE e.message_id = m.id AND e.event_type = 'opened') AS first_opened_at
      FROM mail_messages m WHERE ${conds.join(' AND ')} ORDER BY m.created_at DESC LIMIT 100`,
    )
    .all(...params);
  return c.json({ messages: rows });
});

mail.get('/messages/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM mail_messages WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || (user.role !== 'admin' && row.owner_user_id !== user.id)) {
    return c.json({ error: '消息不存在' }, 404);
  }
  const events = getDb()
    .prepare(
      'SELECT * FROM mail_delivery_events WHERE message_id = ? ORDER BY occurred_at DESC',
    )
    .all(row.id);
  return c.json({ message: row, events });
});

/** 回复闭环：人工标记收到回复 → 消息置 replied + 事件 + 客户时间线 */
mail.post('/messages/:id/reply-received', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM mail_messages WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || (user.role !== 'admin' && row.owner_user_id !== user.id)) {
    return c.json({ error: '消息不存在' }, 404);
  }
  if (row.status === 'replied') return c.json({ ok: true, already: true });
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("UPDATE mail_messages SET status = 'replied' WHERE id = ?").run(
      row.id,
    );
    db.prepare(
      'INSERT INTO mail_delivery_events (id, message_id, campaign_id, event_type, detail, occurred_at) VALUES (?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      String(row.id),
      row.campaign_id,
      'replied',
      '人工标记收到回复',
      now(),
    );
    if (row.customer_id) {
      writeTimeline({
        customerId: String(row.customer_id),
        ownerUserId: String(row.owner_user_id),
        eventType: 'email',
        summary: `客户回复邮件：${String(row.subject ?? '')}`,
        refModule: 'mail',
        refId: String(row.id),
        operatorKind: 'user',
        createdBy: user.id,
      });
    }
  });
  tx();
  return c.json({ ok: true });
});

// ── 活动 ─────────────────────────────────────────────────────────────────────

function loadOwnedCampaign(
  user: AuthUser,
  id: string,
): Record<string, unknown> | null {
  const row = getDb()
    .prepare('SELECT * FROM mail_campaigns WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (user.role !== 'admin' && row.owner_user_id !== user.id) return null;
  return row;
}

mail.get('/campaigns', (c) => {
  const user = c.get('user') as AuthUser;
  const conds: string[] = [];
  const params: unknown[] = [];
  if (user.role !== 'admin') {
    conds.push('owner_user_id = ?');
    params.push(user.id);
  }
  const status = c.req.query('status');
  if (status) {
    conds.push('status = ?');
    params.push(status);
  }
  const rows = getDb()
    .prepare(
      // 【T24②】活动卡需展示「收件人 / 待发送 / 已抑制」：
      // 在不改表结构的前提下，用只读聚合子查询补两个计数字段（向后兼容的响应扩展）
      `SELECT m.*,
      (SELECT COUNT(*) FROM mail_delivery_events e WHERE e.campaign_id = m.id AND e.event_type = 'opened') AS opened_count,
      (SELECT COUNT(*) FROM mail_campaign_recipients r WHERE r.campaign_id = m.id AND r.status = 'pending') AS pending_count,
      (SELECT COUNT(*) FROM mail_campaign_recipients r WHERE r.campaign_id = m.id AND r.status = 'suppressed') AS suppressed_count
      FROM mail_campaigns m ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY m.created_at DESC LIMIT 100`,
    )
    .all(...params);
  return c.json({ campaigns: rows });
});

/**
 * 【T17-B2-4】圈人预览：入参同创建（customer_ids/from_pool/filters）→
 * 实时返回 willSend / skipped{suppressed,noEmail} / preview 前 20 条。
 * 口径与 worker 抑制跳过一致（suppressionReason 同函数）。
 */
mail.post('/campaigns/preview-recipients', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => ({}))) as {
    customer_ids?: string[];
    from_pool?: boolean;
    industry?: string;
    region?: string;
    q?: string;
    /** 阶段筛选：包含（stage_id 或阶段名）—— 新增，业务人员按阶段圈人 */
    include_stages?: Array<string | number>;
    /** 阶段筛选：排除 —— 「私海某阶段不群发」就是靠它 */
    exclude_stages?: Array<string | number>;
    limit?: number;
  };
  const customerIds = Array.isArray(body.customer_ids) ? body.customer_ids.map(String) : [];
  const rows: Array<{ name: string | null; email: string | null; customer_id: string | null; source: string }> = [];

  // 🔴 2026-11-05：数据源从旧 SQLite 切到 Odoo（crm.lead + res.partner）。
  //    口径与 CRM 页面完全一致：公海 = Odoo 无负责人，阶段 = crm.stage。
  const includeStageIds = await resolveStageIds(body.include_stages);
  const excludeStageIds = await resolveStageIds(body.exclude_stages);

  if (customerIds.length > 0) {
    // 指名客户：只校验「存在 + 我的 / 公海」，阶段筛选对指名不生效
    // （用户明确选了人，不该被阶段规则偷偷剔掉）
    const all = await listMailAudience({
      pool: 'all',
      ownerUserId: user.role === 'admin' ? '' : user.id,
      limit: 500,
    });
    const byId = new Map(all.map((r) => [r.customer_id, r]));
    for (const cid of customerIds) {
      const hit = byId.get(cid);
      if (hit) rows.push({ name: hit.name, email: hit.email, customer_id: hit.customer_id, source: 'crm' });
    }
  }
  if (body.from_pool) {
    const scope = (body as { pool?: string }).pool === 'private' ? 'private' : 'public';
    const poolRows = await listMailAudience({
      pool: scope,
      ownerUserId: scope === 'private' ? user.id : undefined,
      includeStageIds,
      excludeStageIds,
      industry: body.industry ? String(body.industry) : undefined,
      region: body.region ? String(body.region) : undefined,
      q: body.q ? String(body.q) : undefined,
      limit: Math.min(500, Number(body.limit ?? 200) || 200),
    });
    for (const it of poolRows) {
      rows.push({ name: it.name, email: it.email, customer_id: it.customer_id, source: 'pool' });
    }
  }

  const suppressions = getDb()
    .prepare('SELECT email FROM mail_suppressions WHERE owner_user_id = ?')
    .all(user.id) as Array<{ email: string }>;
  let suppressed = 0;
  let noEmail = 0;
  const willSendList: Array<{ name: string; email: string; source: string }> = [];
  const seenEmails = new Set<string>();
  for (const r of rows) {
    if (!r.email) { noEmail += 1; continue; }
    const email = r.email.toLowerCase();
    if (seenEmails.has(email)) continue; // 去重
    seenEmails.add(email);
    const reason = suppressionReason(
      email,
      suppressions,
      r.customer_id
        ? (getDb().prepare('SELECT unsubscribe_status, do_not_contact FROM crm_customers WHERE id = ?').get(r.customer_id) as { unsubscribe_status?: string; do_not_contact?: number } | undefined)
        : null,
    );
    if (reason) { suppressed += 1; continue; }
    willSendList.push({ name: r.name ?? r.email, email, source: r.source });
  }
  return c.json({
    willSend: willSendList.length,
    skipped: { suppressed, noEmail, duplicate: rows.length - suppressed - noEmail - willSendList.length },
    preview: willSendList.slice(0, 20),
  });
});

mail.get('/campaigns/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  const recipients = getDb()
    .prepare(
      'SELECT * FROM mail_campaign_recipients WHERE campaign_id = ? ORDER BY created_at ASC LIMIT 500',
    )
    .all(row.id);
  const events = getDb()
    .prepare(
      'SELECT event_type, COUNT(*) AS n FROM mail_delivery_events WHERE campaign_id = ? GROUP BY event_type',
    )
    .all(row.id);
  // 【T17-B2-2】打开率闭环：sent/opened/open_rate/unsubscribed
  const sentCount = getDb()
    .prepare("SELECT COUNT(*) AS n FROM mail_campaign_recipients WHERE campaign_id = ? AND status = 'sent'")
    .get(row.id) as { n: number };
  const openedCount = getDb()
    .prepare(
      `SELECT COUNT(DISTINCT r.id) AS n FROM mail_campaign_recipients r
       JOIN mail_messages m ON m.campaign_id = r.campaign_id AND m.to_addr = r.email
       WHERE r.campaign_id = ? AND r.status = 'sent'
         AND EXISTS (SELECT 1 FROM mail_delivery_events e WHERE e.message_id = m.id AND e.event_type = 'opened')`,
    )
    .get(row.id) as { n: number };
  const unsubscribed = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_suppressions s
       WHERE s.owner_user_id = ? AND EXISTS (
         SELECT 1 FROM mail_campaign_recipients r WHERE r.campaign_id = ? AND LOWER(r.email) = LOWER(s.email)
       )`,
    )
    .get(row.owner_user_id, row.id) as { n: number };
  const openRate = sentCount.n > 0 ? Math.round((openedCount.n / sentCount.n) * 1000) / 10 : 0;
  return c.json({
    campaign: row,
    recipients,
    events,
    report: {
      sent: sentCount.n,
      opened: openedCount.n,
      open_rate: openRate,
      unsubscribed: unsubscribed.n,
    },
  });
});

// 🔴 2026-11-05：原 `primaryEmailOf`（读 crm_contacts）与
//    `listPublicPoolCustomerIds`（读 crm_customers + tags 公海标记）
//    已随数据源切换删除 —— 二者读的都是旧 SQLite，与 CRM 页面（Odoo）不一致。
//    现在统一由 `services/business/mail-audience.ts` 的 `listMailAudience()`
//    提供：邮箱取 res.partner.email（回落 crm.lead.email_from），
//    公海 = Odoo 无负责人，阶段按 stage_id 过滤。

mail.post('/campaigns', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const name = String(body?.name ?? '').trim();
  if (!name) return c.json({ error: 'name 必填' }, 400);
  const subject = String(body?.subject ?? '').trim();
  if (!subject) return c.json({ error: 'subject 必填' }, 400);
  const bodyText = String(body?.body ?? '');
  if (!bodyText.trim()) return c.json({ error: 'body 必填' }, 400);
  // 定时发送（审计 B4）：前端把 datetime-local 值转成 UTC ISO（带 Z）提交，
  // 服务端只做归一化校验；留空表示审批通过后立即入队发送。
  const scheduledRaw = String(body?.scheduled_at ?? '').trim();
  let scheduledAt: string | null = null;
  if (scheduledRaw) {
    const ts = Date.parse(
      scheduledRaw.includes('T') ? scheduledRaw : scheduledRaw.replace(' ', 'T'),
    );
    if (!Number.isFinite(ts)) {
      return c.json({ error: 'scheduled_at 时间格式无效' }, 400);
    }
    scheduledAt = new Date(ts).toISOString();
  }
  const accountId = String(body?.account_id ?? '');
  const account = getDb()
    .prepare("SELECT * FROM mail_accounts WHERE id = ? AND status = 'active'")
    .get(accountId) as Record<string, unknown> | undefined;
  if (
    !account ||
    (user.role !== 'admin' && account.owner_user_id !== user.id)
  ) {
    return c.json({ error: '发件账户不存在或未启用' }, 404);
  }
  const customerIds: string[] = Array.isArray(body?.customer_ids)
    ? body.customer_ids.map(String)
    : [];
  // 公海开发信模式：from_pool 与 customer_ids 二选一，命中时以公海取数为准
  const fromPool = body?.from_pool ?? null;
  let poolMatched: number | null = null;
  let effectiveCustomerIds = customerIds;
  if (fromPool) {
    const limit = Math.min(
      500,
      Math.max(1, Number(fromPool.limit ?? 100) || 100),
    );
    // 🔴 数据源 = Odoo。归属口径与 CRM 页面一致：
    //    public = Odoo 无负责人；private = 有负责人（普通成员只看自己的）。
    //    支持按阶段包含/排除 —— 「私海某阶段不群发」由 exclude_stages 表达。
    const scope =
      fromPool.pool === 'private' ? ('private' as const) : ('public' as const);
    const poolRows = await listMailAudience({
      pool: scope,
      // 私海场景要限定到本人（管理员可选看全员，但群发默认只发自己的）
      ownerUserId: scope === 'private' ? user.id : undefined,
      includeStageIds: await resolveStageIds(fromPool.include_stages),
      excludeStageIds: await resolveStageIds(fromPool.exclude_stages),
      industry: fromPool.industry ? String(fromPool.industry) : undefined,
      region: fromPool.region ? String(fromPool.region) : undefined,
      q: fromPool.q ? String(fromPool.q) : undefined,
      limit,
    });
    effectiveCustomerIds = poolRows.map((r) => r.customer_id);
    poolMatched = effectiveCustomerIds.length;
    if (!effectiveCustomerIds.length) {
      const scopeLabel = scope === 'private' ? '我的私海' : '公海';
      return c.json(
        {
          error: `${scopeLabel}中没有可开发客户（Odoo 中${scope === 'private' ? '有负责人但不是我' : '无负责人'}的线索，且需有可用邮箱；如设了阶段排除，请确认条件）`,
        },
        400,
      );
    }
  }
  if (!effectiveCustomerIds.length)
    return c.json({ error: 'customer_ids 不能为空' }, 400);
  if (effectiveCustomerIds.length > 500) {
    return c.json({ error: '单次活动最多 500 位收件客户' }, 400);
  }
  // 发送后自动交接：auto_claim=true 时发送成功的收件客户自动转入目标用户
  // 私海并写入 lifecycle_stage（默认「已开发」）。目标用户必须存在。
  const autoClaim = body?.auto_claim === true;
  let claimTargetUserId = user.id;
  if (autoClaim && body?.claim_target_user_id) {
    const targetId = String(body.claim_target_user_id);
    if (targetId !== user.id && user.role !== 'admin') {
      return c.json({ error: '仅管理员可指定转入他人私海' }, 403);
    }
    const target = getDb()
      .prepare('SELECT id FROM users WHERE id = ?')
      .get(targetId);
    if (!target)
      return c.json({ error: 'claim_target_user_id 用户不存在' }, 404);
    claimTargetUserId = targetId;
  }
  const postSendStage = autoClaim
    ? body?.post_send_stage !== undefined
      ? String(body.post_send_stage).trim()
      : '已开发'
    : '';
  const db = getDb();
  // 先过一遍收件人资格校验，再落库：客户不存在/不可见、邮箱缺失或不合法时
  // 不计入收件人。若最终为 0，直接拒绝创建——当前没有「创建后补收件人」的
  // 入口，空活动既发不出去，也无法在审批时补齐。
  //
  // 🔴 2026-11-05：校验一律走 Odoo 口径（与 CRM 页面同一真源）。
  //    「我的」= Odoo 负责人映射到我；「公海」= Odoo 无负责人。
  const recipients: Array<{ customerId: string; email: string }> = [];
  let invalid = 0;
  {
    const all = await listMailAudience({
      pool: 'all',
      limit: 500,
    });
    const byId = new Map(all.map((r) => [r.customer_id, r]));
    for (const cid of effectiveCustomerIds) {
      const hit = byId.get(cid);
      if (!hit) {
        invalid += 1;
        continue;
      }
      // 可见性：管理员全见；普通成员只能发自己的私海 + 公海
      if (
        user.role !== 'admin' &&
        hit.pool === 'private' &&
        hit.owner_user_id !== user.id
      ) {
        invalid += 1;
        continue;
      }
      if (!isRfcishEmail(hit.email)) {
        invalid += 1;
        continue;
      }
      recipients.push({ customerId: cid, email: hit.email });
    }
  }
  if (recipients.length === 0) {
    return c.json(
      {
        error: `没有可用收件人（${invalid} 位客户被跳过：客户不存在、不可见，或主联系人邮箱缺失/无效）`,
        code: 'no_recipients',
      },
      400,
    );
  }
  const id = randomUUID();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO mail_campaigns (
        id, owner_user_id, account_id, name, subject, body, status,
        total_recipients, daily_limit, per_minute_limit, scheduled_at, scheduled_start_at, version,
        auto_claim, claim_target_user_id, post_send_stage,
        created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      user.id,
      accountId,
      name,
      subject,
      bodyText,
      'draft',
      0,
      Number(body?.daily_limit ?? 200) || 200,
      Number(body?.per_minute_limit ?? 10) || 10,
      scheduledAt,
      String(body?.scheduled_start_at ?? '').trim() || null,  // 【T17-B2】定时开始
      1,
      autoClaim ? 1 : 0,
      autoClaim ? claimTargetUserId : null,
      postSendStage,
      user.id,
      now(),
      now(),
    );
    for (const recipient of recipients) {
      db.prepare(
        'INSERT INTO mail_campaign_recipients (id, campaign_id, customer_id, email, status, created_at) VALUES (?,?,?,?,?,?)',
      ).run(
        randomUUID(),
        id,
        recipient.customerId,
        recipient.email,
        'pending',
        now(),
      );
    }
    db.prepare(
      'UPDATE mail_campaigns SET total_recipients = ?, updated_at = ? WHERE id = ?',
    ).run(recipients.length, now(), id);
  });
  tx();
  const totalRow = getDb()
    .prepare('SELECT total_recipients AS n FROM mail_campaigns WHERE id = ?')
    .get(id) as { n: number } | undefined;
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'mail_campaign',
    objectId: id,
    action: 'create',
    afterSummary: `${name}（${totalRow?.n ?? 0} 位收件人${poolMatched !== null ? '，公海取数' : ''}${autoClaim ? '，发送后自动转私海' : ''}${scheduledAt ? `，定时 ${scheduledAt.slice(0, 16).replace('T', ' ')}` : ''}）`,
  });
  return c.json(
    {
      campaign: getDb()
        .prepare('SELECT * FROM mail_campaigns WHERE id = ?')
        .get(id),
      pool_matched: poolMatched,
    },
    201,
  );
});

/** 预览：对前 3 位收件人做变量渲染（{{name}} 等），检查发送内容 */
mail.get('/campaigns/:id/preview', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  const recipients = getDb()
    .prepare(
      "SELECT r.*, cu.name AS customer_name FROM mail_campaign_recipients r LEFT JOIN crm_customers cu ON cu.id = r.customer_id WHERE r.campaign_id = ? AND r.status = 'pending' ORDER BY r.created_at ASC LIMIT 3",
    )
    .all(row.id) as Array<Record<string, unknown>>;
  return c.json({
    preview: recipients.map((r) => ({
      email: r.email,
      customer_name: r.customer_name,
      subject: renderMailTemplate(String(row.subject), {
        name: String(r.customer_name ?? ''),
        email: String(r.email ?? ''),
      }),
      body: renderMailTemplate(String(row.body), {
        name: String(r.customer_name ?? ''),
        email: String(r.email ?? ''),
      }),
    })),
  });
});

/** 提交人审：执行真实抑制检查（名单/退订/投诉/禁联）→ pending_approval */
mail.post('/campaigns/:id/submit', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  if (row.status !== 'draft') {
    return c.json(
      { error: `仅草稿可提交（当前「${String(row.status)}」）` },
      400,
    );
  }
  // 【T17-B2-3】退订链接强制：正文须含退订入口（合规硬要求）
  const bodyText = String(row.body ?? '');
  if (!/unsubscribe|退订|取消订阅|\/unsubscribe/i.test(bodyText)) {
    return c.json(
      {
        error: '群发正文必须包含退订链接（合规要求）。可一键插入标准退订段落。',
        code: 'missing_unsubscribe',
      },
      400,
    );
  }
  const suppressions = getDb()
    .prepare('SELECT email FROM mail_suppressions WHERE owner_user_id = ?')
    .all(row.owner_user_id) as Array<{ email: string }>;
  const recipients = getDb()
    .prepare(
      "SELECT id, email, customer_id FROM mail_campaign_recipients WHERE campaign_id = ? AND status = 'pending'",
    )
    .all(row.id) as Array<{
    id: string;
    email: string;
    customer_id: string | null;
  }>;
  let suppressed = 0;
  for (const r of recipients) {
    let customer: {
      unsubscribe_status?: string;
      do_not_contact?: number;
    } | null = null;
    if (r.customer_id) {
      customer = getDb()
        .prepare(
          'SELECT unsubscribe_status, do_not_contact FROM crm_customers WHERE id = ?',
        )
        .get(r.customer_id) as typeof customer;
    }
    const reason = suppressionReason(r.email, suppressions, customer);
    if (reason) {
      getDb()
        .prepare(
          "UPDATE mail_campaign_recipients SET status = 'suppressed', reason = ? WHERE id = ?",
        )
        .run(reason, r.id);
      suppressed += 1;
    }
  }
  const remaining = recipients.length - suppressed;
  // 全部被抑制时若进入待审批，审批接口必然以「没有待发送收件人」失败，
  // 活动会卡死在 pending_approval。这里直接拦在提交前，保持草稿可取消。
  if (remaining === 0) {
    return c.json(
      {
        error:
          recipients.length === 0
            ? '活动没有收件人，无法提交审批'
            : '收件人全部在抑制名单中（退订/投诉），没有可发送对象；活动保持草稿',
        code: 'no_recipients',
      },
      400,
    );
  }
  getDb()
    .prepare(
      "UPDATE mail_campaigns SET status = 'pending_approval', version = version + 1, updated_at = ? WHERE id = ?",
    )
    .run(now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_campaign',
    objectId: String(row.id),
    action: 'submit_for_approval',
    afterSummary: `suppressed=${suppressed} pending=${remaining}`,
  });
  return c.json({
    ok: true,
    suppressed,
    remaining,
  });
});

/** 人审通过 → 直接入队（worker 限速发送）；审批回避：不能自批 */
mail.post('/campaigns/:id/approve', (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可审批' }, 403);
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  if (row.status !== 'pending_approval') {
    return c.json({ error: '该活动不在待审批状态' }, 400);
  }
  if (row.created_by === user.id) {
    return c.json({ error: '审批人不能是提交人本人（审批回避）' }, 403);
  }
  const pending = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM mail_campaign_recipients WHERE campaign_id = ? AND status = 'pending'",
    )
    .get(row.id) as { n: number };
  if (pending.n === 0) {
    return c.json(
      { error: '没有待发送收件人（全部被抑制），请取消该活动' },
      400,
    );
  }
  getDb()
    .prepare(
      "UPDATE mail_campaigns SET status = 'queued', version = version + 1, updated_at = ? WHERE id = ?",
    )
    .run(now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_campaign',
    objectId: String(row.id),
    action: 'approve_and_queue',
    afterSummary: `recipients=${pending.n} approver=${user.id}`,
  });
  return c.json({ ok: true, queued_recipients: pending.n });
});

mail.post('/campaigns/:id/pause', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  if (row.status !== 'queued')
    return c.json({ error: '仅排队中的活动可暂停' }, 400);
  getDb()
    .prepare(
      "UPDATE mail_campaigns SET status = 'paused', updated_at = ? WHERE id = ?",
    )
    .run(now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_campaign',
    objectId: String(row.id),
    action: 'pause',
  });
  return c.json({ ok: true });
});

mail.post('/campaigns/:id/resume', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  if (row.status !== 'paused')
    return c.json({ error: '仅已暂停的活动可恢复' }, 400);
  getDb()
    .prepare(
      "UPDATE mail_campaigns SET status = 'queued', updated_at = ? WHERE id = ?",
    )
    .run(now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_campaign',
    objectId: String(row.id),
    action: 'resume',
  });
  return c.json({ ok: true });
});

mail.post('/campaigns/:id/cancel', (c) => {
  const user = c.get('user') as AuthUser;
  const row = loadOwnedCampaign(user, c.req.param('id'));
  if (!row) return c.json({ error: '活动不存在' }, 404);
  if (
    !['draft', 'pending_approval', 'queued', 'paused'].includes(
      String(row.status),
    )
  ) {
    return c.json({ error: `当前状态（${String(row.status)}）不可取消` }, 400);
  }
  getDb()
    .prepare(
      "UPDATE mail_campaigns SET status = 'canceled', updated_at = ? WHERE id = ?",
    )
    .run(now(), row.id);
  writeAudit({
    ownerUserId: String(row.owner_user_id),
    actorId: user.id,
    objectType: 'mail_campaign',
    objectId: String(row.id),
    action: 'cancel',
  });
  return c.json({ ok: true });
});

// ── 抑制名单 ─────────────────────────────────────────────────────────────────

mail.get('/suppressions', (c) => {
  const user = c.get('user') as AuthUser;
  const rows = getDb()
    .prepare(
      'SELECT * FROM mail_suppressions WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 500',
    )
    .all(user.id);
  return c.json({ suppressions: rows });
});

mail.post('/suppressions', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const email = String(body?.email ?? '')
    .trim()
    .toLowerCase();
  if (!isRfcishEmail(email))
    return c.json({ error: 'email 必须为合法邮箱' }, 400);
  const reason = String(body?.reason ?? 'manual');
  if (!['unsubscribe', 'complaint', 'hard_bounce', 'manual'].includes(reason)) {
    return c.json(
      { error: 'reason 必须为 unsubscribe/complaint/hard_bounce/manual' },
      400,
    );
  }
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO mail_suppressions (id, owner_user_id, email, reason, customer_id, note, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(owner_user_id, email) DO UPDATE SET reason = excluded.reason, note = excluded.note`,
    )
    .run(
      id,
      user.id,
      email,
      reason,
      body?.customer_id ? String(body.customer_id) : null,
      String(body?.note ?? ''),
      user.id,
      now(),
    );
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'mail_suppression',
    objectId: email,
    action: 'upsert',
    afterSummary: reason,
  });
  return c.json({ ok: true }, 201);
});

mail.delete('/suppressions/:id', (c) => {
  const user = c.get('user') as AuthUser;
  const row = getDb()
    .prepare('SELECT * FROM mail_suppressions WHERE id = ?')
    .get(c.req.param('id')) as Record<string, unknown> | undefined;
  if (!row || row.owner_user_id !== user.id) {
    return c.json({ error: '抑制记录不存在' }, 404);
  }
  getDb().prepare('DELETE FROM mail_suppressions WHERE id = ?').run(row.id);
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'mail_suppression',
    objectId: String(row.email),
    action: 'delete',
  });
  return c.json({ ok: true });
});

// ── 邮件驾驶舱数据 ───────────────────────────────────────────────────────────

mail.get('/dashboard', (c) => {
  const user = c.get('user') as AuthUser;
  const range = c.req.query('range') === '30d' ? 30 : 7;
  const db = getDb();
  const scope = user.role === 'admin' ? '' : 'AND owner_user_id = ?';
  const params: unknown[] = user.role === 'admin' ? [] : [user.id];
  const since = new Date(Date.now() - range * 86_400_000).toISOString();
  const sent = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_messages WHERE direction = 'out' AND status = 'sent' AND created_at >= ? ${scope}`,
    )
    .get(since, ...params) as { n: number };
  const daily = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM mail_messages
      WHERE direction = 'out' AND status = 'sent' AND created_at >= ? ${scope}
      GROUP BY day ORDER BY day ASC`,
    )
    .all(since, ...params) as Array<{ day: string; n: number }>;
  const topCampaigns = db
    .prepare(
      `SELECT id, name, status, total_recipients, sent_count, failed_count FROM mail_campaigns
      WHERE status != 'draft' ${scope} ORDER BY created_at DESC LIMIT 5`,
    )
    .all(...params);
  const suppressionCount = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_suppressions WHERE owner_user_id = ?`,
    )
    .get(user.id) as { n: number };
  const accounts = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_accounts WHERE status = 'active' ${scope}`,
    )
    .get(...params) as { n: number };
  // 打开数：真实追踪像素事件（每封邮件记首次打开）。未配置
  // mail.public_base_url 时像素不会发出，opens 恒为 0 —— 属实情而非伪造。
  const opened = db
    .prepare(
      `SELECT COUNT(*) AS n FROM mail_delivery_events e
      JOIN mail_messages m ON m.id = e.message_id
      WHERE e.event_type = 'opened' AND m.direction = 'out' AND e.occurred_at >= ? ${scope}`,
    )
    .get(since, ...params) as { n: number };
  return c.json({
    range_days: range,
    sent_total: sent.n,
    daily,
    top_campaigns: topCampaigns,
    suppressions: suppressionCount.n,
    active_accounts: accounts.n,
    opens: opened.n,
    tracking_base_url_set: Boolean(
      String(getRouterState('mail.public_base_url') ?? '').trim(),
    ),
    clicks: 'not_enabled',
  });
});

// ── 打开追踪配置（router_state KV；仅管理员可改）─────────────────────────────

mail.get('/config/track-base-url', (c) => {
  c.get('user');
  return c.json({
    base_url: getRouterState('mail.public_base_url') ?? '',
    verify: readTrackVerifyState(),
    note: '填入外网可达的平台地址（如 https://crm.example.com）。未配置时邮件不带打开追踪像素。',
  });
});

mail.put('/config/track-base-url', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可修改' }, 403);
  const body = await c.req.json().catch(() => null);
  const raw = String(body?.base_url ?? '').trim().replace(/\/+$/, '');
  if (raw && !/^https?:\/\//i.test(raw)) {
    return c.json({ error: '必须以 http:// 或 https:// 开头' }, 400);
  }
  setRouterState('mail.public_base_url', raw);
  // 地址变了，上次的检查结论不再适用，作废以免看板展示过期结论
  setRouterState(TRACK_VERIFY_KEY, '');
  writeAudit({
    ownerUserId: user.id,
    actorId: user.id,
    objectType: 'mail_config',
    objectId: 'track-base-url',
    action: 'update',
    afterSummary: raw || '（已清空，关闭打开追踪）',
  });
  return c.json({ ok: true, base_url: raw });
});

// ── 追踪地址自检（管理员）────────────────────────────────────────────────────
// 为什么需要：把追踪地址配成自签证书或裸 IP 时，邮箱客户端会拒绝加载追踪图片，
// 「客户打开」将恒为 0，而配置页没有任何地方能发现这一点。本接口由服务端真实
// 请求一次像素端点，区分「不可达」「证书不受信任」「正常」三种情况并缓存结论。

const TRACK_VERIFY_KEY = 'mail.track_verify';

/** 需要区分开的 TLS 校验失败：能连通，只是证书不被信任 */
const TLS_VERIFY_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

interface TrackCertInfo {
  subject: string;
  issuer: string;
  self_signed: boolean;
  valid_to: string;
}

interface TrackVerifyState {
  ok: boolean;
  reason: string;
  message: string;
  url?: string;
  checked_at?: string;
  http_status?: number;
  cert?: TrackCertInfo;
}

interface ProbeAttempt {
  ok: boolean;
  status?: number;
  contentType?: string;
  cert?: TrackCertInfo;
  errorCode?: string;
  errorMessage?: string;
}

function probeTrackEndpoint(
  target: string,
  rejectUnauthorized: boolean,
  timeoutMs: number,
): Promise<ProbeAttempt> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: ProbeAttempt) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    const mod = target.startsWith('https:') ? https : http;
    let req: http.ClientRequest;
    try {
      req = mod.get(
        target,
        { timeout: timeoutMs, rejectUnauthorized },
        (res) => {
          const socket = res.socket as unknown as {
            getPeerCertificate?: () => {
              subject?: Record<string, string>;
              issuer?: Record<string, string>;
              valid_to?: string;
            };
          };
          let cert: TrackCertInfo | undefined;
          try {
            const raw = socket?.getPeerCertificate?.();
            if (raw?.subject) {
              const subject = raw.subject.CN ?? '';
              const issuer = raw.issuer?.CN ?? '';
              cert = {
                subject,
                issuer,
                self_signed: Boolean(subject) && subject === issuer,
                valid_to: raw.valid_to ?? '',
              };
            }
          } catch {
            // 读取证书失败不影响可达性结论
          }
          const status = res.statusCode ?? 0;
          res.resume();
          finish({
            ok: status >= 200 && status < 400,
            status,
            contentType: String(res.headers['content-type'] ?? ''),
            cert,
          });
        },
      );
    } catch (e) {
      finish({
        ok: false,
        errorCode: 'request_failed',
        errorMessage: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, errorCode: 'timeout' });
    });
    req.on('error', (e: NodeJS.ErrnoException) => {
      finish({ ok: false, errorCode: e.code ?? 'error', errorMessage: e.message });
    });
  });
}

async function verifyTrackBaseUrl(baseUrl: string): Promise<TrackVerifyState> {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return {
      ok: false,
      reason: 'invalid_url',
      message: '地址格式不正确：需以 http:// 或 https:// 开头',
    };
  }
  const host = parsed.hostname;
  const isIpLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
  const target = new URL('/api/track/open/verify-probe', parsed).toString();
  const first = await probeTrackEndpoint(target, true, 6_000);

  if (first.ok) {
    const note = isIpLiteral
      ? `（提示：当前用 IP 地址 ${host} 访问，部分邮箱客户端会因证书域名不匹配而拦截图片，建议改用受信任证书的域名）`
      : '';
    return {
      ok: true,
      reason: 'ok',
      message: `地址可达、证书受信任，追踪像素可以正常回源${note}`,
      http_status: first.status,
      cert: first.cert,
    };
  }

  // 证书不受信任时再试一次（跳过校验），用于区分「连不通」与「连得通但证书不被信任」
  if (first.errorCode && TLS_VERIFY_CODES.has(first.errorCode)) {
    const second = await probeTrackEndpoint(target, false, 6_000);
    const cert = second.cert;
    const detail = cert
      ? `证书主体 ${cert.subject || '未知'}／签发者 ${cert.issuer || '未知'}${cert.self_signed ? '（自签）' : ''}`
      : '未能读取证书';
    if (second.ok) {
      return {
        ok: false,
        reason: 'cert_untrusted',
        message: `地址能连通，但 HTTPS 证书不受信任：${detail}。主流邮箱客户端会拒绝加载追踪图片，「客户打开」将持续为 0；请改用受公共 CA 签发证书的域名。`,
        http_status: second.status,
        cert,
      };
    }
    return {
      ok: false,
      reason: 'cert_untrusted_unreachable',
      message: `HTTPS 证书不受信任（${detail}），且跳过校验后仍无法连通，请检查地址与端口。`,
      cert,
    };
  }

  const code = first.errorCode ?? '';
  const message =
    code === 'timeout'
      ? '连接超时：地址在 6 秒内没有响应，请确认外网可访问'
      : ['ENOTFOUND', 'EAI_AGAIN'].includes(code)
        ? '域名无法解析：请检查地址拼写与 DNS'
        : code === 'ECONNREFUSED'
          ? '连接被拒绝：端口未开放或被防火墙拦截'
          : first.status
            ? `地址返回 HTTP ${first.status}，追踪像素应为 200`
            : `无法连通（${code || '未知错误'}）${isIpLiteral ? `；当前使用 IP 地址 ${host}，建议改用域名` : ''}`;
  return {
    ok: false,
    reason: first.status ? 'http_error' : 'unreachable',
    message,
    http_status: first.status,
    cert: first.cert,
  };
}

function readTrackVerifyState(): TrackVerifyState | null {
  const cached = getRouterState(TRACK_VERIFY_KEY);
  if (!cached) return null;
  try {
    return JSON.parse(cached) as TrackVerifyState;
  } catch {
    return null;
  }
}

mail.post('/config/track-base-url/verify', async (c) => {
  const user = c.get('user') as AuthUser;
  if (user.role !== 'admin') return c.json({ error: '仅管理员可检查' }, 403);
  const body = await c.req.json().catch(() => null);
  const raw = String(body?.base_url ?? '').trim().replace(/\/+$/, '');
  const target = raw || (getRouterState('mail.public_base_url') ?? '');
  if (!target) {
    const state: TrackVerifyState = {
      ok: false,
      reason: 'not_configured',
      message:
        '未配置追踪地址：邮件不带追踪像素，「客户打开」显示「未启用」（而不是 0）。填写外网可达地址后即可统计。',
      checked_at: now(),
    };
    setRouterState(TRACK_VERIFY_KEY, JSON.stringify(state));
    return c.json(state);
  }
  const probe = await verifyTrackBaseUrl(target);
  const state: TrackVerifyState = {
    ...probe,
    url: target,
    checked_at: now(),
  };
  setRouterState(TRACK_VERIFY_KEY, JSON.stringify(state));
  return c.json(state);
});

// ── 一对一沟通邮件：单封真实发送 + 客户时间线归档 ────────────────────────────

mail.post('/one-to-one', async (c) => {
  const user = c.get('user') as AuthUser;
  const body = await c.req.json().catch(() => null);
  const customerId = String(body?.customer_id ?? '').trim();
  const subject = String(body?.subject ?? '').trim();
  const text = String(body?.body ?? '');
  if (!customerId) return c.json({ error: 'customer_id 必填' }, 400);
  if (!subject) return c.json({ error: 'subject 必填' }, 400);
  if (!text.trim()) return c.json({ error: 'body 必填' }, 400);
  const db = getDb();

  /**
   * 客户来源有两条路：
   *   - `odo:<lead_id>`：CRM 页面传的 id。CRM 早已整体切到 Odoo，但这里原先只查
   *     SQLite `crm_customers`（那张表的 id 是 UUID）⇒ `WHERE id='odo:1016'`
   *     必然查不到 ⇒ 404「客户不存在」。**这就是「发邮件」对全部 Odoo 客户失效的原因。**
   *   - UUID：历史 SQLite 客户，保留兼容。
   */
  const isOdooCustomer = customerId.startsWith('odo:');
  let customer: {
    id: string;
    owner_user_id: string;
    name: string;
    tags: string | null;
  };
  let odooEmail = '';

  if (isOdooCustomer) {
    const { getCustomer } = await import('../services/crm-odoo.js');
    const cust = await getCustomer(customerId);
    if (!cust) return c.json({ error: '客户不存在' }, 404);
    customer = {
      id: cust.id,
      owner_user_id: cust.owner_user_id,
      name: cust.name,
      tags: Array.isArray(cust.tags) && cust.tags.length ? cust.tags.join(',') : null,
    };
    odooEmail = cust.email || '';
  } else {
    const row = db
      .prepare(
        'SELECT id, owner_user_id, name, tags FROM crm_customers WHERE id = ? AND deleted_at IS NULL',
      )
      .get(customerId) as
      | { id: string; owner_user_id: string; name: string; tags: string | null }
      | undefined;
    if (!row) return c.json({ error: '客户不存在' }, 404);
    customer = row;
  }

  // 客户可见性：admin 全见；member 可见自己私海与公海（与 CRM 列表同口径）
  if (user.role !== 'admin' && customer.owner_user_id !== user.id) {
    const tags = String(customer.tags ?? '');
    if (!tags.includes('公海')) return c.json({ error: '客户不存在' }, 404);
  }

  // 收件人：指定联系人 → 客户主邮箱。多地址串一律取第一个有效地址。
  const contactId = String(body?.contact_id ?? '').trim();
  let to = '';
  let recipientName = customer.name;

  if (isOdooCustomer) {
    if (contactId.startsWith('p:')) {
      const pid = Number(contactId.slice(2));
      if (Number.isFinite(pid) && pid > 0) {
        const { odooCallKw } = await import('../services/odoo-client.js');
        const rows = (await odooCallKw('res.partner', 'read', [[pid]], {
          fields: ['name', 'email'],
        })) as Array<Record<string, unknown>>;
        const p = rows?.[0];
        to = firstEmail(p?.email) || '';
        recipientName = String(p?.name || recipientName);
      }
    }
    if (!to) to = firstEmail(odooEmail) || '';
  } else {
    const contact = contactId
      ? (db
          .prepare(
            'SELECT id, name, email FROM crm_contacts WHERE id = ? AND customer_id = ? AND deleted_at IS NULL',
          )
          .get(contactId, customerId) as
          | { id: string; name: string; email: string }
          | undefined)
      : (db
          .prepare(
            "SELECT id, name, email FROM crm_contacts WHERE customer_id = ? AND deleted_at IS NULL AND is_primary = 1 AND email != '' LIMIT 1",
          )
          .get(customerId) as
          | { id: string; name: string; email: string }
          | undefined);
    if (!contact || !String(contact.email).trim()) {
      return c.json({ error: '该客户没有可用的联系人邮箱' }, 400);
    }
    recipientName = contact.name || recipientName;
    to = firstEmail(contact.email) || String(contact.email).trim();
  }

  if (!to) return c.json({ error: '该客户没有可用的联系人邮箱' }, 400);
  if (!isRfcishEmail(to)) return c.json({ error: '联系人邮箱格式无效' }, 400);
  // 发件账户：指定或取当前用户第一个启用账户
  const account = body?.account_id
    ? loadOwnedAccount(user, String(body.account_id))
    : (db
        .prepare(
          "SELECT * FROM mail_accounts WHERE owner_user_id = ? AND status = 'active' ORDER BY created_at ASC LIMIT 1",
        )
        .get(user.id) as Record<string, unknown> | undefined);
  if (!account || !account.smtp_host) {
    return c.json({ error: '没有可用的发件账户，请先在邮件页添加并启用' }, 400);
  }
  const { decryptSecret } = await import('../services/business/shared.js');
  const password = decryptSecret({
    cipher: account.credential_cipher as string | null,
    iv: account.credential_iv as string | null,
    tag: account.credential_tag as string | null,
  });
  if (!password) {
    return c.json({ error: '发件账户凭据解密失败，请重新保存账户密码' }, 400);
  }
  const { sendOneMail, mailTrackBaseUrl } = await import(
    '../services/business/mail-send.js'
  );
  try {
    const result = await sendOneMail({
      account: account as unknown as Parameters<typeof sendOneMail>[0]['account'],
      password,
      to,
      subject,
      text,
      ownerUserId: user.id,
      customerId,
      campaignId: null,
    });
    writeTimeline({
      customerId,
      // Odoo 客户的 owner_user_id 可能因 crm_user_map 缺映射而为空串，兜底到操作人，
      // 否则时间线事件落到无主的 owner 下，谁都看不到。
      ownerUserId: customer.owner_user_id || user.id,
      eventType: 'email',
      summary: `发送邮件：${subject}`,
      detail: `收件人 ${recipientName || to}（${to}）`,
      refModule: 'mail',
      refId: result.mailMessageId,
      operatorKind: 'user',
      createdBy: user.id,
    });
    writeAudit({
      ownerUserId: user.id,
      actorId: user.id,
      objectType: 'mail_message',
      objectId: result.mailMessageId,
      action: 'send_one_to_one',
      afterSummary: `${customer.name} <${to}>：${subject.slice(0, 60)}`,
    });
    return c.json({
      ok: true,
      message_id: result.mailMessageId,
      smtp_message_id: result.smtpMessageId,
      tracking_enabled: Boolean(mailTrackBaseUrl()),
    });
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    const safe = /auth|login|credential|password|535|530/i.test(raw)
      ? 'SMTP 认证失败：请检查用户名与授权码'
      : /timeout|ETIMEDOUT/i.test(raw)
        ? '连接超时：请检查 SMTP 地址与端口'
        : /ENOTFOUND|ECONNREFUSED/i.test(raw)
          ? '无法连接 SMTP 服务器'
          : '发送失败（详情见服务端日志）';
    return c.json({ error: safe }, 502);
  }
});

export default mail;
