// 资产库示例数据 — 业务模板、素材文件、工作成果、待审核草稿与关联关系。
// 按 §3.3 资产库设计：知识/模板/素材/成果统一入口，数字员工默认只读正式资产，
// 草稿转正式必须人工审核，权限在检索前过滤（该规则由知识后端实施，见任务卡 10）。
// 本文件为前端预览数据；后端接入时整体替换。
//
// 口径：2026-09-27 示例主线 —— **管道法兰 / 管件出口**，市场 阿联酋 / 德国 / 荷兰，
// 币种 USD / EUR。卡片上的客户名、询盘 / 报价 / 订单号一律取库里真实存在的主线单据
// （CRM 客户 + trade_* 表），不再使用任何库里查不到的虚构客户与单号。
// 产品名取 ERP 真实 SKU 名（erp_products），数字员工取真实岗位名
// （/api/bot-groups/team-directory），自动化编号取真实 AM-001…AM-010。
// 全部为示例值，非真实数据。

// ---------- 业务模板 ----------

export type TemplateCategory =
  | '开发信'
  | '跟进信'
  | '报价模板'
  | '合同模板'
  | '单证模板'
  | '自动化模板'
  // docs/178 A/E 组骨架分类：仅建结构与空占位，正文待业务补（不编造内容）
  | '市场调研'
  | '营销素材'
  | '人事制度';

export interface BusinessTemplate {
  id: string;
  code: string;
  name: string;
  category: TemplateCategory;
  version: string;
  owner: string;
  updatedAt: string;
  usedCount: number;
  visibility: '全员' | '指定工作区' | '仅创建者';
  preview: string;
  tags: string[];
}

