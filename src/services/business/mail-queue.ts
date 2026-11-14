// 邮件发送队列 worker（§4.4：发送通过现有任务调度与运行节奏执行，不在 HTTP
// 请求中同步批量发送）。由 startBusinessJobs 以固定节奏驱动；单实例进程内串行，
// 按 campaign 的 per_minute_limit / daily_limit 限速，逐条真实发送（nodemailer）。

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import {
  computeExpectedRecycleAt,
  decryptSecret,
  nowIso,
  randomUUID,
  writeAudit,
  writeTimeline,
} from './shared.js';
import { renderMailTemplate } from './rules.js';
import { sendOneMail } from './mail-send.js';
// 客户数据源 = Odoo（与 CRM 页面同一真源）
import { getCustomerNames, setOwnerByUid, updateCustomer } from '../crm-odoo.js';
import { odooUidOf } from '../crm-user-map.js';

let running = false;

interface CampaignRow {
  id: string;
  owner_user_id: string;
  account_id: string | null;
  name: string;
  subject: string;
  body: string;
  daily_limit: number | null;
  per_minute_limit: number | null;
  sent_count: number;
  failed_count: number;
  total_recipients: number;
  auto_claim: number | null;
  claim_target_user_id: string | null;
  post_send_stage: string | null;
}

interface RecipientRow {
  id: string;
  campaign_id: string;
  customer_id: string | null;
  email: string;
}

interface AccountRow {
  id: string;
  email_address: string;
  display_name: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number | null;
  username: string | null;
  credential_cipher: string | null;
  credential_iv: string | null;
  credential_tag: string | null;
}

function startOfDay(): string {
  return nowIso().slice(0, 10);
}

/**
 * 开发信自动化闭环：发送成功后的自动交接（§4.4）。
 *
 * 🔴 2026-11-05 改为写 Odoo：
 *    - 认领 = 把 `crm.lead.user_id` 改成目标用户（原先只改 SQLite 的
 *      owner_user_id，Odoo 侧负责人一动不动 ⇒ 页面看起来「没认领」）；
 *    - 改阶段 = `updateCustomer({ lifecycle_stage })`，经引擎映射落到
 *      `crm.lead.stage_id`。
 *
 * 单个客户交接失败只记日志，不回滚已成功的发送，也不阻断本批后续收件人。
 */
async function autoClaimAfterSend(campaign: CampaignRow, customerId: string): Promise<void> {
  try {
    const targetUserId = campaign.claim_target_user_id || campaign.owner_user_id;
    const targetUid = odooUidOf(targetUserId);
    if (targetUid === null) {
      logger.warn(
        { campaignId: campaign.id, targetUserId },
        '自动交接跳过：目标用户没有 Odoo 账号映射',
      );
      return;
    }

    // 客户名（审计摘要用）
    const names = await getCustomerNames([customerId]);
    const name = names.get(customerId) || customerId;

    // ① 认领：写 Odoo 负责人
    await setOwnerByUid(customerId, targetUid);

    // ② 可选改阶段（经引擎生命周期 → Odoo stage_id 映射）
    const nextStage = String(campaign.post_send_stage ?? '').trim();
    if (nextStage) {
      await updateCustomer(customerId, { lifecycle_stage: nextStage });
    }

    // ③ 回收时钟：引擎侧公海策略（Odoo 无此概念，仍由 SQLite 侧计算）
    try {
      computeExpectedRecycleAt(targetUserId);
    } catch {
      /* 策略未配置时忽略 */
    }

    writeTimeline({
      customerId,
      ownerUserId: targetUserId,
      eventType: 'ownership',
      summary: nextStage
        ? `开发信发送成功，自动转入私海；阶段 → ${nextStage}`
        : '开发信发送成功，自动转入私海',
      refModule: 'mail',
      refId: campaign.id,
      operatorKind: 'automation',
      createdBy: targetUserId,
    });
    writeAudit({
      ownerUserId: targetUserId,
      actorId: targetUserId,
      actorKind: 'automation',
      objectType: 'crm_customer',
      objectId: customerId,
      action: 'auto_claim_after_mail',
      beforeSummary: `${name}（Odoo 无负责人或其他负责人）`,
      afterSummary: `owner=${targetUserId}（Odoo uid=${targetUid}）${nextStage ? `，stage=${nextStage}` : ''}`,
    });
  } catch (error) {
    logger.warn(
      {
        campaignId: campaign.id,
        customerId,
        error: error instanceof Error ? error.message : String(error),
      },
      'Auto claim after mail send failed',
    );
  }
}

