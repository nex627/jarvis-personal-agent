// 数据资产路由（海关数据底座）：挂载于 /api/data
//
// 权限：全部接口需要登录；**导入与回滚仅 admin**（数据是平台级资产，
// 员工只读）。隔离模型与 business 路由一致（owner_user_id + admin 全局可见），
// 海关数据本身是平台级共享字典，不做 per-owner 过滤。
//
// 额度：本地查询 cost=0（只记审计，不扣额度）；在线技能调用预留 cost=1，
// 本轮不接技能，故只有审计留痕。

import { Hono } from 'hono';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import type { AuthUser } from '../types.js';
import {
  commitImport,
  discardUpload,
  listBatches,
  parseWorkbook,
  previewImport,
  readUploadMeta,
  resolveUploadPath,
  rollbackBatch,
  saveUpload,
} from '../services/customs/import.js';
import {
  datasetOverview,
  getBuyerDetail,
  listBuyers,
  matchCrmCustomer,
  signalCounts,
  type BuyerSort,
} from '../services/customs/query.js';
import {
  DEFAULT_SOURCE,
  looksLikeShipmentTable,
  presetForColumns,
  type ImportMapping,
} from '../services/customs/mapping.js';
import {
  DEFAULT_TENANT_ID,
  getQuotaSnapshot,
  tryConsume,
} from '../services/customs/quota.js';
import {
  resolveUserOrg,
  tryUnlockCustomsBuyer,
  customsUsageOf,
  customsQuotaOf,
  shanghaiMonthKey,
} from '../orgs/org-context.js';
import { logBillingAudit } from '../db.js';
import { logger } from '../logger.js';

const dataAssets = new Hono<{ Variables: Variables }>();
dataAssets.use('*', authMiddleware);

/** 本地库查询不消耗在线额度（只留审计） */
const COST_LOCAL_QUERY = 0;
/** 在线技能调用（海关数据 / 精准决策人）单次成本，本轮预留 */
export const COST_ONLINE_SKILL = 1;

function currentUser(c: any): AuthUser {
  return c.get('user') as AuthUser;
}

function requireAdmin(c: any): Response | null {
  const user = currentUser(c);
  if (user.role !== 'admin') {
    return c.json({ error: 'Forbidden: admin role required' }, 403);
  }
  return null;
}

/** 统一审计：本地查询 cost=0 */
function audit(
  c: any,
  endpoint: string,
  target: string | null = null,
): Response | null {
  const user = currentUser(c);
  const result = tryConsume({
    scope: 'user',
    scopeId: user.id,
    cost: COST_LOCAL_QUERY,
    endpoint,
    target: target ?? undefined,
    userId: user.id,
  });
  if (!result.ok) {
    return c.json(
      { error: '数据查询额度已用尽', reason: result.reason, used: result.used, limit: result.limit },
      429,
    );
  }
  return null;
}

function parseMappingInput(raw: unknown): ImportMapping {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as ImportMapping) : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object') return raw as ImportMapping;
  return {};
}

// ───────────────────────────── 导入 ─────────────────────────────

/**
 * 上传表格：落盘 + 返回 sheet 列表 / 列头 / 前 20 行 / 建议映射。
 * multipart 字段：file（必填）、source（可选，默认 VENDOR:GUOMAOTONG）
 */
