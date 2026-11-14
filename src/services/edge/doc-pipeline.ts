/**
 * 服务端文档管道（D1：网页/手机端上传文档交 AI 的同源裁剪）。
 *
 *   与客户端 pipeline 同源同规则：裁剪/打分/预算/词表全部来自
 *   shared/doc-fragments.ts（单源多拷贝，见 scripts/sync-stream-event.sh）。
 *
 *   流程：上传 buffer → 解析（xlsx / pdfjs-dist legacy）→ 文本
 *        →（组织 masking 开）正则兜底脱敏 → buildFragmentsCore 裁剪
 *        → 返回同构片段（客户端 DocumentAiPreview 同一预览组件复用）
 *   存储：文件本体 ODK seal 加密落 data/edge-docs/<org>/<sha256>.bin；
 *        DB 只存 sha256 + 密文路径（不存明文内容）。
 *
 *   ★ 红线（§8.1 评审点）：组装 AI prompt 的入参只允许本管道返回的
 *     fragments 数组——整文件缓冲在本层终结，绝不向上层透出。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

import {
  buildFragmentsCore,
  excelRowsToText,
  mapHeaderCell,
  hitCustomsFields,
  type BuiltFragmentView,
  type MappedField,
} from './doc-fragments.rules.js';
import { sealOrgData, openOrgData, type EncPayload } from './org-crypto.js';
import { getDb } from '../../db.js';
import { dataDirPath,
} from '../../config.js';

export type DocKind = 'excel_customer' | 'pdf_customs' | 'unsupported';

export interface ParsedDoc {
  kind: DocKind;
  /** 供裁剪的全文（Excel 行块文本 / PDF 页文本）——只在本模块内部流转 */
  sourceText: string;
  sha256: string;
  pages?: number;
  rows?: number;
  sheets?: string[];
  hitFields?: string[];
  columnMap?: Partial<Record<MappedField, number>>;
  error?: string;
}

// ── pdfjs-dist legacy（Node 22 无 DOM；架构师实测三开关） ───────────────────

type PdfjsModule = {
  getDocument: (src: Record<string, unknown>) => { promise: Promise<PdfDocHandle> };
  GlobalWorkerOptions: { workerSrc: string };
};
interface PdfDocHandle {
  numPages: number;
  getPage(n: number): Promise<PdfPageHandle>;
}
interface PdfPageHandle {
  getTextContent(): Promise<{ items: Array<{ str?: string; transform?: number[] }> }>;
  cleanup(): void;
}

