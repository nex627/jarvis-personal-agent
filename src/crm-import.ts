// CRM 客户批量导入（工作区对话 → agent → IPC → 主进程）
// 供 src/index.ts 的 processTaskIpc 复用；CRUD 路由（business.ts）不直接使用。
// 归属规则：导入进目标 owner 的私海（tags 无「公海」标记）；toPublic=true 时进公海。
//
// 🔴 2026-11-05 双写（过渡期方案，务必读完再改）：
//   CRM 页面自 2026-10-28 起读的是 **Odoo**（web.ts 把 businessCrmOdooRoutes 挂在
//   businessRoutes 之前，客户 id 规则 `odo:<lead_id>`），而本函数原来只写 SQLite
//   `crm_customers` ⇒ **对话里导入的客户在页面上一条都看不到**（实测）。
//
//   但 SQLite 这套还不能停：邮件营销圈人（business-mail.ts:455 `from_pool`）、
//   订单中心、财务总览都还在直接读 crm_customers / crm_contacts / erp_*。
//   所以这里**两边都写**：
//     · Odoo  —— 保证 CRM 页面能看见；
//     · SQLite —— 保证邮件营销/订单中心等旧模块不退化。
//   等那些模块全部切到 Odoo 后，再删掉 SQLite 这一段（届时本注释也要删）。

import { randomUUID } from 'node:crypto';

import { getDb } from './db.js';
import { normalizeLifecycleStage } from './services/business/rules.js';
import { createCustomer, inferStageFromTags, lifecycleForStage, listOdooStages, resolveStageLoose } from './services/crm-odoo.js';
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
  imported: number;
  skipped: number;
  invalid: number;
  total: number;
  skippedNames: string[];
  invalidEntries: string[];
  /** 同步进 Odoo 的条数（CRM 页面看的是 Odoo） */
  odooImported: number;
  /** Odoo 侧写入失败的条数（不影响 SQLite 已写入的部分） */
  odooFailed: number;
  /** 失败原因（最多给前 5 条，便于在对话里直接看到） */
  odooErrors: string[];
  /**
   * 阶段认不出而按「初步接触」导入的条目（最多前 5 条）。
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

/** 解析后的阶段：label 是 Odoo 阶段表里的**规范名**，写库/写 Odoo 都用它。 */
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
 * **SQLite 写入在单个事务内完成**；随后逐条同步到 Odoo（Odoo 失败不回滚
 * SQLite —— 旧模块（邮件营销/订单中心）认的是 SQLite，宁可页面上少一条，
 * 也不能让老功能整批丢失）。
 *
 * 返回里的 `imported` 指 **SQLite 写入条数**，`odooImported` 指页面可见条数。
 */
