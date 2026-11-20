// 单证域前端客户端（T39）：与 src/routes/documents.ts 一一对应。
// 术语红线：本文件只做 HTTP 调用与类型声明，不出现模型名/密钥类文案。
import { api } from '@/api/client';

export type DocReviewStatus =
  | 'draft'
  | 'pending_review'
  | 'issued'
  | 'archived'
  | 'rejected'
  | 'superseded';

export interface DocumentType {
  code: string;
  name: string;
  issuer_kind: string;
  required_fields: string[];
  validity_days: number | null;
  active: boolean;
  sort: number;
}

export interface TradeDocument {
  id: string;
  order_id: string;
  doc_type: string;
  doc_type_name: string;
  name: string;
  file_ref: string | null;
  review_status: DocReviewStatus;
  status: string | null;
  doc_no: string | null;
  doc_date: string | null;
  issuer: string | null;
  issued_at: string | null;
  expires_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  reject_reason: string | null;
  meta: Record<string, unknown>;
  version: number;
  superseded_by: string | null;
  created_at: string;
  updated_at: string | null;
  order_no?: string | null;
  customer_name?: string | null;
  order_currency?: string | null;
  order_amount?: number | null;
  ship_date?: string | null;
  issued?: boolean;
}

export interface CheckIssue {
  type:
    | 'missing'
    | 'expired'
    | 'incomplete'
    | 'amount_mismatch'
    | 'date_logic'
    | 'status';
  severity: 'severe' | 'warn';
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

export interface DocumentStats {
  pending_review: number;
  expiring_30d: number;
  checklist_gaps: number;
  issued_this_month: number;
  by_status: Record<string, number>;
}

export interface OrgDocProfile {
  org_id?: string;
  company_name_en: string | null;
  address_en: string | null;
  tel: string | null;
  email: string | null;
  signatory: string | null;
  bank: Record<string, unknown>;
}

export interface DocumentListQuery {
  review_status?: string;
  order_id?: string;
  customer_id?: string;
  doc_type?: string;
  expiring_in?: number;
  ship_from?: string;
  ship_to?: string;
  q?: string;
  include_superseded?: boolean;
  page?: number;
  page_size?: number;
}

const BASE = '/api/business/documents';

export function listDocuments(query: DocumentListQuery = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return api.get<{
    documents: TradeDocument[];
    total: number;
    page: number;
    page_size: number;
  }>(`${BASE}${qs ? `?${qs}` : ''}`);
}

export function getDocumentStats() {
  return api.get<DocumentStats>(`${BASE}/stats`);
}

/** 订单齐套看板一行（docs/104 §10.3）：以订单为主键，逐单算齐套。 */
export interface DocBoardOrder {
  order_id: string;
  order_no: string | null;
  customer_name: string | null;
  destination: string | null;
  delivery_term: string | null;
  ship_date: string | null;
  currency: string | null;
  total_amount: number | null;
  order_status: string | null;
  score: number;
  required: string[];
  issued: string[];
  missing: string[];
  checklist_names: string[];
  issues: Array<{ type: string; severity: 'severe' | 'warn'; message: string }>;
  /** 该单已有单证（服务端在 board 里不返回，页面按需从列表补齐） */
}

export function getDocumentBoard(params: { q?: string; limit?: number } = {}) {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.limit) qs.set('limit', String(params.limit));
  const s = qs.toString();
  return api.get<{
    source: 'odoo' | 'local';
    total: number;
    gaps: number;
    orders: DocBoardOrder[];
  }>(`${BASE}/board${s ? `?${s}` : ''}`);
}

export function listDocumentTypes() {
  return api.get<{ types: DocumentType[] }>(`${BASE}/types`);
}

export function listChecklists(incoterm?: string, country?: string) {
  const params = new URLSearchParams();
  if (incoterm) params.set('incoterm', incoterm);
  if (country) params.set('country', country);
  const qs = params.toString();
  return api.get<{
    checklists: Array<{ id: string; name: string; required: string[] }>;
    resolved: { required: string[]; checklistIds: string[]; names: string[] };
  }>(`${BASE}/checklists${qs ? `?${qs}` : ''}`);
}

