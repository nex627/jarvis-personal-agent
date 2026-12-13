// 外贸全流程演示种子数据：管道法兰 / 管件出口
//
// 设计口径（2026-09-27 立）：
//   1. **不新造客户**。项目 / 方案 / 待办 / ERP 单据一律**按名称挂到 CRM 已有的真实获客客户**上
//      （要求①：填充依托 CRM 现有客户数据延展）。
//   2. 只新增行，不覆盖既有字段；全部 `is_demo=1`，可整批清理。
//   3. CRM 客户本身的字段补录（country / 360 档案）不在此文件做 —— 那会改到真实行，
//      由一次性脚本单独执行，不放进可重复触发的播种器。
//
// 仅用于销售演示；价格 / 重量 / 船期均为行业常规演示值，非真实数据。

import { randomUUID } from 'node:crypto';
import { getDb } from './db.js';

/** 加价率：进价 → 售价 18%（2026-09-27 刘总定） */
const MARKUP = 0.18;

/** 汇率（演示值） */
const RATE: Record<string, number> = { USD: 7.1, EUR: 7.75 };

// ---------------------------------------------------------------------------
// 关联的 CRM 现有客户（按名称匹配，匹配不到就留空，不报错）
// ---------------------------------------------------------------------------

type Layer = 'deal' | 'opportunity' | 'lead';

interface LinkCustomer {
  name: string;
  layer: Layer;
  /** 用于生成跟进记录的业务背景（演示值） */
  note: string;
}

const LINK_CUSTOMERS: LinkCustomer[] = [
  // ── 成交层：接 ERP 报价单与订单 ──
  { name: 'Fitting World Trading LLC', layer: 'deal', note: '迪拜管件分销商，首批试单已出运' },
  { name: 'Stellanox Steel Trading LLC', layer: 'deal', note: '迪拜库存商，年度备货协议洽谈中' },
  { name: 'Van Leeuwen Pipe and Tube Group', layer: 'deal', note: '荷兰老牌管材集团，框架协议客户' },
  { name: 'rff Rohr-Flansch-Fitting Handels GmbH', layer: 'deal', note: '德国法兰专业进口商，DIN 标准' },
  { name: 'Metalfar S.r.l.', layer: 'deal', note: '意大利锻钢法兰采购商' },
  { name: 'STALPROFIL S.A.', layer: 'deal', note: '波兰管材分销集团，中东欧市场' },
  // ── 商机层：询盘 / 报价中 ──
  { name: 'Atiq Al Dhaheri & Co. LLC (Aadtra)', layer: 'opportunity', note: '阿布扎比油气配套商，已发报价' },
  { name: 'Star Technofit Trading L.L.C.', layer: 'opportunity', note: '阿布扎比管阀件贸易商' },
  { name: 'Deep Sea Pipes and Fittings Trading LLC', layer: 'opportunity', note: '迪拜管件贸易商，询价中' },
  { name: 'Niton Metal and Alloys', layer: 'opportunity', note: '孟买镍合金 / 双相钢专业商' },
  { name: 'PT Sarana Teknik Wiratama', layer: 'opportunity', note: '印尼泗水工业配套商' },
  { name: 'Ventile & Fittings Praha spol. s r.o.', layer: 'opportunity', note: '布拉格阀门管件分销' },
  { name: 'Schwer Fittings s.r.o.', layer: 'opportunity', note: '捷克管件品牌商，要求 CE' },
  { name: 'TUBES International s.r.o.', layer: 'opportunity', note: '布拉格管材国际商' },
  // ── 线索层：待跟进 ──
  { name: 'METAL GAZ OOO', layer: 'lead', note: '塔什干金属贸易，待首次触达' },
  { name: 'ARMALUX OOO', layer: 'lead', note: '塔什干综合贸易' },
  { name: 'CHANDRA TASHKENT OOO', layer: 'lead', note: '塔什干工业品进口商' },
  { name: 'ENERGY PROGRESS METALL OOO', layer: 'lead', note: '奇尔奇克能源冶金配套' },
  { name: 'SABO HAMKOR OOO', layer: 'lead', note: '安集延工程配套商' },
  { name: 'Armast s.r.o.', layer: 'lead', note: '捷克五金进口商' },
  { name: 'STP fittings s.r.o.', layer: 'lead', note: '捷克管件专业商' },
  { name: 'BOHEMIA FITTINGS s.r.o.', layer: 'lead', note: '布拉格管件贸易' },
  { name: 'KOVAZ.cz s.r.o.', layer: 'lead', note: '帕尔杜比采金属加工配套' },
  { name: 'BIRLA CARBON (THAILAND) PUBLIC COMPANY LIMITED', layer: 'lead', note: '曼谷工业集团采购部' },
];

// ---------------------------------------------------------------------------
// 项目（外贸场景）
// ---------------------------------------------------------------------------

interface SeedProject {
  name: string;
  customer: string;
  stage: string;
  owner_person: string;
  plan_start_days: number;
  plan_end_days: number;
  deliverables: string;
  status: string;
  acceptance_milestones: string;
  risk_notes: string;
  task_list: string[];
}

const SEED_PROJECTS: SeedProject[] = [
  {
    name: '迪拜 Fitting World 首批法兰试订单交付',
    customer: 'Fitting World Trading LLC',
    stage: '交付中',
    owner_person: '跟单-陈静',
    plan_start_days: -35,
    plan_end_days: 12,
    deliverables: 'WN/SO 法兰共 4 个规格首批试单、CI+PL 单证齐套、到港验收',
    status: '进行中',
    acceptance_milestones: 'M1 合同与信用证确认（已完成）；M2 工厂验货（已完成）；M3 出运报关（进行中）；M4 到港客户验收',
    risk_notes: '客户要求 10 月中旬前到港，订舱舱位偏紧，需锁 40HQ',
    task_list: [
      '形式发票 PI 确认 - 已完成',
      '生产排产与首件检验 - 已完成',
      '第三方验货（SGS）安排 - 已完成',
      '订舱与报关资料准备 - 进行中',
      'CI / PL / 产地证出具 - 未开始',
    ],
  },
  {
    name: '荷兰 Van Leeuwen 年度框架协议与打样',
    customer: 'Van Leeuwen Pipe and Tube Group',
    stage: '打样',
    owner_person: '销售-周凯',
    plan_start_days: -20,
    plan_end_days: 40,
    deliverables: '年度框架价格表、EN 1092-1 打样件 6 件、材质与压力测试报告',
    status: '进行中',
    acceptance_milestones: 'M1 框架条款确认（已完成）；M2 打样件送检（进行中）；M3 年度价格表定稿；M4 框架协议签署',
    risk_notes: '对方要求 EN 10204 3.1 材质证书，需确认钢厂可出证',
    task_list: [
      '框架商务条款评审 - 已完成',
      '打样件图纸确认 - 已完成',
      '打样生产与送检 - 进行中',
      '年度价格表编制 - 未开始',
    ],
  },
  {
    name: '德国 rff 公司 DIN 标准认证资料准备',
    customer: 'rff Rohr-Flansch-Fitting Handels GmbH',
    stage: '资料准备',
    owner_person: '品质-吴磊',
    plan_start_days: -14,
    plan_end_days: 55,
    deliverables: 'DIN EN 1092-1 符合性文件包、材质证书模板、压力试验报告',
    status: '进行中',
    acceptance_milestones: 'M1 标准差异清单（已完成）；M2 检测报告补齐；M3 客户技术审核通过',
    risk_notes: '德国客户对表面处理与标记要求细，需逐项对照标准逐条确认',
    task_list: [
      '标准差异比对 - 已完成',
      '检测项目确认 - 进行中',
      '第三方检测机构询价 - 未开始',
    ],
  },
  {
    name: '意大利 Metalfar 不锈钢对焊管件大货生产',
    customer: 'Metalfar S.r.l.',
    stage: '大货生产',
    owner_person: '生产-赵明',
    plan_start_days: -25,
    plan_end_days: 20,
    deliverables: '90E 弯头 / 等径三通 / 异径管 共 3 个规格，约 18 吨',
    status: '进行中',
    acceptance_milestones: 'M1 原材料入库检验（已完成）；M2 成型与热处理（进行中）；M3 成品检验；M4 出运',
    risk_notes: '304 不锈钢板价格本月上涨约 4%，需与客户确认是否锁价',
    task_list: [
      '原材料采购与入库 - 已完成',
      '下料与成型 - 进行中',
      '热处理与酸洗 - 未开始',
      '成品尺寸与探伤检验 - 未开始',
    ],
  },
  {
    name: '波兰 STALPROFIL 中东欧市场联合推广',
    customer: 'STALPROFIL S.A.',
    stage: '商务洽谈',
    owner_person: '销售-周凯',
    plan_start_days: 5,
    plan_end_days: 90,
    deliverables: '联合推广方案、俄语/波兰语产品目录、样品间陈列支持',
    status: '进行中',
    acceptance_milestones: 'M1 合作模式确认；M2 目录与样册定稿；M3 首批联合报价；M4 首单落地',
    risk_notes: '合作模式在「代理」与「分销」之间未定，影响价格体系',
    task_list: [
      '合作模式方案编制 - 进行中',
      '多语种目录翻译 - 未开始',
      '价格体系与折扣档位设计 - 未开始',
    ],
  },
  {
    name: '阿联酋 Stellanox 库存备货合作洽谈',
    customer: 'Stellanox Steel Trading LLC',
    stage: '商务洽谈',
    owner_person: '销售-林浩',
    plan_start_days: -8,
    plan_end_days: 35,
    deliverables: '常用规格安全库存清单、寄售 / 备货条款、年度返点方案',
    status: '进行中',
    acceptance_milestones: 'M1 备货规格清单确认；M2 条款谈判；M3 首批备货发运',
    risk_notes: '对方希望寄售，我方倾向买断 —— 资金占用是核心分歧',
    task_list: [
      '备货规格与数量测算 - 已完成',
      '寄售 vs 买断条款对比 - 进行中',
      '资金占用与返点测算 - 未开始',
    ],
  },
  {
    name: '印度 Niton 镍合金法兰试样与小批量试单',
    customer: 'Niton Metal and Alloys',
    stage: '打样',
    owner_person: '技术-孙工',
    plan_start_days: -10,
    plan_end_days: 45,
    deliverables: '镍合金 / 双相钢法兰试样件、材质复验报告、小批量试单报价',
    status: '进行中',
    acceptance_milestones: 'M1 材质与标准确认（已完成）；M2 试样件交付；M3 客户复验通过；M4 试单下单',
    risk_notes: '镍合金原料采购周期长（约 30 天），需提前锁料',
    task_list: [
      '材质与标准确认 - 已完成',
      '原料询价与锁料 - 进行中',
      '试样件加工 - 未开始',
    ],
  },
  {
    name: '印尼工业展参展筹备（PT Sarana 协同）',
    customer: 'PT Sarana Teknik Wiratama',
    stage: '筹备',
    owner_person: '市场-黄薇',
    plan_start_days: 12,
    plan_end_days: 75,
    deliverables: '展位设计、英文/印尼文产品册、样品与报价单、客户邀约名单',
    status: '进行中',
    acceptance_milestones: 'M1 展位确认与付款；M2 展具与样册到位；M3 客户邀约；M4 展会执行',
    risk_notes: '展品出运需走临时进出口，清关资料要提前备',
    task_list: [
      '展位申请与设计 - 进行中',
      '产品册与报价单编制 - 未开始',
      '展品出运与临时进出口手续 - 未开始',
      '客户邀约名单整理 - 未开始',
    ],
  },
];

