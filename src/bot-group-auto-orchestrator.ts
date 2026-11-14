/**
 * 自动组队编排（Auto-group Orchestrator）。
 *
 * 「自动组队」模式分两步走，中间由用户确认阵容，避免"选完谁看不到就直接烧一整场讨论"：
 *
 *   1) draftRoster()  —— 同步出「阵容草案」：主持人（AI）读任务 + 候选库（唯一编制 18 人：
 *      14 个日常岗位 + 4 个会议专属角色，见 src/team-roster.ts），只决定该任务需要谁，
 *      **不落库、不跑讨论**。人数由项目决定，不设固定
 *      人数，但不得少于 MIN_ROSTER_SIZE（4）人；不足时先让主持人重选一次，再确定性补位。
 *   2) runRosterTurn() —— 用户确认（或直接采用）草案后，建队/并队 + 落成员 + 复用
 *      runBotGroupTurn 跑群聊讨论并收敛。
 *
 * 一键开跑 = 两步连做（runAutoGroupTurn）。
 */
import { logger } from './logger.js';
import { sdkQuery } from './sdk-query.js';
import { getAgentProfileForUser, listAgentProfilesForUser } from './db.js';
import {
  addMember,
  createBotGroup,
  createTurn,
  getBotGroup,
  listMembers,
  moveAttachmentsToGroup,
} from './bot-group-store.js';
import { resolveTurnAttachments } from './bot-group-attachments.js';
import { runBotGroupTurn } from './bot-group-orchestrator.js';
import {
  ensureExpertRoleProfiles,
} from './bot-group-expert-library.js';
import { ensureStaffRoleProfiles } from './bot-group-staff-library.js';
import {
  TEAM_ROLES,
  getTeamRole,
  meetingPoolBlurb,
} from './team-roster.js';

/** 阵容人数下限：刘总要求「最低不能低于 4 个人」。 */
export const MIN_ROSTER_SIZE = 4;
/**
 * 阵容人数上限：与默认讨论轮次（12）一致——超过这个人数必然有成员整场都轮不到发言，
 * 属于结构性无效阵容。不是业务规定，只作防御性封顶，命中时会在草案里标注。
 */
export const MAX_ROSTER_SIZE = 12;
const SELECT_TIMEOUT_MS = 300_000;

/**
 * 候选来源：
 *   staff    业务数字员工（编制内日常岗位）
 *   expert   会议专属角色
 *   custom   用户自建智能体（T27 纳入候选池——此前它们只出现在「数字员工团队」页，
 *            专家会议里选不到，两个页面的人数因此对不上）
 */
/**
 * 候选池条目的来源：编制内（38 人，原 staff/expert 已合并为一类）或用户自建。
 *
 * 2026-11-05：原为 `'staff' | 'expert' | 'custom'`，与 team-roster 的 staff/expert
 * 分类一并取消 —— 那两类在模型、策略、工具、入会资格上完全相同，分开只会让
 * 选人池的计数和排序多一层无意义区分。现在只区分「编制内」与「自建」。
 */
export type RosterSource = 'roster' | 'custom';

/** 候选池里的一个可选专家（含展示所需信息，供前端直接渲染）。 */
export interface RosterCandidate {
  /** 落库后的 Agent Profile id（带 owner 前缀） */
  profile_id: string;
  /** 角色库 id（staff-* / expert-*） */
  role_id: string;
  name: string;
  source: RosterSource;
  /** 一句话岗位定位 */
  blurb: string;
  tags: string;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
}

/** 草案里的一个成员。 */
export interface RosterMemberView extends RosterCandidate {
  /** 团队内的角色标签（讨论流里显示的名字） */
  role: string;
  /** 主持人给出的选角理由（极短） */
  reason: string;
}

/** 阵容草案：不落库，交给用户确认或微调。 */
export interface RosterDraft {
  suggested_name: string;
  host: RosterMemberView;
  members: RosterMemberView[];
  /** 候选池里还有多少人没被选中（供前端"再挑几个"用） */
  candidates: RosterCandidate[];
  /** 命中封顶/补位等需要提醒用户的说明 */
  notes: string[];
}

interface RawSelection {
  host?: string;
  team_name?: string;
  members?: Array<{ profile_id?: string; role?: string; reason?: string }>;
}

export interface RosterDraftInput {
  ownerUserId: string;
  request: string;
  context?: string;
  timeoutMs?: number;
  claudeConfigDir?: string;
}

