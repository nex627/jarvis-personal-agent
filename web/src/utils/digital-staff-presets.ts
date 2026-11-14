// 预制数字员工定义 — 面向冀鲁规上制造企业落地场景。
// 纯前端展示配置：卡片视图的岗位/职责/示例话术，以及唤起底层
// Agent 的 prompt 模板。不写库、不动调度内核。

export interface DigitalStaffPreset {
  id: string;
  /** 岗位名称 */
  title: string;
  /** 形象 emoji */
  emoji: string;
  /** 卡片头图底色（青铜/藏蓝工业色系） */
  tone: 'navy' | 'bronze' | 'slate' | 'steel';
  /** 岗位职责（卡片展示，2-3 条） */
  duties: string[];
  /** 当前任务（示例口径） */
  currentTask: string;
  /** 运行状态 */
  status: 'online' | 'idle';
  /** 联动快捷任务：跳转目标 + 预填 prompt 标识 */
  quickTasks: Array<{
    kind: string;
    label: string;
  }>;
  /** 唤起数字员工的系统提示（拼在用户指令前） */
  systemHint: string;
}

export const DIGITAL_STAFF_PRESETS: DigitalStaffPreset[] = [
  {
    id: 'staff-crm-followup',
    title: '客户跟进专员',
    emoji: '🤝',
    tone: 'navy',
    duties: [
      '自动生成跟进纪要与沟通话术',
      '提醒下次跟进时间，维护客户档案',
      '识别高意向客户并输出推进建议',
    ],
    currentTask: '整理保定汽车零部件客户的跟进纪要',
    status: 'online',
    quickTasks: [
      { kind: 'followup-notes', label: '生成跟进纪要' },
      { kind: 'sales-script', label: '生成沟通话术' },
    ],
    systemHint:
      '你是制造企业的客户跟进专员，熟悉规上制造业客户的采购决策链路。请基于给定的客户信息完成任务，输出可直接使用的话术或纪要。',
  },
  {
    id: 'staff-project-assistant',
    title: '项目实施助理',
    emoji: '📋',
    tone: 'bronze',
    duties: [
      '一键生成项目实施计划与交付文档',
      '跟踪项目节点，汇总风险备注',
      '协调任务清单，输出验收材料',
    ],
    currentTask: '编写石家庄机械巡检项目的实施计划',
    status: 'online',
    quickTasks: [
      { kind: 'impl-plan', label: '生成实施计划' },
      { kind: 'delivery-doc', label: '生成交付文档' },
    ],
    systemHint:
      '你是制造企业数字化项目的实施助理，擅长按阶段拆解实施计划、编写交付文档与验收材料。请基于给定的项目信息完成任务。',
  },
  {
    id: 'staff-proposal-engineer',
    title: '方案撰写工程师',
    emoji: '✒️',
    tone: 'slate',
    duties: [
      '基于客户需求匹配历史方案，生成定制初稿',
      '维护方案库版本与报价模板',
      '输出行业化落地方案（工艺/质检/供应链）',
    ],
    currentTask: '为农装企业生成招投标监控方案 V1.2',
    status: 'online',
    quickTasks: [
      { kind: 'solution-draft', label: '生成落地方案' },
      { kind: 'match-proposal', label: '匹配历史方案' },
    ],
    systemHint:
      '你是制造行业解决方案工程师，擅长将 AI 能力映射到具体生产场景。请基于给定的客户与方案信息，产出结构清晰、可对外提交的方案文本。',
  },
  {
    id: 'staff-data-analyst',
    title: '数据统计助理',
    emoji: '📊',
    tone: 'steel',
    duties: [
      '汇总 CRM、项目与智能体运行数据',
      '生成经营周报 / 月报的图表解读',
      '输出业务价值口径的统计结论',
    ],
    currentTask: '汇总本月数字员工节省工时报告',
    status: 'idle',
    quickTasks: [
      { kind: 'dashboard-summary', label: '生成看板解读' },
    ],
    systemHint:
      '你是业务数据分析助理，只使用业务价值口径（工时、任务量、项目数），不用 token、算力等技术指标。请基于给定的统计数据输出结论。',
  },
];

export function getStaffPreset(id: string): DigitalStaffPreset | undefined {
  return DIGITAL_STAFF_PRESETS.find((s) => s.id === id);
}
