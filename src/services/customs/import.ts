// 海关数据导入管线：解析 → 预检(preview) → 入库(commit) → 回滚(rollback)
//
// 设计要点：
// - 上传文件先落盘（data/imports/<uploadId>.<ext>），preview 与 commit 都基于
//   磁盘文件重新解析，**不跨请求缓存 10 万行**，避免长驻内存与脏状态。
// - preview 只统计不写库；commit 在**单个事务**内按 500 行分批插入，
//   依赖 customs_shipments.fingerprint 的 UNIQUE 约束做幂等去重
//   （INSERT OR IGNORE，changes=0 即为重复行）。
// - 字段映射来自 mapping.ts，可被调用方覆盖，最终原样写入批次记录。

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { dataDirPath } from '../../config.js';
import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import {
  type ImportMapping,
  DEFAULT_SOURCE,
  resolveMapping,
  validateMapping,
} from './mapping.js';
import {
  makeFingerprint,
  normalizeCompanyName,
  normalizeCountry,
  normalizeHs,
  parseAmount,
  parseDate,
  parseQuantity,
  rawHsCode,
} from './normalize.js';
import { generateSignals, recomputeBuyerProfiles } from './query.js';

// xlsx 是 CommonJS 包，用 createRequire 保证在 ESM 下拿到同一份实例。
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const XLSX = require('xlsx') as typeof import('xlsx');

/** 导入文件落盘目录：与 sqlite 同级的 data/imports（STORE_DIR = data/db） */
export function importsDir(): string {
  const dir = dataDirPath('db', '..', 'imports');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 允许的导入扩展名。
 * 只收真正的表格文件：`.tsv/.txt` 之类「看起来能读、实际常是说明文档」的
 * 扩展名一律不接受——用户要传就另存为 CSV。
 */
const ALLOWED_EXTENSIONS = new Set(['.csv', '.xlsx', '.xls']);

/**
 * 把上传的 Buffer 落盘，返回 uploadId 与绝对路径。
 * 文件名原样记在 sidecar（<uploadId>.meta.json）里供批次记录使用。
 */
export function saveUpload(
  filename: string,
  data: Buffer,
): { uploadId: string; filePath: string; ext: string } {
  const ext = path.extname(filename).toLowerCase() || '.csv';
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `只支持 Excel（.xlsx/.xls）或 CSV 文件，当前文件类型：${ext || '未知'}`,
    );
  }
  const uploadId = randomUUID();
  const dir = importsDir();
  const filePath = path.join(dir, `${uploadId}${ext}`);
  fs.writeFileSync(filePath, data);
  fs.writeFileSync(
    path.join(dir, `${uploadId}.meta.json`),
    JSON.stringify({ filename, ext, size: data.length, uploadedAt: new Date().toISOString() }),
    'utf8',
  );
  return { uploadId, filePath, ext };
}

/**
 * 丢弃一次上传：删掉落盘文件 + sidecar。
 *
 * 用于「文件已经写进 data/imports，但随后被内容闸门拒绝」的分支——否则
 * 每次用户传错文件都会在磁盘上留一份垃圾，日积月累没人清。
 * 删除失败一律吞掉：清理是尽力而为，不能影响给用户的 400 响应。
 */
export function discardUpload(uploadId: string): void {
  if (!/^[a-f0-9-]{8,}$/i.test(uploadId)) return;
  const dir = importsDir();
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(uploadId)) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      /* 文件被占用/已不存在都忽略 */
    }
  }
}

/** 读取 upload 的 sidecar 元数据（不存在返回空对象） */
export function readUploadMeta(uploadId: string): {
  filename?: string;
  ext?: string;
} {
  if (!/^[a-f0-9-]{8,}$/i.test(uploadId)) return {};
  const metaPath = path.join(importsDir(), `${uploadId}.meta.json`);
  if (!fs.existsSync(metaPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      filename?: string;
      ext?: string;
    };
  } catch {
    return {};
  }
}

