/**
 * Bot 群聊编排引擎（Hermes Bot 模式的核心）。
 *
 * 一个 "团队" (bot_group) 内挂多名 Bot 成员 (bot_group_members)，其中一名为主持人。
 * 一次群任务 (bot_group_turns) 的执行循环：
 *   主持人基于「群广播流」用 JSON 决定下一步 → 派活给某成员 → 该成员以自己的
 *   身份/模型发言 → 发言追加回广播流 → 主持人看到新局面再决策 → … 直到收敛。
 *
 * 收敛判定（两层，避免只靠主持人"自觉"输出 finish 而不收敛）：
 *   1) 主持人通过 JSON 主动 finish；
 *   2) 启发式收敛信号：当某成员发言已给出强收敛信号（统一策略/最终方案/可签字
 *      结论/行动项等）时，强制进入「收尾轮」——只让主持人生成结论，不再派活；
 *      若主持人仍无法给出结论 JSON，则兜底取收敛轮最新发言作为结论标记完成。
 *
 * 所有 bot 的发言共享同一条群流，因此彼此可见、可补充、可反驳，形成"AI 高管团队开会"。
 */
import { logger } from './logger.js';
import { getAgentProfileForUser } from './db.js';
import { buildAgentProfilePrompt } from './agent-profile-prompts.js';
import { sdkQuery } from './sdk-query.js';
import {
  appendTurnMessage,
  finishTurn,
  getAgentModelBinding,
  getTurn,
  listAttachmentsByIds,
  listMembers,
  listTurnMessages,
} from './bot-group-store.js';
import {
  buildAttachmentBrief,
  loadAttachmentImages,
} from './bot-group-attachments.js';
import type { SdkQueryImage } from './sdk-query.js';
import type { AgentProfile } from './types.js';
import type {
  BotGroup,
  BotGroupMember,
  BotGroupMessage,
} from './bot-group-types.js';


const DEFAULT_MAX_ROUNDS = 12;
// bot 需要生成上千字的长文讨论，60s 默认超时会把正常的长回复误判为失败。
const DEFAULT_TIMEOUT_MS = 300_000;
// 至少讨论几轮后才允许触发启发式收敛，避免过早收尾。
const MIN_CONVERGE_ROUNDS = 3;

// 强收敛信号：命中即认为某成员已给出"定结论"性质的发言，可进入收尾轮。
const CONVERGE_SIGNALS: RegExp[] = [
  /统一[^，。；\n]{0,24}?(策略|方案|思路|报价)/,
  /最终(建议)?报价/,
  /最终结论|最终方案/,
  /可直接(签字|拍板|执行)/,
  /已达(成)?共(识|识)|一致性结论/,
  /行动项/,
  /一句话总结/,
];

export function hasConvergenceSignal(text: string): boolean {
  return CONVERGE_SIGNALS.some((re) => re.test(text));
}

type HostDecision =
  | { action: 'delegate'; target_profile_id: string; instruction: string }
  | { action: 'finish'; conclusion: string; summary?: string };

/** 一期用成员/绑定上的模型名覆盖；为空则回落到全局 Provider 缺省模型。 */
function resolveBotModel(member: BotGroupMember): string | undefined {
  if (member.model) return member.model;
  return getAgentModelBinding(member.profile_id)?.model;
}

