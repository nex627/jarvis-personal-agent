/**
 * 数字员工 → 45 项能力场景映射（docs/182 / docs/185 的机器可读版本）。
 *
 * 权威来源：
 *   docs/182-45项全量重编排-智能体加工具加知识库加业务模块-20261125.md
 *   docs/185-按场景重构数字员工-完整策划-20261125.md
 *
 * 口径：
 * - capabilityRefs 只写 182 里真实出现的编号；未承接 45 项的角色写 []，不编造。
 * - toolSummary 按「已接 / 待补 / 不走工具 / 靠外部」逐条写明，
 *   不把「待补」写成「已打通」，H 组只写「仅备料」。
 * - 本表不删、不并任何角色；去留按 docs/184（已冻结，待排查完再处理）。
 *
 * 38 个 profileId 全覆盖：29 个有场景 + 9 个无场景（标注待排查）。
 */

export interface StaffCapability {
  /** 承接的 45 项编号；无场景为 [] */
  capabilityRefs: string[];
  /** 工具摘要（已接 / 待补 / 不走工具 / 靠外部）；无场景为 '' */
  toolSummary: string;
}

/** 边界句：写入 tools_prompt 时附加，所有角色一致。 */
export const STAFF_TOOL_BOUNDARY =
  '涉及外发 / 发布 / 改价 / 写入业务库的动作，先给出待人审清单，不自动执行。';

