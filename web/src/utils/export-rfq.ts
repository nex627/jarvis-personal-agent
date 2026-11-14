// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: D-049（询价单导出 Excel）
// 用途: 把一张询价单（RFQ）拼成可交给采购的 Excel 工作表。
//
// 为什么不用卡片上的那 4 行：卡片只有「供应商 / 物料 / 金额 / 交期可行」四行摘要，
// 导出成 Excel 没法用。真正要带走的是**明细行**（产品、数量、单位、单价、小计），
// 所以这里优先用 `getBizDetail('rfq', 单号)` 的实时数据；拿不到才回落到卡片摘要，
// 并**在表里写明"明细不可用"**，绝不假装这是一张完整单据。
//
// 🔴 金额写成**数值**不是文本：采购拿到 Excel 第一件事就是自己求和/比价，
//    写成 "¥2,100" 会让 SUM 失效。表头里注明单位（元）。
// ──────────────────────────────────────────────────────────────────────────
import type { PurchaseDetail } from '@/services/bizDetail';
import type { CellValue, XlsxSheet } from '@/utils/xlsx-lite';

/** Odoo 采购单状态 → 人话。未知状态原样带出，不猜。 */
const STATE_LABEL: Record<string, string> = {
  draft: '询价单草稿（未发出）',
  sent: '已发送给供应商',
  'to approve': '待审批',
  purchase: '已确认采购单',
  done: '已完成',
  cancel: '已取消',
};

/** 明细表头。顺序即列顺序，改这里就改了表。 */
const LINE_HEADER = ['序号', '产品', '数量', '单位', '单价（元）', '小计（元）', '已收货', '计划到货'];

/**
 * 收/开票状态也是 Odoo 的枚举码（`receiptStatus: false | 'pending' | 'partial' | 'full'`、
 * `invoiceStatus: 'no' | 'to invoice' | 'invoiced'`）。**原样塞进 Excel 就是 "no"**，
 * 采购看不懂，所以逐一映射；「没有这一项」时**整行不出**，不留空壳。
 */
const RECEIPT_LABEL: Record<string, string> = {
  pending: '未收货',
  partial: '部分收货',
  full: '已收齐',
};
const INVOICE_LABEL: Record<string, string> = {
  no: '', // 还没到开票阶段 —— 不显示，避免一列"no"
  'to invoice': '待开票',
  invoiced: '已开票',
};

/** 把 Odoo 的枚举码翻成人话；翻不出来就返回空串（调用方据此决定不显示）。 */
function label(map: Record<string, string>, raw: unknown): string {
  if (raw === false || raw === null || raw === undefined) return '';
  const key = String(raw);
  return map[key] ?? key;
}

function ymd(v: string | null | undefined): string {
  if (!v) return '';
  const s = String(v);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

/**
 * 从实时详情生成一张表。
 * 表头上方是单据抬头（标签 + 值），下方空一行接明细表。
 */
export function rfqSheetFromDetail(d: PurchaseDetail, sheetLabel: string): XlsxSheet {
  const head: CellValue[][] = [
    ['询价单号', d.name],
    ['供应商', d.vendor ?? ''],
    ['状态', STATE_LABEL[d.state] ?? d.state],
    ['下单日期', ymd(d.dateOrder)],
    ['计划到货', ymd(d.datePlanned)],
    ['未税金额（元）', Number(d.amountUntaxed || 0)],
    ['含税金额（元）', Number(d.amountTotal || 0)],
  ];
  const receipt = label(RECEIPT_LABEL, d.receiptStatus);
  const invoice = label(INVOICE_LABEL, d.invoiceStatus);
  if (receipt) head.push(['收货状态', receipt]);
  if (invoice) head.push(['开票状态', invoice]);
  head.push(['导出时间', new Date().toLocaleString('zh-CN')]);
  if (sheetLabel) head.push(['工作表', sheetLabel]);

  const lines: CellValue[][] = (d.lines || []).map((l, i) => [
    i + 1,
    l.product,
    Number(l.qty ?? 0),
    l.uom ?? '',
    Number(l.price ?? 0),
    Number(l.subtotal ?? 0),
    Number(l.received ?? 0),
    ymd(l.datePlanned),
  ]);

  // head 之后隔一个空行，再接明细表头（Excel 行号 1-based）
  const headerAt = head.length + 2;
  const rows: CellValue[][] = [...head, [], LINE_HEADER, ...lines];

  return {
    name: d.name || '询价单',
    rows,
    // Excel 行号是 1-based
    boldRows: [1, headerAt],
    widths: [16, 34, 10, 8, 12, 12, 10, 12],
  };
}

/**
 * 兜底：拿不到明细（单据被删 / 老消息里把多张单糊成一个名字 / 接口不可用）时，
 * 至少把卡片上有的东西导出，并在第一行**明确说明这不是完整单据**。
 */
export function rfqSheetFromCard(
  cardName: string,
  cardRows: [string, string][],
  reason: string,
): XlsxSheet {
  const rows: CellValue[][] = [
    ['注意', `未能取到单据明细：${reason}`],
    ['导出内容', '以下仅为对话卡片的摘要字段，不是完整单据，请勿据此对账'],
    [],
    ['字段', '值'],
    ...cardRows.map(([k, v]) => [k, v] as CellValue[]),
    [],
    ['单号（卡片显示）', cardName],
    ['导出时间', new Date().toLocaleString('zh-CN')],
  ];
  return {
    name: cardName || '询价单',
    rows,
    boldRows: [1, 4],
    widths: [18, 52],
  } as XlsxSheet;
}

/** 文件名：去掉 Windows 不允许的字符，避免下载后被系统改名/丢扩展名。 */
export function rfqFileName(cardName: string): string {
  const safe = cardName.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const stamp = new Date().toISOString().slice(0, 10);
  return `询价单_${safe || 'export'}_${stamp}.xlsx`;
}
