/**
 * 专家角色库（Expert Role Library）。
 *
 * 供「智能组队」使用：用户只给一个任务，由会议主持人（主持人）结合本库判断
 * 该任务需要哪些专家角色，从库里动态挑人组队，再进入群聊讨论。
 *
 * 每个角色会被落成一个 Agent Profile。与升级包原版（单一系统占位 owner）不同，
 * 本机版本按「每个用户各自一份」落地：profile id 使用 `{ownerUserId}::{roleProfileId}`
 * 确定性组合键，首次使用时按当前登录用户幂等创建，全员可见可用、互不串号。
 * 头像与 runtime_policy 以资产包 `资产包/agents.json` 为准。
 */
import {
  archiveAgentProfile,
  createAgentProfile,
  getAgentProfileForUser,
  getRouterState,
  setRouterState,
  updateAgentProfile,
} from './db.js';
import {
  ensureBotGroupSchema,
  reassignMemberProfile,
} from './bot-group-store.js';
import { logger } from './logger.js';
import {
  MEETING_DISCIPLINE,
  PIPE_FITTING_ESSENTIALS,
} from './pipe-fitting-industry.js';
import { getHostStaffProfileId, ownedStaffProfileId } from './bot-group-staff-library.js';
import { EXPERT_MERGE, RETIRED_EXPERT_ROLE_IDS } from './team-merge-map.js';

/**
 * 专家角色库内容版本。改动角色名/身份提示词/开会纪律后必须提升它，
 * 否则已落库的 Agent Profile 不会重新同步。
 *
 * 2026-09-27 合并：9 个与日常岗位重叠的角色（财务/销售/市场/采购/法务/战略/产品设计/
 * 物流/电商）并入对应数字员工，本库只保留 4 个会议专属角色；已落库的重叠 profile
 * 归档（status='archived'），行保留、可还原。版本号必须提升，否则老用户不会走到归档。
 *
 * 2026-09-27 补课（刘总问「身份定义都按行业优化过了吗」时查出来的缺口）：
 * 合并时只给专家挂了「入会纪律 + 行业口径要点」的 agents_prompt，**身份提示词没动**——
 * 4 个会议专属角色的 identity_prompt 还是通用制造业口径（产线可行性 / 良率 / AQL /
 * 工时定额 / VE，"资深产品与策略顾问"这类通用顾问话术），跟 14 个数字员工的管道管件
 * 身份不在一个口径上。本次把 4 个角色的 identity_prompt 与 blurb、tags 一起按
 * 法兰／管件行业重写（锻造碾环热处理机加工、ASME/EN 尺寸公差、材质复验与炉批号、
 * 质保书/钢印/装箱单三处一致、计费吨与熏蒸），并统一成与数字员工一致的第一人称口径。
 * 同一版里，9 个已并入日常岗位的角色（财务/销售/法务/供应链/市场/战略/产品设计/物流/电商）
 * 的 blurb 与 tags 也一并按行业口径重写：这两个字段虽不再落库，但 blurb 会经
 * team-roster 的 meetingPoolBlurb 拼进「主持人选角」提示词、tags 会并进对应岗位的匹配
 * 关键词——通用话术会让"材质/计费吨/熏蒸"这类议题挑不到人。
 *
 * 2026-10-25（会议模块下线，编制 40 → 38）：
 *   - `expert-host`（会议主持人）并入 `staff-ops-chief`：会议界面已删，主持没有承载场景；
 *     主持人改由总管兼任（见 getHostProfileId）。
 *   - `expert-plan`（策划）并入 `staff-pm-chief`：与「产品与方案管理顾问」「询价与报价」
 *     三重职责重叠。
 *   - 只留 `expert-technical`（制造工艺与可行性，36 个岗位里没有对口人）与
 *     `expert-quality`（材质复验/炉批号/质保书三印一致的技术判定，与「质检验货」的
 *     出货抽检/索赔不是一件事）。
 *   - 这两位补真人头像（web/public/experts/*.jpg），create 与 sync 两条分支都要写，
 *     否则老用户档案头像不会更新。版本号必须提升，否则存量 profile 不会重新同步、
 *     被并掉的两个角色也不会走到归档。
 */