let cachedPdfjs: PdfjsModule | null = null;
async function loadPdfjs(): Promise<PdfjsModule> {
  if (cachedPdfjs) return cachedPdfjs;
  const mod = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsModule;
  const workerPath = path.join(path.dirname(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')), 'pdf.worker.mjs');
  mod.GlobalWorkerOptions.workerSrc = (await import('node:url')).pathToFileURL(workerPath).href;
  cachedPdfjs = mod;
  return mod;
}

/** 解析入口（内存 buffer；上传处理直接调用） */
export async function parseDocumentBuffer(
  fileName: string,
  buffer: Buffer,
  options?: { pdfMaxPages?: number },
): Promise<ParsedDoc> {
  if (buffer.length === 0) return { kind: 'unsupported', sourceText: '', sha256: '', error: '文件为空' };
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  if (/\.pdf$/i.test(fileName)) {
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return { kind: 'unsupported', sourceText: '', sha256, error: '这不是有效的 PDF 文件' };
    }
    try {
      const pdfjs = await loadPdfjs();
      const doc = await pdfjs.getDocument({
        data: new Uint8Array(buffer),
        // 架构师实测 Node 22 无 DOM 三开关
        disableAutoFetch: true,
        disableFontFace: true,
        isEvalSupported: false,
      }).promise;
      const pageTexts: string[] = [];
      const limit = Math.min(doc.numPages, options?.pdfMaxPages ?? 50);
      for (let i = 1; i <= limit; i += 1) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const lines: string[] = [];
        let lastY: number | null = null;
        for (const item of content.items) {
          const y = item.transform?.[5] ?? null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) lines.push('\n');
          lines.push(item.str ?? '');
          if (y !== null) lastY = y;
        }
        pageTexts.push(lines.join('').trim());
        page.cleanup();
      }
      const text = pageTexts.join('\n\n');
      const charsPerPage = limit > 0 ? Math.round(text.replace(/\s/g, '').length / limit) : 0;
      if (charsPerPage < 30) {
        return {
          kind: 'unsupported', sourceText: '', sha256,
          error: '该 PDF 看起来是扫描件（几乎没有可选中的文字），暂不支持自动解析',
        };
      }
      return {
        kind: 'pdf_customs', sourceText: text, sha256, pages: doc.numPages,
        hitFields: hitCustomsFields(text),
      };
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      if (/password/i.test(message)) {
        return { kind: 'unsupported', sourceText: '', sha256, error: '该 PDF 已加密（需要口令），暂不支持解析' };
      }
      return { kind: 'unsupported', sourceText: '', sha256, error: `PDF 解析失败：${message.slice(0, 160)}` };
    }
  }

  if (/\.(xlsx|xls)$/i.test(fileName)) {
    try {
      const workbook = XLSX.read(buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) return { kind: 'unsupported', sourceText: '', sha256, error: '工作簿中没有工作表' };
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
        header: 1, blankrows: false, defval: '',
      });
      const probeCols = Math.max(0, ...(matrix.map((r) => (Array.isArray(r) ? r.length : 0))));
      if (matrix.length < 2 || probeCols < 2) {
        return { kind: 'unsupported', sourceText: '', sha256, error: '这不是有效的 Excel 客户表（至少需要一行表头和一行数据、两列以上）' };
      }
      const headerRow = (matrix[0] ?? []).map((c) => String(c ?? '').trim());
      const columnMap: Partial<Record<MappedField, number>> = {};
      headerRow.forEach((cell, index) => {
        const mapped = mapHeaderCell(cell);
        if (mapped && columnMap[mapped] === undefined) columnMap[mapped] = index;
      });
      const rows: Array<Record<string, string>> = [];
      for (const rawRow of matrix.slice(1)) {
        const row: Record<string, string> = {};
        let hasAny = false;
        for (const [field, colIndex] of Object.entries(columnMap) as Array<[MappedField, number]>) {
          const value = String(rawRow?.[colIndex] ?? '').trim();
          if (value) { row[field] = value; hasAny = true; }
        }
        if (hasAny) rows.push(row);
      }
      return {
        kind: 'excel_customer', sourceText: excelRowsToText(rows), sha256,
        rows: rows.length, sheets: [sheetName], columnMap,
      };
    } catch (err) {
      return { kind: 'unsupported', sourceText: '', sha256, error: `Excel 解析失败：${(err as Error).message}` };
    }
  }

  return { kind: 'unsupported', sourceText: '', sha256, error: '暂不支持解析该格式（支持 Excel 客户表与 PDF 报关单）' };
}

// ── 云端加密存储（文件本体 ODK seal；DB 只存指纹与路径） ─────────────────────

export interface StoredDocRef {
  docId: string;
  sha256: string;
  cipherPath: string;
}

// 按需解析：模块加载期无租户上下文，常量会被冻结到固定位置。
function edgeDocsDir(): string {
  return dataDirPath('db', 'edge-docs');
}

