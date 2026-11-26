// 外贸业务内部作业（§4.4）：邮件发送队列 worker + IMAP 收件建询盘。
// 与调度器同进程、同节奏驱动（不新建独立 cron 服务）。
// 公海到期回收（docs/171 F7）：每小时扫 Odoo crm.lead，超期未跟进 → user_id=false。

import { logger } from './logger.js';
import { processMailQueue } from './services/business/mail-queue.js';
import { runMailIngestRound } from './services/business/mail-ingest.js';
import { runSocialPublishScan } from './services/business/social-publish-worker.js';
import { runQuotaScan } from './services/business/quota-worker.js';
import { runDocumentAlertsScan } from './documents-core.js';
import { runForEachTenant } from './tenant-jobs.js';

let timer: ReturnType<typeof setInterval> | null = null;
let ingestTimer: ReturnType<typeof setInterval> | null = null;
let socialTimer: ReturnType<typeof setInterval> | null = null;
let quotaTimer: ReturnType<typeof setInterval> | null = null;
let docTimer: ReturnType<typeof setInterval> | null = null;
let poolTimer: ReturnType<typeof setInterval> | null = null;

/** 【T06③】IMAP 收件轮询间隔（默认 5 分钟；env 可调；≤30s 视为误配回退默认） */
const MAIL_INGEST_INTERVAL_MS = (() => {
  const raw = Number(process.env.MAIL_INGEST_INTERVAL_MS ?? 300_000);
  return Number.isFinite(raw) && raw >= 30_000 ? raw : 300_000;
})();

/** 启动业务内部作业（幂等）。发信队列 60s（限速对齐）；收件轮询默认 5 分钟。 */
export function startBusinessJobs(): void {
  if (timer) return;
  timer = setInterval(() => {
    // 库级隔离：作业必须逐个租户在租户上下文内执行，否则 getDb() 会抛错。
    runForEachTenant('mail-queue', () => {
      void processMailQueue().then((sent) => {
        if (sent > 0) {
          logger.info({ sent }, 'Mail queue processed');
        }
      });
    });
  }, 60_000);

  if (ingestTimer) return;
  ingestTimer = setInterval(() => {
    // 失败在 runMailIngestRound 内部消化（log warn 不抛）——不拖垮同进程的发信队列
    runForEachTenant('mail-ingest', () => {
      void runMailIngestRound();
    });
  }, MAIL_INGEST_INTERVAL_MS);

  if (socialTimer) return;
  // 【T15①】社媒排期扫描：queued 到点 → 路线A真发布 / awaiting_manual 提醒
  socialTimer = setInterval(() => {
    runForEachTenant('social-publish', () => {
      void runSocialPublishScan();
    });
  }, 300_000);

  if (quotaTimer) return;
  // 【T19③】GLM 配额扫描（5 分钟）：拉配额落 KV + 阈值预警（未配置静默）
  quotaTimer = setInterval(() => {
    runForEachTenant('quota-scan', () => {
      void runQuotaScan();
    });
  }, 300_000);
  if (docTimer) return;
  // 【T39 P0-8】单证到期/临船期缺件扫描（每小时）：阈值按天，dedup_key 幂等，
  // 同一单证同一阈值只投一次 org_alerts。复用本进程定时器，不新建 cron。
  docTimer = setInterval(() => {
    runForEachTenant('document-alerts', () => {
      try {
        const result = runDocumentAlertsScan();
        if (result.expiry > 0 || result.missing > 0) {
          logger.info({ ...result }, 'Trade document alerts dispatched');
        }
      } catch (err) {
        logger.warn({ err }, 'Trade document alert scan failed (non-fatal)');
      }
    });
  }, 3_600_000);
  // docs/171 F7：公海到期回收（每小时）。此前这段逻辑读本地 `crm_customers`（已删表），
  // 切 Odoo 后一直空转；现在直接写 Odoo `crm.lead.user_id=false`，公式与
  // `cockpit-odoo.ts` 的 recycleCountdown 一致（页面倒计时与实际回收不会互相矛盾）。
  if (!poolTimer) {
    poolTimer = setInterval(() => {
      runForEachTenant('pool-recycle', () => {
        void (async () => {
          try {
            const { runPoolRecycleScanOnce } = await import(
              './services/business/pool-recycle.js'
            );
            const out = await runPoolRecycleScanOnce({ dryRun: false });
            if ('running' in out) return;
            if (out.reclaimed > 0 || out.errors.length) {
              logger.info(
                { reclaimed: out.reclaimed, scanned: out.scanned, errors: out.errors.length },
                'Pool recycle scan finished',
              );
            }
          } catch (err) {
            logger.warn({ err }, 'Pool recycle scan failed (non-fatal)');
          }
        })();
      });
    }, 3_600_000);
  }

  logger.info(
    { ingestIntervalMs: MAIL_INGEST_INTERVAL_MS },
    'Business jobs started (mail queue worker + mail ingest)',
  );
}

export function stopBusinessJobs(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (ingestTimer) {
    clearInterval(ingestTimer);
    ingestTimer = null;
  }
  if (socialTimer) {
    clearInterval(socialTimer);
    socialTimer = null;
  }
  if (quotaTimer) {
    clearInterval(quotaTimer);
    quotaTimer = null;
  }
  if (docTimer) {
    clearInterval(docTimer);
    docTimer = null;
  }
}