export const BUSINESS_TEMPLATES: BusinessTemplate[] = [
  {
    id: 'tpl-01',
    code: 'TPL-MAIL-001',
    name: '英文首轮开发信模板（法兰管件行业）',
    category: '开发信',
    version: 'v3.2',
    owner: '国际商务沟通顾问',
    updatedAt: '2026-09-14',
    usedCount: 486,
    visibility: '全员',
    preview:
      'Subject: ASME B16.5 / EN 1092-1 flanges & butt-welded fittings — mill-direct supply\n\nDear {{联系人}},\n\nI noticed {{公司}} imports {{产品品类}} from…（含 EN 10204 3.1 材质证书与 CE/PED 背书、MOQ 与回复钩子，约 180 词）',
    tags: ['开发信', '首轮', '英文', 'A/B 测试第 3 版'],
  },
  {
    id: 'tpl-02',
    code: 'TPL-MAIL-004',
    name: '德语市场开发信模板',
    category: '开发信',
    version: 'v1.0',
    owner: '国际商务沟通顾问',
    updatedAt: '2026-09-15',
    usedCount: 0,
    visibility: '指定工作区',
    preview:
      'Betreff: {{产品}} direkt vom Hersteller — EN 1092-1, Werkstoffzeugnis 3.1…（德语首轮开发信，已按德国/奥地利管件分销商的称呼与 DIN 标准表达调整；待母语复核后启用）',
    tags: ['开发信', '德语', '德国市场'],
  },
  {
    id: 'tpl-03',
    code: 'TPL-MAIL-012',
    name: '报价后跟进信模板（三步序列）',
    category: '跟进信',
    version: 'v2.1',
    owner: '国际商务沟通顾问',
    updatedAt: '2026-09-08',
    usedCount: 233,
    visibility: '全员',
    preview:
      '第 1 步（报价后第 3 天）：确认是否收到并询问技术疑虑；第 2 步（第 7 天）：案例与 EN 10204 3.1 认证背书；第 3 步（第 14 天）：限时价格有效期提醒。每步含回复意向分支说明。',
    tags: ['跟进信', '序列', '报价跟进'],
  },
  {
    id: 'tpl-04',
    code: 'TPL-QT-002',
    name: 'FOB / CIF 报价单模板（法兰管件）',
    category: '报价模板',
    version: 'v4.0',
    owner: '询盘与报价顾问',
    updatedAt: '2026-09-12',
    usedCount: 158,
    visibility: '全员',
    preview:
      '含规格表（DN / 压力等级 / 壁厚 / 密封面）、单重与托盘装柜量测算、EXW/FOB/CIF 三档价格、有效期 30 天、付款方式与汇率快照说明；毛利低于红线自动标红。',
    tags: ['报价', 'PI 前置', '多条款'],
  },
  {
    id: 'tpl-05',
    code: 'TPL-CT-001',
    name: '出口销售合同模板（中英对照）',
    category: '合同模板',
    version: 'v2.6',
    owner: '外贸合规与单证顾问',
    updatedAt: '2026-08-30',
    usedCount: 42,
    visibility: '指定工作区',
    preview:
      '中英对照 SALE CONTRACT：品质与验收（ASME B16.5 / EN 1092-1）、付款（30% 定金 + 70% 见提单副本）、不可抗力、仲裁条款；标注需人工复核的高风险条款位置。',
    tags: ['合同', '中英', '高风险条款已标注'],
  },
  {
    id: 'tpl-06',
    code: 'TPL-DOC-003',
    name: '形式发票（PI）模板',
    category: '单证模板',
    version: 'v3.1',
    owner: '外贸合规与单证顾问',
    updatedAt: '2026-09-05',
    usedCount: 97,
    visibility: '全员',
    preview:
      '含买卖双方信息、银行信息占位、贸易条款、银行明细校验位提示、签章位；与报价单一键联转。',
    tags: ['单证', 'PI', '联转报价'],
  },
  {
    id: 'tpl-07',
    code: 'TPL-DOC-007',
    name: '原产地证（CO / FORM E）资料清单模板',
    category: '单证模板',
    version: 'v1.4',
    owner: '外贸合规与单证顾问',
    updatedAt: '2026-09-02',
    usedCount: 35,
    visibility: '全员',
    preview:
      '按证书类型列出申请材料、常见退证原因与时间线；含欧盟一般 CO 与东盟 FORM E 两个分支清单（FORM E 用于印尼等东盟市场，可享协定税率）。',
    tags: ['单证', '原产地证', '清单'],
  },
  {
    id: 'tpl-08',
    code: 'TPL-AUTO-002',
    name: '经营日报自动化模板',
    category: '自动化模板',
    version: 'v1.1',
    owner: '经营数据分析顾问',
    updatedAt: '2026-09-16',
    usedCount: 1,
    visibility: '指定工作区',
    preview:
      '每天 08:00 汇总昨日询盘、报价、订单与回款，生成日报草稿并发送到工作台；已在自动化中心以 AM-009（经营日报）启用。',
    tags: ['自动化', '日报', '已启用 AM-009'],
  },
  // ---- docs/178 A/E 组：骨架模板（只有字段结构与空占位，正文待业务补） ----
  // 红线：不编造正文/示例数据；owner 用编制内真实岗位名；usedCount 归零。
  {
    id: 'tpl-09',
    code: 'TPL-MKT-001',
    name: '市场调研报告模板（骨架）',
    category: '市场调研',
    version: 'v0.1',
    owner: '市场情报',
    updatedAt: '2026-11-25',
    usedCount: 0,
    visibility: '全员',
    preview:
      '（骨架，内容待补）章节：① 区域市场概况 ② 竞品价格带 ③ 关税/反倾销 ④ 下游景气 ⑤ 机会排序。每章正文待业务填充；引用需带出处。',
    tags: ['骨架', '待补', '市场调研'],
  },
  {
    id: 'tpl-10',
    code: 'TPL-MKT-002',
    name: '营销素材生成模板（骨架）',
    category: '营销素材',
    version: 'v0.1',
    owner: '宣传',
    updatedAt: '2026-11-25',
    usedCount: 0,
    visibility: '全员',
    preview:
      '（骨架，内容待补）字段：目标平台 / 受众 / 核心卖点 / 素材类型 / 尺寸规格 / 合规声明。图片视频生成通道本地未接，暂不绑定。',
    tags: ['骨架', '待补', '营销素材'],
  },
  {
    id: 'tpl-11',
    code: 'TPL-HR-001',
    name: 'HR 制度问答模板（骨架）',
    category: '人事制度',
    version: 'v0.1',
    owner: '教练',
    updatedAt: '2026-11-25',
    usedCount: 0,
    visibility: '全员',
    preview:
      '（骨架，内容待补）字段：制度名称 / 适用范围 / 条款原文 / 常见问题 / 出处。HR 制度问答内容待补，当前知识库仅 2 条。',
    tags: ['骨架', '待补', '人事制度'],
  },
];

