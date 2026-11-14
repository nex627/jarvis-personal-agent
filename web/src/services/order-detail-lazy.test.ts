/**
 * T24① 订单详情按需加载（前端 service 层单测）
 *
 * 验证口径：把 DETAIL_PREFETCH_LIMIT 调成 1（只预取第 1 单），
 *  - 第 2 单不在缓存 → 打开详情时才发起 GET /orders/:id
 *  - 命中缓存后重复打开不再发起请求
 *  - 刷新看板会清空缓存（避免里程碑/收款改动后读到旧详情）
 *  - 按需加载的详情按订单 id 隔离，订单之间不串数据
 *  - 详情失败时不写缓存（调用方展示错误 + 重试）
 *  - 按需加载会把该订单单证并入全局单证集合
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn());

vi.mock('../api/client', () => ({
  api: { get: apiGet },
}));

import {
  DETAIL_PREFETCH_LIMIT,
  TRADE_DOCUMENTS,
  buildOrderWithDetail,
  clearOrderDetailCache,
  getCachedOrderDetail,
  hasOrderDetail,
  loadOrderDetailLazy,
  loadTradeBoardFromApi,
  setDetailPrefetchLimitForTest,
} from './trade-order-demo';

const CUSTOMER = { id: 'c1', name: 'Mueller Industries', country: '美国' };

function orderRow(id: string, no: string) {
  return {
    id,
    order_no: no,
    customer_id: 'c1',
    owner_user_id: 'u1',
    status: '执行中',
    currency: 'USD',
    total_amount: 45600,
    delivery_term: 'CIF Houston',
    payment_term: '30% T/T deposit',
    created_at: '2026-10-01T08:00:00.000Z',
    ship_date: '2026-11-20',
    items: JSON.stringify([
      { name: 'WN Flange DN100 PN16 A105', qty: '500', price: 8.5 },
    ]),
  };
}

/** o1（预取命中）/ o2（超出预取上限，需按需加载） */
const ORDERS = [orderRow('o1', 'SO-2026-0001'), orderRow('o2', 'SO-2026-0002')];

function detailBundle(orderId: string) {
  return {
    milestones: [
      { id: `${orderId}-m1`, name: '订舱', status: 'done', planned_at: '2026-10-05' },
      { id: `${orderId}-m2`, name: '生产', status: 'pending', planned_at: '2026-10-20' },
    ],
    receivables: [
      {
        id: `${orderId}-r1`,
        kind: 'plan',
        stage: '定金',
        amount: 13680,
        status: 'paid',
        due_date: '2026-10-15',
      },
      {
        id: `${orderId}-r-actual`,
        kind: 'actual',
        stage: '定金',
        amount: 13680,
        status: 'paid',
        due_date: '2026-10-14',
      },
    ],
    events: [
      { created_at: '2026-10-02', summary: `${orderId} 订单创建`, event_type: 'status' },
    ],
    shipments: [],
    documents: [
      { id: `${orderId}-doc1`, doc_type: '商业发票', status: 'ready', created_at: '2026-10-03' },
    ],
  };
}

function installApiMock(options?: { failDetailFor?: string }) {
  apiGet.mockImplementation(async (path: string) => {
    if (path === '/api/business/crm/customers') return { customers: [CUSTOMER] };
    if (path === '/api/business/inquiries') return { inquiries: [] };
    if (path === '/api/business/quotations') return { quotations: [] };
    if (path === '/api/business/samples') return { samples: [] };
    if (path === '/api/business/orders') return { orders: ORDERS };
    const m = /^\/api\/business\/orders\/([^/]+)$/.exec(path);
    if (m) {
      if (options?.failDetailFor === m[1]) throw new Error('detail boom');
      return detailBundle(m[1]);
    }
    const docs = /^\/api\/business\/orders\/([^/]+)\/documents$/.exec(path);
    if (docs) return { documents: [] };
    throw new Error(`unexpected path ${path}`);
  });
}

function detailRequestCount(orderId: string): number {
  return apiGet.mock.calls.filter(
    ([p]) => p === `/api/business/orders/${orderId}`,
  ).length;
}

