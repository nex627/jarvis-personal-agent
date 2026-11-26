// 自动化任务中心数据服务：真实后端优先（/api/business/automations*）。
// 接口失败时返回 source:'demo' 和原因；useDataSource 只有在显式示例模式
// （?demo=1 / localStorage demo-mode=1）才透传示例数据，否则展示错误态。
// 交接方案 §3.2 / §4.3：业务自动化基于现有任务调度底座（scheduled_tasks/
// task_runs）；约束：自然语言不转 shell/代码，发布必须经管理员审批。

// ---------- 基础枚举 ----------

export type AutomationStatus =
  | '运行中'
  | '已暂停'
  | '待审批'
  | '草稿'
  | '已完成';

export const AUTOMATION_STATUSES: AutomationStatus[] = [
  '运行中',
  '已暂停',
  '待审批',
  '草稿',
  '已完成',
];

export type TriggerType = '定时' | '事件' | '手动';

export type RiskLevel = '低' | '中' | '高';

/**
 * 运行状态词表对齐后端 `TaskRunStatus`（src/types.ts:588）：
 * queued | running | retry_wait | success | failed | cancelled | missed | delivered
 * 早期版本只映射 completed/failed/running，导致成功记录被静默丢弃。
 */
export type RunStatus =
  | '成功'
  | '失败'
  | '部分成功'
  | '运行中'
  | '排队中'
  | '待重试'
  | '已取消'
  | '已错过'
  | '已送达';

export type StepStatus = '成功' | '失败' | '跳过';

/** 运行终态（用于成功率口径，排除排队/运行中/待重试） */
export const RUN_SETTLED_STATUSES: RunStatus[] = ['成功', '失败', '已取消'];

/** 运行失败态（用于「失败运行」口径） */
export const RUN_BAD_STATUSES: RunStatus[] = ['失败', '已取消', '已错过'];

export const RUN_STATUSES: RunStatus[] = [
  '成功',
  '失败',
  '运行中',
  '排队中',
  '待重试',
  '已取消',
  '已错过',
];

/** 自动化来源：业务自动化（有人审/定义/版本）或 AI 定时任务（调度器直建） */
export type AutomationSource = 'business' | 'task';

// ---------- 自动化定义 ----------

export interface AutomationStepDef {
  name: string;
  tool: string;
  /** 高风险步骤需要人工确认，对应 §4.3 的运行中审批 */
  needsApproval?: boolean;
}

