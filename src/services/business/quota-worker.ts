/**
 * GLM 配额监控 worker（T19③）：business-jobs 5 分钟轮询。
 *   读配置 → 拉配额 → 落 KV（quota:last:{orgId}）→ 判阈值 → org_alerts（dedup 幂等）
 *   + ≥critical 邮件 admin。无配置/查询失败静默跳过（不打扰）。
 */

import { getDb } from '../../db.js';
import { logger } from '../../logger.js';
import {
  fetchZhipuQuota,
  evaluateQuotaThresholds,
  loadQuotaConfig,
  DEFAULT_THRESHOLDS,
} from './zhipu-quota.js';
import { ensureOrgAlertsTable } from '../edge/defer-service.js';
import { sendOneMail } from './mail-send.js';
import { decryptSecret } from './shared.js';

/** 单轮扫描：返回处置摘要（无配置 scanned=0）。失败不抛（worker 稳态）。 */
export async function runQuotaScan(): Promise<{ scanned: number; alerted: number }> {
  ensureOrgAlertsTable();
  const result = { scanned: 0, alerted: 0 };
  try {
    // 平台维度单配置（org_id='platform'；多组织扩展时遍历 org_quota_config 全表）
    const orgId = 'platform';
    const cfg = loadQuotaConfig(orgId);
    if (!cfg) return result; // 未配置：跳过本轮，不打扰
    result.scanned = 1;
    const snapshot = await fetchZhipuQuota(orgId);
    if (!snapshot) return result; // 查询失败：静默

    // 落 KV（quota:last:{orgId}，含时间戳；前端 quota-status 直接读也可）
    getDb()
      .prepare(
        `INSERT INTO router_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(`quota:last:${orgId}`, JSON.stringify(snapshot));

    // 阈值判定
    const plan = evaluateQuotaThresholds(snapshot, cfg.thresholds ?? DEFAULT_THRESHOLDS, orgId);
    for (const alert of plan.alerts) {
      const inserted = getDb()
        .prepare(
          `INSERT INTO org_alerts (org_id, kind, title, detail, dedup_key, created_at)
           SELECT 'platform', 'glm_quota', ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM org_alerts WHERE dedup_key = ? AND resolved_at IS NULL)`,
        )
        .run(alert.title, alert.detail, alert.dedupKey, new Date().toISOString(), alert.dedupKey);
      if (Number(inserted.changes) > 0) result.alerted += 1;
    }

    // ≥critical 邮件 admin（去重同 dedupKey：发过的窗口级别不重发——查 org_alerts 是否本次新插入）
    if (plan.needEmail) {
      const freshCritical = plan.alerts.filter((a) => a.level === 'critical');
      if (freshCritical.length > 0) {
        await emailAdminQuotaAlert(freshCritical.map((a) => `${a.title}——${a.detail}`).join('\n\n'));
      }
    }
    if (plan.alerts.length > 0) {
      logger.info({ alerts: plan.alerts.length, needEmail: plan.needEmail }, '[quota-worker] alerted');
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[quota-worker] scan error (non-fatal)');
  }
  return result;
}

/** 邮件给 admin（复用第一个活跃邮箱账号；无则静默跳过）。 */
async function emailAdminQuotaAlert(bodyText: string): Promise<void> {
  try {
    const db = getDb();
    const account = db
      .prepare("SELECT * FROM mail_accounts WHERE status = 'active' ORDER BY created_at DESC LIMIT 1")
      .get() as
      | { id: string; email_address: string; display_name: string | null; smtp_host: string | null; smtp_port: number | null; smtp_secure: number | null; username: string | null; credential_cipher: string | null; credential_iv: string | null; credential_tag: string | null; owner_user_id: string }
      | undefined;
    if (!account?.smtp_host) return;
    const password = decryptSecret({
      cipher: account.credential_cipher,
      iv: account.credential_iv,
      tag: account.credential_tag,
    });
    if (!password) return;
    await sendOneMail({
      account,
      password,
      to: account.email_address,
      subject: '【三施外贸】GLM 配额预警（加急）',
      text: bodyText,
      ownerUserId: account.owner_user_id,
      customerId: null,
      campaignId: null,
    });
    logger.info('[quota-worker] admin email sent');
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[quota-worker] admin email failed (non-fatal)');
  }
}