beforeEach(() => {
  apiGet.mockReset();
  clearOrderDetailCache();
  // 只预取第 1 单：第 2 单必须走按需加载
  setDetailPrefetchLimitForTest(1);
});

describe('T24① 订单详情按需加载', () => {
  test('默认常量是 30（首屏预取上限，控制并发请求量）', () => {
    expect(DETAIL_PREFETCH_LIMIT).toBe(30);
  });

  test('预取只覆盖前 N 单：第 2 单未命中缓存', async () => {
    installApiMock();
    await loadTradeBoardFromApi('u1');
    expect(hasOrderDetail('o1')).toBe(true);
    expect(hasOrderDetail('o2')).toBe(false);
    // 预取阶段只请求了 o1 的详情
    expect(detailRequestCount('o1')).toBe(1);
    expect(detailRequestCount('o2')).toBe(0);
  });

  test('打开未预取订单 → 触发按需 GET；再次打开命中缓存不重复请求', async () => {
    installApiMock();
    await loadTradeBoardFromApi('u1');

    const bundle = await loadOrderDetailLazy('o2');
    expect(bundle).not.toBeNull();
    expect(detailRequestCount('o2')).toBe(1);
    expect(hasOrderDetail('o2')).toBe(true);

    // 第二次（重复打开同一订单）
    const again = await loadOrderDetailLazy('o2');
    expect(again).toBe(bundle);
    expect(detailRequestCount('o2')).toBe(1); // 不再请求
  });

  test('按需加载后详情视图带里程碑/收款；订单之间不串数据', async () => {
    installApiMock();
    await loadTradeBoardFromApi('u1');
    await loadOrderDetailLazy('o2');

    const o2 = buildOrderWithDetail('o2');
    expect(o2).not.toBeNull();
    const done = o2?.milestones.filter((m) => m.state === 'done').map((m) => m.name);
    expect(done).toEqual(['订舱']);
    expect(o2?.receivables.length).toBe(1); // 只取 plan 行
    expect(o2?.receivables[0].amount).toBe(13680);
    expect(o2?.receivables[0].received).toBe(13680); // actual 行汇总
    // o1 与 o2 里程碑 id 不互相污染
    const o1 = buildOrderWithDetail('o1');
    expect(o1?.milestones.find((m) => m.state === 'done')?.mid).toBe('o1-m1');
    expect(buildOrderWithDetail('nope')).toBeNull();
  });

  test('按需加载把该订单单证并入全局单证集合（单证 Tab 一致）', async () => {
    installApiMock();
    await loadTradeBoardFromApi('u1');
    expect(TRADE_DOCUMENTS.some((d) => d.id === 'o2-doc1')).toBe(false);
    await loadOrderDetailLazy('o2');
    const doc = TRADE_DOCUMENTS.find((d) => d.id === 'o2-doc1');
    expect(doc).toBeTruthy();
    expect(doc?.orderCode).toBe('SO-2026-0002');
  });

  test('刷新看板清空详情缓存（避免改动后读到旧详情）', async () => {
    installApiMock();
    await loadTradeBoardFromApi('u1');
    await loadOrderDetailLazy('o2');
    expect(hasOrderDetail('o2')).toBe(true);

    // 再次刷新（模拟里程碑勾选后的 reloadBoard）
    await loadTradeBoardFromApi('u1');
    expect(hasOrderDetail('o2')).toBe(false); // 按需缓存被清
    expect(hasOrderDetail('o1')).toBe(true); // 预取重新写入
    expect(getCachedOrderDetail('o2')).toBeUndefined();
  });

  test('详情请求失败 → 返回 null 且不写缓存（调用方展示错误+重试）', async () => {
    installApiMock({ failDetailFor: 'o2' });
    await loadTradeBoardFromApi('u1');
    const bundle = await loadOrderDetailLazy('o2');
    expect(bundle).toBeNull();
    expect(hasOrderDetail('o2')).toBe(false);
    // 重试：恢复成功后可再次加载
    installApiMock();
    const retry = await loadOrderDetailLazy('o2');
    expect(retry).not.toBeNull();
    expect(hasOrderDetail('o2')).toBe(true);
  });
});