export interface BusinessAutomation {
  id: string;
  code: string;
  name: string;
  goal: string;
  status: AutomationStatus;
  triggerType: TriggerType;
  triggerRule: string;
  timezone: string;
  owner: string;
  riskLevel: RiskLevel;
  nextRunAt?: string;
  lastRunAt: string | null;
  lastResult: RunStatus | '—';
  successRate: number | null;
  objects: string[];
  dataSources: string[];
  steps: AutomationStepDef[];
  stopCondition: string;
  riskActions: string[];
  dailyLimit?: string;
  pauseReason?: string;
  version: number;
  /** 真实数据来源（示例数据为空） */
  source?: AutomationSource;
  /** 关联的调度任务 id（业务自动化发布后 / AI 定时任务本身） */
  taskId?: string | null;
  /** 目标工作区名（真实模式） */
  workspaceName?: string;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const BUSINESS_AUTOMATIONS: BusinessAutomation[] = [
  {
    id: 'auto-001',
    code: 'AM-001',
    name: '公海客户每日补充',
    goal: '每天从海关数据和展会名录中筛选匹配行业的新客户，生成认领建议并经确认后补充到负责人私海。',
    status: '运行中',
    triggerType: '定时',
    triggerRule: '每天 09:00',
    timezone: 'Asia/Shanghai',
    owner: '张远',
    riskLevel: '中',
    nextRunAt: '2026-09-17 09:00',
    lastRunAt: '2026-09-16 09:00',
    lastResult: '成功',
    successRate: 98,
    objects: ['客户（公海/私海）'],
    dataSources: ['CRM 公海池', '海关数据（知识库）', '展会名录（知识库）'],
    steps: [
      { name: '读取公海回收策略', tool: 'crm.pool-policy' },
      { name: '检索候选客户', tool: 'knowledge.search' },
      { name: '行业/地区过滤与去重', tool: 'crm.filter' },
      { name: '生成认领建议清单', tool: 'crm.suggest' },
      { name: '等待负责人确认归属变更', tool: '审批闸口', needsApproval: true },
      { name: '执行认领并写入时间线', tool: 'crm.claim' },
    ],
    stopCondition: '连续 5 天无可匹配候选客户时暂停并通知负责人',
    riskActions: ['客户归属变更（需人工确认）'],
    version: 3,
  },
  {
    id: 'auto-002',
    code: 'AM-002',
    name: '客户跟进提醒',
    goal: '扫描超过 7 天未跟进的客户，按价值排序生成今日跟进待办并推送给负责人。',
    status: '运行中',
    triggerType: '定时',
    triggerRule: '工作日 08:30',
    timezone: 'Asia/Shanghai',
    owner: '李婷',
    riskLevel: '低',
    nextRunAt: '2026-09-17 08:30',
    lastRunAt: '2026-09-16 08:30',
    lastResult: '成功',
    successRate: 99,
    objects: ['客户', '待办'],
    dataSources: ['CRM 客户表（最近联系时间）'],
    steps: [
      { name: '筛选 7 天未跟进客户', tool: 'crm.filter' },
      { name: '按意向等级与成交概率排序', tool: 'crm.rank' },
      { name: '生成跟进待办', tool: 'todo.create' },
    ],
    stopCondition: '无（持续运行）',
    riskActions: [],
    version: 2,
  },
  {
    id: 'auto-003',
    code: 'AM-003',
    name: '新询盘首次响应',
    goal: '收到新询盘后 15 分钟内基于知识库起草首封回复，经负责人确认后发送。',
    status: '运行中',
    triggerType: '事件',
    triggerRule: '收到新询盘（CRM/邮件）15 分钟内',
    timezone: 'Asia/Shanghai',
    owner: '王强',
    riskLevel: '低',
    nextRunAt: '事件触发',
    lastRunAt: '2026-09-16 09:41',
    lastResult: '成功',
    successRate: 96,
    objects: ['询盘', '邮件草稿'],
    dataSources: ['CRM 询盘', '产品知识库', '报价模板库'],
    steps: [
      { name: '解析询盘产品与数量', tool: 'crm.parse-inquiry' },
      { name: '检索产品与认证资料', tool: 'knowledge.search' },
      { name: '起草首封回复', tool: 'mail.draft' },
      { name: '等待负责人确认发送', tool: '审批闸口', needsApproval: true },
    ],
    stopCondition: '非工作时间仅生成草稿，不提醒（静默时段规则）',
    riskActions: [],
    version: 2,
  },
  {
    id: 'auto-004',
    code: 'AM-004',
    name: '新客户开发邮件序列',
    goal: '对已完成背调的新客户执行 3 步开发信序列（间隔 4 天），发送前逐批人工确认。',
    status: '已暂停',
    triggerType: '定时',
    triggerRule: '周一至周五 10:00',
    timezone: 'Asia/Shanghai',
    owner: '周敏',
    riskLevel: '高',
    nextRunAt: '—（已暂停）',
    lastRunAt: '2026-09-15 10:00',
    lastResult: '部分成功',
    successRate: 94,
    objects: ['客户', '邮件活动'],
    dataSources: ['CRM 新客户池', '开发信模板库'],
    steps: [
      { name: '圈选收件人并执行抑制名单检查', tool: 'mail.audience' },
      { name: '按模板生成个性化开发信', tool: 'mail.render' },
      { name: '批次发送确认', tool: '审批闸口', needsApproval: true },
      { name: '进入发送队列（限速）', tool: 'mail.enqueue' },
    ],
    stopCondition: '客户回复或退订后立即退出序列',
    riskActions: ['批量外发（逐批人工确认）', '客户触达频率受限'],
    dailyLimit: '单活动 ≤ 200 封/日，单邮箱 ≤ 100 封/日',
    pauseReason: '第 2 批收件人内容待审核（负责人手动暂停）',
    version: 4,
  },
  {
    id: 'auto-005',
    code: 'AM-005',
    name: '询盘催回复',
    goal: '对发出报价/回复后 3 天未回复的询盘，起草一封简短催复邮件草稿（不直接发送）。',
    status: '运行中',
    triggerType: '定时',
    triggerRule: '每天 10:00 检查 3 天未回复询盘',
    timezone: 'Asia/Shanghai',
    owner: '王强',
    riskLevel: '低',
    nextRunAt: '2026-09-17 10:00',
    lastRunAt: '2026-09-16 10:00',
    lastResult: '成功',
    successRate: 97,
    objects: ['询盘', '邮件草稿'],
    dataSources: ['CRM 询盘', '跟进记录'],
    steps: [
      { name: '筛选 3 天未回复询盘', tool: 'crm.filter' },
      { name: '生成催复邮件草稿', tool: 'mail.draft' },
    ],
    stopCondition: '询盘关闭或已转订单后停止',
    riskActions: [],
    version: 1,
  },
  {
    id: 'auto-006',
    code: 'AM-006',
    name: '报价到期提醒',
    goal: '每天扫描 7 天内到期的报价，提醒负责人跟进或续期。',
    status: '运行中',
    triggerType: '定时',
    triggerRule: '每天 08:00',
    timezone: 'Asia/Shanghai',
    owner: '李婷',
    riskLevel: '低',
    nextRunAt: '2026-09-17 08:00',
    lastRunAt: '2026-09-16 08:00',
    lastResult: '成功',
    successRate: 100,
    objects: ['报价'],
    dataSources: ['订单中心报价表'],
    steps: [
      { name: '扫描即将到期报价', tool: 'trade.filter-quotations' },
      { name: '生成提醒待办', tool: 'todo.create' },
    ],
    stopCondition: '无（持续运行）',
    riskActions: [],
    version: 1,
  },
  {
    id: 'auto-007',
    code: 'AM-007',
    name: '订单节点播报',
    goal: '订单履约里程碑变更（受阻、逾期风险）时向负责人和工作台播报进度。',
    status: '运行中',
    triggerType: '事件',
    triggerRule: '订单里程碑变更时',
    timezone: 'Asia/Shanghai',
    owner: '王强',
    riskLevel: '低',
    nextRunAt: '事件触发',
    lastRunAt: '2026-09-16 08:05',
    lastResult: '成功',
    successRate: 99,
    objects: ['销售订单', '履约节点'],
    dataSources: ['订单中心履约进度'],
    steps: [
      { name: '读取里程碑变更', tool: 'trade.milestone-events' },
      { name: '评估交期风险', tool: 'trade.risk-check' },
      { name: '播报并生成待办', tool: 'notify.send' },
    ],
    stopCondition: '订单完成或取消后停止',
    riskActions: [],
    version: 2,
  },
  {
    id: 'auto-008',
    code: 'AM-008',
    name: '回款逾期提醒',
    goal: '每天对逾期应收生成催收待办与催款函草稿，逾期超 7 天升级提醒主管。',
    status: '运行中',
    triggerType: '定时',
    triggerRule: '每天 09:30',
    timezone: 'Asia/Shanghai',
    owner: '陈静（财务）',
    riskLevel: '低',
    nextRunAt: '2026-09-17 09:30',
    lastRunAt: '2026-09-16 09:30',
    lastResult: '成功',
    successRate: 100,
    objects: ['应收计划', '催款函草稿'],
    dataSources: ['订单中心应收与回款'],
    steps: [
      { name: '筛选逾期应收', tool: 'trade.filter-receivables' },
      { name: '生成催收待办与函件草稿', tool: 'todo.create' },
      { name: '逾期超 7 天升级提醒', tool: 'notify.escalate' },
    ],
    stopCondition: '应收结清后停止',
    riskActions: [],
    version: 1,
  },
  {
    id: 'auto-009',
    code: 'AM-009',
    name: '经营日报',
    goal: '每天汇总 CRM、订单、邮件与自动化产出，生成经营日报草稿发到工作台。',
    status: '运行中',
    triggerType: '定时',
    triggerRule: '每天 18:30',
    timezone: 'Asia/Shanghai',
    owner: '李娜（经营分析）',
    riskLevel: '中',
    nextRunAt: '2026-09-16 18:30',
    lastRunAt: '2026-09-15 18:30',
    lastResult: '成功',
    successRate: 95,
    objects: ['日报'],
    dataSources: ['CRM 看板', '订单中心', '邮件业务看板', '自动化运行记录'],
    steps: [
      { name: '汇总当日业务指标', tool: 'bi.collect' },
      { name: '生成日报草稿', tool: 'bi.report' },
      { name: '发布到工作台', tool: 'notify.send' },
    ],
    stopCondition: '无（持续运行）',
    riskActions: [],
    version: 2,
  },
  {
    id: 'auto-010',
    code: 'AM-010',
    name: '月度客户分析',
    goal: '每月 1 日对全部成交与活跃客户做分层分析，生成客户经营分析草稿供评审。',
    status: '待审批',
    triggerType: '定时',
    triggerRule: '每月 1 日 09:00',
    timezone: 'Asia/Shanghai',
    owner: '李娜（经营分析）',
    riskLevel: '中',
    nextRunAt: '2026-10-01 09:00（发布后）',
    lastRunAt: null,
    lastResult: '—',
    successRate: null,
    objects: ['客户', '分析报告草稿'],
    dataSources: ['CRM 客户表', '订单中心', '成交档案'],
    steps: [
      { name: '客户分层与价值评分', tool: 'crm.segment' },
      { name: '生成分析报告草稿', tool: 'bi.report' },
      { name: '提交评审', tool: '审批闸口', needsApproval: true },
    ],
    stopCondition: '连续两月无成交数据时暂停并提示',
    riskActions: [],
    version: 1,
  },
];

// ---------- 自动化模板 ----------

export interface AutomationTemplate {
  id: string;
  name: string;
  goal: string;
  frequency: string;
  riskLevel: RiskLevel;
  objects: string[];
  stepsSummary: string;
  enabledCode?: string;
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: 'tpl-pool-refill',
    name: '每日公海补充客户',
    goal: '从海关数据、展会名录检索候选客户，过滤去重后生成认领建议，经确认补充到负责人私海。',
    frequency: '每天 09:00',
    riskLevel: '中',
    objects: ['客户（公海/私海）'],
    stepsSummary: '读策略 → 检索 → 去重 → 生成建议 → 确认归属 → 认领',
    enabledCode: 'AM-001',
  },
  {
    id: 'tpl-followup-reminder',
    name: '客户跟进提醒',
    goal: '扫描超 7 天未跟进客户，按价值排序生成每日跟进待办。',
    frequency: '工作日 08:30',
    riskLevel: '低',
    objects: ['客户', '待办'],
    stepsSummary: '筛选 → 排序 → 生成待办',
    enabledCode: 'AM-002',
  },
  {
    id: 'tpl-mail-sequence',
    name: '邮件序列（新客户开发）',
    goal: '对完成背调的新客户执行 3 步开发信序列，逐批人工确认后限速发送。',
    frequency: '周一至周五 10:00',
    riskLevel: '高',
    objects: ['客户', '邮件活动'],
    stepsSummary: '圈人 → 抑制名单检查 → 生成内容 → 批次确认 → 限速发送',
    enabledCode: 'AM-004',
  },
  {
    id: 'tpl-inquiry-chase',
    name: '询盘催回复',
    goal: '对 3 天未回复的询盘自动起草催复邮件草稿（不直接发送）。',
    frequency: '每天 10:00',
    riskLevel: '低',
    objects: ['询盘', '邮件草稿'],
    stepsSummary: '筛选 → 生成草稿',
    enabledCode: 'AM-005',
  },
  {
    id: 'tpl-quote-expiry',
    name: '报价到期提醒',
    goal: '扫描 7 天内到期报价并提醒负责人跟进或续期。',
    frequency: '每天 08:00',
    riskLevel: '低',
    objects: ['报价'],
    stepsSummary: '扫描 → 生成提醒',
    enabledCode: 'AM-006',
  },
  {
    id: 'tpl-order-milestone',
    name: '订单节点提醒',
    goal: '订单里程碑变更或交期风险时向负责人播报并生成待办。',
    frequency: '事件触发',
    riskLevel: '低',
    objects: ['销售订单'],
    stepsSummary: '读取变更 → 风险评估 → 播报',
    enabledCode: 'AM-007',
  },
  {
    id: 'tpl-payment-reminder',
    name: '回款提醒',
    goal: '对逾期应收生成催收待办与催款函草稿，逾期超 7 天升级主管。',
    frequency: '每天 09:30',
    riskLevel: '低',
    objects: ['应收计划'],
    stepsSummary: '筛选逾期 → 生成待办与函稿 → 升级提醒',
    enabledCode: 'AM-008',
  },
  {
    id: 'tpl-daily-report',
    name: '经营日报',
    goal: '汇总 CRM、订单、邮件与自动化产出，每天生成经营日报发到工作台。',
    frequency: '每天 18:30',
    riskLevel: '中',
    objects: ['日报'],
    stepsSummary: '汇总指标 → 生成日报 → 发布',
    enabledCode: 'AM-009',
  },
];

// ---------- 待确认（人审队列） ----------

export type ApprovalKind =
  | '自动化发布'
  | '批量外发'
  | '客户归属变更'
  | '报价发布'
  | '知识发布'
  | '设备操作';

export type ApprovalState = '待确认' | '已批准' | '已驳回';