/** 处理一轮发送队列；返回本轮发送条数。异常不外抛，由调用方记录。 */
export async function processMailQueue(): Promise<number> {
  if (running) return 0;
  running = true;
  let sentTotal = 0;
  try {
    const db = getDb();
    // 定时发送（审计 B4）：仅处理已到点的活动；scheduled_at 为空表示立即发送。
    // 两边均为 ISO UTC 字符串，字典序即时间序。
    const now = nowIso();
    const campaigns = db
      .prepare(
        "SELECT * FROM mail_campaigns WHERE status = 'queued' AND (scheduled_at IS NULL OR scheduled_at = '' OR scheduled_at <= ?) AND (scheduled_start_at IS NULL OR scheduled_start_at <= ?) ORDER BY scheduled_at ASC LIMIT 5",
      )
      .all(now, now) as unknown as CampaignRow[];
    for (const campaign of campaigns) {
      const account = campaign.account_id
        ? (db
            .prepare(
              "SELECT * FROM mail_accounts WHERE id = ? AND status = 'active'",
            )
            .get(campaign.account_id) as unknown as AccountRow | undefined)
        : undefined;
      if (!account || !account.smtp_host) {
        db.prepare(
          "UPDATE mail_campaigns SET status = 'paused', updated_at = ? WHERE id = ?",
        ).run(nowIso(), campaign.id);
        logger.warn(
          { campaignId: campaign.id },
          'Mail campaign paused: missing active SMTP account',
        );
        continue;
      }
      // 每日上限：按 campaign 当日已发送计数（mail_delivery_events 按日核对）
      const sentToday = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM mail_campaign_recipients
            WHERE campaign_id = ? AND status = 'sent' AND substr(sent_at, 1, 10) = ?`,
          )
          .get(campaign.id, startOfDay()) as { n: number }
      ).n;
      const dailyLimit = Number(campaign.daily_limit ?? 200);
      if (sentToday >= dailyLimit) continue;
      const batchSize = Math.min(
        Math.max(1, Number(campaign.per_minute_limit ?? 10)),
        dailyLimit - sentToday,
      );
      const recipients = db
        .prepare(
          "SELECT id, campaign_id, customer_id, email FROM mail_campaign_recipients WHERE campaign_id = ? AND status = 'pending' LIMIT ?",
        )
        .all(campaign.id, batchSize) as unknown as RecipientRow[];
      if (!recipients.length) {
        // 全部收件人已处理 → 活动完成
        db.prepare(
          "UPDATE mail_campaigns SET status = 'completed', updated_at = ? WHERE id = ?",
        ).run(nowIso(), campaign.id);
        continue;
      }
      const password = decryptSecret({
        cipher: account.credential_cipher,
        iv: account.credential_iv,
        tag: account.credential_tag,
      });
      if (!password) {
        db.prepare(
          "UPDATE mail_campaigns SET status = 'paused', updated_at = ? WHERE id = ?",
        ).run(nowIso(), campaign.id);
        logger.warn(
          { campaignId: campaign.id },
          'Mail campaign paused: credential unavailable',
        );
        continue;
      }
      for (const recipient of recipients) {
        try {
          // 客户名从 Odoo 取（模板 {{name}} 变量）。批量活动在循环外统一取，
          // 这里为单条兜底 —— 单条时多一次 Odoo 往返可以接受。
          const nameMap = recipient.customer_id
            ? await getCustomerNames([recipient.customer_id])
            : new Map<string, string>();
          const vars = {
            name: recipient.customer_id ? nameMap.get(recipient.customer_id) ?? '' : '',
            email: recipient.email,
          };
          await sendOneMail({
            account,
            password,
            to: recipient.email,
            subject: renderMailTemplate(campaign.subject ?? '', vars),
            text: renderMailTemplate(campaign.body ?? '', vars),
            ownerUserId: campaign.owner_user_id,
            customerId: recipient.customer_id,
            campaignId: campaign.id,
          });
          db.prepare(
            "UPDATE mail_campaign_recipients SET status = 'sent', sent_at = ? WHERE id = ?",
          ).run(nowIso(), recipient.id);
          db.prepare(
            'UPDATE mail_campaigns SET sent_count = sent_count + 1, updated_at = ? WHERE id = ?',
          ).run(nowIso(), campaign.id);
          if (campaign.auto_claim && recipient.customer_id) {
            await autoClaimAfterSend(campaign, recipient.customer_id);
          }
          sentTotal += 1;
        } catch (error) {
          // 只记录摘要，不输出凭据或完整错误体
          const summary =
            error instanceof Error
              ? `${error.name}: ${error.message.slice(0, 120)}`
              : 'unknown';
          db.prepare(
            "UPDATE mail_campaign_recipients SET status = 'failed', reason = ? WHERE id = ?",
          ).run(summary, recipient.id);
          db.prepare(
            'UPDATE mail_campaigns SET failed_count = failed_count + 1, updated_at = ? WHERE id = ?',
          ).run(nowIso(), campaign.id);
          db.prepare(
            'INSERT INTO mail_delivery_events (id, campaign_id, event_type, detail, occurred_at) VALUES (?,?,?,?,?)',
          ).run(randomUUID(), campaign.id, 'failed', summary, nowIso());
          logger.warn({ campaignId: campaign.id, summary }, 'Mail send failed');
        }
      }
      const remaining = (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM mail_campaign_recipients WHERE campaign_id = ? AND status = 'pending'",
          )
          .get(campaign.id) as { n: number }
      ).n;
      if (remaining === 0) {
        db.prepare(
          "UPDATE mail_campaigns SET status = 'completed', updated_at = ? WHERE id = ?",
        ).run(nowIso(), campaign.id);
      }
    }
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'Mail queue processing error',
    );
  } finally {
    running = false;
  }
  return sentTotal;
}