// ---------- 素材文件 ----------

export type MaterialKind =
  | '图片'
  | '视频'
  | 'PDF'
  | '表格'
  | '证书'
  | '产品资料';

export interface MaterialFile {
  id: string;
  name: string;
  kind: MaterialKind;
  size: string;
  uploader: string;
  uploadedAt: string;
  linkedProducts: string[];
  visibility: '全员' | '指定工作区' | '仅创建者';
  note?: string;
}

export const MATERIAL_FILES: MaterialFile[] = [
  {
    id: 'mat-01',
    name: '对焊法兰 WN DN50–DN200 产品图（白底 + 场景图，8 张）',
    kind: '图片',
    size: '22.6 MB',
    uploader: '品牌内容设计顾问',
    uploadedAt: '2026-09-10',
    linkedProducts: [
      '对焊法兰 WN DN50 CL150',
      '对焊法兰 WN DN80 CL150',
      '对焊法兰 WN DN100 CL150',
    ],
    visibility: '全员',
    note: '开发信与报价单通用配图',
  },
  {
    id: 'mat-02',
    name: '法兰产线与水压试验视频（3 分 12 秒，英文字幕）',
    kind: '视频',
    size: '86.4 MB',
    uploader: '品牌内容设计顾问',
    uploadedAt: '2026-09-06',
    linkedProducts: ['对焊法兰 WN DN100 CL150', '90E 长半径弯头 DN100 Sch40'],
    visibility: '全员',
  },
  {
    id: 'mat-03',
    name: '公司资质与工厂介绍合册',
    kind: 'PDF',
    size: '12.8 MB',
    uploader: '产品与方案管理顾问',
    uploadedAt: '2026-08-28',
    linkedProducts: [],
    visibility: '全员',
  },
  {
    id: 'mat-04',
    name: '产品价格表（2026 Q3，美元/欧元双币）',
    kind: '表格',
    size: '640 KB',
    uploader: '询盘与报价顾问',
    uploadedAt: '2026-09-15',
    linkedProducts: [
      '对焊法兰 WN DN50 CL150',
      '平焊法兰 SO DN100 CL150',
      '90E 长半径弯头 DN100 Sch40',
      '等径三通 DN100 Sch40',
    ],
    visibility: '指定工作区',
    note: '仅销售增长与财务风控部门可见',
  },
  {
    id: 'mat-05',
    name: 'CE / PED 认证证书（法兰 / 对焊管件）',
    kind: '证书',
    size: '4.1 MB',
    uploader: '外贸合规与单证顾问',
    uploadedAt: '2026-08-20',
    linkedProducts: [
      '对焊法兰 WN DN100 CL150',
      '对焊法兰 DN100 PN16 (EN)',
      '90E 长半径弯头 DN100 Sch40',
    ],
    visibility: '全员',
    note: '有效期至 2027-05，到期前 60 天自动提醒换证',
  },
  {
    id: 'mat-06',
    name: 'EN 10204 3.1 材质证书样张与出具流程',
    kind: '证书',
    size: '3.4 MB',
    uploader: '产品与方案管理顾问',
    uploadedAt: '2026-09-01',
    linkedProducts: ['对焊法兰 WN DN100 CL150', '对焊法兰 WN DN200 CL300'],
    visibility: '全员',
    note: '欧盟客户与中东油气项目普遍要求随货提供',
  },
  {
    id: 'mat-07',
    name: 'DN100 对焊法兰出厂检测报告（Fitting World 批次）',
    kind: 'PDF',
    size: '2.3 MB',
    uploader: '订单履约顾问',
    uploadedAt: '2026-09-13',
    linkedProducts: ['对焊法兰 WN DN100 CL150'],
    visibility: '指定工作区',
    note: '关联订单 SO-2026-201 交付资料',
  },
  {
    id: 'mat-08',
    name: '法兰与管件产品图册（展会印刷版源文件）',
    kind: '产品资料',
    size: '126 MB',
    uploader: '品牌内容设计顾问',
    uploadedAt: '2026-08-15',
    linkedProducts: ['对焊法兰 WN DN200 CL300', '盲板法兰 BL DN80 CL150'],
    visibility: '仅创建者',
  },
];