function buildHostSystem(group: BotGroup, members: BotGroupMember[]): string {
  const roster = members
    .map((m) => `- ${m.role || m.profile_id}（profile_id=${m.profile_id}）`)
    .join('\n');
  return [
    `你是「${group.name}」团队的会议主持人（facilitator）。`,
    `团队内成员如下：\n${roster}`,
    '你的职责：接收用户任务后，一次只唤醒一名最合适的成员，让团队成员依次发言、',
    '互相补充或反驳，直到讨论足够、可以收敛成结论为止。你不亲自完成任务，你是调度者。',
    '每次输出必须【严格】是以下 JSON 之一，且不得输出任何其它文字、解释或 Markdown 代码块：',
    '派活：{"action":"delegate","target_profile_id":"<成员profile_id>","instruction":"<给该成员的具体任务/要它回应什么>"}',
    '收尾：{"action":"finish","conclusion":"<最终结论/方案>","summary":"<一句话讨论摘要>"}',
    '规则：',
    '- 不要连续超过两次派给同一成员；',
    '- 优先让尚未发言或发言少的成员发言；',
    '- 若某成员的发言与前面信息矛盾或有缺口，指派另一成员补充/反驳；',
    '- 【重要】当已有成员给出完整的最终方案/可直接签字的结论/明确的统一建议时，',
    '   说明讨论已充分收敛，请立即输出 finish，把该结论沉淀为最终的 conclusion，不要再派活。',
  ].join('\n');
}

function renderFlow(
  messages: BotGroupMessage[],
  members: BotGroupMember[],
): string {
  const nameOf = new Map(
    members.map((m) => [m.profile_id, m.role || m.profile_id]),
  );
  return messages
    .map((msg) => {
      const who =
        msg.kind === 'directive' || msg.kind === 'final'
          ? '[主持人]'
          : (nameOf.get(msg.actor_profile_id) ?? msg.actor_profile_id);
      return `${who}> ${msg.content}`;
    })
    .join('\n');
}