/**
 * 候选池 = 唯一编制（team-roster 的 18 人：14 日常岗位 + 4 会议专属）。
 *
 * 2026-09-27 合并后，同一个人不再以两个身份出现（以前财务/销售/市场/采购/法务/战略/
 * 产品设计/物流/电商各有一份会议角色，选人时会和数字员工岗位撞车）。并入的会议视角
 * 由 meetingPoolBlurb 拼进 blurb，主持人照样能按"谈判""合同"这类会场语义挑到人。
 */
export function buildCandidatePool(ownerUserId: string): {
  hostCandidates: RosterCandidate[];
  members: RosterCandidate[];
  /** 口径明细（前端据此把「停用/默认主智能体」等差值讲清楚，不再出现对不上的两个数） */
  counts: {
    /** 编制内人数（38 人；原 staff/expert 两档已合并） */
    roster: number;
    custom: number;
    total: number;
    /** 该用户名下的智能体档案总数（含默认主智能体） */
    profilesTotal: number;
    /** 未进候选池的默认主智能体数量（主智能体不参会，故不计入） */
    excludedDefault: number;
  };
} {
  const roster: RosterCandidate[] = TEAM_ROLES.map((role) => ({
    profile_id: `${ownerUserId}::${role.roleId}`,
    role_id: role.roleId,
    name: role.name,
    source: 'roster' as const,
    blurb: meetingPoolBlurb(role),
    tags: role.tags,
    avatar_emoji: role.avatarEmoji,
    avatar_color: role.avatarColor,
    avatar_url: role.avatarUrl,
  }));

  // 自建智能体：与 /team-directory 的 selfBuilt 同一口径（非角色库、非默认主智能体）。
  // 这样「数字员工团队」页看到的每个人都能在专家会议里被选到。
  const knownIds = new Set(roster.map((c) => c.profile_id));
  let profiles: Array<{
    id: string;
    name: string;
    is_default: boolean;
    identity_prompt: string;
    avatar_emoji: string | null;
    avatar_color: string | null;
    avatar_url: string | null;
  }> = [];
  try {
    profiles = listAgentProfilesForUser(ownerUserId);
  } catch {
    profiles = []; // 档案表不可用时退回纯编制角色池，不阻塞会议
  }
  const custom: RosterCandidate[] = profiles
    .filter((p) => !knownIds.has(p.id) && !p.is_default)
    .map((p) => ({
      profile_id: p.id,
      role_id: p.id,
      name: p.name,
      source: 'custom' as const,
      blurb: (p.identity_prompt ?? '').trim().slice(0, 120) || '你创建的智能体。',
      tags: '',
      avatar_emoji: p.avatar_emoji,
      avatar_color: p.avatar_color,
      avatar_url: p.avatar_url,
    }));

  const all = [...roster, ...custom];
  const bySource = (source: RosterSource) => all.filter((c) => c.source === source);
  return {
    hostCandidates: all.filter((c) => getTeamRole(c.role_id)?.isHost),
    members: all.filter((c) => !getTeamRole(c.role_id)?.isHost),
    counts: {
      roster: bySource('roster').length,
      custom: bySource('custom').length,
      total: all.length,
      profilesTotal: profiles.length,
      excludedDefault: profiles.filter((p) => p.is_default).length,
    },
  };
}

/** 确保当前用户名下的两套角色库都已落成 Agent Profile。 */
function ensureAllRoleProfiles(ownerUserId: string): void {
  ensureExpertRoleProfiles(ownerUserId);
  ensureStaffRoleProfiles(ownerUserId);
}

/**
 * 出「阵容草案」：只选人，不落库、不跑讨论。
 * 失败会直接抛错（而不是像旧实现那样静默写日志），调用方据此给用户提示。
 */