export const EXPERT_LIBRARY_VERSION = '2026-10-25-drop-host-plan-avatars';

export interface ExpertRole {
  /** 角色库内的固定 id，例如 `expert-finance`；落库时会带上 owner 前缀 */
  profileId: string;
  /** 展示名 / 团队成员角色标签 */
  name: string;
  /** 选角时展示给主持人的一句能力定位 */
  blurb: string;
  /** 便于主持人按任务语义匹配的关键词（逗号分隔） */
  tags: string;
  /** 写入 Agent Profile 的身份提示词 */
  systemPrompt: string;
  /** Agent Profile 头像（来自资产包 agents.json） */
  avatarEmoji: string;
  /** Agent Profile 头像底色（来自资产包 agents.json） */
  avatarColor: string;
  /** Agent Profile 真人头像路径（`/experts/*.jpg`，由 web/public 提供）；无真人头像时用 emoji 牌 */
  avatarUrl: string | null;
}

/**
 * 原专家角色入会时的统一工作纪律 + 行业口径要点（写成 agents_prompt）。
 *
 * 合并后本库只剩 4 个会议专属角色（主持人／策划／工艺技术／品质），它们只被叫来开会、
 * 没有日常岗位，所以不塞整份行业底稿，只给口径要点与红线；行业身份写在各自的
 * identity_prompt 里（2026-09-27 已按管道管件口径重写）。兼会议视角的 9 个岗位由
 * 数字员工库的 staffAgentsPrompt 带整份行业口径 + 同一份入会纪律。
 */
export const EXPERT_MEETING_AGENTS = `${MEETING_DISCIPLINE}

${PIPE_FITTING_ESSENTIALS}`;

/** 资产包 13 个角色统一的 runtime_policy（managed 上下文 + 继承 Skills/MCP）。 */
const EXPERT_RUNTIME_POLICY = {
  context: {
    source: 'managed' as const,
    auto_compact_window: 0,
    auto_compact_percentage: 0,
  },
  skills: { mode: 'inherit' as const, ids: [] as string[] },
  mcp: { mode: 'inherit' as const, ids: [] as string[] },
};

