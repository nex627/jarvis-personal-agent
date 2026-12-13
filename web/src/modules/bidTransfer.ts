// 标书 → 核算 的转交协议（设计文档 §七 P4，2026-12-10）
//
// 业务链路：线索 → 写标书 → 中标 → 【核算成本】→ 报价。这条线现在是断的，
// 转入核算就是把它接上：项目名、客户、地区、预算自动带过去，bidProjectKey 记住来源。
//
// 演示版存 localStorage（跨页共享、刷新保留）；接 materials.db 时把 importBidToMaterials
// 换成 POST /hj-api/materials/import，读侧换成 fetch，页面结构不变。

export type ImportedBid = {
  id: string; // bid_<projectKey>，稳定可去重
  bidProjectKey: string;
  name: string;
  customer: string;
  region: string;
  budgetYuan: number | null;
  bidderOrg: string; // HJ-A / HJ-B / HJ-C
  importedAt: string; // 'YYYY-MM-DD HH:mm'，与台账 updatedAt 同格式，排序才不乱
};

const KEY = 'mat-from-bids';

const p2 = (n: number) => String(n).padStart(2, '0');

export function loadImportedBids(): ImportedBid[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]') as ImportedBid[];
  } catch {
    return [];
  }
}

/** 转入核算：同一 projectKey 只保留一条（重复转入 = 覆盖，不堆重复行）。 */
export function importBidToMaterials(input: {
  projectKey: string;
  title: string;
  purchaser?: string | null;
  agency?: string | null;
  region?: string | null;
  budgetYuan?: number | null;
  bidderOrg: string;
}): ImportedBid {
  const d = new Date();
  const row: ImportedBid = {
    id: `bid_${input.projectKey}`,
    bidProjectKey: input.projectKey,
    name: input.title,
    customer: input.purchaser || input.agency || '招标人未公示',
    region: input.region || '—',
    budgetYuan: input.budgetYuan ?? null,
    bidderOrg: input.bidderOrg,
    importedAt: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`,
  };
  const list = loadImportedBids().filter((x) => x.bidProjectKey !== input.projectKey);
  list.unshift(row);
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* 隐私模式等场景静默降级 */
  }
  return row;
}

/** 演示复位（验收脚本用）：清空转交记录。 */
export function resetImportedBids(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 同上 */
  }
}
