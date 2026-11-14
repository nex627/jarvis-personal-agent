/**
 * IMAP 收件自动建询盘（T06③ / §4.4 最小闭环）。
 *
 *   - 数据源：mail_accounts 里配置了 imap_host 且 status='active' 的账号；
 *   - 拉取：imapflow 连接 → INBOX UNSEEN（每账号每轮上限 MAIL_INGEST_MAX_PER_ACCOUNT=50）；
 *   - 判定：主题或正文命中价格词（或 ≥2 个产品词）→ 建询盘 trade_inquiries
 *     （customer 按发件人域名匹配 crm_customers；无则建「未识别-发件人名」新客户，
 *     source='email'）；
 *   - 幂等：Message-ID 做 idempotency_key（trade_inquiries 唯一索引兜底）；
 *     缺失时以 sha256(from+subject+date) 合成键；
 *   - 节奏：business-jobs 定时循环驱动（默认 5 分钟；env MAIL_INGEST_INTERVAL_MS）；
 *   - 容错：无 imap 配置静默跳过；连接/登录失败 log warn 不抛（不影响发信队列）。
 *
 *   安全：邮件内容不整封入库——只取主题/发件人/日期/正文纯文本（前 2000 字）；
 *   凭证走 decryptSecret（与发信同一加密体系，明文只在内存瞬间存在）。
 */

import crypto from 'node:crypto';
import { ImapFlow, type MessageAddressObject } from 'imapflow';
import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import { decryptSecret } from './shared.js';

/** 价格/询价意图词（中英）；命中其一即建询盘 */
const INTENT_PATTERNS: RegExp[] = [
  /price/i, /quote/i, /quotation/i, /inquiry/i, /enquiry/i,
  /\bCIF\b/, /\bFOB\b/, /\bEXW\b/, /\bDDP\b/, /\bL\/C\b/,
  /单价/, /报价/, /询价/, /询盘/, /价格/, /怎么卖/,
];
/** 产品词（外贸主力品类；与价格词联合判定：无价格词时需 ≥2 个不同命中） */
const PRODUCT_PATTERNS: RegExp[] = [
  /machin/i, /part/i, /component/i, /steel/i, /alumin/i, /plastic/i, /mold/i,
  /cable/i, /textile/i, /fabric/i, /LED/i, /PCB/i, /bearing/i, /valve/i, /pump/i,
  /机械/, /零件/, /配件/, /钢材/, /铝材/, /塑料/, /模具/, /线材/, /纺织/, /面料/, /轴承/, /阀门/, /泵/,
];

const MAX_PER_ACCOUNT = Math.max(1, Number(process.env.MAIL_INGEST_MAX_PER_ACCOUNT ?? 50) || 50);

export interface IngestResult {
  accountsScanned: number;
  messagesSeen: number;
  inquiriesCreated: number;
  skippedNoIntent: number;
  duplicates: number;
  errors: number;
}

interface AccountRow {
  id: string;
  owner_user_id: string;
  email_address: string;
  display_name: string | null;
  imap_host: string | null;
  imap_port: number | null;
  username: string | null;
  credential_cipher: string | null;
  credential_iv: string | null;
  credential_tag: string | null;
}

/** 主题/正文是否含询价意图（价格词命中即真；否则 ≥2 个不同产品词） */
export function isInquiryIntent(subject: string, textBody: string): boolean {
  const haystack = `${subject}\n${textBody}`;
  if (INTENT_PATTERNS.some((re) => re.test(haystack))) return true;
  const productHits = new Set(PRODUCT_PATTERNS.filter((re) => re.test(haystack)).map((re) => re.source));
  return productHits.size >= 2;
}

