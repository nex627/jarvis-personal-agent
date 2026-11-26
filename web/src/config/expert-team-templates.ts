// 预设专家团模板（T33）
//
// 定位：**模板 ≠ 已存在的团队**。它是一套「角色搭配 + 业务场景说明」的起点：
// 点「用这个班底建团」→ 调真实接口建一个属于你的专家团（成员按 roles 落库）→ 进入该团。
// 所以卡片上不写「N 位专家」（会被误读成团队已存在），只写「预设 N 个角色」+ 角色名。
//
// 约束：
//   - roles 只能取真实名册里的 role_id（staff-* / expert-*），由
//     EXPERT_TEAM_TEMPLATE_ROLE_IDS 白名单约束（与 GET /api/bot-groups/team-directory 一致）；
//   - 每团至少 1 个主持类角色（staff-ops-chief，即总管/团长），否则建团后没有主持人；
//   - intro 必须「具体到能判断要不要用」：解决什么问题 / 何时该用 / 产出什么，禁止空话。

/** 主持类角色（建团时用作 host）。会议主持人已并入总管，这里只剩它一个。 */
export const TEMPLATE_HOST_ROLE_IDS = ['staff-ops-chief'] as const;

/**
 * 真实名册 role_id 白名单（36 位业务数字员工 + 2 位专家角色）。
 * 与后端 `GET /api/bot-groups/team-directory` 的 role_id 保持一致；
 * 后端扩编制时这里要同步，`expert-team-templates.test.ts` 会拿它做断言。
 */
export const EXPERT_TEAM_TEMPLATE_ROLE_IDS: readonly string[] = [
  // ── 业务数字员工（staff-*）──
  'staff-ops-chief',
  'staff-customer-dev',
  'staff-market-intel',
  'staff-biz-communication',
  'staff-inquiry-quote',
  'staff-order-fulfillment',
  'staff-operations',
  'staff-finance',
  'staff-data-analyst',
  'staff-compliance',
  'staff-aftersales',
  'staff-pm-chief',
  'staff-ppt-design',
  'staff-dev',
  'staff-website',
  'staff-linkedin',
  'staff-google-ads',
  'staff-b2b-platform',
  'staff-tradeshow',
  'staff-reactivation',
  'staff-logistics',
  'staff-customs-rebate',
  'staff-inspection',
  'staff-sourcing',
  'staff-fx-risk',
  'staff-credit-ins',
  'staff-tax-planning',
  'staff-ar-manager',
  'staff-cust-training',
  'staff-complaint',
  'staff-loyalty',
  'staff-video-director',
  'staff-localization',
  'staff-certification',
  'staff-ai-coach',
  'staff-coach',
  // ── 专家角色（expert-*）──
  'expert-technical',
  'expert-quality',
] as const;

/** 模板分类（卡片上方的筛选标签；与业务线对齐，不做无意义的多级分类） */
export type TemplateCategory =
  | '获客增长'
  | '订单履约'
  | '经营决策'
  | '市场开拓'
  | '内容品牌'
  | '风险合规';

export const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  '获客增长',
  '订单履约',
  '经营决策',
  '市场开拓',
  '内容品牌',
  '风险合规',
] as const;

export interface ExpertTeamTemplate {
  /** 稳定标识（前端 key / 埋点） */
  key: string;
  /** 团名（建团时的默认队名） */
  name: string;
  /** 卡片左上角的图标（emoji，无需额外资源） */
  icon: string;
  /** 分类（筛选用） */
  category: TemplateCategory;
  /** 一句话定位（卡片标题下方） */
  tagline: string;
  /** 业务场景介绍：解决什么问题、什么时候该用、产出什么（可判断要不要用） */
  intro: string;
  /** 这个班底能给你什么（3 条，卡片上直接展开，不用点开） */
  highlights: string[];
  /** 建团后第一轮能拿到的交付物 */
  deliverable: string;
  /** 角色搭配（真实 role_id，3-5 个，含 1 个主持类角色） */
  roles: string[];
  /** 典型议题示例（帮用户判断何时点） */
  scenarioExample: string;
}

