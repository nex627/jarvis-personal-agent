/**
 * Bot 群聊（多 Agent 团队）HTTP 路由。
 *
 * 负责把 bot-group-store / bot-group-orchestrator 暴露成 REST API，供前端
 * Bot 群聊页调用：
 *   - 团队增删改查、Bot 成员增删、候选 Agent profile 列表
 *   - 发起群任务（后台运行编排，立即返回 turnId）＋ 轮询 turn 状态与广播流
 */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import {
  countExpertMeetingParticipations,
  createAgentTaskRecord,
  getAgentProfileForUser,
  hasAgentReplyAfter,
  listAgentProfilesForUser,
  listAgentTaskRecords,
  normalizeAgentTaskSource,
} from '../db.js';
import { MAX_FILE_SIZE_MB } from '../config.js';
import { logger } from '../logger.js';
import {
  distillTaskInsights,
  listRoleInsights,
  setInsightStatus,
  INSIGHT_KIND_LABELS,
} from '../role-insights.js';
import {
  addMember,
  archiveBotGroup,
  createAttachment,
  createBotGroup,
  createTurn,
  deleteAttachment,
  finishTurn,
  getAttachment,
  getBotGroup,
  getTurn,
  getMembersByProfile,
  listAttachmentsByIds,
  listBotGroups,
  listGroupAttachments,
  listMembers,
  listRecentTurnsForUser,
  listTurnMessages,
  listTurns,
  removeMember,
  renameBotGroup,
  setMemberHost,
  updateMemberRole,
} from '../bot-group-store.js';
import {
  MAX_ATTACHMENTS_PER_GROUP,
  MAX_IMAGE_BYTES,
  attachmentFilePath,
  classifyUpload,
  extractTextContent,
  removeAttachmentFile,
  resolveTurnAttachments,
  toAttachmentView,
  writeAttachmentFile,
  type ClassifiedUpload,
} from '../bot-group-attachments.js';
import type { BotGroupAttachment } from '../bot-group-types.js';
import { runBotGroupTurn } from '../bot-group-orchestrator.js';
import {
  MAX_ROSTER_SIZE,
  MIN_ROSTER_SIZE,
  buildCandidatePool,
  describeRoleProfile,
  draftRoster,
  executeRosterTurn,
  prepareRosterTeam,
} from '../bot-group-auto-orchestrator.js';
import {
  ensureExpertRoleProfiles,
} from '../bot-group-expert-library.js';
import { ensureStaffRoleProfiles } from '../bot-group-staff-library.js';
import {
  RETIRED_EXPERT_ROLE_IDS,
  TEAM_ROLES,
  TEAM_ROSTER_SIZE,
  getTeamRole,
  groupByProcess,
  mergedSkillLabel,
} from '../team-roster.js';
import { mergedExpertIdsOf } from '../team-merge-map.js';
import {
  CARD_STATUS_LABEL,
  HERO_STATUS_LABEL,
  STAFF_BOUNDARY_NO,
  STAFF_BOUNDARY_YES,
  aggregateCardStatus,
  detailOf,
} from '../staff-detail-content.js';

/** 一批最多加多少人（挡住畸形请求，不是业务上限）。 */
const MAX_BATCH_MEMBERS = 30;

const botGroupRoutes = new Hono<{ Variables: Variables }>();

/** 校验团队归属，返回 { error, user, group }；error 非空表示应直接返回该响应 */
function resolveOwnedGroup(
  c: Context<{ Variables: Variables }>,
  groupId: string,
): {
  error: Response | null;
  user: AuthUser;
  group: ReturnType<typeof getBotGroup>;
} {
  const user = c.get('user') as AuthUser;
  const group = getBotGroup(groupId);
  if (!group || group.owner_user_id !== user.id) {
    return {
      error: c.json({ error: 'group not found' }, 404),
      user,
      group: undefined,
    };
  }
  return { error: null, user, group };
}

// ─── 团队 CRUD ──────────────────────────────────────────

botGroupRoutes.get('/', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const groups = listBotGroups(user.id).map((g) => {
    const members = listMembers(g.id);
    return {
      ...g,
      // member_count 含主持人；bot_count 不含。前端只读 bot_count，避免"6 人"到底
      // 含不含主持人两种口径打架。
      member_count: members.length,
      bot_count: members.filter((m) => m.is_host !== 1).length,
    };
  });
  return c.json({ groups });
});

botGroupRoutes.post('/', authMiddleware, (c) =>
  c.req.json().then((body: { name?: string; description?: string }) => {
    const user = c.get('user') as AuthUser;
    const name = (body.name ?? '').trim();
    if (!name) return c.json({ error: 'team name is required' }, 400);
    const group = createBotGroup({
      owner_user_id: user.id,
      name,
      description: (body.description ?? '').trim(),
    });
    return c.json({ group }, 201);
  }),
);

botGroupRoutes.patch('/:id', authMiddleware, (c) =>
  c.req.json().then((body: { name?: string }) => {
    const r = resolveOwnedGroup(c, c.req.param('id'));
    if (r.error) return r.error;
    const name = (body.name ?? '').trim();
    if (!name) return c.json({ error: 'team name is required' }, 400);
    renameBotGroup(r.group!.id, name);
    return c.json({ group: getBotGroup(r.group!.id) });
  }),
);

