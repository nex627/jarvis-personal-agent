// ERP 数据导入（工作区对话 → agent → IPC → 主进程）
//
// 2026-11-05 新增。背景：用户在对话里说「把这份数据导进 ERP」，Agent 明确回答
// 「我这个会话里没有开放 ERP 的写入工具」——因为当时对话侧只有
// `crm_import_customers` 一个导入工具，而它只写 CRM；ERP 侧（产品/往来单位）
// 在对话里完全无路可走。本文件补上这条路。
//
// 数据一律写 **Odoo**（2026-11-05 起 ERP 域已统一到 Odoo，旧 SQLite 表停用），
// 复用已有的服务层函数，不在这里手写 XML-RPC：
//   · 往来单位 → services/erp-odoo.ts `createPartner`（含同名复用、rank 映射、标签解析）
//   · 产品     → services/erp-odoo-misc.ts `importProducts`（含 SKU 查重、分类/单位解析）
//
// 逐条而不是整批事务：Odoo 没有跨记录事务，强行手动 commit 反而可能留下脏数据。
// 失败只记账，不中断整批 —— 导入 100 条里错 1 条，剩下 99 条应该照样进去。

import { createPartner } from './services/erp-odoo.js';
import { importProducts } from './services/erp-odoo-misc.js';
import { logger } from './logger.js';

export type ErpImportKind = 'partner' | 'product';

export interface ErpImportOptions {
  kind: ErpImportKind;
  /** 是否把往来单位默认建成供应商（kind=partner 时生效；缺省按 supplier） */
  defaultPartnerType?: string;
}

export interface ErpImportRowResult {
  /** 行标识（名称或 SKU），用于回执里指明是哪条失败 */
  key: string;
  ok: boolean;
  /** 成功时的 Odoo 编号说明（partner 给 id，product 给 created/updated） */
  detail?: string;
  error?: string;
}

export interface ErpImportResult {
  kind: ErpImportKind;
  /** 尝试写入的行数 */
  attempted: number;
  /** 成功行数 */
  imported: number;
  /** 失败行数 */
  failed: number;
  /** 前若干条失败原因（给对话直接展示，不必翻日志） */
  errors: string[];
  /** Odoo 侧给出的非致命提醒（如"币种不保存""分类不存在"） */
  warnings: string[];
  rows: ErpImportRowResult[];
}

const MAX_ERRORS_SHOWN = 8;

/**
 * 批量导入 ERP 数据到 Odoo。
 *
 * 入参来自对话里 Agent 解析出的结构化数组，形状对齐前端导入模板：
 *   · partner：{ name, partner_type?, contact_name?, contact_phone?, contact_email?,
 *                address?, country?, tax_no?, tags?, notes? }
 *   · product：{ sku, name, category?, unit?, unit_price?, spec?, 以及各类规格字段… }
 */
export async function importErpData(
  kind: ErpImportKind,
  rows: unknown[],
  opts: ErpImportOptions = { kind },
): Promise<ErpImportResult> {
  const list = Array.isArray(rows) ? rows : [];
  const result: ErpImportResult = {
    kind,
    attempted: list.length,
    imported: 0,
    failed: 0,
    errors: [],
    warnings: [],
    rows: [],
  };

  if (!list.length) {
    result.errors.push('没有可导入的数据行');
    return result;
  }

  if (kind === 'product') {
    // 产品走批量接口（它内部已处理 SKU 查重、分类/单位解析）
    const r = await importProducts(list);
    result.imported = r.inserted + r.updated;
    result.failed = r.skipped.length;
    result.warnings.push(...r.warnings);
    for (const s of r.skipped) {
      if (result.errors.length < MAX_ERRORS_SHOWN) {
        result.errors.push(`${s.sku}：${s.reason}`);
      }
    }
    result.rows = r.skipped.map((s) => ({
      key: s.sku,
      ok: false,
      error: s.reason,
    }));
    logger.info(
      { kind, inserted: r.inserted, updated: r.updated, skipped: r.skipped.length },
      '[erp-import] products done',
    );
    return result;
  }

  // 往来单位：逐条建（createPartner 自带同名复用）
  const defaultType = opts.defaultPartnerType || '供应商';
  for (const raw of list) {
    const row = (raw ?? {}) as Record<string, unknown>;
    const name = String(row.name ?? '').trim();
    if (!name) {
      result.failed += 1;
      if (result.errors.length < MAX_ERRORS_SHOWN) {
        result.errors.push('（未命名条目）：名称必填');
      }
      result.rows.push({ key: '（未命名）', ok: false, error: '名称必填' });
      continue;
    }
    try {
      const out = await createPartner({
        ...row,
        name,
        // 对话里常常只说「导供应商」，没填类型 —— 用默认值补齐，
        // 否则 ranksOf 会按"客户"落库，在供应商页看不到。
        partner_type: String(row.partner_type ?? '').trim() || defaultType,
      });
      result.imported += 1;
      if (out.warnings?.length) result.warnings.push(...out.warnings);
      result.rows.push({
        key: name,
        ok: true,
        detail: String(out.data?.id ?? ''),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.failed += 1;
      if (result.errors.length < MAX_ERRORS_SHOWN) {
        result.errors.push(`${name}：${msg.slice(0, 120)}`);
      }
      result.rows.push({ key: name, ok: false, error: msg.slice(0, 200) });
      logger.warn({ err: msg, name }, '[erp-import] partner row failed');
    }
  }

  // 同一批里可能反复出现同一条提醒（如"币种不保存"），去重后返回
  result.warnings = [...new Set(result.warnings)];
  logger.info(
    { kind, imported: result.imported, failed: result.failed },
    '[erp-import] partners done',
  );
  return result;
}