export async function draftRoster(
  input: RosterDraftInput,
): Promise<RosterDraft> {
  const { ownerUserId, request, context } = input;
  ensureAllRoleProfiles(ownerUserId);
  const pool = buildCandidatePool(ownerUserId);

  const rosterLines = pool.members
    .map((c) => `${c.role_id}｜${c.name}｜${c.blurb}｜关键词：${c.tags}`)
    .join('\n');
  const hostLines = pool.hostCandidates
    .map((c) => `${c.role_id}｜${c.name}｜${c.blurb}`)
    .join('\n');

  const system = [
    '你是会议主持人。你的唯一职责是：为下方任务挑选合适的专家成员组成团队。',
    '你【绝对不要】回答任务本身、不要展开讨论或给出方案，只负责选人组队。',
    '',
    '可选的主持人（二选一，你是其中之一）：',
    hostLines,
    '',
    '可选专家如下：',
    rosterLines,
    '',
    '选人要求：',
    `- 人数由任务本身决定，不要凑数也不要刻意精简；但【必须不少于 ${MIN_ROSTER_SIZE} 人】。`,
    '- 视角互补、不重复；同一个专家只出现一次；不要选主持人本人。',
    '- 优先选与该任务最相关的岗位；若任务跨多个环节，覆盖到每个关键环节。',
    '',
    '『唯一输出格式』：只输出一行 JSON，不要 Markdown 代码块，不要任何解释文字：',
    '{"host":"主持人id","team_name":"建议队名(12字以内)","members":[{"profile_id":"专家id","role":"简短角色标签","reason":"极短理由"}]}',
    'profile_id 必须是上面列表中真实存在的 id。',
  ].join('\n');

  const prompt = `用户任务（仅用于选人参考，你不需要回答它）：\n${request}${
    context ? `\n\n背景约束：\n${context}` : ''
  }\n\n现在只输出你要组建的专家成员名单 JSON。`;

  let decisionText: string | null = null;
  for (let attempt = 0; attempt < 2 && !decisionText; attempt += 1) {
    decisionText = await sdkQuery(prompt, {
      system,
      timeout: input.timeoutMs ?? SELECT_TIMEOUT_MS,
      claudeConfigDir: input.claudeConfigDir,
    });
    if (!decisionText)
      logger.warn({ attempt }, 'roster draft: selection empty, retrying');
  }
  if (!decisionText) {
    throw new Error('自动组队失败：主持人没有返回选角结果，请重试');
  }

  const notes: string[] = [];
  let selection = parseSelection(ownerUserId, decisionText, pool);

  // 人数不足下限时，先明确纠正一次让主持人重选（而不是直接放弃它的判断）。
  if (selection.members.length < MIN_ROSTER_SIZE) {
    const retryPrompt = [
      `你上一次只选了 ${selection.members.length} 人，不满足「不少于 ${MIN_ROSTER_SIZE} 人」的要求。`,
      '请重新从候选库中补足到至少 ' +
        MIN_ROSTER_SIZE +
        ' 人，保持视角互补、不重复。',
      '只输出同一格式的一行 JSON。',
    ].join('\n');
    const retryText = await sdkQuery(`${prompt}\n\n${retryPrompt}`, {
      system,
      timeout: input.timeoutMs ?? SELECT_TIMEOUT_MS,
      claudeConfigDir: input.claudeConfigDir,
    });
    const retried = retryText
      ? parseSelection(ownerUserId, retryText, pool)
      : null;
    if (retried && retried.members.length > selection.members.length) {
      selection = retried;
    }
  }

  // 仍不足下限 → 按候选池顺序确定性补位（写清理由，用户可以在确认卡里改掉）。
  if (selection.members.length < MIN_ROSTER_SIZE) {
    for (const cand of pool.members) {
      if (selection.members.length >= MIN_ROSTER_SIZE) break;
      if (selection.members.some((m) => m.profile_id === cand.profile_id))
        continue;
      selection.members.push({
        profile_id: cand.profile_id,
        role: cand.name,
        reason: `自动补位（确保不少于 ${MIN_ROSTER_SIZE} 人）`,
      });
    }
    notes.push(
      `主持人选角不足 ${MIN_ROSTER_SIZE} 人，已自动补位到 ${MIN_ROSTER_SIZE} 人，请确认是否合适。`,
    );
  }

  if (selection.members.length > MAX_ROSTER_SIZE) {
    selection.members = selection.members.slice(0, MAX_ROSTER_SIZE);
    notes.push(
      `阵容超过讨论轮次上限，已截断为 ${MAX_ROSTER_SIZE} 人（超过这个人数必然有人整场轮不到发言）。`,
    );
  }

  const toView = (
    profileId: string,
    role: string,
    reason: string,
  ): RosterMemberView | null => {
    const cand = [...pool.members, ...pool.hostCandidates].find(
      (c) => c.profile_id === profileId,
    );
    if (!cand) return null;
    return { ...cand, role: role || cand.name, reason };
  };

  const hostId =
    selection.host &&
    pool.hostCandidates.some((c) => c.profile_id === selection.host)
      ? selection.host
      : pool.hostCandidates[0].profile_id;
  const host = toView(hostId, '主持人', '负责编排发言顺序并收敛结论');
  if (!host) throw new Error('自动组队失败：主持人角色缺失');

  const members = selection.members
    .map((m) => toView(m.profile_id, m.role, m.reason))
    .filter((m): m is RosterMemberView => m !== null);

  const picked = new Set([
    host.profile_id,
    ...members.map((m) => m.profile_id),
  ]);

  return {
    suggested_name:
      normalizeTeamName(selection.team_name) ?? makeTeamName(request),
    host,
    members,
    candidates: [...pool.members, ...pool.hostCandidates].filter(
      (c) => !picked.has(c.profile_id),
    ),
    notes,
  };
}