dataAssets.post('/imports', async (c) => {
  const denied = requireAdmin(c);
  if (denied) return denied;

  let file: unknown;
  let source = DEFAULT_SOURCE;
  try {
    const body = await c.req.parseBody();
    file = body.file;
    if (typeof body.source === 'string' && body.source.trim()) {
      source = body.source.trim();
    }
  } catch (error) {
    logger.warn({ err: error }, 'data-assets: parse multipart failed');
    return c.json({ error: '请求体解析失败，请用 multipart/form-data 上传 file' }, 400);
  }

  if (!(file instanceof File) || file.size === 0) {
    return c.json({ error: '请上传 file 字段（Excel 或 CSV）' }, 400);
  }
  // 扩展名闸门（前端 accept 只是提示，真正的拦截在这里）：只收表格文件，
  // .txt/.tsv 之类常是说明文档，放进来会让用户对着正文首行配映射。
  const ext = (file.name.slice(file.name.lastIndexOf('.')).toLowerCase() || '');
  if (!['.csv', '.xlsx', '.xls'].includes(ext)) {
    return c.json(
      { error: `只支持 Excel（.xlsx/.xls）或 CSV 文件，当前文件类型：${ext || '未知'}` },
      400,
    );
  }
  // 50MB 上限：10 万行 xlsx 约 10-20MB，留出余量
  if (file.size > 50 * 1024 * 1024) {
    return c.json({ error: '文件超过 50MB 上限，请拆分后导入' }, 413);
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const saved = saveUpload(file.name, buffer);
    const preview = parseWorkbook(saved.filePath, 20);
    if (preview.sheets.length === 0) {
      // 落盘成功但读不出 sheet：别把这份文件留在磁盘上
      discardUpload(saved.uploadId);
      return c.json({ error: '未能解析出任何工作表，请确认文件格式' }, 400);
    }
    const firstSheet = preview.sheets[0];
    // 内容闸门：单列 / 一个字段别名都不命中 → 这不是交易明细表，当场拒绝，
    // 不让用户走到字段映射才踩坑。
    const columns = preview.columns[firstSheet] ?? [];
    const verdict = looksLikeShipmentTable(columns);
    if (!verdict.ok) {
      // 文件是在闸门之前落盘的，拒绝时必须把这份垃圾清掉（含 sidecar），
      // 否则用户每传错一次就往 data/imports 里堆一个没人认领的文件。
      discardUpload(saved.uploadId);
      logger.warn(
        { filename: file.name, reason: verdict.reason, columns: columns.slice(0, 8) },
        'data-assets: rejected upload, not a shipment table',
      );
      return c.json(
        {
          error:
            '这个文件看起来不是交易明细表（未识别到买家/HS/金额等列），请上传国贸通导出的 xlsx 或 csv',
        },
        400,
      );
    }
    // 预设映射只在「列头确实是供应商中文模板」时才用；英文列头文件直接
    // 回落到按实际列头推断的映射，避免前端预填一堆不存在的列。
    const preset = presetForColumns(
      `${source.split(':').pop()?.toLowerCase()}.default`,
      columns,
    );
    return c.json({
      uploadId: saved.uploadId,
      filename: file.name,
      ext: saved.ext,
      source,
      sheets: preview.sheets,
      columns: preview.columns,
      sample: preview.sample,
      suggestedMapping: preset ?? preview.suggestedMapping,
    });
  } catch (error) {
    logger.error({ err: error, filename: file.name }, 'data-assets: upload failed');
    return c.json(
      { error: error instanceof Error ? error.message : '文件解析失败' },
      400,
    );
  }
});

/** 预检：只统计不写库 */
dataAssets.post('/imports/:uploadId/preview', async (c) => {
  const denied = requireAdmin(c);
  if (denied) return denied;

  const uploadId = c.req.param('uploadId');
  const filePath = resolveUploadPath(uploadId);
  if (!filePath) return c.json({ error: '上传记录不存在或已过期，请重新上传' }, 404);

  const body = await c.req
    .json<{ mapping?: unknown; sheet?: string }>()
    .catch(() => ({}) as { mapping?: unknown; sheet?: string });
  const mapping = parseMappingInput(body.mapping);

  try {
    const result = previewImport(filePath, body?.sheet ?? '', mapping);
    return c.json({
      uploadId,
      filename: readUploadMeta(uploadId).filename ?? null,
      sheet: result.sheet,
      mapping: result.mapping,
      totalRows: result.totalRows,
      parsedRows: result.parsedRows,
      duplicateRows: result.duplicateRows,
      skippedRows: result.skippedRows,
      skipReasons: result.skipReasons,
      amountTotalUsd: result.amountTotalUsd,
      countries: result.countries,
      hsTop: result.hsTop,
      dateRange: result.dateRange,
      sample: result.sample,
    });
  } catch (error) {
    return c.json(
      { error: error instanceof Error ? error.message : '预检失败' },
      400,
    );
  }
});

/** 提交导入：单事务入库 → 重算画像/信号 */
dataAssets.post('/imports/:uploadId/commit', async (c) => {
  const denied = requireAdmin(c);
  if (denied) return denied;

  const uploadId = c.req.param('uploadId');
  const filePath = resolveUploadPath(uploadId);
  if (!filePath) return c.json({ error: '上传记录不存在或已过期，请重新上传' }, 404);

  const body = await c.req
    .json<{ mapping?: unknown; sheet?: string; batchName?: string; source?: string }>()
    .catch(
      () => ({}) as { mapping?: unknown; sheet?: string; batchName?: string; source?: string },
    );
  const meta = readUploadMeta(uploadId);
  const user = currentUser(c);

  try {
    const result = commitImport({
      filePath,
      sheet: body.sheet ?? '',
      mapping: parseMappingInput(body.mapping),
      filename: meta.filename ?? `${uploadId}.csv`,
      source: body.source || DEFAULT_SOURCE,
      createdBy: user.id,
      batchName: body.batchName ?? null,
    });
    return c.json({
      batchId: result.batchId,
      status: result.status,
      totalRows: result.totalRows,
      inserted: result.parsedRows,
      duplicated: result.duplicateRows,
      skipped: result.skippedRows,
      skipReasons: result.skipReasons,
      amountTotalUsd: result.amountTotalUsd,
      overview: datasetOverview(),
      signals: signalCounts(),
    });
  } catch (error) {
    logger.error({ err: error, uploadId }, 'data-assets: commit failed');
    return c.json(
      { error: error instanceof Error ? error.message : '导入失败' },
      400,
    );
  }
});