// ─── 讨论材料（附件）── 同成员路由，必须注册在 /:id 之前
//
// 材料挂在**团队**上（一支队的材料架，可跨多场讨论复用），发起讨论时再挑哪几份
// 跟着这一场走。专家是 text-only 的 sdkQuery：图片走多模态注入、文本类在这里就
// 抽成正文，PDF/Office 直接拒收并提示转图片（见 bot-group-attachments.ts）。

botGroupRoutes.get('/:id/attachments', authMiddleware, (c) => {
  const r = resolveOwnedGroup(c, c.req.param('id'));
  if (r.error) return r.error;
  return c.json({
    attachments: listGroupAttachments(r.group!.id).map(toAttachmentView),
  });
});

botGroupRoutes.post('/:id/attachments', authMiddleware, async (c) => {
  const r = resolveOwnedGroup(c, c.req.param('id'));
  if (r.error) return r.error;
  const group = r.group!;

  const body = await c.req.parseBody({ all: true });
  const raw = body.files;
  const files = (Array.isArray(raw) ? raw : [raw]).filter(
    (f): f is File => f instanceof File,
  );
  if (files.length === 0) return c.json({ error: '没有收到文件' }, 400);

  const existing = listGroupAttachments(group.id).length;
  if (existing + files.length > MAX_ATTACHMENTS_PER_GROUP) {
    return c.json(
      {
        error: `材料架最多 ${MAX_ATTACHMENTS_PER_GROUP} 份，当前已有 ${existing} 份。请先删掉不用的再上传。`,
      },
      400,
    );
  }

  // 先整批校验、再统一落盘：半批成功最难收拾——用户不知道哪几个进去了。
  const prepared: Array<{
    file: File;
    cls: ClassifiedUpload;
    buf: Buffer;
    text?: string;
    truncated?: boolean;
  }> = [];
  for (const file of files) {
    if (file.size === 0) {
      return c.json({ error: `「${file.name}」是空文件` }, 400);
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return c.json(
        { error: `「${file.name}」超过 ${MAX_FILE_SIZE_MB}MB 上限` },
        400,
      );
    }
    const cls = classifyUpload(file.name);
    if (!cls.ok) return c.json({ error: cls.reason }, 400);
    const buf = Buffer.from(await file.arrayBuffer());
    if (cls.value.kind === 'text') {
      const extracted = extractTextContent(buf, file.name);
      if (!extracted.ok) return c.json({ error: extracted.reason }, 400);
      prepared.push({
        file,
        cls: cls.value,
        buf,
        text: extracted.text,
        truncated: extracted.truncated,
      });
    } else {
      prepared.push({ file, cls: cls.value, buf });
    }
  }

  const saved: BotGroupAttachment[] = [];
  try {
    for (const p of prepared) {
      const att = createAttachment({
        group_id: group.id,
        owner_user_id: r.user.id,
        file_name: p.file.name,
        mime_type: p.cls.mime,
        size: p.file.size,
        kind: p.cls.kind,
        // 落盘名用随机 id：原始文件名只进数据库供展示，用户传 ../../x 也翻不出目录
        stored_name: `${randomUUID()}.${p.cls.ext}`,
        text_content: p.text,
        text_truncated: p.truncated,
      });
      writeAttachmentFile(att, p.buf);
      saved.push(att);
    }
  } catch (err) {
    // 落盘失败就整批回滚：留下的孤儿行会让材料架上出现打不开的缩略图
    for (const att of saved) {
      removeAttachmentFile(att);
      deleteAttachment(att.id);
    }
    logger.warn(
      { err: (err as Error).message, groupId: group.id },
      'attachment upload failed',
    );
    return c.json({ error: '材料保存失败，请重试' }, 500);
  }

  return c.json({ attachments: saved.map(toAttachmentView) }, 201);
});

botGroupRoutes.delete('/attachments/:id', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const att = getAttachment(c.req.param('id'));
  // 不存在与无权限同样是 404，不暴露别家材料的 id 是否存在
  if (!att || att.owner_user_id !== user.id) {
    return c.json({ error: 'attachment not found' }, 404);
  }
  removeAttachmentFile(att);
  deleteAttachment(att.id);
  return c.json({ ok: true });
});

/** 图片材料原文件：前端缩略图与大图预览都走这里。 */
botGroupRoutes.get('/attachments/:id/file', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const att = getAttachment(c.req.param('id'));
  if (!att || att.owner_user_id !== user.id) {
    return c.json({ error: 'attachment not found' }, 404);
  }
  let data: Buffer;
  try {
    data = fs.readFileSync(attachmentFilePath(att));
  } catch {
    return c.json({ error: '材料文件已丢失，请重新上传' }, 404);
  }
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': att.mime_type,
      'Content-Length': String(data.length),
      // 文本类当附件下载，图片 inline 供 <img> 直接渲染
      'Content-Disposition': `${
        att.kind === 'image' ? 'inline' : 'attachment'
      }; filename*=UTF-8''${encodeURIComponent(att.file_name)}`,
      'Cache-Control': 'private, max-age=300',
    },
  });
});

