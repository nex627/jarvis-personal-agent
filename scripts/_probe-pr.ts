// 探针：验证「订单确认 → 采购申请 + 待办」这条链路本身能不能跑（docs/201 §2.5 / §5）。
// 用一个可识别的假订单（PROBE-199）走一次 ensurePurchaseRequest，打印结果，然后自己清理。
// 跑法：npx tsx scripts/_probe-pr.ts（必须包在 runWithTenant 里，否则 getDb 拒绝连接）。
//
// 2026-11-26：待办已并入 biz_todos（docs/201 §5），这里直接验「写进了 biz_todos
// 且带 source_module='purchase'」，而不是旧的两张表。
import { runWithTenant } from '../src/tenant-context.js';
import { ensurePurchaseRequest } from '../src/services/purchase-request.js';
import { getDb } from '../src/db.js';

const result = runWithTenant('default', () => {
  const out = ensurePurchaseRequest({
    id: 'probe-order-199',
    order_no: 'PROBE-199',
    owner_user_id: 'probe-owner',
    currency: 'USD',
    items: [{ name: 'probe', qty: 1, price: 100 }],
    total_amount: 100,
    ship_date: null,
  });
  const db = getDb();
  const todo = db
    .prepare(
      `select id, owner_user_id, created_by, kind, title, detail, source_module, ref_id, priority, status
         from biz_todos where ref_id = ?`,
    )
    .get(out.pr?.id) as Record<string, unknown> | undefined;
  db.prepare('delete from biz_todos where ref_id = ?').run(out.pr?.id);
  db.prepare("delete from trade_purchase_requests where order_id = 'probe-order-199'").run();
  const left = db
    .prepare("select count(*) n from trade_purchase_requests where order_id = 'probe-order-199'")
    .get() as { n: number };
  const leftTodo = db
    .prepare('select count(*) n from biz_todos where ref_id = ?')
    .get(out.pr?.id) as { n: number };
  return {
    created: out.created,
    prId: out.pr?.id,
    todoFor: out.todoFor,
    todo,
    cleaned: { pr: left.n, todo: leftTodo.n },
  };
});

console.log('RESULT', JSON.stringify(result, null, 1));
