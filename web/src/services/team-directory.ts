// 数字员工团队 —— 名册与真实任务量数据源。
//
// 改版前这里读的是前端写死的一份固定名单（已随 T29/T30 删除）：
// 库里 13 位会议专家一个都上不了页，「今日完成/待处理/异常」还是编好的示例数字。
// 现在整页读后端：
//   GET  /api/bot-groups/team-directory  —— 唯一编制（15 日常岗位 + 4 专家角色）+ 自建智能体
//   GET  /api/bot-groups/team-activity   —— 某岗位的真实派发台账与参会次数
//   POST /api/bot-groups/agent-tasks     —— 派活时记一行（台账唯一写入点）
import { api } from '../api/client';
import type { AgentTaskKind } from '../utils/agent-bridge';

/** 详情页能力卡的状态三档（docs/190 §2.1）。 */
export type DetailStatus = 'ready' | 'partial' | 'hold';

/** 能力卡上的一个工具（必须落到具体名字，含知识库具体库名）。 */
export interface DetailTool {
  /** 用户看到的名字，如「ERP 采购页 · 询价比价」「客户售后支持库」 */
  display: string;
  kind: 'kb' | 'odoo' | 'module';
  status: DetailStatus;
  /** 中文状态标签，由后端下发（不在前端各写一份） */
  status_label: string;
  /** 排障用的实现名，只在折叠区渲染 */
  techRef?: string;
}

/** 一张能力卡：中文场景名 + 状态 + 你给它/它还你 + 工具。 */
export interface DetailCard {
  label: string;
  status: DetailStatus;
  status_label: string;
  give: string;
  back: string;
  tools: DetailTool[];
}

/** 自建智能体的「设定说明」一块（四段提示词原文，docs/191 §2.10）。 */
export interface SettingBlock {
  key: 'identity' | 'soul' | 'agents' | 'tools';
  label: string;
  content: string;
}

export interface TeamDirectoryItem {
  /** 落库的 Agent Profile id（`{ownerUserId}::staff-*` 或自建 uuid） */
  profile_id: string;
  /** 角色库内的固定 id；自建智能体等于 profile_id */
  role_id: string;
  /** 卡片主标题：通俗名，如「财务」「报价」 */
  name: string;
  /** 卡片副标题：正式岗位名（如「制造工艺与可行性」）/「自建智能体」 */
  title: string;
  /** 一句话职责 */
  blurb: string;
  /** 详情页 hero 的一句话定位（个别岗位改写内部术语；缺省同 blurb） */
  tagline?: string;
  /** 能力关键词（逗号分隔），卡片取前三个做标签 */
  tags: string;
  /** 所属业务环节（见 PROCESS_GROUPS）；自建智能体为 'custom' */
  process: DirectoryProcess;
  /** 能不能进专家会议（编制内全员可以） */
  can_meet: boolean;
  /** 是不是可担任会议主持人的岗位 */
  is_host: boolean;
  /** 合并徽标，例如「兼 财务专家」；没有并入会议视角时为 null */
  meeting_label: string | null;
  /** 兼的会议视角名（如 ["财务专家"]），合并后不再单独成人的那些角色 */
  meeting_skills: string[];
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  /** 承接的 45 项编号（来自 docs/182 / docs/185）；未承接为 []。**详情页不渲染** */
  capability_refs: string[];
  /** 工具摘要（内部口径：已接 / 待补 / 不走工具 / 靠外部）；未承接为 '' */
  tool_summary: string;
  /** 中文场景名（与 capability_refs 一一对应；未承接为 []） */
  capability_labels?: string[];
  /** 详情页能力卡（1–3 张；无场景角色为 []） */
  capability_cards?: DetailCard[];
  /** hero 状态徽标：按该角色最高状态聚合；无卡 / 自建为 null */
  hero_status?: { key: DetailStatus; label: string } | null;
  /** 边界两栏（固定两句「会做」+ 两句「不会做」，个别岗位有追加） */
  boundary_yes?: string[];
  boundary_no?: string[];
  /** 自建智能体专用：四段提示词原文 */
  setting_blocks?: SettingBlock[];
  /** 折叠区：实现名与配置入口（排障用，可能过时） */
  internal?: { tools: string; config: string } | null;
}

/** 业务环节 key（与后端 TEAM_PROCESSES 一一对应）。 */
export type DirectoryProcess =
  | 'marketing'
  | 'sales'
  | 'supply'
  | 'production'
  | 'fulfillment'
  | 'finance'
  | 'service'
  | 'platform'
  | 'custom';

/**
 * 名册分组顺序与文案必须**以后端为准** —— 这里只做类型兜底与排序参考，
 * 实际 label/hint 从接口 processGroups 读，避免两边各写一份又跑偏。
 */
export const PROCESS_ORDER: DirectoryProcess[] = [
  'marketing',
  'sales',
  'supply',
  'production',
  'fulfillment',
  'finance',
  'service',
  'platform',
  'custom',
];

export interface ProcessGroup {
  key: DirectoryProcess;
  label: string;
  hint: string;
  entries: TeamDirectoryItem[];
}

export interface TeamDirectory {
  /** 按外贸业务流程分组的 38 个编制角色 */
  processGroups: ProcessGroup[];
  /** 拍平的全部编制角色（供按 role_id 查找） */
  all: TeamDirectoryItem[];
  selfBuilt: TeamDirectoryItem[];
  /** 已并入日常岗位的旧会议角色 id（页面用来说明合并口径） */
  merged_experts: string[];
  totals: {
    all: number;
    /** 编制人数（不含自建智能体） */
    roster: number;
    selfBuilt: number;
    byProcess: Partial<Record<DirectoryProcess, number>>;
  };
}