// ─── 成员移除 ─── 必须注册在 delete /:id 之前，否则 /members/:memberId 会被 :id 截获
botGroupRoutes.delete('/members/:memberId', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  // 非本人名下团队的成员一律 404，不区分「不存在」与「无权限」，避免暴露资源存在性
  if (!removeMember(c.req.param('memberId'), user.id)) {
    return c.json({ error: 'member not found' }, 404);
  }
  return c.json({ ok: true });
});

// ─── 成员改派主持人 / 改角色标签 ─── 归属校验在 store 内完成（同 DELETE，不存在与无权限均 404）
botGroupRoutes.patch('/members/:memberId', authMiddleware, (c) =>
  c.req.json().then((body: { is_host?: boolean; role?: string }) => {
    const user = c.get('user') as AuthUser;
    const memberId = c.req.param('memberId');
    const wantsHost = typeof body.is_host === 'boolean';
    const wantsRole = typeof body.role === 'string';
    if (!wantsHost && !wantsRole) {
      return c.json({ error: 'is_host or role is required' }, 400);
    }
    if (wantsHost && !setMemberHost(memberId, user.id, body.is_host!)) {
      return c.json({ error: 'member not found' }, 404);
    }
    if (wantsRole) {
      const role = body.role!.trim();
      // 空标签会让讨论流里的发言退化成裸 profile id，直接拦掉
      if (!role) return c.json({ error: '角色标签不能为空' }, 400);
      if (!updateMemberRole(memberId, user.id, role)) {
        return c.json({ error: 'member not found' }, 404);
      }
    }
    return c.json({ ok: true });
  }),
);

botGroupRoutes.delete('/:id', authMiddleware, (c) => {
  const r = resolveOwnedGroup(c, c.req.param('id'));
  if (r.error) return r.error;
  archiveBotGroup(r.group!.id);
  return c.json({ ok: true });
});

// ─── 首屏大厅：跨团队最近讨论 + 候选角色墙 ── 静态段，必须注册在 /:id 之前
//
// 首屏（还没选团队时）要回答两个问题：上一场聊到哪了、这里有哪些角色能开会。
// 前者不能靠前端对每支队各发一次 /:id/turns（团队一多就是 N+1），后者原本只在
// GET /:id 里随团队一起给，没有团队时拿不到。

botGroupRoutes.get('/recent-turns', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const raw = Number(c.req.query('limit') ?? 6);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 20) : 6;
  return c.json({ turns: listRecentTurnsForUser(user.id, limit) });
});

botGroupRoutes.get('/roster/candidates', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  // 幂等确保两套角色库都落成 profile，角色墙才拿得到名字与头像。
  ensureExpertRoleProfiles(user.id);
  ensureStaffRoleProfiles(user.id);
  const { hostCandidates, members, counts } = buildCandidatePool(user.id);
  // 编制内排前面（他们带真人头像，是「数字员工」心智）；主持人混在其中，
  // 不单独置顶——角色墙是"能来开会的人"，不是"选主持人"列表。
  const all = [...hostCandidates, ...members];
  const bySource = (source: 'roster' | 'custom') =>
    all.filter((x) => x.source === source);
  return c.json({
    // 口径：编制内（roster，38 人）+ 自建智能体（custom）——与 /team-directory
    // 的 processGroups / selfBuilt 一一对应，两页人数不再打架。
    // 2026-11-05：原 staff/expert 两档已合并为 roster（两类运行时完全等价）。
    candidates: [...bySource('roster'), ...bySource('custom')],
    counts,
    limits: { min: MIN_ROSTER_SIZE, max: MAX_ROSTER_SIZE },
  });
});

