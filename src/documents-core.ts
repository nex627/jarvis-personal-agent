// ============================================================================
// 报关单证域核心逻辑（T39 / docs/报关单证板块设计方案.md §5 §7）
//
//   职责边界：
//   - 状态机（六态）与合法性判定；
//   - 齐套检查六维（缺件/过期/信息不全/金额不一致/日期逻辑/状态不对）；
//   - 到期与缺失提醒扫描（投 org_alerts，dedup_key 幂等）；
//   - 单证编号生成、生成件（HTML）落盘。
//
//   本模块只做纯计算与数据读写，不依赖 Hono；路由层（routes/documents.ts）
//   与 trade 路由（请款软阻断）共用，避免两边算两套口径。
// ============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db.js';
import { dataDirPath,
} from './config.js';
import { nowIso } from './services/business/shared.js';

// ── 状态机 ──────────────────────────────────────────────────────────────────

export type DocReviewStatus =
  | 'draft'
  | 'pending_review'
  | 'issued'
  | 'archived'
  | 'rejected'
  | 'superseded';

export const DOC_REVIEW_STATUSES: DocReviewStatus[] = [
  'draft',
  'pending_review',
  'issued',
  'archived',
  'rejected',
  'superseded',
];

/** 生命周期动作 → 目标状态 */
export type DocAction =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'archive'
  | 'reopen';

const ACTION_TARGET: Record<DocAction, DocReviewStatus> = {
  submit: 'pending_review',
  approve: 'issued',
  reject: 'rejected',
  archive: 'archived',
  reopen: 'draft',
};

/** 合法流转表（§7.1）：只有列出的 (from, action) 允许 */
const ALLOWED_TRANSITIONS: Record<DocAction, DocReviewStatus[]> = {
  submit: ['draft', 'rejected'],
  approve: ['pending_review'],
  reject: ['pending_review'],
  archive: ['issued'],
  reopen: ['rejected'],
};

/** 已签发/已归档不可再直接改字段（变更必须走 reissue 生成新版本） */
const IMMUTABLE_STATUSES: DocReviewStatus[] = ['issued', 'archived', 'superseded'];

export function targetStatusOf(action: DocAction): DocReviewStatus {
  return ACTION_TARGET[action];
}

/** 校验流转合法性；不合法时返回中文原因（路由层转 400） */
export function assertTransitionAllowed(
  from: string,
  action: DocAction,
): { ok: true; to: DocReviewStatus } | { ok: false; error: string } {
  const allowed = ALLOWED_TRANSITIONS[action];
  if (!allowed) return { ok: false, error: `未知动作：${action}` };
  if (!allowed.includes(from as DocReviewStatus)) {
    const names: Record<DocAction, string> = {
      submit: '提交审核',
      approve: '审核通过',
      reject: '驳回',
      archive: '归档',
      reopen: '退回草稿',
    };
    return {
      ok: false,
      error: `单证当前状态为「${statusLabel(from)}」，不能执行「${names[action]}」`,
    };
  }
  return { ok: true, to: ACTION_TARGET[action] };
}

export function statusLabel(status: string): string {
  const map: Record<string, string> = {
    draft: '草稿',
    pending_review: '待审核',
    issued: '已签发',
    archived: '已归档',
    rejected: '已驳回',
    superseded: '已被新版本替代',
  };
  return map[status] ?? status;
}

/** 字段可否编辑：只有草稿/已驳回可改 */
export function isEditable(status: string): boolean {
  return status === 'draft' || status === 'rejected';
}

/** 是否处于「不可变」态（已签发/已归档/已被替代） */
export function isImmutable(status: string): boolean {
  return IMMUTABLE_STATUSES.includes(status as DocReviewStatus);
}

// ── 留痕 ────────────────────────────────────────────────────────────────────

export interface DocEventInput {
  documentId?: string | null;
  orderId: string;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  note?: string | null;
  actorId?: string | null;
}