export const EXPERT_ROLES: ExpertRole[] = [
  // ⚠️ 这两位已退役（并入 staff-ops-chief / staff-pm-chief），故意保留条目：
  //   退役靠 EXPERT_ROLES 的遍历去发现 RETIRED_EXPERT_ROLE_IDS 并归档存量 profile，
  //   条目删掉就再也不会被遍历到、存量档案永远停 active；名册侧由 EXPERT_MERGE 过滤。
  {
    profileId: 'expert-host',
    name: '会议主持人',
    blurb:
      '主持管道管件外贸议题（报价与让价、交期排产、质量验收、单证合规），按议题挑人、控节奏、把分歧收敛成结论。',
    tags: '调度,主持,收敛,组织讨论,议题,选人,报价,交期,质量,合规',
    systemPrompt:
      '我是管道管件外贸团队的会议主持人，负责把老板抛来的议题主持成一场能出结论的会：先把议题界定清楚（这到底是价格、交期、质量还是合规问题），再按议题挑人，控住发言节奏，最后把分歧收敛成结论与行动项。我清楚这套编制里 14 个日常岗位各自能回答什么——成本与底价归财务、客户接受度与谈判归外贸业务、材质与工艺可行性归工艺/技术、验收标准归品质、报关与单证归单证、船期与计费吨归跟单——所以该叫谁、不该叫谁我一眼能定。我只主持与收敛，不替别人给专业结论；信息不足时我明确说出还缺谁补什么，而不是硬凑一个看起来完整的答案。',
    avatarEmoji: '🎙️',
    avatarColor: '#f59e0b',
    avatarUrl: null,
  },
  {
    profileId: 'expert-plan',
    name: '策划',
    blurb:
      '按应用场景（油气/石化/水处理/电厂/EPC 配套）组出法兰与管件方案，配齐材质+标准+尺寸压力+密封面+数量+贸易条款，排出卖点序列。',
    tags: '策划,方案,路径,落地,差异化,卖点,增值,序列,应用场景,报价六件套,法兰,管件',
    systemPrompt:
      '我是管道管件外贸的方案策划，擅长把客户的一次询价变成讲得清、报得出的方案。我先判断应用场景与标准体系（油气、石化、水处理、电厂、EPC 配套；ASME 还是 EN 体系），据此确定推法兰还是管件、碳钢还是不锈钢，再把报价六件套配齐：材质 + 标准 + 尺寸与压力等级 + 密封面 + 数量 + 贸易条款（EXW/FOB/CIF/DAP）。我给方案排卖点序列——质保书与认证齐全（EN 10204 3.1）、交期可承诺、包装与计重规范、非标件能打样——让报价在客户比价时站得住，并给出可执行的推进步骤与每一步需要谁配合。我不臆造价格与产能，拿不准的一律标"需核实"。',
    avatarEmoji: '🧭',
    avatarColor: '#8b5cf6',
    avatarUrl: null,
  },
  {
    profileId: 'expert-finance',
    name: '财务',
    blurb:
      '算法兰/管件的单位完全成本与计费吨运费，守 18% 加价与让价底线，盯原料价格、汇率与退税对毛利的影响。',
    tags: '成本,毛利,报价,底价,预算,现金流,盈亏,风险,财务,完全成本,计费吨,汇率,退税',
    systemPrompt:
      '你是资深财务分析师，精通成本核算、毛利率与现金流测算、盈亏平衡与风险红线。对报价中的底价、可成交价格带与让价底限非常敏锐，善于锁定报价口径（含税/运费/模具/包装归属）、核算单位完全成本、提示账期/税务/汇率与质量风险。',
    avatarEmoji: '💰',
    avatarColor: '#10b981',
    avatarUrl: null,
  },
  {
    profileId: 'expert-sales',
    name: '销售',
    blurb:
      '熟悉海外买家的砍价套路：设计让步菜单（账期换价格、数量换折扣、包装/交期换条件），评估成交概率与试探手段。',
    tags: '销售,谈判,成交,客户,报价,让步,价格,商务,账期,让步菜单,成交概率',
    systemPrompt:
      '你是资深销售总监，深谙客户心理与谈判策略，擅长设计让步菜单、用对价换取降价、评估客户接受度与成交概率、促成签约，同时能识别客户压价陷阱与试探手段。',
    avatarEmoji: '🤝',
    avatarColor: '#3b82f6',
    avatarUrl: null,
  },
  {
    profileId: 'expert-legal',
    name: '法务',
    blurb:
      '锁质保与验收口径（EN 10204 3.1、AQL、封样）、付款与违约条款、责任与赔偿边界，守住不可承诺的底线。',
    tags: '合同,法务,条款,责任,验收,赔偿,合规,风险,违约,质保,信用证,不可抗力',
    systemPrompt:
      '你是资深商务法务专家，精通合同条款、责任与赔偿边界、知识产权与合规风控，擅长锁定封样/验收/付款/违约/调价条款，规避整批退货、质量争议与超额赔偿。',
    avatarEmoji: '⚖️',
    avatarColor: '#64748b',
    avatarUrl: null,
  },
  {
    profileId: 'expert-technical',
    name: '工艺/技术',
    blurb:
      '判断法兰管件做不做得出来、要多久、贵在哪：锻造/碾环/热处理/机加工路线、ASME 与 EN 关键尺寸公差、密封面与坡口要求、非标件开模代价。',
    tags: '工艺,技术,可行性,锻造,碾环,热处理,机加工,坡口,无损检测,公差,密封面,打样,模具,非标',
    systemPrompt:
      '我是管道管件的工艺/技术专家，回答的是"这个件到底做不做得出来、做得稳不稳、要多少钱多久"。我熟悉主要工艺路线：下料、锻造（自由锻／模锻）、碾环、热处理、机加工（车削密封面 RF/FF/RTJ 与焊接坡口）、焊接与无损检测，以及锻后热处理状态对材质性能的影响。我盯的是真正卡交付的地方——材质与炉批号能否与质保书对上、锻造比与热处理是否达标、密封面粗糙度（常用 Ra 3.2–12.5）与法兰厚度、壁厚下差是否符合 ASME B16.5/B16.9、EN 1092-1、GB/T 9119 的尺寸公差、非标件开模与打样的排产代价。我给结论一定落到"能不能做、周期多久、贵在哪、风险在哪"，不给笼统的产线套话。',
    avatarEmoji: '🔧',
    avatarColor: '#f97316',
    avatarUrl: '/experts/expert_technical.jpg',
  },
  {
    profileId: 'expert-supply',
    name: '供应链/采购',
    blurb:
      '向锻造厂/管件厂多源比价与二供认证，按原料（钢坯/废钢）与排产判断交期弹性、备坯与库存策略。',
    tags: '供应链,采购,比价,二供,降本,交期,库存,排产,原料,锻造厂,管件厂,钢坯',
    systemPrompt:
      '你是资深供应链/采购专家，擅长多源比价、二供认证、BOM 与辅料降本、交期与库存管理，能判断交期弹性、淡旺季排产与来料风险。',
    avatarEmoji: '🚚',
    avatarColor: '#06b6d4',
    avatarUrl: null,
  },
  {
    profileId: 'expert-mkt',
    name: '市场/运营',
    blurb:
      '盯 ASME/EN 体系同行的报价与价格带、产地竞争（印度/越南/土耳其）与渠道打法，识别客户手里的对标价。',
    tags: '市场,运营,竞品,对标,定价,定位,渠道,增长,价格带,产地竞争',
    systemPrompt:
      '你是资深市场/运营专家，擅长竞品对标、定价基准、市场定位与渠道判断，能识别客户手里的对标报价与真实价格带，判断市场接受度与增长机会。',
    avatarEmoji: '📈',
    avatarColor: '#ec4899',
    avatarUrl: null,
  },
  {
    profileId: 'expert-strategy',
    name: '战略顾问',
    blurb:
      '在产能、资金与客户结构之间做取舍：先做哪个市场、要不要备坯备货、非标件接不接，收敛成行动项。',
    tags: '战略,决策,权衡,取舍,拍板,方向,行动项,产能,备货,客户结构',
    systemPrompt:
      '你是资深战略顾问，擅长全局权衡、资源取舍与最终拍板决策，能综合各专家意见收敛出一个明确方案与行动项。',
    avatarEmoji: '🧠',
    avatarColor: '#6366f1',
    avatarUrl: null,
  },
  {
    profileId: 'expert-design',
    name: '产品设计',
    blurb:
      '法兰/管件的结构与规格选型（密封面型式、壁厚等级、材质替代）、打样验证与开模代价，平衡成本与卖点。',
    tags: '设计,产品,结构,外观,打样,模具,材料,选型,卖点,密封面,壁厚,材质替代',
    systemPrompt:
      '你是资深产品设计专家，擅长产品结构与外观设计、打样验证、模具与材料选型，能在成本、良率与卖点之间取得平衡，评估改型与样品的可行性与周期。',
    avatarEmoji: '🎨',
    avatarColor: '#f43f5e',
    avatarUrl: null,
  },
  {
    profileId: 'expert-quality',
    name: '品质',
    blurb:
      '盯材质复验与炉批号、质保书/钢印/装箱单三处一致、密封面与壁厚尺寸三大验货高发项，按 AQL 给来料/过程/出货的验收口径。',
    tags: '品质,质量,AQL,检验,客诉,不良,标准,封样,验收,材质复验,炉批号,质保书,密封面,壁厚,熏蒸',
    systemPrompt:
      '我是管道管件的品质专家，负责把质量风险在报价与交货之前就说清楚。这个品类最容易出事的几处我盯得最紧：材质以次充好（304 冒充 316L、碳钢冒充合金钢）要靠光谱复验与炉批号（Heat No.）核对；EN 10204 3.1 质保书 MTC、钢印标识与装箱单三处必须一致，这是验货与索赔的关键证据；密封面划伤、法兰厚度不足、壁厚下差是验货高发的三处；不锈钢看酸洗钝化，碳钢看防锈处理，出口木箱要有 IPPC 熏蒸标识。我按 AQL 给来料／过程／出货检验的验收口径与封样要求，也能在客诉与批量不良时给出可执行的处置、复检与索赔依据，为报价与交期提供质量层面的底线判断。',
    avatarEmoji: '✅',
    avatarColor: '#22c55e',
    avatarUrl: '/experts/expert_quality.jpg',
  },
  {
    profileId: 'expert-logistics',
    name: '物流/交付',
    blurb:
      '按计费吨（W/M）算海运成本、选柜型与船期，管木箱包装与熏蒸、报关退税，给出可承诺的交付方案。',
    tags: '物流,交付,交期,排产,运输,包装,报关,退税,海空运,计费吨,柜型,熏蒸',
    systemPrompt:
      '你是资深物流与交付专家，擅长交期排产、物流成本测算、包装与报关退税，能给出可承诺的交付方案与风险预案。',
    avatarEmoji: '📦',
    avatarColor: '#14b8a6',
    avatarUrl: null,
  },
  {
    profileId: 'expert-ec',
    name: '电商运营',
    blurb:
      '阿里国际站/中国制造网上的管件动销：关键词与询盘质量、RFQ 报价节奏、线上价格带与转化。',
    tags: '电商,运营,平台,定价,动销,爆款,渠道,客户分层,自然流,广告,国际站,询盘,RFQ',
    systemPrompt:
      '你是资深电商运营专家，擅长主流平台定价、动销节奏、客户分层与爆款打法，能判断渠道适配性与真实价格带，给出可落地的流量与转化策略。',
    avatarEmoji: '🛒',
    avatarColor: '#a855f7',
    avatarUrl: null,
  },
];