/** uploadId → 磁盘路径（同时防目录穿越） */
export function resolveUploadPath(uploadId: string): string | null {
  if (!/^[a-f0-9-]{8,}$/i.test(uploadId)) return null;
  const dir = importsDir();
  const meta = readUploadMeta(uploadId);
  const ext = meta.ext || '';
  if (ext) {
    const candidate = path.join(dir, `${uploadId}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  // 兜底：扫一遍同前缀文件
  const match = fs
    .readdirSync(dir)
    .find((name) => name.startsWith(uploadId) && !name.endsWith('.meta.json'));
  return match ? path.join(dir, match) : null;
}

/**
 * 文本解码：优先 UTF-8（带 BOM 自动剥离），失败回退 GB18030。
 * 供应商导出的中文 CSV 常是 GBK，直接按 UTF-8 解会得到乱码列头。
 */
function decodeText(buffer: Buffer): string {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer);
    } catch {
      return buffer.toString('utf8');
    }
  }
}

interface WorkbookHandle {
  /** sheet 名列表（保持文件内顺序） */
  sheets: string[];
  /** sheet → 行数组（延迟读取，按需调用） */
  readSheet: (sheet: string) => Record<string, unknown>[];
  /** sheet → 列头 */
  columnsOf: (sheet: string) => string[];
}

/** 打开工作簿（CSV 当作单 sheet 的表格处理） */
function openWorkbook(filePath: string): WorkbookHandle {
  const ext = path.extname(filePath).toLowerCase();
  const isDelimited = ext !== '.xlsx' && ext !== '.xls';
  const wb = isDelimited
    ? XLSX.read(decodeText(fs.readFileSync(filePath)), {
        type: 'string',
        raw: true,
      })
    : XLSX.read(fs.readFileSync(filePath), { type: 'buffer', cellDates: false });

  const sheets = wb.SheetNames;
  const cache = new Map<string, Record<string, unknown>[]>();

  const readSheet = (sheet: string): Record<string, unknown>[] => {
    const cached = cache.get(sheet);
    if (cached) return cached;
    const ws = wb.Sheets[sheet];
    if (!ws) return [];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
      defval: '',
      raw: true,
      blankrows: false,
    });
    cache.set(sheet, rows);
    return rows;
  };

  const columnsOf = (sheet: string): string[] => {
    const rows = readSheet(sheet);
    if (rows.length === 0) return [];
    const keys = new Set<string>();
    for (const row of rows.slice(0, 50)) {
      for (const key of Object.keys(row)) {
        if (key && !key.startsWith('__EMPTY')) keys.add(key);
      }
    }
    return [...keys];
  };

  return { sheets, readSheet, columnsOf };
}

/** 解析结果：sheet 列表 + 每个 sheet 的列头与前 20 行 */
export interface WorkbookPreview {
  sheets: string[];
  columns: Record<string, string[]>;
  sample: Record<string, Record<string, unknown>[]>;
  suggestedMapping: ImportMapping;
}

/**
 * 解析工作簿结构（供前端选 sheet / 确认列映射用）。
 *
 * @param filePath 已落盘的导入文件路径
 * @param previewRows 每个 sheet 返回的样例行数（默认 20）
 */
export function parseWorkbook(filePath: string, previewRows = 20): WorkbookPreview {
  const wb = openWorkbook(filePath);
  const columns: Record<string, string[]> = {};
  const sample: Record<string, Record<string, unknown>[]> = {};
  for (const sheet of wb.sheets) {
    const cols = wb.columnsOf(sheet);
    columns[sheet] = cols;
    sample[sheet] = wb.readSheet(sheet).slice(0, previewRows);
  }
  const first = wb.sheets[0];
  return {
    sheets: wb.sheets,
    columns,
    sample,
    suggestedMapping: first ? resolveMapping(columns[first] ?? [], null) : {},
  };
}

/** 归一化后的待入库记录 */
export interface NormalizedShipment {
  recordNo: string;
  direction: 'import' | 'export';
  buyerName: string;
  buyerNameNorm: string;
  buyerCountry: string;
  supplierName: string;
  supplierNameNorm: string;
  hsCodeRaw: string;
  hs6: string;
  productDesc: string;
  quantity: number | null;
  quantityUnit: string;
  amountUsd: number;
  currency: string;
  shipmentDate: string;
  port: string;
  fingerprint: string;
}

/** 跳过原因（写入批次 error_summary） */
export type SkipReason =
  | 'missing_buyer'
  | 'missing_hs'
  | 'missing_amount'
  | 'bad_date'
  | 'missing_supplier';

export interface NormalizeResult {
  ok: true;
  row: NormalizedShipment;
}
export interface NormalizeFailure {
  ok: false;
  reason: SkipReason;
  /** 行内哪些列缺失，便于前端提示 */
  detail: string;
}

function pick(row: Record<string, unknown>, column?: string): unknown {
  if (!column) return undefined;
  return row[column];
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFKC').trim();
}

/** 贸易方向归一化 */
function normalizeDirection(raw: unknown): 'import' | 'export' {
  const value = text(raw).toLowerCase();
  if (!value) return 'import';
  if (/出口|export|发货|shipper|outbound/i.test(value)) return 'export';
  return 'import';
}

/**
 * 单行映射 + 归一化。缺必填字段返回失败原因（该行计入 skipped）。
 */
export function normalizeRow(
  row: Record<string, unknown>,
  mapping: ImportMapping,
): NormalizeResult | NormalizeFailure {
  const buyerName = text(pick(row, mapping.buyer_name));
  const buyerNameNorm = normalizeCompanyName(buyerName);
  if (!buyerNameNorm) {
    return { ok: false, reason: 'missing_buyer', detail: mapping.buyer_name ?? 'buyer_name' };
  }

  const hsCodeRaw = rawHsCode(pick(row, mapping.hs_code));
  const hs6 = normalizeHs(hsCodeRaw);
  if (!hs6) {
    return { ok: false, reason: 'missing_hs', detail: mapping.hs_code ?? 'hs_code' };
  }

  const amount = parseAmount(pick(row, mapping.amount));
  if (!amount || amount.amountUsd <= 0) {
    return { ok: false, reason: 'missing_amount', detail: mapping.amount ?? 'amount' };
  }

  const shipmentDate = parseDate(pick(row, mapping.shipment_date));
  if (!shipmentDate) {
    return {
      ok: false,
      reason: 'bad_date',
      detail: mapping.shipment_date ?? 'shipment_date',
    };
  }

  const supplierName = text(pick(row, mapping.supplier_name));
  const supplierNameNorm = normalizeCompanyName(supplierName);
  const quantityRaw = parseQuantity(pick(row, mapping.quantity));
  const buyerCountry = normalizeCountry(pick(row, mapping.buyer_country));

  return {
    ok: true,
    row: {
      recordNo: text(pick(row, mapping.record_no)),
      direction: normalizeDirection(pick(row, mapping.direction)),
      buyerName,
      buyerNameNorm,
      buyerCountry,
      supplierName,
      supplierNameNorm,
      hsCodeRaw,
      hs6,
      productDesc: text(pick(row, mapping.product_desc)),
      quantity: quantityRaw,
      quantityUnit: text(pick(row, mapping.quantity_unit)),
      amountUsd: amount.amountUsd,
      currency: text(pick(row, mapping.currency)).toUpperCase() || amount.currency,
      shipmentDate,
      port: text(pick(row, mapping.port)),
      fingerprint: makeFingerprint({
        buyerNameNorm,
        country: buyerCountry,
        hs6,
        shipmentDate,
        quantity: quantityRaw,
        supplierNameNorm,
      }),
    },
  };
}

/** 库里已存在的指纹（分块查询，避免 SQL 变量数上限） */
function existingFingerprints(fingerprints: string[]): Set<string> {
  const db = getDb();
  const found = new Set<string>();
  const chunkSize = 500;
  for (let i = 0; i < fingerprints.length; i += chunkSize) {
    const chunk = fingerprints.slice(i, i + chunkSize);
    if (chunk.length === 0) continue;
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT fingerprint FROM customs_shipments WHERE fingerprint IN (${placeholders})`,
      )
      .all(...chunk) as Array<{ fingerprint: string }>;
    for (const row of rows) found.add(row.fingerprint);
  }
  return found;
}

