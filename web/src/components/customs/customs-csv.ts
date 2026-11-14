/**
 * 海关数据「失败行」导出（T41）。
 *
 * 为什么是逐失败行而不是按文件汇总：客户拿这份 CSV 去找数据服务商换/重导数据，
 * 必须是「哪一行错、为什么错」；只给「这个文件有 137 行错」的汇总表没法用。
 *
 * 纯函数在前（可单测），DOM 下载在最后（`downloadCsv`）。
 * Excel 兼容口径：UTF-8 **带 BOM** + CRLF 换行，双击不乱码。
 */

import type { CustomsRowError } from '@/utils/sanshi-edge';

/** 固定列顺序（改动会破坏客户既有模板，勿轻易调整） */
export const FAILURE_CSV_HEADER = [
  '文件夹名',
  '文件相对路径',
  '行号',
  '失败原因',
  '关键字段摘要',
] as const;

/**
 * CSV 的一行：桌面端 `CustomsRowError` 直接可用（`excerpt` 是已拼好的摘要），
 * 也兼容只有结构化字段的调用方（测试/未来别的数据源）。
 */
export type FailureCsvRow = Pick<CustomsRowError, 'folderName' | 'relPath' | 'rowNo' | 'reason'> &
  Partial<Pick<CustomsRowError, 'excerpt'>> & {
    buyerName?: string | null;
    tradeDate?: string | null;
    amount?: string | null;
  };

const BOM = '\uFEFF';
const EOL = '\r\n';

/**
 * 关键字段摘要：优先用桌面端存好的 `excerpt`（`买家=… | 日期=… | 金额=… | HS=…`）；
 * 没有 excerpt 时退回按结构化字段拼（买家 / 日期 / 金额，取不到就跳过）。
 */
export function summarizeKeyFields(row: {
  excerpt?: string | null;
  buyerName?: string | null;
  tradeDate?: string | null;
  amount?: string | null;
}): string {
  const excerpt = (row.excerpt ?? '').trim();
  if (excerpt) return excerpt;
  const parts: string[] = [];
  const buyer = (row.buyerName ?? '').trim();
  const date = (row.tradeDate ?? '').trim();
  const amount = (row.amount ?? '').trim();
  if (buyer) parts.push(`买家:${buyer}`);
  if (date) parts.push(`日期:${date}`);
  if (amount) parts.push(`金额:${amount}`);
  return parts.join(' · ');
}

/**
 * 单元格转义：
 *  - 含逗号/引号/换行 → 整体加双引号，内部双引号翻倍（RFC 4180）
 *  - 以 = + - @ 或制表符开头 → 前置单引号，避免 Excel 当公式执行（CSV 注入）
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  let text = raw;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/**
 * 排序：文件夹名 → 文件相对路径 → 行号（文件级失败 rowNo=null 排在同文件的行级失败之后）。
 * 用中文环境不敏感的码点比较，保证同一输入永远同一顺序（客户能 diff）。
 */
export function sortFailureRows(rows: FailureCsvRow[]): FailureCsvRow[] {
  return [...rows].sort((a, b) => {
    const byFolder = a.folderName.localeCompare(b.folderName, 'zh-Hans-CN');
    if (byFolder !== 0) return byFolder;
    const byPath = a.relPath.localeCompare(b.relPath, 'zh-Hans-CN');
    if (byPath !== 0) return byPath;
    return (a.rowNo ?? Number.MAX_SAFE_INTEGER) - (b.rowNo ?? Number.MAX_SAFE_INTEGER);
  });
}

/** 生成 CSV 文本（含 BOM 与表头；无数据时只有表头，调用方应避免导出空表） */
export function buildFailureCsv(rows: FailureCsvRow[]): string {
  const lines: string[] = [FAILURE_CSV_HEADER.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of sortFailureRows(rows)) {
    lines.push(
      [
        escapeCsvCell(row.folderName),
        escapeCsvCell(row.relPath),
        escapeCsvCell(row.rowNo ?? ''),
        escapeCsvCell(row.reason),
        escapeCsvCell(summarizeKeyFields(row)),
      ].join(','),
    );
  }
  return `${BOM}${lines.join(EOL)}${EOL}`;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 文件名：海关数据失败行-<YYYYMMDD-HHmm>.csv（本地时区） */
export function failureCsvFileName(at: Date = new Date()): string {
  const ymd = `${at.getFullYear()}${pad2(at.getMonth() + 1)}${pad2(at.getDate())}`;
  const hm = `${pad2(at.getHours())}${pad2(at.getMinutes())}`;
  return `海关数据失败行-${ymd}-${hm}.csv`;
}

/** 浏览器下载（Blob + a[download]），不新起后端接口 */
export function downloadCsv(fileName: string, content: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // 立即 revoke 在部分浏览器会让下载失败，延后一拍
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* 已释放：忽略 */
    }
  }, 0);
}