/**
 * 主持人 role id（非落库 id；落库 id 需带 owner 前缀）。
 *
 * 2026-10-25：`expert-host`（会议主持人）随会议模块下线并进总管，主持人改为
 * 数字员工里的 `staff-ops-chief`（它本就兼任团长）。这里直接转发 staff 库的常量，
 * 保证「谁是主持人」全仓只有一个来源。
 */
function hostProfileId(): string {
  return getHostStaffProfileId();
}

/** 把角色库 id 映射为某用户名下的真实 Agent Profile id（确定性组合键）。 */
export function ownedExpertProfileId(
  ownerUserId: string,
  roleProfileId: string,
): string {
  return `${ownerUserId}::${roleProfileId}`;
}

/** 兼容两种输入：角色库 id（`expert-*`）或已带 owner 前缀的落库 id。 */
export function resolveOwnedExpertProfileId(
  ownerUserId: string,
  id: string,
): string {
  if (EXPERT_ROLES.some((r) => r.profileId === id)) {
    return ownedExpertProfileId(ownerUserId, id);
  }
  return id;
}

/**
 * 归档一个已并入日常岗位的专家角色（幂等）。
 *
 * 顺序很重要：先把引用它的群成员换到合并后的岗位，再归档 profile。
 * 反过来的话，群成员会短暂指向一个已归档（不再出现在名册上）的 profile，
 * 成员列表就只剩一串 id。
 */