export interface ImportStats {
  totalRows: number;
  /** 可入库行数（不含重复与跳过） */
  parsedRows: number;
  /** 与库内或批内重复的行数 */
  duplicateRows: number;
  /** 缺必填字段/日期非法的行数 */
  skippedRows: number;
  skipReasons: Record<SkipReason, number>;
  amountTotalUsd: number;
  countries: Array<{ key: string; count: number }>;
  hsTop: Array<{ key: string; count: number }>;
  dateRange: { first: string | null; last: string | null };
  sample: NormalizedShipment[];
}

/** 内部：全量扫描并分类（preview 与 commit 共用，保证两处口径一致） */
function scanRows(
  filePath: string,
  sheet: string,
  mapping: ImportMapping,
): { stats: ImportStats; rows: NormalizedShipment[]; duplicatesInBatch: number } {
  const wb = openWorkbook(filePath);
  const targetSheet = sheet && wb.sheets.includes(sheet) ? sheet : wb.sheets[0];
  const rawRows = targetSheet ? wb.readSheet(targetSheet) : [];

  const skipReasons: Record<SkipReason, number> = {
    missing_buyer: 0,
    missing_hs: 0,
    missing_amount: 0,
    bad_date: 0,
    missing_supplier: 0,
  };
  const countryCount = new Map<string, number>();
  const hsCount = new Map<string, number>();
  const seen = new Set<string>();
  const accepted: NormalizedShipment[] = [];
  let duplicateRows = 0;
  let skippedRows = 0;
  let amountTotalUsd = 0;
  let first: string | null = null;
  let last: string | null = null;

  for (const raw of rawRows) {
    const normalized = normalizeRow(raw, mapping);
    if (!normalized.ok) {
      skippedRows += 1;
      skipReasons[normalized.reason] += 1;
      continue;
    }
    const row = normalized.row;
    if (seen.has(row.fingerprint)) {
      duplicateRows += 1;
      continue;
    }
    seen.add(row.fingerprint);
    accepted.push(row);
    amountTotalUsd += row.amountUsd;
    countryCount.set(
      row.buyerCountry || 'UNKNOWN',
      (countryCount.get(row.buyerCountry || 'UNKNOWN') ?? 0) + 1,
    );
    hsCount.set(row.hs6, (hsCount.get(row.hs6) ?? 0) + 1);
    if (!first || row.shipmentDate < first) first = row.shipmentDate;
    if (!last || row.shipmentDate > last) last = row.shipmentDate;
  }

  // 与库内已有指纹比对（幂等导入）
  const dbFingerprints = existingFingerprints(accepted.map((r) => r.fingerprint));
  const fresh: NormalizedShipment[] = [];
  for (const row of accepted) {
    if (dbFingerprints.has(row.fingerprint)) {
      duplicateRows += 1;
      continue;
    }
    fresh.push(row);
  }

  const topN = (map: Map<string, number>, n: number) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([key, count]) => ({ key, count }));

  return {
    stats: {
      totalRows: rawRows.length,
      parsedRows: fresh.length,
      duplicateRows,
      skippedRows,
      skipReasons,
      amountTotalUsd: Math.round(amountTotalUsd * 100) / 100,
      countries: topN(countryCount, 20),
      hsTop: topN(hsCount, 10),
      dateRange: { first, last },
      sample: fresh.slice(0, 5),
    },
    rows: fresh,
    duplicatesInBatch: duplicateRows,
  };
}

