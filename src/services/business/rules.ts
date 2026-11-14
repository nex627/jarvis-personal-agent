// 外贸业务规则纯函数（单一真相源）：状态机白名单、公海回收、去重键、毛利红线、
// 邮件抑制判定、自动化草案与校验。路由层只做鉴权与持久化，规则全部在此可测。

// ── 客户生命周期（唯一真相源：CRM 前端、驾驶舱漏斗、MCP 导入工具三处引用）────
// 「已开发」= 获客开发信已发出（business-mail autoClaimAfterSend 自动写入）。

export const LIFECYCLE_STAGES = [
  '线索',
  '已开发',
  '意向',
  '方案',
  '洽谈',
  '落地',
  '续约',
] as const;

export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

/** 非法阶段值一律归一化为「线索」，防止导入/自动化写脏数据。 */
export function normalizeLifecycleStage(value: unknown): LifecycleStage {
  return (LIFECYCLE_STAGES as readonly string[]).includes(String(value))
    ? (String(value) as LifecycleStage)
    : '线索';
}

// ── 状态机（§4.2：状态流转由后端白名单控制，禁止前端任意改字符串）────────────

export const INQUIRY_STATUS_FLOW: Record<string, string[]> = {
  新建: ['已分配', '已丢失'],
  已分配: ['跟进中', '已丢失'],
  跟进中: ['已报价', '已丢失'],
  已报价: ['已转订单', '已丢失'],
  已转订单: [],
  已丢失: [],
};

export const QUOTATION_STATUS_FLOW: Record<string, string[]> = {
  草稿: ['待审批', '已过期'],
  待审批: ['已批准', '草稿', '已过期'],
  已批准: ['已发送', '已过期'],
  已发送: ['已接受', '已拒绝', '已过期'],
  已接受: [],
  已拒绝: [],
  已过期: [],
};

export const ORDER_STATUS_FLOW: Record<string, string[]> = {
  草稿: ['待确认', '已取消'],
  待确认: ['待定金', '已取消'],
  待定金: ['履约中', '已取消'],
  履约中: ['待尾款', '已取消'],
  待尾款: ['待出运', '已取消'],
  待出运: ['已出运', '已取消'],
  已出运: ['已完成'],
  已完成: [],
  已取消: [],
};

export const SAMPLE_STATUS_FLOW: Record<string, string[]> = {
  申请: ['已寄送', '已取消'],
  已寄送: ['已签收', '已取消'],
  已签收: ['已反馈'],
  已反馈: ['已转订单'],
  已转订单: [],
  已取消: [],
};

// ERP 销售订单状态机：发货/完成只能经发货接口产生（会写库存流水），不允许
// 直接把状态改成「已发货/已完成」绕过扣减；已发货后也不允许回退改单。
export const ERP_ORDER_STATUS_FLOW: Record<string, string[]> = {
  草稿: ['已确认', '已取消'],
  已确认: ['生产中', '已取消'],
  生产中: ['已取消'],
  已发货: [],
  已完成: [],
  已取消: [],
};

/** 允许手工修改的 ERP 销售订单状态集合（发货/完成不在其中，见上） */
export const ERP_ORDER_MANUAL_STATUSES = [
  '草稿',
  '已确认',
  '生产中',
  '已取消',
] as const;

// ERP 发票（应收）状态：由回款核销自动推进，手工只能作废
export const ERP_INVOICE_STATUS_FLOW: Record<string, string[]> = {
  未付款: ['已作废'],
  部分付款: ['已作废'],
  已付清: [],
  已作废: [],
};

/** 允许手工修改的 ERP 发票状态集合 */
export const ERP_INVOICE_MANUAL_STATUSES = [
  '未付款',
  '部分付款',
  '已付清',
  '已作废',
] as const;

export function canTransition(
  flow: Record<string, string[]>,
  from: string,
  to: string,
): boolean {
  return (flow[from] ?? []).includes(to);
}

/** 履约十节点（§3.1）：新订单创建时生成默认里程碑 */
export const FULFILLMENT_MILESTONES = [
  '合同确认',
  '定金',
  '备料',
  '生产',
  '质检',
  '尾款',
  '订舱',
  '报关',
  '出运',
  '签收',
] as const;

// ── 毛利红线（对齐源码版 quote_margin_floor 语义，默认 10%）─────────────────