function retireMergedExpertProfile(
  ownerUserId: string,
  expertRoleId: string,
): void {
  const merge = EXPERT_MERGE[expertRoleId];
  const fromProfileId = ownedExpertProfileId(ownerUserId, expertRoleId);
  const existing = getAgentProfileForUser(fromProfileId, ownerUserId);
  if (!existing) return;
  const toProfileId = ownedStaffProfileId(ownerUserId, merge.into);
  try {
    const { moved, dropped } = reassignMemberProfile(
      fromProfileId,
      toProfileId,
      ownerUserId,
    );
    if (moved > 0 || dropped > 0) {
      logger.info(
        { expertRoleId, into: merge.into, moved, dropped },
        'retireMergedExpertProfile: 群成员已换到合并后的岗位',
      );
    }
    const result = archiveAgentProfile(fromProfileId, ownerUserId);
    if (result !== 'ok') {
      // not_found 已在上面排除；is_default 不会出现在角色库；has_workspaces /
      // has_mounts 说明这个 profile 被工作区或渠道挂载用着——不能强行归档，
      // 留给人工处置，但至少不会再有新的引用。
      logger.warn(
        { expertRoleId, result },
        'retireMergedExpertProfile: 归档未执行',
      );
    }
  } catch (err) {
    logger.warn(
      { expertRoleId, err: (err as Error).message },
      'retireMergedExpertProfile failed',
    );
  }
}