export async function importCustomers(
  rows: unknown[] | undefined,
  opts: ImportCustomersOptions,
): Promise<ImportCustomersResult> {
  const db = getDb();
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

  const stmt = db.prepare(
    `INSERT INTO crm_customers (
      id, owner_user_id, name, company_type, industry, region,
      contact_name, contact_title, contact_phone, source, stage,
      intent_product, budget_estimate, key_requirements,
      follow_up_records, next_follow_up_at, tags, attachments, is_demo,
      business_profile, risk_notes_360, competitor_info,
      intent_level, deal_probability, lifecycle_stage,
      created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  // 软删的同名客户不算已存在（删后可重新导入）
  const existsStmt = db.prepare(
    'SELECT id FROM crm_customers WHERE owner_user_id = ? AND name = ? AND deleted_at IS NULL',
  );

  // 主联系人写入 crm_contacts（开发信 from_pool 取数依赖「联系人表有邮箱」）
  const contactStmt = db.prepare(
    `INSERT INTO crm_contacts (
      id, customer_id, owner_user_id, name, title, email, phone, is_primary,
      created_by, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  );

  const now = () => new Date().toISOString();

  /**
   * Odoo 现有公司名（小写）。
   *
   * 「已存在」的判定必须**以 Odoo 为准**：CRM 页面读的是 Odoo，用户在页面上
   * 手工建过的客户在 SQLite 里根本没有，若这里只查 SQLite，对话导入同名客户
   * 就会在 Odoo 里建出两份。
   *
   * Odoo 不可用（本地无 Odoo 的开发环境）时降级为空集合，只按 SQLite 查重，
   * 行为与改造前一致，不会因为连不上 Odoo 就整批导入失败。
   */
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
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      '[crm-import] 读取 Odoo 现有客户失败，本次仅按本地库查重',
    );
  }

  /** 事务里攒下来，事务提交后再逐条推 Odoo（Odoo 调用是异步的，不能放在同步事务内）。 */
  const pendingOdoo: Array<Record<string, unknown>> = [];

  /**
   * 阶段预解析（单线程 async，必须在同步事务**之前**跑完）。
   *
   * 🔴 2026-11-06 修复：原实现把 `stage` 写死成 `'线索'`，无论 CSV 里写的是
   *    「成交」「成交客户」还是「已签约」，统统落 Odoo 第一档「初步接触」。
   *    线上 44/45/46 三条成交客户就是这么来的（2026-11-05 同秒批量导入）。
   *
   * 这里只做两件事：
   *   ① 用 `resolveStageLoose` 把「人话」解析成**阶段表里的规范名**（按 is_won /
   *      sequence 动态取档，不写死 id），解析不了就记住这条要回退；
   *   ② 把规范名同时给 SQLite 和 Odoo 用，两边不再各写各的。
   */
  const list = rows ?? [];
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

  db.transaction(() => {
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
      // 已存在 = 本地库已有 OR Odoo 已有（页面读 Odoo，见上方注释）
      if (
        existsStmt.get(opts.ownerUserId, name) ||
        odooExistingNames.has(name.toLowerCase())
      ) {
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

      const customerId = randomUUID();
      stmt.run(
        customerId,
        opts.ownerUserId,
        name,
        String(row.company_type ?? '其他'),
        String(row.industry ?? ''),
        String(row.region ?? ''),
        String(row.contact_name ?? ''),
        String(row.contact_title ?? ''),
        String(row.contact_phone ?? ''),
        String(row.source ?? '工作区导入'),
        // 阶段写**规范名**（Odoo 阶段表的 label）；认不出才回退原始文本。
        // 旧实现在这里和 Odoo 各写各的：SQLite 留「成交客户」这种非规范值，
        // Odoo 写死「线索」—— 两个字段互相打架，详情页显示哪一边都像 bug。
        stageHint?.label ?? String(row.stage ?? '初步接触'),
        String(row.intent_product ?? 'AI智能体部署'),
        String(row.budget_estimate ?? ''),
        String(row.key_requirements ?? ''),
        String(row.follow_up_records ?? ''),
        String(row.next_follow_up_at ?? ''),
        JSON.stringify(tags),
        JSON.stringify([]),
        0,
        String(row.business_profile ?? ''),
        String(row.risk_notes_360 ?? ''),
        String(row.competitor_info ?? ''),
        intentLevel,
        clampInt(Number(row.deal_probability ?? 50)),
        lifecycleStage,
        now(),
        now(),
      );
      // 有任一联系人信息时同步写联系人行；邮箱是开发信闭环的关键字段
      const contactEmail = String(row.contact_email ?? '').trim();
      const contactPhone = String(row.contact_phone ?? '').trim();
      const contactName = String(row.contact_name ?? '').trim();
      if (contactEmail || contactPhone || contactName) {
        contactStmt.run(
          randomUUID(),
          customerId,
          opts.ownerUserId,
          contactName || name,
          String(row.contact_title ?? '') || null,
          contactEmail || null,
          contactPhone || null,
          1,
          opts.ownerUserId,
          now(),
          now(),
        );
      }
      result.imported += 1;
      pendingOdoo.push({
        name,
        contact_name: contactName,
        contact_title: String(row.contact_title ?? ''),
        contact_phone: contactPhone,
        contact_email: contactEmail,
        region: String(row.region ?? ''),
        industry: String(row.industry ?? ''),
        company_type: String(row.company_type ?? ''),
        source: String(row.source ?? '工作区导入'),
        intent_product: String(row.intent_product ?? 'AI智能体部署'),
        key_requirements: String(row.key_requirements ?? ''),
        business_profile: String(row.business_profile ?? ''),
        risk_notes_360: String(row.risk_notes_360 ?? ''),
        competitor_info: String(row.competitor_info ?? ''),
        intent_level: intentLevel,
        tags,
        lifecycle_stage: lifecycleStage,
        // 传到 Odoo 的是**解析后的规范阶段名**，不是写死的「线索」。
        // 认不出阶段时回退第一档，并在下面记进 stageFallbacks 报给用户。
        stage: stageHint?.label ?? '线索',
        next_follow_up_at: String(row.next_follow_up_at ?? '') || null,
      });
      const rawStage = stageRawOfRow.get(idx);
      if (rawStage && !stageHint && result.stageFallbacks.length < 5) {
        result.stageFallbacks.push(`${name}：「${rawStage}」`);
      }
    }
  })();

  // ── 同步到 Odoo（CRM 页面读的是这里）────────────────────────────────
  // 逐条而不是 Promise.all：Odoo XML-RPC 是串行连接，并发打过去只会排队，
  // 而且一条失败不该影响其它条。失败只记账，不回滚上面已提交的 SQLite。
  if (pendingOdoo.length > 0) {
    for (const item of pendingOdoo) {
      const name = String(item.name);
      try {
        await createCustomer({
          ownerUserId: opts.ownerUserId,
          name,
          company_name: name,
          to_public: opts.toPublic === true,
          ...item,
        });
        result.odooImported += 1;
      } catch (error) {
        result.odooFailed += 1;
        const msg = error instanceof Error ? error.message : String(error);
        if (result.odooErrors.length < 5) {
          result.odooErrors.push(`${name}：${msg.slice(0, 80)}`);
        }
        logger.warn(
          { err: msg, name },
          '[crm-import] Odoo 同步失败，SQLite 已写入',
        );
      }
    }
  }

  return result;
}
