/**
 * 需求精简「屏蔽开关」（2026-12-16 核对）
 *
 * 背景：与客户原始需求（抓商机 / 写标书 / 内部查重）不一致、尚未开发或口径有问题的功能，
 * 按拍板口径「屏蔽，不删除，后续可能要恢复」处理：
 *   · false = 已屏蔽：界面入口不展示（代码、接口、数据都保留）
 *   · true  = 恢复展示
 * 恢复某项时，只改对应布尔值后重新构建即可；不需要再写业务代码。
 */
type FeatureFlags = {
  /** 招投标 · 质检 16 项清单及其勾满定稿/提交流程（原「14/16 · 4 组」） */
  bidQcChecklist: boolean;
  /** 招投标 · 标书生成页「引用素材」面板（含引用计数） */
  bidRefsPanel: boolean;
  /** 招投标 · 标书生成页「版本」快照 / 回滚面板 */
  bidVersionsPanel: boolean;
  /** 估量 · 现场照片通道（未接视觉识别，只记张数） */
  matPhotoChannel: boolean;
  /** 估量 · 台账「平均置信度」KPI（静态 16%，无实时计算） */
  matConfidenceKpi: boolean;
  /** 估量 · 台账「来源」「版本」两列与详情中的来源文案（写死/仅种子有） */
  matSourceVersionCols: boolean;
  /** 估量 · 估算表 Word（docx）导出（未接通，原按钮置灰） */
  matWordExport: boolean;
  /** 估量 · 详情「影像校验」页签（未投入） */
  matVisionTab: boolean;
  /** 估量 · 详情把「资料与图纸解析」和「估量报告」合成一个页签（左解析 / 右报告）；false 恢复两个独立 tab */
  matMergeParseReport: boolean;
  /** 估量 · 解析页「批量解析图纸（DXF）」整块（旧原型：结果只留页面内存、不写回；上传统一走「上传资料」一个入口） */
  matDxfBatchCard: boolean;
  /** 估量 · 解析页「图纸质量兜底」卡（早期 EST-D05 自动闸门；新上传项目无图纸可查，演示为空态干扰） */
  matQualityCard: boolean;
  /** 估量 · 解析页「图纸版本」块（早期图纸版本差异记录；方案A上传不产生版本） */
  matVersionsCard: boolean;
  /** 估量 · 解析页「构件清单」块（早期图纸解析构件表；方案A上传不写 components，新项目为空） */
  matComponentsCard: boolean;
  /** 估量 · 详情「估量工作台」页签（与解析/报告页内容重叠；屏蔽后默认落「解析与估量报告」） */
  matWorkbenchTab: boolean;
};

export const FEATURE: FeatureFlags = {
  bidQcChecklist: false,
  bidRefsPanel: false,
  bidVersionsPanel: false,
  matPhotoChannel: false,
  matConfidenceKpi: false,
  matSourceVersionCols: false,
  matWordExport: false,
  matVisionTab: false,
  matMergeParseReport: true,
  matDxfBatchCard: false,
  matQualityCard: false,
  matVersionsCard: false,
  matComponentsCard: false,
  matWorkbenchTab: false,
};