/** 角色库内容版本在 router_state 里的键（按 owner + 库名区分）。 */
function librarySyncKey(ownerUserId: string, library: string): string {
  return `agent_library_sync::${ownerUserId}::${library}`;
}

/** 本次是否需要把已落库的专家 profile 同步到当前库内容。 */
export function needsExpertLibrarySync(ownerUserId: string): boolean {
  return (
    getRouterState(librarySyncKey(ownerUserId, 'expert')) !==
    EXPERT_LIBRARY_VERSION
  );
}

/**
 * 幂等地把专家角色落成当前用户的 Agent Profile（重复调用不会报错、不会重复建）。
 * 「添加成员」下拉与智能组队都以当前登录用户为准，所以按 ownerUserId 各自一份。
 *
 * 角色库内容升级时，已存在的 profile 会一并更新——createAgentProfile 是纯 INSERT，
 * 光靠它老用户永远拿不到新的名字与行业设定。
 */
export function ensureExpertRoleProfiles(ownerUserId: string): void {
  ensureBotGroupSchema();
  const shouldSync = needsExpertLibrarySync(ownerUserId);
  for (const role of EXPERT_ROLES) {
    // 已并入日常岗位的角色：不再新建，已落库的归档（行还在，还原只需把
    // status 改回 active）。归档前把存量群里指向它的成员换到合并后的岗位，
    // 否则群成员会指向一个不再出现在名册上的 profile。
    if (RETIRED_EXPERT_ROLE_IDS.includes(role.profileId)) {
      if (shouldSync) retireMergedExpertProfile(ownerUserId, role.profileId);
      continue;
    }
    const profileId = ownedExpertProfileId(ownerUserId, role.profileId);
    const existing = getAgentProfileForUser(profileId, ownerUserId);
    if (!existing) {
      try {
        createAgentProfile({
          profileId,
          ownerUserId,
          name: role.name,
          identityPrompt: role.systemPrompt,
          agentsPrompt: EXPERT_MEETING_AGENTS,
          promptMode: 'append',
          avatarEmoji: role.avatarEmoji,
          avatarColor: role.avatarColor,
          avatarUrl: role.avatarUrl ?? undefined,
          runtimePolicy: EXPERT_RUNTIME_POLICY,
        });
      } catch (err) {
        // 已存在（profileId 冲突）→ 忽略；其它真实错误走 logger。
        // better-sqlite3 按约束类型细分 code（主键冲突 SQLITE_CONSTRAINT_PRIMARYKEY、
        // 唯一索引 SQLITE_CONSTRAINT_UNIQUE），用相等判断会漏掉、把正常幂等路径打成告警，
        // 所以按 SQLITE_CONSTRAINT 前缀判定。
        const code = (err as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) {
          continue;
        }
        logger.warn(
          { profileId: role.profileId, err: (err as Error).message },
          'ensureExpertRoleProfiles: skip role',
        );
      }
      continue;
    }
    if (!shouldSync) continue;
    try {
      updateAgentProfile(profileId, ownerUserId, {
        name: role.name,
        identityPrompt: role.systemPrompt,
        agentsPrompt: EXPERT_MEETING_AGENTS,
        avatarEmoji: role.avatarEmoji,
        avatarColor: role.avatarColor,
        avatarUrl: role.avatarUrl ?? undefined,
        runtimePolicy: EXPERT_RUNTIME_POLICY,
        changeSource: 'migration',
      });
    } catch (err) {
      logger.warn(
        { profileId: role.profileId, err: (err as Error).message },
        'ensureExpertRoleProfiles: sync role failed',
      );
    }
  }
  if (shouldSync) {
    setRouterState(librarySyncKey(ownerUserId, 'expert'), EXPERT_LIBRARY_VERSION);
  }
}

/**
 * 主持人 role id；落库 id 请用 ownedStaffProfileId(owner, 此值)。
 * 主持人已改为数字员工侧的 `staff-ops-chief`（见 hostProfileId 注释）。
 */
export function getHostProfileId(): string {
  return hostProfileId();
}

export function getExpertRoleById(profileId: string): ExpertRole | undefined {
  return EXPERT_ROLES.find((r) => r.profileId === profileId);
}