function buildBotSystem(profile: AgentProfile, member: BotGroupMember): string {
  const persona = buildAgentProfilePrompt(profile);
  return [
    `你是一位独立的专业 Agent——「${member.role || profile.name}」。`,
    persona ? `以下是关于你的身份设定：\n\n${persona}` : '',
    '你在一个由主持人主持的群聊讨论中，正在针对主持人派给你的指令，以你的专业身份发表意见。',
    '直接以你的角色输出，不要说"作为AI我不能……"。聚焦、可执行、适当简洁。',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function tryParseHostDecision(text: string): HostDecision | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const o = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (o && o.action === 'finish' && typeof o.conclusion === 'string') {
      return {
        action: 'finish',
        conclusion: o.conclusion,
        summary: typeof o.summary === 'string' ? o.summary : undefined,
      };
    }
    if (
      o &&
      o.action === 'delegate' &&
      typeof o.target_profile_id === 'string' &&
      typeof o.instruction === 'string'
    ) {
      return {
        action: 'delegate',
        target_profile_id: o.target_profile_id,
        instruction: o.instruction,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function forceConclude(input: {
  group: BotGroup;
  host: BotGroupMember;
  flow: string;
  claudeConfigDir?: string;
  timeout: number;
}): Promise<{ action: 'finish'; conclusion: string; summary?: string } | null> {
  const { group, host, flow, claudeConfigDir, timeout } = input;
  const system = [
    `你是「${group.name}」团队的会议主持人。`,
    '讨论已经讨论充分、内容已经收敛，你【不再派活】，只负责把讨论沉淀成最终结论。',
    '基于以下完整讨论记录，输出唯一的收尾 JSON（不得输出任何其它文字或 Markdown 代码块）：',
    '{"action":"finish","conclusion":"<完整最终方案/结论>","summary":"<一句话摘要>"}',
  ].join('\n');
  // 收尾调用与主持人主循环同样偶发：返回空、或返回了无法解析成 finish JSON 的长文。
  // 一次失败就降级会让整轮讨论丢掉主持人收尾（结论能兜底出来，但少了 final 发言），
  // 所以和主循环一致地重试一次，并留下可诊断的告警。
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const res = await sdkQuery(`完整讨论记录：\n${flow}`, {
      model: resolveBotModel(host),
      system,
      claudeConfigDir,
      timeout,
    });
    if (res) {
      const d = tryParseHostDecision(res);
      if (d && d.action === 'finish') return d;
      logger.warn(
        { groupId: group.id, attempt, chars: res.length },
        'forceConclude: 主持人收尾输出无法解析为 finish JSON',
      );
      continue;
    }
    logger.warn(
      { groupId: group.id, attempt },
      'forceConclude: 主持人收尾调用返回空',
    );
  }
  return null;
}

/**
 * 收尾并结束本轮讨论：先给主持人最后一次把讨论沉淀成结论的机会（forceConclude），
 * 成功则落一条 final 发言；主持人给不出结论 JSON 时退化为取最新发言兜底。
 * 两种触发语境（命中收敛信号、轮次预算耗尽）只差兜底 summary 文案，故合并于此。
 * 返回最终写入的结论文本。
 */
async function settleTurn(input: {
  turnId: string;
  group: BotGroup;
  members: BotGroupMember[];
  host: BotGroupMember;
  lastReply: BotGroupMessage;
  fallbackSummary: string;
  claudeConfigDir?: string;
  timeout: number;
}): Promise<string> {
  const fin = await forceConclude({
    group: input.group,
    host: input.host,
    flow: renderFlow(listTurnMessages(input.turnId), input.members),
    claudeConfigDir: input.claudeConfigDir,
    timeout: input.timeout,
  });
  if (fin) {
    appendTurnMessage({
      turn_id: input.turnId,
      group_id: input.group.id,
      actor_profile_id: input.host.profile_id,
      kind: 'final',
      content: fin.conclusion,
    });
  }
  const conclusion = fin?.conclusion ?? input.lastReply.content;
  finishTurn(input.turnId, {
    status: 'done',
    conclusion,
    summary: fin ? fin.summary : input.fallbackSummary,
  });
  return conclusion;
}

export interface BotGroupRunResult {
  turnId: string;
  status: 'done' | 'failed' | 'aborted';
  conclusion?: string;
  rounds: number;
}

export async function runBotGroupTurn(input: {
  group: BotGroup;
  turnId: string;
  request: string;
  context?: string;
  maxRounds?: number;
  timeoutMs?: number;
  claudeConfigDir?: string;
}): Promise<BotGroupRunResult> {
  const { group, turnId, claudeConfigDir } = input;
  const turn = getTurn(turnId);
  if (!turn) throw new Error(`turn not found: ${turnId}`);
  const members = listMembers(group.id);
  const host = members.find((m) => m.is_host === 1);
  if (!host) {
    finishTurn(turnId, { status: 'failed', error: 'team has no host member' });
    return { turnId, status: 'failed', rounds: 0 };
  }
  const bots = members.filter((m) => m.is_host !== 1);
  if (bots.length === 0) {
    finishTurn(turnId, { status: 'failed', error: 'team has no bot members' });
    return { turnId, status: 'failed', rounds: 0 };
  }

  // 本场材料（用户上传的图片/文本类文件）。这里从 turn 上反查而不是由调用方传：
  // 落库的 attachment_ids 才是权威，也保证「手动发起」和「自动组队」两条路一致。
  const attachments = listAttachmentsByIds(group.id, turn.attachment_ids ?? []);
  const materialText = buildAttachmentBrief(attachments);
  const materialImages = loadAttachmentImages(attachments);

  appendTurnMessage({
    turn_id: turnId,
    group_id: group.id,
    actor_profile_id: host.profile_id,
    kind: 'directive',
    content: `用户任务：${input.request}${
      input.context ? `\n背景约束：${input.context}` : ''
    }${
      // 简报里只列材料名：正文/图片在各位成员**首次发言**时各自带一次（见
      // materialPrompt / materialsFor），不往每轮广播流里灌两万字。
      attachments.length > 0
        ? `\n本场材料：${attachments.map((a) => a.file_name).join('、')}`
        : ''
    }`,
  });

  const maxRounds = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const timeout = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const hostSys = buildHostSystem(group, members);
  let rounds = 0;

  /**
   * 材料按「每位成员首次发言时带一次」发给成员，而不是每轮都塞：
   * 它自己后续的发言里已经有消化过材料后的结论，重复灌全文和原图只是白烧
   * token（6 名专家 × 12 轮），对结论没有增量。
   */
  const materialsFor = (
    target: BotGroupMember,
  ): { text: string; images: SdkQueryImage[] } | undefined => {
    if (attachments.length === 0) return undefined;
    const spoke = listTurnMessages(turnId).some(
      (m) => m.kind === 'reply' && m.actor_profile_id === target.profile_id,
    );
    if (spoke) return undefined;
    return { text: materialText, images: materialImages };
  };

  try {
    while (rounds < maxRounds) {
      // 用户在中止接口里把 turn 落成 aborted：在轮次边界让路，别把剩下的轮次烧完。
      // 放在这里而不是循环外，是因为一轮讨论可能跑几十秒，中途才点的中止也要能生效。
      if (getTurn(turnId)?.status === 'aborted') {
        logger.info({ turnId, rounds }, 'bot group turn aborted by user');
        return { turnId, status: 'aborted', rounds };
      }
      rounds += 1;
      const flow = renderFlow(listTurnMessages(turnId), members);
      // 材料只给主持人来一次（第 1 轮决策时），让它一开始就带着材料排兵布阵；
      // 后续轮次里它已经看过，重复灌只会白烧 token。
      const hostSeesMaterials = rounds === 1 && attachments.length > 0;
      // Claude 决策调用偶发返回空：一次轻量重试，避免偶发空返回让讨论 failed。
      let hostRes: string | null = null;
      for (let attempt = 0; attempt < 2 && !hostRes; attempt += 1) {
        hostRes = await sdkQuery(
          `${hostSeesMaterials ? `${materialText}\n\n` : ''}当前群聊讨论记录：\n${flow}\n\n请决定下一步（严格输出 JSON）。`,
          {
            model: resolveBotModel(host),
            system: hostSys,
            claudeConfigDir,
            timeout,
            images: hostSeesMaterials ? materialImages : undefined,
          },
        );
        if (!hostRes) logger.warn({ attempt }, 'host decision empty, retrying');
      }
      if (!hostRes) throw new Error('host decision returned no result');

      const decision = tryParseHostDecision(hostRes);
      if (decision?.action === 'finish') {
        appendTurnMessage({
          turn_id: turnId,
          group_id: group.id,
          actor_profile_id: host.profile_id,
          kind: 'final',
          content: decision.conclusion,
        });
        finishTurn(turnId, {
          status: 'done',
          conclusion: decision.conclusion,
          summary: decision.summary,
        });
        return {
          turnId,
          status: 'done',
          conclusion: decision.conclusion,
          rounds,
        };
      }

      if (decision?.action === 'delegate') {
        const target =
          bots.find((b) => b.profile_id === decision.target_profile_id) ?? host;
        appendTurnMessage({
          turn_id: turnId,
          group_id: group.id,
          actor_profile_id: host.profile_id,
          kind: 'directive',
          target_member_id: target.id,
          content: `点名：${decision.instruction}`,
        });
        const botRes = await runBotReply({
          turnId,
          group,
          target,
          flow,
          instruction: decision.instruction,
          timeout,
          claudeConfigDir,
          materials: materialsFor(target),
        });
        if (!botRes) throw new Error('bot reply returned no result');
      } else {
        // 主持人输出不规范时，按 roster 顺序点名下一名未在上一轮被点的 bot。
        const target = bots[rounds % bots.length];
        const instruction =
          '请结合以上讨论，以你的专业身份给出你的意见或补充。';
        const botRes = await runBotReply({
          turnId,
          group,
          target,
          flow,
          instruction,
          timeout,
          claudeConfigDir,
          materials: materialsFor(target),
        });
        if (!botRes) throw new Error('bot reply returned no result');
      }

      // 启发式收敛：任一轮发言命中强收敛信号且已讨论足够轮数，强制收尾。
      if (rounds >= MIN_CONVERGE_ROUNDS) {
        const latestMsgs = listTurnMessages(turnId);
        const lastReply = [...latestMsgs]
          .reverse()
          .find((m) => m.kind === 'reply');
        if (lastReply && hasConvergenceSignal(lastReply.content)) {
          const conclusion = await settleTurn({
            turnId,
            group,
            members,
            host,
            lastReply,
            fallbackSummary: '主持人未显式收尾，系统取收敛轮最新发言作为结论',
            claudeConfigDir,
            timeout,
          });
          return { turnId, status: 'done', conclusion, rounds };
        }
      }
    }

    // 轮次预算耗尽：主持人始终没给出收尾 JSON。讨论已经在发言流里跑完，直接以
    // aborted + 空结论收场会让用户白等一场（前端也只在 done 时展示结论卡片），
    // 所以这里再给主持人最后一次收尾机会，仍失败则退化为取最新发言——与收敛
    // 分支同一口径。
    // 用户在最后一轮中途点了中止：别再用收尾结论把 aborted 覆盖成 done。
    if (getTurn(turnId)?.status === 'aborted') {
      return { turnId, status: 'aborted', rounds };
    }

    const lastReply = [...listTurnMessages(turnId)]
      .reverse()
      .find((m) => m.kind === 'reply');
    if (lastReply) {
      const conclusion = await settleTurn({
        turnId,
        group,
        members,
        host,
        lastReply,
        fallbackSummary: '讨论达到轮次上限仍未收敛，系统取最新发言作为结论',
        claudeConfigDir,
        timeout,
      });
      return { turnId, status: 'done', conclusion, rounds };
    }

    // 连一条发言都没有（如 maxRounds 被传成 0）：没有任何内容可兜底，如实中止。
    finishTurn(turnId, {
      status: 'aborted',
      error: 'maxRounds reached without conclusion',
    });
    return { turnId, status: 'aborted', rounds };
  } catch (err) {
    logger.warn(
      { err: (err as Error).message?.slice(0, 300), turnId },
      'bot group turn failed',
    );
    finishTurn(turnId, { status: 'failed', error: (err as Error).message });
    return { turnId, status: 'failed', rounds };
  }
}

async function runBotReply(input: {
  turnId: string;
  group: BotGroup;
  target: BotGroupMember;
  flow: string;
  instruction: string;
  timeout: number;
  claudeConfigDir?: string;
  /** 该成员首次发言时随简报带一次的本场材料；已发过言则为 undefined */
  materials?: { text: string; images: SdkQueryImage[] };
}): Promise<string | null> {
  const {
    turnId,
    group,
    target,
    flow,
    instruction,
    timeout,
    claudeConfigDir,
    materials,
  } = input;
  // 按团队归属取人设（纵深防御）：成员表里万一混入了他人 Profile 的行，
  // 也不会用别人的身份设定去发言。
  const profile = getAgentProfileForUser(
    target.profile_id,
    group.owner_user_id,
  );
  if (!profile)
    throw new Error(`agent profile not found: ${target.profile_id}`);
  const botSys = buildBotSystem(profile, target);
  const prompt = `${materials ? `${materials.text}\n\n` : ''}群聊讨论记录：\n${flow}\n\n主持人派给你的任务：${instruction}\n\n请以你的身份给出回应。`;
  // Claude 调用偶发返回空/超时：单次 null 会让整轮讨论 failed、走不到收敛点。
  // 因此在 bot 发言层做一次轻量重试，避免偶发空返回掐断会议。
  let res: string | null = null;
  for (let attempt = 0; attempt < 2 && !res; attempt += 1) {
    res = await sdkQuery(prompt, {
      model: resolveBotModel(target),
      system: botSys,
      claudeConfigDir,
      timeout,
      images: materials?.images,
    });
    if (!res)
      logger.warn(
        { target: target.profile_id, attempt },
        'bot reply empty, retrying',
      );
  }
  if (!res) return null;
  appendTurnMessage({
    turn_id: turnId,
    group_id: group.id,
    actor_profile_id: target.profile_id,
    kind: 'reply',
    content: res,
  });
  return res;
}