export const EXPERT_TEAM_TEMPLATES: ExpertTeamTemplate[] = [
  {
    key: 'lead-gen',
    name: '获客突击团',
    icon: '🎯',
    category: '获客增长',
    tagline: '从线索到首单的完整获客链路',
    intro:
      '适合刚进入一个新市场、手上没有稳定询盘的时候用。四类角色分工是：客户画像与名单挖掘、领英内容与好友开发、Google 关键词投放、B2B 平台 RFQ 承接。它不是给你一堆「多平台运营」的空话，而是先把「谁值得开发」定义清楚，再决定预算往哪个渠道压。',
    highlights: [
      '客户画像与目标名单：先定「谁值得开发」，再谈话术',
      'LinkedIn、Google、B2B 平台三路并行，不押注单一渠道',
      '首轮开发信与跟进节奏给到可直接发出的版本',
    ],
    deliverable: '本周可执行的获客动作清单 + 首轮开发信 + 投放关键词表',
    roles: ['staff-ops-chief', 'staff-customer-dev', 'staff-linkedin', 'staff-google-ads', 'staff-b2b-platform'],
    scenarioExample: '「下个月要把沙特市场的询盘量做到 20 条，钱和人怎么配？」',
  },
  {
    key: 'order-fulfilment',
    name: '订单履约团',
    icon: '🚢',
    category: '订单履约',
    tagline: '订舱到报关的交付风险排查',
    intro:
      '适合订单已签、交付期临近，需要有人盯节点的时候用。跟单负责里程碑与交期承诺、物流比价选船期、报关退税核单证、质检盯验货。它不替你拍胸脯保证「没问题」，而是把每个节点最晚什么时候必须动、卡住找谁，一条条摆出来。',
    highlights: [
      '交付里程碑倒排：哪一天必须做哪件事，超期即预警',
      '单证、舱位、验货三条线并行排查，不串行等待',
      '风险按「会不会误船期」分级，先处理致命的',
    ],
    deliverable: '本周交付风险清单：卡在哪个节点、谁去推、最晚什么时候动',
    roles: ['staff-ops-chief', 'staff-order-fulfillment', 'staff-logistics', 'staff-customs-rebate', 'staff-inspection'],
    scenarioExample: '「SO-2610-0002 月底要出货，帮我查还有哪些坑没填。」',
  },
  {
    key: 'business-review',
    name: '经营决策团',
    icon: '📊',
    category: '经营决策',
    tagline: '利润、现金流与经营节奏的判断',
    intro:
      '适合月度/季度复盘，或者某个大单要不要接、要不要垫资的时候用。财务算毛利与现金占用、数据分析统一口径、汇率风控给锁汇建议、总管收敛成决策选项。它不给你一个「建议接」的结论就完事，而是把三个方案各自的代价算给你看。',
    highlights: [
      '毛利、现金占用、汇率敞口一次算清，不只看毛利额',
      '同一组数据只用一个口径，避免「各说各话」',
      '直接给可选方案与代价，而不是给一句建议',
    ],
    deliverable: '三个可选方案 + 各自的现金流代价与风险点',
    roles: ['staff-ops-chief', 'staff-finance', 'staff-data-analyst', 'staff-fx-risk'],
    scenarioExample: '「这个客户要 60 天账期、月采购 3 柜，接不接？现金流顶得住吗？」',
  },
  {
    key: 'full-health-check',
    name: '全面体检团',
    icon: '🩺',
    category: '经营决策',
    tagline: '把公司外贸链路整体过一遍',
    intro:
      '适合老板说「我想知道我们现在到底哪儿漏钱」的时候用。五个角色分别看获客成本、订单履约损耗、资金与税务、合规单证、客户留存，各出一页体检结论，最后由总管汇总成「先改哪三件」。重点是排优先级，不是把所有问题列成一张吓人的清单。',
    highlights: [
      '获客、交付、资金、合规、留存五条线各出体检结论',
      '每条结论都带「漏在哪、大概漏多少」的量化口径',
      '最后只留三件最该先改的，其余进待办池',
    ],
    deliverable: '五页体检结论 + 优先级排序的「先改这三件」',
    roles: ['staff-ops-chief', 'staff-market-intel', 'staff-order-fulfillment', 'staff-finance', 'staff-compliance'],
    scenarioExample: '「半年没做复盘了，帮我把获客、交付、资金三条线各挑 3 个问题出来。」',
  },
  {
    key: 'new-market',
    name: '新市场开拓团',
    icon: '🧭',
    category: '市场开拓',
    tagline: '进入一个陌生国家前的功课',
    intro:
      '适合决定「要不要做某个国家」的阶段用。市场情报看需求与竞品价格带、独立站与本地化做落地承接、认证顾问看准入要求、信保看收款风险。它先回答「这个国家的钱好不好收」，再谈市场有多大——顺序反了，容易做成一堆收不回的订单。',
    highlights: [
      '先看收款与准入，再看市场大小，顺序不能反',
      '竞品价格带与标准体系（ASME / EN）一次摸清',
      '给出「第一步做什么」而不是一份市场报告',
    ],
    deliverable: '这个市场值不值得进的结论 + 准入门槛清单 + 第一步动作',
    roles: ['staff-ops-chief', 'staff-market-intel', 'staff-website', 'staff-localization', 'staff-certification'],
    scenarioExample: '「巴西客户问得多，我们要不要正式做巴西市场？」',
  },
  {
    key: 'key-account',
    name: '大客户攻坚团',
    icon: '🤝',
    category: '获客增长',
    tagline: '重要客户从接触到落单的打法',
    intro:
      '适合已经在谈一个体量明显的客户、但推进卡住的时候用。客户开发做决策链与关键人分析、商务沟通拟谈判与让步菜单、报价核底价与阶梯、法务合规看合同条款。核心是把「还能让多少」提前算清楚，避免在谈判桌上被逼到墙角才临时找底线。',
    highlights: [
      '决策链与关键人画像：先搞清谁能否决这一单',
      '让步菜单：账期换价格、数量换折扣，逐档标好代价',
      '合同条款风险提前标红，别等签字前才发现',
    ],
    deliverable: '这一单的攻防要点 + 可让步边界与对应代价',
    roles: ['staff-ops-chief', 'staff-customer-dev', 'staff-biz-communication', 'staff-inquiry-quote', 'staff-compliance'],
    scenarioExample: '「Mueller 那边卡在价格，采购说比越南贵 8%，怎么谈？」',
  },
  {
    key: 'post-show',
    name: '展后作战团',
    icon: '🎪',
    category: '市场开拓',
    tagline: '展会名片变成询盘与订单',
    intro:
      '适合展会刚结束、手上一堆名片和微信还没跟进的时候用。展会营销做线索分级（A/B/C）、商务沟通写首轮跟进信、报价给快速报价口径、老客户激活补一轮存量触达。名片放三天就凉一半，这个团的节奏是按小时排的。',
    highlights: [
      '线索 A/B/C 分级，先跟谁后跟谁一目了然',
      '每类客户配一封可直接发的首轮跟进信',
      '报价口径先定好，客户一回就报得出去',
    ],
    deliverable: '72 小时内跟进顺序表 + 每类客户的首封信 + 快速报价口径',
    roles: ['staff-ops-chief', 'staff-tradeshow', 'staff-biz-communication', 'staff-inquiry-quote', 'staff-reactivation'],
    scenarioExample: '「广交会收了 180 张名片，先跟谁、怎么跟？」',
  },
  {
    key: 'website-growth',
    name: '独立站增长团',
    icon: '🌐',
    category: '获客增长',
    tagline: '独立站从没人来到有询盘',
    intro:
      '适合独立站上线一段时间但几乎没有自然询盘的时候用。建站顾问做信息架构与 SEO 体检、Google 投放买精准词、内容与视频补素材、数据分析看转化漏斗。先判断是「没人来」还是「来了不下单」，这两种病的药完全不同。',
    highlights: [
      '先分清是流量问题还是转化问题，再决定花钱方向',
      'SEO、投放、内容三条线各自的预期效果摆明',
      '本月只改 5 个页面，不做大而全的改版',
    ],
    deliverable: '三个月增长排期 + 本月先改的 5 个页面清单',
    roles: ['staff-ops-chief', 'staff-website', 'staff-google-ads', 'staff-video-director', 'staff-data-analyst'],
    scenarioExample: '「独立站上线 5 个月，一个月只有 3 条询盘，问题出在哪？」',
  },
  {
    key: 'cost-reduction',
    name: '降本增效团',
    icon: '💰',
    category: '经营决策',
    tagline: '采购、物流、退税三处抠成本',
    intro:
      '适合毛利被侵蚀、需要系统性降本的时候用。采购比价找二供、物流比价压运费、税务筹划看退税与架构、数据分析拆成本结构。它按「能省多少钱」排序，而不是按「好不好做」排序——先捡钱，再啃硬骨头。',
    highlights: [
      '采购、物流、退税三条线分别算出可省金额',
      '每项降本标注落地难度与需要的配合方',
      '二供引入的认证成本也算进去，不给虚数',
    ],
    deliverable: '按金额排序的降本清单 + 每项落地难度与责任人',
    roles: ['staff-ops-chief', 'staff-sourcing', 'staff-logistics', 'staff-tax-planning', 'staff-data-analyst'],
    scenarioExample: '「今年毛利率掉了 4 个点，钱主要漏在哪几处？」',
  },
  {
    key: 'risk-audit',
    name: '风险排查团',
    icon: '🛡️',
    category: '风险合规',
    tagline: '应收账款、汇率与合规红线',
    intro:
      '适合账期客户变多、或者要接一笔大额新单之前用。应收管理看逾期与账龄、信保做限额与投保、汇率给避险方案、单证核合同与监管要求。它的输出不是「有风险」三个字，而是「到什么程度要停止发货」。',
    highlights: [
      '账龄与逾期分级，明确每条线什么时候停发货',
      '信保限额与投保方案，覆盖哪些、不覆盖哪些',
      '汇率敞口给具体的锁汇比例与工具选择',
    ],
    deliverable: '风险等级 + 需要立刻处理的 3 件事 + 停发货红线',
    roles: ['staff-ops-chief', 'staff-ar-manager', 'staff-credit-ins', 'staff-fx-risk', 'staff-compliance'],
    scenarioExample: '「有个客户欠了 4 个月，还在要新单，风险怎么控？」',
  },
  {
    key: 'brand-global',
    name: '品牌出海团',
    icon: '✨',
    category: '内容品牌',
    tagline: '海外品牌表达与内容资产',
    intro:
      '适合从「接单代工」转向「有品牌」的阶段用。品牌内容做视觉与话术统一、视频做产品与工厂素材、本地化做语言与文化适配、独立站做品牌页与内容栏目。核心是把「我们是工厂，不是贸易商」这句话，变成客户看得见的证据。',
    highlights: [
      '一套对外话术与视觉规范，全渠道口径统一',
      '产品与工厂素材清单，先把「像工厂」的证据补齐',
      '语言与文化本地化，避免直译出的尴尬表达',
    ],
    deliverable: '品牌表达规范 + 三个月内容排期 + 素材拍摄清单',
    roles: ['staff-ops-chief', 'staff-ppt-design', 'staff-video-director', 'staff-localization', 'staff-website'],
    scenarioExample: '「客户总说我们像贸易商不像工厂，对外表达怎么改？」',
  },
  {
    key: 'annual-plan',
    name: '年度经营团',
    icon: '📅',
    category: '经营决策',
    tagline: '把明年目标拆成能执行的季度动作',
    intro:
      '适合年底定目标、或者年初要落预算的时候用。数据分析给历史基线、市场情报给外部机会、财务给资源上限、方案顾问拆季度里程碑。它先问「凭什么是这个数」，再谈怎么拆——目标定错，拆得再细也是白拆。',
    highlights: [
      '历史基线与外部机会先对齐，目标不拍脑袋',
      '季度里程碑配资源上限：每个季度投多少人、多少钱',
      '每季度末的可验证指标写清楚，避免年底才发现偏了',
    ],
    deliverable: '年度目标 → 季度动作 → 每季度的人与钱配置',
    roles: ['staff-ops-chief', 'staff-data-analyst', 'staff-market-intel', 'staff-finance', 'staff-pm-chief'],
    scenarioExample: '「明年想做 3000 万，团队就现在这些人，怎么拆？」',
  },
];

/** 模板 key 集合（测试与埋点用） */
export function templateKeys(): string[] {
  return EXPERT_TEAM_TEMPLATES.map((t) => t.key);
}

/** 找一个模板的主持类角色（现只有 staff-ops-chief；兼容老模板里的多个候选） */
export function templateHostRole(template: ExpertTeamTemplate): string | null {
  const hosts = template.roles.filter((r) =>
    (TEMPLATE_HOST_ROLE_IDS as readonly string[]).includes(r),
  );
  if (hosts.length === 0) return null;
  return hosts.includes('staff-ops-chief') ? 'staff-ops-chief' : hosts[0];
}

/**
 * 卡面封面人物（用户口径 2026-10-25：把班子里的「第二个人」放到封面上）。
 *
 * 为什么不是第一位：第一位固定是小秘书（调度总管，staff-ops-chief），头像偏"管理层"，而第二位
 * 通常是这套班底真正对外干活的角色（客户开发 / 跟单 / 采购…），做封面更像
 * "这支班子在替谁办事"。业务上也没有副作用——封面只影响展示与召唤对象。
 * 只有一位角色时退回首位。
 */
export function templateCoverRole(template: ExpertTeamTemplate): string {
  return template.roles[1] ?? template.roles[0] ?? '';
}