// ─── 智能体名册 ── 静态段，必须注册在 /:id 之前
//
// 单一编制（src/team-roster.ts）：38 个角色，按**外贸业务流程 8 个环节**分组
// （2026-11-05 起，原 staff/expert 身份分类已取消 —— 两类运行时完全等价）。
// 页面还额外列出用户自建的智能体。
// 名册只描述"有谁、能干什么"，不带执行统计——真实任务量走 /team-activity。
botGroupRoutes.get('/team-directory', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  // 幂等确保角色库落成 profile，并顺带完成合并后的一次性同步（含旧会议角色归档）。
  ensureExpertRoleProfiles(user.id);
  ensureStaffRoleProfiles(user.id);
  const profiles = listAgentProfilesForUser(user.id);
  const knownIds = new Set(
    TEAM_ROLES.map((role) => `${user.id}::${role.roleId}`),
  );

  // 详情页内容（docs/190 / 191）：能力卡是用户可见的主结构，
  // 卡内文案不出现编号与实现名；实现名放 internal，只在折叠区渲染。
  const toEntry = (role: (typeof TEAM_ROLES)[number]) => {
    const detail = detailOf(role.roleId);
    const cards = detail.cards.map((card) => ({
      ...card,
      status_label: CARD_STATUS_LABEL[card.status],
      tools: card.tools.map((tool) => ({
        ...tool,
        status_label: CARD_STATUS_LABEL[tool.status],
      })),
    }));
    const heroStatus = aggregateCardStatus(detail.cards);
    return {
      profile_id: `${user.id}::${role.roleId}`,
      role_id: role.roleId,
      name: role.name,
      title: role.title,
      blurb: role.blurb,
      // 个别岗位的名册原文含内部术语（如「RFQ 报价」），按 191 改写成人话；
      // 其余一律照抄名册，不重写它没说过的事。
      tagline: detail.tagline ?? role.blurb,
      tags: role.tags,
      /** 所属业务环节（marketing / sales / supply / production / ...） */
      process: role.process,
      can_meet: role.meetingRole,
      is_host: role.isHost,
      // 「兼 财务专家」这类徽标 + 并入的会议视角（卡片上作为能力标签展示）
      meeting_label: mergedSkillLabel(role),
      meeting_skills: role.meetingSkills.map((skill) => skill.name),
      avatar_emoji: role.avatarEmoji,
      avatar_color: role.avatarColor,
      avatar_url: role.avatarUrl,
      // 承接场景（docs/182 / docs/185）：编号 + 工具摘要，未承接为空
      capability_refs: role.capabilityRefs,
      tool_summary: role.toolSummary,
      // 详情页用户可见结构（docs/191）
      capability_labels: detail.cards.map((card) => card.label),
      capability_cards: cards,
      hero_status: heroStatus
        ? { key: heroStatus, label: HERO_STATUS_LABEL[heroStatus] }
        : null,
      boundary_yes: STAFF_BOUNDARY_YES,
      boundary_no: [...STAFF_BOUNDARY_NO, ...(detail.extraBoundaries ?? [])],
      internal: detail.internal ?? null,
    };
  };

  // 2026-11-05：分组口径由「staff / expert 身份」改为**业务环节**。
  // 原 staff/expert 两类在运行时完全等价（模型、策略、工具、入会资格全一致），
  // 只有提示词深浅不同，按身份分让人找不到入口。
  const processGroups = groupByProcess().map((proc) => ({
    key: proc.key,
    label: proc.label,
    hint: proc.hint,
    entries: proc.roles.map(toEntry),
  }));

  // 拍平一份，供老调用方（按 role_id 查找、下拉选项）继续用
  const all = processGroups.flatMap((g) => g.entries);

  // 自建智能体 = 用户的 profile 里既不属于角色库、也不是默认主智能体的那些。
  // 页面不给它能力卡（没有 45 项编排与工具目录，硬套只能得到空卡），
  // 改展示**用户当初怎么设定它的**四段原文（docs/191 §2.10：同一个组件，两套数据映射）。
  const firstSentence = (text: string): string => {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (!flat) return '';
    const cut = flat.split(/[。！？!?\n]/)[0]?.trim() ?? '';
    return cut.length > 80 ? `${cut.slice(0, 80)}…` : cut;
  };
  const selfBuilt = profiles
    .filter((p) => !knownIds.has(p.id) && !p.is_default)
    .map((p) => ({
      profile_id: p.id,
      role_id: p.id,
      name: p.name,
      title: '自建智能体',
      blurb: p.identity_prompt.trim().slice(0, 120) || '你创建的智能体。',
      tagline: firstSentence(p.identity_prompt || '') || '用户自建的智能体',
      tags: '',
      process: 'custom',
      can_meet: false,
      is_host: false,
      meeting_label: null,
      meeting_skills: [] as string[],
      avatar_emoji: p.avatar_emoji,
      avatar_color: p.avatar_color,
      avatar_url: p.avatar_url,
      // 自建智能体不在 45 项编排内，场景字段留空
      capability_refs: [] as string[],
      tool_summary: '',
      capability_labels: [] as string[],
      capability_cards: [] as unknown[],
      // 没有工具目录 → 无从判定状态；给徽标就是编
      hero_status: null,
      boundary_yes: STAFF_BOUNDARY_YES,
      boundary_no: [...STAFF_BOUNDARY_NO],
      // 设定说明：四段原文（空段由前端显示「未填写…」，不留白块）
      setting_blocks: [
        { key: 'identity', label: '它是谁', content: p.identity_prompt ?? '' },
        { key: 'soul', label: '说话风格', content: p.soul_prompt ?? '' },
        { key: 'agents', label: '怎么协作', content: p.agents_prompt ?? '' },
        { key: 'tools', label: '工具与边界', content: p.tools_prompt ?? '' },
      ],
      internal: {
        tools: `模型：${p.model_config_id ?? '跟随系统默认'}；提示词来源：用户自建`,
        config: '高级配置 → 智能体档案',
      },
    }));

  return c.json({
    processGroups,
    all,
    selfBuilt,
    merged_experts: RETIRED_EXPERT_ROLE_IDS,
    totals: {
      all: all.length + selfBuilt.length,
      roster: TEAM_ROSTER_SIZE,
      selfBuilt: selfBuilt.length,
      byProcess: Object.fromEntries(
        processGroups.map((g) => [g.key, g.entries.length]),
      ),
    },
  });
});

