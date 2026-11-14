/**
 * 讨论材料（附件）的文件层：类型白名单、落盘、文本抽取、注入前的读回。
 *
 * 为什么只有「图片 + 文本类」两类，没有 PDF/Word/Excel：
 * 专家成员走的是 sdkQuery（text-only、无工具、无 skill），它既没有文件解析库，
 * 也不能读盘。所以材料只有两条进得去的路——
 *   1) 图片：以多模态 content block 随简报注入，模型直接「看」；
 *   2) 文本类：上传时就在这里抽成纯文本，拼进简报正文。
 * PDF/Office 解析需要引入重量级依赖，当前不装；请用户截图或导出成图片再上传。
 *
 * 落盘文件名一律用随机 id + 扩展名，原始文件名只进数据库供展示——用户传
 * `../../etc/passwd` 也只会变成一个随机文件名。
 */
import fs from 'node:fs';
import path from 'node:path';
import { MAX_FILE_SIZE_MB, dataDirPath } from './config.js';
import { logger } from './logger.js';
import { listAttachmentsByIds } from './bot-group-store.js';
import type { BotGroupAttachment } from './bot-group-types.js';

/**
 * 材料落盘根目录：`data/bot-group-attachments/<stored_name>`（SaaS 下在
 * `data/tenants/<id>/` 内）。
 *
 * 刻意**不按团队分目录**：自动组队会新建一支队，材料要跟着这一场搬过去，按团队
 * 分目录就得连带搬文件、还得处理搬一半失败。文件名本身就是随机 UUID，扁平放没有
 * 碰撞风险，搬材料也就退化成改一行 group_id。
 *
 * 🔴 必须是**函数**而不是常量（N3-10）：模块加载期没有租户上下文，
 * `dataDirPath()` 只会算出 default 租户的路径并被永久冻结 —— SaaS 下所有租户
 * 共用一个附件目录，删除/统计/备份全部串在一起（鉴权只校验 DB 行，
 * 不校验文件归属）。
 */
export function attachmentsRoot(): string {
  return dataDirPath('bot-group-attachments');
}

/**
 * 图片白名单。只收 Claude 多模态能吃的四种——BMP/SVG/ICO 上传了模型也看不懂，
 * 与其让用户在讨论里发现「专家对图没反应」，不如在第 1 步就拒掉并说清原因。
 */
export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/** 文本类白名单：能直接读成 UTF-8 的，都在这里。 */
export const TEXT_MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  log: 'text/plain',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  sql: 'text/plain',
  ini: 'text/plain',
  conf: 'text/plain',
  toml: 'text/x-toml',
  js: 'text/javascript',
  ts: 'text/typescript',
  css: 'text/css',
  py: 'text/x-python',
};

/** 一个文件最大多少字节。每名成员首次发言都要带上图，太大就是烧 token。 */
export const MAX_IMAGE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

/** 单个文本类文件最多抽多少字符进简报（约 2 万字符 ≈ 6k token）。 */
export const MAX_TEXT_CHARS = 20_000;

/** 一个团队的材料架最多存几份。 */
export const MAX_ATTACHMENTS_PER_GROUP = 20;

/** 一场讨论最多挂几份材料：6 名专家 × 10 轮，材料越多越容易把上下文撑爆。 */
export const MAX_ATTACHMENTS_PER_TURN = 6;

export type AttachmentKind = 'image' | 'text';

export interface ClassifiedUpload {
  kind: AttachmentKind;
  ext: string;
  mime: string;
}

/** 小写扩展名（不含点）。没有扩展名时返回空串。 */
function extOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/**
 * 判断这个上传能不能收，不能收时给出**可操作**的拒绝理由。
 * 返回 { ok: false, reason } 而不是 null：路由要把它原样回给用户。
 */
export function classifyUpload(
  fileName: string,
): { ok: true; value: ClassifiedUpload } | { ok: false; reason: string } {
  const ext = extOf(fileName);
  if (!ext) {
    return {
      ok: false,
      reason: `「${fileName}」没有扩展名，无法判断类型。请改名为 .png/.jpg 等常见格式后重试。`,
    };
  }
  const imageMime = IMAGE_MIME_BY_EXT[ext];
  if (imageMime) return { ok: true, value: { kind: 'image', ext, mime: imageMime } };
  const textMime = TEXT_MIME_BY_EXT[ext];
  if (textMime) return { ok: true, value: { kind: 'text', ext, mime: textMime } };

  // 明确点出 PDF/Office 这条最常见的歧义：用户以为「上传就能读」，
  // 但专家是 text-only 的，必须截图或导出成图片。
  const officeish = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
  if (officeish.includes(ext)) {
    return {
      ok: false,
      reason: `暂不支持直接上传 .${ext}（专家读不了二进制文档）。请把关键页截图，或导出成 PNG/JPG 再上传。`,
    };
  }
  return {
    ok: false,
    reason: `暂不支持 .${ext} 格式。图片请用 PNG/JPG/GIF/WebP，文本类请用 TXT/MD/CSV/JSON 等。`,
  };
}

/**
 * 抽取文本类文件正文。内容里的 NUL 字节说明它其实是二进制（用户把 .xlsx 改名成
 * .txt 这类情况），这时宁可拒收也不要往简报里灌乱码。
 */