export const STAFF_CAPABILITY_MAP: Record<string, StaffCapability> = {
  // ── S1 市场与获客 ──────────────────────────────────────────────
  'staff-market-intel': {
    capabilityRefs: ['T1-02'],
    toolSummary:
      '不走工具：3–5 份预置市场/竞品资料包与引用模板（待补）。无实时联网工具，逐条给出处，不承诺当场抓取。',
  },
  'staff-customer-dev': {
    capabilityRefs: ['T1-04', 'T1-08'],
    toolSummary:
      'Odoo crm.lead 与单条 POST /api/business/crm/customers 已接；批量写入端点、自动建 follow-up 规则待补。CRM 建档/查重/360 已在，不新建导入板块。',
  },
  'staff-biz-communication': {
    capabilityRefs: ['T1-01', 'T1-08'],
    toolSummary:
      'Odoo 询盘/CRM 已接；邮箱授权待补。知识库 3 语种黄金回复与跟进话术待补，只出草稿不外发。',
  },
  'staff-inquiry-quote': {
    capabilityRefs: ['T1-01', 'T2-01', 'T2-03'],
    toolSummary:
      'Odoo 报价草稿与 AI 动作桥已接（询盘页「生成报价初稿」）。10 个产品规格、6 张演示报价可补；不重做已有按钮。',
  },
  'staff-localization': {
    capabilityRefs: ['T1-01'],
    toolSummary:
      '不走工具：知识库 3 语种黄金回复待补。按目标市场做本地化校准，不编造产品规格。',
  },
  'staff-linkedin': {
    capabilityRefs: ['T1-04', 'T1-06', 'T1-07', 'T1-10'],
    toolSummary:
      '渠道线索供给，平台授权未打通。T1-06 社媒内容已冻结、T1-07/T1-10 代运营仅备料（靠 MCN 与账号授权），不接管账号。',
  },
  'staff-b2b-platform': {
    capabilityRefs: ['T1-04'],
    toolSummary:
      '渠道线索供给（阿里国际站 RFQ 等）；平台数据待补，规则类答案标注以平台最新规则为准。',
  },
  'staff-tradeshow': {
    capabilityRefs: ['T1-04'],
    toolSummary:
      '不走工具：展会邀约计划与展后线索分级模板待补。只出计划与话术，不代报名、不代收名片。',
  },

  // ── S2 询盘、报价与方案 ────────────────────────────────────────
  'staff-pm-chief': {
    capabilityRefs: ['T2-01', 'T2-03', 'T3-03', 'T2-02', 'T3-07', 'T3-05', 'T3-08'],
    toolSummary:
      '2936 个产品数据已在，方案库「智能匹配」骨架已有；选型规则、真实询价数据待补。T3-07 研发暂缓定义、不碰配方；T3-05 专利、T3-08 产学研仅备材料（技术交底书 / 成果转化清单），交付靠代理所与机构。',
  },
  'staff-coach': {
    capabilityRefs: ['T1-05', 'T5-01', 'T5-03'],
    toolSummary:
      '学院出题/考核（10 题、80 分线、逐题讲评）已接；外贸学院课程库、3 岗位学习路径待补，PPTX 导出未齐。语音版需 ASR/TTS。',
  },

  // ── S3 订单、采购与履约 ────────────────────────────────────────
  'staff-sourcing': {
    capabilityRefs: ['T4-04'],
    toolSummary:
      'Odoo purchase 与 purchase-split 比价/拆 RFQ 内核已接；历史价格基准、供应商画像待补。只解释「为什么选这家」，不替人拍板。',
  },
  'staff-operations': {
    capabilityRefs: ['T4-04', 'T4-02', 'T4-05'],
    toolSummary:
      'Odoo purchase.order / sale.order / PR·PO·收货链路已接；MRP 工单 0、自产成品 0，不作排产对象。T4-02 采购排期已策划未实施、待复核；外协＝向外采购，不装 mrp_subcontracting。',
  },
  'staff-order-fulfillment': {
    capabilityRefs: ['T4-02', 'T4-05'],
    toolSummary:
      'Odoo sale.order / stock.picking 已接；跟单节点看板未建（与 T4-02 共用）。缺 date_planned 显示 —，不编造交期。',
  },
  'staff-inspection': {
    capabilityRefs: ['T4-05', 'T4-01'],
    toolSummary:
      '收货链路已接，验货清单待补。T4-01 质检视觉仅备料：需相机+光源+样本≥300+现场验证，样本不足即终止。',
  },
  'staff-compliance': {
    capabilityRefs: ['T1-09', 'T2-02', 'T4-07', 'T3-06'],
    toolSummary:
      '单证中心与 documents.ts 路由已接（5 条真样例）；单证生成/一致性校验工具待补。T2-02 标书、T4-07 合同审查、T3-06 GMP 均不建页，对话内出结构化稿，模板待补、缺项写 —；高风险人工复核。',
  },
  'staff-customs-rebate': {
    capabilityRefs: ['T1-09'],
    toolSummary:
      '不走工具：HS/品名/数量口径待补。只做归类与退税备料，全链路报关退税靠伙伴。',
  },
  'staff-logistics': {
    capabilityRefs: ['T1-09'],
    toolSummary:
      '物流比价工具待补。只出比价备料，订船/全链路物流靠伙伴，不建订船模型。',
  },
  'staff-data-analyst': {
    capabilityRefs: ['T4-06', 'T3-10', 'T3-01', 'T3-07', 'T5-08'],
    toolSummary:
      '经营看板已接，询盘/应收同源已修（docs/170）；与 ERP 对账仍缺，6 项指标口径待业务定。T5-08 授信只备经营数据包，不参与授信决策。',
  },

  // ── S4 财务、税务与报销 ────────────────────────────────────────
  'staff-finance': {
    capabilityRefs: ['T3-09', 'T3-10', 'T4-08', 'T4-06', 'T3-11', 'T3-12', 'T5-08'],
    toolSummary:
      'Odoo hr_expense 已装（8 表/16 报销/3 菜单）+ 财务入口已接；报销 AI 预填待 F 组视觉。费用台账、发票台账待补（本地 account_move=0）；只输出「发现异常」，不给削减决策。T3-11/T3-12 确权与外包仅备料。',
  },
  'staff-tax-planning': {
    capabilityRefs: ['T3-09'],
    toolSummary:
      '财务看板「让 AI 生成资金风险三件事」已接；风险规则清单与发票台账待补。高风险结论必须人工复核。',
  },

  // ── S5 法务、合同与合规 ────────────────────────────────────────
  'staff-certification': {
    capabilityRefs: ['T3-06', 'T5-07'],
    toolSummary:
      '无专门申报模块：10 套 GMP/质量记录模板待补，知识库模板页已接。T5-07 注册仅备资料清单，不出具验证/注册结论，靠持证顾问与检测机构。',
  },
  'staff-ops-chief': {
    capabilityRefs: ['T1-08', 'T4-06', 'T4-09', 'T3-08', 'T5-06'],
    toolSummary:
      'CRM/待办/经营看板已接，可派活与汇总；T4-09 人事制度骨架已建、人事入口未建，暂代制度问答（无 HR 专岗）。T3-08 产学研、T5-06 伙伴管理仅备材料，属商务任务。',
  },

  // ── S6 知识、培训与内容 ────────────────────────────────────────
  'staff-dev': {
    capabilityRefs: [
      'T3-01', 'T6-02', 'T6-03', 'T6-01', 'T3-04', 'T3-05', 'T3-11', 'T3-12', 'T4-03',
    ],
    toolSummary:
      '知识库检索页已接（当前 knowledge_items=2），KB 查询通道待确认；混合检索与评测集待补。/setup/providers 开关已有但视觉 key 不到位，T6-03 暂缓、不声称可读图。T6-01 网关与 T3-04 图纸审查做不到、仅备料；T4-03 设备监测靠 IoT 伙伴（/devices 不是产线 IoT）。',
  },
  'staff-aftersales': {
    capabilityRefs: ['T3-02'],
    toolSummary:
      '知识库页已接；工单读取工具、Top50 故障/FAQ 与 50 条评测待补。客诉分级并引用来源，不凭空给结论。',
  },
  'staff-ppt-design': {
    capabilityRefs: ['T1-03', 'T1-06'],
    toolSummary:
      '图像/视频生成未绑、PPTX 导出未齐；产品卖点/素材规范/合规话术待补。先用外部素材，不编造资质与业绩。',
  },
  'staff-video-director': {
    capabilityRefs: ['T1-03', 'T1-06', 'T1-07', 'T1-10'],
    toolSummary:
      '脚本/拍摄清单可出；图像视频生成未绑、平台发布未打通。T1-06 社媒内容已冻结；T1-07/T1-10 代运营仅备料，不接管账号。',
  },
  'staff-website': {
    capabilityRefs: ['T1-03'],
    toolSummary:
      '不走工具：独立站增长已冻结，分类归位但执行不动。只出内容结构建议，不承诺排名或流量。',
  },
  'staff-ai-coach': {
    capabilityRefs: ['T5-01', 'T5-02', 'T5-04', 'T5-05'],
    toolSummary:
      '学院可承课件；内部 AI 场景模板、提示词库待补。T5-02/04/05 现场培训、上门调研、OPC 申报仅备课，讲师与资质靠外部。',
  },
  'staff-cust-training': {
    capabilityRefs: ['T5-02', 'T5-04', 'T5-05'],
    toolSummary:
      '学院可承课件；上门培训/调研、OPC 申报仅备课，靠讲师与行业顾问，不替代人和资质。',
  },

  // ── 当前无 45 项场景（docs/184 冻结，待排查，不删不并）────────
  'staff-google-ads': { capabilityRefs: [], toolSummary: '' },
  'staff-reactivation': { capabilityRefs: [], toolSummary: '' },
  'staff-fx-risk': { capabilityRefs: [], toolSummary: '' },
  'staff-ar-manager': { capabilityRefs: [], toolSummary: '' },
  'staff-credit-ins': { capabilityRefs: [], toolSummary: '' },
  'staff-complaint': { capabilityRefs: [], toolSummary: '' },
  'staff-loyalty': { capabilityRefs: [], toolSummary: '' },
  'expert-technical': { capabilityRefs: [], toolSummary: '' },
  'expert-quality': { capabilityRefs: [], toolSummary: '' },
};

/** 角色库里没有登记的角色一律返回空，不抛错、不编造。 */
export function capabilityOf(profileId: string): StaffCapability {
  return STAFF_CAPABILITY_MAP[profileId] ?? { capabilityRefs: [], toolSummary: '' };
}