// ─── 数字员工真实任务量：派发台账 + 参会次数 ── 同样注册在 /:id 之前
//
// 口径写死在这里，前端不再编造：任务量 = **所有派给该智能体的活**，无论发起者是人、
// 自动化规则还是另一个智能体（docs/190 §6.2）。`source` 字段区分三类来源；
// 「已回复」= 派发之后该会话里出现过 agent 回复（推断，不是逐条完成率）；
// 成功率、平均耗时这类无法真实测量的指标一律不给。数据从本表建表之日开始累积。
botGroupRoutes.get('/team-activity', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const roleId = String(c.req.query('role_id') ?? '').trim();
  const role = getTeamRole(roleId);
  if (!role) return c.json({ error: '未知岗位' }, 404);
  const profileId = `${user.id}::${role.roleId}`;

  // 派发记录里可能既有合并后的岗位 id、也有历史别名（并入前派过的 expert-*），
  // 两个都算在这个人名下，否则合并会把历史记录丢掉。
  const aliasIds = [role.roleId, ...mergedExpertIdsOf(role.roleId)];
  const records = listAgentTaskRecords(user.id, aliasIds);
  const tasks = records.map((row) => ({
    id: row.id,
    goal: row.goal,
    business_object: row.business_object,
    task_kind: row.task_kind,
    source: row.source,
    chat_jid: row.chat_jid,
    delivered: row.delivered === 1,
    replied: row.delivered === 1 && hasAgentReplyAfter(row.chat_jid, row.created_at),
    created_at: row.created_at,
  }));

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const thirtyDaysAgo = new Date(
    Date.now() - 30 * 24 * 60 * 60 * 1000,
  ).toISOString();
  const meetings = countExpertMeetingParticipations(user.id, [profileId]);

  return c.json({
    role_id: role.roleId,
    limits: { recent: 20 },
    totals: {
      all: tasks.length,
      last30d: tasks.filter((t) => t.created_at >= thirtyDaysAgo).length,
      today: tasks.filter((t) => t.created_at.startsWith(todayPrefix)).length,
      replied: tasks.filter((t) => t.replied).length,
      meetings: meetings.get(profileId)?.count ?? 0,
      last_task_at: tasks[0]?.created_at ?? null,
      last_meeting_at: meetings.get(profileId)?.lastAt ?? null,
    },
    tasks: tasks.slice(0, 20),
    note: '任务量来自真实派发台账，人派、自动化触发、智能体转交都记；「已回复」按派发后该会话是否出现回复推断，不代表逐条完成率。',
  });
});

// ─── 记一条真实派发 ── 前端在把指令送进工作台之后调用
// source 区分人 / 自动化 / 智能体转交（docs/190 §6.2）；来源不明一律按 human 落库。
botGroupRoutes.post('/agent-tasks', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as {
    role_id?: string;
    task_kind?: string;
    goal?: string;
    business_object?: string;
    chat_jid?: string;
    delivered?: boolean;
    source?: string;
  } | null;
  const role = getTeamRole(String(body?.role_id ?? ''));
  if (!role) return c.json({ error: '未知岗位' }, 400);
  const goal = String(body?.goal ?? '').trim();
  if (!goal) return c.json({ error: '任务目标必填' }, 400);
  const record = createAgentTaskRecord({
    ownerUserId: user.id,
    roleId: role.roleId,
    agentProfileId: `${user.id}::${role.roleId}`,
    taskKind: String(body?.task_kind ?? 'solution-draft'),
    goal: goal.slice(0, 2000),
    businessObject: String(body?.business_object ?? '').trim() || null,
    chatJid: String(body?.chat_jid ?? '').trim() || null,
    delivered: body?.delivered === true,
    source: normalizeAgentTaskSource(body?.source),
  });
  return c.json({ task: { id: record.id, source: record.source, created_at: record.created_at } }, 201);
});

// ─── 经验沉淀：任务上下文 → 角色经验（draft）→ 人工采纳 ───

/** POST /api/bot-groups/insights/distill { task_id }：对一次已回复的任务提炼经验。 */
botGroupRoutes.post('/insights/distill', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as { task_id?: string } | null;
  const taskId = String(body?.task_id ?? '').trim();
  if (!taskId) return c.json({ error: 'task_id 必填' }, 400);
  try {
    const result = await distillTaskInsights(user.id, taskId);
    return c.json({
      task_id: result.taskId,
      insights: result.insights.map((it) => ({
        ...it,
        kind_label: INSIGHT_KIND_LABELS[it.kind],
      })),
    });
  } catch (err) {
    const message = (err as Error).message || '提炼失败';
    logger.warn({ err: message.slice(0, 200), taskId }, 'insight distill failed');
    return c.json({ error: message }, 400);
  }
});

/** GET /api/bot-groups/insights?role_id=&status=：某岗位的经验列表。 */
botGroupRoutes.get('/insights', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const roleId = String(c.req.query('role_id') ?? '').trim();
  const statusParam = String(c.req.query('status') ?? '').trim();
  const status =
    statusParam === 'draft' || statusParam === 'adopted' || statusParam === 'rejected'
      ? statusParam
      : undefined;
  if (!roleId) return c.json({ error: 'role_id 必填' }, 400);
  const rows = listRoleInsights(user.id, roleId, status);
  return c.json({
    role_id: roleId,
    insights: rows.map((r) => ({ ...r, kind_label: INSIGHT_KIND_LABELS[r.kind] })),
  });
});

/** POST /api/bot-groups/insights/:id { action: 'adopt' | 'reject' }。 */
botGroupRoutes.post('/insights/:id', authMiddleware, async (c) => {
  const user = c.get('user') as AuthUser;
  const body = (await c.req.json().catch(() => null)) as { action?: string } | null;
  const action = body?.action === 'adopt' ? 'adopted' : body?.action === 'reject' ? 'rejected' : null;
  if (!action) return c.json({ error: 'action 必须是 adopt 或 reject' }, 400);
  const ok = setInsightStatus(user.id, c.req.param('id'), action);
  if (!ok) return c.json({ error: '经验不存在或已处理' }, 404);
  return c.json({ ok: true, status: action });
});