/**
 * 预检：统计总行数 / 可入库 / 重复 / 跳过，并给出国家与 HS 分布、金额合计。
 * 不写任何表。
 */
export function previewImport(
  filePath: string,
  sheet: string,
  mapping: ImportMapping,
): ImportStats & { mapping: ImportMapping; sheet: string } {
  const wb = openWorkbook(filePath);
  const columns = wb.columnsOf(sheet && wb.sheets.includes(sheet) ? sheet : wb.sheets[0]);
  const resolved = resolveMapping(columns, mapping);
  const check = validateMapping(columns, resolved);
  if (!check.ok) {
    // 报错用中文字段名，不把内部 key（amount / shipment_date）暴露给用户
    throw new Error(
      `缺少必填列：${check.missingLabels.join('、')}（可用列：${columns.join('、') || '空'}）`,
    );
  }
  const { stats } = scanRows(filePath, sheet, resolved);
  return { ...stats, mapping: resolved, sheet: sheet || wb.sheets[0] || '' };
}

export interface CommitResult extends ImportStats {
  batchId: string;
  status: string;
}

/**
 * 提交导入：单事务按 500 行批量插入，写批次记录，随后重算画像与信号。
 * 幂等：同一文件重复提交时 inserted=0、duplicated=全部。
 */
