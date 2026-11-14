// ERP 往来单位导入：**两段式草稿流程**（起草 → 人工确认 → 落库）
//
// 🔴 2026-11-05 修复「对话里导 ERP 报没有权限」：
//    容器侧 agent-runner 早就有 `erp_import_partners` / `erp_confirm_partners`
//    两个工具（AI 能看到、会调用、会写 IPC 请求文件），但**主进程从来没有对应的
//    case 处理** —— AI 发出请求后无人应答，60 秒超时，最终报错给用户。
//    用户看到的就是「对话没办法导入 ERP / 报错没权限」。
//
// 为什么是两段式而不是一步直写：
//   导入供应商/客户档案是**主数据**操作，错了要一条条改。所以先把解析结果做成草稿
//   返回给用户预览（含同名去重提示、字段异常标注），用户确认后才真正写 Odoo。
//   这也是容器侧工具描述里已经承诺给用户的交互，不能单方面改成一步到位。
//
// 草稿落 `erp_partner_import_drafts`（历史遗留表，一直在但没有写入方）：
//   id / owner_user_id / target_username / status / rows_json / summary_json /
//   created_at / updated_at
//
// 落库目标：**Odoo**（2026-11-05 起 ERP 域统一到 Odoo，旧 SQLite erp_partners 停用）。

import { randomUUID } from 'node:crypto';

import { getDb } from './db.js';
import { createPartner } from './services/erp-odoo.js';
import { logger } from './logger.js';

/** 草稿有效期：24 小时。过期后不许再确认（避免拿旧草稿写库）。 */
const DRAFT_TTL_MS = 24 * 3600 * 1000;

/** 草稿里单行的状态。 */
export type PartnerDraftRow = {
  row_no: number;
  name: string;
  partner_type: 'supplier' | 'customer';
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  address: string;
  country: string;
  tax_no: string;
  currency: string;
  payment_terms: string;
  bank_info: string;
  notes: string;
  /** 与已有往来单位同名时，记录撞上的那个名字 */
  duplicate_of: string | null;
  /** 字段级问题（缺必填、国家找不到等），有值时该行默认不导入 */
  errors: string[];
  /** 是否默认勾选（无效行不勾） */
  selected: boolean;
};

export type PartnerDraftSummary = {
  total: number;
  valid: number;
  duplicate: number;
  invalid: number;
};

/** 引擎侧 partner_type → Odoo 认的中文类型（createPartner 内部按中文判断 rank）。 */
function toOdooPartnerType(v: unknown): '供应商' | '客户' | '客户+供应商' {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'customer' || s === '客户') return '客户';
  if (s === 'both' || s === '客户+供应商') return '客户+供应商';
  // supplier / 供应商 / 空 → 供应商（ERP 页默认就是供应商）
  return '供应商';
}

/** 草稿行 → 给容器侧的展示形状（partner_type 用英文，与工具 schema 对齐）。 */
function draftToWire(row: PartnerDraftRow) {
  return {
    row_no: row.row_no,
    name: row.name,
    partner_type: row.partner_type,
    duplicate_of: row.duplicate_of,
    selected: row.selected,
    errors: row.errors,
  };
}

function ensureDraftTable(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_partner_import_drafts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      target_username TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      rows_json TEXT NOT NULL DEFAULT '[]',
      summary_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
}

/**
 * 起草：解析入参 → 查重（按名称比对 Odoo 现有档案）→ 存草稿 → 返回预览。
 * **不写入 Odoo**。
 */