// ---------------------------------------------------------------------------
// 方案库（外贸场景）
// ---------------------------------------------------------------------------

interface SeedProposal {
  name: string;
  industry: string;
  customer_type: string;
  version: string;
  content: string;
  quote: string;
  tags: string[];
  /** 关联项目名（可选） */
  project?: string;
  /** 关联客户名（可选） */
  customer?: string;
}

const SEED_PROPOSALS: SeedProposal[] = [
  {
    name: '中东市场法兰出口报价方案',
    industry: '管道法兰/管件经销',
    customer_type: '海外分销商',
    version: 'V2.1',
    content:
      '一、市场判断：海合会国家油气与基建持续投入，WN/SO 法兰与对焊管件年需求稳定，迪拜为区域分拨中心。\n' +
      '二、产品口径：以 ASME B16.5 Class 150/300 为主，材质 A105 / 304 / 316L，常规口径 DN50–DN200 备货。\n' +
      '三、报价口径：按件计价，进价加价 18%，FOB 上海 / 宁波；含第三方验货与全套出口单证。\n' +
      '四、交付：常规规格 25–35 天，备货规格 15 天内可发。\n' +
      '五、付款：30% 定金 + 70% 见提单副本；可接受即期信用证。',
    quote: '按件报价，加价率 18%，FOB 上海',
    tags: ['中东市场', '法兰出口', '报价方案'],
    project: '迪拜 Fitting World 首批法兰试订单交付',
    customer: 'Fitting World Trading LLC',
  },
  {
    name: '欧洲客户 DIN/EN 标准符合性方案',
    industry: '管道法兰/管件经销',
    customer_type: '欧洲进口商',
    version: 'V1.3',
    content:
      '一、标准差异：欧洲客户认 EN 1092-1，与 ASME B16.5 在压力等级、密封面尺寸、标记方式上均有差异。\n' +
      '二、文件包：材质证书（EN 10204 3.1）、压力试验报告、热处理记录、表面处理与标记规范。\n' +
      '三、检测：可按客户要求安排第三方（SGS / TÜV / BV）见证试验。\n' +
      '四、交付：认证书面文件随货，电子版先发客户技术审核。\n' +
      '五、周期：标准文件包 10 个工作日，第三方见证需另排期。',
    quote: '文件包工本费另计，按批次收取',
    tags: ['欧洲市场', 'DIN/EN', '合规文件'],
    project: '德国 rff 公司 DIN 标准认证资料准备',
    customer: 'rff Rohr-Flansch-Fitting Handels GmbH',
  },
  {
    name: '信用证（L/C）结算与风控方案',
    industry: '管道法兰/管件经销',
    customer_type: '海外分销商',
    version: 'V2.0',
    content:
      '一、适用：新客户首单、单笔金额较大、或客户所在国外汇管制较严的情形。\n' +
      '二、要点：即期不可撤销信用证，允许分批装运与转运；重点关注最迟装运期、单据条款、软条款。\n' +
      '三、单据：商业发票、装箱单、提单、产地证、材质证书，严格按信用证条款出具，避免不符点。\n' +
      '四、风控：接单前做开证行资信查询；对「客检证书」等软条款要求修改或加保。\n' +
      '五、替代：中信保投保 + 30/70 电汇，作为信用证之外的备选。',
    quote: '信用证项下不加价；投保费用按中信保费率另计',
    tags: ['结算', '信用证', '风控'],
  },
  {
    name: '出口包装与集装箱装载方案',
    industry: '管道法兰/管件经销',
    customer_type: '海外分销商',
    version: 'V1.4',
    content:
      '一、包装：法兰以木箱 / 托盘为主，管件按规格分捆；木质包装须做 IPPC 熏蒸并加施标识。\n' +
      '二、防锈：碳钢件涂防锈油 + 缠绕膜；不锈钢件加护角防磕碰。\n' +
      '三、装载：DN50–DN200 常规规格 40HQ 约可装 22–24 吨；按毛重与体积双口径核算，取较小值。\n' +
      '四、标记：唛头含客户代号、规格、数量、毛净重；与装箱单严格一致。\n' +
      '五、随附：每箱内附装箱明细，箱外贴规格标签，便于到港分拣。',
    quote: '木箱 / 熏蒸 / 加固按实结算',
    tags: ['包装', '物流', '装载'],
  },
  {
    name: '不锈钢对焊管件产品目录与选型方案',
    industry: '管件/管道材料分销',
    customer_type: '海外分销商',
    version: 'V3.0',
    content:
      '一、产品线：90E/45E 弯头、等径与异径三通、同心/偏心异径管、管帽，覆盖 Sch10–Sch80。\n' +
      '二、材质：304/304L、316/316L、双相钢 2205；可按项目要求提供镍合金。\n' +
      '三、标准：ASME B16.9 尺寸、ASME B16.25 坡口；可按 EN 10253 供货。\n' +
      '四、选型：按介质腐蚀性、压力等级、温度区间三维度给出推荐材质与壁厚。\n' +
      '五、交付：常规规格 20–30 天；非标与特殊材质需单独排产。',
    quote: '按件报价，加价率 18%',
    tags: ['管件', '产品目录', '选型'],
    project: '意大利 Metalfar 不锈钢对焊管件大货生产',
    customer: 'Metalfar S.r.l.',
  },
  {
    name: '目标市场准入与认证路径方案',
    industry: '管道法兰/管件经销',
    customer_type: '海外分销商',
    version: 'V1.1',
    content:
      '一、欧盟：承压设备指令 PED 2014/68/EU，按类别需公告机构介入；法兰管件多按 SEP 或 Category I 处理。\n' +
      '二、中东：海合会国家普遍认可 ASME 体系，部分项目要求 SASO / ESMA 等本地认证。\n' +
      '三、东南亚：印尼 SNI、泰国 TISI 对部分管件有强制认证要求，需提前确认适用性。\n' +
      '四、路径建议：先按 ASME 体系走通用出口，再针对项目所在国补本地认证。\n' +
      '五、周期与费用：欧盟公告机构认证约 2–4 个月；本地认证按国别差异较大。',
    quote: '认证服务费按项目单议',
    tags: ['市场准入', '认证', '合规'],
  },
  {
    name: '客户分级与跟进策略方案',
    industry: '管道法兰/管件经销',
    customer_type: '海外分销商',
    version: 'V1.2',
    content:
      '一、分级口径：按年采购潜力、决策周期、付款条件、战略价值四维度分 A/B/C 三级。\n' +
      '二、A 级：重点跟进，配专属跟单，季度拜访（线上/线下），优先排产与账期支持。\n' +
      '三、B 级：常规跟进，月度触达，重点推新品与备货方案。\n' +
      '四、C 级：自动化触达为主，邮件与目录定期推送，询盘转人工。\n' +
      '五、回访节奏：A 级 7 天一触达，B 级 21 天，C 级 45 天；逾期自动进待办提醒。',
    quote: '内部策略文件，不对外报价',
    tags: ['客户分级', '跟进策略', 'SOP'],
  },
  {
    name: '汇率波动应对与报价有效期策略',
    industry: '管道法兰/管件经销',
    customer_type: '海外分销商',
    version: 'V1.0',
    content:
      '一、背景：报价以 USD / EUR 计价，原料与人工为人民币成本，汇率波动直接影响毛利。\n' +
      '二、报价有效期：常规 15 天；波动剧烈期缩短至 7 天，并在报价单注明汇率基准。\n' +
      '三、锁价：大额订单可与银行做远期结汇锁定；单笔 5 万美元以上启动评估。\n' +
      '四、调价机制：合同约定汇率波动超过 ±3% 时双方重新议价。\n' +
      '五、内部口径：报价时按当月基准汇率折算，加价率 18%，汇率损益单独核算。',
    quote: '报价有效期 15 天（波动期 7 天）',
    tags: ['汇率', '报价策略', '风控'],
  },
];

// ---------------------------------------------------------------------------
// 待办中心（真实外贸业务场景）
// ---------------------------------------------------------------------------

interface SeedTodo {
  kind: 'work' | 'approval' | 'notice';
  title: string;
  detail: string;
  source_module: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  due_days: number;
  customer_value: string;
}