export function writeDocumentEvent(input: DocEventInput): void {
  getDb()
    .prepare(
      `INSERT INTO trade_document_events
         (id, document_id, order_id, action, from_status, to_status, note, actor_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      crypto.randomUUID(),
      input.documentId ?? null,
      input.orderId,
      input.action,
      input.fromStatus ?? null,
      input.toStatus ?? null,
      input.note ?? null,
      input.actorId ?? null,
      nowIso(),
    );
}

// ── 字典与清单 ──────────────────────────────────────────────────────────────

export interface DocTypeRow {
  code: string;
  name: string;
  issuer_kind: string;
  required_fields_json: string;
  validity_days: number | null;
  active: number;
  sort: number;
}

export function listDocTypes(options: { includeInactive?: boolean } = {}): DocTypeRow[] {
  const sql = options.includeInactive
    ? 'SELECT * FROM trade_document_types ORDER BY sort ASC, code ASC'
    : 'SELECT * FROM trade_document_types WHERE active = 1 ORDER BY sort ASC, code ASC';
  return getDb().prepare(sql).all() as DocTypeRow[];
}

export function docTypeMap(): Map<string, DocTypeRow> {
  const rows = listDocTypes({ includeInactive: true });
  return new Map(rows.map((r) => [r.code, r]));
}

export interface ChecklistRow {
  id: string;
  name: string;
  trade_term: string | null;
  dest_country: string | null;
  required_json: string;
  active: number;
}

/**
 * 选取适用清单：贸易术语精确匹配优先 + 目的国规则（'*' 表示任意术语）。
 * 返回按「术语 → 通用 → 国别」叠加后的去重类型集合。
 */
export function resolveChecklist(
  tradeTerm: string | null,
  destCountry: string | null,
): { required: string[]; checklistIds: string[]; names: string[] } {
  const rows = getDb()
    .prepare('SELECT * FROM trade_document_checklists WHERE active = 1')
    .all() as ChecklistRow[];
  const term = String(tradeTerm ?? '').trim().toUpperCase();
  const country = String(destCountry ?? '').trim().toUpperCase();
  const required: string[] = [];
  const checklistIds: string[] = [];
  const names: string[] = [];
  const push = (row: ChecklistRow): void => {
    try {
      const list = JSON.parse(row.required_json) as unknown;
      if (!Array.isArray(list)) return;
      for (const code of list) {
        const c = String(code);
        if (c && !required.includes(c)) required.push(c);
      }
      checklistIds.push(row.id);
      names.push(row.name);
    } catch {
      /* 单条清单 JSON 损坏：跳过，不影响其它规则 */
    }
  };
  // ① 术语精确匹配（dest_country 为空的通用规则）
  for (const row of rows) {
    const rowTerm = String(row.trade_term ?? '').trim().toUpperCase();
    const rowCountry = String(row.dest_country ?? '').trim().toUpperCase();
    if (!rowCountry && rowTerm && rowTerm === term) push(row);
  }
  // ② 无术语但无国别的兜底通用清单
  for (const row of rows) {
    const rowTerm = String(row.trade_term ?? '').trim().toUpperCase();
    const rowCountry = String(row.dest_country ?? '').trim().toUpperCase();
    if (!rowTerm && !rowCountry) push(row);
  }
  // ③ 目的国规则（'*' 表示不限术语）
  if (country) {
    for (const row of rows) {
      const rowTerm = String(row.trade_term ?? '').trim().toUpperCase();
      const rowCountry = String(row.dest_country ?? '').trim().toUpperCase();
      if (!rowCountry || rowCountry !== country) continue;
      if (rowTerm && rowTerm !== '*' && rowTerm !== term) continue;
      push(row);
    }
  }
  // ④ 兜底：订单没写贸易术语（或术语无对应模板）时，按最保守的 FOB 默认清单校验，
  //    避免「没有术语 → required 为空 → 永远 100% 齐套」这个漏洞。
  if (required.length === 0) {
    for (const row of rows) {
      const rowTerm = String(row.trade_term ?? '').trim().toUpperCase();
      if (rowCountryOf(row) !== '' || rowTerm !== 'FOB') continue;
      push(row);
      break;
    }
  }
  return { required, checklistIds, names };
}

function rowCountryOf(row: ChecklistRow): string {
  return String(row.dest_country ?? '').trim().toUpperCase();
}

// ── 齐套检查（六维） ────────────────────────────────────────────────────────

export type IssueSeverity = 'severe' | 'warn';

export interface CheckIssue {
  /** missing | expired | incomplete | amount_mismatch | date_logic | status */
  type:
    | 'missing'
    | 'expired'
    | 'incomplete'
    | 'amount_mismatch'
    | 'date_logic'
    | 'status';
  severity: IssueSeverity;
  message: string;
  doc_type?: string;
  document_id?: string;
}

export interface CompletenessResult {
  order_id: string;
  score: number;
  required: string[];
  issued: string[];
  missing: string[];
  expired: Array<{ doc_type: string; document_id: string; expires_at: string }>;
  incomplete: Array<{ doc_type: string; document_id: string; fields: string[] }>;
  mismatch: Array<{ document_id: string; invoice_amount: number; order_amount: number }>;
  issues: CheckIssue[];
  checklist_ids: string[];
  checklist_names: string[];
  ship_date: string | null;
  checked_at: string;
}

export interface OrderRowLike {
  id: string;
  customer_id?: string | null;
  delivery_term?: string | null;
  ship_date?: string | null;
  currency?: string | null;
  total_amount?: number | null;
  items?: unknown;
  destination?: string | null;
  region?: string | null;
}

interface DocRowLike {
  id: string;
  doc_type: string;
  review_status: string | null;
  status: string | null;
  expires_at: string | null;
  doc_date: string | null;
  issued_at: string | null;
  doc_no: string | null;
  meta_json: string | null;
  superseded_by: string | null;
  deleted_at: string | null;
}

function todayIso(): string {
  return nowIso().slice(0, 10);
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseMeta(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 目的国解析：优先订单 destination，其次客户 region/country（P0 用 region 兜底） */
export function resolveDestCountry(order: OrderRowLike): string | null {
  const direct = String(order.destination ?? '').trim();
  if (direct) return direct;
  const region = String(order.region ?? '').trim();
  if (region) return region;
  const customerId = String(order.customer_id ?? '').trim();
  if (!customerId) return null;
  try {
    const row = getDb()
      .prepare('SELECT region FROM crm_customers WHERE id = ?')
      .get(customerId) as { region: string | null } | undefined;
    return row?.region ? String(row.region) : null;
  } catch {
    return null;
  }
}

/** 单证的有效状态：优先 review_status，其次旧 status（兼容未迁移老数据） */
export function effectiveReviewStatus(doc: DocRowLike): string {
  const rs = String(doc.review_status ?? '').trim();
  if (rs) return rs;
  const legacy = String(doc.status ?? '').trim();
  return legacy || 'draft';
}

/**
 * 齐套检查：**只读计算**，不写任何业务状态（除调用方显式落 trade_document_checks）。
 *
 * score = 已签发的必备件数 / 必备总件数（必备为空时按 100 处理）。
 * 「必备件」来自 trade_document_checklists：先按贸易术语匹配，再叠加目的国规则；
 * 订单没写术语时回退 FOB 默认清单（见 resolveChecklist ④，避免「无术语 → 永远 100%」）。
 *
 * 六个维度（口径定义在产品方案 §4 P0-6，此处只记录**判据与分级理由**；
 * 阈值属产品口径，调整时必须同步方案对应条款，不要只改这里的数字）：
 *   ① 缺件 missing       必备类型一条记录都没有          → severe（没有这张单证，报关/收汇走不通）
 *   ② 过期 expired       expires_at < 今天，或 < 开船日  → severe（过期证等同于没有，且到港会被卡）
 *   ③ 信息不全 incomplete 按类型必填字段核 meta_json 缺失  → warn  （内容能补，且非所有字段都阻断）
 *   ④ 金额不一致 amount_mismatch 发票金额/币种 vs 订单      → severe（币种错=单证作废；金额差=报关价不符）
 *   ⑤ 日期逻辑 date_logic 单证日期晚于开船日               → warn  （先开船后补单证是业务常态，提示核对即可）
 *   ⑥ 状态不对 status    必备件仍是 draft/pending/rejected → severe（未签发的单证对外不可用）
 *
 * ④ 的容差 = max(订单金额 × 0.5%, 1 单位)，即取更宽的一侧：
 *   - 大额订单按 0.5% 容忍汇率折算/四舍五入误差（方案 §4 P0-6）
 *   - 小额订单用绝对 1 单位兜底，避免「金额 20、差 0.1」被 0.5% 判超差
 *   - 两者取 max 而不是 and，是为了不把正常业务误差报成严重问题（方案 §8 R2 的处置口径）
 * 已签发/已归档的单证不再判「信息不全」（③）：签发时已人工确认，事后补字段不改变既有事实。
 */
export function computeCompleteness(order: OrderRowLike): CompletenessResult {
  const db = getDb();
  const docs = (
    db
      .prepare(
        `SELECT * FROM trade_order_documents
         WHERE order_id = ? AND deleted_at IS NULL`,
      )
      .all(String(order.id)) as DocRowLike[]
  ).filter((d) => !d.superseded_by); // 已被新版本替代的旧版本不参与齐套判定

  const destCountry = resolveDestCountry(order);
  const { required, checklistIds, names } = resolveChecklist(
    String(order.delivery_term ?? ''),
    destCountry,
  );
  const typeMap = docTypeMap();
  const today = todayIso();
  const shipDate = order.ship_date ? String(order.ship_date).slice(0, 10) : null;
  const orderAmount = numOrNull(order.total_amount);
  const orderCurrency = String(order.currency ?? '').toUpperCase();

  const issues: CheckIssue[] = [];
  const missing: string[] = [];
  const expired: CompletenessResult['expired'] = [];
  const incomplete: CompletenessResult['incomplete'] = [];
  const mismatch: CompletenessResult['mismatch'] = [];
  /** 每个必备类型里「状态最优」的一张（issued > pending_review > draft） */
  const issued: string[] = [];
  const rank: Record<string, number> = {
    issued: 4,
    pending_review: 3,
    draft: 2,
    rejected: 1,
    archived: 3,
    superseded: 0,
  };

  // ① 缺件：必备类型在该订单下一条有效记录都没有（已被新版本替代的旧版不计入）
  //    severity=severe：缺的是"整张单证"，报关/收汇直接走不通，不是提示级别的瑕疵
  for (const code of required) {
    const typeName = typeMap.get(code)?.name ?? code;
    const candidates = docs.filter((d) => String(d.doc_type) === code);
    if (candidates.length === 0) {
      missing.push(code);
      issues.push({
        type: 'missing',
        severity: 'severe',
        message: `缺少必备单证：${typeName}`,
        doc_type: code,
      });
      continue;
    }
    const best = candidates.reduce((a, b) =>
      (rank[effectiveReviewStatus(b)] ?? 0) > (rank[effectiveReviewStatus(a)] ?? 0)
        ? b
        : a,
    );
    // ⑥ 状态不对：同类型有多张时取"状态最优"的一张判定（issued > 待审 > 草稿 > 驳回），
    //    避免「一张旧草稿 + 一张已签发」被误报；最优仍非 issued 才算问题。
    //    severity=severe：未签发的单证对外不可用，等同于这张必备件还没到位。
    const status = effectiveReviewStatus(best);
    if (status === 'issued') {
      issued.push(code);
    } else {
      // 状态不对：必备单证还在草稿/待审/被驳回
      issues.push({
        type: 'status',
        severity: 'severe',
        message: `必备单证「${typeName}」尚未签发（当前：${statusLabel(status)}）`,
        doc_type: code,
        document_id: String(best.id),
      });
    }
  }

  // ② 过期：expires_at 早于今天，或早于开船日
  for (const doc of docs) {
    const exp = doc.expires_at ? String(doc.expires_at).slice(0, 10) : '';
    if (!exp) continue;
    const typeName = typeMap.get(String(doc.doc_type))?.name ?? String(doc.doc_type);
    if (exp < today) {
      expired.push({ doc_type: String(doc.doc_type), document_id: String(doc.id), expires_at: exp });
      issues.push({
        type: 'expired',
        severity: 'severe',
        message: `${typeName} 已过期（到期 ${exp}）`,
        doc_type: String(doc.doc_type),
        document_id: String(doc.id),
      });
    } else if (shipDate && exp < shipDate) {
      expired.push({ doc_type: String(doc.doc_type), document_id: String(doc.id), expires_at: exp });
      issues.push({
        type: 'expired',
        severity: 'severe',
        message: `${typeName} 将在开船日（${shipDate}）前到期（到期 ${exp}）`,
        doc_type: String(doc.doc_type),
        document_id: String(doc.id),
      });
    }
  }

  // ③ 信息不全：按类型必填字段核 meta_json（doc_no/doc_date 兼容顶层列）
  for (const doc of docs) {
    if (isImmutable(effectiveReviewStatus(doc))) continue; // 已签发按既有事实，不再判缺字段
    const type = typeMap.get(String(doc.doc_type));
    let fields: string[] = [];
    try {
      const parsed = JSON.parse(type?.required_fields_json ?? '[]') as unknown;
      if (Array.isArray(parsed)) fields = parsed.map(String);
    } catch {
      fields = [];
    }
    if (fields.length === 0) continue;
    const meta = parseMeta(doc.meta_json);
    const lacks = fields.filter((f) => {
      if (f === 'doc_no') return !String(doc.doc_no ?? meta.doc_no ?? '').trim();
      if (f === 'doc_date') return !String(doc.doc_date ?? meta.doc_date ?? '').trim();
      const v = meta[f];
      return v === null || v === undefined || String(v).trim() === '';
    });
    if (lacks.length > 0) {
      const typeName = type?.name ?? String(doc.doc_type);
      incomplete.push({
        doc_type: String(doc.doc_type),
        document_id: String(doc.id),
        fields: lacks,
      });
      issues.push({
        type: 'incomplete',
        severity: 'warn',
        message: `${typeName} 信息不全，缺：${lacks.join('、')}`,
        doc_type: String(doc.doc_type),
        document_id: String(doc.id),
      });
    }
  }

  // ④ 金额不一致：发票金额 vs 订单金额（容差 0.5% 或 1 单位）
  if (orderAmount !== null) {
    for (const doc of docs) {
      if (String(doc.doc_type) !== 'commercial_invoice') continue;
      const meta = parseMeta(doc.meta_json);
      const invAmount = numOrNull(meta.amount ?? meta.total_amount);
      if (invAmount === null) continue;
      const invCurrency = String(meta.currency ?? orderCurrency).toUpperCase();
      if (invCurrency && orderCurrency && invCurrency !== orderCurrency) {
        mismatch.push({
          document_id: String(doc.id),
          invoice_amount: invAmount,
          order_amount: orderAmount,
        });
        issues.push({
          type: 'amount_mismatch',
          severity: 'severe',
          message: `发票币种（${invCurrency}）与订单币种（${orderCurrency}）不一致`,
          doc_type: 'commercial_invoice',
          document_id: String(doc.id),
        });
        continue;
      }
      const diff = Math.abs(invAmount - orderAmount);
      // 容差取「0.5% 或 1 单位」中更宽的一侧（max，不是 and）：
      //   大额订单容忍汇率折算/四舍五入；小额订单用绝对 1 单位兜底。
      // 依据方案 §4 P0-6；改这个数要同步文档，否则齐套口径会悄悄漂移。
      const tolerance = Math.max(Math.abs(orderAmount) * 0.005, 1);
      if (diff > tolerance) {
        mismatch.push({
          document_id: String(doc.id),
          invoice_amount: invAmount,
          order_amount: orderAmount,
        });
        issues.push({
          type: 'amount_mismatch',
          severity: 'severe',
          message: `发票金额 ${invAmount} 与订单金额 ${orderAmount} 不一致（容差 ${tolerance.toFixed(2)}）`,
          doc_type: 'commercial_invoice',
          document_id: String(doc.id),
        });
      }
    }
  }

  // ⑤ 日期逻辑：发票日 / CO 签发日 / 装箱单日 晚于开船日 → 提示
  //    severity=warn（不是 severe）：实务里"先开船、后补单证"很常见，
  //    这里只要求核对是否与报关资料一致，不当作缺件处理
  if (shipDate) {
    for (const doc of docs) {
      const code = String(doc.doc_type);
      if (!['commercial_invoice', 'certificate_of_origin', 'form_a', 'packing_list'].includes(code)) {
        continue;
      }
      const meta = parseMeta(doc.meta_json);
      const raw = String(doc.doc_date ?? doc.issued_at ?? meta.doc_date ?? meta.issue_date ?? '');
      const docDate = raw ? raw.slice(0, 10) : '';
      if (!docDate) continue;
      if (docDate > shipDate) {
        const typeName = typeMap.get(code)?.name ?? code;
        issues.push({
          type: 'date_logic',
          severity: 'warn',
          message: `${typeName} 日期（${docDate}）晚于开船日（${shipDate}），请核对`,
          doc_type: code,
          document_id: String(doc.id),
        });
      }
    }
  }

  const score =
    required.length === 0
      ? 100
      : Math.round((issued.length / required.length) * 1000) / 10;

  return {
    order_id: String(order.id),
    score,
    required,
    issued,
    missing,
    expired,
    incomplete,
    mismatch,
    issues,
    checklist_ids: checklistIds,
    checklist_names: names,
    ship_date: shipDate,
    checked_at: nowIso(),
  };
}

/** 跑一次齐套检查并落库（trade_document_checks） */
export function persistCompleteness(
  order: OrderRowLike,
  checkedBy: string | null,
): CompletenessResult {
  const result = computeCompleteness(order);
  getDb()
    .prepare(
      `INSERT INTO trade_document_checks
         (id, order_id, checklist_id, score, missing_json, expired_json, mismatch_json, issues_json, checked_by, checked_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      crypto.randomUUID(),
      result.order_id,
      result.checklist_ids[0] ?? null,
      result.score,
      JSON.stringify(result.missing),
      JSON.stringify(result.expired),
      JSON.stringify(result.mismatch),
      JSON.stringify(result.issues),
      checkedBy,
      result.checked_at,
    );
  return result;
}

// ── 编号生成 ────────────────────────────────────────────────────────────────

const DOC_NO_PREFIX: Record<string, string> = {
  commercial_invoice: 'INV',
  packing_list: 'PL',
  bill_of_lading: 'BL',
  certificate_of_origin: 'CO',
  form_a: 'FA',
  customs_declaration: 'CD',
  inspection_certificate: 'CIQ',
  insurance_policy: 'INS',
  export_license: 'LIC',
  other: 'DOC',
};

/** 单证编号：<PREFIX>-<订单号>-<序号>（同订单同类型自增） */
export function nextDocNo(orderNo: string, docType: string): string {
  const prefix = DOC_NO_PREFIX[docType] ?? 'DOC';
  const safeOrder = String(orderNo ?? '').replace(/[^\w-]/g, '');
  const base = `${prefix}-${safeOrder}-`;
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM trade_order_documents
       WHERE order_id IN (SELECT id FROM trade_sales_orders WHERE order_no = ?)
         AND doc_type = ?`,
    )
    .get(String(orderNo ?? ''), docType) as { n: number } | undefined;
  return `${base}${String(Number(row?.n ?? 0) + 1).padStart(2, '0')}`;
}

// ── 生成件落盘（file_ref = files/<id>） ─────────────────────────────────────

// 按需解析（不能是模块级常量）：SaaS 下一个进程服务多租户，
// 模块加载期没有租户上下文，算出来的路径会被永久冻结到某个固定位置。
function generatedDir(): string {
  return dataDirPath('db', 'document-files');
}

export function storeGeneratedFile(input: {
  kind: string;
  fileName: string;
  html: string;
  createdBy: string | null;
}): { id: string; fileRef: string; sizeBytes: number } {
  fs.mkdirSync(generatedDir(), { recursive: true });
  const id = crypto.randomUUID();
  const safeName = input.fileName.replace(/[\\/:*?"<>|]/g, '_');
  const storagePath = path.join(generatedDir(), `${id}-${safeName}`);
  fs.writeFileSync(storagePath, input.html, 'utf8');
  const sizeBytes = Buffer.byteLength(input.html, 'utf8');
  getDb()
    .prepare(
      `INSERT INTO trade_document_files
         (id, kind, file_name, mime, size_bytes, storage_path, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      input.kind,
      safeName,
      'text/html; charset=utf-8',
      sizeBytes,
      storagePath,
      input.createdBy,
      nowIso(),
    );
  return { id, fileRef: `files/${id}`, sizeBytes };
}

export function readGeneratedFile(id: string): { fileName: string; mime: string; content: string } | null {
  const row = getDb()
    .prepare('SELECT * FROM trade_document_files WHERE id = ?')
    .get(String(id)) as
    | { file_name: string; mime: string; storage_path: string }
    | undefined;
  if (!row) return null;
  if (!fs.existsSync(row.storage_path)) return null;
  return {
    fileName: String(row.file_name),
    mime: String(row.mime),
    content: fs.readFileSync(row.storage_path, 'utf8'),
  };
}

// ── 到期/缺失提醒（org_alerts 幂等投递） ────────────────────────────────────

/** 到期提醒阈值（天）：CO/许可证/保险单 */
export const EXPIRY_THRESHOLDS = [30, 15, 7, 1];
/** 船期前缺件提醒阈值（天） */
export const SHIP_DATE_THRESHOLDS = [7, 3, 1];

function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  return Math.round((b - a) / 86_400_000);
}