export interface ApprovalItem {
  id: string;
  code: string;
  kind: ApprovalKind;
  title: string;
  detail: string;
  applicant: string;
  requestedAt: string;
  riskLevel: RiskLevel;
  objects: string[];
  state: ApprovalState;
  relatedAutomationCode?: string;
  /** 真实模式：发布审批对应的自动化 id（approve/publish 走该 id） */
  automationId?: string;
  /** 真实模式：提交人 id（后端审批回避：批准人不能与提交人相同） */
  requesterId?: string;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const APPROVAL_ITEMS: ApprovalItem[] = [
  {
    id: 'apr-012',
    code: 'AP-2609-012',
    kind: '批量外发',
    title: '「新客户开发邮件序列」第 2 批发送确认',
    detail:
      '156 位收件人已完成抑制名单检查（退订 4、黑名单 2、重复 6 已剔除）；内容为开发信第 2 步「案例与认证」。发送窗口 09-17 10:00 起，限速 8 封/分钟。',
    applicant: '自动化 AM-004',
    requestedAt: '2026-09-16 09:12',
    riskLevel: '高',
    objects: ['156 位客户', '邮件活动 SEQ-2609-02'],
    state: '待确认',
    relatedAutomationCode: 'AM-004',
  },
  {
    id: 'apr-011',
    code: 'AP-2609-011',
    kind: '客户归属变更',
    title: '公海自动回收 8 位超期未跟进客户',
    detail:
      '8 位客户保护期已满且 30 天无跟进记录，按公海策略应回收进公海池。回收后将写入客户时间线并通知原负责人。',
    applicant: '自动化 AM-001',
    requestedAt: '2026-09-16 09:00',
    riskLevel: '中',
    objects: ['8 位客户（私海 → 公海）'],
    state: '待确认',
    relatedAutomationCode: 'AM-001',
  },
  {
    id: 'apr-010',
    code: 'AP-2609-010',
    kind: '报价发布',
    title: 'QT-2609-118 第二版报价对外发送',
    detail:
      'Volga Industrial LLC 波纹管补偿器报价第二版（€31,500，毛利率 16.2%），版本差异：交期从 60 天调整为 75 天。确认后由负责人发送。',
    applicant: '李婷',
    requestedAt: '2026-09-16 08:47',
    riskLevel: '中',
    objects: ['QT-2609-118（v2）'],
    state: '待确认',
  },
  {
    id: 'apr-009',
    code: 'AP-2609-009',
    kind: '知识发布',
    title: '「2026-09 客户案例集」草稿转正式知识',
    detail:
      '数字员工从成交档案整理的 5 个客户案例草稿，含脱敏检查；转正式后可被全员检索与邮件引用。',
    applicant: '数字员工·资料员',
    requestedAt: '2026-09-15 16:20',
    riskLevel: '低',
    objects: ['知识草稿 KB-DRAFT-0912'],
    state: '待确认',
  },
  {
    id: 'apr-008',
    code: 'AP-2609-008',
    kind: '设备操作',
    title: '在办公电脑导出 ERP 月度对账单',
    detail:
      '数字员工申请在 Device-02（办公电脑）打开 ERP 客户端，导出 2026-08 对账单 PDF 并保存到工作区。操作将全程录屏留痕。',
    applicant: '数字员工·财务助理',
    requestedAt: '2026-09-15 14:05',
    riskLevel: '高',
    objects: ['Device-02', '对账文件'],
    state: '待确认',
  },
];

// ---------- 运行历史 ----------

export interface RunStep {
  name: string;
  status: StepStatus;
  inputSummary: string;
  outputSummary: string;
  retryCount: number;
  objects?: string[];
}

export interface AutomationRun {
  id: string;
  automationCode: string;
  automationName: string;
  trigger: string;
  startedAt: string;
  durationSec: number;
  status: RunStatus;
  objectSummary: string;
  steps: RunStep[];
  failureReason?: string;
  /** 真实数据来源（示例数据为空） */
  source?: AutomationSource;
  /** 关联调度任务 id（详情接口需要） */
  taskId?: string;
  /** ISO 开始时间，用于按天统计与排序 */
  startedAtIso?: string;
  /** 尝试次数（后端 attempt，>1 表示重试过） */
  attempt?: number;
  /** 执行结果摘要（成功时的 result） */
  resultSummary?: string;
  /** 目标工作区名 */
  workspaceName?: string;
}

// 仅供 demo 模式使用；禁止在渲染层直接读取，必须经 useDataSource 的 hasData 门控
export const AUTOMATION_RUNS: AutomationRun[] = [
  {
    id: 'RUN-2609-1608',
    automationCode: 'AM-001',
    automationName: '公海客户每日补充',
    trigger: '定时 09:00',
    startedAt: '2026-09-16 09:00',
    durationSec: 42,
    status: '成功',
    objectSummary:
      '候选 23 → 匹配 12，建议清单已送待确认（AP-2609-011 关联 8 位回收）',
    steps: [
      {
        name: '读取公海回收策略',
        status: '成功',
        inputSummary: 'pool-policy v5',
        outputSummary: '保护期 30 天 / 最大持有 200 / 每日领取 ≤ 20',
        retryCount: 0,
      },
      {
        name: '检索候选客户',
        status: '成功',
        inputSummary: '关键词：阀门、管件、法兰 + 目标市场过滤',
        outputSummary: '命中候选 23 条（海关 17 / 展会 6）',
        retryCount: 0,
        objects: ['knowledge/海关数据-202608', 'knowledge/慕尼黑流体展名录'],
      },
      {
        name: '行业/地区过滤与去重',
        status: '成功',
        inputSummary: '23 条候选',
        outputSummary: '去重 5（已存在 CRM）、过滤 6（行业不符）→ 12 条',
        retryCount: 0,
      },
      {
        name: '生成认领建议清单',
        status: '成功',
        inputSummary: '12 条',
        outputSummary: '建议分配：张远 6 / 李婷 4 / 周敏 2',
        retryCount: 0,
      },
      {
        name: '等待负责人确认归属变更',
        status: '成功',
        inputSummary: '建议清单 + 回收清单',
        outputSummary: '张远已确认 6 条新增；回收 8 条转 AP-2609-011 待确认',
        retryCount: 0,
      },
      {
        name: '执行认领并写入时间线',
        status: '成功',
        inputSummary: '确认后 6 条',
        outputSummary: '认领完成，时间线已写入，幂等键 AM-001-20260916',
        retryCount: 0,
        objects: ['6 位新客户'],
      },
    ],
  },
  {
    id: 'RUN-2609-1607',
    automationCode: 'AM-002',
    automationName: '客户跟进提醒',
    trigger: '定时 08:30',
    startedAt: '2026-09-16 08:30',
    durationSec: 11,
    status: '成功',
    objectSummary: '生成 9 条跟进待办（高意向 3 / 中 4 / 低 2）',
    steps: [
      {
        name: '筛选 7 天未跟进客户',
        status: '成功',
        inputSummary: '私海 214 位',
        outputSummary: '命中 9 位',
        retryCount: 0,
      },
      {
        name: '按意向等级与成交概率排序',
        status: '成功',
        inputSummary: '9 位',
        outputSummary: '排序完成，首位 Atlas Flow（逾期尾款联动）',
        retryCount: 0,
      },
      {
        name: '生成跟进待办',
        status: '成功',
        inputSummary: '9 位',
        outputSummary: '待办已创建并指派到各负责人',
        retryCount: 0,
        objects: ['9 条待办'],
      },
    ],
  },
  {
    id: 'RUN-2609-1606',
    automationCode: 'AM-003',
    automationName: '新询盘首次响应',
    trigger: '事件：INQ-2609-071（NordPipe GmbH）',
    startedAt: '2026-09-16 09:41',
    durationSec: 26,
    status: '成功',
    objectSummary: '询盘 INQ-2609-071 首封回复草稿已生成，待王强确认',
    steps: [
      {
        name: '解析询盘产品与数量',
        status: '成功',
        inputSummary: 'DN100 止回阀 500 台，FOB 青岛',
        outputSummary: '产品族匹配：止回阀系列',
        retryCount: 0,
        objects: ['INQ-2609-071'],
      },
      {
        name: '检索产品与认证资料',
        status: '成功',
        inputSummary: 'DN100 止回阀 + PED',
        outputSummary: '命中产品页 2、PED 证书 1、参考案例 1',
        retryCount: 0,
      },
      {
        name: '起草首封回复',
        status: '成功',
        inputSummary: '产品资料 + 报价模板',
        outputSummary: '英文回复草稿已生成（含认证附件清单）',
        retryCount: 0,
      },
      {
        name: '等待负责人确认发送',
        status: '成功',
        inputSummary: '草稿',
        outputSummary: '已推送王强确认队列',
        retryCount: 0,
      },
    ],
  },
  {
    id: 'RUN-2609-1605',
    automationCode: 'AM-004',
    automationName: '新客户开发邮件序列',
    trigger: '定时 10:00',
    startedAt: '2026-09-15 10:00',
    durationSec: 128,
    status: '失败',
    objectSummary: '第 1 批 89 封中 82 封成功，7 封失败',
    failureReason:
      '发件邮箱 SMTP 连接超时（mail-02 账号），重试 2 次后仍失败；7 位收件人已回队列，故障待办已创建',
    steps: [
      {
        name: '圈选收件人并执行抑制名单检查',
        status: '成功',
        inputSummary: '新客户池 97 位',
        outputSummary: '89 位通过（剔除退订 5 / 黑名单 3）',
        retryCount: 0,
      },
      {
        name: '按模板生成个性化开发信',
        status: '成功',
        inputSummary: '开发信模板 v3',
        outputSummary: '89 封生成完成',
        retryCount: 0,
      },
      {
        name: '批次发送确认',
        status: '成功',
        inputSummary: '89 封',
        outputSummary: '周敏批准第 1 批（AP-2609-002）',
        retryCount: 0,
      },
      {
        name: '进入发送队列（限速）',
        status: '失败',
        inputSummary: '82 成功后连接 mail-02',
        outputSummary: 'SMTP 超时（30s × 3 次）',
        retryCount: 2,
      },
    ],
  },
  {
    id: 'RUN-2609-1604',
    automationCode: 'AM-006',
    automationName: '报价到期提醒',
    trigger: '定时 08:00',
    startedAt: '2026-09-16 08:00',
    durationSec: 6,
    status: '成功',
    objectSummary: '2 份报价 7 天内到期，已提醒负责人',
    steps: [
      {
        name: '扫描即将到期报价',
        status: '成功',
        inputSummary: '在途报价 7 份',
        outputSummary: 'QT-2609-118、QT-2609-110 于 7 天内到期',
        retryCount: 0,
        objects: ['QT-2609-118', 'QT-2609-110'],
      },
      {
        name: '生成提醒待办',
        status: '成功',
        inputSummary: '2 份',
        outputSummary: '待办已创建',
        retryCount: 0,
      },
    ],
  },
  {
    id: 'RUN-2609-1603',
    automationCode: 'AM-008',
    automationName: '回款逾期提醒',
    trigger: '定时 09:30',
    startedAt: '2026-09-16 09:30',
    durationSec: 8,
    status: '成功',
    objectSummary: '2 笔逾期应收生成催收待办与催款函草稿',
    steps: [
      {
        name: '筛选逾期应收',
        status: '成功',
        inputSummary: '应收计划 12 笔',
        outputSummary: 'SO-2603-011 尾款逾期 6 天 / SO-2603-022 定金逾期 5 天',
        retryCount: 0,
        objects: ['SO-2603-011', 'SO-2603-022'],
      },
      {
        name: '生成催收待办与函件草稿',
        status: '成功',
        inputSummary: '2 笔',
        outputSummary: '催款函草稿 ×2 已生成',
        retryCount: 0,
      },
      {
        name: '逾期超 7 天升级提醒',
        status: '跳过',
        inputSummary: '最大逾期 6 天',
        outputSummary: '未达升级阈值',
        retryCount: 0,
      },
    ],
  },
  {
    id: 'RUN-2609-1602',
    automationCode: 'AM-007',
    automationName: '订单节点播报',
    trigger: '事件：SO-2603-018 里程碑变更',
    startedAt: '2026-09-16 08:05',
    durationSec: 9,
    status: '成功',
    objectSummary: 'SO-2603-018 生产完成 62%，按期风险低',
    steps: [
      {
        name: '读取里程碑变更',
        status: '成功',
        inputSummary: '生产节点进度更新',
        outputSummary: 'SO-2603-018 生产 62%',
        retryCount: 0,
        objects: ['SO-2603-018'],
      },
      {
        name: '评估交期风险',
        status: '成功',
        inputSummary: '排产 + 交期 10-20',
        outputSummary: '风险评级：低',
        retryCount: 0,
      },
      {
        name: '播报并生成待办',
        status: '成功',
        inputSummary: '播报内容',
        outputSummary: '已播报至工作台',
        retryCount: 0,
      },
    ],
  },
  {
    id: 'RUN-2609-1601',
    automationCode: 'AM-009',
    automationName: '经营日报',
    trigger: '定时 18:30',
    startedAt: '2026-09-15 18:30',
    durationSec: 54,
    status: '成功',
    objectSummary: '09-15 日报已发布到工作台',
    steps: [
      {
        name: '汇总当日业务指标',
        status: '成功',
        inputSummary: 'CRM / 订单 / 邮件 / 自动化',
        outputSummary: '新增询盘 5、报价 3、发信 82、自动化执行 6',
        retryCount: 0,
      },
      {
        name: '生成日报草稿',
        status: '成功',
        inputSummary: '指标集',
        outputSummary: '日报草稿生成（含 3 项今日重点）',
        retryCount: 0,
      },
      {
        name: '发布到工作台',
        status: '成功',
        inputSummary: '日报草稿',
        outputSummary: '已发布',
        retryCount: 0,
      },
    ],
  },
  {
    id: 'RUN-2609-1600',
    automationCode: 'AM-005',
    automationName: '询盘催回复',
    trigger: '定时 10:00',
    startedAt: '2026-09-16 10:00',
    durationSec: 7,
    status: '成功',
    objectSummary: '2 条询盘超 3 天未回复，草稿已生成',
    steps: [
      {
        name: '筛选 3 天未回复询盘',
        status: '成功',
        inputSummary: '在途询盘 14 条',
        outputSummary: 'INQ-2609-068、INQ-2609-052 超时',
        retryCount: 0,
        objects: ['INQ-2609-068', 'INQ-2609-052'],
      },
      {
        name: '生成催复邮件草稿',
        status: '成功',
        inputSummary: '2 条',
        outputSummary: '草稿 ×2 已生成，待负责人发送',
        retryCount: 0,
      },
    ],
  },
  {
    id: 'RUN-2609-1544',
    automationCode: 'AM-003',
    automationName: '新询盘首次响应',
    trigger: '事件：INQ-2609-058（Mekong Industrial）',
    startedAt: '2026-09-15 15:22',
    durationSec: 31,
    status: '部分成功',
    objectSummary: '草稿已生成，但使用了降级模板（知识库检索超时）',
    failureReason:
      '知识库向量检索超时 8s，自动降级为通用模板回复；建议后续补充卫生级管件产品资料',
    steps: [
      {
        name: '解析询盘产品与数量',
        status: '成功',
        inputSummary: '卫生级管件 300 件（来图）',
        outputSummary: '未匹配到标准产品族（定制件）',
        retryCount: 0,
        objects: ['INQ-2609-058'],
      },
      {
        name: '检索产品与认证资料',
        status: '失败',
        inputSummary: '卫生级管件',
        outputSummary: '向量检索超时',
        retryCount: 1,
      },
      {
        name: '起草首封回复',
        status: '成功',
        inputSummary: '降级：通用模板',
        outputSummary: '已生成通用回复草稿并标注「待补充技术参数」',
        retryCount: 0,
      },
      {
        name: '等待负责人确认发送',
        status: '跳过',
        inputSummary: '—',
        outputSummary: '合并到草稿确认步骤',
        retryCount: 0,
      },
    ],
  },
];

// ---------- 系统规则（示例） ----------

export interface SystemRule {
  id: string;
  title: string;
  value: string;
  detail: string;
}

export const SYSTEM_RULES: SystemRule[] = [
  {
    id: 'rule-timezone',
    title: '时区',
    value: 'Asia/Shanghai (UTC+8)',
    detail: '每个自动化显式保存 IANA 时区，跨时区收件人按其本地时间投递。',
  },
  {
    id: 'rule-quiet',
    title: '静默时段',
    value: '每天 22:00 – 08:00',
    detail: '静默时段内暂停批量外发与设备操作，仅生成草稿并在次日队列执行。',
  },
  {
    id: 'rule-limit',
    title: '每日上限',
    value: '单活动 ≤ 200 封 / 单邮箱 ≤ 100 封',
    detail: '邮件类自动化按活动与邮箱双维度限流，超出部分顺延到次日。',
  },
  {
    id: 'rule-dedupe',
    title: '重复过滤',
    value: '同客户 7 天内不重复同类触达',
    detail:
      '同一客户 + 同一模板 + 7 天窗口内自动去重；活动级幂等键防止重复发送。',
  },
  {
    id: 'rule-suppression',
    title: '退订 / 黑名单',
    value: '一律跳过并写入抑制名单',
    detail: '退订、投诉、硬退信与 CRM 禁联客户在任何发送前强制剔除，不可覆盖。',
  },
  {
    id: 'rule-retry',
    title: '失败重试',
    value: '指数退避，最多 3 次',
    detail: '失败按 1/5/15 分钟退避重试；连续失败自动暂停自动化并通知负责人。',
  },
];

// ---------- 聚合与结构化草案 ----------

export interface AutomationKpis {
  running: number;
  executedToday: number;
  pendingApprovals: number;
  failedRecent: number;
  paused: number;
  avgSuccessRate: number;
  /** 成功率/失败口径的统计窗口（天） */
  windowDays: number;
  /** 窗口内是否有终态运行；为 false 时成功率无意义（页面显示 —） */
  hasWindowData: boolean;
  /** 窗口内终态运行数（成功率分母） */
  settledRuns: number;
  /** 窗口内失败类运行数（失败+已取消+已错过） */
  badRuns: number;
  /** 运行中按来源拆分：业务自动化 / AI 定时任务 */
  runningBusiness: number;
  runningTask: number;
}

/** 示例数据基准日（与运行记录日期保持一致，避免随真实时间漂移） */
export const DEMO_TODAY = '2026-09-16';

/** 成功率与「近期失败」的统计窗口 */
export const KPI_WINDOW_DAYS = 7;

function runTimeMs(run: AutomationRun): number {
  if (run.startedAtIso) {
    const t = Date.parse(run.startedAtIso);
    if (Number.isFinite(t)) return t;
  }
  const t = Date.parse(run.startedAt.replace(' ', 'T'));
  return Number.isFinite(t) ? t : 0;
}

function localDayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 总览 KPI。口径（与页面文案一致，可逐条回溯到记录）：
 * - 运行中：状态为「运行中」的自动化/任务数（业务自动化与 AI 定时任务相加，二者互斥不重复计）
 * - 今日已执行：本地时区今天开始运行的次数（示例数据按 DEMO_TODAY 计）
 * - 失败（近期）：窗口内 failed/cancelled/missed 的运行数
 * - 平均成功率：窗口内 成功 /（成功+失败+已取消），排除排队/运行中/待重试
 */
export function getAutomationKpis(): AutomationKpis {
  const windowStart = Date.now() - KPI_WINDOW_DAYS * 24 * 3600 * 1000;
  const todayKey = localDayKey(Date.now());
  const inWindow = (run: AutomationRun): boolean => {
    // 示例数据没有 ISO 时间戳，不参与窗口过滤，避免回退模式整屏为 0
    if (!run.startedAtIso) return true;
    return runTimeMs(run) >= windowStart;
  };
  const windowRuns = AUTOMATION_RUNS.filter(inWindow);
  const settled = windowRuns.filter((run) =>
    RUN_SETTLED_STATUSES.includes(run.status),
  );
  const bad = windowRuns.filter((run) => RUN_BAD_STATUSES.includes(run.status));
  const ok = settled.filter((run) => run.status === '成功').length;
  const running = BUSINESS_AUTOMATIONS.filter(
    (item) => item.status === '运行中',
  );
  return {
    running: running.length,
    executedToday: AUTOMATION_RUNS.filter((run) =>
      run.startedAtIso
        ? localDayKey(runTimeMs(run)) === todayKey
        : run.startedAt.startsWith(DEMO_TODAY),
    ).length,
    pendingApprovals: APPROVAL_ITEMS.filter((item) => item.state === '待确认')
      .length,
    failedRecent: bad.length,
    paused: BUSINESS_AUTOMATIONS.filter((item) => item.status === '已暂停')
      .length,
    avgSuccessRate: settled.length ? Math.round((ok / settled.length) * 100) : 0,
    windowDays: KPI_WINDOW_DAYS,
    hasWindowData: settled.length > 0,
    settledRuns: settled.length,
    badRuns: bad.length,
    runningBusiness: running.filter((item) => item.source === 'business').length,
    runningTask: running.filter((item) => item.source === 'task').length,
  };
}

// ---------- 一句话创建：结构化草案预览（前端示例） ----------

export interface AutomationDraft {
  name: string;
  goal: string;
  objects: string[];
  dataSources: string[];
  steps: string[];
  frequency: string;
  sendTime: string;
  owner: string;
  stopCondition: string;
  riskActions: string[];
  /** 基于关键词匹配到的示例模板 */
  matchedTemplate: string;
  disclaimer: string;
}

interface DraftBlueprint {
  keywords: string[];
  draft: Omit<AutomationDraft, 'goal' | 'matchedTemplate' | 'disclaimer'>;
}

const DRAFT_BLUEPRINTS: DraftBlueprint[] = [
  {
    keywords: ['公海', '补充客户', '新增客户', '领客户'],
    draft: {
      name: '公海客户每日补充',
      objects: ['客户（公海 → 私海）'],
      dataSources: ['CRM 公海池', '海关数据（知识库）', '展会名录（知识库）'],
      steps: [
        '读取公海回收策略',
        '检索候选客户并按行业/地区过滤',
        '去重后生成认领建议清单',
        '负责人确认归属变更（审批闸口）',
        '执行认领并写入客户时间线',
      ],
      frequency: '每天 1 次',
      sendTime: '09:00（Asia/Shanghai）',
      owner: '待指定（建议：获客专员）',
      stopCondition: '连续 5 天无可匹配候选客户时暂停并通知负责人',
      riskActions: ['客户归属变更（需人工确认）'],
    },
  },
  {
    keywords: [
      '开发信',
      '邮件序列',
      '群发',
      '批量邮件',
      '营销邮件',
      '开发邮件',
    ],
    draft: {
      name: '新客户开发邮件序列',
      objects: ['客户', '邮件活动'],
      dataSources: ['CRM 新客户池', '开发信模板库'],
      steps: [
        '圈选收件人并执行退订/黑名单检查',
        '按模板生成个性化开发信',
        '批次发送确认（审批闸口）',
        '进入发送队列（限速、静默时段规避）',
        '回复/退订时退出序列并写回 CRM',
      ],
      frequency: '工作日 1 批',
      sendTime: '10:00（Asia/Shanghai）',
      owner: '待指定（建议：邮件营销负责人）',
      stopCondition: '客户回复或退订后立即退出序列；连续失败自动暂停',
      riskActions: ['批量外发（逐批人工确认）', '客户触达频率受限'],
    },
  },
  {
    keywords: ['询盘', '催回复', '催复', '未回复'],
    draft: {
      name: '询盘催回复',
      objects: ['询盘', '邮件草稿'],
      dataSources: ['CRM 询盘', '跟进记录'],
      steps: ['筛选超时未回复询盘', '生成催复邮件草稿（不直接发送）'],
      frequency: '每天 1 次',
      sendTime: '10:00（Asia/Shanghai）',
      owner: '待指定（建议：销售负责人）',
      stopCondition: '询盘关闭或已转订单后停止',
      riskActions: [],
    },
  },
  {
    keywords: ['报价', '报价到期', '报价提醒'],
    draft: {
      name: '报价到期提醒',
      objects: ['报价'],
      dataSources: ['订单中心报价表'],
      steps: ['扫描 7 天内到期报价', '生成提醒待办'],
      frequency: '每天 1 次',
      sendTime: '08:00（Asia/Shanghai）',
      owner: '待指定（建议：销售内勤）',
      stopCondition: '无（持续运行）',
      riskActions: [],
    },
  },
  {
    keywords: ['回款', '应收', '催款', '逾期'],
    draft: {
      name: '回款逾期提醒',
      objects: ['应收计划', '催款函草稿'],
      dataSources: ['订单中心应收与回款'],
      steps: [
        '筛选逾期应收',
        '生成催收待办与催款函草稿',
        '逾期超 7 天升级提醒主管',
      ],
      frequency: '每天 1 次',
      sendTime: '09:30（Asia/Shanghai）',
      owner: '待指定（建议：财务）',
      stopCondition: '应收结清后停止',
      riskActions: [],
    },
  },
  {
    keywords: ['日报', '每日报告', '经营汇总', '经营报告'],
    draft: {
      name: '经营日报',
      objects: ['日报'],
      dataSources: ['CRM 看板', '订单中心', '邮件业务看板', '自动化运行记录'],
      steps: ['汇总当日业务指标', '生成日报草稿', '发布到工作台'],
      frequency: '每天 1 次',
      sendTime: '18:30（Asia/Shanghai）',
      owner: '待指定（建议：经营分析）',
      stopCondition: '无（持续运行）',
      riskActions: [],
    },
  },
  {
    keywords: ['订单', '节点', '生产进度', '交期'],
    draft: {
      name: '订单节点提醒',
      objects: ['销售订单', '履约节点'],
      dataSources: ['订单中心履约进度'],
      steps: ['读取里程碑变更', '评估交期风险', '播报并生成待办'],
      frequency: '事件触发（里程碑变更时）',
      sendTime: '实时',
      owner: '待指定（建议：跟单员）',
      stopCondition: '订单完成或取消后停止',
      riskActions: [],
    },
  },
  {
    keywords: ['跟进', '提醒我', '待办'],
    draft: {
      name: '客户跟进提醒',
      objects: ['客户', '待办'],
      dataSources: ['CRM 客户表（最近联系时间）'],
      steps: ['筛选超期未跟进客户', '按意向等级与成交概率排序', '生成跟进待办'],
      frequency: '工作日 1 次',
      sendTime: '08:30（Asia/Shanghai）',
      owner: '待指定（建议：各业务员本人）',
      stopCondition: '无（持续运行）',
      riskActions: [],
    },
  },
];

export const DRAFT_DISCLAIMER =
  '前端预览草案：仅按关键词匹配示例模板生成，未经后端校验（引用对象/权限/频率/限额/停止条件）与 dry-run，未发布到调度器。';

// ---------------------------------------------------------------------------
// 真实后端接入：运行事实源 = /api/tasks（scheduled_tasks）+ /api/tasks/:id/runs
// （task_runs）；治理层 = /api/business/automations（定义/审批/版本）。两者按
// scheduled_task_id 关联去重。载入成功后原地替换 BUSINESS_AUTOMATIONS /
// AUTOMATION_RUNS / APPROVAL_ITEMS（引用稳定，getAutomationKpis 共用同一数组）；
// 两个治理/调度接口都不可用时返回 source:'demo'，由 useDataSource 按是否
// 显式示例模式决定展示示例数据还是错误态。
// ---------------------------------------------------------------------------

import { api } from '../api/client';

export type AutomationBoardSource = 'real' | 'real_empty' | 'demo';

export interface AutomationBoardLoadResult {
  source: AutomationBoardSource;
  reason?: string;
  /** 真实模式：本次载入的自动化/任务数与运行数 */
  automationCount?: number;
  runCount?: number;
  /** 部分接口不可用时的提示（仍按真实数据展示） */
  warning?: string;
}

type Row = Record<string, unknown>;

const strA = (v: unknown): string => (v == null ? '' : String(v));
const numA = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** business_automations.status → 页面状态 */
const STATUS_ZH: Record<string, AutomationStatus> = {
  published: '运行中',
  paused: '已暂停',
  pending_approval: '待审批',
  draft: '草稿',
};

/** scheduled_tasks.status → 页面状态（调度器真实状态） */
const TASK_STATUS_ZH: Record<string, AutomationStatus> = {
  active: '运行中',
  paused: '已暂停',
  completed: '已完成',
  parsing: '草稿',
};

/** task_runs.status → 页面状态（对齐后端 TaskRunStatus 全量词表） */
const RUN_ZH: Record<string, RunStatus> = {
  queued: '排队中',
  running: '运行中',
  retry_wait: '待重试',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
  missed: '已错过',
  delivered: '已送达',
  // 兼容旧版任务日志镜像（legacy normalize 前的取值）
  error: '失败',
  completed: '成功',
};

const RUN_TRIGGER_ZH: Record<string, string> = {
  scheduled: '定时',
  manual: '手动',
  backfill: '补跑',
};

function ownerLabelA(ownerUserId: string, me: string | null): string {
  if (!ownerUserId) return '—';
  return me && ownerUserId === me ? '我' : '同事';
}

function spliceA<T>(target: T[], next: T[]): void {
  target.length = 0;
  for (const item of next) target.push(item);
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** ISO（UTC）→ 本地时区 "YYYY-MM-DD HH:mm"；非法值原样截断 */
function fmtLocalA(value: string): string {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return value.slice(0, 16).replace('T', ' ');
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function truncA(value: string, max = 160): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 定时任务的展示名：取 prompt 首行 */
function taskTitleA(prompt: string, id: string): string {
  const line = (prompt || '').split('\n')[0].trim();
  return line ? truncA(line, 46) : `定时任务 ${id.slice(0, 8)}`;
}

/** 调度表达式的可读描述 */
function scheduleLabelA(scheduleType: string, scheduleValue: string): string {
  if (scheduleType === 'cron') return `定时 ${scheduleValue}`;
  if (scheduleType === 'once')
    return `单次 ${scheduleValue.slice(0, 16).replace('T', ' ')}`;
  if (scheduleType === 'interval') {
    const ms = Number(scheduleValue);
    if (Number.isFinite(ms) && ms >= 86_400_000)
      return `每 ${Math.round(ms / 86_400_000)} 天`;
    if (Number.isFinite(ms) && ms >= 3_600_000)
      return `每 ${Math.round(ms / 3_600_000)} 小时`;
    if (Number.isFinite(ms) && ms > 0) return `每 ${Math.round(ms / 60_000)} 分钟`;
  }
  return '手动触发';
}

const errMsgOf = (err: unknown): string =>
  err && typeof err === 'object' && 'message' in err
    ? String((err as { message: unknown }).message)
    : '请求失败';

/**
 * 载入自动化看板。
 *
 * 运行事实源是调度器（scheduled_tasks + task_runs），业务自动化
 * （business_automations）是叠加其上的治理层（定义/审批/版本）。二者通过
 * scheduled_task_id 关联：已发布的业务自动化不再单独计一行，避免重复计数。
 * 两个接口都不可用时返回示例数据来源；是否允许展示由 useDataSource 决定。
 */
export async function loadAutomationBoardFromApi(
  currentUserId: string | null,
): Promise<AutomationBoardLoadResult> {
  const warnings: string[] = [];

  // ① 运行事实源：可见的系统定时任务（含数字员工/对话创建的任务）
  let tasks: Row[] = [];
  let groupNames: Record<string, string> = {};
  let tasksOk = false;
  try {
    const res = await api.get<{
      tasks: Row[];
      groupNames?: Record<string, string>;
    }>('/api/tasks');
    tasks = res.tasks ?? [];
    groupNames = res.groupNames ?? {};
    tasksOk = true;
  } catch (err) {
    warnings.push(`定时任务接口不可用（${errMsgOf(err)}）`);
  }

  // ② 治理层：业务自动化定义（草稿/待审批/已发布/已暂停）
  let autoRows: Row[] = [];
  let autosOk = false;
  try {
    const list = await api.get<{ automations: Row[] }>(
      '/api/business/automations',
    );
    autoRows = (list.automations ?? []).filter((r) => STATUS_ZH[strA(r.status)]);
    autosOk = true;
  } catch (err) {
    warnings.push(`业务自动化接口不可用（${errMsgOf(err)}）`);
  }

  if (!tasksOk && !autosOk) {
    return {
      source: 'demo',
      reason: warnings.join('；') || '真实接口不可用',
    };
  }

  // ③ 业务自动化详情（最新版本 steps/limits/stop_conditions），首期限 20 个
  const details = new Map<
    string,
    { steps: AutomationStepDef[]; limits: Row; stop: Row }
  >();
  await Promise.all(
    autoRows.slice(0, 20).map(async (r) => {
      const id = strA(r.id);
      try {
        const d = await api.get<{ versions: Array<{ definition: unknown }> }>(
          `/api/business/automations/${id}`,
        );
        const def = (d.versions?.[0]?.definition ?? {}) as Row;
        const rawSteps = Array.isArray(def.steps) ? (def.steps as Row[]) : [];
        details.set(id, {
          steps: rawSteps.map((s) => ({
            name: strA(s.description) || strA(s.key),
            tool: strA(s.tool),
          })),
          limits: (def.limits ?? {}) as Row,
          stop: (def.stop_conditions ?? {}) as Row,
        });
      } catch {
        // 详情缺失不阻塞列表
      }
    }),
  );

  // ④ 每个任务的运行记录（运行历史的事实源），首期限 30 个任务
  // limit 取后端上限 200：按天跑的任务要能看到三个月以上的历史，
  // 只取 20 条会让「运行历史」永远只有最近两三周。
  const runsByTask = new Map<string, Row[]>();
  await Promise.all(
    tasks.slice(0, 30).map(async (t) => {
      const id = strA(t.id);
      try {
        const rd = await api.get<{ runs: Row[] }>(
          `/api/tasks/${id}/runs?limit=200`,
        );
        runsByTask.set(
          id,
          (rd.runs ?? []).filter((x) => RUN_ZH[strA(x.status)]),
        );
      } catch {
        // 单个任务的运行记录缺失不阻塞看板
      }
    }),
  );

  const autoByTask = new Map<string, Row>();
  for (const r of autoRows) {
    const taskId = strA(r.scheduled_task_id);
    if (taskId) autoByTask.set(taskId, r);
  }
  const codeByAutoId = new Map<string, string>();
  autoRows.forEach((r, i) =>
    codeByAutoId.set(strA(r.id), `AM-${String(i + 1).padStart(3, '0')}`),
  );

  const automations: BusinessAutomation[] = [];
  /** taskId → 运行记录展示所需的归属信息 */
  const unitByTask = new Map<
    string,
    { code: string; name: string; source: AutomationSource; workspace: string }
  >();

  // 2026-11-26 docs/201 §11.3：回收站里的任务不再进主清单。
  // 改前用的 tasks 全量，导致「定时任务」页签删掉的任务仍作为一行留在
  // 「自动化」清单（状态显示已暂停，看起来还活着）。
  const deletedTaskIds = new Set(
    (tasksOk ? tasks : []).filter((t) => !!t.deleted_at).map((t) => strA(t.id)),
  );
  const taskRows = (tasksOk ? tasks : []).filter((t) => !t.deleted_at);
  taskRows.forEach((t) => {
    const taskId = strA(t.id);
    const auto = autoByTask.get(taskId);
    const autoId = auto ? strA(auto.id) : '';
    const runs = runsByTask.get(taskId) ?? [];
    const latest = runs[0];
    const settled = runs.filter((x) =>
      RUN_SETTLED_STATUSES.includes(RUN_ZH[strA(x.status)]),
    );
    const settledOk = settled.filter(
      (x) => RUN_ZH[strA(x.status)] === '成功',
    ).length;
    const code = auto
      ? (codeByAutoId.get(autoId) ?? `AM-${autoId.slice(0, 6).toUpperCase()}`)
      : `TK-${taskId.slice(0, 8).toUpperCase()}`;
    const name = auto
      ? strA(auto.name)
      : taskTitleA(strA(t.prompt), taskId);
    const workspace =
      groupNames[strA(t.chat_jid)] ?? strA(t.group_folder) ?? '';
    const lastRunIso =
      strA(t.last_run) ||
      (latest ? strA(latest.started_at) || strA(latest.scheduled_for) : '');
    automations.push({
      id: autoId || taskId,
      code,
      name,
      goal: auto
        ? strA(auto.goal)
        : truncA(strA(t.prompt), 220),
      status: TASK_STATUS_ZH[strA(t.status)] ?? '草稿',
      triggerType: '定时',
      triggerRule: scheduleLabelA(
        strA(t.schedule_type),
        strA(t.schedule_value),
      ),
      timezone: auto ? strA(auto.timezone) || 'Asia/Shanghai' : 'Asia/Shanghai',
      owner: ownerLabelA(
        strA(auto?.owner_user_id ?? t.created_by),
        currentUserId,
      ),
      riskLevel: (
        ['低', '中', '高'].includes(strA(auto?.risk_level))
          ? strA(auto?.risk_level)
          : '中'
      ) as RiskLevel,
      nextRunAt: strA(t.next_run) ? fmtLocalA(strA(t.next_run)) : undefined,
      lastRunAt: lastRunIso ? fmtLocalA(lastRunIso) : null,
      lastResult: latest ? RUN_ZH[strA(latest.status)] : '—',
      successRate: settled.length
        ? Math.round((settledOk / settled.length) * 100)
        : null,
      objects: [],
      dataSources: [],
      steps: auto ? (details.get(autoId)?.steps ?? []) : [],
      stopCondition: (() => {
        const stop = auto ? details.get(autoId)?.stop : undefined;
        return stop && Object.keys(stop).length > 0
          ? truncA(JSON.stringify(stop), 160)
          : '无（持续运行）';
      })(),
      riskActions: [],
      dailyLimit: (() => {
        const max = numA(auto ? details.get(autoId)?.limits.daily_max : 0);
        return max > 0 ? `≤ ${max}/天` : undefined;
      })(),
      version: auto ? numA(auto.current_version) || 1 : 1,
      source: auto ? 'business' : 'task',
      taskId,
      workspaceName: workspace,
    });
    unitByTask.set(taskId, {
      code,
      name,
      source: auto ? 'business' : 'task',
      workspace,
    });
  });

  // 未落到调度器的业务自动化（草稿/待审批）单独成行，便于继续走审批流程
  autoRows.forEach((r) => {
    const taskId = strA(r.scheduled_task_id);
    if (taskId && unitByTask.has(taskId)) return;
    // 关联的调度任务已进回收站，或自动化本身已归档：不在主清单出现
    if (taskId && deletedTaskIds.has(taskId)) return;
    if (strA(r.status) === 'archived') return;
    const id = strA(r.id);
    automations.push({
      id,
      code: codeByAutoId.get(id) ?? `AM-${id.slice(0, 6).toUpperCase()}`,
      name: strA(r.name),
      goal: strA(r.goal),
      status: STATUS_ZH[strA(r.status)],
      triggerType: strA(r.trigger_type) === 'schedule' ? '定时' : '手动',
      triggerRule: strA(r.schedule_expr) || '手动触发',
      timezone: strA(r.timezone) || 'Asia/Shanghai',
      owner: ownerLabelA(strA(r.owner_user_id), currentUserId),
      riskLevel: (
        ['低', '中', '高'].includes(strA(r.risk_level))
          ? strA(r.risk_level)
          : '中'
      ) as RiskLevel,
      nextRunAt: undefined,
      lastRunAt: null,
      lastResult: '—',
      successRate: null,
      objects: [],
      dataSources: [],
      steps: details.get(id)?.steps ?? [],
      stopCondition: (() => {
        const stop = details.get(id)?.stop;
        return stop && Object.keys(stop).length > 0
          ? truncA(JSON.stringify(stop), 160)
          : '无（持续运行）';
      })(),
      riskActions: [],
      dailyLimit: (() => {
        const max = numA(details.get(id)?.limits.daily_max);
        return max > 0 ? `≤ ${max}/天` : undefined;
      })(),
      version: numA(r.current_version) || 1,
      source: 'business',
      taskId: null,
      workspaceName: '',
    });
  });

  // ⑤ 运行历史：所有可见任务的 task_runs（时间倒序）
  const allRuns: AutomationRun[] = [];
  taskRows.forEach((t) => {
    const taskId = strA(t.id);
    const unit = unitByTask.get(taskId);
    if (!unit) return;
    (runsByTask.get(taskId) ?? []).forEach((x) => {
      const status = RUN_ZH[strA(x.status)];
      if (!status) return;
      const startedIso =
        strA(x.started_at) || strA(x.scheduled_for) || strA(x.created_at);
      const error = strA(x.error);
      const result = strA(x.result);
      allRuns.push({
        id: strA(x.id),
        automationCode: unit.code,
        automationName: unit.name,
        trigger: RUN_TRIGGER_ZH[strA(x.trigger_type)] ?? '定时',
        startedAt: fmtLocalA(startedIso),
        startedAtIso: startedIso,
        durationSec: Math.round(numA(x.duration_ms) / 1000),
        status,
        objectSummary: unit.workspace,
        steps: [],
        failureReason: error ? truncA(error, 200) : undefined,
        resultSummary: !error && result ? truncA(result, 200) : undefined,
        attempt: numA(x.attempt) || 1,
        source: unit.source,
        taskId,
        workspaceName: unit.workspace,
      });
    });
  });
  allRuns.sort((a, b) => {
    const ta = a.startedAtIso ? Date.parse(a.startedAtIso) : 0;
    const tb = b.startedAtIso ? Date.parse(b.startedAtIso) : 0;
    return tb - ta;
  });

  spliceA(BUSINESS_AUTOMATIONS, automations);
  spliceA(AUTOMATION_RUNS, allRuns);

  // ⑥ 待审批的发布事项 → 人审队列（真实为自动化发布；邮件外发/待办审批下一批接入）
  const approvals: ApprovalItem[] = autoRows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => strA(r.status) === 'pending_approval')
    .map(({ r, i }) => {
      const risk = (
        ['低', '中', '高'].includes(strA(r.risk_level))
          ? strA(r.risk_level)
          : '中'
      ) as RiskLevel;
      return {
        id: `apr-auto-${strA(r.id)}`,
        code: `AP-${strA(r.id).slice(0, 8).toUpperCase()}`,
        kind: '自动化发布' as const,
        title: `发布自动化「${strA(r.name)}」`,
        detail: `${strA(r.goal) || '（无目标描述）'}；触发：${
          strA(r.trigger_type) === 'schedule'
            ? `定时 ${strA(r.schedule_expr)}`
            : '手动'
        }（${strA(r.timezone) || 'Asia/Shanghai'}）。批准后由管理员发布到系统调度器定时执行；驳回则退回草稿。`,
        applicant: ownerLabelA(strA(r.owner_user_id), currentUserId),
        requestedAt: fmtLocalA(strA(r.updated_at)),
        riskLevel: risk,
        objects: [strA(r.name) || strA(r.id)],
        state: '待确认' as const,
        relatedAutomationCode:
          codeByAutoId.get(strA(r.id)) ?? `AM-${String(i + 1).padStart(3, '0')}`,
        automationId: strA(r.id),
        // 优先使用待审批记录的提交人（管理员可能代他人提交）；旧接口无该字段
        // 时回退创建人/负责人，最终仍以后端审批回避校验为准。
        requesterId:
          strA(r.pending_requester_id) ||
          strA(r.created_by) ||
          strA(r.owner_user_id),
      };
    });
  spliceA(APPROVAL_ITEMS, approvals);

  return {
    source: automations.length === 0 && allRuns.length === 0 ? 'real_empty' : 'real',
    automationCount: automations.length,
    runCount: allRuns.length,
    warning: warnings.length ? warnings.join('；') : undefined,
  };
}

/**
 * 一句话 → 结构化草案预览。
 * 纯前端示例：只做关键词模板匹配，不调用模型、不生成可执行内容。
 */
export function buildDraftPreview(prompt: string): AutomationDraft {
  const text = prompt.trim();
  const hit = DRAFT_BLUEPRINTS.find((blueprint) =>
    blueprint.keywords.some((keyword) => text.includes(keyword)),
  );
  if (hit) {
    return {
      ...hit.draft,
      goal: text,
      matchedTemplate: hit.draft.name,
      disclaimer: DRAFT_DISCLAIMER,
    };
  }
  return {
    name: '自定义自动化（未匹配示例模板）',
    goal: text,
    objects: ['待定义'],
    dataSources: ['待定义（接入后端后由模型按数据字典选择）'],
    steps: ['待定义：接入后端后由模型生成并通过 JSON Schema 校验'],
    frequency: '待定义',
    sendTime: '待定义',
    owner: '待指定',
    stopCondition: '待定义',
    riskActions: [],
    matchedTemplate: '无（通用草案占位）',
    disclaimer: DRAFT_DISCLAIMER,
  };
}

/** 一句话创建视图的示例输入 */
export const DRAFT_EXAMPLES: string[] = [
  '每天早上从海关数据里找阀门行业的新客户，补充到我的公海',
  '给完成背调的新客户发三步开发信，有人回复就停',
  '询盘三天没回复就帮我起草一封催复邮件',
  '报价快到期提前一周提醒我跟进',
  '每天下午汇总今天的询盘、订单和邮件情况发日报',
];

// ---------------------------------------------------------------------------
// 真实模式写操作：草案生成（后端）→ 创建并提交审批 → 审批/发布 → 暂停/恢复。
// 后端红线：审批人不能是提交人；仅草稿可提交；发布需要已通过的审批记录。
// 调用方负责失败 toast 与成功后 reload（loadAutomationBoardFromApi）。
// ---------------------------------------------------------------------------

export interface BackendAutomationDraft {
  name: string;
  goal: string;
  trigger_type: string;
  schedule_hint?: string;
  timezone?: string;
  risk_level?: string;
  definition: {
    steps: Array<{ key: string; tool: string; description?: string }>;
    limits?: Record<string, unknown>;
    stop_conditions?: Record<string, unknown>;
    schedule_hint?: string;
  };
  meta?: {
    source?: string;
    matched_keywords?: string[];
    note?: string;
  };
}

export type MutationOutcome = { ok: true } | { ok: false; error: string };

/**
 * 创建结果必须区分「创建失败」与「已创建但提交审批失败」：
 * 后者已产生草稿，直接提示失败会让用户重复创建。
 */
export type CreateAutomationOutcome =
  | { ok: true; automationId: string }
  | { ok: false; error: string; automationId?: string };

/** 后端 draft 只给自然语言频率（如「工作日 09:30」），创建接口要求 5 段 cron。 */
export function cronFromScheduleHint(hint: string): string {
  const match = hint.match(/(每天|每日|工作日|周一至周五)\s*(\d{1,2}):(\d{2})/);
  if (!match) return '';
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (hour > 23 || minute > 59) return '';
  const weekday = match[1] === '工作日' || match[1] === '周一至周五';
  return `${minute} ${hour} * * ${weekday ? '1-5' : '*'}`;
}

/** 与后端 isValidScheduleValue('cron', …) 保持同一最小校验口径。 */
export function isValidCronExpression(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  return (
    parts.length === 5 && parts.every((part) => /^[\d*/,-]+$/.test(part))
  );
}

const errMsg = (err: unknown): string =>
  err && typeof err === 'object' && 'message' in err
    ? String((err as { message: unknown }).message)
    : '请求失败';

/** 一句话 → 后端结构化草案（仅数据查询/待办类工具组合，非 shell/代码） */
export async function draftAutomationFromPrompt(
  prompt: string,
): Promise<
  { ok: true; draft: BackendAutomationDraft } | { ok: false; error: string }
> {
  try {
    const res = await api.post<{ draft: BackendAutomationDraft }>(
      '/api/business/automations/draft-from-prompt',
      { prompt },
    );
    if (!res?.draft?.definition?.steps?.length) {
      return { ok: false, error: '后端未返回有效草案' };
    }
    return { ok: true, draft: res.draft };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

/** 创建自动化草稿并提交审批（进入待审批队列，等待管理员批准后发布） */
export async function createAutomationFromDraft(input: {
  draft: BackendAutomationDraft;
  /** 5 段 cron（Asia/Shanghai）；留空则创建手动触发 */
  scheduleExpr: string;
}): Promise<CreateAutomationOutcome> {
  const { draft, scheduleExpr } = input;
  const expr = scheduleExpr.trim();
  if (expr && !isValidCronExpression(expr)) {
    return {
      ok: false,
      error: 'cron 表达式必须为 5 段合法表达式，如 0 9 * * 1-5',
    };
  }
  let id = '';
  try {
    const created = await api.post<{ automation: { id?: unknown } }>(
      '/api/business/automations',
      {
        name: draft.name,
        goal: draft.goal,
        definition: draft.definition,
        trigger_type: expr ? 'schedule' : 'manual',
        ...(expr ? { schedule_expr: expr } : {}),
        timezone: draft.timezone || 'Asia/Shanghai',
        risk_level: draft.risk_level || '中',
      },
    );
    id = String(created?.automation?.id ?? '');
    if (!id) return { ok: false, error: '后端未返回自动化 ID' };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
  try {
    await api.post(`/api/business/automations/${id}/publish`);
    return { ok: true, automationId: id };
  } catch (err) {
    return {
      ok: false,
      error: `自动化已创建为草稿，但发布失败：${errMsg(err)}`,
      automationId: id,
    };
  }
}

/** 发布草稿到系统调度器（2026-11-26 docs/201 §12：审批层去掉后，草稿可直接发布）。
 *  用于创建成功但发布失败后的重试。 */
export async function publishAutomation(
  automationId: string,
): Promise<MutationOutcome> {
  try {
    await api.post(`/api/business/automations/${automationId}/publish`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

/** @deprecated 2026-11-26 docs/201 §12 起 UI 不再调用：审批层已去掉，草稿直接 publish。
 *  接口保留供将来多角色时接回。 */
export async function submitAutomation(
  automationId: string,
): Promise<MutationOutcome> {
  try {
    await api.post(`/api/business/automations/${automationId}/submit`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

/**
 * 发布审批决议：批准 = approve + publish（写入系统调度器）；
 * 驳回 = approve(rejected)（自动化退回草稿）。仅管理员，且审批回避由后端强制。
 * @deprecated 2026-11-26 docs/201 §12 起 UI 不再调用（审批层已去掉）。 */
export async function decideAutomationApproval(
  automationId: string,
  decision: 'approved' | 'rejected',
  decisionNote?: string,
): Promise<MutationOutcome> {
  try {
    await api.post(`/api/business/automations/${automationId}/approve`, {
      decision,
      ...(decisionNote ? { decision_note: decisionNote } : {}),
    });
    if (decision === 'approved') {
      await api.post(`/api/business/automations/${automationId}/publish`);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

/** 暂停 / 恢复已发布的自动化（同步暂停底层 scheduled_task） */
export async function setAutomationPaused(
  automationId: string,
  paused: boolean,
): Promise<MutationOutcome> {
  try {
    await api.post(
      `/api/business/automations/${automationId}/${paused ? 'pause' : 'resume'}`,
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

/** 立即执行已发布的自动化（手动触发自动化在发布后依赖该入口） */
export async function runAutomationNow(
  automationId: string,
): Promise<MutationOutcome> {
  try {
    await api.post(`/api/business/automations/${automationId}/run-now`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

// ---------------------------------------------------------------------------
// 运行详情：真实拉取（业务自动化走 /automation-runs/:id，可带步骤留痕与日志；
// AI 定时任务走 /tasks/runs/:id）。列表页只带摘要，详情必须现取，避免把
// 摘要当详情展示（旧的 steps 恒空就是这么来的）。
// ---------------------------------------------------------------------------

export interface RunDetailLog {
  time: string;
  status: string;
  text: string;
}

export interface RunDetail {
  run: AutomationRun;
  /** 步骤执行留痕（业务自动化才有） */
  steps: RunStep[];
  /** 运行日志（取不到时为空数组） */
  logs: RunDetailLog[];
  /** 步骤留痕是否可用（false = 该来源没有步骤级记录） */
  hasSteps: boolean;
}

const STEP_ZH: Record<string, StepStatus> = {
  success: '成功',
  failed: '失败',
  skipped: '跳过',
  running: '成功',
  pending: '跳过',
};

function mapRunRow(x: Row, base: AutomationRun): AutomationRun {
  const startedIso =
    strA(x.started_at) || strA(x.scheduled_for) || strA(x.created_at);
  const error = strA(x.error);
  const result = strA(x.result);
  const status = RUN_ZH[strA(x.status)] ?? base.status;
  return {
    ...base,
    id: strA(x.id) || base.id,
    startedAt: startedIso ? fmtLocalA(startedIso) : base.startedAt,
    startedAtIso: startedIso || base.startedAtIso,
    durationSec: Math.round(numA(x.duration_ms) / 1000),
    status,
    trigger: RUN_TRIGGER_ZH[strA(x.trigger_type)] ?? base.trigger,
    failureReason: error ? truncA(error, 400) : undefined,
    resultSummary: !error && result ? truncA(result, 400) : undefined,
    attempt: numA(x.attempt) || base.attempt || 1,
  };
}

export async function loadRunDetail(
  run: AutomationRun,
): Promise<{ ok: true; detail: RunDetail } | { ok: false; error: string }> {
  const runId = run.id;
  try {
    if (run.source === 'business') {
      const res = await api.get<{
        run: Row;
        logs?: Row[];
        step_runs?: Row[];
      }>(`/api/business/automation-runs/${runId}`);
      const steps: RunStep[] = (res.step_runs ?? []).map((s) => ({
        name: strA(s.step_key),
        status: STEP_ZH[strA(s.status)] ?? '跳过',
        inputSummary: strA(s.input_summary) || '—',
        outputSummary: strA(s.output_summary) || '—',
        retryCount: numA(s.retries),
        objects: [],
      }));
      const logs: RunDetailLog[] = (res.logs ?? []).map((l) => ({
        time: fmtLocalA(strA(l.run_at)),
        status: strA(l.status) === 'error' ? '失败' : '成功',
        text: truncA(
          strA(l.error) || strA(l.result) || '（无输出）',
          600,
        ),
      }));
      return {
        ok: true,
        detail: {
          run: mapRunRow(res.run ?? {}, run),
          steps,
          logs,
          hasSteps: steps.length > 0,
        },
      };
    }

    // AI 定时任务：只有运行记录本身（无步骤留痕）；执行结果与失败原因都在 run 行上
    const res = await api.get<{ run: Row }>(`/api/tasks/runs/${runId}`);
    const detailRun = mapRunRow(res.run ?? {}, run);
    return {
      ok: true,
      detail: { run: detailRun, steps: [], logs: [], hasSteps: false },
    };
  } catch (err) {
    return { ok: false, error: errMsg(err) };
  }
}

// ---------------------------------------------------------------------------
// 系统规则：与代码实际生效状态一一对应（旧的示例文案承诺了后端并没有的
// 重试/自动暂停，属于虚假承诺）。status 取值见 SystemRuleStatus。
// ---------------------------------------------------------------------------

export type SystemRuleStatus = '生效中' | '部分生效' | '规划中';

export interface SystemRuleReal {
  id: string;
  title: string;
  value: string;
  detail: string;
  status: SystemRuleStatus;
  /** 依据（代码位置或接口），便于核对 */
  evidence: string;
}

export const SYSTEM_RULES_REAL: SystemRuleReal[] = [
  {
    id: 'rule-approval',
    title: '高风险动作人审闸口',
    value: '发布与批量外发必须人工批准',
    detail:
      '业务自动化发布需管理员批准（审批人不得是提交人）；邮件活动的批量外发同样需先提交人审再批准，才能进入发送队列。',
    status: '生效中',
    evidence: 'business-automation.ts approve/publish；business-mail.ts 活动 submit→approve',
  },
  {
    id: 'rule-whitelist',
    title: '自动化步骤白名单',
    value: '仅允许 10 类业务工具',
    detail:
      '创建自动化时按白名单校验步骤工具（crm.query_pool / mail.enqueue_campaign / todo.create 等）；但执行层目前不做工具级强制，仍依赖 Agent 遵守 prompt 红线。',
    status: '部分生效',
    evidence: 'services/business/rules.ts AUTOMATION_TOOL_WHITELIST（校验层）',
  },
  {
    id: 'rule-suppress',
    title: '退订与禁联抑制',
    value: '发送前强制剔除',
    detail:
      '退订、投诉、硬退信与 CRM 禁联客户在邮件发送前真实执行抑制检查并落库，提交人审时即完成核对。',
    status: '生效中',
    evidence: 'business-mail.ts 提交人审前的抑制检查',
  },
  {
    id: 'rule-owner-scope',
    title: '归属隔离',
    value: '成员只看自己的私海 + 公海',
    detail:
      '自动化列表、dry-run 预演统计均按归属隔离；仅管理员可见全量数据，避免借预演探测他人客户规模。',
    status: '生效中',
    evidence: 'business-automation.ts dry-run 归属条件；GET /automations',
  },
  {
    id: 'rule-timezone',
    title: '时区显式保存',
    value: 'IANA 时区，默认 Asia/Shanghai',
    detail: '创建与校验时强制校验 IANA 时区，调度按保存的时区计算下次执行时间。',
    status: '生效中',
    evidence: 'business-automation.ts validate/create',
  },
  {
    id: 'rule-dryrun',
    title: '只读预演（dry-run）',
    value: '预估命中数与抑制数',
    detail:
      '按筛选条件统计预计命中客户数与抑制数，不执行任何业务动作，供发布前评估影响面。',
    status: '生效中',
    evidence: 'POST /api/business/automations/dry-run',
  },
  {
    id: 'rule-retry',
    title: '失败重试',
    value: '暂未实现（规划中）',
    detail:
      '当前失败即终止，不会自动重试；调度器保留 retry_wait 状态位但未启用指数退避策略。',
    status: '规划中',
    evidence: '—',
  },
  {
    id: 'rule-autopause',
    title: '连续失败自动暂停与通知',
    value: '暂未实现（规划中）',
    detail:
      '连续失败不会自动暂停，也不会推送告警；失败只能在自动化中心的运行记录里人工发现。',
    status: '规划中',
    evidence: '—',
  },
];
