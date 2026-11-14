// ============================================================================
// 【单源多拷贝 · 唯一权威源】sanshi/shared/doc-fragments.ts
//   文档裁剪规则包：客户端 pipeline 与服务端 doc-pipeline 共用的纯算法。
//   ⚠️ 本文件由 scripts/check-stream-event-sync.sh 范式同步到：
//     - sanshi/src/services/edge/doc-fragments.rules.ts
//     - desktop-client/src/edge/pipeline/fragments-core.ts
//   ⚠️ 不要直接修改拷贝位——改这里，然后跑 make sync-types（或直接执行同步段）。
//
//   纯函数约定：零依赖（不 import node:/electron/浏览器 API），
//   服务端 Node 22 与 Electron 主进程 Node 24 双环境可用。
// ============================================================================

/** 粗估 token：中英混合工程近似（中文 1 字≈1、英文 ≈3.2 字符/词） */
export function estimateTokens(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  const rest = text.length - cjk;
  return Math.ceil(cjk + rest / 3.2);
}

export const DEFAULT_TOKEN_BUDGET = 4096;

/** 停用词（指令关键词提取过滤） */
export const FRAGMENT_STOPWORDS: ReadonlySet<string> = new Set([
  '的', '了', '和', '是', '在', '我', '有', '与', '及', '把', '为', '中', '或',
  'a', 'an', 'the', 'of', 'to', 'for', 'and', 'with', 'in', 'on',
]);

/** 指令关键词提取（中文 2 字滑窗 + 英文/数字词；去停用词；上限 32 个） */
export function extractInstructionKeywords(instruction: string): string[] {
  const words: string[] = [];
  for (const w of (instruction.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])) {
    if (!FRAGMENT_STOPWORDS.has(w)) words.push(w);
  }
  const cjkRuns = instruction.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i + 2 <= run.length; i += 1) words.push(run.slice(i, i + 2));
    if (run.length === 2) words.push(run);
  }
  return [...new Set(words)].slice(0, 32);
}

/** 把长文本切成 ~chunkSize 字符的段落块（按换行优先切；同块内不超上限） */
export function chunkText(text: string, chunkSize = 800): string[] {
  const chunks: string[] = [];
  const lines = text.split('\n');
  let current = '';
  for (const line of lines) {
    if (current.length + line.length + 1 > chunkSize && current) {
      chunks.push(current.trim());
      current = '';
    }
    current += current ? `\n${line}` : line;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((c) => c.length > 0);
}

/** 候选片段（打分后按 score 降序、同分保持原文顺序） */
export interface FragmentCandidate {
  text: string;
  score: number;
  source: string;
}

/** 打分：关键词命中次数加权（单段命中封顶 4 次防单段独大） */
export function scoreSegment(segment: string, keywords: string[]): number {
  if (keywords.length === 0) return 1; // 无指令 → 全部等权
  const lower = segment.toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    const hit = lower.split(kw).length - 1;
    if (hit > 0) score += Math.min(hit, 4) * 2;
  }
  return score + 1; // 基础分 1 保底
}

/** 按 token 配额截断文本（保守估算；宁可少切不多切） */
export function sliceByTokens(text: string, tokenBudget: number): string {
  const cjkChars = text.match(/[\u4e00-\u9fa5]/g)?.length ?? 0;
  const charQuota = Math.floor(tokenBudget * (cjkChars > text.length / 2 ? 1 : 3.2));
  return charQuota >= 32 ? text.slice(0, charQuota) : '';
}

/** 产出的片段对象（客户端与服务端同构——prompt 组装的唯一合法入参形态） */
export interface BuiltFragmentView {
  index: number;
  preview: string;
  estTokens: number;
}

export interface BuildFragmentsCoreResult {
  fragments: BuiltFragmentView[];
  /** 裁剪后的完整片段文本（调用方落库/确认时使用） */
  contents: string[];
  totalTokens: number;
}

/**
 * 裁剪核心算法（同源同规则）：
 *   指令打分选段 → token 预算贪心装填（超预算截断）→ 输出同构片段。
 * 脱敏不在此层（客户端走 alias_map 本地替换、服务端无本地映射——D1 云端管道
 * 的脱敏由组织 masking 开关决定是否在调用侧做正则兜底，见 doc-pipeline.ts）。
 */