// ---------- 工作成果 ----------

export type WorkProductKind =
  | '报告'
  | '报价草稿'
  | '邮件草稿'
  | '客户分析'
  | '会议纪要';

export interface RelatedObject {
  type: '客户' | '订单' | '询盘' | '报价' | '任务' | '产品' | '数字员工';
  name: string;
}

export interface WorkProduct {
  id: string;
  title: string;
  kind: WorkProductKind;
  creator: string;
  creatorType: '数字员工' | '人工';
  createdAt: string;
  relatedObjects: RelatedObject[];
  status: '正式' | '草稿';
  summary: string;
}

export const WORK_PRODUCTS: WorkProduct[] = [
  {
    id: 'wp-01',
    title: 'Fitting World Trading LLC 企业背调与切入点分析',
    kind: '客户分析',
    creator: '全球客户开发顾问',
    creatorType: '数字员工',
    createdAt: '2026-09-15',
    relatedObjects: [
      { type: '客户', name: 'Fitting World Trading LLC' },
      { type: '询盘', name: 'INQ-2026-101' },
    ],
    status: '正式',
    summary:
      '迪拜管件分销商，主营 ASME B16.5 对焊法兰，现有供应商以印度为主、交期 60 天以上；建议以 DN80/DN100 常备库存 + 30 天交期切入。已作为正式资产供全员检索。',
  },
  {
    id: 'wp-02',
    title: 'rff Rohr-Flansch-Fitting Handels GmbH CIF 报价草稿（EN 1092-1 法兰）',
    kind: '报价草稿',
    creator: '询盘与报价顾问',
    creatorType: '数字员工',
    createdAt: '2026-09-16',
    relatedObjects: [
      { type: '客户', name: 'rff Rohr-Flansch-Fitting Handels GmbH' },
      { type: '报价', name: 'QT-20260927-RFF02' },
    ],
    status: '草稿',
    summary:
      '按 QT-20260927-RFF02 核算的 CIF 汉堡价格草稿（含托盘装柜量与 3.1 证书附加费），等待人工确认后进入报价审批。',
  },
  {
    id: 'wp-03',
    title: 'Stellanox Steel Trading LLC 首轮开发信草稿（英文）',
    kind: '邮件草稿',
    creator: '国际商务沟通顾问',
    creatorType: '数字员工',
    createdAt: '2026-09-16',
    relatedObjects: [
      { type: '客户', name: 'Stellanox Steel Trading LLC' },
      { type: '产品', name: '对焊法兰 WN DN100 CL150' },
    ],
    status: '草稿',
    summary:
      '基于 TPL-MAIL-001 生成的个性化开发信，引用阿联酋油气项目配套法兰案例；发送前需人工确认。',
  },
  {
    id: 'wp-04',
    title: '9 月上半月经营分析（询盘转化与回款）',
    kind: '报告',
    creator: '经营数据分析顾问',
    creatorType: '数字员工',
    createdAt: '2026-09-16',
    relatedObjects: [
      { type: '客户', name: 'STALPROFIL S.A.' },
      { type: '订单', name: 'SO-2026-206' },
    ],
    status: '正式',
    summary:
      '询盘 14 条转报价 11 份、报价转订单 10 单；两项低毛利订单预警，逾期应收 1 笔（SO-2026-206 定金逾期）；含三条行动建议。',
  },
  {
    id: 'wp-05',
    title: '新客户开发流程评审会纪要',
    kind: '会议纪要',
    creator: '小秘书',
    creatorType: '数字员工',
    createdAt: '2026-09-12',
    relatedObjects: [{ type: '任务', name: '公海回收规则评审' }],
    status: '正式',
    summary:
      '确定公海保护期 30 天、认领上限 200 家与 IC P≥70 才可认领；行动项已建待办。',
  },
  {
    id: 'wp-06',
    title: 'Metalfar S.r.l. 复购机会分析',
    kind: '客户分析',
    creator: '客户成功与售后顾问',
    creatorType: '数字员工',
    createdAt: '2026-09-11',
    relatedObjects: [
      { type: '客户', name: 'Metalfar S.r.l.' },
      { type: '产品', name: '90E 长半径弯头 DN100 Sch40' },
    ],
    status: '草稿',
    summary:
      '近 6 个月复购节奏与扩品类建议（同心异径管、管帽），建议 10 月初随 EN 规格目录跟进。',
  },
  {
    id: 'wp-07',
    title: '合规风险周报（第 38 周）',
    kind: '报告',
    creator: '外贸合规与单证顾问',
    creatorType: '数字员工',
    createdAt: '2026-09-14',
    relatedObjects: [{ type: '订单', name: 'SO-2026-206' }],
    status: '正式',
    summary:
      '1 份 PI 付款条款偏离标准模板已标记；STALPROFIL 定金逾期触发预付款风险提示；原产地证退证风险 1 单，已提示补正。',
  },
];