const SEED_TODOS: SeedTodo[] = [
  // ── work：今天要干的活 ──
  { kind: 'work', title: '报价待客户确认：迪拜 Fitting World 第二批法兰', detail: 'QT 已发出 5 天，客户询价 DN80/DN100 共 2 个规格，请确认是否跟进催复', source_module: 'erp', priority: 'high', due_days: 1, customer_value: '成交客户' },
  { kind: 'work', title: '客户催交期：荷兰 Van Leeuwen 打样件', detail: '客户问打样件能否提前一周，需与生产确认排产后回复', source_module: 'crm', priority: 'high', due_days: 0, customer_value: '框架客户' },
  { kind: 'work', title: '订舱确认：迪拜试订单 40HQ', detail: '10 月中旬到港要求，需锁定 40HQ 舱位并回传订舱确认', source_module: 'project', priority: 'urgent', due_days: 1, customer_value: '成交客户' },
  { kind: 'work', title: '出运单证出具：CI / PL / 产地证', detail: '迪拜试订单出运在即，三份单证需按信用证条款核对后出具', source_module: 'project', priority: 'urgent', due_days: 2, customer_value: '成交客户' },
  { kind: 'work', title: '样品寄出待跟踪：印度 Niton 镍合金试样', detail: '试样件已寄出 3 天，快递单号已给客户，请跟踪签收并约定复验时间', source_module: 'crm', priority: 'normal', due_days: 3, customer_value: '高潜客户' },
  { kind: 'work', title: '生产进度周更：意大利 Metalfar 大货', detail: '本周完成成型工序，需更新热处理排期并同步客户', source_module: 'project', priority: 'normal', due_days: 2, customer_value: '成交客户' },
  { kind: 'work', title: '验货安排：波兰 STALPROFIL 首批备货', detail: '客户委托第三方验货，需预约验货日期并准备检验资料', source_module: 'project', priority: 'normal', due_days: 4, customer_value: '成交客户' },
  { kind: 'work', title: '尾款催收：Fitting World 迪拜订单 SO-2026-201 余款', detail: '提单副本已发客户，70% 尾款（USD 3628.80）待收，请跟进客户财务', source_module: 'erp', priority: 'high', due_days: 1, customer_value: '成交客户' },
  { kind: 'work', title: '供应商交期确认：温州龙湾管件', detail: 'DN100 等径三通交期答复为 11 月初，需确认是否影响大货排产', source_module: 'erp', priority: 'normal', due_days: 3, customer_value: '' },
  { kind: 'work', title: '新客户首次触达：乌兹别克斯坦 5 家', detail: '塔什干与安集延 5 家金属贸易商已建档，需发首封开发信', source_module: 'crm', priority: 'normal', due_days: 2, customer_value: '新线索' },
  { kind: 'work', title: '展会筹备：印尼工业展展位设计确认', detail: '展位设计方案需在本周内定稿并提交主办方', source_module: 'project', priority: 'normal', due_days: 5, customer_value: '' },
  { kind: 'work', title: '产品目录更新：补充 EN 1092-1 规格页', detail: '德国与捷克客户要求目录含 EN 标准页，需补充后重发', source_module: 'crm', priority: 'low', due_days: 6, customer_value: '' },

  // ── approval：需要您批 ──
  { kind: 'approval', title: '审批：阿联酋 Stellanox 寄售备货条款', detail: '对方要求寄售 60 天账期，涉及资金占用约 40 万元，请确认是否接受', source_module: 'project', priority: 'high', due_days: 2, customer_value: '战略客户' },
  { kind: 'approval', title: '审批：波兰 STALPROFIL 代理折扣档位', detail: '对方要求年采购 200 吨以上给 8% 折，低于现行价格体系下限，请裁定', source_module: 'crm', priority: 'high', due_days: 3, customer_value: '成交客户' },
  { kind: 'approval', title: '审批：意大利 Metalfar 锁价申请', detail: '304 不锈钢板本月涨约 4%，客户要求锁价三个月，需评估敞口', source_module: 'erp', priority: 'high', due_days: 1, customer_value: '成交客户' },
  { kind: 'approval', title: '审批：STALPROFIL 定金逾期，是否先行备料', detail: 'SO-2026-206 定金逾期未到账，业务申请先放行备料，请确认风险', source_module: 'erp', priority: 'urgent', due_days: 0, customer_value: '关注客户' },
  { kind: 'approval', title: '审批：德国 rff 第三方检测费用', detail: 'TÜV 见证试验报价约 1.8 万元，是否计入本批成本', source_module: 'project', priority: 'normal', due_days: 4, customer_value: '成交客户' },
  { kind: 'approval', title: '审批：迪拜试订单折扣申请', detail: '业务申请在 18% 加价基础上让 2 个点促首单成交，请裁定', source_module: 'erp', priority: 'high', due_days: 1, customer_value: '成交客户' },
  { kind: 'approval', title: '审批：印尼展会预算追加', detail: '展位设计费超预算 1.2 万元，需追加审批', source_module: 'project', priority: 'low', due_days: 5, customer_value: '' },
  { kind: 'approval', title: '审批：印度 Niton 镍合金锁料申请', detail: '镍合金原料需提前 30 天锁料，占用资金约 15 万元', source_module: 'erp', priority: 'normal', due_days: 3, customer_value: '高潜客户' },

  // ── notice：系统提醒 ──
  { kind: 'notice', title: '跟进逾期预警：捷克 3 家客户超 30 天未触达', detail: 'BOHEMIA FITTINGS / STP fittings / KOVAZ.cz 建档后未跟进，建议本周触达', source_module: 'crm', priority: 'high', due_days: -1, customer_value: '待激活' },
  { kind: 'notice', title: '跟进逾期预警：阿布扎比 Atiq Al Dhaheri', detail: '报价发出后 18 天无回复，建议换联系人二次触达', source_module: 'crm', priority: 'high', due_days: -2, customer_value: '高潜客户' },
  { kind: 'notice', title: '汇率波动提醒：USD/CNY 近 7 日波动 1.6%', detail: '现汇 7.09，报价有效期建议由 15 天缩短至 7 天', source_module: 'system', priority: 'normal', due_days: 0, customer_value: '' },
  { kind: 'notice', title: '信用证到单提醒：迪拜试订单 L/C 已开立', detail: '开证行已发证，请核对最迟装运期与单据条款后安排出运', source_module: 'erp', priority: 'urgent', due_days: 1, customer_value: '成交客户' },
  { kind: 'notice', title: '客户资质到期：Schwer Fittings 要求更新证书', detail: '对方要求提供最新版材质证书模板与检测报告，原版已过期', source_module: 'crm', priority: 'normal', due_days: 5, customer_value: '成交客户' },
  { kind: 'notice', title: '库存提醒：DN100 等径三通低于安全库存', detail: '当前库存 320 件，低于安全库存 500 件，建议补单', source_module: 'erp', priority: 'normal', due_days: 2, customer_value: '' },
  { kind: 'notice', title: '客户动态：Van Leeuwen 集团发布年度采购计划', detail: '监测到对方官网更新年度管材采购计划，管件占比提升，建议调整跟进重点', source_module: 'agent', priority: 'high', due_days: 1, customer_value: '框架客户' },
  { kind: 'notice', title: '知识库新增：出口退税与单证专题 12 篇', detail: '知识库自动同步完成，可在报价与单证作业时引用', source_module: 'system', priority: 'low', due_days: 2, customer_value: '' },
  { kind: 'notice', title: '数字员工产出：中东市场开发信已生成 8 封', detail: '针对乌兹别克斯坦 5 家与捷克 3 家的首封开发信已生成待确认', source_module: 'agent', priority: 'normal', due_days: 1, customer_value: '' },
  { kind: 'notice', title: '逾期预警：迪拜试订单验货报告未回传', detail: '第三方验货已完成但报告未回传，影响出运资料齐套', source_module: 'project', priority: 'high', due_days: 0, customer_value: '成交客户' },
];

// ---------------------------------------------------------------------------
// ERP：客户 / 报价单 / 订单（外贸全流程的另一半）
// ---------------------------------------------------------------------------

/** 与「成交层」CRM 客户同名同国，保证演示时名字前后对得上 */
interface SeedPartner {
  key: string;
  name: string;
  country: string;
  contact_name: string;
  contact_email: string;
  currency: string;
  payment_terms: string;
  tax_no: string;
  notes: string;
}

const SEED_PARTNERS: SeedPartner[] = [
  { key: 'fwt', name: 'Fitting World Trading LLC', country: '阿联酋', contact_name: 'Rashid Al Mansoori', contact_email: 'info@fwtradingllc.com', currency: 'USD', payment_terms: '30% 定金 + 70% 见提单副本', tax_no: 'AE-100234567800003', notes: '迪拜管件分销商，首批试单客户（演示值）' },
  { key: 'stellanox', name: 'Stellanox Steel Trading LLC', country: '阿联酋', contact_name: 'Omar Haddad', contact_email: 'sales@stellanoxsteel.com', currency: 'USD', payment_terms: '即期信用证', tax_no: 'AE-100456789100003', notes: '迪拜不锈钢管件库存商（演示值）' },
  { key: 'vanleeuwen', name: 'Van Leeuwen Pipe and Tube Group', country: '荷兰', contact_name: 'Bram de Vries', contact_email: 'vlptg@vanleeuwen.nl', currency: 'EUR', payment_terms: '月结 30 天', tax_no: 'NL001234567B01', notes: '荷兰管材集团，框架协议客户（演示值）' },
  { key: 'rff', name: 'rff Rohr-Flansch-Fitting Handels GmbH', country: '德国', contact_name: 'Stefan Krüger', contact_email: 'rff@rff.de', currency: 'EUR', payment_terms: '30% 定金 + 70% 见提单副本', tax_no: 'DE123456789', notes: '德国法兰专业进口商，DIN 标准（演示值）' },
  { key: 'metalfar', name: 'Metalfar S.r.l.', country: '意大利', contact_name: 'Marco Ferrari', contact_email: 'sales@metalfaritaly.com', currency: 'EUR', payment_terms: '即期信用证', tax_no: 'IT01234567890', notes: '意大利锻钢法兰与管件采购商（演示值）' },
  { key: 'stalprofil', name: 'STALPROFIL S.A.', country: '波兰', contact_name: 'Anna Kowalska', contact_email: 'handel@stalprofil.com.pl', currency: 'EUR', payment_terms: '月结 30 天', tax_no: 'PL6340123456', notes: '波兰管材分销集团，中东欧市场（演示值）' },
];

interface SeedLine {
  product_id: string;
  product_name: string;
  spec_text: string;
  std: string;
  material: string;
  qty: number;
  /** 进价（人民币） */
  unit_cost: number;
  gross_weight_kg: number;
  pack_volume_m3: number;
}

interface SeedQuotation {
  no: string;
  partner: string;
  currency: string;
  incoterm: string;
  port_loading: string;
  port_destination: string;
  payment_terms: string;
  lead_time: string;
  /** 缺省用 MARKUP（18%） */
  markup_percent?: number;
  freight: number;
  status: string;
  days_ago: number;
  valid_days: number;
  notes: string;
  lines: SeedLine[];
}