export interface RunRosterInput {
  ownerUserId: string;
  request: string;
  context?: string;
  teamName?: string;
  /** 主持人 profile id；缺省用草案里的/第一位主持人候选 */
  hostProfileId?: string;
  /** 已确认的成员（profile_id + 角色标签） */
  members: Array<{ profile_id: string; role?: string }>;
  /** 传了就在这支团队里讨论，不新建团队 */
  groupId?: string;
  /** 本场讨论随简报带上的材料 id（用户上传的图片/文本类文件） */
  attachmentIds?: string[];
  maxRounds?: number;
  timeoutMs?: number;
  claudeConfigDir?: string;
}

export interface RunRosterResult {
  teamId: string;
  turnId: string;
}

/** 已建队、已落成员、已开 turn 的现场，交给 executeRosterTurn 后台跑讨论。 */
export interface PreparedRoster {
  group: ReturnType<typeof createBotGroup>;
  turnId: string;
  request: string;
  context?: string;
  maxRounds: number;
  timeoutMs?: number;
  claudeConfigDir?: string;
}

/**
 * 按确认后的阵容建队（或并入已有团队）+ 落成员 + 开 turn，**同步**返回 teamId/turnId。
 * 讨论本身由 executeRosterTurn 在后台跑，这样接口能立刻把团队号给前端，不必再靠轮询猜。
 * 成员必须属于当前用户——否则可以把他人 Agent 拉进团队发言（与单条加成员同一道闸门）。
 */
export function prepareRosterTeam(input: RunRosterInput): PreparedRoster {
  const { ownerUserId, request, context, members } = input;
  ensureAllRoleProfiles(ownerUserId);
  const pool = buildCandidatePool(ownerUserId);

  const hostProfileId = resolveHost(input, pool);
  const hostProfile = getAgentProfileForUser(hostProfileId, ownerUserId);
  if (!hostProfile) throw new Error('主持人不可用，请重新选角');

  const deduped: Array<{ profile_id: string; role: string }> = [];
  const seen = new Set<string>([hostProfileId]);
  for (const m of members) {
    const id = typeof m.profile_id === 'string' ? m.profile_id.trim() : '';
    if (!id || seen.has(id)) continue;
    if (!getAgentProfileForUser(id, ownerUserId)) continue;
    seen.add(id);
    deduped.push({ profile_id: id, role: (m.role ?? '').trim() });
  }
  if (deduped.length < MIN_ROSTER_SIZE) {
    throw new Error(`自动组队至少需要 ${MIN_ROSTER_SIZE} 名成员`);
  }
  if (deduped.length > MAX_ROSTER_SIZE) {
    throw new Error(`自动组队最多 ${MAX_ROSTER_SIZE} 名成员`);
  }

  // 角色名兜底：没给角色标签就用角色库展示名。
  for (const m of deduped) {
    if (!m.role) m.role = displayNameOf(m.profile_id, pool);
  }

  const group = input.groupId
    ? requireOwnedGroup(input.groupId, ownerUserId)
    : createBotGroup({
        owner_user_id: ownerUserId,
        name: (input.teamName ?? '').trim() || makeTeamName(request),
        description: `自动组队：${deduped.map((m) => m.role).join(' + ')}`,
      });

  const existing = new Set(listMembers(group.id).map((m) => m.profile_id));
  if (!existing.has(hostProfileId)) {
    addMember({
      group_id: group.id,
      profile_id: hostProfileId,
      role: '主持人',
      is_host: true,
    });
    existing.add(hostProfileId);
  }
  for (const m of deduped) {
    if (existing.has(m.profile_id)) continue;
    // 一次只能有一名主持人；这里的成员一律按普通成员落库。
    addMember({
      group_id: group.id,
      profile_id: m.profile_id,
      role: m.role,
      is_host: false,
    });
  }

  // 材料是在原队的材料架上挑的，而自动组队常常开在一支新建的队里：先把它们
  // 归到这一场所在的队名下，否则下面按团队归属过滤时会被整个滤掉。
  const wantedIds = input.attachmentIds ?? [];
  moveAttachmentsToGroup(wantedIds, group.id, ownerUserId);
  // 只认这支团队名下真实存在的材料 id：前端传来的 id 可能已被删除，
  // 也可能是别人团队的材料，收敛成可信清单后再落库。
  const picked = resolveTurnAttachments(group.id, wantedIds);
  if (!picked.ok) throw new Error(picked.reason);
  const attachmentIds = picked.attachments.map((a) => a.id);

  const turn = createTurn({
    group_id: group.id,
    request,
    context: context?.trim() || undefined,
    moderator_profile_id: hostProfileId,
    attachment_ids: attachmentIds,
  });

  logger.info(
    {
      teamId: group.id,
      turnId: turn.id,
      members: deduped.map((m) => m.profile_id),
    },
    'roster team ready, starting discussion',
  );

  return {
    group,
    turnId: turn.id,
    request,
    context: context?.trim() || undefined,
    maxRounds: input.maxRounds ?? 12,
    timeoutMs: input.timeoutMs,
    claudeConfigDir: input.claudeConfigDir,
  };
}