export function quotationMarginRate(
  totalAmount: number,
  costAmount: number,
): number | null {
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) return null;
  return (totalAmount - costAmount) / totalAmount;
}

export function isMarginBelowFloor(
  totalAmount: number,
  costAmount: number,
  floor = 0.1,
): boolean {
  const rate = quotationMarginRate(totalAmount, costAmount);
  return rate !== null && rate < floor;
}

// ── 公海回收（§4.1）──────────────────────────────────────────────────────────

export interface PoolPolicyLike {
  recycle_days?: number;
  protection_days?: number;
  auto_recycle_enabled?: number | boolean;
}

/** tags 宽容解析：JSON 数组字符串 / 逗号分隔串 / 数组三种形态统一成 string[] */
function parseTagsLoose(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  const s = String(value ?? '');
  try {
    const parsed = JSON.parse(s) as unknown;
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // 非 JSON：按分隔串处理
  }
  return s
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** 私海客户是否到达回收时点：已过预计回收时间且已过保护期 */
export function isDueForRecycle(
  customer: {
    tags?: string | string[];
    expected_recycle_at?: string | null;
    claimed_at?: string | null;
    pool_entered_at?: string | null;
  },
  policy: PoolPolicyLike,
  nowMs: number,
): boolean {
  if (!policy.auto_recycle_enabled) return false;
  const tags = parseTagsLoose(customer.tags);
  if (tags.includes('公海')) return false; // 已在公海，无需回收
  const sinceMs = Date.parse(
    customer.claimed_at || customer.pool_entered_at || '',
  );
  if (!Number.isFinite(sinceMs)) return false;
  const recycleDays = Number(policy.recycle_days) || 30;
  const protectionDays = Number(policy.protection_days) || 0;
  const dueMs = sinceMs + Math.max(recycleDays, protectionDays) * 86_400_000;
  return nowMs >= dueMs;
}

// ── 导入去重（§4.1：预检 → 去重 → 导入）────────────────────────────────────

export function dedupeKeyOf(customer: {
  contact_phone?: string | null;
  email?: string | null;
  name?: string | null;
  region?: string | null;
}): string | null {
  const phone = String(customer.contact_phone ?? '').trim();
  if (phone) return `phone:${phone}`;
  const email = String(customer.email ?? '').trim();
  if (email) return `email:${email.toLowerCase()}`;
  const name = String(customer.name ?? '').trim();
  if (!name) return null;
  const region = String(customer.region ?? '').trim();
  return `name:${name}|${region}`;
}

// ── 邮件合规（§4.4/§5：批量外发前必须执行抑制名单检查）──────────────────────

export function suppressionReason(
  email: string,
  suppressions: Array<{ email?: string | null }>,
  customer?: {
    unsubscribe_status?: string | null;
    do_not_contact?: number | boolean | null;
  } | null,
): string | null {
  const normalized = email.trim().toLowerCase();
  if (
    suppressions.some(
      (s) =>
        String(s.email ?? '')
          .trim()
          .toLowerCase() === normalized,
    )
  ) {
    return 'suppression_list';
  }
  if (customer?.unsubscribe_status === 'unsubscribed') return 'unsubscribed';
  if (customer?.unsubscribe_status === 'complained') return 'complained';
  if (customer?.do_not_contact) return 'do_not_contact';
  return null;
}

/** 简易邮箱格式校验（导入与收件人入列时防呆） */
export function isRfcishEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

// ── 邮件模板变量（§4.4 preview：{{name}} 等变量替换）────────────────────────

export function renderMailTemplate(
  text: string,
  vars: Record<string, string>,
): string {
  return text.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (raw, key) =>
    key in vars ? vars[key] : raw,
  );
}

// ── 业务自动化（§4.3：模型/模板只输出结构化草案，后端验证后才可发布）────────

/** 自动化允许引用的业务步骤类型（发布后转成 agent prompt 指令，不产生任意代码） */
export const AUTOMATION_TOOL_WHITELIST = [
  'crm.query_pool',
  'crm.claim_customer',
  'crm.log_followup',
  'mail.enqueue_campaign',
  'mail.check_suppression',
  'knowledge.search',
  'todo.create',
  'report.daily_summary',
  'order.remind_overdue',
  'order.remind_receivable',
] as const;

export interface AutomationStep {
  key: string;
  tool: string;
  description?: string;
}