// ---------- 待审核草稿 ----------

export type ReviewState = '待审核' | '已转正式' | '已驳回';

export interface ReviewDraft {
  id: string;
  title: string;
  sourceAgent: string;
  submittedAt: string;
  targetLibrary: '企业知识' | '业务模板' | '素材文件';
  summary: string;
  contentPreview: string;
  reviewState: ReviewState;
  reviewer?: string;
  reviewNote?: string;
  riskNotes?: string;
}

export const REVIEW_DRAFTS: ReviewDraft[] = [
  {
    id: 'draft-01',
    title: '德语市场开发信模板 v1.0',
    sourceAgent: '国际商务沟通顾问',
    submittedAt: '2026-09-15',
    targetLibrary: '业务模板',
    summary:
      '面向德国 / 奥地利管件分销商的德语首轮开发信，配套 TPL-MAIL-001 的 A/B 测试。',
    contentPreview:
      'Betreff: {{产品}} direkt vom Hersteller — EN 1092-1, Zeugnis 3.1, Lieferung ab Lager…（全文约 160 词，含联系方式占位与回复钩子）',
    reviewState: '待审核',
    riskNotes: '德语表述建议母语者复核；称呼习惯（Herr/Frau + 学位）已按德式商务惯例调整。',
  },
  {
    id: 'draft-02',
    title: '9 月第 3 周客户开发周报',
    sourceAgent: '全球客户开发顾问',
    submittedAt: '2026-09-20',
    targetLibrary: '企业知识',
    summary:
      '新增海关线索 412 条、背调完成 86 家、入公海 54 家的复盘与下周计划。',
    contentPreview:
      '本周重点：海湾六国管件进口商筛选准确率 81%；对 ICP<60 的线索暂停背调以节省额度…',
    reviewState: '待审核',
  },
  {
    id: 'draft-03',
    title: 'EN 1092-1 Type 11 法兰产品资料（更新版）',
    sourceAgent: '产品与方案管理顾问',
    submittedAt: '2026-09-14',
    targetLibrary: '素材文件',
    summary:
      '更新 DN80–DN200 PN16 法兰参数表与托盘装柜量，替换 2024 旧版资料。',
    contentPreview:
      '新增：PN16 水压试验数据、EN 10204 3.1 证书选项、20 尺柜装柜量测算…',
    reviewState: '待审核',
    riskNotes: '价格信息已脱敏；PN16 承压数据需技术部确认来源。',
  },
  {
    id: 'draft-04',
    title: '阀门类目延伸：球阀选型入门（知识科普）',
    sourceAgent: '品牌内容设计顾问',
    submittedAt: '2026-09-12',
    targetLibrary: '企业知识',
    summary: '面向社媒与官网的球阀科普长文，约 2,400 字。',
    contentPreview:
      '浮动球 / 固定球结构差异、软密封与硬密封对比、常见失效模式…',
    reviewState: '已驳回',
    reviewer: '王经理',
    reviewNote:
      '与现有主营法兰管件品类偏离，暂不入库；建议保留在内容创意库。',
  },
  {
    id: 'draft-05',
    title: '展会客户跟进话术包',
    sourceAgent: '国际商务沟通顾问',
    submittedAt: '2026-09-10',
    targetLibrary: '业务模板',
    summary: '展会后 48 小时 / 7 天 / 21 天三段跟进话术与邮件模板。',
    contentPreview:
      '48 小时：致谢 + 现场照片 + 报价承诺时间；7 天：样品与 3.1 证书佐证；21 天：促单与有效期…',
    reviewState: '已转正式',
    reviewer: '王经理',
    reviewNote: '已转入业务模板库 TPL-MAIL-015。',
  },
];

