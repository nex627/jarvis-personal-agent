/**
 * 团队编制（Team Roster）——数字员工与会议专家合并后的唯一名册。
 *
 * 2026-09-27 刘总拍板「合并」：原先两套库（bot-group-staff-library 的 14 个日常岗位、
 * bot-group-expert-library 的 13 个开会角色）里，财务/销售/市场/采购/法务/战略/产品设计/
 * 物流/电商这 9 个岗位是同一个人在名册上出现了两次——名字还不一样，选人和汇报都会打架。
 *
 * 合并口径：**一个人一个岗位，出门做业务、进屋开会都是他**。
 *   - 14 个日常岗位各自「兼」对应会议视角（财务兼财务专家、外贸业务兼销售谈判……）；
 *   - 另有 2 个技术侧角色（工艺/技术、品质）（2026-10-25：会议主持人、策划已分别
 *     并入总管与产品与方案管理，编制 36 + 2 = 38）；
 *
 * 2026-11-05 **取消 staff/expert 分类**：这两类在模型、runtime_policy、工具、
 * 入会资格上完全一致，唯一差别是提示词深浅，`dailyDuty` 更是无读取点的死字段。
 * 名册改为按**外贸业务流程 8 个环节**分组（TEAM_PROCESSES），那两位技术侧角色
 * 归入「生产品控」，与「质检验货」并列。
 *
 * 落库 id 不变仍按 `{ownerUserId}::{roleId}` 组合，所以老数据（群成员、会话）不会因为
 * 合并而对不上；被并入的 9 个 `expert-*` profile 由 expert library 归档（status='archived'），
 * 行还在、可还原，只是不再出现在任何名册与选人面上。
 * 2026-10-25 再并入 2 个（会议主持人→总管、策划→产品与方案管理），被并入总数 9 → 11。
 */
import {
  STAFF_ROLES,
  getHostStaffProfileId,
} from './bot-group-staff-library.js';
import {
  EXPERT_ROLES,
  getHostProfileId,
  type ExpertRole,
} from './bot-group-expert-library.js';
import { EXPERT_MERGE } from './team-merge-map.js';
import { capabilityOf } from './staff-capability-map.js';

export { EXPERT_MERGE, RETIRED_EXPERT_ROLE_IDS } from './team-merge-map.js';

/** 专家角色（没有日常岗位，只作为专家团成员；会议模块已下线）。 */
export const EXPERT_ONLY_ROLE_IDS: string[] = EXPERT_ROLES.filter(
  (r) => !(r.profileId in EXPERT_MERGE),
).map((r) => r.profileId);

/** 某个岗位兼的会议视角（来自被并入的专家角色）。 */
export interface MeetingSkill {
  roleId: string;
  name: string;
  blurb: string;
  tags: string;
}

/**
 * 名册分组 = **外贸业务流程环节**，不是「员工/专家」这种身份标签。
 *
 * 2026-11-05 用户拍板：原来按 `kind: staff | expert` 分是错的 ——
 * 实测两类在模型、runtime_policy、工具、入会资格上**完全一致**，
 * 唯一差别是提示词深浅（专家 835 字口径要点 vs 员工 ~2900 字岗位底稿），
 * 且 `dailyDuty` 全仓无任何读取点（只赋值、从不读的字段）。
 * 所以 `kind`/`dailyDuty` 已删除，改为按业务环节分组：用户找人是按
 * 「我要做哪一步」来找，不是按「他是员工还是专家」来找。
 *
 * ①②③④⑤⑥⑦ 是业务链路的先后顺序；⑧ 不直接产出业务结果。
 */
export const TEAM_PROCESSES = [
  { key: 'marketing', label: '获客营销', hint: '找到客户、建立触达面' },
  { key: 'sales', label: '销售报价', hint: '把询盘谈成订单' },
  { key: 'supply', label: '供应链采购', hint: '备料、比价、算运费' },
  { key: 'production', label: '生产品控', hint: '做得出来吗、做得好吗' },
  { key: 'fulfillment', label: '履约单证', hint: '出货、报关、单证齐套' },
  { key: 'finance', label: '财务风控', hint: '收钱、避险、算利润' },
  { key: 'service', label: '客户服务', hint: '交付之后留住客户' },
  { key: 'platform', label: '内部支撑', hint: '不直接产出业务结果' },
] as const;

export type TeamProcess = (typeof TEAM_PROCESSES)[number]['key'];