function insertDocAlert(input: {
  orgId: string;
  title: string;
  detail: string;
  dedupKey: string;
}): boolean {
  const db = getDb();
  const exists = db
    .prepare('SELECT id FROM org_alerts WHERE dedup_key = ?')
    .get(input.dedupKey) as { id: number } | undefined;
  if (exists) return false;
  db.prepare(
    `INSERT INTO org_alerts (org_id, kind, title, detail, dedup_key, created_at)
     VALUES (?, 'trade_document', ?, ?, ?, ?)`,
  ).run(input.orgId, input.title, input.detail, input.dedupKey, nowIso());
  return true;
}

export interface DocumentAlertScanResult {
  expiry: number;
  missing: number;
  skipped: number;
}

/**
 * 每日扫描（挂 business-jobs 定时器，不新建 cron）：
 *   ① 单证到期 30/15/7/1 天 → 提醒（CO/许可证/保险单等有 expires_at 的）
 *   ② 临近开船 7/3/1 天且齐套 <100% → 提醒订单负责人
 * dedup_key = doc:<id>:<阈值> / order:<id>:ship<阈值>，同一阈值只提醒一次。
 */
export function runDocumentAlertsScan(): DocumentAlertScanResult {
  const db = getDb();
  const result: DocumentAlertScanResult = { expiry: 0, missing: 0, skipped: 0 };
  const today = todayIso();

  const docs = db
    .prepare(
      `SELECT d.*, o.owner_user_id AS order_owner, o.order_no AS order_no
       FROM trade_order_documents d
       JOIN trade_sales_orders o ON o.id = d.order_id
       WHERE d.deleted_at IS NULL
         AND d.expires_at IS NOT NULL AND d.expires_at <> ''
         AND COALESCE(d.review_status, 'draft') <> 'superseded'`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const doc of docs) {
    const exp = String(doc.expires_at).slice(0, 10);
    const days = daysBetween(today, exp);
    if (!Number.isFinite(days) || days < 0) continue;
    const hit = EXPIRY_THRESHOLDS.find((t) => days <= t);
    if (hit === undefined) continue;
    const orgId = String(doc.order_owner ?? '');
    if (!orgId) {
      result.skipped += 1;
      continue;
    }
    const ok = insertDocAlert({
      orgId,
      title: `单证到期提醒：${String(doc.name ?? doc.doc_type)}（还剩 ${days} 天）`,
      detail: `订单 ${String(doc.order_no ?? '')} 的 ${String(doc.doc_type)} 将于 ${exp} 到期（阈值 ${hit} 天）`,
      dedupKey: `doc:${String(doc.id)}:${hit}`,
    });
    if (ok) result.expiry += 1;
  }

  // 船期临近 + 齐套不足
  const orders = db
    .prepare(
      `SELECT id, owner_user_id, order_no, delivery_term, ship_date, currency,
              total_amount, customer_id
       FROM trade_sales_orders
       WHERE ship_date IS NOT NULL AND ship_date <> '' AND deleted_at IS NULL`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const order of orders) {
    const shipDate = String(order.ship_date).slice(0, 10);
    const days = daysBetween(today, shipDate);
    if (!Number.isFinite(days) || days < 0) continue;
    const hit = SHIP_DATE_THRESHOLDS.find((t) => days <= t);
    if (hit === undefined) continue;
    const check = computeCompleteness(order as never);
    if (check.score >= 100) continue;
    const orgId = String(order.owner_user_id ?? '');
    if (!orgId) {
      result.skipped += 1;
      continue;
    }
    const missingNames = check.missing
      .map((code) => docTypeMap().get(code)?.name ?? code)
      .join('、');
    const ok = insertDocAlert({
      orgId,
      title: `临近开船单证不齐：${String(order.order_no ?? '')}（${days} 天后开船）`,
      detail: `齐套 ${check.score}%，缺：${missingNames || '（状态未签发）'}（阈值 ${hit} 天）`,
      dedupKey: `order:${String(order.id)}:ship${hit}`,
    });
    if (ok) result.missing += 1;
  }

  return result;
}
