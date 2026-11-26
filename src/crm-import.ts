// CRM 客户批量导入（工作区对话 → agent → IPC → 主进程）
// 供 src/index.ts 的 processTaskIpc 复用；CRUD 路由（business.ts）不直接使用。
// 归属规则：导入进目标 owner 的私海（tags 无「公海」标记）；toPublic=true 时进公海。
//
// 🔴 2026-11-25 改为**单写 Odoo**（docs/164 A2）：
//   曾用"双写过渡"——先 INSERT 本地 `crm_customers`，再推 Odoo，理由是邮件营销/
//   订单中心/财务总览还读本地表。现在这些读点已全部切走或失效（本地 `crm_customers`
//   实测 0 行），双写只剩害处：Odoo 失败时留下"本地有、页面无"的孤儿行，且违反
//   「写入端 = 读取端」红线。
//
//   现在的口径：
//     · 唯一落点 = Odoo（`res.partner` + `crm.lead`），CRM 页面立即可见；
//     · Odoo 不可用 ⇒ **整批报错**，不再降级写本地（不假装成功）；
//     · 查重只按 Odoo 现有公司名 + 本批内部去重，不再查本地表。

import { normalizeLifecycleStage } from './services/business/rules.js';
import {
  createCustomer,
  inferStageFromTags,
  lifecycleForStage,
  listOdooStages,
  resolveStageLoose,
} from './services/crm-odoo.js';
import { logger } from './logger.js';

const PUBLIC_POOL_TAG = '公海';

export interface ImportCustomerRow {
  name?: unknown;
  company_type?: unknown;
  industry?: unknown;
  region?: unknown;
  contact_name?: unknown;
  contact_title?: unknown;
  contact_phone?: unknown;
  contact_email?: unknown;
  source?: unknown;
  stage?: unknown;
  intent_product?: unknown;
  budget_estimate?: unknown;
  key_requirements?: unknown;
  follow_up_records?: unknown;
  next_follow_up_at?: unknown;
  tags?: unknown;
  intent_level?: unknown;
  deal_probability?: unknown;
  lifecycle_stage?: unknown;
  business_profile?: unknown;
  risk_notes_360?: unknown;
  competitor_info?: unknown;
}

export interface ImportCustomersOptions {
  /** 客户归属的 owner_user_id（member 工作区 = 其本人；admin 可指定目标员工） */
  ownerUserId: string;
  /** 是否入公海（仅 admin 可传 true；false/缺省 = 私海） */
  toPublic?: boolean;
}

export interface ImportCustomersResult {
  /** 成功写入 Odoo 的条数（= 页面可见条数） */
  imported: number;
  skipped: number;
  invalid: number;
  total: number;
  skippedNames: string[];
  invalidEntries: string[];
  /** 与 imported 同值，保留字段以兼容回执文案 */
  odooImported: number;
  /** 写入失败的条数 */
  odooFailed: number;
  /** 失败原因（最多给前 5 条，便于在对话里直接看到） */
  odooErrors: string[];
  /**
   * 阶段认不出而按第一档导入的条目（最多前 5 条）。
   *
   * 🔴 2026-11-06：这一项存在的意义是**不许再静默降级**。原实现把
   *    `stage` 写死成 `'线索'`，CSV 里写着「成交客户」也照样进第一档，
   *    线上 44/45/46 三条客户就是这么被记错的（tags 有「成交客户」、
   *    阶段却是初步接触）。现在认不出会留痕，并在导入回执里说出来。
   */
  stageFallbacks: string[];
}

function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // 逗号分隔符兜底
    }
    return value
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function clampInt(value: number): number {
  if (Number.isNaN(value)) return 50;
  return Math.max(0, Math.min(100, value));
}

/**
 * 行内的「阶段线索」原文。
 *
 * 取数顺序：显式 `stage` → `lifecycle_stage` → `tags`（只认「已成交」类强语义，
 * 见 `inferStageFromTags`）。业务给的表经常只有一列「标签=成交客户」而没有阶段列，
 * 而标签正是人写的话 —— 这也是线上 44/45/46 三条成交客户的唯一线索。
 */