export interface AutomationDefinition {
  steps: AutomationStep[];
  filters?: Record<string, unknown>;
  limits?: { daily_max?: number; batch_size?: number };
  stop_conditions?: Record<string, unknown>;
  schedule_hint?: string;
}

export function isValidAutomationDefinition(
  def: unknown,
): { ok: true; value: AutomationDefinition } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!def || typeof def !== 'object') {
    return { ok: false, errors: ['definition 必须是对象'] };
  }
  const d = def as Partial<AutomationDefinition>;
  if (!Array.isArray(d.steps) || d.steps.length === 0) {
    errors.push('steps 不能为空');
  } else if (d.steps.length > 20) {
    errors.push('steps 最多 20 步');
  } else {
    for (const [i, step] of d.steps.entries()) {
      if (!step || typeof step !== 'object' || !String(step.key || '').trim()) {
        errors.push(`steps[${i}].key 缺失`);
      } else if (!AUTOMATION_TOOL_WHITELIST.includes(step.tool as never)) {
        errors.push(
          `steps[${i}].tool "${String(step.tool)}" 不在白名单: ${AUTOMATION_TOOL_WHITELIST.join(', ')}`,
        );
      }
    }
  }
  if (
    d.limits &&
    (Number(d.limits.daily_max) < 0 || Number(d.limits.batch_size) < 0)
  ) {
    errors.push('limits 不能为负数');
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: def as AutomationDefinition };
}

interface DraftTemplate {
  keywords: string[];
  name: string;
  goal: string;
  steps: AutomationStep[];
  schedule_hint: string;
  risk_level: string;
}

const DRAFT_TEMPLATES: DraftTemplate[] = [
  {
    keywords: ['公海', '补充', '认领'],
    name: '每日公海补充客户',
    goal: '每天从公海按条件认领新客户，保持私海持有量',
    steps: [
      {
        key: 'query_pool',
        tool: 'crm.query_pool',
        description: '按筛选条件查询公海客户',
      },
      {
        key: 'check_limit',
        tool: 'crm.claim_customer',
        description: '在持有量上限内逐个认领',
      },
      {
        key: 'notify',
        tool: 'todo.create',
        description: '为认领结果创建跟进待办',
      },
    ],
    schedule_hint: '每天 09:00',
    risk_level: '中',
  },
  {
    keywords: ['跟进', '提醒', '回访'],
    name: '客户跟进提醒',
    goal: '每天检查到期未跟进客户并生成提醒待办',
    steps: [
      {
        key: 'query_due',
        tool: 'crm.query_pool',
        description: '查询 next_follow_up_at 已到期的私海客户',
      },
      {
        key: 'create_todo',
        tool: 'todo.create',
        description: '为每个到期客户创建跟进待办',
      },
    ],
    schedule_hint: '每天 09:30',
    risk_level: '低',
  },
  {
    keywords: ['邮件', '开发信', '序列', '营销'],
    name: '邮件营销序列',
    goal: '对筛选出的客户分批发送开发信序列（需人审后执行）',
    steps: [
      {
        key: 'filter_customers',
        tool: 'crm.query_pool',
        description: '按筛选条件取客户清单',
      },
      {
        key: 'check_suppression',
        tool: 'mail.check_suppression',
        description: '排除退订/投诉/禁联客户',
      },
      {
        key: 'enqueue',
        tool: 'mail.enqueue_campaign',
        description: '生成邮件活动并提交人审',
      },
    ],
    schedule_hint: '工作日 10:00',
    risk_level: '高',
  },
  {
    keywords: ['报价', '到期', '过期'],
    name: '报价到期提醒',
    goal: '检查即将到期的报价并提醒负责人跟进',
    steps: [
      {
        key: 'query_quotes',
        tool: 'crm.query_pool',
        description: '查询 valid_until 临近的报价',
      },
      {
        key: 'notify',
        tool: 'todo.create',
        description: '为负责人创建续报价待办',
      },
    ],
    schedule_hint: '每天 10:00',
    risk_level: '低',
  },
  {
    keywords: ['回款', '应收', '逾期'],
    name: '回款提醒',
    goal: '检查逾期应收并提醒跟进催收',
    steps: [
      {
        key: 'query_receivables',
        tool: 'order.remind_receivable',
        description: '查询逾期未收款项',
      },
      { key: 'notify', tool: 'todo.create', description: '创建催收待办' },
    ],
    schedule_hint: '每天 09:00',
    risk_level: '低',
  },
  {
    keywords: ['订单', '节点', '延误', '履约'],
    name: '订单节点提醒',
    goal: '检查履约里程碑延误的订单并提醒负责人',
    steps: [
      {
        key: 'query_orders',
        tool: 'order.remind_overdue',
        description: '查询里程碑延误/临近出运订单',
      },
      { key: 'notify', tool: 'todo.create', description: '创建处理待办' },
    ],
    schedule_hint: '每天 11:00',
    risk_level: '低',
  },
  {
    keywords: ['日报', '经营', '总结'],
    name: '经营日报',
    goal: '汇总当日询盘/报价/订单/回款变化生成日报',
    steps: [
      {
        key: 'aggregate',
        tool: 'report.daily_summary',
        description: '聚合当日业务数据',
      },
      { key: 'notify', tool: 'todo.create', description: '推送日报给负责人' },
    ],
    schedule_hint: '每天 18:30',
    risk_level: '低',
  },
  {
    keywords: ['询盘', '催回复', '催复'],
    name: '询盘催回复',
    goal: '对超时未回复的询盘生成催跟进待办',
    steps: [
      {
        key: 'query_inquiries',
        tool: 'crm.query_pool',
        description: '查询超时未回复询盘',
      },
      { key: 'notify', tool: 'todo.create', description: '创建催复待办' },
    ],
    schedule_hint: '工作日 09:30',
    risk_level: '低',
  },
];

