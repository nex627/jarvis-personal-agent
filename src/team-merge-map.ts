/**
 * 合并对照表：哪些会议角色并进哪个日常岗位。
 *
 * 单独成文件是为了打断循环依赖——专家角色库（bot-group-expert-library）要知道
 * 自己哪几个角色已经并入数字员工、需要归档；团队编制（team-roster）要用同一份表
 * 拼名册。两边都只依赖这张叶子表，谁都不依赖谁。
 *
 * 判断标准是「这活儿平时归谁干」：财务专家并进财务、销售谈判并进外贸业务、
 * 合同法务并进单证、物流交付并进跟单……；并进去以后，会场里由本人用会议视角发言，
 * 名册上不再重复出现第二个人。
 */
export const EXPERT_MERGE: Record<string, { into: string; label: string }> = {
  // 成本、毛利、报价底价 → 财务
  'expert-finance': { into: 'staff-finance', label: '财务专家' },
  // 谈判、成交、让步菜单 → 对外谈客户的外贸业务
  'expert-sales': { into: 'staff-biz-communication', label: '销售谈判' },
  // 竞品对标、价格带、渠道 → 市场情报
  'expert-mkt': { into: 'staff-market-intel', label: '市场运营' },
  // 比价、二供、交期弹性 → 采购
  'expert-supply': { into: 'staff-operations', label: '供应链' },
  // 合同条款、合规责任 → 单证（外贸合规与单证）
  'expert-legal': { into: 'staff-compliance', label: '法务合规' },
  // 全局权衡与拍板 → 总管
  'expert-strategy': { into: 'staff-ops-chief', label: '战略顾问' },
  // 结构、打样、模具材料选型 → 产品资料
  'expert-design': { into: 'staff-pm-chief', label: '产品设计' },
  // 交期排产、物流成本、报关 → 跟单
  'expert-logistics': { into: 'staff-order-fulfillment', label: '物流交付' },
  // 平台定价、动销、线上渠道 → 宣传（品牌内容设计）
  'expert-ec': { into: 'staff-ppt-design', label: '电商运营' },
  // 2026-10-25：会议模块下线，主持这个岗位没有承载场景 → 并进总管（团长）
  'expert-host': { into: 'staff-ops-chief', label: '会议主持' },
  // 2026-10-25：与「产品与方案管理顾问」「询价与报价」三重职责重叠 → 并进产品与方案管理
  'expert-plan': { into: 'staff-pm-chief', label: '方案策划' },
};

/** 已并入日常岗位、不再单独出现在名册与选人面上的会议角色 id。 */
export const RETIRED_EXPERT_ROLE_IDS: string[] = Object.keys(EXPERT_MERGE);

/** 被并入某个日常岗位的会议角色 role id。 */
export function mergedExpertIdsOf(staffRoleId: string): string[] {
  return RETIRED_EXPERT_ROLE_IDS.filter(
    (expertRoleId) => EXPERT_MERGE[expertRoleId].into === staffRoleId,
  );
}