export function buildFragmentsCore(
  sourceText: string,
  instruction: string,
  budgetTokens: number = DEFAULT_TOKEN_BUDGET,
  options?: { chunkSize?: number },
): BuildFragmentsCoreResult {
  const budget = Math.max(256, Math.min(32768, Math.floor(budgetTokens) || DEFAULT_TOKEN_BUDGET));
  const keywords = extractInstructionKeywords(instruction);
  const chunks = chunkText(sourceText, options?.chunkSize ?? 800);

  const candidates: FragmentCandidate[] = chunks
    .map((text, i) => ({ text, score: scoreSegment(text, keywords), source: `chunk-${i}` }))
    .sort((a, b) => b.score - a.score || a.source.localeCompare(b.source, undefined, { numeric: true }));

  const contents: string[] = [];
  const fragments: BuiltFragmentView[] = [];
  let usedTokens = 0;
  for (const candidate of candidates) {
    const remain = budget - usedTokens;
    if (remain < 64) break;
    let piece: string;
    if (estimateTokens(candidate.text) > remain) {
      const cut = sliceByTokens(candidate.text, remain);
      if (!cut) break;
      piece = cut;
      const est = estimateTokens(piece);
      if (est > remain) {
        piece = piece.slice(0, Math.max(32, Math.floor(piece.length * (remain / est))));
      }
    } else {
      piece = candidate.text;
    }
    const est = estimateTokens(piece);
    contents.push(piece);
    fragments.push({ index: fragments.length, preview: piece.slice(0, 200), estTokens: est });
    usedTokens += est;
    if (usedTokens >= budget) break;
  }

  return { fragments, contents, totalTokens: usedTokens };
}

/** Excel 标准字段 → 中文标签（两端同构的行文本化） */
export const EXCEL_FIELD_LABELS: Readonly<Record<string, string>> = {
  customer_name: '客户', contact_name: '联系人', email: '邮箱', phone: '电话',
  company: '公司', region: '地区', stage: '阶段', requirements: '需求',
};

/** Excel 行块 → 紧凑键值文本（两端一致，保证打分同源） */
export function excelRowsToText(rows: Array<Record<string, string>>): string {
  return rows
    .map((row) => {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (typeof v === 'string' && v) parts.push(`${EXCEL_FIELD_LABELS[k] ?? k}：${v}`);
      }
      return parts.join('；');
    })
    .filter((line) => line.length > 0)
    .join('\n');
}

// ── 报关单关键词（PDF 抽取质量评估与 UI 展示；两端共享词表） ──────────────────

export const CUSTOMS_KEYWORDS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '收货人', pattern: /收货人|consignee/i },
  { label: '发货人', pattern: /发货人|发运人|shipper|sender/i },
  { label: 'HS编码', pattern: /HS\s*编码|商品编码|hs\s*code/i },
  { label: '品名', pattern: /品名|商品名称|货名|description\s*of\s*goods/i },
  { label: '数量', pattern: /数量|qty|quantity/i },
  { label: '原产国', pattern: /原产国|原产地|country\s*of\s*origin/i },
  { label: '申报金额', pattern: /申报.{0,4}(金额|价|总值)|declared\s*value|total\s*(amount|value)/i },
  { label: '提单号', pattern: /提单号|运单号|B\/L\s*(no|number)|bill\s*of\s*lading/i },
];

/** 命中的关键字段标签（PDF 质量评估） */
export function hitCustomsFields(text: string): string[] {
  return CUSTOMS_KEYWORDS.filter((k) => k.pattern.test(text)).map((k) => k.label);
}

// ── 表头列映射（Excel 客户表；两端共享词表与优先级） ──────────────────────────

export type MappedField =
  | 'customer_name' | 'contact_name' | 'email' | 'phone'
  | 'company' | 'region' | 'stage' | 'requirements';

export const HEADER_PATTERNS: ReadonlyArray<{ field: MappedField; patterns: RegExp[] }> = [
  { field: 'customer_name', patterns: [/^(客户|客户名称|客户名|公司名称|买家|buyer|customer( ?name)?)$/i] },
  { field: 'contact_name', patterns: [/^(联系人|联系人姓名|姓名|contact)$/i] },
  { field: 'email', patterns: [/^(邮箱|电子邮件|e-?mail)$/i] },
  { field: 'phone', patterns: [/^(电话|手机|手机号|联系方式|whatsapp|phone|mobile|tel)$/i] },
  { field: 'company', patterns: [/^(公司|公司名|企业|单位|company)$/i] },
  { field: 'region', patterns: [/^(地区|国家|区域|城市|region|country)$/i] },
  { field: 'stage', patterns: [/^(阶段|客户阶段|stage)$/i] },
  { field: 'requirements', patterns: [/^(需求|需求描述|备注|要求|requirements?|note|remark)$/i] },
];

/** 单个表头单元格 → 标准字段（未命中 null） */
export function mapHeaderCell(raw: unknown): MappedField | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  for (const { field, patterns } of HEADER_PATTERNS) {
    for (const re of patterns) {
      if (re.test(text)) return field;
    }
  }
  return null;
}