/** 发件人域名 → 匹配客户（contact_email 同域 > 客户名含域名主体 > localPart 猜名） */
export function matchCustomerBySender(fromAddress: string): { id: string; name: string } | null {
  const db = getDb();
  const [localPart, domainRaw] = fromAddress.toLowerCase().split('@');
  const domain = domainRaw?.trim();
  if (!domain) return null;

  // ① 联系人邮箱同域（crm_contacts.email → 客户；最强信号）
  const byEmail = db
    .prepare(
      `SELECT c.id, c.name FROM crm_customers c
       JOIN crm_contacts ct ON ct.customer_id = c.id AND ct.deleted_at IS NULL
       WHERE c.deleted_at IS NULL AND LOWER(ct.email) LIKE ?
       ORDER BY c.updated_at DESC LIMIT 1`,
    )
    .get(`%@${domain}`) as { id: string; name: string } | undefined;
  if (byEmail) return byEmail;

  const stem = domain.split('.')[0];
  if (stem && stem.length >= 4) {
    const byName = db
      .prepare(
        `SELECT id, name FROM crm_customers
         WHERE deleted_at IS NULL AND LENGTH(name) > 0 AND LOWER(name) LIKE ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(`%${stem}%`) as { id: string; name: string } | undefined;
    if (byName) return byName;
  }
  if (localPart && localPart.includes('.')) {
    const guess = localPart.replace(/[._-]+/g, ' ');
    const byGuess = db
      .prepare(
        `SELECT id, name FROM crm_customers
         WHERE deleted_at IS NULL AND LOWER(name) LIKE ? LIMIT 1`,
      )
      .get(`%${guess}%`) as { id: string; name: string } | undefined;
    if (byGuess) return byGuess;
  }
  return null;
}

/** 为未识别发件人建新客户（「未识别-发件人名」；后续人工归并/域名再匹配） */
export function createUnidentifiedCustomer(ownerUserId: string, fromAddress: string, fromName: string): string {
  const db = getDb();
  const id = crypto.randomUUID();
  const label = (fromName || fromAddress.split('@')[0] || '未知').slice(0, 40).trim() || '未知';
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO crm_customers (id, owner_user_id, name, source, stage, region, tags, attachments, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, 'email', '线索', '', '[]', '[]', 0, ?, ?)`,
  ).run(id, ownerUserId, `未识别-${label}`, now, now);
  // 发件人作为联系人落 crm_contacts（email 列；下一轮域名匹配即走 ① 路径命中）
  db.prepare(
    `INSERT INTO crm_contacts (id, customer_id, owner_user_id, name, email, is_primary, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(crypto.randomUUID(), id, ownerUserId, label || fromAddress, fromAddress, now, now);
  return id;
}

/** 单元可测核心：一封邮件 → 建询盘决策（不碰 IMAP；测试直接驱动） */
export function ingestOneMessage(options: {
  account: { id: string; owner_user_id: string };
  messageId: string | null;
  fromAddress: string;
  fromName: string;
  subject: string;
  textBody: string;
  receivedAt: string;
}): { created: boolean; reason?: 'no_intent' | 'duplicate'; inquiryNo?: string; customerId?: string } {
  const db = getDb();

  if (!isInquiryIntent(options.subject, options.textBody)) {
    return { created: false, reason: 'no_intent' };
  }

  const idempotencyKey = options.messageId?.trim()
    || `mail:${crypto.createHash('sha256').update(`${options.fromAddress}|${options.subject}|${options.receivedAt}`).digest('hex').slice(0, 32)}`;
  const dup = db
    .prepare('SELECT 1 FROM trade_inquiries WHERE owner_user_id = ? AND idempotency_key = ?')
    .get(options.account.owner_user_id, idempotencyKey);
  if (dup) return { created: false, reason: 'duplicate' };

  const matched = matchCustomerBySender(options.fromAddress);
  const customerId = matched?.id ?? createUnidentifiedCustomer(options.account.owner_user_id, options.fromAddress, options.fromName);

  // inquiry_no：QI-YYYYMM-####（与既有 genNo 语义一致；并发窗口由 INSERT 冲突兜底重试一次）
  const buildNo = (): string => {
    const now = new Date();
    const monthTag = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const seq = (
      db.prepare('SELECT COUNT(*) AS n FROM trade_inquiries WHERE inquiry_no LIKE ?').get(`QI-${monthTag}-%`) as { n: number }
    ).n + 1;
    return `QI-${monthTag}-${String(seq).padStart(4, '0')}`;
  };
  const inquiryId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const title = (options.subject || '（无主题）邮件询盘').slice(0, 120);
  const remark = `来自 ${options.fromAddress}${options.receivedAt ? `（${options.receivedAt.slice(0, 19)}）` : ''}的邮件，正文摘要：${options.textBody.slice(0, 300)}`;
  let inquiryNo = buildNo();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      db.prepare(
        `INSERT INTO trade_inquiries (id, owner_user_id, customer_id, inquiry_no, title, source, channel, status, remark, idempotency_key, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'email', 'mail_ingest', '新建', ?, ?, ?, ?, ?)`,
      ).run(inquiryId, options.account.owner_user_id, customerId, inquiryNo, title, remark, idempotencyKey, options.account.owner_user_id, nowIso, nowIso);
      return { created: true, inquiryNo, customerId };
    } catch (err) {
      // inquiry_no 唯一冲突（理论窄窗）：换号重试一次；幂等键冲突则视为重复
      if (String((err as Error).message).includes('trade_inquiries_idem')) {
        return { created: false, reason: 'duplicate' };
      }
      inquiryNo = buildNo();
    }
  }
  // 两次仍冲突（极端）：时间戳后缀保证可用
  const fallbackNo = `${inquiryNo}-${Date.now() % 1000}`;
  db.prepare(
    `INSERT INTO trade_inquiries (id, owner_user_id, customer_id, inquiry_no, title, source, channel, status, remark, idempotency_key, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'email', 'mail_ingest', '新建', ?, ?, ?, ?, ?)`,
  ).run(inquiryId, options.account.owner_user_id, customerId, fallbackNo, title, remark, idempotencyKey, options.account.owner_user_id, nowIso, nowIso);
  return { created: true, inquiryNo: fallbackNo, customerId };
}

/** RFC822 文本部分提取（text/plain 优先；html 剥标签；截 2000 字） */
export function extractTextBody(message: { text?: string | null; html?: string | string[] | null }): string {
  if (typeof message.text === 'string' && message.text.trim()) return message.text.slice(0, 2000);
  const html = Array.isArray(message.html) ? message.html.join('') : message.html;
  if (typeof html === 'string' && html) {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 2000);
  }
  return '';
}

/** 一轮全量收件（business-jobs 每 MAIL_INGEST_INTERVAL_MS 调一次；失败不抛） */
export async function runMailIngestRound(): Promise<IngestResult> {
  const db = getDb();
  const result: IngestResult = { accountsScanned: 0, messagesSeen: 0, inquiriesCreated: 0, skippedNoIntent: 0, duplicates: 0, errors: 0 };

  const accounts = db
    .prepare(
      `SELECT id, owner_user_id, email_address, display_name, imap_host, imap_port,
              username, credential_cipher, credential_iv, credential_tag
       FROM mail_accounts
       WHERE status = 'active' AND imap_host IS NOT NULL AND imap_host != ''`,
    )
    .all() as AccountRow[];
  result.accountsScanned = accounts.length;

  for (const account of accounts) {
    const password = decryptSecret({
      cipher: account.credential_cipher,
      iv: account.credential_iv,
      tag: account.credential_tag,
    });
    if (!password) {
      logger.warn({ accountId: account.id }, 'Mail ingest skipped: credential unavailable');
      result.errors += 1;
      continue;
    }
    const port = Number(account.imap_port ?? 993);
    const client = new ImapFlow({
      host: String(account.imap_host),
      port,
      secure: port === 993,
      auth: { user: String(account.username ?? account.email_address), pass: password },
      logger: false,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        const searchQuery = { seen: false };
        let seenThisAccount = 0;
        for await (const msg of client.fetch(searchQuery, { envelope: true, bodyParts: ['1', '1.1', '2'] }, { uid: true })) {
          if (seenThisAccount >= MAX_PER_ACCOUNT) break;
          seenThisAccount += 1;
          result.messagesSeen += 1;

          const from: MessageAddressObject | undefined = msg.envelope?.from?.[0];
          const fromAddress = String(from?.address ?? '').trim();
          if (!fromAddress) continue; // 系统邮件（无发件人）跳过
          const subject = String(msg.envelope?.subject ?? '');

          // 正文：bodyParts 候选（text/plain 优先：1 常见 / 1.1 多部分 / 2 备选），
          // 取第一个非空 Buffer；纯附件邮件按空正文判定（主题仍可命中意图）。
          let textBody = '';
          const parts = (msg as { bodyParts?: Map<string, Buffer> }).bodyParts;
          if (parts) {
            for (const key of ['1', '1.1', '2']) {
              const buf = parts.get(key);
              if (buf && buf.length > 0) {
                textBody = buf.toString('utf8').slice(0, 2000);
                break;
              }
            }
          }
          const created = ingestOneMessage({
            account: { id: account.id, owner_user_id: account.owner_user_id },
            messageId: msg.envelope?.messageId ?? null,
            fromAddress,
            fromName: String(from?.name ?? ''),
            subject,
            textBody,
            receivedAt: msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : '',
          });
          if (created.created) result.inquiriesCreated += 1;
          else if (created.reason === 'no_intent') result.skippedNoIntent += 1;
          else if (created.reason === 'duplicate') result.duplicates += 1;
        }
      } finally {
        lock.release();
      }
      await client.logout().catch(() => client.close());
      db.prepare('UPDATE mail_accounts SET last_sync_at = ? WHERE id = ?').run(new Date().toISOString(), account.id);
    } catch (err) {
      result.errors += 1;
      logger.warn({ accountId: account.id, err: (err as Error).message }, 'Mail ingest account failed (non-fatal)');
      try { client.close(); } catch { /* already closed */ }
    }
  }
  if (result.inquiriesCreated > 0 || result.errors > 0) {
    logger.info({ ...result }, 'Mail ingest round done');
  }
  return result;
}