/** 后台跑已备好的这场讨论；异常时把 turn 落 failed（finishTurn 幂等）。 */
export async function executeRosterTurn(p: PreparedRoster): Promise<void> {
  await runBotGroupTurn({
    group: p.group,
    turnId: p.turnId,
    request: p.request,
    context: p.context,
    maxRounds: p.maxRounds,
    timeoutMs: p.timeoutMs,
    claudeConfigDir: p.claudeConfigDir,
  });
}

/** 建队 + 跑完讨论（供脚本/测试直接调用）。 */
export async function runRosterTurn(
  input: RunRosterInput,
): Promise<RunRosterResult> {
  const prepared = prepareRosterTeam(input);
  await executeRosterTurn(prepared);
  return { teamId: prepared.group.id, turnId: prepared.turnId };
}

/**
 * 一键开跑：内部先出草案再直接执行（不再让前端靠轮询猜团队）。
 * 保留这个入口是为了「不想看草案」的快捷路径与既有调用方。
 */
export async function runAutoGroupTurn(input: {
  ownerUserId: string;
  request: string;
  context?: string;
  maxRounds?: number;
  timeoutMs?: number;
  claudeConfigDir?: string;
}): Promise<RunRosterResult> {
  const draft = await draftRoster({
    ownerUserId: input.ownerUserId,
    request: input.request,
    context: input.context,
    timeoutMs: input.timeoutMs,
    claudeConfigDir: input.claudeConfigDir,
  });
  return runRosterTurn({
    ownerUserId: input.ownerUserId,
    request: input.request,
    context: input.context,
    teamName: draft.suggested_name,
    hostProfileId: draft.host.profile_id,
    members: draft.members.map((m) => ({
      profile_id: m.profile_id,
      role: m.role,
    })),
    maxRounds: input.maxRounds,
    timeoutMs: input.timeoutMs,
    claudeConfigDir: input.claudeConfigDir,
  });
}

function resolveHost(
  input: RunRosterInput,
  pool: { hostCandidates: RosterCandidate[] },
): string {
  const wanted = input.hostProfileId?.trim();
  if (wanted && pool.hostCandidates.some((c) => c.profile_id === wanted))
    return wanted;
  return pool.hostCandidates[0].profile_id;
}

function requireOwnedGroup(groupId: string, ownerUserId: string) {
  const group = getBotGroup(groupId);
  if (!group || group.owner_user_id !== ownerUserId) {
    throw new Error('团队不存在或无权访问');
  }
  return group;
}

function displayNameOf(
  profileId: string,
  pool: { members: RosterCandidate[]; hostCandidates: RosterCandidate[] },
): string {
  return (
    [...pool.members, ...pool.hostCandidates].find(
      (c) => c.profile_id === profileId,
    )?.name ?? profileId
  );
}

