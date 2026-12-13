// 业务模块页的初始数据（docs/226 §18）。
// 只用于前端视觉与交互，刷新后还原；不代表后端契约，也不写入任何数据库。

export type ExpenseRow = {
  id: string;
  who: string;
  why: string;
  amount: string;
  check: '通过' | '超预算';
  approve: '待审批' | '已通过' | '已驳回';
  voucher: string;
};

export type HrRow = {
  id: string;
  name: string;
  role: string;
  dept: string;
  days: string;
  abn: string;
  rating: string;
};

// 资质台账（docs/227 §6）：只记录企业持有什么资质、到什么时候。
export type PartnerRow = {
  id: string;
  name: string; // 企业（持证主体）
  qual: string; // 资质（名称 / 编号 / 发证方）
  expiry: string; // 资质 / 协议到期日
};

export const expenseSeed: ExpenseRow[] = [
  { id: 'EXP-1128', who: '陈刚', why: '德国客户拜访差旅', amount: '¥ 8,420', check: '通过', approve: '待审批', voucher: '—' },
  { id: 'EXP-1127', who: '王敏', why: '展会样品快递', amount: '¥ 2,180', check: '通过', approve: '已通过', voucher: 'EXP-JV-0061' },
  { id: 'EXP-1126', who: '李伟', why: '中东客户招待', amount: '¥ 6,900', check: '超预算', approve: '待审批', voucher: '—' },
  { id: 'EXP-1125', who: '周敏', why: '办公室耗材', amount: '¥ 1,260', check: '通过', approve: '已通过', voucher: '—' },
  { id: 'EXP-1124', who: '赵磊', why: '国内物流费用', amount: '¥ 3,450', check: '通过', approve: '待审批', voucher: '—' },
  { id: 'EXP-1123', who: '孙晓', why: '德国展会布展', amount: '¥ 12,600', check: '通过', approve: '已通过', voucher: '—' },
  { id: 'EXP-1122', who: '周敏', why: '客户样品空运', amount: '¥ 9,850', check: '通过', approve: '已通过', voucher: 'EXP-JV-0060' },
  { id: 'EXP-1121', who: '陈刚', why: '欧洲客户住宿', amount: '¥ 7,480', check: '通过', approve: '待审批', voucher: '—' },
  { id: 'EXP-1120', who: '李伟', why: '商务招待', amount: '¥ 5,600', check: '超预算', approve: '已驳回', voucher: '—' },
  { id: 'EXP-1119', who: '王敏', why: '样品检测费', amount: '¥ 11,300', check: '通过', approve: '已通过', voucher: 'EXP-JV-0059' },
  { id: 'EXP-1118', who: '赵磊', why: '海运费', amount: '¥ 8,960', check: '通过', approve: '待审批', voucher: '—' },
  { id: 'EXP-1117', who: '孙晓', why: '办公设备采购', amount: '¥ 8,400', check: '通过', approve: '已通过', voucher: '—' },
];

export const hrSeed: HrRow[] = [
  { id: 'EMP-021', name: '李伟', role: '外贸销售', dept: '华东组', days: '22 天', abn: '正常', rating: 'A' },
  { id: 'EMP-034', name: '王敏', role: '外贸销售', dept: '欧洲组', days: '21 天', abn: '正常', rating: 'A-' },
  { id: 'EMP-058', name: '陈刚', role: '采购专员', dept: '采购部', days: '20 天', abn: '1 次迟到', rating: 'B+' },
  { id: 'EMP-076', name: '周敏', role: '业务管理员', dept: '管理部', days: '22 天', abn: '正常', rating: 'A' },
  { id: 'EMP-083', name: '孙晓', role: '外贸销售', dept: '中东组', days: '19 天', abn: '2 次迟到', rating: 'B' },
  { id: 'EMP-091', name: '刘洋', role: '单证专员', dept: '单证部', days: '22 天', abn: '正常', rating: 'A' },
  { id: 'EMP-104', name: '何静', role: '财务专员', dept: '财务部', days: '21 天', abn: '1 次请假', rating: 'A-' },
  { id: 'EMP-112', name: '吴强', role: '仓储主管', dept: '仓储部', days: '20 天', abn: '正常', rating: 'B+' },
  { id: 'EMP-118', name: '郑丽', role: '质量工程师', dept: '质量部', days: '22 天', abn: '正常', rating: 'A' },
  { id: 'EMP-121', name: '徐磊', role: '外贸销售', dept: '华东组', days: '18 天', abn: '3 次迟到', rating: 'B' },
];

// 口径示例（docs/227 §6）：企业用能力类别标识，不冒充已签约的具体机构；
// 真实名单由商务签约后从后台/导入写入。状态由到期日算出，不在这里存。
export const partnerSeed: PartnerRow[] = [
  { id: 'PT-01', name: '第三方检测机构', qual: 'CMA 检验检测机构资质认定', expiry: '2027-06-30' },
  { id: 'PT-02', name: '医疗器械注册顾问', qual: '医疗器械注册代理服务备案', expiry: '2026-12-31' },
  { id: 'PT-03', name: 'GMP 验证辅导机构', qual: '药品 GMP 验证服务能力确认', expiry: '2027-09-30' },
  { id: 'PT-04', name: '报关退税服务商', qual: '海关 AEO 高级认证企业', expiry: '2026-12-20' },
];