export function commitImport(options: {
  filePath: string;
  sheet: string;
  mapping: ImportMapping;
  filename: string;
  source?: string;
  createdBy?: string | null;
  batchName?: string | null;
}): CommitResult {
  const db = getDb();
  const source = options.source || DEFAULT_SOURCE;
  const wb = openWorkbook(options.filePath);
  const sheet =
    options.sheet && wb.sheets.includes(options.sheet)
      ? options.sheet
      : wb.sheets[0] ?? '';
  const columns = wb.columnsOf(sheet);
  const mapping = resolveMapping(columns, options.mapping);
  const check = validateMapping(columns, mapping);
  if (!check.ok) {
    throw new Error(`缺少必填列：${check.missingLabels.join('、')}`);
  }

  const { stats, rows } = scanRows(options.filePath, sheet, mapping);
  const batchId = randomUUID();
  const now = new Date().toISOString();
  const asOf = now.slice(0, 10);

  const insert = db.prepare(
    `INSERT OR IGNORE INTO customs_shipments (
       id, record_no, direction, buyer_name, buyer_name_norm, buyer_country,
       supplier_name, supplier_name_norm, hs_code_raw, hs6, product_desc,
       quantity, quantity_unit, amount_usd, currency, shipment_date, port,
       source, source_batch_id, as_of, fingerprint, created_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     )`,
  );

  let inserted = 0;
  const writeBatch = db.transaction(() => {
    const chunkSize = 500;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      for (const row of chunk) {
        const result = insert.run(
          randomUUID(),
          row.recordNo || null,
          row.direction,
          row.buyerName,
          row.buyerNameNorm,
          row.buyerCountry,
          row.supplierName,
          row.supplierNameNorm,
          row.hsCodeRaw,
          row.hs6,
          row.productDesc,
          row.quantity,
          row.quantityUnit,
          row.amountUsd,
          row.currency,
          row.shipmentDate,
          row.port,
          source,
          batchId,
          asOf,
          row.fingerprint,
          now,
        );
        inserted += result.changes;
      }
    }

    db.prepare(
      `INSERT INTO customs_import_batches (
         id, filename, source, sheet, total_rows, inserted, duplicated, skipped,
         status, mapping, error_summary, created_by, created_at, committed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'committed', ?, ?, ?, ?, ?)`,
    ).run(
      batchId,
      options.batchName || options.filename,
      source,
      sheet,
      stats.totalRows,
      inserted,
      stats.duplicateRows + (stats.parsedRows - inserted),
      stats.skippedRows,
      JSON.stringify(mapping),
      JSON.stringify({
        skipReasons: stats.skipReasons,
        countries: stats.countries,
        hsTop: stats.hsTop,
      }),
      options.createdBy ?? null,
      now,
      now,
    );
  });

  writeBatch();

  // 画像与信号在批次落库之后重算：失败不影响已入库的明细（可手动重算）。
  let profiles = 0;
  let signals = 0;
  try {
    profiles = recomputeBuyerProfiles();
    signals = generateSignals().total;
  } catch (error) {
    logger.error(
      { err: error, batchId },
      'customs import: recompute profiles/signals failed',
    );
  }
  logger.info(
    { batchId, inserted, duplicated: stats.duplicateRows, skipped: stats.skippedRows, profiles, signals },
    'customs import committed',
  );

  return {
    ...stats,
    parsedRows: inserted,
    duplicateRows: stats.duplicateRows + (stats.parsedRows - inserted),
    batchId,
    status: 'committed',
  };
}

/** 回滚批次：删除该批次的明细并重算画像/信号 */
export function rollbackBatch(batchId: string): {
  deleted: number;
  status: string;
  profiles: number;
  signals: number;
} {
  const db = getDb();
  const batch = db
    .prepare('SELECT id, status FROM customs_import_batches WHERE id = ?')
    .get(batchId) as { id: string; status: string } | undefined;
  if (!batch) throw new Error('批次不存在');
  if (batch.status === 'rolled_back') {
    return { deleted: 0, status: 'rolled_back', profiles: 0, signals: 0 };
  }

  const deleted = db.transaction(() => {
    const result = db
      .prepare('DELETE FROM customs_shipments WHERE source_batch_id = ?')
      .run(batchId);
    db.prepare(
      `UPDATE customs_import_batches
         SET status = 'rolled_back'
       WHERE id = ?`,
    ).run(batchId);
    return result.changes;
  })();

  const profiles = recomputeBuyerProfiles();
  const signals = generateSignals().total;
  return { deleted, status: 'rolled_back', profiles, signals };
}

/** 批次列表（新库在前） */
export function listBatches(limit = 50): Array<Record<string, unknown>> {
  const rows = getDb()
    .prepare(
      `SELECT id, filename, source, sheet, total_rows, inserted, duplicated,
              skipped, status, created_by, created_at, committed_at
         FROM customs_import_batches
        ORDER BY created_at DESC
        LIMIT ?`,
    )
    .all(limit) as Array<Record<string, unknown>>;
  return rows;
}
