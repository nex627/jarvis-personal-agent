/**
 * 数字员工详情页内容（用户可见文案的机器可读版本）。
 *
 * 权威来源：`docs/191-各智能体详情页内容全量清单-20261126.md`（逐角色文案）
 *           + `docs/190`（页面契约：四段卡模板、状态聚合、文案红线）。
 *
 * 口径（沿用 190/191，不自行放宽）：
 * - 每角色 1–3 张卡，按「已可用 → 补充中 → 暂缓」排序；无场景角色给 []，页面走兜底说明。
 * - 卡内文案是**给人看的**：不出现能力编号、脚本名、表名、菜单号。
 *   实现名（`purchase-split` 等）只放在 `internal.tools`，折叠区渲染。
 * - 工具必须落到**具体名字**：知识库写真实库中文名；不存在的库标「补充中 / 未建」，不硬塞。
 * - 状态只用三档：ready=已可用 / partial=补充中 / hold=暂缓（含「只做材料准备，交付靠外部」）。
 * - 本表不删、不并任何角色（去留按 docs/184 冻结中）。
 */

export type DetailStatus = 'ready' | 'partial' | 'hold';

export interface DetailTool {
  /** 用户看到的名字，如「ERP 采购页 · 询价比价」「客户案例库」 */
  display: string;
  /** 工具类型：知识库 / Odoo / 业务模块 */
  kind: 'kb' | 'odoo' | 'module';
  status: DetailStatus;
  /** 排障用的实现名，只在折叠区渲染（可能过时） */
  techRef?: string;
}

export interface DetailCard {
  /** 中文场景名（唯一稳定锚点，不用能力编号） */
  label: string;
  status: DetailStatus;
  /** 你给它 */
  give: string;
  /** 它还你 */
  back: string;
  tools: DetailTool[];
}

export interface StaffDetail {
  /** 覆盖名册 blurb 的一句话定位（仅个别角色需要，见 docs/191 §2.1 第 03 页） */
  tagline?: string;
  cards: DetailCard[];
  /** 折叠区：实现名 / 配置入口（排障用，可能过时） */
  internal?: { tools: string; config: string };
  /** 岗位专属边界，叠加在通用 4 条之上（不替换） */
  extraBoundaries?: string[];
}

/** 通用边界：两栏右栏固定使用，所有角色一致（docs/191 §1.2）。 */
export const STAFF_BOUNDARY_YES = [
  '结论后面跟上理由和依据，说明出处',
  '外发、改价、写入业务库，先出待人审清单',
];
export const STAFF_BOUNDARY_NO = [
  '不替你拍板、不自动下单',
  '缺数据就标「待确认」，不猜不补',
];

const KB = (display: string, status: DetailStatus = 'partial', techRef?: string): DetailTool => ({
  display,
  kind: 'kb',
  status,
  techRef,
});
const ERP = (display: string, status: DetailStatus = 'ready', techRef?: string): DetailTool => ({
  display,
  kind: 'odoo',
  status,
  techRef,
});
const MOD = (display: string, status: DetailStatus = 'ready', techRef?: string): DetailTool => ({
  display,
  kind: 'module',
  status,
  techRef,
});
/** 「用不到系统工具 / 通道未打通」时的如实占位（不是编一个工具出来） */
const NONE = (why: string): DetailTool => ({
  display: `—（${why}）`,
  kind: 'module',
  status: 'hold',
});