// ─── 自动组队：选角草案（不落库、不跑讨论）── 必须注册在 /:id 之前
botGroupRoutes.post('/roster/draft', authMiddleware, (c) =>
  c.req.json().then(async (body: { request?: string; context?: string }) => {
    const user = c.get('user') as AuthUser;
    const request = (body.request ?? '').trim();
    if (!request) return c.json({ error: '任务描述不能为空' }, 400);
    try {
      // 同步返回：选角要调用一次模型，通常几秒。失败直接抛出错误文案，
      // 不再像旧实现那样在后台静默失败、页面毫无反应。
      const draft = await draftRoster({
        ownerUserId: user.id,
        request,
        context: body.context?.trim() || undefined,
      });
      return c.json({
        draft,
        limits: { min: MIN_ROSTER_SIZE, max: MAX_ROSTER_SIZE },
      });
    } catch (err) {
      const message = (err as Error).message || '自动组队失败，请重试';
      logger.warn(
        { err: message.slice(0, 300), userId: user.id },
        'roster draft failed',
      );
      return c.json({ error: message }, 400);
    }
  }),
);

// ─── 自动组队开跑 ── 必须注册在 /:id 之前
// body.members 已给（用户在草案卡上确认过的阵容）→ 直接建队；
// body.members 缺省（一键开跑）→ 先同步选角，再建队。
// 两种情况都【同步】返回 { teamId, turnId }，前端直接选中该队并轮询讨论流。
botGroupRoutes.post('/auto/turns', authMiddleware, (c) =>
  c.req
    .json()
    .then(
      async (body: {
        request?: string;
        context?: string;
        maxRounds?: number;
        teamName?: string;
        hostProfileId?: string;
        members?: Array<{ profile_id?: string; role?: string }>;
        groupId?: string;
        attachmentIds?: string[];
      }) => {
        const user = c.get('user') as AuthUser;
        const request = (body.request ?? '').trim();
        if (!request) return c.json({ error: '任务描述不能为空' }, 400);
        const maxRounds = body.maxRounds ?? 12;
        const context = body.context?.trim() || undefined;

        try {
          let teamName = (body.teamName ?? '').trim();
          let hostProfileId = (body.hostProfileId ?? '').trim();
          let members = Array.isArray(body.members)
            ? body.members
                .filter((m) => typeof m?.profile_id === 'string')
                .map((m) => ({
                  profile_id: m.profile_id!.trim(),
                  role: (m.role ?? '').trim(),
                }))
            : [];

          if (members.length === 0) {
            const draft = await draftRoster({
              ownerUserId: user.id,
              request,
              context,
            });
            teamName = teamName || draft.suggested_name;
            hostProfileId = hostProfileId || draft.host.profile_id;
            members = draft.members.map((m) => ({
              profile_id: m.profile_id,
              role: m.role,
            }));
          }

          const prepared = prepareRosterTeam({
            ownerUserId: user.id,
            request,
            context,
            teamName,
            hostProfileId,
            members,
            groupId: (body.groupId ?? '').trim() || undefined,
            attachmentIds: Array.isArray(body.attachmentIds)
              ? body.attachmentIds.filter((v) => typeof v === 'string')
              : [],
            maxRounds,
          });

          // 讨论在后台跑，不阻塞请求；异常时落 failed（finishTurn 幂等）。
          setImmediate(() => {
            void executeRosterTurn(prepared).catch((err) => {
              logger.warn(
                {
                  err: (err as Error).message?.slice(0, 300),
                  turnId: prepared.turnId,
                },
                'auto roster turn crashed',
              );
              try {
                finishTurn(prepared.turnId, {
                  status: 'failed',
                  error: (err as Error).message?.slice(0, 500),
                });
              } catch {
                /* ignore */
              }
            });
          });

          return c.json(
            { teamId: prepared.group.id, turnId: prepared.turnId },
            202,
          );
        } catch (err) {
          const message = (err as Error).message || '自动组队失败，请重试';
          logger.warn(
            { err: message.slice(0, 300), userId: user.id },
            'auto-group turn failed',
          );
          return c.json({ error: message }, 400);
        }
      },
    ),
);

// ─── 群任务（后台运行 + 轮询）── 必须注册在 GET /:id 之前，避免 /turns/:turnId 被 :id 截获

