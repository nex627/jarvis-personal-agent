// 数字员工卡片底部「已接工具」一行 —— 纯前端映射（docs/229）。
//
// 只按 display 原文查表，不信 kind：实测「待办中心 / 经营看板」被标成 odoo，
// 实际是平台页；「知识库检索页」标成 module。按 kind 归类会写错。
// 三施影创相关的 hold 项一律不上卡片（用户 2026-12-01 明确不要「待接」）。
import type { DirectoryEntry } from '../hooks/useTeamDirectory';

/** display 原文 → 业务方看得懂的「归属产品 · 具体模块/库名」。 */
const LABEL_MAP: Record<string, string> = {
  // ── 智能ERP（配方 meta.title，docs/100）──
  'CRM 客户档案页': '智能ERP · 客户管理',
  '订单中心询盘页': '智能ERP · 订单管理',
  '订单中心报价页': '智能ERP · 订单管理',
  '订单中心报价页 · 生成报价初稿': '智能ERP · 订单管理',
  'ERP 订单': '智能ERP · 订单管理',
  'ERP 订单与出库': '智能ERP · 订单管理',
  'ERP 采购页': '智能ERP · 采购管理',
  'ERP 采购页 · 询价比价': '智能ERP · 采购管理',
  'ERP 采购单': '智能ERP · 采购管理',
  'ERP 采购与库存': '智能ERP · 采购管理',
  'ERP 收货': '智能ERP · 库存管理',
  '产品库 · 2936 个产品': '智能ERP · 产品管理',
  '财务看板': '智能ERP · 财务管理',
  '财务看板 · 资金风险': '智能ERP · 财务管理',
  '报销单（ERP 报销模块）': '智能ERP · 财务管理',
  '单证中心': '智能ERP · 单据中心',

  // ── 知识库（display 本身就是具体库名）──
  '管理文库': '知识库 · 管理文库',
  '销售话术库': '知识库 · 销售话术库',
  '财务制度库': '知识库 · 财务制度库',
  '知识平台库': '知识库 · 知识平台库',
  '售后支持库': '知识库 · 售后支持库',
  '客户案例库': '知识库 · 客户案例库',
  '新人入职库': '知识库 · 新人入职库',
  '经营决策库': '知识库 · 经营决策库',
  '人事制度库': '知识库 · 人事制度库',
  '产品使用指南库': '知识库 · 产品使用指南库',
  '跟单 SOP': '知识库 · 跟单 SOP',
  '验货清单模板': '知识库 · 验货清单模板',
  '质量记录模板': '知识库 · 质量记录模板',
  'HS 与品名口径': '知识库 · HS 与品名口径',
  '市场资料包': '知识库 · 市场资料包',
  '产品术语表': '知识库 · 产品术语表',

  // ── 智能应用 / 平台页 ──
  '学院': '学院',
  '学院 · 出题与考核': '学院',
  '知识库检索页': '知识库 · 检索页',
  '知识库模板页': '知识库 · 模板页',
  '待办中心': '平台 · 待办中心',
  '经营看板': '平台 · 经营看板',
  '跟单节点看板': '平台 · 跟单节点看板',
  '费用台账': '平台 · 费用台账',
  '发票台账': '平台 · 发票台账',
  'ERP 对账': '平台 · ERP 对账',
  '客服工单': '平台 · 客服工单',
  '供应商档案': '平台 · 供应商档案',
  '历史价格库': '平台 · 历史价格库',
  '邮箱授权': '平台 · 邮箱授权',
  '批量写入': '平台 · 客户批量写入',
  '自动提醒规则': '平台 · 自动提醒规则',
  '阿里国际站数据': '平台 · 阿里国际站数据',
};

/** 未命中时的兜底：去掉技术前缀，保留原文，不编造模块名。 */
function mapDisplay(display: string): string {
  const hit = LABEL_MAP[display];
  if (hit) return hit;
  return display.replace(/^Odoo\s*/i, '').replace(/^ERP\s*/, '智能ERP · ');
}

export interface StaffToolStrip {
  /** 卡片上的全部已接模块名（有几个列几个，不省略） */
  labels: string[];
  /** 是否「方案与话术」档（样式用虚线） */
  fallback: boolean;
}

/**
 * 收集全部 ready 工具，按映射后的模块名去重后全部返回。
 * 不再显示 +N：用户 2026-12-01 明确「有几个就列几个」。
 */
export function staffToolStrip(entry: DirectoryEntry): StaffToolStrip {
  const tools = (entry.capability_cards ?? []).flatMap((c) => c.tools ?? []);
  const ready = tools.filter(
    (t) => t.status === 'ready' && !t.display.startsWith('—'),
  );

  if (ready.length === 0) {
    return { labels: ['方案与话术'], fallback: true };
  }

  return {
    labels: [...new Set(ready.map((t) => mapDisplay(t.display)))],
    fallback: false,
  };
}
