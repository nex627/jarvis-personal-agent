// 单封邮件真实发送与落库：活动批量发送（mail-queue）与一对一沟通邮件共用。
// - 纯文本转义生成简洁 HTML（保留换行），按 router_state 的
//   mail.public_base_url 注入打开追踪像素（未配置则不注入，绝不伪造数据）。
// - mail_messages.message_id 保存 SMTP 接收方返回的真实 Message-ID
//   （审计 B8：原先存内部 UUID，导致 IMAP 回信无法按 In-Reply-To 关联）。
// - mail_messages.id 仍为内部 UUID，作为打开追踪 URL 与 delivery 事件的关联键。

import nodemailer from 'nodemailer';

import { getDb, getRouterState } from '../../db.js';
import { nowIso, randomUUID } from './shared.js';

export interface SmtpAccountLike {
  id: string;
  email_address: string;
  display_name: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number | null;
  username: string | null;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 纯文本 → 简洁 HTML；trackUrl 非空时在末尾注入 1x1 打开追踪像素 */
export function buildMailHtml(text: string, trackUrl: string | null): string {
  const body = escapeHtml(text).replace(/\r?\n/g, '<br/>');
  const pixel = trackUrl
    ? `<img src="${trackUrl}" width="1" height="1" alt="" style="display:none;border:0;" />`
    : '';
  return (
    `<!doctype html><html><body style="margin:0;padding:0;background:#ffffff;">` +
    `<div style="font-family:Arial,'Helvetica Neue','Microsoft YaHei',sans-serif;` +
    `font-size:14px;line-height:1.7;color:#1f2937;">${body}</div>${pixel}</body></html>`
  );
}

/** 打开追踪基础地址（router_state KV；未配置或为空返回 null） */
export function mailTrackBaseUrl(): string | null {
  const raw = String(getRouterState('mail.public_base_url') ?? '').trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

export interface SendOneMailInput {
  account: SmtpAccountLike;
  password: string;
  to: string;
  subject: string;
  text: string;
  /** mail_messages.owner_user_id（发送者） */
  ownerUserId: string;
  customerId: string | null;
  campaignId: string | null;
}

export interface SendOneMailResult {
  /** mail_messages.id：打开追踪 URL 与 delivery 事件的关联键 */
  mailMessageId: string;
  /** SMTP 接收方返回的真实 Message-ID（可能缺失，回退为内部 id） */
  smtpMessageId: string;
}

/**
 * 发送一封邮件并写入 mail_messages + mail_delivery_events('sent')。
 * SMTP 异常原样抛出，由调用方决定失败处理（活动计数失败 / 接口报错）。
 */
export async function sendOneMail(
  input: SendOneMailInput,
): Promise<SendOneMailResult> {
  if (!input.account.smtp_host) {
    throw new Error('SMTP host 未配置');
  }
  const transporter = nodemailer.createTransport({
    host: input.account.smtp_host,
    port: Number(input.account.smtp_port ?? 465),
    secure: Boolean(input.account.smtp_secure ?? 1),
    auth: {
      user: input.account.username ?? input.account.email_address,
      pass: input.password,
    },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  try {
    const mailMessageId = randomUUID();
    const base = mailTrackBaseUrl();
    const trackUrl = base
      ? `${base}/api/track/open/${mailMessageId}`
      : null;
    const info = await transporter.sendMail({
      from: `"${input.account.display_name || input.account.email_address}" <${input.account.email_address}>`,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: buildMailHtml(input.text, trackUrl),
    });
    const rawId = (info as { messageId?: unknown })?.messageId;
    const smtpMessageId =
      typeof rawId === 'string' && rawId.trim() ? rawId.trim() : mailMessageId;
    getDb()
      .prepare(
        `INSERT INTO mail_messages (id, owner_user_id, account_id, direction, message_id, customer_id, campaign_id, to_addr, from_addr, subject, snippet, status, created_at, sent_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        mailMessageId,
        input.ownerUserId,
        input.account.id,
        'out',
        smtpMessageId,
        input.customerId,
        input.campaignId,
        input.to,
        input.account.email_address,
        input.subject,
        input.text.slice(0, 200),
        'sent',
        nowIso(),
        nowIso(),
      );
    getDb()
      .prepare(
        'INSERT INTO mail_delivery_events (id, message_id, campaign_id, event_type, detail, occurred_at) VALUES (?,?,?,?,?,?)',
      )
      .run(randomUUID(), mailMessageId, input.campaignId, 'sent', '', nowIso());
    return { mailMessageId, smtpMessageId };
  } finally {
    try {
      transporter.close();
    } catch {
      // noop
    }
  }
}