botGroupRoutes.post('/:id/turns', authMiddleware, (c) =>
  c.req
    .json()
    .then(
      (body: {
        request?: string;
        context?: string;
        maxRounds?: number;
        attachmentIds?: string[];
      }) => {
        const r = resolveOwnedGroup(c, c.req.param('id'));
        if (r.error) return r.error;
        const group = r.group!;
        const host = listMembers(group.id).find((m) => m.is_host === 1);
        if (!host) return c.json({ error: '请先在团队中设置一名主持人' }, 400);
        const bots = listMembers(group.id).filter((m) => m.is_host !== 1);
        if (bots.length === 0)
          return c.json({ error: '请至少添加一名非主持人 Bot' }, 400);
        const request = (body.request ?? '').trim();
        if (!request) return c.json({ error: '任务描述不能为空' }, 400);

        const picked = resolveTurnAttachments(
          group.id,
          Array.isArray(body.attachmentIds)
            ? body.attachmentIds.filter((v) => typeof v === 'string')
            : [],
        );
        if (!picked.ok) return c.json({ error: picked.reason }, 400);

        const turn = createTurn({
          group_id: group.id,
          request,
          context: body.context?.trim() || undefined,
          moderator_profile_id: host.profile_id,
          attachment_ids: picked.attachments.map((a) => a.id),
        });
        const turnId = turn.id;

        // 后台运行编排，不阻塞请求；异常时落 failed（finishTurn 幂等）。
        setImmediate(() => {
          void (async () => {
            try {
              await runBotGroupTurn({
                group,
                turnId,
                request,
                context: body.context?.trim() || undefined,
                maxRounds: body.maxRounds ?? 12,
              });
            } catch (err) {
              logger.warn(
                { err: (err as Error).message?.slice(0, 300), turnId },
                'bot group turn background run crashed',
              );
              try {
                finishTurn(turnId, {
                  status: 'failed',
                  error: (err as Error).message?.slice(0, 500),
                });
              } catch {
                /* ignore */
              }
            }
          })();
        });

        return c.json({ turnId }, 202);
      },
    ),
);

botGroupRoutes.get('/turns/:turnId', authMiddleware, (c) => {
  const turn = getTurn(c.req.param('turnId'));
  if (!turn) return c.json({ error: 'turn not found' }, 404);
  const group = getBotGroup(turn.group_id);
  if (!group || group.owner_user_id !== (c.get('user') as AuthUser).id) {
    return c.json({ error: 'turn not found' }, 404);
  }
  return c.json({ turn });
});

/** 本场讨论带进来的材料清单，供讨论流顶部展示「本场材料」。 */
botGroupRoutes.get('/turns/:turnId/attachments', authMiddleware, (c) => {
  const turn = getTurn(c.req.param('turnId'));
  if (!turn) return c.json({ error: 'turn not found' }, 404);
  const group = getBotGroup(turn.group_id);
  if (!group || group.owner_user_id !== (c.get('user') as AuthUser).id) {
    return c.json({ error: 'turn not found' }, 404);
  }
  const attachments = listAttachmentsByIds(group.id, turn.attachment_ids ?? []);
  return c.json({ attachments: attachments.map(toAttachmentView) });
});

botGroupRoutes.get('/turns/:turnId/messages', authMiddleware, (c) => {
  const turn = getTurn(c.req.param('turnId'));
  if (!turn) return c.json({ error: 'turn not found' }, 404);
  const group = getBotGroup(turn.group_id);
  if (!group || group.owner_user_id !== (c.get('user') as AuthUser).id) {
    return c.json({ error: 'turn not found' }, 404);
  }
  const messages = listTurnMessages(turn.id);
  const members = listMembers(group.id);
  const nameOf = new Map(
    members.map((m) => [m.profile_id, m.role || m.profile_id]),
  );
  // 每个发言者连同头像信息一起返回，供前端讨论流渲染（主持人/成员都来自 agent profile）
  const profileOf = new Map(
    listAgentProfilesForUser((c.get('user') as AuthUser).id).map((p) => [
      p.id,
      p,
    ]),
  );
  return c.json({
    messages: messages.map((m) => {
      const prof = profileOf.get(m.actor_profile_id);
      return {
        ...m,
        sender_name:
          m.kind === 'directive' || m.kind === 'final'
            ? '[主持人]'
            : (nameOf.get(m.actor_profile_id) ?? m.actor_profile_id),
        avatar_emoji: prof?.avatar_emoji ?? null,
        avatar_color: prof?.avatar_color ?? null,
        avatar_url: prof?.avatar_url ?? null,
      };
    }),
  });
});

// ─── 中止讨论 ── 一次讨论要烧十几轮模型调用，点错/跑偏时得能止损。
// 这里只把 turn 落 aborted；编排器在下一个轮次边界看到状态即退出，不打断进行中的
// 那次模型调用（已发出的调用无法撤回）。因此中止生效有「当前一轮跑完」的延迟。
botGroupRoutes.post('/turns/:turnId/abort', authMiddleware, (c) => {
  const user = c.get('user') as AuthUser;
  const turn = getTurn(c.req.param('turnId'));
  if (!turn) return c.json({ error: 'turn not found' }, 404);
  const group = getBotGroup(turn.group_id);
  if (!group || group.owner_user_id !== user.id) {
    return c.json({ error: 'turn not found' }, 404);
  }
  if (turn.status !== 'running') {
    return c.json({ error: '该讨论已经结束，无需中止' }, 409);
  }
  finishTurn(turn.id, { status: 'aborted', error: '已被用户中止' });
  return c.json({ ok: true });
});

botGroupRoutes.get('/:id/turns', authMiddleware, (c) => {
  const r = resolveOwnedGroup(c, c.req.param('id'));
  if (r.error) return r.error;
  const turns = listTurns(r.group!.id, 30);
  return c.json({ turns });
});

// ─── 团队详情（成员 + 候选 profile） ─────────────────────