function parseSelection(
  ownerUserId: string,
  text: string,
  pool: { members: RosterCandidate[]; hostCandidates: RosterCandidate[] },
): {
  host: string | null;
  team_name: string | null;
  members: Array<{ profile_id: string; role: string; reason: string }>;
} {
  const empty = {
    host: null,
    team_name: null,
    members: [] as Array<{ profile_id: string; role: string; reason: string }>,
  };
  const byRoleId = new Map(
    [...pool.members, ...pool.hostCandidates].map((c) => [c.role_id, c]),
  );
  const resolve = (raw: string): string | null => {
    const id = raw.trim();
    if (!id) return null;
    // 模型可能回显角色库 id（staff-* / expert-*），也可能回显带 owner 前缀的落库 id
    if (byRoleId.has(id)) return byRoleId.get(id)!.profile_id;
    const stripped = stripOwnerPrefix(ownerUserId, id);
    return byRoleId.has(stripped) ? byRoleId.get(stripped)!.profile_id : null;
  };

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const obj = JSON.parse(text.slice(start, end + 1)) as RawSelection;
      const arr = Array.isArray(obj.members) ? obj.members : [];
      const mapped = arr
        .map((m) => {
          const pid =
            typeof m?.profile_id === 'string' ? resolve(m.profile_id) : null;
          if (!pid) return null;
          return {
            profile_id: pid,
            role: typeof m?.role === 'string' ? m.role.trim() : '',
            reason: typeof m?.reason === 'string' ? m.reason.trim() : '',
          };
        })
        .filter(
          (m): m is { profile_id: string; role: string; reason: string } =>
            m !== null,
        );
      if (mapped.length > 0) {
        return {
          host: typeof obj.host === 'string' ? resolve(obj.host) : null,
          team_name:
            typeof obj.team_name === 'string' ? obj.team_name.trim() : null,
          members: dedupe(mapped),
        };
      }
    } catch {
      /* 落到下方按 id 抽取的兜底逻辑 */
    }
  }

  // 兜底：模型跑题时，直接从文本里抽取出现过的角色库 id。
  const out: Array<{ profile_id: string; role: string; reason: string }> = [];
  for (const cand of pool.members) {
    if (
      new RegExp(cand.role_id, 'i').test(text) ||
      new RegExp(cand.name).test(text)
    ) {
      out.push({
        profile_id: cand.profile_id,
        role: cand.name,
        reason: '按任务关键词匹配',
      });
    }
  }
  if (out.length === 0) return empty;
  return { host: null, team_name: null, members: dedupe(out) };
}

function dedupe<T extends { profile_id: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of list) {
    if (seen.has(item.profile_id)) continue;
    seen.add(item.profile_id);
    out.push(item);
  }
  return out;
}

/** 去掉 `{ownerUserId}::` 前缀，还原成角色库 id。 */
function stripOwnerPrefix(ownerUserId: string, profileId: string): string {
  const prefix = `${ownerUserId}::`;
  return profileId.startsWith(prefix)
    ? profileId.slice(prefix.length)
    : profileId;
}

/** 队名：模型给的建议名优先，其次取任务首行；都为空时用时间戳兜底，避免重名空名。 */
function normalizeTeamName(raw: string | null | undefined): string | null {
  const name = (raw ?? '').replace(/\s+/g, ' ').trim();
  return name.length > 0 ? name.slice(0, 24) : null;
}

function makeTeamName(request: string): string {
  const raw = request.replace(/\s+/g, ' ').trim();
  const firstLine = raw.split('\n')[0] ?? '';
  const trimmed = firstLine.slice(0, 24);
  if (trimmed.length > 0) return trimmed;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `自动组队 ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
    now.getHours(),
  )}:${pad(now.getMinutes())}`;
}

/**
 * 供路由层给候选人打标记：来自数字员工库 / 专家角色库 / 用户自建。
 * blurb 只有角色库有（自建 Agent 返回 null）；order 是角色库内的固定顺序，
 * 前端据此稳定排序（不能依赖 updated_at，改一次名字顺序就乱了）。
 */
export function describeRoleProfile(
  ownerUserId: string,
  profileId: string,
): {
  source: RosterSource;
  blurb: string | null;
  order: number;
} {
  // 合并后按编制查：被并入的专家 id（expert-finance 这类）会归到对应日常岗位，
  // 老群里存量的专家成员因此也能正常显示成"这个人"。
  const role = getTeamRole(profileId);
  if (role) {
    return { source: 'roster' as const, blurb: role.blurb, order: role.order };
  }
  return { source: 'custom', blurb: null, order: Number.MAX_SAFE_INTEGER };
}