export function createDocument(input: {
  order_id: string;
  doc_type: string;
  name?: string;
  file_ref?: string;
  doc_no?: string;
  doc_date?: string;
  issuer?: string;
  expires_at?: string | null;
  meta?: Record<string, unknown>;
}) {
  return api.post<{ document: TradeDocument }>(BASE, input);
}

export function patchDocument(
  id: string,
  input: Record<string, unknown>,
) {
  return api.patch<{ document: TradeDocument }>(`${BASE}/${id}`, input);
}

export function transitionDocument(
  id: string,
  action: 'submit' | 'approve' | 'reject' | 'archive' | 'reopen',
  note?: string,
) {
  return api.post<{ document: TradeDocument }>(`${BASE}/${id}/transition`, {
    action,
    ...(note ? { note } : {}),
  });
}

export function reissueDocument(id: string, reason?: string) {
  return api.post<{
    document: TradeDocument;
    superseded_id: string;
    version: number;
  }>(`${BASE}/${id}/reissue`, reason ? { reason } : {});
}

export function checkOrderDocuments(orderId: string) {
  return api.get<{ check: CompletenessResult; dest_country: string | null }>(
    `${BASE}/orders/${orderId}/check`,
  );
}

export function runOrderDocumentCheck(orderId: string) {
  return api.post<{ check: CompletenessResult }>(
    `${BASE}/orders/${orderId}/check`,
  );
}

export function generateOrderDocument(
  orderId: string,
  kind: 'invoice' | 'packing_list',
  overrides?: Record<string, unknown>,
) {
  return api.post<{
    document: TradeDocument;
    file_id: string;
    file_ref: string;
    size_bytes: number;
    print_url: string;
    warnings: string[];
  }>(`${BASE}/orders/${orderId}/generate`, {
    kind,
    ...(overrides ? { overrides } : {}),
  });
}

export function getOrgDocProfile() {
  return api.get<{ profile: OrgDocProfile | null; org_id: string }>(
    `${BASE}/org-profile`,
  );
}

export function saveOrgDocProfile(input: Partial<OrgDocProfile>) {
  return api.put<{ ok: boolean; org_id: string }>(`${BASE}/org-profile`, input);
}

export function listDocumentAlerts() {
  return api.get<{
    alerts: Array<{
      id: number;
      title: string;
      detail: string;
      dedup_key: string;
      created_at: string;
    }>;
  }>(`${BASE}/alerts`);
}

export function resolveDocumentAlert(id: number) {
  return api.post<{ ok: boolean }>(`${BASE}/alerts/${id}/resolve`);
}

/** 单证齐全度标签（列表与卡片共用一套配色语义） */
export function scoreTone(score: number): 'ok' | 'warn' | 'bad' {
  if (score >= 100) return 'ok';
  if (score >= 60) return 'warn';
  return 'bad';
}

export function statusLabelOf(status: string): string {
  const map: Record<string, string> = {
    draft: '草稿',
    pending_review: '待审核',
    issued: '已签发',
    archived: '已归档',
    rejected: '已驳回',
    superseded: '已被替代',
  };
  return map[status] ?? status;
}

// ── 请款软阻断（与订单中心「应收与回款」联动） ──────────────────────────────
//
// 语义：齐套 <100% 或发票金额不一致时，后端**不硬拒绝**，而是回 needs_ack。
// 前端弹提示让用户填原因，再带 override_reason 调一次即可继续（后端留痕）。

export type ReceivablePlanResult =
  | {
      needs_ack: true;
      message: string;
      check: Pick<
        CompletenessResult,
        'score' | 'missing' | 'expired' | 'mismatch' | 'issues'
      > & { missing_names?: string };
    }
  | { receivable: Record<string, unknown> };

export async function createOrderReceivable(input: {
  orderId: string;
  amount: number;
  stage?: string;
  due_date?: string;
  remark?: string;
  override_reason?: string;
}): Promise<ReceivablePlanResult> {
  const body: Record<string, unknown> = {
    amount: input.amount,
    stage: input.stage ?? '定金',
    due_date: input.due_date ?? '',
    remark: input.remark ?? '',
  };
  if (input.override_reason) body.override_reason = input.override_reason;
  return api.post<ReceivablePlanResult>(
    `/api/business/orders/${input.orderId}/receivables`,
    body,
  );
}