/** roleId → 业务环节。38 个角色每个都必须在这里出现（漏了会在启动时断言失败）。 */
const PROCESS_OF: Record<string, TeamProcess> = {
  // ① 获客营销（9）
  'staff-linkedin': 'marketing',
  'staff-google-ads': 'marketing',
  'staff-b2b-platform': 'marketing',
  'staff-tradeshow': 'marketing',
  'staff-video-director': 'marketing',
  'staff-ppt-design': 'marketing',
  'staff-website': 'marketing',
  'staff-market-intel': 'marketing',
  'staff-customer-dev': 'marketing',
  // ② 销售报价（4）
  'staff-biz-communication': 'sales',
  'staff-inquiry-quote': 'sales',
  'staff-reactivation': 'sales',
  'staff-cust-training': 'sales',
  // ③ 供应链采购（3）
  'staff-operations': 'supply',
  'staff-sourcing': 'supply',
  'staff-logistics': 'supply',
  // ④ 生产品控（4）—— 原「专家」的两位落在这里，与「质检验货」并列：
  //    工艺/技术答"做不做得出来"、品质答"材质与质保合不合"，质检验货答"这批货抽检过不过"
  'expert-technical': 'production',
  'expert-quality': 'production',
  'staff-inspection': 'production',
  'staff-pm-chief': 'production',
  // ⑤ 履约单证（5）
  'staff-order-fulfillment': 'fulfillment',
  'staff-compliance': 'fulfillment',
  'staff-customs-rebate': 'fulfillment',
  'staff-certification': 'fulfillment',
  'staff-localization': 'fulfillment',
  // ⑥ 财务风控（6）
  'staff-finance': 'finance',
  'staff-ar-manager': 'finance',
  'staff-fx-risk': 'finance',
  'staff-credit-ins': 'finance',
  'staff-tax-planning': 'finance',
  'staff-data-analyst': 'finance',
  // ⑦ 客户服务（3）
  'staff-aftersales': 'service',
  'staff-complaint': 'service',
  'staff-loyalty': 'service',
  // ⑧ 内部支撑（4）
  'staff-ops-chief': 'platform',
  'staff-ai-coach': 'platform',
  'staff-coach': 'platform',
  'staff-dev': 'platform',
};

export interface TeamRole {
  /** 名册内的固定 id（落库时加 owner 前缀），例如 `staff-finance` / `expert-host` */
  roleId: string;
  /** 通俗名，一读就懂 */
  name: string;
  /** 正式岗位名 */
  title: string;
  /** 一句话定位（日常岗位用岗位定位，会议专属用会场定位） */
  blurb: string;
  /** 匹配关键词（已合并被并入专家的关键词） */
  tags: string;
  /** 所属业务环节（见 TEAM_PROCESSES） */
  process: TeamProcess;
  /** 可以入会（编制内全员都可） */
  meetingRole: boolean;
  /** 兼的会议视角；会议专属角色这里是它自己 */
  meetingSkills: MeetingSkill[];
  /** 是否可担任会议主持人 */
  isHost: boolean;
  avatarUrl: string | null;
  avatarEmoji: string;
  avatarColor: string;
  /** 名册内的稳定排序（不依赖 updated_at，改一次名字顺序也不会乱） */
  order: number;
  /** 承接的 45 项编号（来自 docs/182 / docs/185）；未承接为 [] */
  capabilityRefs: string[];
  /** 工具摘要（已接 / 待补 / 不走工具 / 靠外部）；未承接为 '' */
  toolSummary: string;
}

function toMeetingSkill(role: ExpertRole): MeetingSkill {
  return {
    roleId: role.profileId,
    name: role.name,
    blurb: role.blurb,
    tags: role.tags,
  };
}

/**
 * 取业务环节。**没登记就抛错**，不静默归到默认组 ——
 * 静默兜底会让新增岗位悄悄落进「内部支撑」，界面上看不出来。
 */
function processOf(roleId: string): TeamProcess {
  const p = PROCESS_OF[roleId];
  if (!p) {
    throw new Error(`[team-roster] 角色 ${roleId} 未登记业务环节，请补进 PROCESS_OF`);
  }
  return p;
}

/** 被并入某个日常岗位的会议角色（含徽标文案）。 */
function mergedExpertsOf(roleId: string): Array<{ role: ExpertRole; label: string }> {
  return EXPERT_ROLES.flatMap((role) => {
    const merge = EXPERT_MERGE[role.profileId];
    return merge && merge.into === roleId ? [{ role, label: merge.label }] : [];
  });
}

const STAFF_ENTRIES: TeamRole[] = STAFF_ROLES.map((role, index) => {
  const merged = mergedExpertsOf(role.profileId).map((entry) => entry.role);
  return {
    roleId: role.profileId,
    name: role.name,
    title: role.title,
    blurb: role.blurb,
    tags: [role.tags, ...merged.map((e) => e.tags)].join(','),
    process: processOf(role.profileId),
    meetingRole: true,
    meetingSkills: merged.map(toMeetingSkill),
    isHost: role.profileId === getHostStaffProfileId(),
    avatarUrl: role.avatarUrl,
    avatarEmoji: role.avatarEmoji,
    avatarColor: role.avatarColor,
    order: index,
    capabilityRefs: role.capabilityRefs,
    toolSummary: role.toolSummary,
  };
});

