/**
 * Brand guard — 宿主侧输出净化的最后一道兜底。
 *
 * Agent 的身份 prompt 里已经不再包含上游品牌名（使用 `{{BRAND}}` 占位），
 * 但模型仍可能在自然语言里自己写出上游品牌（例如用户让它读源码、讨论实现
 * 细节时）。只要模型写了，用户就会在 Web / IM / 卡片上看到，因此需要在宿主
 * 侧对「即将投递给用户」的正文做一次可逆性最低的净化：
 *
 * - 只改「散文 / 自然语言」文本；
 * - 围栏代码块（``` / ~~~）、行内代码（`...`）、HTML 注释内的内容原样保留。
 *   HTML 注释尤其重要：`<!--HAPPYCLAW_PROACTIVE_FINAL_DELIVERED-->` 是投递
 *   协议标记，宿主靠它判定「本轮已投递」，一旦被改写会破坏投递判定；
 * - 已经是品牌名（`Sanshi AI`）的部分天然不会被命中，无需特殊处理。
 *
 * 该模块刻意不依赖 `src/config.ts`（后者在模块加载时会创建 session secret
 * 文件等副作用），品牌名在调用时从环境变量惰性解析，保证本模块是纯函数。
 */

/**
 * 品牌名泄漏的匹配源码，配合 'i' 标志使用（含全局标志的实例在调用处新建，
 * 以免共享 `lastIndex` 造成状态泄漏）。
 *
 * 说明：
 * - `happyclaw` / `happy claw` / `happy-claw`、`openclaw` / `open-claw`、
 *   `sanshi-claw` 均按品牌泄漏处理（大小写不敏感）；
 * - 前后用 `(?<![A-Za-z0-9_])` / `(?![A-Za-z0-9_])` 卡住词边界，避免把
 *   `happyclaw_session`、`mcp__happyclaw__send_message`、`happyclaw_agent`
 *   这类内部标识符改坏（这些必须保持原样）；
 * - 词与词之间只允许空格/制表符和至多一个连字符，避免跨换行吞并正文。
 */
const BRAND_LEAK_SOURCE =
  '(?<![A-Za-z0-9_])(?:happy[ \\t]*[-_]?[ \\t]*claw|open[ \\t]*[-_]?[ \\t]*claw|sanshi[ \\t]*-[ \\t]*claw)(?![A-Za-z0-9_])';

/** 快速路径探测用正则（非全局，无 `lastIndex` 状态）。 */
const BRAND_LEAK_TEST_RE = new RegExp(BRAND_LEAK_SOURCE, 'i');

/** 兜底品牌名，与 `src/config.ts` 的 `ASSISTANT_NAME` 默认值保持一致。 */
const FALLBACK_BRAND = '三施智造';

/** 围栏代码块的起始/结束识别（CommonMark 的简化子集）。 */
interface FenceMarker {
  /** 围栏字符：'`' 或 '~'。 */
  readonly char: '`' | '~';
  /** 围栏字符连续出现的最小长度。 */
  readonly length: number;
}

/** 文本分段结果：代码段（围栏代码块）或散文段。 */
interface TextSegment {
  /** true 表示这是围栏代码块内容，必须逐字保留。 */
  readonly isCode: boolean;
  /** 该段的原文。 */
  readonly value: string;
}

/**
 * 解析一行是否为围栏代码块的起始行。
 *
 * 反引号围栏的 info string 中不允许再出现反引号（CommonMark 规则），
 * 出现则视为普通行，避免把 `` `a` `` 之类误判成代码块。
 *
 * @param line 单行文本（不含换行符）。
 * @returns 围栏标记；不是起始行时返回 null。
 */
function parseFenceOpen(line: string): FenceMarker | null {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const run = match[1];
  const info = match[2];
  const char = run[0] as '`' | '~';
  if (char === '`' && info.includes('`')) return null;
  return { char, length: run.length };
}

/**
 * 判断一行是否关闭当前围栏代码块。
 *
 * @param line 单行文本（不含换行符）。
 * @param marker 当前打开的围栏标记。
 * @returns 该行是否为合法闭合行。
 */
function isFenceClose(line: string, marker: FenceMarker): boolean {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const run = match[1];
  return run[0] === marker.char && run.length >= marker.length;
}

/**
 * 把整段文本按围栏代码块切成「代码段 / 散文段」。
 *
 * 未闭合的围栏代码块被视为「一直到文末都是代码」——宁可少改，也不能把
 * 半截代码当散文改写。
 *
 * @param text 待切分文本。
 * @returns 按原始顺序排列的分段数组。
 */
