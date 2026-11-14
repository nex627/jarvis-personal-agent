// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件。需求: CRM-ODOO-01（CRM 数据层整合到 Odoo）
// 用途: CRM 领域模型 ↔ Odoo 模型映射。
//   crm_customers(SQLite, 废弃) → res_partner + crm_lead
//   引擎 8 阶段生命周期 → Odoo crm_stage（4 正式阶段 + won/lost 语义）
//   制造业扩展字段（决策链/竞品/卡点/背调…）→ crm_lead.lead_properties
//
// Odoo 侧事实（erp_mingyang / erp_sanshi 实测 2026-10-24）：
//   stages: 1=新建 2=已评估 3=提案 4=赢得(sequence 70, is_won)
//   服务账号: happyclaw (uid 5 @mingyang)
// ──────────────────────────────────────────────────────────────────────────

// ── 阶段映射 ────────────────────────────────────────────────────────────
/**
 * 引擎生命周期 7 阶段（后端 rules.ts LIFECYCLE_STAGES 同源口径，废弃旧 8 阶段版）。
 * 注意：CRM 页还有第二套「跟进阶段」stage（初步接触…成交签约/搁置流失），同步层
 * 只以 lifecycle_stage 为准映射 Odoo stage；stage 仅存 lead_properties 做展示。
 */
export const ENGINE_STAGES = [
  '线索',
  '已开发',
  '意向',
  '方案',
  '洽谈',
  '落地',
  '续约',
] as const;
export type EngineStage = (typeof ENGINE_STAGES)[number] | '搁置流失';

/**
 * Odoo 阶段（默认安装的 id）。
 *
 * 🔴 2026-11-05：线上 `erp_waimao` 的阶段已改造成业务话术 5 档，**id 保持不变**：
 *      id=1 初步接触（原「新建」）
 *      id=2 需求确认（原「已评估」）
 *      id=3 方案报价（原「提案」）
 *      id=7 商务谈判（新增）
 *      id=4 成交签约（原「赢得」，is_won=true）
 *    改的是 name/sequence，所以这里的历史 id 常量仍然有效。
 *    ⚠️ 换库/重装后 id 会变，务必用 `listOdooStages()` 动态读，不要依赖这些常量。
 */
export const ODOO_STAGE = {
  NEW: 1,
  QUALIFIED: 2,
  PROPOSITION: 3,
  NEGOTIATION: 7,
  WON: 4,
} as const;

export const ODOO_LOST_STAGE_NAME = '流失';

export function engineStageToOdoo(stage: string): { stageId: number; lost?: boolean } {
  switch (stage) {
    case '线索':
    case '已开发':
      return { stageId: ODOO_STAGE.NEW };
    case '意向':
      return { stageId: ODOO_STAGE.QUALIFIED };
    case '方案':
      return { stageId: ODOO_STAGE.PROPOSITION };
    case '洽谈':
      // 2026-11-05：线上新增了「商务谈判」阶段，引擎「洽谈」正好对应它
      return { stageId: ODOO_STAGE.NEGOTIATION };
    case '落地':
    case '续约':
      return { stageId: ODOO_STAGE.WON };
    case '搁置流失':
      return { stageId: ODOO_STAGE.NEW, lost: true };
    default:
      return { stageId: ODOO_STAGE.NEW };
  }
}

export function odooToEngineStage(odoo: {
  stageId: number;
  probability?: number;
  active?: boolean;
  wonStatus?: boolean;
  /** lead_properties 里的显式生命周期值（落地/续约区分的唯一可靠来源，Odoo Won 强制 prob=100） */
  lifecycleProp?: string;
}): EngineStage {
  if (odoo.active === false) return '搁置流失';
  if (odoo.wonStatus || odoo.stageId === ODOO_STAGE.WON) {
    // Won 只说明「成交」；落地 vs 续约由显式属性裁决，缺省落地
    return odoo.lifecycleProp === '续约' ? '续约' : '落地';
  }
  switch (odoo.stageId) {
    case ODOO_STAGE.NEW:
      return '线索';
    case ODOO_STAGE.QUALIFIED:
      return '意向';
    case ODOO_STAGE.PROPOSITION:
      return '方案';
    case ODOO_STAGE.NEGOTIATION:
      return '洽谈';
    default:
      return '线索';
  }
}

