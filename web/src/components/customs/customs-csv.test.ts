/**
 * T41 失败行 CSV 导出的纯函数测试。
 *
 * 钉住客户真实用法：这份 CSV 是拿去找数据服务商换数据的，
 * 所以列顺序、排序、BOM、行号缺省值、公式注入防护都不能漂。
 */

import { describe, expect, test } from 'vitest';
import {
  FAILURE_CSV_HEADER,
  buildFailureCsv,
  escapeCsvCell,
  failureCsvFileName,
  sortFailureRows,
  summarizeKeyFields,
} from './customs-csv';
import type { FailureCsvRow } from './customs-csv';

const row = (over: Partial<FailureCsvRow> = {}): FailureCsvRow => ({
  folderName: '德国客户数据',
  relPath: '2026-03/orders.xlsx',
  rowNo: 12,
  reason: '交易日期无法识别',
  buyerName: 'Mueller GmbH',
  tradeDate: '2026/13/45',
  amount: '1,200',
  ...over,
});

describe('列顺序与表头', () => {
  test('表头固定为 文件夹名/文件相对路径/行号/失败原因/关键字段摘要', () => {
    expect([...FAILURE_CSV_HEADER]).toEqual([
      '文件夹名',
      '文件相对路径',
      '行号',
      '失败原因',
      '关键字段摘要',
    ]);
    const csv = buildFailureCsv([row()]);
    const firstLine = csv.replace(/^\uFEFF/, '').split('\r\n')[0];
    expect(firstLine).toBe('文件夹名,文件相对路径,行号,失败原因,关键字段摘要');
  });

  test('UTF-8 带 BOM（Excel 双击不乱码），CRLF 换行', () => {
    const csv = buildFailureCsv([row()]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('\r\n');
    expect(csv.trimEnd().split('\r\n').length).toBe(2);
  });

  test('一行数据 = 一行 CSV，逐失败行不汇总', () => {
    const csv = buildFailureCsv([
      row({ rowNo: 12 }),
      row({ rowNo: 13, reason: '金额不是数字' }),
      row({ rowNo: 13, relPath: '2026-04/orders.csv', reason: '买家名为空' }),
    ]);
    const lines = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines.length).toBe(4); // 表头 + 3 行
    expect(lines[1]).toContain(',12,');
    expect(lines[2]).toContain(',13,');
    expect(lines[3]).toContain('2026-04/orders.csv');
  });
});

describe('排序：文件夹 → 文件 → 行号', () => {
  test('跨文件夹按名称、同文件按行号升序', () => {
    const rows = [
      row({ folderName: 'B国数据', relPath: 'a.csv', rowNo: 2 }),
      row({ folderName: 'A国数据', relPath: 'b.csv', rowNo: 9 }),
      row({ folderName: 'A国数据', relPath: 'a.csv', rowNo: 30 }),
      row({ folderName: 'A国数据', relPath: 'a.csv', rowNo: 4 }),
    ];
    const sorted = sortFailureRows(rows);
    expect(sorted.map((r) => `${r.folderName}/${r.relPath}/${r.rowNo}`)).toEqual([
      'A国数据/a.csv/4',
      'A国数据/a.csv/30',
      'A国数据/b.csv/9',
      'B国数据/a.csv/2',
    ]);
  });

  test('不改原数组（返回新数组）', () => {
    const rows = [row({ rowNo: 2 }), row({ rowNo: 1 })];
    const sorted = sortFailureRows(rows);
    expect(rows[0].rowNo).toBe(2);
    expect(sorted[0].rowNo).toBe(1);
  });
});

describe('单元格转义', () => {
  test('逗号/引号/换行加引号并翻倍引号', () => {
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('他说"好"')).toBe('"他说""好"""');
    expect(escapeCsvCell('第一行\n第二行')).toBe('"第一行\n第二行"');
  });

  test('= + - @ 开头前置单引号（防 Excel 公式注入）', () => {
    expect(escapeCsvCell('=1+1')).toBe("'=1+1");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('-5')).toBe("'-5");
  });

  test('null / undefined 落成空单元格（不写「null」）', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
  });
});

describe('关键字段摘要', () => {
  test('优先用桌面端存好的 excerpt（行级明细的真实数据形态）', () => {
    const csv = buildFailureCsv([
      row({
        excerpt: '买家=Vaillant GmbH | 日期=2026-02-08 | 金额=9800 | HS=730719',
        buyerName: 'ignored',
      }),
    ]);
    const dataLine = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n')[1];
    // 摘要里没有逗号 → 不加引号（列之间靠逗号分隔，摘要原样落地）
    expect(dataLine).toContain('买家=Vaillant GmbH | 日期=2026-02-08 | 金额=9800 | HS=730719');
    expect(dataLine).not.toContain('ignored');
  });

  test('买家/日期/金额能取到几个写几个，取不到留空', () => {
    expect(summarizeKeyFields({ buyerName: 'A', tradeDate: '2026-01-02', amount: '100' })).toBe(
      '买家:A · 日期:2026-01-02 · 金额:100',
    );
    expect(summarizeKeyFields({ buyerName: 'A', tradeDate: null, amount: null })).toBe('买家:A');
    expect(summarizeKeyFields({ buyerName: '  ', tradeDate: '', amount: undefined })).toBe('');
  });

  test('含逗号的金额被正确转义进摘要列', () => {
    const csv = buildFailureCsv([row({ amount: '1,200' })]);
    const dataLine = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n')[1];
    expect(dataLine).toContain('"买家:Mueller GmbH · 日期:2026/13/45 · 金额:1,200"');
  });
});

describe('文件名', () => {
  test('海关数据失败行-<YYYYMMDD>-<HHmm>.csv', () => {
    expect(failureCsvFileName(new Date(2026, 2, 9, 7, 5))).toBe('海关数据失败行-20260309-0705.csv');
    expect(failureCsvFileName(new Date(2026, 11, 31, 23, 59))).toBe('海关数据失败行-20261231-2359.csv');
  });
});