export function extractTextContent(
  buffer: Buffer,
  fileName: string,
):
  | { ok: true; text: string; truncated: boolean }
  | { ok: false; reason: string } {
  if (buffer.includes(0)) {
    return {
      ok: false,
      reason: `「${fileName}」看起来是二进制文件（内容含 NUL 字节），不是纯文本。请改用图片上传。`,
    };
  }
  const text = buffer.toString('utf8');
  if (text.length <= MAX_TEXT_CHARS) {
    return { ok: true, text, truncated: false };
  }
  return { ok: true, text: text.slice(0, MAX_TEXT_CHARS), truncated: true };
}

/** attachment 落盘的绝对路径。stored_name 是随机 id + 扩展名，不含用户输入。 */
export function attachmentFilePath(att: BotGroupAttachment): string {
  return path.join(attachmentsRoot(), att.stored_name);
}

export function writeAttachmentFile(att: BotGroupAttachment, data: Buffer): void {
  fs.mkdirSync(attachmentsRoot(), { recursive: true });
  fs.writeFileSync(attachmentFilePath(att), data);
}

export function removeAttachmentFile(att: BotGroupAttachment): void {
  try {
    fs.unlinkSync(attachmentFilePath(att));
  } catch (err) {
    // 文件已不在（或从未落盘）不该让删除接口失败：DB 行才是权威记录，
    // 留下一个删不掉的按钮比留下一个孤儿文件更糟。
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(
        { err: (err as Error).message, attachmentId: att.id },
        'removeAttachmentFile failed',
      );
    }
  }
}

export interface AttachmentImage {
  /** base64（不含 data: 前缀） */
  data: string;
  mimeType: string;
}

/** 读回图片给多模态注入用；文件缺失时跳过而不是让整场讨论 failed。 */
export function loadAttachmentImages(
  attachments: BotGroupAttachment[],
): AttachmentImage[] {
  const images: AttachmentImage[] = [];
  for (const att of attachments) {
    if (att.kind !== 'image') continue;
    try {
      const buf = fs.readFileSync(attachmentFilePath(att));
      images.push({ data: buf.toString('base64'), mimeType: att.mime_type });
    } catch (err) {
      logger.warn(
        { err: (err as Error).message, attachmentId: att.id },
        'attachment image missing on disk, skipping',
      );
    }
  }
  return images;
}

/**
 * 把材料折叠成一段可拼进简报的纯文本：文本类给正文（截断时说明），
 * 图片给一句「随附图片见上」的占位说明。
 *
 * 图片的字节走多模态通道，这里只负责让模型知道「有几张图、分别叫什么」——
 * 否则模型看到图却不知道用户是用哪份文件问的。
 */
export function buildAttachmentBrief(
  attachments: BotGroupAttachment[],
): string {
  if (attachments.length === 0) return '';
  const parts: string[] = [];
  const images = attachments.filter((a) => a.kind === 'image');
  const texts = attachments.filter((a) => a.kind === 'text');
  if (images.length > 0) {
    parts.push(
      `随本次任务上传的图片（共 ${images.length} 张，已随本消息附上，请直接查看）：\n${images
        .map((a) => `- ${a.file_name}`)
        .join('\n')}`,
    );
  }
  for (const att of texts) {
    const body = att.text_content ?? '';
    parts.push(
      `随本次任务上传的文件「${att.file_name}」内容如下${
        att.text_truncated ? `（过长，已截取前 ${MAX_TEXT_CHARS} 字）` : ''
      }：\n\`\`\`\n${body}\n\`\`\``,
    );
  }
  return parts.join('\n\n');
}

/**
 * 发起讨论时的材料入参收敛：只认本团队名下真实存在的 id（前端可能传了已删除的、
 * 或别的团队的），并卡住单场数量上限。调用方拿到的一定是可直接落库的可信清单。
 */
export function resolveTurnAttachments(
  groupId: string,
  ids: string[],
): { ok: true; attachments: BotGroupAttachment[] } | { ok: false; reason: string } {
  const attachments = listAttachmentsByIds(groupId, ids);
  if (attachments.length > MAX_ATTACHMENTS_PER_TURN) {
    return {
      ok: false,
      reason: `一场讨论最多带 ${MAX_ATTACHMENTS_PER_TURN} 份材料（当前选了 ${attachments.length} 份），请精简后再发起。`,
    };
  }
  return { ok: true, attachments };
}

/**
 * 给前端看的材料视图：**不含 text_content**。
 * 抽出来的正文可能有 2 万字，列表接口里带上它等于每次刷新都传一遍全文；
 * 界面上只需要知道「多大、截没截断」，正文只在注入模型时用。
 */
export function toAttachmentView(att: BotGroupAttachment): {
  id: string;
  group_id: string;
  file_name: string;
  mime_type: string;
  size: number;
  kind: 'image' | 'text';
  text_chars: number;
  text_truncated: boolean;
  created_at: string;
} {
  return {
    id: att.id,
    group_id: att.group_id,
    file_name: att.file_name,
    mime_type: att.mime_type,
    size: att.size,
    kind: att.kind,
    text_chars: att.kind === 'text' ? (att.text_content?.length ?? 0) : 0,
    text_truncated: att.text_truncated === 1,
    created_at: att.created_at,
  };
}