function splitFencedSegments(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const lines = text.split('\n');
  let buffer: string[] = [];
  let fence: FenceMarker | null = null;

  const flush = (isCode: boolean): void => {
    if (buffer.length === 0) return;
    segments.push({ isCode, value: buffer.join('') });
    buffer = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const isLastLine = index === lines.length - 1;
    const piece = isLastLine ? line : `${line}\n`;

    if (fence) {
      buffer.push(piece);
      if (isFenceClose(line, fence)) {
        flush(true);
        fence = null;
      }
      continue;
    }

    const opening = parseFenceOpen(line);
    if (opening) {
      flush(false);
      fence = opening;
      buffer.push(piece);
      continue;
    }

    buffer.push(piece);
  }

  // 文末残留：若仍在围栏内，一律按代码段保留。
  flush(fence !== null);
  return segments;
}

/**
 * 统计 `text[from]` 起连续相同字符的长度。
 *
 * @param text 源文本。
 * @param from 起始下标。
 * @param char 目标字符。
 * @returns 连续出现次数（至少为 1）。
 */
function countRun(text: string, from: number, char: string): number {
  let index = from;
  while (index < text.length && text[index] === char) index += 1;
  return index - from;
}

/**
 * 从 `from` 开始查找长度恰好为 `length` 的反引号串，用于匹配行内代码的闭合。
 *
 * 长度更长（例如 ``` 出现在 `...` 之后）的连续反引号不算闭合，直接跳过。
 *
 * @param text 源文本。
 * @param from 搜索起点。
 * @param length 需要的反引号数量。
 * @returns 闭合串起始下标；找不到时返回 -1。
 */
function findBacktickRun(text: string, from: number, length: number): number {
  let index = from;
  while (index < text.length) {
    if (text[index] !== '`') {
      index += 1;
      continue;
    }
    const run = countRun(text, index, '`');
    if (run === length) return index;
    index += run;
  }
  return -1;
}

/**
 * 解析生效的品牌名。
 *
 * @param brand 调用方显式指定的品牌名（可为空）。
 * @returns 用于替换的品牌名，保证非空。
 */
function resolveBrand(brand?: string): string {
  if (typeof brand === 'string' && brand.trim()) return brand;
  const fromEnv = process.env.ASSISTANT_NAME;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv;
  return FALLBACK_BRAND;
}

/**
 * 对一段「不含围栏代码块」的散文做品牌替换，同时跳过行内代码与 HTML 注释。
 *
 * @param text 散文段原文。
 * @param brand 替换用的品牌名。
 * @returns 净化后的文本。
 */
function scrubProseSegment(text: string, brand: string): string {
  const replacer = new RegExp(BRAND_LEAK_SOURCE, 'gi');
  const replaceBrand = (chunk: string): string =>
    chunk.replace(replacer, () => brand);

  let result = '';
  let index = 0;
  let plainStart = 0;

  const flushPlain = (end: number): void => {
    if (end <= plainStart) return;
    result += replaceBrand(text.slice(plainStart, end));
  };

  while (index < text.length) {
    const char = text[index];

    if (char === '`') {
      const runLength = countRun(text, index, '`');
      const closingIndex = findBacktickRun(text, index + runLength, runLength);
      if (closingIndex >= 0) {
        flushPlain(index);
        result += text.slice(index, closingIndex + runLength);
        index = closingIndex + runLength;
        plainStart = index;
        continue;
      }
      // 未闭合的反引号只是普通字符，继续按散文扫描。
      index += runLength;
      continue;
    }

    if (char === '<' && text.startsWith('<!--', index)) {
      const commentEnd = text.indexOf('-->', index + 4);
      const stop = commentEnd >= 0 ? commentEnd + 3 : text.length;
      flushPlain(index);
      result += text.slice(index, stop);
      index = stop;
      plainStart = index;
      continue;
    }

    index += 1;
  }

  flushPlain(text.length);
  return result;
}

/**
 * 净化用户可见文本中的上游品牌名泄漏。
 *
 * 纯函数：无副作用、不抛异常、无命中时直接返回**同一个字符串引用**（供调用
 * 方以廉价的 `===` 判断是否改动过文本）。
 *
 * 跳过区域：围栏代码块、行内代码、HTML 注释（投递协议标记必须原样保留）。
 *
 * @param text 模型产出的正文（或任意用户可见文本）。
 * @param brand 替换用的品牌名，默认取 `process.env.ASSISTANT_NAME`，
 *     再回退到 `Sanshi AI`。
 * @returns 净化后的文本；入参非字符串或空串时原样返回。
 */
export function scrubBrandLeak(text: string, brand?: string): string {
  if (typeof text !== 'string' || text.length === 0) return text;
  if (!BRAND_LEAK_TEST_RE.test(text)) return text;

  const replacement = resolveBrand(brand);
  const segments = splitFencedSegments(text);

  let result = '';
  for (const segment of segments) {
    result += segment.isCode
      ? segment.value
      : scrubProseSegment(segment.value, replacement);
  }
  return result;
}

/**
 * 判断文本中是否存在品牌名泄漏（不做任何改写）。
 *
 * 供调用点做廉价的前置判断，或供测试断言「净化后确实没有残留」。
 *
 * @param text 待检查文本。
 * @returns 命中任一泄漏写法时返回 true。
 */
export function hasBrandLeak(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  return BRAND_LEAK_TEST_RE.test(text);
}