export interface AutomationDraft {
  name: string;
  goal: string;
  trigger_type: 'schedule' | 'manual';
  schedule_hint: string;
  timezone: string;
  risk_level: string;
  definition: AutomationDefinition;
  meta: { source: 'template'; matched_keywords: string[]; note: string };
}

/**
 * 一句话生成结构化草案（§4.3 第 2 步）。
 * 说明：第一版为确定性模板匹配（与前端演示口径一致），不调用模型、不产生任何
 * 可执行代码；用户可在 AI 工作台让数字员工细化目标后回填。发布仍需 validate
 * + dry-run + 审批（§4.3 第 3-5 步由路由强制）。
 */
export function draftAutomationFromPrompt(prompt: string): AutomationDraft {
  const text = prompt.trim();
  let best: { tpl: DraftTemplate; score: number } | null = null;
  for (const tpl of DRAFT_TEMPLATES) {
    const score = tpl.keywords.filter((k) => text.includes(k)).length;
    if (score > 0 && (!best || score > best.score)) best = { tpl, score };
  }
  const matched = best?.tpl.keywords.filter((k) => text.includes(k)) ?? [];
  const tpl = best?.tpl;
  return {
    name: tpl?.name ?? `自动化：${text.slice(0, 20) || '未命名'}`,
    goal: tpl?.goal ?? text,
    trigger_type: 'schedule',
    schedule_hint: tpl?.schedule_hint ?? '每天 09:00',
    timezone: 'Asia/Shanghai',
    risk_level: tpl?.risk_level ?? '中',
    definition: {
      steps: tpl?.steps ?? [
        {
          key: 'query',
          tool: 'crm.query_pool',
          description: `按目标「${text}」查询相关业务对象`,
        },
        { key: 'notify', tool: 'todo.create', description: '创建结果待办' },
      ],
      filters: {},
      limits: { daily_max: 100, batch_size: 20 },
      stop_conditions: { max_failures: 3 },
      schedule_hint: tpl?.schedule_hint ?? '每天 09:00',
    },
    meta: {
      source: 'template',
      matched_keywords: matched,
      note: '模板级草案，未经模型细化；发布前必须通过 validate 与 dry-run 并完成审批',
    },
  };
}

/** cron 表达式与常见中文描述的最小校验（发布到现有调度器前把关格式） */
export function isValidScheduleValue(type: string, value: string): boolean {
  if (type === 'interval') {
    const ms = Number(value);
    return Number.isInteger(ms) && ms >= 60_000; // 复用调度器下限：不小于 1 分钟
  }
  if (type === 'once') {
    return Number.isFinite(Date.parse(value));
  }
  if (type === 'cron') {
    const parts = value.trim().split(/\s+/);
    if (parts.length !== 5) return false;
    return parts.every((p) => /^[\d*/,-]+$/.test(p));
  }
  return false;
}