function stageHintOf(row: ImportCustomerRow): string {
  const direct =
    String(row.stage ?? '').trim() || String(row.lifecycle_stage ?? '').trim();
  if (direct) return direct;
  return inferStageFromTags(row.tags) ?? '';
}

/** 解析后的阶段：label 是 Odoo 阶段表里的**规范名**，写 Odoo 就用它。 */
interface ResolvedStage {
  label: string;
  isWon: boolean;
  lost: boolean;
  /** 对应的引擎生命周期枚举（线索/意向/方案/洽谈/落地/续约/搁置流失） */
  lifecycle: string;
}

/**
 * 批量导入客户。
 *
 * 同一 owner 同名客户跳过（视为已存在）；缺名称的条目计入 invalid。
 * 逐条写 Odoo（`res.partner` + `crm.lead`），一条失败不影响其它条。
 *
 * 返回里的 `imported` = 成功写入条数 = 页面可见条数（不再是"SQLite 写入条数"）。
 */
export async function importCustomers(
  rows: unknown[] | undefined,
  opts: ImportCustomersOptions,
): Promise<ImportCustomersResult> {
  const result: ImportCustomersResult = {
    imported: 0,
    skipped: 0,
    invalid: 0,
    total: Array.isArray(rows) ? rows.length : 0,
    skippedNames: [],
    invalidEntries: [],
    odooImported: 0,
    odooFailed: 0,
    odooErrors: [],
    stageFallbacks: [],
  };

  const list = rows ?? [];
  if (list.length === 0) return result;

  // ── 0. 先确认 Odoo 可用并取现有公司名 ────────────────────────────────
  // Odoo 现在是唯一落点：连不上就不能假装导入成功，直接抛给调用方，
  // 由对话回执原话返回（不写本地、不落半截数据）。
  let odooExistingNames = new Set<string>();
  try {
    const { odooCallKw } = await import('./services/odoo-client.js');
    const partners = (await odooCallKw('res.partner', 'search_read', [
      [['is_company', '=', true]],
      ['name'],
    ])) as Array<{ name?: string }>;
    odooExistingNames = new Set(
      partners.map((p) => String(p.name ?? '').trim().toLowerCase()).filter(Boolean),
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error({ err: msg }, '[crm-import] Odoo 不可用，拒绝导入');
    throw new Error(`Odoo 不可用，无法导入客户（CRM 唯一数据源）：${msg}`);
  }

  /**
   * 阶段预解析（必须先跑完再逐条写）。
   *
   * 🔴 2026-11-06 修复：原实现把 `stage` 写死成 `'线索'`，无论 CSV 里写的是
   *    「成交」「成交客户」还是「已签约」，统统落 Odoo 第一档「初步接触」。
   *    线上 44/45/46 三条成交客户就是这么来的（2026-11-05 同秒批量导入）。
   *
   * 这里只做两件事：
   *   ① 用 `resolveStageLoose` 把「人话」解析成**阶段表里的规范名**（按 is_won /
   *      sequence 动态取档，不写死 id），解析不了就记住这条要回退；
   *   ② 规范名直接交给 `createCustomer()`，不再各写各的。
   */
  const stageCache = new Map<string, ResolvedStage | null>();
  const stageOfRow = new Map<number, ResolvedStage | null>();
  const stageRawOfRow = new Map<number, string>();
  for (let idx = 0; idx < list.length; idx += 1) {
    const raw = stageHintOf((list[idx] ?? {}) as ImportCustomerRow).trim();
    if (!raw) continue; // 没给阶段线索 ⇒ 下游按「线索」处理（与旧行为一致）
    stageRawOfRow.set(idx, raw);
    if (!stageCache.has(raw)) {
      const hit = await resolveStageLoose(raw);
      if (!hit) {
        stageCache.set(raw, null);
      } else {
        const stages = await listOdooStages();
        const info = stages.find((s) => s.id === hit.stageId);
        stageCache.set(
          raw,
          info
            ? {
                label: info.label,
                isWon: hit.isWon,
                lost: hit.lost === true,
                lifecycle: hit.lost
                  ? '搁置流失'
                  : hit.isWon
                    ? /续约/.test(raw)
                      ? '续约'
                      : '落地'
                    : lifecycleForStage(hit.stageId, stages),
              }
            : null,
        );
      }
    }
    stageOfRow.set(idx, stageCache.get(raw) ?? null);
  }

  // ── 1. 逐条写 Odoo（串行：XML-RPC 单连接，并发只会排队）────────────
  for (let idx = 0; idx < list.length; idx += 1) {
    const item = list[idx];
    const stageHint = stageOfRow.get(idx) ?? null;
    const row = (item ?? {}) as ImportCustomerRow;
    const name = String(row.name ?? '').trim();
    if (!name) {
      result.invalid += 1;
      result.invalidEntries.push('（未命名条目）：客户名称必填');
      continue;
    }
    // 已存在 = Odoo 已有（含本批前面刚建的）
    const nameKey = name.toLowerCase();
    if (odooExistingNames.has(nameKey)) {
      result.skipped += 1;
      result.skippedNames.push(name);
      continue;
    }

    const lifecycleStage = stageHint
      ? stageHint.lifecycle
      : normalizeLifecycleStage(row.lifecycle_stage ?? row.stage);
    const intentLevel = ['高', '中', '低'].includes(String(row.intent_level))
      ? String(row.intent_level)
      : '中';

    let tags = parseTags(row.tags).filter((t) => t !== PUBLIC_POOL_TAG);
    if (opts.toPublic && !tags.includes(PUBLIC_POOL_TAG)) {
      tags = [...tags, PUBLIC_POOL_TAG];
    }

    try {
      await createCustomer({
        ownerUserId: opts.ownerUserId,
        // 主题与公司名分开传：Odoo 里 `crm.lead.name` 是商机标题、
        // `res.partner.name` 是档案名。导入只有客户名，两者同名即可。
        name,
        company_name: name,
        to_public: opts.toPublic === true,
        contact_name: String(row.contact_name ?? '').trim(),
        contact_title: String(row.contact_title ?? ''),
        contact_phone: String(row.contact_phone ?? '').trim(),
        contact_email: String(row.contact_email ?? '').trim(),
        region: String(row.region ?? ''),
        industry: String(row.industry ?? ''),
        company_type: String(row.company_type ?? ''),
        source: String(row.source ?? '工作区导入'),
        intent_product: String(row.intent_product ?? 'AI智能体部署'),
        budget_estimate: String(row.budget_estimate ?? ''),
        key_requirements: String(row.key_requirements ?? ''),
        follow_up_records: String(row.follow_up_records ?? ''),
        business_profile: String(row.business_profile ?? ''),
        risk_notes_360: String(row.risk_notes_360 ?? ''),
        competitor_info: String(row.competitor_info ?? ''),
        intent_level: intentLevel,
        deal_probability: clampInt(Number(row.deal_probability ?? 50)),
        tags,
        lifecycle_stage: lifecycleStage,
        // 传给 Odoo 的是**解析后的规范阶段名**，不是写死的「线索」。
        // 认不出阶段时回退第一档，并在下面记进 stageFallbacks 报给用户。
        stage: stageHint?.label ?? '线索',
        next_follow_up_at: String(row.next_follow_up_at ?? '') || null,
      });
      result.imported += 1;
      result.odooImported += 1;
      // 本批内同名去重：后面再出现同名直接跳过，不再往 Odoo 建第二份
      odooExistingNames.add(nameKey);
    } catch (error) {
      result.odooFailed += 1;
      const msg = error instanceof Error ? error.message : String(error);
      if (result.odooErrors.length < 5) {
        result.odooErrors.push(`${name}：${msg.slice(0, 80)}`);
      }
      logger.warn({ err: msg, name }, '[crm-import] Odoo 写入失败（未落任何本地数据）');
    }

    const rawStage = stageRawOfRow.get(idx);
    if (rawStage && !stageHint && result.stageFallbacks.length < 5) {
      result.stageFallbacks.push(`${name}：「${rawStage}」`);
    }
  }

  return result;
}