/** 文件本体加密落盘 + edge_docs 表登记（幂等：同 sha 直接复用） */
export function storeDocEncrypted(orgId: string, userId: string, parsed: ParsedDoc, buffer: Buffer, fileName: string): StoredDocRef {
  const row = getDb()
    .prepare('SELECT id, cipher_path FROM edge_docs WHERE org_id = ? AND sha256 = ?')
    .get(orgId, parsed.sha256) as { id: string; cipher_path: string } | undefined;
  if (row) return { docId: row.id, sha256: parsed.sha256, cipherPath: row.cipher_path };

  const docId = `doc_${crypto.randomBytes(12).toString('hex')}`;
  const orgDir = path.join(edgeDocsDir(), orgId);
  fs.mkdirSync(orgDir, { recursive: true });
  const cipherPath = path.join(orgDir, `${parsed.sha256}.bin`);
  const payload = sealOrgData(orgId, buffer);
  fs.writeFileSync(cipherPath, JSON.stringify(payload), { encoding: 'utf8' });

  getDb()
    .prepare(
      `INSERT INTO edge_docs (id, org_id, user_id, kind, file_name, size_bytes, sha256, cipher_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(docId, orgId, userId, parsed.kind, fileName.slice(0, 255), buffer.length, parsed.sha256, cipherPath, new Date().toISOString());
  return { docId, sha256: parsed.sha256, cipherPath };
}

/** 读回明文（下载/审计场景；不存在抛中文错误） */
export function readDocEncrypted(orgId: string, sha256: string): Buffer {
  const row = getDb()
    .prepare('SELECT cipher_path FROM edge_docs WHERE org_id = ? AND sha256 = ?')
    .get(orgId, sha256) as { cipher_path: string } | undefined;
  if (!row) throw new Error('文档不存在或已清理');
  const payload = JSON.parse(fs.readFileSync(row.cipher_path, 'utf8')) as EncPayload;
  return openOrgData(orgId, payload);
}

// ── 脱敏兜底（D1 云端管道：组织 masking 开时的服务端正则替换） ───────────────
//   与客户端 alias_map 机制不同：云端无本地编号映射，直接按规则打码显示
//   （进 AI 上下文的内容不携带明文敏感实体即可；不承诺可逆还原）。

const MASK_PATTERNS: ReadonlyArray<{ kind: string; re: RegExp; label: string }> = [
  { kind: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, label: '【邮箱】' },
  { kind: 'phone', re: /(?:\+?\d{1,4}[\s-]?)?(?:1[3-9]\d{9}|\d{2,4}[\s-]?\d{7,8})/g, label: '【电话】' },
];

/** masking 开启时的兜底打码（返回打码文本与命中计数） */
export function maskServerSide(text: string): { text: string; maskedCount: number } {
  let out = text;
  let count = 0;
  for (const { re, label } of MASK_PATTERNS) {
    out = out.replace(re, () => {
      count += 1;
      return label;
    });
  }
  return { text: out, maskedCount: count };
}

// ── 组装入口（路由调用；★ 只返回片段，绝不返回原文全文） ────────────────────

export interface PipelineResult {
  docId: string;
  kind: DocKind;
  fragments: BuiltFragmentView[];
  totalTokens: number;
  masked: boolean;
  pages?: number;
  rows?: number;
  hitFields?: string[];
  error?: string;
}

/** 服务端组织 masking 开关（client_orgs.masking_enabled） */
export function orgMaskingEnabled(orgId: string): boolean {
  const row = getDb().prepare('SELECT masking_enabled FROM client_orgs WHERE id = ?').get(orgId) as { masking_enabled: number } | undefined;
  return row?.masking_enabled === 1;
}

/**
 * 完整管道：解析 → （可选）服务端脱敏 → 同源裁剪 → 片段。
 * contents（片段全文）只在确认接口中按 index 取回（见 confirmServerFragments）。
 */
export async function runDocPipeline(options: {
  orgId: string;
  userId: string;
  fileName: string;
  buffer: Buffer;
  instruction: string;
  budgetTokens?: number;
}): Promise<PipelineResult> {
  const parsed = await parseDocumentBuffer(options.fileName, options.buffer);
  if (parsed.kind === 'unsupported') {
    return { docId: '', kind: 'unsupported', fragments: [], totalTokens: 0, masked: false, error: parsed.error };
  }
  const stored = storeDocEncrypted(options.orgId, options.userId, parsed, options.buffer, options.fileName);

  const masked = orgMaskingEnabled(options.orgId);
  const sourceForFragments = masked ? maskServerSide(parsed.sourceText).text : parsed.sourceText;

  // 同源规则裁剪（shared/doc-fragments.ts）
  const built = buildFragmentsCore(sourceForFragments, options.instruction, options.budgetTokens ?? 4096);

  // 片段文本加密暂存（确认时取回；DB 只存密文）
  const store = getDb();
  store.prepare('DELETE FROM edge_doc_fragments WHERE doc_id = ?').run(stored.docId);
  const insert = store.prepare(
    `INSERT INTO edge_doc_fragments (id, doc_id, fragment_index, content_sealed, est_tokens, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  built.contents.forEach((content, index) => {
    const id = crypto.randomUUID();
    const sealed = JSON.stringify(sealOrgData(options.orgId, content));
    insert.run(id, stored.docId, index, sealed, built.fragments[index].estTokens, now);
  });

  return {
    docId: stored.docId,
    kind: parsed.kind,
    fragments: built.fragments,
    totalTokens: built.totalTokens,
    masked,
    pages: parsed.pages,
    rows: parsed.rows,
    hitFields: parsed.hitFields,
  };
}

/** 确认片段 → 发送载荷（唯一允许进 AI prompt 的文本；按 index 解密取回） */
export function confirmServerFragments(orgId: string, docId: string, indexes: number[]): string {
  if (!Array.isArray(indexes) || indexes.length === 0) throw new Error('未选择任何片段');
  const store = getDb();
  const rows = store
    .prepare('SELECT id, fragment_index FROM edge_doc_fragments WHERE doc_id = ?')
    .all(docId) as Array<{ id: string; fragment_index: number }>;
  const byIndex = new Map(rows.map((r) => [r.fragment_index, r.id]));
  const parts: string[] = [];
  for (const idx of [...new Set(indexes)].sort((a, b) => a - b)) {
    const id = byIndex.get(idx);
    if (!id) throw new Error(`片段 ${idx} 不存在（可能已过期，请重新生成预览）`);
    const row = store.prepare('SELECT content_sealed FROM edge_doc_fragments WHERE id = ?').get(id) as { content_sealed: string };
    parts.push(openOrgData(orgId, JSON.parse(row.content_sealed) as EncPayload).toString('utf8'));
  }
  return parts.join('\n\n');
}