// ── 字段映射 ────────────────────────────────────────────────────────────

/** 引擎客户 → Odoo res_partner 值。 */
export function partnerValues(c: {
  name: string;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  region?: string | null;
  industry?: string | null;
  tags?: string[] | string | null;
}) {
  const tags = typeof c.tags === 'string' ? safeParse(c.tags) : c.tags || [];
  return {
    name: c.name,
    is_company: true,
    phone: c.contact_phone || '',
    // 2026-11-05：导入客户带着邮箱（开发信圈人的关键字段）。
    // 原来没写，Odoo 里邮箱是空的 —— 导入进来的客户等于发不了开发信。
    email: c.contact_email || '',
    street: c.region || '',
    category_id: [[6, 0, []]], // 先清空；分类按 tags 在同步层解析
    comment: Array.isArray(tags) && tags.length ? `标签: ${tags.join(', ')}` : '',
    _industry: c.industry || '',
  };
}

/** 引擎客户 → crm_lead 值（客户级商机：一客户一 lead，与引擎 1:1）。 */
export function leadValues(c: {
  name: string;
  intent_product?: string | null;
  budget_estimate?: string | null;
  key_requirements?: string | null;
  stage: string;
  next_follow_up_at?: string | null;
}) {
  const budgetWan = parseBudgetWan(c.budget_estimate);
  const { stageId, lost } = engineStageToOdoo(c.stage);
  return {
    // ★ 2026-10-28 对齐 Odoo：`name` 就是**主题本身**，不再拼 `· 意向产品` 后缀。
    //   原实现 `name: ${c.name} · ${c.intent_product}` 有三个后果：
    //     ① 用户填「法兰NN03 询价」，Odoo 里存成「法兰NN03 询价 · AI智能体部署」，
    //        主题被污染，按原主题搜不到；
    //     ② 意向产品靠 `split(' · ')` 从标题反解 —— 用字符串约定承载字段，极脆弱；
    //     ③ Odoo 侧没有这个概念，看板上标题比别的系统多一截。
    //   intent_product 改存 crm_ext（服务层负责），标题保持干净。
    name: c.name,
    type: 'opportunity',
    expected_revenue: budgetWan > 0 ? budgetWan * 10000 : 0,
    description: c.key_requirements || '',
    stage_id: stageId,
    ...(lost ? { probability: 0, active: false } : {}),
    date_deadline: c.next_follow_up_at || false,
  };
}

/**
 * 制造业扩展字段 → crm_lead.lead_properties。
 * Odoo 19 的 properties 是 [{name, type, value}] 结构（type: char/text/integer/...）。
 * 这里统一用 char/text 承载引擎的自由文本字段。
 */
export function toLeadProperties(c: {
  company_type?: string | null;
  contact_title?: string | null;
  industry?: string | null;
  key_requirements?: string | null;
}): Array<{ name: string; type: string; value: string }> {
  const props: Array<{ name: string; type: string; value: string }> = [];
  const push = (name: string, v?: string | null) => {
    if (v) props.push({ name, type: 'char', value: String(v) });
  };
  push('公司类型', c.company_type);
  push('联系人职务', c.contact_title);
  push('行业', c.industry);
  push('需求卡点', c.key_requirements);
  return props;
}

/**
 * lead_properties → 引擎扩展字段（读回向）。
 * 🔴 Odoo 19 实测：写入 [{name,type,value}] 后，Odoo 会把 properties 规范化为
 *    {name: value} 扁平对象存库并按扁平形状返回。两种形状都要兼容。
 */
export function fromLeadProperties(
  props: Array<{ name: string; value: string }> | Record<string, string> | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!props) return out;
  if (Array.isArray(props)) {
    for (const p of props) if (p && p.name) out[p.name] = String(p.value ?? '');
    return out;
  }
  for (const [k, v] of Object.entries(props)) out[k] = String(v ?? '');
  return out;
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}

/** "30万" / "30" / "30.5w" → 30.5（万）；解析失败 0。与前端 parseBudgetWan 同口径。 */
export function parseBudgetWan(v?: string | null): number {
  if (!v) return 0;
  const m = String(v).match(/([\d.]+)\s*(万|w|W)?/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) ? n : 0;
}