/** 拉名册；失败时抛错，由页面给出可重试的失败态，不静默退回写死数据。 */
export async function fetchTeamDirectory(): Promise<TeamDirectory> {
  return api.get<TeamDirectory>('/api/bot-groups/team-directory');
}

/** 派活的来源（docs/190 §6.2）：人 / 自动化规则 / 另一个智能体转交。 */
export type AgentTaskSource = 'human' | 'automation' | 'agent';

export const AGENT_TASK_SOURCE_LABEL: Record<AgentTaskSource, string> = {
  human: '人派',
  automation: '自动化触发',
  agent: '智能体转交',
};

/** 一条真实派发记录。 */
export interface AgentTaskRecord {
  id: string;
  goal: string;
  business_object: string | null;
  task_kind: string;
  /** 谁派的活；存量记录为 human */
  source?: AgentTaskSource;
  chat_jid: string | null;
  /** 指令是否成功送进工作台 */
  delivered: boolean;
  /** 派发后该会话是否出现过 agent 回复（推断口径，不是逐条完成率） */
  replied: boolean;
  created_at: string;
}

export interface TeamActivity {
  role_id: string;
  totals: {
    all: number;
    last30d: number;
    today: number;
    replied: number;
    meetings: number;
    last_task_at: string | null;
    last_meeting_at: string | null;
  };
  tasks: AgentTaskRecord[];
  note: string;
}

/** 拉某个岗位的真实任务量；失败时抛错，由页面给出失败态。 */
export async function fetchTeamActivity(roleId: string): Promise<TeamActivity> {
  return api.get<TeamActivity>(
    `/api/bot-groups/team-activity?role_id=${encodeURIComponent(roleId)}`,
  );
}

// ─── 经验沉淀（角色洞察）：任务上下文 → 提炼 → 人工采纳 ───

export type InsightKind = 'judgment' | 'handoff' | 'redline' | 'style';

export interface RoleInsight {
  id: string;
  kind: InsightKind;
  kind_label: string;
  content: string;
  source_task_id: string | null;
  status: 'draft' | 'adopted' | 'rejected';
  created_at: string;
  adopted_at: string | null;
}

/** 对一条已回复的派发记录提炼经验（生成 draft，等人工采纳）。 */
export async function distillInsights(taskId: string): Promise<{
  task_id: string;
  insights: Array<{ kind: InsightKind; kind_label: string; content: string }>;
}> {
  return api.post('/api/bot-groups/insights/distill', { task_id: taskId });
}

/** 某岗位的经验列表（可按状态过滤）。 */
export async function fetchRoleInsights(
  roleId: string,
  status?: 'draft' | 'adopted' | 'rejected',
): Promise<{ role_id: string; insights: RoleInsight[] }> {
  const q = status ? `&status=${status}` : '';
  return api.get(
    `/api/bot-groups/insights?role_id=${encodeURIComponent(roleId)}${q}`,
  );
}

/** 采纳 / 拒绝一条 draft。 */
export async function actOnInsight(
  insightId: string,
  action: 'adopt' | 'reject',
): Promise<void> {
  await api.post(`/api/bot-groups/insights/${insightId}`, { action });
}

/**
 * 记一条派发。在指令送进工作台之后调用（delivered 表示是否送成功），
 * 失败不影响用户操作——台账少一条，也不能把已经发出去的活回滚。
 *
 * source 必须如实传：人点的 = human，规则触发 = automation，智能体转交 = agent。
 * 来源不明就不记（守「不编数」红线），不要用 human 兜底猜。
 */
export async function recordAgentTask(input: {
  roleId: string;
  taskKind: AgentTaskKind;
  goal: string;
  businessObject?: string;
  chatJid?: string | null;
  delivered: boolean;
  source?: AgentTaskSource;
}): Promise<void> {
  try {
    await api.post('/api/bot-groups/agent-tasks', {
      role_id: input.roleId,
      task_kind: input.taskKind,
      goal: input.goal,
      business_object: input.businessObject ?? '',
      chat_jid: input.chatJid ?? '',
      delivered: input.delivered,
      source: input.source ?? 'human',
    });
  } catch {
    // 台账只用于统计，写失败不打断用户（页面下一次刷新会少这一条）。
  }
}

/**
 * 岗位 → 唤起工作台时用的任务类型标签（决定 prompt 前缀，例如【报价初稿】）。
 * agent-bridge 目前按任务类型给前缀，所以这里把 15 个岗位映射到最贴近的那一类；
 * 会议专家与自建智能体没有专属类型，落到通用的「落地方案初稿」。
 */
const ROLE_TASK_KIND: Record<string, AgentTaskKind> = {
  'staff-ops-chief': 'impl-plan',
  'staff-customer-dev': 'customer-research',
  'staff-market-intel': 'intent-assess',
  'staff-biz-communication': 'sales-script',
  'staff-inquiry-quote': 'quote-draft',
  'staff-order-fulfillment': 'delivery-doc',
  'staff-operations': 'impl-plan',
  'staff-finance': 'intent-assess',
  'staff-data-analyst': 'intent-assess',
  'staff-compliance': 'delivery-doc',
  'staff-aftersales': 'followup-notes',
  'staff-pm-chief': 'match-proposal',
  'staff-ppt-design': 'solution-draft',
  'staff-dev': 'solution-draft',
  'staff-website': 'website-plan',
};

export function taskKindForRole(roleId: string): AgentTaskKind {
  return ROLE_TASK_KIND[roleId] ?? 'solution-draft';
}

/** tags 是逗号分隔的关键词串，卡片上取前 n 个当能力标签。 */
export function capabilityChips(tags: string, n = 3): string[] {
  return tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, n);
}