const SEED_QUOTATIONS: SeedQuotation[] = [
  {
    no: 'QT-20260927-FWT01', partner: 'fwt', currency: 'USD', incoterm: 'FOB',
    port_loading: '上海', port_destination: 'Jebel Ali', payment_terms: '30% 定金 + 70% 见提单副本',
    lead_time: '30 天', markup_percent: 18, freight: 0, status: '已发送', days_ago: 5, valid_days: 15,
    notes: '迪拜客户首批询价，含第三方验货与全套单证（演示值，非实际成交价）',
    lines: [
      { product_id: 'demo-fl-p-02', product_name: '对焊法兰 WN DN80 CL150', spec_text: 'ASME B16.5 Class 150 DN80 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 300, unit_cost: 52, gross_weight_kg: 1320, pack_volume_m3: 1.8 },
      { product_id: 'demo-fl-p-03', product_name: '对焊法兰 WN DN100 CL150', spec_text: 'ASME B16.5 Class 150 DN100 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 200, unit_cost: 78, gross_weight_kg: 1240, pack_volume_m3: 1.6 },
    ],
  },
  {
    no: 'QT-20260927-STX01', partner: 'stellanox', currency: 'USD', incoterm: 'FOB',
    port_loading: '宁波', port_destination: 'Jebel Ali', payment_terms: '即期信用证',
    lead_time: '35 天', markup_percent: 18, freight: 0, status: '草稿', days_ago: 2, valid_days: 15,
    notes: '迪拜库存商备货询价，含常用规格安全库存清单（演示值）',
    lines: [
      { product_id: 'demo-fl-p-05', product_name: '平焊法兰 SO DN100 CL150', spec_text: 'ASME B16.5 Class 150 DN100 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 600, unit_cost: 43, gross_weight_kg: 1980, pack_volume_m3: 2.4 },
      { product_id: 'demo-fl-p-12', product_name: '平焊法兰 SO DN50 CL150', spec_text: 'ASME B16.5 Class 150 DN50 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 800, unit_cost: 21, gross_weight_kg: 1120, pack_volume_m3: 1.5 },
    ],
  },
  {
    no: 'QT-20260927-VLW01', partner: 'vanleeuwen', currency: 'EUR', incoterm: 'CIF',
    port_loading: '上海', port_destination: 'Rotterdam', payment_terms: '月结 30 天',
    lead_time: '40 天', markup_percent: 18, freight: 1200, status: '已发送', days_ago: 8, valid_days: 15,
    notes: '年度框架价格表配套报价，EN 1092-1 标准（演示值）',
    lines: [
      { product_id: 'demo-fl-p-07', product_name: '对焊法兰 DN100 PN16 (EN)', spec_text: 'EN 1092-1 Type 11 DN100 PN16', std: 'EN 1092-1', material: 'P250GH', qty: 500, unit_cost: 88, gross_weight_kg: 3250, pack_volume_m3: 4.2 },
    ],
  },
  {
    no: 'QT-20260927-RFF01', partner: 'rff', currency: 'EUR', incoterm: 'FOB',
    port_loading: '上海', port_destination: 'Hamburg', payment_terms: '30% 定金 + 70% 见提单副本',
    lead_time: '35 天', markup_percent: 18, freight: 0, status: '已确认', days_ago: 12, valid_days: 20,
    notes: '德国客户 DIN 标准法兰，含 EN 10204 3.1 材质证书（演示值）',
    lines: [
      { product_id: 'demo-fl-p-07', product_name: '对焊法兰 DN100 PN16 (EN)', spec_text: 'EN 1092-1 Type 11 DN100 PN16', std: 'EN 1092-1', material: 'P250GH', qty: 260, unit_cost: 88, gross_weight_kg: 1690, pack_volume_m3: 2.2 },
      { product_id: 'demo-fl-p-06', product_name: '盲板法兰 BL DN80 CL150', spec_text: 'ASME B16.5 Class 150 DN80 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 150, unit_cost: 47, gross_weight_kg: 585, pack_volume_m3: 0.8 },
    ],
  },
  {
    no: 'QT-20260927-MTF01', partner: 'metalfar', currency: 'EUR', incoterm: 'CIF',
    port_loading: '宁波', port_destination: 'Genoa', payment_terms: '即期信用证',
    lead_time: '45 天', markup_percent: 18, freight: 900, status: '已确认', days_ago: 20, valid_days: 15,
    notes: '意大利不锈钢对焊管件大货，304/316L（演示值）',
    lines: [
      { product_id: 'demo-fl-p-08', product_name: '90E 长半径弯头 DN100 Sch40', spec_text: 'ASME B16.9 LR 90E DN100 Sch40', std: 'ASME B16.9', material: '304', qty: 420, unit_cost: 96, gross_weight_kg: 3780, pack_volume_m3: 5.1 },
      { product_id: 'demo-fl-p-09', product_name: '等径三通 DN100 Sch40', spec_text: 'ASME B16.9 Tee DN100 Sch40', std: 'ASME B16.9', material: '304', qty: 260, unit_cost: 128, gross_weight_kg: 2600, pack_volume_m3: 3.4 },
      { product_id: 'demo-fl-p-10', product_name: '同心异径管 6"x4" Sch40', spec_text: 'ASME B16.9 Concentric Reducer 6"x4" Sch40', std: 'ASME B16.9', material: '316L', qty: 180, unit_cost: 142, gross_weight_kg: 1620, pack_volume_m3: 2.1 },
    ],
  },
  {
    no: 'QT-20260927-SPF01', partner: 'stalprofil', currency: 'EUR', incoterm: 'FOB',
    port_loading: '上海', port_destination: 'Gdansk', payment_terms: '月结 30 天',
    lead_time: '35 天', markup_percent: 18, freight: 0, status: '草稿', days_ago: 1, valid_days: 15,
    notes: '波兰中东欧市场联合推广配套报价（演示值）',
    lines: [
      { product_id: 'demo-fl-p-05', product_name: '平焊法兰 SO DN100 CL150', spec_text: 'ASME B16.5 Class 150 DN100 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 900, unit_cost: 43, gross_weight_kg: 2970, pack_volume_m3: 3.6 },
      { product_id: 'demo-fl-p-01', product_name: '对焊法兰 WN DN50 CL150', spec_text: 'ASME B16.5 Class 150 DN50 A105 RF', std: 'ASME B16.5', material: 'A105', qty: 700, unit_cost: 36, gross_weight_kg: 1890, pack_volume_m3: 2.8 },
    ],
  },
];

interface SeedOrder {
  no: string;
  partner: string;
  currency: string;
  incoterm: string;
  status: string;
  /** 从哪张报价单转来的（可选） */
  from_quote?: string;
  days_ago: number;
  delivery_days: number;
  notes: string;
  lines: { product_id: string; product_name: string; qty: number; unit_price: number }[];
}

const SEED_ORDERS: SeedOrder[] = [
  {
    no: 'SO-2026-201', partner: 'fwt', currency: 'USD', incoterm: 'FOB', status: '已发货',
    from_quote: 'QT-20260927-FWT01', days_ago: 30, delivery_days: 10,
    notes: '迪拜首批试订单，已订 40HQ 舱位（演示值）',
    lines: [
      { product_id: 'demo-fl-p-02', product_name: '对焊法兰 WN DN80 CL150', qty: 300, unit_price: 8.64 },
      { product_id: 'demo-fl-p-03', product_name: '对焊法兰 WN DN100 CL150', qty: 200, unit_price: 12.96 },
    ],
  },
  {
    no: 'SO-2026-202', partner: 'rff', currency: 'EUR', incoterm: 'FOB', status: '生产中',
    from_quote: 'QT-20260927-RFF01', days_ago: 18, delivery_days: 25,
    notes: '德国 DIN 标准法兰，含 3.1 材质证书（演示值）',
    lines: [
      { product_id: 'demo-fl-p-07', product_name: '对焊法兰 DN100 PN16 (EN)', qty: 260, unit_price: 13.40 },
      { product_id: 'demo-fl-p-06', product_name: '盲板法兰 BL DN80 CL150', qty: 150, unit_price: 7.16 },
    ],
  },
  {
    no: 'SO-2026-203', partner: 'metalfar', currency: 'EUR', incoterm: 'CIF', status: '生产中',
    from_quote: 'QT-20260927-MTF01', days_ago: 26, delivery_days: 30,
    notes: '意大利不锈钢管件大货，约 8 吨（演示值）',
    lines: [
      { product_id: 'demo-fl-p-08', product_name: '90E 长半径弯头 DN100 Sch40', qty: 420, unit_price: 14.62 },
      { product_id: 'demo-fl-p-09', product_name: '等径三通 DN100 Sch40', qty: 260, unit_price: 19.49 },
      { product_id: 'demo-fl-p-10', product_name: '同心异径管 6"x4" Sch40', qty: 180, unit_price: 21.62 },
    ],
  },
  {
    no: 'SO-2026-204', partner: 'vanleeuwen', currency: 'EUR', incoterm: 'CIF', status: '已确认',
    from_quote: 'QT-20260927-VLW01', days_ago: 6, delivery_days: 40,
    notes: '荷兰框架协议项下首单（演示值）',
    lines: [
      { product_id: 'demo-fl-p-07', product_name: '对焊法兰 DN100 PN16 (EN)', qty: 500, unit_price: 13.40 },
    ],
  },
  {
    no: 'SO-2026-205', partner: 'stellanox', currency: 'USD', incoterm: 'FOB', status: '已确认',
    days_ago: 3, delivery_days: 35,
    notes: '迪拜库存商备货首单（演示值）',
    lines: [
      { product_id: 'demo-fl-p-05', product_name: '平焊法兰 SO DN100 CL150', qty: 600, unit_price: 7.14 },
      { product_id: 'demo-fl-p-12', product_name: '平焊法兰 SO DN50 CL150', qty: 800, unit_price: 3.49 },
    ],
  },
  {
    no: 'SO-2026-206', partner: 'stalprofil', currency: 'EUR', incoterm: 'FOB', status: '已确认',
    days_ago: 2, delivery_days: 35,
    notes: '波兰中东欧市场首单（演示值）',
    lines: [
      { product_id: 'demo-fl-p-05', product_name: '平焊法兰 SO DN100 CL150', qty: 900, unit_price: 6.55 },
      { product_id: 'demo-fl-p-01', product_name: '对焊法兰 WN DN50 CL150', qty: 700, unit_price: 5.48 },
    ],
  },
  {
    no: 'SO-2026-207', partner: 'fwt', currency: 'USD', incoterm: 'CIF', status: '已完成',
    days_ago: 95, delivery_days: -60,
    notes: '迪拜客户前序小单，已结清（演示值）',
    lines: [
      { product_id: 'demo-fl-p-01', product_name: '对焊法兰 WN DN50 CL150', qty: 400, unit_price: 5.98 },
      { product_id: 'demo-fl-p-02', product_name: '对焊法兰 WN DN80 CL150', qty: 250, unit_price: 8.64 },
    ],
  },
  {
    no: 'SO-2026-208', partner: 'metalfar', currency: 'EUR', incoterm: 'FOB', status: '已完成',
    days_ago: 120, delivery_days: -85,
    notes: '意大利客户前序订单，已结清（演示值）',
    lines: [
      { product_id: 'demo-fl-p-08', product_name: '90E 长半径弯头 DN100 Sch40', qty: 300, unit_price: 14.62 },
    ],
  },
];

// ---------------------------------------------------------------------------

function isoDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

/** 售价 = 进价 / 汇率 × (1 + 加价率)，保留 2 位（口径：进价 → 售价加价 18%） */
function salePrice(unitCostCny: number, currency: string, markupPercent: number): number {
  const rate = RATE[currency] ?? RATE.USD;
  return Math.round((unitCostCny / rate) * (1 + markupPercent / 100) * 100) / 100;
}

/** 按名称找 CRM 现有客户；找不到返回 null（不报错、不新造） */
function findCustomerId(
  db: ReturnType<typeof getDb>,
  userId: string,
  name: string,
): string | null {
  const row = db
    .prepare(
      'SELECT id FROM crm_customers WHERE owner_user_id = ? AND name = ? AND deleted_at IS NULL LIMIT 1',
    )
    .get(userId, name) as { id: string } | undefined;
  return row?.id ?? null;
}

export interface SeedResult {
  seeded: boolean;
  customers: number;
  projects: number;
  proposals: number;
  partners: number;
  quotations: number;
  orders: number;
  message: string;
}

export function seedDemoBusinessData(userId: string, force: boolean): SeedResult {
  const db = getDb();
  const existing = db
    .prepare('SELECT COUNT(*) AS n FROM biz_projects WHERE owner_user_id = ? AND is_demo = 1')
    .get(userId) as { n: number };

  const empty: SeedResult = {
    seeded: false, customers: 0, projects: 0, proposals: 0,
    partners: 0, quotations: 0, orders: 0,
    message: '演示数据已存在（如需重置请使用 force=1）',
  };
  if (existing.n > 0 && !force) return empty;

  if (force) {
    db.prepare('DELETE FROM biz_projects WHERE owner_user_id = ? AND is_demo = 1').run(userId);
    db.prepare('DELETE FROM biz_proposals WHERE owner_user_id = ? AND is_demo = 1').run(userId);
    const demoPartners = db
      .prepare("SELECT id FROM erp_partners WHERE owner_user_id = ? AND is_demo = 1 AND id LIKE 'demo-ex-%'")
      .all(userId) as { id: string }[];
    for (const p of demoPartners) {
      db.prepare('DELETE FROM erp_order_lines WHERE order_id IN (SELECT id FROM erp_orders WHERE partner_id = ?)').run(p.id);
      db.prepare('DELETE FROM erp_orders WHERE partner_id = ?').run(p.id);
      db.prepare('DELETE FROM erp_quotation_lines WHERE quotation_id IN (SELECT id FROM erp_quotations WHERE partner_id = ?)').run(p.id);
      db.prepare('DELETE FROM erp_quotations WHERE partner_id = ?').run(p.id);
      db.prepare('DELETE FROM erp_partners WHERE id = ?').run(p.id);
    }
  }

  // ── 1. ERP 客户（与成交层 CRM 客户同名同国）──
  const partnerIds: Record<string, string> = {};
  const insertPartner = db.prepare(
    `INSERT INTO erp_partners (
      id, owner_user_id, name, partner_type, contact_name, contact_email,
      country, currency, payment_terms, notes, tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  SEED_PARTNERS.forEach((p, i) => {
    const id = `demo-ex-pt-${p.key}`;
    partnerIds[p.key] = id;
    insertPartner.run(
      id, userId, p.name, '客户', p.contact_name, p.contact_email,
      p.country, p.currency, p.payment_terms, p.notes,
      JSON.stringify(['演示数据', '出口客户']), 1,
      isoDaysAgo(200 - i * 10), new Date().toISOString(),
    );
  });

  // ── 2. 报价单 ──
  const insertQuote = db.prepare(
    `INSERT INTO erp_quotations (
      id, owner_user_id, quote_no, partner_id, quote_date, valid_until,
      incoterm, port_loading, port_destination, currency, exchange_rate,
      markup_percent, freight_amount, payment_terms, lead_time, status,
      notes, total_amount, total_gross_weight_kg, total_pack_volume_m3,
      tags, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const insertQuoteLine = db.prepare(
    `INSERT INTO erp_quotation_lines (
      id, quotation_id, product_id, product_name, spec_text, std, material,
      unit, qty, unit_cost, cost_currency, unit_price,
      line_gross_weight_kg, line_pack_volume_m3, sort_order, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const quoteIds: Record<string, string> = {};
  for (const q of SEED_QUOTATIONS) {
    const id = randomUUID();
    quoteIds[q.no] = id;
    const rate = RATE[q.currency] ?? RATE.USD;
    const markup = q.markup_percent ?? MARKUP;
    let total = 0, grossW = 0, vol = 0;
    q.lines.forEach((l, idx) => {
      const unitPrice = salePrice(l.unit_cost, q.currency, markup);
      total += unitPrice * l.qty;
      grossW += l.gross_weight_kg;
      vol += l.pack_volume_m3;
      insertQuoteLine.run(
        randomUUID(), id, l.product_id, l.product_name, l.spec_text, l.std, l.material,
        '件', l.qty, l.unit_cost, 'CNY', unitPrice,
        l.gross_weight_kg, l.pack_volume_m3, idx,
        isoDaysAgo(q.days_ago), new Date().toISOString(),
      );
    });
    const quoteDate = isoDaysAgo(q.days_ago).slice(0, 10);
    insertQuote.run(
      id, userId, q.no, partnerIds[q.partner] ?? null, quoteDate,
      isoDaysFromNow(q.valid_days),
      q.incoterm, q.port_loading, q.port_destination, q.currency, rate,
      markup, q.freight, q.payment_terms, q.lead_time, q.status,
      q.notes, Math.round((total + q.freight) * 100) / 100,
      Math.round(grossW * 100) / 100, Math.round(vol * 100) / 100,
      JSON.stringify(['演示数据']), 1,
      isoDaysAgo(q.days_ago), new Date().toISOString(),
    );
  }

  // ── 3. 订单 ──
  const insertOrder = db.prepare(
    `INSERT INTO erp_orders (
      id, owner_user_id, order_no, partner_id, order_date, delivery_date,
      incoterm, currency, status, total_amount, notes, tags, is_demo,
      created_at, updated_at, source_trade_order_id
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const insertOrderLine = db.prepare(
    `INSERT INTO erp_order_lines (
      id, order_id, product_id, product_name, qty, unit_price, amount,
      sort_order, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  );
  for (const o of SEED_ORDERS) {
    const id = `demo-ex-so-${o.no.slice(-3)}`;
    let total = 0;
    o.lines.forEach((l, idx) => {
      const amount = Math.round(l.unit_price * l.qty * 100) / 100;
      total += amount;
      insertOrderLine.run(
        randomUUID(), id, l.product_id, l.product_name, l.qty, l.unit_price, amount,
        idx, isoDaysAgo(o.days_ago), new Date().toISOString(),
      );
    });
    insertOrder.run(
      id, userId, o.no, partnerIds[o.partner] ?? null,
      isoDaysAgo(o.days_ago).slice(0, 10), isoDaysFromNow(o.delivery_days),
      o.incoterm, o.currency, o.status, Math.round(total * 100) / 100,
      o.notes, JSON.stringify(['演示数据']), 1,
      isoDaysAgo(o.days_ago), new Date().toISOString(), null,
    );
  }

  // ── 4. 项目（挂 CRM 现有客户）──
  const insertProject = db.prepare(
    `INSERT INTO biz_projects (
      id, owner_user_id, name, customer_id, stage, owner_person,
      plan_start, plan_end, deliverables, status, acceptance_milestones,
      risk_notes, attachments, task_list, proposal_ids, is_demo,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const projectIds: Record<string, string> = {};
  let linkedCustomers = 0;
  for (const p of SEED_PROJECTS) {
    const cid = findCustomerId(db, userId, p.customer);
    if (cid) linkedCustomers += 1;
    const id = randomUUID();
    projectIds[p.name] = id;
    insertProject.run(
      id, userId, p.name, cid, p.stage, p.owner_person,
      isoDaysFromNow(p.plan_start_days), isoDaysFromNow(p.plan_end_days),
      p.deliverables, p.status, p.acceptance_milestones, p.risk_notes,
      JSON.stringify([]), JSON.stringify(p.task_list), JSON.stringify([]), 1,
      isoDaysAgo(Math.abs(p.plan_start_days)), new Date().toISOString(),
    );
  }

  // ── 5. 方案（挂 CRM 客户 + 项目）──
  const insertProposal = db.prepare(
    `INSERT INTO biz_proposals (
      id, owner_user_id, name, industry, customer_type, version,
      content, quote, tags, related_project_id, related_customer_id,
      file_path, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  SEED_PROPOSALS.forEach((prop, i) => {
    const cid = prop.customer ? findCustomerId(db, userId, prop.customer) : null;
    insertProposal.run(
      randomUUID(), userId, prop.name, prop.industry, prop.customer_type,
      prop.version, prop.content, prop.quote, JSON.stringify(prop.tags),
      prop.project ? projectIds[prop.project] ?? null : null,
      cid, '', 1,
      isoDaysAgo(45 - i * 4), new Date().toISOString(),
    );
  });

  return {
    seeded: true,
    customers: linkedCustomers,
    projects: SEED_PROJECTS.length,
    proposals: SEED_PROPOSALS.length,
    partners: SEED_PARTNERS.length,
    quotations: SEED_QUOTATIONS.length,
    orders: SEED_ORDERS.length,
    message:
      `已写入演示数据：挂接 CRM 客户 ${linkedCustomers} 家、项目 ${SEED_PROJECTS.length} 个、` +
      `方案 ${SEED_PROPOSALS.length} 份、ERP 客户 ${SEED_PARTNERS.length} 家、` +
      `报价单 ${SEED_QUOTATIONS.length} 张、订单 ${SEED_ORDERS.length} 张（均为演示值）`,
  };
}

// ---------------------------------------------------------------------------
// 待办事项中心演示种子数据
// ---------------------------------------------------------------------------

export function seedDemoTodoData(userId: string, force = false): void {
  const db = getDb();
  const existing = db
    .prepare('SELECT COUNT(*) AS n FROM biz_todos WHERE owner_user_id = ? AND is_demo = 1')
    .get(userId) as { n: number };
  // force：重铺演示待办。改了文案后必须能覆盖，否则旧文案会一直留在页面上。
  if (force) {
    db.prepare('DELETE FROM biz_todos WHERE owner_user_id = ? AND is_demo = 1').run(userId);
  } else if (existing.n > 0) return;

  const insert = db.prepare(
    `INSERT INTO biz_todos (
      id, owner_user_id, kind, title, detail, source_module,
      priority, due_at, customer_value, is_demo, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  for (const t of SEED_TODOS) {
    insert.run(
      randomUUID(), userId, t.kind, t.title, t.detail, t.source_module,
      t.priority, new Date(Date.now() + t.due_days * 86_400_000).toISOString(),
      t.customer_value, 1, new Date().toISOString(), new Date().toISOString(),
    );
  }
}

// ---------------------------------------------------------------------------
// 外贸订单中心：询盘 → 报价 → 样品 → 订单 → 里程碑 / 出运 / 回款 / 单证
//
// 这几张表此前全空。而 /orders 页面在「真实模式」下会把前端内置演示数据清空、
// 改从接口取数（trade-order-demo.ts 的 spliceInPlace），所以那一页打开是**空列表**。
// 这里按 CRM 现有客户补全整条链，customer_id 直接指向真实 CRM 客户，
// 订单中心即按 customer_id 关联出客户名与国别，与 CRM / ERP 口径一致。
//
// 订单号与 erp_orders 一一对应（SO-2026-201..208），并回填 erp_order_id，
// 演示时「订单中心 → 推送 ERP」是同一条业务事实，不是两套账。
// ---------------------------------------------------------------------------

/** 十节点（顺序与前端 MILESTONES 一致） */
const MS_NAMES = ['合同确认', '定金', '备料', '生产', '质检', '尾款', '订舱', '报关', '出运', '签收'];
/** 里程碑计划间隔（相对订单日的比例位置，0..1 映射到 订单日 → 交期+10 天） */
const MS_POS = [0, 0.08, 0.16, 0.26, 0.4, 0.48, 0.56, 0.64, 0.72, 1];

interface TradeOrderSeed {
  no: string;
  customer: string;
  currency: string;
  amount: number;
  incoterm: string;
  payment_term: string;
  status: string;
  order_date: string;
  ship_date: string;
  /** 对应 erp_orders.id（无则 null） */
  erp_order_id: string | null;
  /** 前 N 个里程碑已完成 */
  done: number;
  /** 强制未完成的里程碑下标（如「尾款」未收时不要标成已完成） */
  skipMs?: number[];
  customer_po: string;
  remark: string;
  items: { name: string; qty: number; price: number }[];
  /** 定金是否已收 */
  deposit_paid: boolean;
  /** 尾款是否已收 */
  balance_paid: boolean;
  /** 定金逾期（未收且已过账期） */
  deposit_overdue?: boolean;
}

const TRADE_ORDERS_SEED: TradeOrderSeed[] = [
  {
    no: 'SO-2026-201', customer: 'Fitting World Trading LLC', currency: 'USD', amount: 5184,
    incoterm: 'FOB 上海', payment_term: 'T/T 30% 定金 + 70% 见提单副本', status: '已出运',
    order_date: '2026-08-28', ship_date: '2026-10-07', erp_order_id: 'demo-ex-so-201', done: 9,
    // 已出运但 70% 尾款未到账：货物节点全通，「尾款」节点必须为空，
    // 否则履约页显示「尾款已完成」而回款页显示未收，自相矛盾。
    skipMs: [5],
    customer_po: 'FWT-PO-2608-114', remark: '迪拜首批试订单，已订 40HQ，报关资料齐套（演示值）',
    items: [
      { name: '对焊法兰 WN DN80 CL150', qty: 300, price: 8.64 },
      { name: '对焊法兰 WN DN100 CL150', qty: 200, price: 12.96 },
    ],
    deposit_paid: true, balance_paid: false,
  },
  {
    no: 'SO-2026-202', customer: 'rff Rohr-Flansch-Fitting Handels GmbH', currency: 'EUR', amount: 4558,
    incoterm: 'FOB 上海', payment_term: 'T/T 30% 定金 + 70% 见提单副本', status: '履约中',
    order_date: '2026-09-09', ship_date: '2026-10-22', erp_order_id: 'demo-ex-so-202', done: 3,
    customer_po: 'RFF-2609-0071', remark: '德国 DIN 标准法兰，含 EN 10204 3.1 材质证书（演示值）',
    items: [
      { name: '对焊法兰 DN100 PN16 (EN)', qty: 260, price: 13.4 },
      { name: '盲板法兰 BL DN80 CL150', qty: 150, price: 7.16 },
    ],
    deposit_paid: true, balance_paid: false,
  },
  {
    no: 'SO-2026-203', customer: 'Metalfar S.r.l.', currency: 'EUR', amount: 15099.4,
    incoterm: 'CIF 宁波', payment_term: '即期不可撤销信用证', status: '履约中',
    order_date: '2026-09-01', ship_date: '2026-10-27', erp_order_id: 'demo-ex-so-203', done: 3,
    customer_po: 'MTF-2026-0433', remark: '意大利不锈钢对焊管件大货，约 8 吨，含探伤报告（演示值）',
    items: [
      { name: '90E 长半径弯头 DN100 Sch40', qty: 420, price: 14.62 },
      { name: '等径三通 DN100 Sch40', qty: 260, price: 19.49 },
      { name: '同心异径管 6"x4" Sch40', qty: 180, price: 21.62 },
    ],
    deposit_paid: true, balance_paid: false,
  },
  {
    no: 'SO-2026-204', customer: 'Van Leeuwen Pipe and Tube Group', currency: 'EUR', amount: 6700,
    incoterm: 'CIF 上海', payment_term: '月结 30 天', status: '待定金',
    order_date: '2026-09-21', ship_date: '2026-11-06', erp_order_id: 'demo-ex-so-204', done: 1,
    customer_po: 'VLPTG-PO-88120', remark: '荷兰框架协议项下首单，EN 1092-1 标准（演示值）',
    items: [{ name: '对焊法兰 DN100 PN16 (EN)', qty: 500, price: 13.4 }],
    deposit_paid: false, balance_paid: false,
  },
  {
    no: 'SO-2026-205', customer: 'Stellanox Steel Trading LLC', currency: 'USD', amount: 7076,
    incoterm: 'FOB 宁波', payment_term: '即期信用证', status: '待定金',
    order_date: '2026-09-24', ship_date: '2026-11-01', erp_order_id: 'demo-ex-so-205', done: 1,
    customer_po: 'STX-PO-2609-22', remark: '迪拜库存商备货首单，常用规格（演示值）',
    items: [
      { name: '平焊法兰 SO DN100 CL150', qty: 600, price: 7.14 },
      { name: '平焊法兰 SO DN50 CL150', qty: 800, price: 3.49 },
    ],
    deposit_paid: false, balance_paid: false,
  },
  {
    no: 'SO-2026-206', customer: 'STALPROFIL S.A.', currency: 'EUR', amount: 9731,
    incoterm: 'FOB 上海', payment_term: '月结 30 天', status: '待定金',
    order_date: '2026-09-25', ship_date: '2026-11-01', erp_order_id: 'demo-ex-so-206', done: 1,
    customer_po: 'SPF-ZAM-2609-118', remark: '波兰中东欧市场首单，等待定金到账（演示值）',
    items: [
      { name: '平焊法兰 SO DN100 CL150', qty: 900, price: 6.55 },
      { name: '对焊法兰 WN DN50 CL150', qty: 700, price: 5.48 },
    ],
    deposit_paid: false, balance_paid: false, deposit_overdue: true,
  },
  {
    no: 'SO-2026-207', customer: 'Fitting World Trading LLC', currency: 'USD', amount: 4552,
    incoterm: 'CIF 上海', payment_term: 'T/T 全款', status: '已完成',
    order_date: '2026-06-24', ship_date: '2026-07-29', erp_order_id: 'demo-ex-so-207', done: 10,
    customer_po: 'FWT-PO-2606-088', remark: '迪拜客户前序订单，已结清（演示值）',
    items: [
      { name: '对焊法兰 WN DN50 CL150', qty: 400, price: 5.98 },
      { name: '对焊法兰 WN DN80 CL150', qty: 250, price: 8.64 },
    ],
    deposit_paid: true, balance_paid: true,
  },
  {
    no: 'SO-2026-208', customer: 'Metalfar S.r.l.', currency: 'EUR', amount: 4386,
    incoterm: 'FOB 宁波', payment_term: '即期信用证', status: '已完成',
    order_date: '2026-05-30', ship_date: '2026-07-04', erp_order_id: 'demo-ex-so-208', done: 10,
    customer_po: 'MTF-2026-0288', remark: '意大利客户前序订单，已结清（演示值）',
    items: [{ name: '90E 长半径弯头 DN100 Sch40', qty: 300, price: 14.62 }],
    deposit_paid: true, balance_paid: true,
  },
  {
    no: 'SO-2026-209', customer: 'Niton Metal and Alloys', currency: 'USD', amount: 9200,
    incoterm: 'FOB 上海', payment_term: 'T/T 30% 定金 + 70% 见提单副本', status: '待确认',
    order_date: '2026-09-26', ship_date: '2026-11-20', erp_order_id: null, done: 0,
    customer_po: '', remark: '印度镍合金法兰试样通过后的小批量试单，待客户回签（演示值）',
    items: [
      { name: '镍合金对焊法兰 DN80 CL300', qty: 60, price: 108.0 },
      { name: '双相钢对焊法兰 DN100 CL150', qty: 80, price: 41.5 },
    ],
    deposit_paid: false, balance_paid: false,
  },
  {
    no: 'SO-2026-210', customer: 'PT Sarana Teknik Wiratama', currency: 'USD', amount: 6400,
    incoterm: 'FOB 宁波', payment_term: 'T/T 30% 定金 + 70% 见提单副本', status: '草稿',
    order_date: '2026-09-27', ship_date: '2026-11-25', erp_order_id: null, done: 0,
    customer_po: '', remark: '印尼展会前意向单草稿，条款待确认（演示值）',
    items: [
      { name: '平焊法兰 SO DN80 CL150', qty: 700, price: 5.2 },
      { name: '等径三通 DN80 Sch40', qty: 220, price: 13.9 },
    ],
    deposit_paid: false, balance_paid: false,
  },
];

interface TradeInquirySeed {
  no: string;
  customer: string;
  title: string;
  qty: string;
  source: string;
  status: string;
  daysAgo: number;
  remark: string;
  /** 关联的贸易订单号（已转订单） */
  to_order?: string;
}

const TRADE_INQUIRIES_SEED: TradeInquirySeed[] = [
  { no: 'INQ-2026-101', customer: 'Fitting World Trading LLC', title: 'ASME B16.5 对焊法兰 DN80 / DN100', qty: '500 件', source: '开发信', status: '已转订单', daysAgo: 42, remark: '客户首询，要求第三方验货与全套单证', to_order: 'SO-2026-201' },
  { no: 'INQ-2026-102', customer: 'rff Rohr-Flansch-Fitting Handels GmbH', title: 'EN 1092-1 Type 11 法兰 DN100 PN16', qty: '410 件', source: '开发信', status: '已转订单', daysAgo: 30, remark: '要求 EN 10204 3.1 材质证书', to_order: 'SO-2026-202' },
  { no: 'INQ-2026-103', customer: 'Metalfar S.r.l.', title: '不锈钢对焊管件 90E / 三通 / 异径管', qty: '860 件', source: '开发信', status: '已转订单', daysAgo: 34, remark: '304/316L，约 8 吨，含探伤', to_order: 'SO-2026-203' },
  { no: 'INQ-2026-104', customer: 'Van Leeuwen Pipe and Tube Group', title: 'EN 1092-1 法兰年度框架询价', qty: '500 件', source: '开发信', status: '已转订单', daysAgo: 28, remark: '框架协议项下首单', to_order: 'SO-2026-204' },
  { no: 'INQ-2026-105', customer: 'Stellanox Steel Trading LLC', title: '常规规格备货询价 SO 法兰', qty: '1400 件', source: '开发信', status: '已转订单', daysAgo: 18, remark: '客户倾向寄售 60 天，条款另议', to_order: 'SO-2026-205' },
  { no: 'INQ-2026-106', customer: 'STALPROFIL S.A.', title: '中东欧市场常规规格询价', qty: '1600 件', source: '开发信', status: '已转订单', daysAgo: 22, remark: '同时洽谈年度折扣档位', to_order: 'SO-2026-206' },
  { no: 'INQ-2026-107', customer: 'Fitting World Trading LLC', title: 'WN 法兰 DN50 / DN80 小批试单', qty: '650 件', source: '老客户复购', status: '已转订单', daysAgo: 95, remark: '前序订单，已结清', to_order: 'SO-2026-207' },
  { no: 'INQ-2026-108', customer: 'Metalfar S.r.l.', title: '90E 弯头 DN100 Sch40 试单', qty: '300 件', source: '老客户复购', status: '已转订单', daysAgo: 120, remark: '首单试样，质量反馈良好', to_order: 'SO-2026-208' },
  { no: 'INQ-2026-109', customer: 'Niton Metal and Alloys', title: '镍合金 / 双相钢法兰小批量', qty: '140 件', source: '开发信', status: '已报价', daysAgo: 16, remark: '试样件已寄出，等待复验后转单' },
  { no: 'INQ-2026-110', customer: 'PT Sarana Teknik Wiratama', title: '印尼展会意向询价', qty: '920 件', source: '展会', status: '跟进中', daysAgo: 20, remark: '展会前意向单，条款待确认' },
  { no: 'INQ-2026-111', customer: 'Atiq Al Dhaheri & Co. LLC (Aadtra)', title: '油气项目配套法兰询价', qty: '600 件', source: '开发信', status: '已报价', daysAgo: 25, remark: '报价发出 18 天未回复，需二次触达' },
  { no: 'INQ-2026-112', customer: 'Deep Sea Pipes and Fittings Trading LLC', title: '海工用非标管件小批量', qty: '120 件', source: '开发信', status: '跟进中', daysAgo: 15, remark: '非标规格，正在核价' },
  { no: 'INQ-2026-113', customer: 'KOVAZ.cz s.r.o.', title: '管件需求摸底', qty: '—', source: '开发信', status: '已丢失', daysAgo: 20, remark: '客户实为加工厂，管件需求有限，暂缓' },
  { no: 'INQ-2026-114', customer: 'BIRLA CARBON (THAILAND) PUBLIC COMPANY LIMITED', title: 'HS730793 管件年度需求', qty: '待确认', source: '海关数据', status: '新建', daysAgo: 1, remark: '海关数据挖掘，高价值终端，待专人跟进' },
];

interface TradeQuotationSeed {
  no: string;
  customer: string;
  currency: string;
  amount: number;
  status: string;
  valid_until: string;
  daysAgo: number;
  inquiry?: string;
  to_order?: string;
}

const TRADE_QUOTATIONS_SEED: TradeQuotationSeed[] = [
  { no: 'QT-20260927-FWT01', customer: 'Fitting World Trading LLC', currency: 'USD', amount: 5184, status: '已接受', valid_until: '2026-10-07', daysAgo: 35, inquiry: 'INQ-2026-101', to_order: 'SO-2026-201' },
  { no: 'QT-20260927-RFF01', customer: 'rff Rohr-Flansch-Fitting Handels GmbH', currency: 'EUR', amount: 4558, status: '已接受', valid_until: '2026-10-15', daysAgo: 20, inquiry: 'INQ-2026-102', to_order: 'SO-2026-202' },
  { no: 'QT-20260927-MTF01', customer: 'Metalfar S.r.l.', currency: 'EUR', amount: 15099.4, status: '已接受', valid_until: '2026-10-05', daysAgo: 30, inquiry: 'INQ-2026-103', to_order: 'SO-2026-203' },
  { no: 'QT-20260927-VLW01', customer: 'Van Leeuwen Pipe and Tube Group', currency: 'EUR', amount: 6700, status: '已接受', valid_until: '2026-10-10', daysAgo: 20, inquiry: 'INQ-2026-104', to_order: 'SO-2026-204' },
  { no: 'QT-20260927-STX01', customer: 'Stellanox Steel Trading LLC', currency: 'USD', amount: 7076, status: '已接受', valid_until: '2026-10-10', daysAgo: 10, inquiry: 'INQ-2026-105', to_order: 'SO-2026-205' },
  { no: 'QT-20260927-SPF01', customer: 'STALPROFIL S.A.', currency: 'EUR', amount: 9731, status: '已接受', valid_until: '2026-10-10', daysAgo: 12, inquiry: 'INQ-2026-106', to_order: 'SO-2026-206' },
  { no: 'QT-20260927-RFF02', customer: 'rff Rohr-Flansch-Fitting Handels GmbH', currency: 'EUR', amount: 5506, status: '已发送', valid_until: '2026-10-04', daysAgo: 5, inquiry: 'INQ-2026-102' },
  { no: 'QT-20260927-NTN01', customer: 'Niton Metal and Alloys', currency: 'USD', amount: 9200, status: '已发送', valid_until: '2026-10-06', daysAgo: 8, inquiry: 'INQ-2026-109' },
  { no: 'QT-20260927-ADT01', customer: 'Atiq Al Dhaheri & Co. LLC (Aadtra)', currency: 'USD', amount: 4860, status: '已发送', valid_until: '2026-09-30', daysAgo: 18, inquiry: 'INQ-2026-111' },
  { no: 'QT-20260927-SCH01', customer: 'Schwer Fittings s.r.o.', currency: 'EUR', amount: 3120, status: '待审批', valid_until: '2026-10-12', daysAgo: 6 },
  { no: 'QT-20260927-STR01', customer: 'Star Technofit Trading L.L.C.', currency: 'USD', amount: 2280, status: '已过期', valid_until: '2026-09-20', daysAgo: 26 },
];

interface TradeSampleSeed {
  customer: string;
  name: string;
  qty: string;
  courier: string;
  tracking_no: string;
  status: string;
  daysAgo: number;
  sent_days_ago?: number;
  received_days_ago?: number;
  feedback?: string;
  inquiry?: string;
}

const TRADE_SAMPLES_SEED: TradeSampleSeed[] = [
  { customer: 'Niton Metal and Alloys', name: '镍合金对焊法兰 DN80 CL300 试样', qty: '4', courier: 'DHL', tracking_no: 'DHL-8842013577', status: '已寄出', daysAgo: 10, sent_days_ago: 3, inquiry: 'INQ-2026-109' },
  { customer: 'Van Leeuwen Pipe and Tube Group', name: 'EN 1092-1 Type 11 法兰打样件 DN100 PN16', qty: '6', courier: 'DHL', tracking_no: 'DHL-8841990321', status: '已签收', daysAgo: 20, sent_days_ago: 12, received_days_ago: 8, feedback: '客户已签收，技术部正在做尺寸复验', inquiry: 'INQ-2026-104' },
  { customer: 'rff Rohr-Flansch-Fitting Handels GmbH', name: 'DIN 法兰样品套件（含 3.1 证书）', qty: '8', courier: 'FedEx', tracking_no: 'FX-7712004482', status: '已反馈', daysAgo: 26, sent_days_ago: 18, received_days_ago: 14, feedback: '客户反馈表面处理需按 DIN 规范调整，已在生产交底', inquiry: 'INQ-2026-102' },
  { customer: 'Schwer Fittings s.r.o.', name: '管件样品（含 CE 文件包）', qty: '5', courier: '', tracking_no: '', status: '申请中', daysAgo: 2 },
  { customer: 'Metalfar S.r.l.', name: '90E 弯头 DN100 Sch40 试样', qty: '3', courier: 'DHL', tracking_no: 'DHL-8840551209', status: '已转订单', daysAgo: 40, sent_days_ago: 34, received_days_ago: 30, feedback: '试样通过，客户已下大货订单 SO-2026-203', inquiry: 'INQ-2026-103' },
];

/** 单证清单（按订单状态生成齐套度） */
const DOC_TYPES = ['商业发票', '装箱单', '提单', '报关资料', '原产地证'];

export interface TradeSeedResult {
  inquiries: number;
  quotations: number;
  samples: number;
  orders: number;
  milestones: number;
  shipments: number;
  receivables: number;
  documents: number;
  events: number;
}

export function seedDemoTradeData(userId: string, force: boolean): TradeSeedResult {
  const db = getDb();
  const zero: TradeSeedResult = {
    inquiries: 0, quotations: 0, samples: 0, orders: 0,
    milestones: 0, shipments: 0, receivables: 0, documents: 0, events: 0,
  };
  const existing = db
    .prepare("SELECT COUNT(*) AS n FROM trade_sales_orders WHERE owner_user_id = ? AND id LIKE 'demo-trade-%'")
    .get(userId) as { n: number };
  if (existing.n > 0 && !force) return zero;

  if (force) {
    const orderIds = (
      db.prepare("SELECT id FROM trade_sales_orders WHERE owner_user_id = ? AND id LIKE 'demo-trade-%'").all(userId) as { id: string }[]
    ).map((r) => r.id);
    for (const oid of orderIds) {
      for (const t of ['trade_order_milestones', 'trade_shipments', 'trade_receivables', 'trade_order_documents', 'trade_order_events']) {
        db.prepare(`DELETE FROM ${t} WHERE order_id = ?`).run(oid);
      }
    }
    db.prepare("DELETE FROM trade_sales_orders WHERE owner_user_id = ? AND id LIKE 'demo-trade-%'").run(userId);
    db.prepare("DELETE FROM trade_quotations WHERE owner_user_id = ? AND id LIKE 'demo-trade-%'").run(userId);
    db.prepare("DELETE FROM trade_inquiries WHERE owner_user_id = ? AND id LIKE 'demo-trade-%'").run(userId);
    db.prepare("DELETE FROM trade_samples WHERE owner_user_id = ? AND id LIKE 'demo-trade-%'").run(userId);
  }

  const custId = (name: string) => findCustomerId(db, userId, name);
  const nowStr = new Date().toISOString();
  const daysAgoIso = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  const dateOf = (iso: string) => iso.slice(0, 10);
  const addDays = (dateStr: string, n: number) =>
    new Date(new Date(`${dateStr}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const spanDays = (a: string, b: string) =>
    Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000);
  void dateOf;

  const R: TradeSeedResult = { ...zero };
  const tx = db.transaction(() => {
    // ── 询盘 ──
    const inqIdOf: Record<string, string> = {};
    const insInq = db.prepare(
      `INSERT INTO trade_inquiries (id, owner_user_id, customer_id, inquiry_no, title, source, channel,
        status, expected_qty, currency, items, remark, converted_quotation_id, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const q of TRADE_INQUIRIES_SEED) {
      const id = `demo-trade-inq-${q.no.slice(-3)}`;
      inqIdOf[q.no] = id;
      insInq.run(
        id, userId, custId(q.customer), q.no, q.title, q.source, q.source,
        q.status, q.qty, 'USD', JSON.stringify([]), q.remark, null, userId,
        daysAgoIso(q.daysAgo), nowStr,
      );
      R.inquiries += 1;
    }

    // ── 报价 ──
    const qtIdOf: Record<string, string> = {};
    const insQt = db.prepare(
      `INSERT INTO trade_quotations (id, owner_user_id, inquiry_id, customer_id, quotation_no, currency,
        exchange_rate, total_amount, valid_until, status, current_version, converted_order_id,
        created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const q of TRADE_QUOTATIONS_SEED) {
      const id = `demo-trade-qt-${q.no.slice(-5)}`;
      qtIdOf[q.no] = id;
      insQt.run(
        id, userId, q.inquiry ? inqIdOf[q.inquiry] ?? null : null, custId(q.customer), q.no,
        q.currency, q.currency === 'EUR' ? 7.75 : 7.1, q.amount, q.valid_until, q.status, 1, null,
        userId, daysAgoIso(q.daysAgo), nowStr,
      );
      R.quotations += 1;
      if (q.inquiry && inqIdOf[q.inquiry]) {
        db.prepare('UPDATE trade_inquiries SET converted_quotation_id = ? WHERE id = ?').run(id, inqIdOf[q.inquiry]);
      }
    }

    // ── 样品 ──
    const insSmp = db.prepare(
      `INSERT INTO trade_samples (id, owner_user_id, inquiry_id, customer_id, name, qty, courier,
        tracking_no, sent_at, received_at, feedback, status, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    TRADE_SAMPLES_SEED.forEach((s, i) => {
      insSmp.run(
        `demo-trade-smp-${String(i + 1).padStart(3, '0')}`, userId,
        s.inquiry ? inqIdOf[s.inquiry] ?? null : null, custId(s.customer), s.name, s.qty,
        s.courier || null, s.tracking_no || null,
        s.sent_days_ago != null ? daysAgoIso(s.sent_days_ago) : null,
        s.received_days_ago != null ? daysAgoIso(s.received_days_ago) : null,
        s.feedback ?? null, s.status, userId, daysAgoIso(s.daysAgo), nowStr,
      );
      R.samples += 1;
    });

    // ── 订单 + 里程碑 / 出运 / 回款 / 单证 / 事件 ──
    const insOrder = db.prepare(
      `INSERT INTO trade_sales_orders (id, owner_user_id, customer_id, quotation_id, order_no, currency,
        exchange_rate, total_amount, cost_amount, status, customer_po, delivery_term, payment_term,
        ship_date, items, remark, created_by, created_at, updated_at, erp_order_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insMs = db.prepare(
      `INSERT INTO trade_order_milestones (id, order_id, name, planned_at, completed_at, status, note, sort, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    );
    const insShip = db.prepare(
      `INSERT INTO trade_shipments (id, order_id, shipment_no, carrier, bl_no, etd, eta, status, remark, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insRcv = db.prepare(
      `INSERT INTO trade_receivables (id, order_id, kind, stage, due_date, amount, currency, paid_at, status, remark, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insDoc = db.prepare(
      `INSERT INTO trade_order_documents (id, order_id, doc_type, name, file_ref, status, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    );
    const insEv = db.prepare(
      `INSERT INTO trade_order_events (id, order_id, event_type, from_status, to_status, summary, operator_id, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    );

    const SHIP_BY_NO: Record<string, { carrier: string; bl: string; pol: string; pod: string; vessel: string }> = {
      'SO-2026-201': { carrier: 'Maersk', bl: 'MAEU2609SHJ0881', pol: '上海', pod: 'Jebel Ali', vessel: 'MAERSK SEALAND / 425W' },
      'SO-2026-207': { carrier: 'COSCO', bl: 'COSU2607SHG0334', pol: '上海', pod: 'Jebel Ali', vessel: 'COSCO ANTWERP / 318E' },
      'SO-2026-208': { carrier: 'MSC', bl: 'MSCU2607NBG0119', pol: '宁波', pod: 'Genoa', vessel: 'MSC LORETO / 241W' },
    };

    for (const o of TRADE_ORDERS_SEED) {
      const id = `demo-trade-so-${o.no.slice(-3)}`;
      const cid = custId(o.customer);
      const qtNo = TRADE_QUOTATIONS_SEED.find((q) => q.to_order === o.no)?.no;
      insOrder.run(
        id, userId, cid, qtNo ? qtIdOf[qtNo] ?? null : null, o.no, o.currency,
        o.currency === 'EUR' ? 7.75 : 7.1, o.amount, Math.round((o.amount / 1.18) * 100) / 100,
        o.status, o.customer_po || null, o.incoterm, o.payment_term, o.ship_date,
        JSON.stringify(o.items.map((it) => ({
          name: it.name, qty: `${it.qty} 件`, unit: '件', price: it.price, remark: '',
        }))),
        o.remark, userId, `${o.order_date}T09:00:00.000Z`, nowStr, o.erp_order_id,
      );
      R.orders += 1;

      // 十节点：按 订单日 → 交期+10 天 插值，前 done 个已完成
      const span = spanDays(o.order_date, o.ship_date) + 10;
      MS_NAMES.forEach((name, i) => {
        const planned = addDays(o.order_date, Math.round(span * MS_POS[i]));
        const isDone = i < o.done && !(o.skipMs ?? []).includes(i);
        insMs.run(
          `demo-trade-ms-${o.no.slice(-3)}-${i}`, id, name, planned,
          isDone ? `${planned}T10:00:00.000Z` : null,
          isDone ? 'done' : 'pending', null, i,
          `${o.order_date}T09:00:00.000Z`, nowStr,
        );
        R.milestones += 1;
      });

      // 出运
      const shipInfo = SHIP_BY_NO[o.no];
      if (shipInfo) {
        const etd = addDays(o.ship_date, -12);
        const eta = addDays(o.ship_date, 0);
        insShip.run(
          `demo-trade-ship-${o.no.slice(-3)}`, id, `SH-${o.no.slice(-3)}`, shipInfo.carrier,
          shipInfo.bl, `${etd}T00:00:00.000Z`, `${eta}T00:00:00.000Z`,
          o.status === '已完成' ? '已到港' : '已开船',
          `起运港 ${shipInfo.pol} → 目的港 ${shipInfo.pod}；船名航次 ${shipInfo.vessel}（演示值）`,
          `${etd}T00:00:00.000Z`, nowStr,
        );
        R.shipments += 1;
      }

      // 回款计划 + 实收（实收是独立 actual 行，前端按 stage 汇总）
      const dep = Math.round(o.amount * 0.3 * 100) / 100;
      const bal = Math.round((o.amount - dep) * 100) / 100;
      const fullPrepaid = o.payment_term.includes('全款');
      const stages: { stage: string; amount: number; paid: boolean; due: string; overdue?: boolean }[] =
        fullPrepaid
          ? [{ stage: '全款', amount: o.amount, paid: o.balance_paid, due: addDays(o.order_date, 7) }]
          : [
              {
                stage: '定金', amount: dep, paid: o.deposit_paid,
                due: o.deposit_overdue ? addDays(o.order_date, -1) : addDays(o.order_date, 7),
                overdue: o.deposit_overdue,
              },
              { stage: '尾款', amount: bal, paid: o.balance_paid, due: addDays(o.ship_date, 0) },
            ];
      stages.forEach((s, i) => {
        const rid = `demo-trade-rcv-${o.no.slice(-3)}-${i}`;
        const paidAt = s.paid ? `${addDays(o.order_date, 3 + i * 10)}T02:00:00.000Z` : null;
        insRcv.run(
          rid, id, 'plan', s.stage, s.due, s.amount, o.currency, paidAt,
          s.paid ? 'paid' : s.overdue ? 'overdue' : 'pending',
          s.overdue ? '已过约定账期，需催收' : null,
          `${o.order_date}T09:00:00.000Z`, nowStr,
        );
        R.receivables += 1;
        if (s.paid) {
          insRcv.run(
            `demo-trade-rcv-${o.no.slice(-3)}-${i}-a`, id, 'actual', s.stage,
            s.due, s.amount, o.currency, paidAt, 'paid',
            `实收（计划 ${rid}）`, paidAt ?? nowStr, nowStr,
          );
          R.receivables += 1;
        }
      });

      // 单证：合同确认 + 定金到账后（done>=2）才开始制备。草稿 / 待确认 / 待定金
      // 阶段没有单证是正常的，若也给它们铺「待补充」，待补单证 KPI 会被灌水。
      if (o.done >= 2) {
        // 已完成=齐全；已出运=产地证审核中；其余=待补充
        DOC_TYPES.forEach((dt, i) => {
          let st: string;
          if (o.status === '已完成') st = '齐全';
          else if (o.status === '已出运') st = dt === '原产地证' ? '审核中' : '齐全';
          else st = '待补充';
          insDoc.run(
            `demo-trade-doc-${o.no.slice(-3)}-${i}`, id, dt, `${dt}-${o.no}`, null, st,
            userId, `${o.order_date}T09:00:00.000Z`,
          );
          R.documents += 1;
        });
      }

      // 事件流
      const evs: { type: string; summary: string; at: string }[] = [
        { type: 'status', summary: `订单创建：${o.no}（由询盘转订单）`, at: `${o.order_date}T09:00:00.000Z` },
      ];
      if (o.done >= 1) evs.push({ type: 'status', summary: '合同确认完成，客户 PO 已回签', at: `${addDays(o.order_date, 1)}T09:00:00.000Z` });
      if (o.deposit_paid) evs.push({ type: 'payment', summary: `定金到账 ${dep} ${o.currency}，水单已登记核销`, at: `${addDays(o.order_date, 3)}T02:00:00.000Z` });
      if (o.deposit_overdue) evs.push({ type: 'payment', summary: `定金逾期未到账，已提醒客户财务（应到 ${addDays(o.order_date, -1)}）`, at: nowStr });
      if (o.done >= 3) evs.push({ type: 'automation', summary: '数字员工播报生产进度，交期风险评级：低', at: `${addDays(o.order_date, 20)}T01:00:00.000Z` });
      if (o.status === '已出运') evs.push({ type: 'doc', summary: '报关资料齐套，产地证待贸促会出具', at: `${addDays(o.ship_date, -14)}T03:00:00.000Z` });
      if (o.status === '已出运') evs.push({ type: 'status', summary: '已开船出运，提单副本已发客户', at: `${addDays(o.ship_date, -12)}T05:00:00.000Z` });
      if (o.status === '已完成') evs.push({ type: 'payment', summary: '尾款到账，订单结清', at: `${addDays(o.ship_date, -3)}T02:00:00.000Z` });
      if (o.status === '已完成') evs.push({ type: 'status', summary: '客户签收，订单完成', at: `${o.ship_date}T06:00:00.000Z` });
      if (o.status === '履约中') evs.push({ type: 'status', summary: '进入生产，排产确认', at: `${addDays(o.order_date, 12)}T01:00:00.000Z` });
      if (o.status === '待定金') evs.push({ type: 'status', summary: '合同已确认，等待定金到账后启动备料', at: `${addDays(o.order_date, 1)}T09:00:00.000Z` });
      if (o.status === '待确认') evs.push({ type: 'status', summary: '订单草拟完成，待客户回签确认', at: nowStr });
      if (o.status === '草稿') evs.push({ type: 'status', summary: '订单草稿，条款待确认', at: nowStr });
      evs.forEach((e, i) => {
        insEv.run(`demo-trade-ev-${o.no.slice(-3)}-${i}`, id, e.type, null, null, e.summary, userId, e.at);
        R.events += 1;
      });

      // 询盘 → 订单 回填
      const inq = TRADE_INQUIRIES_SEED.find((x) => x.to_order === o.no);
      if (inq) db.prepare('UPDATE trade_inquiries SET status = ? WHERE id = ?').run('已转订单', inqIdOf[inq.no]);
      void cid;
    }
  });
  tx();
  return R;
}

export { LINK_CUSTOMERS };