/** 批次列表 */
dataAssets.get('/batches', (c) => {
  const denied = audit(c, 'GET /api/data/batches');
  if (denied) return denied;
  return c.json({ rows: listBatches() });
});

/** 回滚批次（删明细 + 重算画像） */
dataAssets.post('/batches/:id/rollback', (c) => {
  const denied = requireAdmin(c);
  if (denied) return denied;
  const id = c.req.param('id');
  try {
    const result = rollbackBatch(id);
    return c.json({
      batchId: id,
      deleted: result.deleted,
      status: result.status,
      overview: datasetOverview(),
      signals: signalCounts(),
    });
  } catch (error) {
    return c.json(
      { error: error instanceof Error ? error.message : '回滚失败' },
      404,
    );
  }
});

// ───────────────────────────── 查询 ─────────────────────────────

/** 数据集概况 */
dataAssets.get('/overview', (c) => {
  const denied = audit(c, 'GET /api/data/overview');
  if (denied) return denied;
  return c.json({ ...datasetOverview(), signals: signalCounts() });
});

/** 买家榜 */
dataAssets.get('/buyers', (c) => {
  const denied = audit(c, 'GET /api/data/buyers');
  if (denied) return denied;

  const q = c.req.query('q') ?? '';
  const country = c.req.query('country') ?? '';
  const hs6 = c.req.query('hs6') ?? '';
  const sortRaw = c.req.query('sort') ?? 'amount';
  const sort: BuyerSort =
    sortRaw === 'shipments' || sortRaw === 'recent' ? sortRaw : 'amount';
  const page = Number(c.req.query('page') ?? 1);
  const pageSize = Number(c.req.query('pageSize') ?? 20);

  const result = listBuyers({
    q,
    country,
    hs6,
    sort,
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? pageSize : 20,
  });
  return c.json(result);
});

/**
 * 买家详情（解锁=查看详情，A2 假设）：多席位组织月度配额前置——
 * 免费版 403 无入口；付费版 tryUnlockCustomsBuyer 去重计数（同买家期内
 * 可反复查看不重复计数）；超 30/月 429 引导升级。不扣积分（正交，红线§8.9）。
 */
dataAssets.get('/buyers/:id', (c) => {
  const user = currentUser(c);
  const orgCtx = resolveUserOrg(user.id);
  if (orgCtx) {
    const unlock = tryUnlockCustomsBuyer(orgCtx.org_id, c.req.param('id'), user.id);
    if (!unlock.ok) {
      if (unlock.reason === 'plan_forbidden') {
        // 免费版无海关数据入口（P0-8③：API 403 + 前端导航隐藏双保证）
        return c.json(
          { error: '海关数据为付费版本功能，升级标准版后即可使用' },
          403,
        );
      }
      if (unlock.reason === 'quota_exceeded') {
        try {
          logBillingAudit('org_customs_quota_denied', user.id, null, {
            orgId: orgCtx.org_id,
            buyerId: c.req.param('id'),
            used: unlock.used,
            limit: unlock.limit,
          });
        } catch {
          /* ignore */
        }
        return c.json(
          {
            error: '本月海关解锁额度已用完，可升级版本提升额度',
            used: unlock.used,
            limit: unlock.limit,
          },
          429,
        );
      }
    } else {
      try {
        logBillingAudit('org_customs_unlocked', user.id, null, {
          orgId: orgCtx.org_id,
          buyerId: c.req.param('id'),
          used: unlock.used,
          limit: unlock.limit,
        });
      } catch {
        /* ignore */
      }
    }
  }
  const id = c.req.param('id');
  const denied = audit(c, 'GET /api/data/buyers/:id', id);
  if (denied) return denied;
  const detail = getBuyerDetail(id);
  if (!detail) return c.json({ error: '买家不存在' }, 404);
  return c.json(detail);
});

/** CRM 客户的海关侧画像（无命中返回 matched:false，不是 404） */
dataAssets.get('/customers/:crmId/customs', async (c) => {
  const crmId = c.req.param('crmId');
  const denied = audit(c, 'GET /api/data/customers/:crmId/customs', crmId);
  if (denied) return denied;
  return c.json(await matchCrmCustomer(crmId));
});

/** 额度快照：平台 / 租户 / 当前用户 + 组织海关月度配额（多席位） */
dataAssets.get('/quota', (c) => {
  const user = currentUser(c);
  const snapshot = getQuotaSnapshot({
    userId: user.id,
    tenantId: DEFAULT_TENANT_ID,
  });
  const orgCtx = resolveUserOrg(user.id);
  const customs = orgCtx
    ? {
        month: shanghaiMonthKey(),
        used: customsUsageOf(orgCtx.org_id),
        limit: customsQuotaOf(orgCtx.plan),
        plan: orgCtx.plan,
      }
    : null;
  return c.json({ ...snapshot, tenantId: DEFAULT_TENANT_ID, customs });
});

export default dataAssets;
