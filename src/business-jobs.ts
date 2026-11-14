// 外贸业务内部作业（§4.4）：邮件发送队列 worker + IMAP 收件建询盘。
// 与调度器同进程、同节奏驱动（不新建独立 cron 服务）；公海回收为懒执行，
// 由 CRM 业务访问触发（services/business/shared.ts runPoolRecycleIfNeeded）。

import { logger } from './logger.js';
import { processMailQueue } from './services/business/mail-queue.js';
import { runMailIngestRound } from './services/business/mail-ingest.js';
import { runSocialPublishScan } from './services/business/social-publish-worker.js';
import { runQuotaScan } from './services/business/quota-worker.js';
import { runDocumentAlertsScan } from './documents-core.js';
import { runPoolRecycleIfNeeded } from './services/business/shared.js';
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
  if (poolTimer) return;
  // 2026-11-09：公海自动回收独立成定时作业。
  // 原来 runPoolRecycleIfNeeded 全库只有一个调用点 —— PATCH /pool-policy，
  // 也就是「管理员不点保存就永不回收」，与注释宣称的「首个触达 CRM 列表的请求执行」不符。
  // 现在挂进本进程定时器（与单证扫描同一范式，不新建 cron 服务），
  // 每小时检查一次；函数内部的 router_state 日限频保证每自然日实际只回收一轮。
  // 传 '__cron' 作为限频主体：它和按用户存的 key 互不干扰，但跑的是同一批策略
  // （runPoolRecycleIfNeeded 内部本就遍历全部 auto_recycle_enabled=1 的策略）。
  poolTimer = setInterval(() => {
    runForEachTenant('pool-recycle', () => {
      try {
        const recycled = runPoolRecycleIfNeeded('__cron');
        if (recycled > 0) {
          logger.info({ recycled }, 'CRM pool auto recycle done');
        }
      } catch (err) {
        logger.warn({ err }, 'CRM pool auto recycle failed (non-fatal)');
      }
    });
  }, 3_600_000);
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
  if (poolTimer) {
    clearInterval(poolTimer);
    poolTimer = null;
  }
}