// ---------- 关联关系 ----------

export interface AssetRelation {
  id: string;
  assetName: string;
  assetCategory: '业务模板' | '素材文件' | '工作成果';
  references: RelatedObject[];
  note?: string;
}

export const ASSET_RELATIONS: AssetRelation[] = [
  {
    id: 'rel-01',
    assetName: '英文首轮开发信模板（法兰管件行业）TPL-MAIL-001',
    assetCategory: '业务模板',
    references: [
      { type: '数字员工', name: '国际商务沟通顾问' },
      { type: '客户', name: 'Stellanox Steel Trading LLC' },
      { type: '客户', name: 'Atiq Al Dhaheri & Co. LLC (Aadtra)' },
      { type: '任务', name: 'A级客户首轮开发信业务' },
    ],
    note: '自动化 AM-004（新客户开发邮件序列）引用',
  },
  {
    id: 'rel-02',
    assetName: 'FOB / CIF 报价单模板 TPL-QT-002',
    assetCategory: '业务模板',
    references: [
      { type: '数字员工', name: '询盘与报价顾问' },
      { type: '报价', name: 'QT-20260927-RFF02' },
      { type: '客户', name: 'rff Rohr-Flansch-Fitting Handels GmbH' },
    ],
  },
  {
    id: 'rel-03',
    assetName: 'CE / PED 认证证书（法兰 / 对焊管件）',
    assetCategory: '素材文件',
    references: [
      { type: '产品', name: '对焊法兰 WN DN100 CL150' },
      { type: '产品', name: '90E 长半径弯头 DN100 Sch40' },
      { type: '订单', name: 'SO-2026-202' },
    ],
    note: '开发信模板与报价单引用其认证背书表述',
  },
  {
    id: 'rel-04',
    assetName: 'DN100 对焊法兰出厂检测报告（Fitting World 批次）',
    assetCategory: '素材文件',
    references: [
      { type: '订单', name: 'SO-2026-201' },
      { type: '客户', name: 'Fitting World Trading LLC' },
      { type: '数字员工', name: '订单履约顾问' },
    ],
  },
  {
    id: 'rel-05',
    assetName: 'Fitting World Trading LLC 企业背调与切入点分析',
    assetCategory: '工作成果',
    references: [
      { type: '客户', name: 'Fitting World Trading LLC' },
      { type: '询盘', name: 'INQ-2026-101' },
      { type: '数字员工', name: '全球客户开发顾问' },
    ],
  },
  {
    id: 'rel-06',
    assetName: '9 月上半月经营分析（询盘转化与回款）',
    assetCategory: '工作成果',
    references: [
      { type: '订单', name: 'SO-2026-206' },
      { type: '客户', name: 'STALPROFIL S.A.' },
      { type: '任务', name: '逾期回款催收' },
      { type: '数字员工', name: '经营数据分析顾问' },
    ],
  },
];

// ---------- 权限规则（§3.3，后端由任务卡 10 实施） ----------

export const ASSET_PERMISSION_RULES = [
  '数字员工默认只读正式资产：模板、素材、成果与知识库文档对员工只开放检索与引用。',
  '草稿进入正式知识前必须人工审核：数字员工生成的内容统一进入待审核队列，批准后才转为正式资产。',
  '权限在检索之前过滤：无权访问的资产在后端检索阶段即被排除，而不是检索后在界面隐藏（任务卡 10 落地）。',
];

// ---------- 统计 ----------

export interface AssetStats {
  templates: number;
  materials: number;
  workProducts: number;
  pendingDrafts: number;
}

export function getAssetStats(): AssetStats {
  return {
    templates: BUSINESS_TEMPLATES.length,
    materials: MATERIAL_FILES.length,
    workProducts: WORK_PRODUCTS.length,
    pendingDrafts: REVIEW_DRAFTS.filter((d) => d.reviewState === '待审核')
      .length,
  };
}

/** 数字员工生成的正式成果占比（示例统计口径） */
export function getDigitalWorkProductRatio(): number {
  if (WORK_PRODUCTS.length === 0) return 0;
  return Math.round(
    (WORK_PRODUCTS.filter((item) => item.creatorType === '数字员工').length /
      WORK_PRODUCTS.length) *
      100,
  );
}