botGroupRoutes.get('/:id', authMiddleware, (c) => {
  const r = resolveOwnedGroup(c, c.req.param('id'));
  if (r.error) return r.error;
  const group = r.group!;
  // 幂等确保当前用户名下有全套数字员工 + 专家角色，「添加成员」里才有候选。
  ensureExpertRoleProfiles(r.user.id);
  ensureStaffRoleProfiles(r.user.id);
  const members = listMembers(group.id);
  const profiles = listAgentProfilesForUser(r.user.id).map((p) => ({
    id: p.id,
    name: p.name,
    identity_prompt: p.identity_prompt,
    avatar_emoji: p.avatar_emoji,
    avatar_color: p.avatar_color,
    avatar_url: p.avatar_url,
    updated_at: p.updated_at,
    // source 供前端分组（数字员工 / 专家角色 / 我的智能体）；blurb 是角色库的一句话定位。
    ...describeRoleProfile(r.user.id, p.id),
  }));
  return c.json({ group, members, profiles });
});

// ─── 成员管理 ──────────────────────────────────────────

botGroupRoutes.post('/:id/members', authMiddleware, (c) =>
  c.req
    .json()
    .then(
      (body: {
        profile_id?: string;
        role?: string;
        model?: string;
        is_host?: boolean;
      }) => {
        const r = resolveOwnedGroup(c, c.req.param('id'));
        if (r.error) return r.error;
        const group = r.group!;
        const profileId = body.profile_id;
        if (!profileId) return c.json({ error: 'profile_id is required' }, 400);
        // 只接受本人名下的 Agent：否则可以把他人 Profile（含其私有身份设定）拉进团队，
        // 让它在讨论里以那个人设发言并读回输出。不存在与无权限同样返回 404。
        if (!getAgentProfileForUser(profileId, r.user.id)) {
          return c.json({ error: 'agent profile not found' }, 404);
        }
        if (getMembersByProfile(group.id, profileId)) {
          return c.json({ error: '该 Agent 已在团队中' }, 409);
        }
        const is_host = body.is_host ?? false;
        if (is_host) {
          // 一组只能有一名主持人
          const hasHost = listMembers(group.id).some((m) => m.is_host === 1);
          if (hasHost) return c.json({ error: '团队已有一名主持人' }, 409);
        }
        const member = addMember({
          group_id: group.id,
          profile_id: profileId,
          role: (body.role ?? '').trim(),
          model: body.model ?? undefined,
          is_host,
        });
        return c.json({ member }, 201);
      },
    ),
);

// ─── 批量加成员（多选一次加完，可同时指定主持人）─────────
botGroupRoutes.post('/:id/members/batch', authMiddleware, (c) =>
  c.req
    .json()
    .then(
      (body: {
        members?: Array<{ profile_id?: string; role?: string; model?: string }>;
        host_profile_id?: string;
      }) => {
        const r = resolveOwnedGroup(c, c.req.param('id'));
        if (r.error) return r.error;
        const group = r.group!;

        const requested = Array.isArray(body.members) ? body.members : [];
        if (requested.length === 0) {
          return c.json({ error: '请至少选择一名成员' }, 400);
        }
        if (requested.length > MAX_BATCH_MEMBERS) {
          return c.json(
            { error: `一次最多添加 ${MAX_BATCH_MEMBERS} 名成员` },
            400,
          );
        }

        const existing = new Set(
          listMembers(group.id).map((m) => m.profile_id),
        );
        const added: Array<{
          profile_id: string;
          member_id: string;
          role: string;
        }> = [];
        const skipped: Array<{ profile_id: string; reason: string }> = [];

        for (const item of requested) {
          const profileId =
            typeof item?.profile_id === 'string' ? item.profile_id.trim() : '';
          if (!profileId) continue;
          if (existing.has(profileId)) {
            skipped.push({ profile_id: profileId, reason: '已在团队中' });
            continue;
          }
          // 与单条加成员同一道闸门：只接受本人名下的 Agent，否则可以把他人 Profile
          // （含其私有身份设定）拉进团队，让它以那个人设发言并读回输出。
          const profile = getAgentProfileForUser(profileId, r.user.id);
          if (!profile) {
            skipped.push({ profile_id: profileId, reason: '不可用' });
            continue;
          }
          const member = addMember({
            group_id: group.id,
            profile_id: profileId,
            // 角色标签缺省用 Agent 名——否则讨论流里会显示成裸 profile id。
            role: (item.role ?? '').trim() || profile.name,
            model: item.model ?? undefined,
            is_host: false,
          });
          existing.add(profileId);
          added.push({
            profile_id: profileId,
            member_id: member.id,
            role: member.role,
          });
        }

        // 主持人：指定谁就把谁设为主持人（store 会在同组内清掉原主持人标记）。
        let host: { profile_id: string; member_id: string } | null = null;
        const hostProfileId = (body.host_profile_id ?? '').trim();
        if (hostProfileId) {
          if (!getAgentProfileForUser(hostProfileId, r.user.id)) {
            skipped.push({ profile_id: hostProfileId, reason: '主持人不可用' });
          } else {
            const row = listMembers(group.id).find(
              (m) => m.profile_id === hostProfileId,
            );
            if (row) {
              if (row.is_host !== 1) setMemberHost(row.id, r.user.id, true);
              host = { profile_id: hostProfileId, member_id: row.id };
            }
          }
        }

        return c.json({ added, skipped, host }, 201);
      },
    ),
);

export default botGroupRoutes;