export async function draftPartnerImport(input: {
  ownerUserId: string;
  partners: unknown[];
  targetUsername?: string;
}): Promise<{
  draft_id: string;
  message: string;
  summary: PartnerDraftSummary;
  rows: ReturnType<typeof draftToWire>[];
}> {
  ensureDraftTable();
  const db = getDb();
  const list = Array.isArray(input.partners) ? input.partners : [];

  // 查重：一次把 Odoo 现有公司名拉下来（按名称小写比对）。
  // Odoo 不可用时降级为空集合 —— 只少了重复提示，不影响起草。
  let existingNames = new Set<string>();
  try {
    const { odooCallKw } = await import('./services/odoo-client.js');
    const rows = (await odooCallKw('res.partner', 'search_read', [
      [['is_company', '=', true]],
      ['name'],
    ])) as Array<{ name?: string }>;
    existingNames = new Set(
      rows.map((r) => String(r.name ?? '').trim().toLowerCase()).filter(Boolean),
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      '[erp-partner-import] 读取 Odoo 现有往来单位失败，本次不做重复提示',
    );
  }

  const rows: PartnerDraftRow[] = [];
  let duplicate = 0;
  let invalid = 0;

  list.forEach((raw, idx) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const name = String(r.name ?? '').trim();
    const wireType = String(r.partner_type ?? '').trim().toLowerCase();
    const partner_type: PartnerDraftRow['partner_type'] =
      wireType === 'customer' || wireType === '客户' ? 'customer' : 'supplier';

    const errors: string[] = [];
    if (!name) errors.push('名称必填');

    const dup =
      name && existingNames.has(name.toLowerCase()) ? name : null;
    if (dup) duplicate += 1;
    if (errors.length) invalid += 1;

    rows.push({
      row_no: idx + 1,
      name,
      partner_type,
      contact_name: String(r.contact_name ?? '').trim(),
      contact_phone: String(r.contact_phone ?? '').trim(),
      contact_email: String(r.contact_email ?? '').trim(),
      address: String(r.address ?? '').trim(),
      country: String(r.country ?? '').trim(),
      tax_no: String(r.tax_no ?? '').trim(),
      currency: String(r.currency ?? 'USD').trim() || 'USD',
      payment_terms: String(r.payment_terms ?? '').trim(),
      bank_info: String(r.bank_info ?? '').trim(),
      notes: String(r.notes ?? '').trim(),
      duplicate_of: dup,
      errors,
      // 无效行不默认勾选；疑似重复默认也不勾（要用户在确认时显式指定 force_include）
      selected: errors.length === 0 && !dup,
    });
  });

  const summary: PartnerDraftSummary = {
    total: rows.length,
    valid: rows.filter((r) => r.errors.length === 0).length,
    duplicate,
    invalid,
  };

  const draftId = `draft-${randomUUID()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO erp_partner_import_drafts
       (id, owner_user_id, target_username, status, rows_json, summary_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    draftId,
    input.ownerUserId,
    input.targetUsername ?? null,
    'draft',
    JSON.stringify(rows),
    JSON.stringify(summary),
    now,
    now,
  );

  logger.info(
    { draftId, total: summary.total, duplicate, invalid },
    '[erp-partner-import] draft created',
  );

  return {
    draft_id: draftId,
    message: `导入草稿已生成：共 ${summary.total} 条（正常 ${summary.valid}、疑似重复 ${summary.duplicate}、无效 ${summary.invalid}）。数据尚未写入 ERP，确认后才会落库。`,
    summary,
    rows: rows.map(draftToWire),
  };
}

export interface ConfirmResult {
  imported: number;
  skipped: number;
  failed: number;
  errors: string[];
  message: string;
}

/**
 * 确认：读草稿 → 逐条写入 Odoo → 标记草稿已确认。
 *
 * `forceInclude` 是用户明确要求强制导入的行号（含疑似重复行）。
 * 重复行默认跳过；无效行（缺名称）永远跳过 —— 那些在 Odoo 里建不出来。
 */
export async function confirmPartnerImport(input: {
  ownerUserId: string;
  draftId: string;
  forceInclude?: number[];
}): Promise<ConfirmResult> {
  ensureDraftTable();
  const db = getDb();

  const draft = db
    .prepare(
      `SELECT id, owner_user_id, status, rows_json, created_at
         FROM erp_partner_import_drafts WHERE id = ?`,
    )
    .get(input.draftId) as
    | { id: string; owner_user_id: string; status: string; rows_json: string; created_at: string }
    | undefined;

  if (!draft) throw new Error(`草稿不存在：${input.draftId}`);
  // 草稿属于别人的，一律当不存在处理（不泄露"存在但你没权限"）
  if (draft.owner_user_id !== input.ownerUserId) {
    throw new Error(`草稿不存在：${input.draftId}`);
  }
  if (draft.status !== 'draft') {
    throw new Error(
      draft.status === 'confirmed'
        ? '这张草稿已经确认导入过了，不要重复提交'
        : `草稿状态是「${draft.status}」，不能再确认`,
    );
  }
  const age = Date.now() - new Date(draft.created_at).getTime();
  if (age > DRAFT_TTL_MS) {
    throw new Error('草稿已超过 24 小时有效期，请重新起草（解析一次数据即可）');
  }

  const rows = JSON.parse(draft.rows_json) as PartnerDraftRow[];
  const force = new Set(input.forceInclude ?? []);
  const result: ConfirmResult = {
    imported: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    message: '',
  };

  for (const row of rows) {
    if (!row.name) {
      result.skipped += 1;
      continue;
    }
    // 疑似重复：除非用户点名强制导入，否则跳过
    if (row.duplicate_of && !force.has(row.row_no)) {
      result.skipped += 1;
      continue;
    }
    try {
      await createPartner({
        name: row.name,
        partner_type: toOdooPartnerType(row.partner_type),
        contact_name: row.contact_name,
        contact_phone: row.contact_phone,
        contact_email: row.contact_email,
        address: row.address,
        country: row.country,
        tax_no: row.tax_no,
        currency: row.currency,
        payment_terms: row.payment_terms,
        bank_info: row.bank_info,
        notes: row.notes,
      });
      result.imported += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.failed += 1;
      if (result.errors.length < 8) {
        result.errors.push(`第 ${row.row_no} 行「${row.name}」：${msg.slice(0, 100)}`);
      }
      logger.warn({ err: msg, row: row.row_no, name: row.name }, '[erp-partner-import] row failed');
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE erp_partner_import_drafts SET status = ?, updated_at = ? WHERE id = ?`,
  ).run(result.failed > 0 ? 'partially_confirmed' : 'confirmed', now, input.draftId);

  let message = `已写入 ERP ${result.imported} 条往来单位`;
  if (result.skipped > 0) message += `；跳过 ${result.skipped} 条（疑似重复或无效）`;
  if (result.failed > 0) message += `；${result.failed} 条失败：${result.errors.join('；')}`;
  result.message = message;

  logger.info(
    { draftId: input.draftId, imported: result.imported, skipped: result.skipped, failed: result.failed },
    '[erp-partner-import] confirmed',
  );
  return result;
}