/**
 * 两位「技术侧」角色的正式岗位名。
 *
 * 2026-11-05 之前一律写 `title: '专家角色'`，卡片副标题四个人全一样、等于没写
 * （用户原话：「如果只是名字叫专家，那分类不应该这么分」）。改成各自真实定位：
 * 一个答"做不做得出来"，一个答"材质与质保合不合"，与同组的「质检验货」
 * （出货抽检/索赔）互不重叠。
 */
const EXPERT_TITLES: Record<string, string> = {
  'expert-technical': '制造工艺与可行性',
  'expert-quality': '材质与质保判定',
};

const EXPERT_ENTRIES: TeamRole[] = EXPERT_ROLES.filter(
  (role) => !(role.profileId in EXPERT_MERGE),
).map((role, index) => ({
  roleId: role.profileId,
  name: role.name,
  title: EXPERT_TITLES[role.profileId] ?? role.name,
  blurb: role.blurb,
  tags: role.tags,
  process: processOf(role.profileId),
  meetingRole: true,
  meetingSkills: [toMeetingSkill(role)],
  isHost: role.profileId === getHostProfileId(),
  avatarUrl: role.avatarUrl,
  avatarEmoji: role.avatarEmoji,
  avatarColor: role.avatarColor,
  order: STAFF_ENTRIES.length + index,
  // 专家角色（当前仅工艺/品质两位）在 docs/184 标为无 45 项场景，待排查。
  capabilityRefs: capabilityOf(role.profileId).capabilityRefs,
  toolSummary: capabilityOf(role.profileId).toolSummary,
}));

/** 唯一编制：38 个角色，按业务环节分成 8 组（详见 TEAM_PROCESSES）。 */
export const TEAM_ROLES: TeamRole[] = [...STAFF_ENTRIES, ...EXPERT_ENTRIES];

/** 名册总人数（不含用户自建智能体）。 */
export const TEAM_ROSTER_SIZE = TEAM_ROLES.length;

/** 按业务环节分组的名册（组内保持 TEAM_ROLES 的稳定 order）。 */
export function groupByProcess(roles: readonly TeamRole[] = TEAM_ROLES) {
  return TEAM_PROCESSES.map((proc) => ({
    ...proc,
    roles: roles
      .filter((r) => r.process === proc.key)
      .sort((a, b) => a.order - b.order),
  }));
}

/** 去掉 `{owner}::` 前缀，拿到角色库内的 id。 */
export function stripOwnerPrefix(id: string): string {
  const index = id.lastIndexOf('::');
  return index >= 0 ? id.slice(index + 2) : id;
}

/**
 * 把任意 id 归一到编制内的 role id：被并入的专家 id 归到它对应的日常岗位。
 * 未在编制里的（自建智能体、默认主智能体）原样返回。
 */
export function canonicalRoleId(id: string): string {
  const roleId = stripOwnerPrefix(id);
  return EXPERT_MERGE[roleId]?.into ?? roleId;
}

/** 按 id（role id、落库 id 或已并入的专家 id）取编制内的岗位。 */
export function getTeamRole(id: string): TeamRole | undefined {
  const roleId = canonicalRoleId(id);
  return TEAM_ROLES.find((role) => role.roleId === roleId);
}

/** 编制内岗位的落库 profile id；不在编制内的原样返回。 */
export function resolveTeamProfileId(ownerUserId: string, id: string): string {
  const role = getTeamRole(id);
  if (role) return `${ownerUserId}::${role.roleId}`;
  return id;
}

/**
 * 选角时给主持人看的一句话定位：日常职责 + 兼的会议视角。
 * 兼了专家视角的岗位必须把会议侧的话说出来，否则主持人只会按日常职责挑人，
 * 谈价、合同这类议题就找不到人。
 */
export function meetingPoolBlurb(role: TeamRole): string {
  if (role.meetingSkills.length === 0) return role.blurb;
  const merged = role.meetingSkills
    .map((skill) => `${skill.name}视角：${skill.blurb}`)
    .join('；');
  return `${role.blurb} 兼${merged}`;
}

/**
 * 「兼专家视角」徽标文案，例如 `兼 财务专家`；没有则返回 null。
 *
 * `expert-host`（原会议主持人）刻意不参与：它并进的就是本岗位自己的职责
 * （经营与业务调度），写出来会变成「经营与业务调度 兼 会议主持」——会议模块
 * 已下线，这句话只会让人以为主持人还在。同理，主持这个概念在本产品里已不存在。
 */
export function mergedSkillLabel(role: TeamRole): string | null {
  const labels = mergedExpertsOf(role.roleId)
    .filter((entry) => entry.role.profileId !== 'expert-host')
    .map((entry) => entry.label);
  return labels.length > 0 ? `兼 ${labels.join('、')}` : null;
}
