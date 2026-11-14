// 询盘/报价的「单据本体」落在 Odoo（草稿 sale.order）。
//
// 为什么单据放 Odoo、状态机留引擎：
//   - Odoo 里草稿 sale.order 就是报价单，明细结构化、能直接确认成订单、能开票出库；
//   - 但 Odoo 没有「跟进中 / 已丢失 / 待审批」这些外贸内部状态，硬塞只能写进 note，
//     所以业务状态仍由 trade_inquiries / trade_quotations 两列承载（引擎扩展，挂 erp_id）。
//
// 作废口径（2026-11-06 业务决定）：**只作废不删**。
//   Odoo `action_cancel` 保留单据可追溯；已开票 / 已有完成出入库的一律拒绝作废。

import { odooCallKw } from './odoo-client.js';
import { BusinessError, createQuotation, parseOdooId } from './erp-odoo.js';
import { logger } from '../logger.js';

export interface SaleDocRef {
  odooId: number;
  /** Odoo 单号，如 S00093（草稿单也占号） */
  name: string;
  state: string;
}

/** 建一张草稿 sale.order（询盘/报价共用）。返回 Odoo 侧 id 与单号。 */
export async function createDraftSaleDoc(input: {
  partnerId: number;
  currency?: string;
  note?: string;
  lines: Array<Record<string, unknown>>;
  /**
   * 负责人（Odoo `res_users.id`）。由调用方用 `odooUidFor(user.id)` 翻译后传入。
   * 🔴 2026-11-07：不传的话 Odoo 落成引擎 API 账号，负责人映射不到具体人，
   *    「我的」列表就永远分不清是谁的单。
   */
  ownerUid?: number | null;
}): Promise<SaleDocRef> {
  if (!input.lines.length) {
    throw new BusinessError(
      '询盘至少要有一行明细（品名 + 数量）。没有明细的询价没法变成报价单。',
    );
  }
  const out = await createQuotation({
    partner_id: `odoo:${input.partnerId}`,
    currency: input.currency || 'USD',
    notes: input.note || '',
    lines: input.lines,
    ...(input.ownerUid ? { owner_uid: input.ownerUid } : {}),
  });
  const data = out.data as unknown as Record<string, unknown>;
  const odooId = Number(String(data.id ?? '').replace(/^odoo:/, ''));
  if (!odooId) throw new BusinessError('Odoo 没有返回单据 id，询盘未建立');
  logger.info({ odooId }, '[trade-odoo-doc] draft sale.order created');
  return {
    odooId,
    name: String(data.quote_no ?? data.name ?? ''),
    state: 'draft',
  };
}

export interface VoidOutcome {
  state: string;
  warnings: string[];
}

/**
 * 作废一张 sale.order（草稿/已确认都可以）。
 * 拒绝条件：已开票、已有已完成的出入库（那是履约事实，作废会让账断掉）。
 */
export async function voidSaleDoc(
  erpRef: string | null | undefined,
  reason?: string,
): Promise<VoidOutcome> {
  const id = parseOdooId(erpRef ?? '');
  if (id == null) throw new BusinessError('该单据不在 Odoo 里（历史本地单据），只能改本地状态');
  const rows = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['id', 'name', 'state', 'invoice_ids', 'picking_ids', 'delivery_status'],
  })) as Array<{
    id: number;
    name: string;
    state: string;
    invoice_ids: number[];
    picking_ids: number[];
    delivery_status?: string;
  }>;
  if (!rows.length) throw new BusinessError('单据在 Odoo 里不存在（可能已被删除）');
  const so = rows[0];
  const warnings: string[] = [];

  if (so.state === 'cancel') return { state: 'cancel', warnings: ['该单据已是作废状态'] };

  if ((so.invoice_ids ?? []).length) {
    throw new BusinessError(
      `单据 ${so.name} 已开票，不能作废。请先对发票做红冲（或让财务作废发票），再作废订单。`,
    );
  }
  if (['partial', 'started', 'full'].includes(String(so.delivery_status || ''))) {
    throw new BusinessError(`单据 ${so.name} 已发货，不能作废；如需终止请走退货流程`);
  }
  if ((so.picking_ids ?? []).length) {
    const picks = (await odooCallKw('stock.picking', 'read', [so.picking_ids], {
      fields: ['id', 'state'],
    })) as Array<{ id: number; state: string }>;
    if (picks.some((p) => p.state === 'done')) {
      throw new BusinessError(`单据 ${so.name} 已有完成的出入库单，不能作废`);
    }
  }

  await odooCallKw('sale.order', 'action_cancel', [[id]]);
  if (reason) {
    // 作废原因写进 chatter，Odoo 里能直接看到是谁、为什么
    await odooCallKw('sale.order', 'message_post', [[id]], {
      body: `作废原因：${reason}`,
      message_type: 'comment',
    }).catch((e: Error) => {
      warnings.push(`作废原因未能写入 Odoo 备注（${e.message.slice(0, 60)}）`);
    });
  }
  const after = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state'],
  })) as Array<{ state: string }>;
  if (after[0]?.state !== 'cancel') {
    throw new BusinessError(`Odoo 没有接受作废动作（${so.name} 仍为 ${after[0]?.state}）`);
  }
  return { state: 'cancel', warnings };
}

/** 撤销作废：Odoo `action_draft`，回到草稿。 */
export async function restoreSaleDoc(
  erpRef: string | null | undefined,
): Promise<VoidOutcome> {
  const id = parseOdooId(erpRef ?? '');
  if (id == null) throw new BusinessError('该单据不在 Odoo 里，无法撤销作废');
  const rows = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['id', 'name', 'state', 'invoice_ids'],
  })) as Array<{ id: number; name: string; state: string; invoice_ids: number[] }>;
  if (!rows.length) throw new BusinessError('单据在 Odoo 里不存在');
  if (rows[0].state !== 'cancel') {
    return { state: rows[0].state, warnings: ['该单据未被作废，无需恢复'] };
  }
  await odooCallKw('sale.order', 'action_draft', [[id]]);
  const after = (await odooCallKw('sale.order', 'read', [[id]], {
    fields: ['state'],
  })) as Array<{ state: string }>;
  return { state: after[0]?.state ?? 'draft', warnings: [] };
}
