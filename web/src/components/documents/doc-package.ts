/**
 * 单证包派生层（docs/142 P0 第二批）
 *
 * ⚠️ 这里**没有** `document_packages` 表，也不打算加。
 *
 * 「单证包」在原型里是一等实体（有包号、负责人、到期、状态），但它的业务含义就是
 * **一张出口订单的所有单证集合**。我们已有的 `trade_order_documents` + 齐套引擎
 * （`/api/business/documents/board`）回答的是同一个问题：这张单缺哪几份、齐了没有。
 *
 * 所以本文件做的是**投影**，不是建模：
 *
 *   订单齐套分数（board） + 单证审核状态（documents 列表） → 一行"单证包"
 *
 * 两条硬约束：
 * 1. **包号不存库**，由订单号派生（`DOC-{order_no}`）。存了就会和订单表打架。
 * 2. **状态是算出来的**，不是字段。派生口径写在 `deriveStatus()` 注释里，
 *    和原型的 5 种状态一一对得上，但不假装我们有"待送审"这个落库字段。
 *
 * 加一张 `document_packages` 表的代价：订单改了包不会跟着改、齐套分数要双向同步、
 * 两处状态不一致时没人说得清哪边对。**这张表不值得加。**
 */
import type { DocBoardOrder, TradeDocument } from '@/services/documents-api';

/** 原型 `docPackageListPage` 的 6 个筛选（顺序照抄） */
export type DocPackageStatus = '待完善' | '缺单证' | '待送审' | '已齐套' | '逾期';

export const DOC_PACKAGE_STATUS: DocPackageStatus[] = [
  '待完善',
  '缺单证',
  '待送审',
  '已齐套',
  '逾期',
];

/** 状态徽标配色：只表状态，不做装饰（UI-SPEC §1.2） */
export const DOC_PACKAGE_STATUS_CLASS: Record<DocPackageStatus, string> = {
  待完善: 'bg-warning-bg text-warning',
  缺单证: 'bg-error-bg text-error',
  待送审: 'bg-brand-100 text-brand-600',
  已齐套: 'bg-success-bg text-success',
  逾期: 'bg-error-bg text-error',
};

export interface DocPackageRow {
  /** 派生包号：DOC-{order_no} */
  id: string;
  orderId: string;
  orderNo: string;
  customer: string | null;
  destination: string | null;
  terms: string | null;
  currency: string | null;
  amount: number | null;
  /** 负责人：订单/客户档案里没有这个字段 → null（页面显示 —，不编人名） */
  owner: string | null;
  /** 到期 = 船期（单证必须在开船前备齐）；无船期 → null */
  due: string | null;
  /** 必备单证数 */
  total: number;
  /** 已签发数 */
  done: number;
  /** 齐套百分比 0–100 */
  pct: number;
  status: DocPackageStatus;
  missing: string[];
  /** 待审核份数（来自单证列表的 review_status） */
  pendingReview: number;
  score: number;
  issues: DocBoardOrder['issues'];
}

/**
 * 状态派生口径（顺序即优先级，改之前先读这段）
 *
 * 1. 有待审核单证 → **待送审**。这是最靠近"下一步动作"的信号：
 *    单证已经生成，人只需要点提交/审核，不该被标成"缺单证"。
 * 2. 必备数为 0 → **待完善**。规则没命中（目的地/条款缺失），
 *    我们**不知道**该有哪些单证，不能算"已齐套"（那是把"查不到"当成"没问题"）。
 * 3. 已签发数 = 必备数 → **已齐套**。
 * 4. 有船期且已过期、还没齐 → **逾期**。优先级高于"缺单证"：逾期要人立刻动手。
 * 5. 缺 1 份 → **待完善**；缺 2 份以上 → **缺单证**。
 *    原型「待完善」= 缺 2-3 份、「缺单证」= 缺得更多，这里用缺口数量对齐它的语气。
 */
function deriveStatus(
  total: number,
  done: number,
  due: string | null,
  pendingReview: number,
  today: string,
): DocPackageStatus {
  if (pendingReview > 0) return '待送审';
  if (total === 0) return '待完善';
  if (done >= total) return '已齐套';
  if (due && due.slice(0, 10) < today) return '逾期';
  if (total - done >= 2) return '缺单证';
  return '待完善';
}

/** 今天的 YYYY-MM-DD（用本地时区，不用 UTC——否则东八区 8 点前会算成昨天） */
export function todayLocal(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * board + 文档列表 → 包行。
 *
 * `docs` 允许为空数组：空的时候所有包都显示 0 份待审（而不是整页空白），
 * 列表照常可用——这条是有意的降级，单证列表接口挂了不该把齐套表也带走。
 */
export function toDocPackages(
  orders: DocBoardOrder[],
  docs: TradeDocument[] = [],
  today = todayLocal(),
): DocPackageRow[] {
  /** order_id → 待审核份数 */
  const pending = new Map<string, number>();
  for (const d of docs) {
    if (d.review_status !== 'pending_review') continue;
    pending.set(d.order_id, (pending.get(d.order_id) ?? 0) + 1);
  }

  return orders.map((o) => {
    const total = o.required.length;
    const done = o.issued.length;
    const due = o.ship_date ? String(o.ship_date).slice(0, 10) : null;
    const pendingReview = pending.get(o.order_id) ?? 0;
    return {
      id: `DOC-${o.order_no ?? o.order_id}`,
      orderId: o.order_id,
      orderNo: o.order_no ?? o.order_id,
      customer: o.customer_name,
      destination: o.destination,
      terms: o.delivery_term,
      currency: o.currency,
      amount: o.total_amount,
      owner: null,
      due,
      total,
      done,
      // 必备数为 0 时不能给 100%：0/0 是"没规则"不是"齐了"
      pct: total === 0 ? 0 : Math.round((done / total) * 100),
      status: deriveStatus(total, done, due, pendingReview, today),
      missing: o.missing,
      pendingReview,
      score: o.score,
      issues: o.issues,
    };
  });
}

/** 单包统计（详情页顶部环形图 + 列表进度条共用一套口径） */
export function packageProgress(row: Pick<DocPackageRow, 'total' | 'done' | 'pct'>) {
  return { total: row.total, done: row.done, pct: row.pct, complete: row.total > 0 && row.done >= row.total };
}

/** 金额显示：多币种不合并是财务铁律，这里单币种照原样带符号 */
export function fmtMoney(amount: number | null, currency: string | null): string {
  if (amount === null || !Number.isFinite(amount)) return '—';
  const symbol =
    currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '';
  const n = amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  return symbol ? `${symbol}${n}` : `${n}${currency ? ` ${currency}` : ''}`;
}