export const STAFF_DETAILS: Record<string, StaffDetail> = {
  // ── 市场与获客 ───────────────────────────────────────────────
  'staff-linkedin': {
    cards: [
      {
        label: '领英好友开发与线索供给',
        status: 'partial',
        give: '目标国家 + 产品 + 想找的客户类型（如「德国管件进口商」）',
        back: '一批按采购信号强弱排序的潜在客户名单 + 开场话术草稿（草稿，不代发）',
        tools: [ERP('CRM 客户档案页', 'ready', 'crm.lead'), MOD('领英账号授权', 'partial', '领英平台接口（未接）')],
      },
      {
        label: '社媒内容与代运营',
        status: 'hold',
        give: '产品卖点 + 目标市场 + 想发的平台',
        back: '内容日历与文案草稿；发布与账号运营不在范围内',
        tools: [NONE('发布通道未打通，代运营靠 MCN 与账号授权')],
      },
    ],
    internal: { tools: 'crm.lead / 单条客户写入接口 / 领英平台接口（未接）', config: '渠道授权（未配）' },
    extraBoundaries: ['不接管客户账号、不代发私信'],
  },

  'staff-google-ads': {
    cards: [],
    internal: { tools: '无工具接入', config: '无' },
    extraBoundaries: ['不承诺投放 ROI、不代操账户'],
  },

  'staff-b2b-platform': {
    tagline: '阿里国际站等平台店铺装修、关键词覆盖、平台询价与 P4P 出价策略。',
    cards: [
      {
        label: '平台询价与线索筛选',
        status: 'partial',
        give: '平台 + 产品类目 + 想筛的询盘条件',
        back: '值得跟的平台询价单清单 + 报价思路；平台原始数据仍需你导出',
        tools: [ERP('CRM 客户档案页', 'ready', 'crm.lead'), MOD('阿里国际站数据', 'partial', '平台数据导出（未接）')],
      },
    ],
    internal: { tools: '平台数据导出（未接）/ crm.lead', config: '平台账号授权（未配）' },
    extraBoundaries: ['平台规则类结论标注「以平台最新规则为准」，不背书'],
  },

  'staff-tradeshow': {
    cards: [
      {
        label: '展会邀约与展后线索分级',
        status: 'partial',
        give: '展会名称/时间 + 目标客户画像 + 展品清单',
        back: '邀约计划、展中话术、展后线索分级表（模板待补，先给框架）',
        tools: [NONE('不走系统工具；模板待补')],
      },
    ],
    internal: { tools: '无（纯对话产出）', config: '无' },
    extraBoundaries: ['不代报名、不代收名片、不承诺展位效果'],
  },

  'staff-video-director': {
    cards: [
      {
        label: '短视频脚本与拍摄清单',
        status: 'partial',
        give: '产品 + 工厂场景 + 目标平台与受众',
        back: '选题方向、分镜脚本、拍摄清单、剪辑要点',
        tools: [NONE('脚本可出，图像视频生成未绑')],
      },
      {
        label: '社媒内容与代运营',
        status: 'hold',
        give: '账号定位 + 内容目标',
        back: '内容规划与文案；发布、投流、账号运营不在范围内',
        tools: [NONE('社媒内容已冻结，代运营靠 MCN')],
      },
    ],
    internal: { tools: '图像/视频生成（未绑）/ 平台发布接口（未接）', config: '素材与发布授权（未配）' },
    extraBoundaries: ['不接管账号、不承诺播放量与询盘量'],
  },

  'staff-customer-dev': {
    cards: [
      {
        label: '线索清洗与客户建档',
        status: 'partial',
        give: '一批公司名/网址，或一个目标市场描述',
        back: '清洗后的客户清单 + 背调要点 + 建档建议；单条可入库，批量导入还没开',
        tools: [
          ERP('CRM 客户档案页', 'ready', 'crm.lead / 单条客户写入接口'),
          MOD('批量写入', 'partial', '批量导入端点（待补）'),
          KB('客户案例库', 'partial', 'cases（1 篇）'),
        ],
      },
      {
        label: '客户档案与跟进提醒',
        status: 'partial',
        give: '客户名或订单号',
        back: '客户 360 视图、联系人关系、该跟的下一个动作；自动建提醒还没开',
        tools: [
          ERP('CRM 客户档案页', 'ready', 'crm.lead / follow-ups 增删改查'),
          ERP('待办中心', 'ready', 'todos'),
          MOD('自动提醒规则', 'partial', '自动建 follow-up（未实现）'),
        ],
      },
    ],
    internal: { tools: 'crm.lead / 单条客户写入接口 / follow-ups 增删改查；批量端点为待补', config: 'CRM 设置' },
    extraBoundaries: ['背调结论标出处，联系人不确定就写「待核实」'],
  },

  'staff-market-intel': {
    cards: [
      {
        label: '海外市场与竞品调研',
        status: 'partial',
        give: '目标国家 + 产品 + 想搞清楚的问题（价格带/竞品/准入）',
        back: '结构化调研稿，逐条带出处；没有实时联网，不承诺当场抓取',
        tools: [KB('管理文库', 'ready', 'huawei（15 篇）'), KB('市场资料包', 'partial', '未建')],
      },
    ],
    internal: { tools: '无（纯对话 + 引用）；无联网检索工具', config: '无' },
    extraBoundaries: ['不承诺数据实时性，报价类结论必须标注采集时间'],
  },

  'staff-ppt-design': {
    cards: [
      {
        label: '营销内容与产品素材',
        status: 'partial',
        give: '产品参数 + 目标客户 + 用途（画册/单页/展会/社媒）',
        back: '卖点提炼、文案结构、页面框架；出图与 PPT 导出还没齐',
        tools: [NONE('图像生成未绑，PPTX 导出未齐')],
      },
      {
        label: '社媒内容素材',
        status: 'hold',
        give: '内容主题 + 平台',
        back: '内容日历与文案草稿',
        tools: [NONE('社媒内容已冻结')],
      },
    ],
    internal: { tools: '图像生成（未绑）/ PPTX 导出（未齐）', config: '素材库（未建）' },
    extraBoundaries: ['不编造资质、认证、客户名与业绩数字'],
  },

  'staff-website': {
    cards: [
      {
        label: '独立站内容与结构',
        status: 'hold',
        give: '产品线 + 目标市场 + 现有站点情况',
        back: '信息架构建议、页面内容框架；不承诺排名与流量',
        tools: [NONE('独立站增长方向已冻结')],
      },
    ],
    internal: { tools: '无', config: '无（独立站增长冻结中，只保留咨询）' },
    extraBoundaries: ['不承诺 SEO 排名、流量或询盘量'],
  },

  // ── 销售 ────────────────────────────────────────────────────
  'staff-reactivation': {
    cards: [],
    internal: { tools: '无工具接入；客户分层数据可从 CRM 取，但未绑定', config: '无' },
  },

  'staff-cust-training': {
    cards: [
      {
        label: '客户培训课件与 FAQ',
        status: 'hold',
        give: '产品型号 + 客户使用场景 + 常见问题',
        back: '培训课件框架、FAQ 清单、操作视频脚本；上门培训与调研不在范围内',
        tools: [KB('产品使用指南库', 'partial', 'guide（1 篇）'), MOD('学院', 'ready', '学院课件')],
      },
    ],
    internal: { tools: '学院课件 / 知识库检索', config: '学院' },
    extraBoundaries: ['不派讲师、不替代现场服务与资质'],
  },

  'staff-biz-communication': {
    cards: [
      {
        label: '多语种询盘回复',
        status: 'partial',
        give: '客户来信原文 + 产品 + 你想达成的目标（探需求/推进/让价）',
        back: '目标语种回复草稿 + 客户真实意图判断；邮件发出要你自己点',
        tools: [
          ERP('订单中心询盘页', 'ready', '询盘路由'),
          KB('销售话术库', 'partial', 'sales_script（1 篇）'),
          MOD('邮箱授权', 'partial', '邮箱 SMTP（未授权）'),
        ],
      },
      {
        label: '客户跟进与档案',
        status: 'partial',
        give: '客户名 + 上一轮沟通内容',
        back: '下一封跟进邮件草稿 + 该记的跟进节点',
        tools: [ERP('CRM 客户档案页', 'ready', 'crm.lead'), ERP('待办中心', 'ready', 'todos')],
      },
    ],
    internal: { tools: 'Odoo 询盘/CRM 接口 / 邮箱 SMTP（未授权）', config: '邮箱授权' },
    extraBoundaries: ['不代发邮件；价格让步必须回到报价页由人确认'],
  },

  'staff-inquiry-quote': {
    cards: [
      {
        label: '报价初稿',
        status: 'ready',
        give: '询盘原文或规格（材质、口径、压力、数量、贸易术语）',
        back: '成本拆解与报价初稿，写进 ERP 报价单等你确认；划线价与最终成交价由你定',
        tools: [
          ERP('订单中心报价页 · 生成报价初稿', 'ready', 'RPC 报价草稿 + AI 动作桥'),
          ERP('产品库 · 2936 个产品', 'ready', 'product.template'),
        ],
      },
      {
        label: '产品选型与规格问答',
        status: 'partial',
        give: '工况与连接标准',
        back: '可选型号、规格差异、要跟客户确认的空缺项；选型规则还没成文',
        tools: [ERP('产品库 · 2936 个产品', 'ready', 'product.template'), ERP('方案库 · 智能匹配', 'partial', '方案库匹配骨架')],
      },
      {
        label: '多语种询盘回复',
        status: 'partial',
        give: '客户来信 + 报价结果',
        back: '对应语种的报价函草稿；话术库内容还薄',
        tools: [KB('销售话术库', 'partial', 'sales_script（1 篇）'), MOD('邮箱授权', 'partial', '邮箱 SMTP（未授权）')],
      },
    ],
    internal: { tools: 'Odoo 报价草稿 / AI 动作桥 / 产品主数据', config: 'ERP 报价设置' },
    extraBoundaries: ['报价只是初稿，不自动发客户；毛利低于阈值必须提示'],
  },

  // ── 供应链采购 ──────────────────────────────────────────────
  'staff-sourcing': {
    cards: [
      {
        label: '采购询价与并排比价',
        status: 'ready',
        give: '要采购的物料 + 数量 + 交期要求',
        back: '拆好的询价单、几家供应商的并排比价、为什么推荐这家的理由',
        tools: [ERP('ERP 采购页 · 询价比价', 'ready', 'purchase / 拆询价单与比价内核'), MOD('供应商档案', 'partial', '未建')],
      },
      {
        label: '供应商整理与备选池',
        status: 'partial',
        give: '现有供应商名单，或一个物料品类',
        back: '供应商画像、能力标签、二供建议；历史价格基准还没建',
        tools: [ERP('ERP 采购页', 'ready', 'purchase.order'), MOD('历史价格库', 'partial', '未建')],
      },
    ],
    internal: { tools: 'purchase / 拆询价单与比价内核', config: 'ERP 采购设置' },
    extraBoundaries: ['比价结论只解释理由，下单与定标由你拍'],
  },

  'staff-operations': {
    cards: [
      {
        label: '询价比价与二供方案',
        status: 'ready',
        give: '物料 + 数量 + 交期 + 现有供应商',
        back: '比价结果、产能与交期弹性判断、二供与备货建议',
        tools: [ERP('ERP 采购页', 'ready', 'purchase.order'), MOD('供应商档案', 'partial', '未建')],
      },
      {
        label: '采购排期与交期跟踪',
        status: 'partial',
        give: '在途采购单 / 待下采购单',
        back: '哪些单快到期、哪些要催、建议的排期顺序；看板还没建，临期阈值待你定',
        tools: [ERP('ERP 采购单', 'ready', 'purchase.order'), MOD('跟单节点看板', 'partial', '未建')],
      },
      {
        label: '订单、外协与库存协同',
        status: 'partial',
        give: '销售订单号 + 交付要求',
        back: '这个订单要买什么、外协给谁、库存够不够',
        tools: [ERP('ERP 采购与库存', 'ready', 'purchase / stock'), MOD('跟单节点看板', 'partial', '未建')],
      },
    ],
    internal: {
      tools: 'purchase.order / sale.order / 请购-采购-收货链路；MRP 工单为 0，不作排产对象；外协按向外采购处理，不启用生产委外模块',
      config: 'ERP 采购与库存设置',
    },
    extraBoundaries: ['排期只是建议，不自动下采购单；缺交期数据的单一律标「待确认」'],
  },

  'staff-logistics': {
    cards: [
      {
        label: '运费比价与方案建议',
        status: 'partial',
        give: '起运港/目的港 + 货量 + 柜型 + 时效要求',
        back: '几种走法的成本与时效对比、推荐方案；实时运价还没接，给的是备料框架',
        tools: [NONE('运价工具待补')],
      },
    ],
    internal: { tools: '运价接口（未接）', config: '货代合作方（未配）' },
    extraBoundaries: ['订舱与全链路物流靠货代伙伴，不建订船模型'],
  },

  // ── 生产与品控 ──────────────────────────────────────────────
  'staff-inspection': {
    cards: [
      {
        label: '验货标准与到货核对',
        status: 'partial',
        give: '产品 + 客户验收要求 + 批量',
        back: '验货清单与 AQL 抽样口径、到货核对要点；清单模板待补',
        tools: [ERP('ERP 收货', 'ready', 'stock.picking'), KB('验货清单模板', 'partial', '未建')],
      },
      {
        label: '质检视觉缺陷检测',
        status: 'hold',
        give: '缺陷样本与判定标准',
        back: '可行性与备料清单；样本不足 300 张即终止评估',
        tools: [NONE('需相机+光源+样本+现场验证，属外部项目')],
      },
    ],
    internal: { tools: '收货链路 / 视觉检测（未建）', config: '无' },
    extraBoundaries: ['不出具第三方验货报告，索赔结论需人工复核'],
  },

  'staff-pm-chief': {
    cards: [
      {
        label: '产品规格与报价支持',
        status: 'ready',
        give: '客户需求描述或询盘规格',
        back: '匹配的产品与规格、可报价项、要确认的空缺',
        tools: [ERP('产品库 · 2936 个产品', 'ready', 'product.template'), ERP('订单中心报价页', 'ready', '报价草稿')],
      },
      {
        label: '产品选型与方案初稿',
        status: 'partial',
        give: '工况、介质、压力等级、连接标准',
        back: '选型建议与方案初稿框架；选型规则还没成文',
        tools: [ERP('方案库 · 智能匹配', 'partial', '方案库匹配骨架'), KB('客户案例库', 'partial', 'cases（1 篇）')],
      },
      {
        label: '工艺经验沉淀',
        status: 'partial',
        give: '一个工艺问题（如密封面、壁厚、材质替代）',
        back: '引用工艺资料的答案与出处；工艺库内容还很少',
        tools: [KB('知识平台库', 'partial', 'knowledge_platform（1 篇）')],
      },
    ],
    internal: { tools: '产品主数据 / 方案库智能匹配 / 知识库检索', config: '产品与方案设置' },
    extraBoundaries: [
      '专利只出技术交底书，代理与申请靠专利代理所',
      '研发类问题暂不接（口径未定）',
      '产学研只备材料清单，不与机构对接、不承诺立项',
    ],
  },

  'expert-technical': {
    cards: [],
    internal: { tools: '无工具接入；工艺库、图纸库均未建', config: '无' },
  },

  'expert-quality': {
    cards: [],
    internal: { tools: '无工具接入；材质与质保数据未接', config: '无' },
  },

  // ── 履约与单证 ──────────────────────────────────────────────
  'staff-customs-rebate': {
    cards: [
      {
        label: 'HS 归类与退税备料',
        status: 'partial',
        give: '品名、材质、规格、用途、数量',
        back: 'HS 归类思路与依据、退税测算口径、要补的资料清单；归类口径还没成文',
        tools: [ERP('单证中心', 'ready', 'documents 路由（5 条真样例）'), KB('HS 与品名口径', 'partial', '未建')],
      },
    ],
    internal: { tools: '单证中心文档路由', config: '单证模板' },
    extraBoundaries: ['归类结论最终以海关认定为准；全链路报关与退税执行靠报关行伙伴'],
  },

  'staff-localization': {
    cards: [
      {
        label: '多语种翻译与本地化',
        status: 'partial',
        give: '原文 + 目标语种 + 目标市场',
        back: '译文 + 本地化改写建议（称谓、单位、表达习惯）；术语库还没建',
        tools: [KB('销售话术库', 'partial', 'sales_script（1 篇）'), MOD('产品术语表', 'partial', '未建')],
      },
    ],
    internal: { tools: '无（模型直出 + 知识库参考）', config: '无' },
    extraBoundaries: ['不编造产品规格；合同类译文必须人工复核'],
  },

  'staff-certification': {
    cards: [
      {
        label: '认证资料与质量记录',
        status: 'partial',
        give: '目标市场 + 产品 + 现有证书情况',
        back: '认证路径、资料清单、周期与费用区间；质量记录模板还差 10 套',
        tools: [MOD('知识库模板页', 'ready', '知识库模板'), KB('质量记录模板', 'partial', '未建（差 10 套）')],
      },
      {
        label: 'GMP 验证与器械注册',
        status: 'hold',
        give: '产品与注册目标国',
        back: '注册资料清单与流程说明；不出具验证/注册结论',
        tools: [NONE('靠持证顾问与检测机构')],
      },
    ],
    internal: { tools: '知识库模板；无申报模块', config: '无' },
    extraBoundaries: ['不出具任何认证/注册结论；费用与周期是区间估算，以机构报价为准'],
  },

  'staff-order-fulfillment': {
    cards: [
      {
        label: '交期跟踪与延期预警',
        status: 'partial',
        give: '订单号或客户名',
        back: '各单当前节点、哪些有延期风险、今天该催谁；缺交期数据的单显示「待确认」',
        tools: [ERP('ERP 订单与出库', 'ready', 'sale.order / stock.picking'), MOD('跟单节点看板', 'partial', '未建')],
      },
      {
        label: '履约节点协同',
        status: 'partial',
        give: '一张要出货的订单',
        back: '验货、订舱、报关、单证的先后顺序与卡点；SOP 待补',
        tools: [ERP('ERP 订单', 'ready', 'sale.order'), ERP('单证中心', 'ready', 'documents 路由'), KB('跟单 SOP', 'partial', '未建')],
      },
    ],
    internal: { tools: 'sale.order / stock.picking；缺 date_planned 不补数', config: 'ERP 销售与库存设置' },
    extraBoundaries: ['不编造交期；延期结论必须列出依据单据'],
  },

  'staff-compliance': {
    cards: [
      {
        label: '单证核对与一致性检查',
        status: 'partial',
        give: '发票、装箱单、提单、产地证等单据',
        back: '单证之间的不一致点、缺项、风险提示；自动生成还没开',
        tools: [ERP('单证中心', 'ready', 'documents 路由（5 条真样例）'), MOD('单证模板', 'partial', '未建')],
      },
      {
        label: '合同条款审查',
        status: 'partial',
        give: '合同全文或关键条款',
        back: '条款风险分级、原文摘录、修订建议；模板与样例合同待补',
        tools: [NONE('对话内出稿，不建审查页')],
      },
      {
        label: '招投标资料汇编',
        status: 'partial',
        give: '招标文件 + 公司资质与业绩材料',
        back: '标书骨架、逐条应答、缺项清单（缺的写「—」，不编）',
        tools: [NONE('对话内出稿，不建标书板块')],
      },
    ],
    internal: { tools: '单证中心 / 文档路由', config: '单证模板' },
    extraBoundaries: ['高风险条款（责任、赔偿、不可抗力、信用证）必须人工复核；不编造资质与业绩'],
  },

  // ── 财务 ────────────────────────────────────────────────────
  'staff-fx-risk': {
    cards: [],
    internal: { tools: '无工具接入；汇率数据源未接', config: '无' },
  },

  'staff-credit-ins': {
    cards: [],
    internal: { tools: '无工具接入；信保与银行接口未接', config: '无' },
  },

  'staff-tax-planning': {
    cards: [
      {
        label: '税务风险提示',
        status: 'partial',
        give: '业务场景（出口/转口/离岸收款）或一批发票',
        back: '风险点清单与依据、要补的资料；风险规则库与发票台账还没建',
        tools: [ERP('财务看板 · 资金风险', 'ready', '财务看板'), KB('财务制度库', 'partial', 'finance（2 篇）')],
      },
    ],
    internal: { tools: '财务看板风险视图；本地总账凭证为 0', config: '财务看板' },
    extraBoundaries: ['高风险结论必须人工复核；不做税务筹划方案的最终背书，落地靠税务师'],
  },

  'staff-ar-manager': {
    cards: [],
    internal: { tools: '无工具接入；应收数据在 ERP，但未绑定该岗位', config: '无' },
  },

  'staff-finance': {
    cards: [
      {
        label: '报销单',
        status: 'ready',
        give: '票据与报销事由',
        back: '能直接进 ERP 报销单；发票自动识别预填还没开，需要手填',
        tools: [ERP('报销单（ERP 报销模块）', 'ready', 'hr_expense'), KB('财务制度库', 'partial', 'finance（2 篇）')],
      },
      {
        label: '费用异常与降本线索',
        status: 'partial',
        give: '一段时间的费用或采购支出',
        back: '发现的异常项与可能原因；不给「该砍哪个」的决策',
        tools: [ERP('财务看板', 'ready', '财务看板'), MOD('费用台账', 'partial', '未建')],
      },
      {
        label: '税务与资金风险提示',
        status: 'partial',
        give: '订单或资金计划',
        back: '毛利、现金流、退税与汇率的风险点清单',
        tools: [ERP('财务看板 · 资金风险', 'ready', '财务看板'), MOD('发票台账', 'partial', '未建（本地凭证 0）')],
      },
    ],
    internal: { tools: 'hr_expense / 财务看板 / 报销菜单；本地总账凭证 0', config: '财务报销入口' },
    extraBoundaries: ['只输出「发现异常」，不给削减决策；确权与外包只备料'],
  },

  'staff-data-analyst': {
    cards: [
      {
        label: '经营看板与指标口径',
        status: 'partial',
        give: '想看什么指标、时间范围',
        back: '指标数值、趋势、口径说明；6 项指标口径还没定，与 ERP 对账仍缺',
        tools: [ERP('经营看板', 'ready', '经营看板'), MOD('ERP 对账', 'partial', '未建')],
      },
      {
        label: '成本与费用分析',
        status: 'partial',
        give: '订单号或一段时间',
        back: '成本结构拆解、异常项与归因线索',
        tools: [ERP('财务看板', 'ready', '财务看板'), MOD('费用台账', 'partial', '未建')],
      },
      {
        label: '授信数据包',
        status: 'hold',
        give: '授信/融资用途',
        back: '经营数据包与说明材料',
        tools: [ERP('经营看板', 'ready', '经营看板'), NONE('不参与授信决策')],
      },
    ],
    internal: { tools: '经营看板 / 财务看板（询盘与应收已同源）', config: '看板口径设置' },
    extraBoundaries: ['不参与授信决策；口径未定的指标不硬凑成一个数'],
  },

  // ── 售后与客户成功 ──────────────────────────────────────────
  'staff-complaint': {
    cards: [],
    internal: { tools: '无工具接入；工单系统读取未接', config: '无' },
  },

  'staff-loyalty': {
    cards: [],
    internal: { tools: '无工具接入；客户分层数据未绑定', config: '无' },
  },

  'staff-aftersales': {
    cards: [
      {
        label: '售后问答与客诉分级',
        status: 'partial',
        give: '客户问题描述或投诉原文',
        back: '分级判断、答复口径、引用来源；Top50 故障库还没建',
        tools: [KB('售后支持库', 'partial', 'support（1 篇）'), MOD('客服工单', 'partial', '未接')],
      },
      {
        label: '回访与复购线索',
        status: 'partial',
        give: '客户名或一批已交付订单',
        back: '回访话术、复购机会与流失信号',
        tools: [ERP('CRM 客户档案页', 'ready', 'crm.lead'), KB('客户案例库', 'partial', 'cases（1 篇）')],
      },
    ],
    internal: { tools: '知识库检索 / 工单读取（未接）', config: '知识库' },
    extraBoundaries: ['不凭空给质量结论，必须引用资料或转人工'],
  },

  // ── 平台与内部运营 ──────────────────────────────────────────
  'staff-ai-coach': {
    cards: [
      {
        label: 'AI 内训课件与场景模板',
        status: 'partial',
        give: '岗位 + 想提效的环节',
        back: '场景模板、提示词、内训课件框架；提示词库还没建',
        tools: [MOD('学院', 'ready', '学院课件'), KB('知识平台库', 'partial', 'knowledge_platform（1 篇）')],
      },
      {
        label: '现场培训与上门调研',
        status: 'hold',
        give: '培训对象与目标',
        back: '课程大纲与调研提纲；讲师与顾问靠外部',
        tools: [MOD('学院', 'ready', '学院课件')],
      },
    ],
    internal: { tools: '学院课件 / 知识库', config: '学院' },
    extraBoundaries: ['不派讲师、不替代资质类申报'],
  },

  'staff-coach': {
    cards: [
      {
        label: '销售陪练与出题考核',
        status: 'ready',
        give: '要练的场景（客户砍价/交期异议/单证出错）',
        back: '陪练对话、10 题考核、百分制评分（80 分及格）、逐题讲评与补练计划',
        tools: [MOD('学院 · 出题与考核', 'ready', '学院出题/评分')],
      },
      {
        label: '课程内容与学习路径',
        status: 'partial',
        give: '岗位 + 当前水平',
        back: '学习路径与课程要点；外贸学院课程库内容还薄，PPTX 导出未齐',
        tools: [MOD('学院', 'ready', '学院'), KB('新人入职库', 'partial', 'onboarding（1 篇）')],
      },
    ],
    internal: { tools: '学院出题/评分 / 课程库；语音陪练需语音识别，未接', config: '学院' },
    extraBoundaries: ['评分只作训练参考，不作人事考核依据'],
  },

  'staff-ops-chief': {
    cards: [
      {
        label: '派活与结果汇总',
        status: 'partial',
        give: '一个经营目标或一件麻烦事',
        back: '任务拆解、该找哪几位、汇总后的结论与分歧点',
        tools: [ERP('CRM 客户档案页', 'ready', 'crm.lead'), ERP('待办中心', 'ready', 'todos'), ERP('经营看板', 'ready', '经营看板')],
      },
      {
        label: '经营看板与简报',
        status: 'partial',
        give: '汇报对象与时间范围',
        back: '经营简报与要点；6 项指标口径待定',
        tools: [ERP('经营看板', 'ready', '经营看板'), KB('经营决策库', 'partial', 'ceo（1 篇）')],
      },
      {
        label: '人事制度问答',
        status: 'partial',
        give: '人事/考勤/假期类问题',
        back: '制度口径答复；人事入口还没建，暂时只能问答不能办',
        tools: [ERP('ERP 人事/考勤/假期', 'ready', 'hr / hr_attendance / hr_holidays'), KB('人事制度库', 'partial', 'hr（1 篇）')],
      },
    ],
    internal: { tools: 'CRM / 待办 / 看板 / hr 系列模块；人事入口未建', config: '人事设置' },
    extraBoundaries: ['可以派活但不替其他岗位拍板；制度口径以正式文件为准'],
  },

  'staff-dev': {
    cards: [
      {
        label: '知识库检索与工程',
        status: 'partial',
        give: '一批文档或一个问题',
        back: '检索结果与出处、入库与分块建议；当前库内容极少（2 条），等于从零建',
        tools: [MOD('知识库检索页', 'ready', '知识库检索'), KB('知识平台库', 'partial', 'knowledge_platform（1 篇）')],
      },
      {
        label: '图片与图纸识别',
        status: 'hold',
        give: '图片或图纸',
        back: '识别可行性判断；视觉模型密钥未配，现在不能读图',
        tools: [NONE('配置开关已有，密钥未到位')],
      },
      {
        label: '智能体网关与底座',
        status: 'hold',
        give: '要接入的系统清单',
        back: '接入方案与工作量评估；注册、配额、审计全缺',
        tools: [NONE('仅备料，本项未做')],
      },
    ],
    internal: {
      tools: '知识库检索 / 模型 provider 配置页；视觉密钥未配；设备监测靠外部 IoT，内部设备页只管员工电脑，不是产线',
      config: '高级配置 → 模型 provider',
    },
    extraBoundaries: ['不声称视觉可用；不承诺网关类交付时间'],
  },
};

/** 角色库里没登记的角色：不给卡（页面走「还没有接入可执行工具」兜底）。 */
export function detailOf(profileId: string): StaffDetail {
  return STAFF_DETAILS[profileId] ?? { cards: [] };
}

/** 最高状态聚合：全 ready → ready；含 partial → partial；含 hold → hold；无卡 → null。 */
export function aggregateCardStatus(cards: DetailCard[]): DetailStatus | null {
  if (cards.length === 0) return null;
  if (cards.some((c) => c.status === 'partial')) return 'partial';
  if (cards.every((c) => c.status === 'ready')) return 'ready';
  if (cards.every((c) => c.status === 'hold')) return 'hold';
  return 'partial';
}

export const CARD_STATUS_LABEL: Record<DetailStatus, string> = {
  ready: '已可用',
  partial: '补充中',
  hold: '暂缓',
};

export const HERO_STATUS_LABEL: Record<DetailStatus, string> = {
  ready: '现在就能用',
  partial: '部分可用',
  hold: '暂不可用',
};
