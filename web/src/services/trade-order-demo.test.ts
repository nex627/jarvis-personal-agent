import { beforeEach, describe, expect, test, vi } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn());

vi.mock('../api/client', () => ({
  api: { get: apiGet },
}));

import {
  TRADE_DOCUMENTS,
  TRADE_INQUIRIES,
  TRADE_QUOTATIONS,
  loadTradeBoardFromApi,
} from './trade-order-demo';

const CUSTOMER = {
  id: 'c1',
  name: 'NordPipe GmbH',
  country: '德国',
};

const INQUIRY = {
  id: 'i1',
  inquiry_no: 'INQ-2609-001',
  customer_id: 'c1',
  title: 'DN100 止回阀',
  expected_qty: '500 台',
  source: '阿里国际站',
  status: '新建',
  created_at: '2026-09-01T08:00:00.000Z',
  // 后端目前没有这些字段，映射后应显示占位符而不是伪造值。
  priority: '',
  target_price: '',
  incoterm: '',
  delivery_term: '',
};

const QUOTATION = {
  id: 'q1',
  quotation_no: 'QT-2609-001',
  customer_id: 'c1',
  currency: 'USD',
  total_amount: 12000,
  status: '待审批',
  valid_until: '2026-10-01',
  created_at: '2026-09-02T08:00:00.000Z',
};

const ORDER = {
  id: 'o1',
  order_no: 'SO-2609-001',
  customer_id: 'c1',
  owner_user_id: 'u1',
  status: '进行中',
  currency: 'USD',
  total_amount: 12000,
  delivery_term: 'FOB 青岛',
  payment_term: '30% 定金，70% 见提单副本',
  created_at: '2026-09-03T08:00:00.000Z',
  ship_date: '2026-11-01',
  items: '[]',
};

function baseResponses() {
  apiGet.mockImplementation(async (url: string) => {
    if (url === '/api/business/crm/customers')
      return { customers: [CUSTOMER] };
    if (url === '/api/business/inquiries') return { inquiries: [INQUIRY] };
    if (url === '/api/business/quotations')
      return { quotations: [QUOTATION] };
    if (url === '/api/business/samples') return { samples: [] };
    if (url === '/api/business/orders') return { orders: [ORDER] };
    if (url === '/api/business/orders/o1')
      return {
        order: {},
        milestones: [],
        shipments: [],
        receivables: [],
        events: [],
        documents: [],
      };
    throw new Error(`unexpected url: ${url}`);
  });
}

describe('loadTradeBoardFromApi 数据真实性', () => {
  beforeEach(() => {
    apiGet.mockReset();
    baseResponses();
  });

  test('缺失的询盘字段显示占位符，报价成本/毛利不伪造为 0', async () => {
    const result = await loadTradeBoardFromApi('u1');

    expect(result.source).toBe('real');
    expect(TRADE_INQUIRIES[0]).toMatchObject({
      priority: '未设置',
      targetPrice: '—',
      incoterm: '—',
      deliveryTerm: '—',
      source: '阿里国际站',
    });
    expect(TRADE_QUOTATIONS[0]).toMatchObject({
      amount: 12000,
      costAmount: null,
      marginPct: null,
    });
  });

  test('真实订单没有单证时清空示例单证', async () => {
    await loadTradeBoardFromApi('u1');

    expect(TRADE_DOCUMENTS).toEqual([]);
  });

  test('真实单证按订单明细映射，保留真实客户与状态', async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/api/business/crm/customers')
        return { customers: [CUSTOMER] };
      if (url === '/api/business/inquiries') return { inquiries: [INQUIRY] };
      if (url === '/api/business/quotations')
        return { quotations: [QUOTATION] };
      if (url === '/api/business/samples') return { samples: [] };
      if (url === '/api/business/orders') return { orders: [ORDER] };
      if (url === '/api/business/orders/o1')
        return {
          order: {},
          milestones: [],
          shipments: [],
          receivables: [],
          events: [],
          documents: [
            {
              id: 'd1',
              doc_type: '提单',
              status: '齐全',
              created_at: '2026-10-01T08:00:00.000Z',
            },
          ],
        };
      throw new Error(`unexpected url: ${url}`);
    });

    await loadTradeBoardFromApi('u1');

    expect(TRADE_DOCUMENTS).toHaveLength(1);
    expect(TRADE_DOCUMENTS[0]).toMatchObject({
      id: 'd1',
      type: '提单',
      orderCode: 'SO-2609-001',
      customer: 'NordPipe GmbH',
      status: '齐全',
    });
  });
});
