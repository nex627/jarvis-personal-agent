import { NeoMetricStrip } from './common/NeoModuleNav';
import { ORDER_BUCKETS, countOrderBuckets } from './orders/order-bucket';
import { formatMoney } from '../services/trade-order-demo';
import type { TradeOrder, TradeKpis, getAbnormalOrders, getRecentEvents } from '../services/trade-order-demo';

/**
 * 订单工作台（/orders）—— 对齐原型 `ordersHomePage`：
 *
 *   8 个指标一排 → 左（订单履约看板 + 最近订单）/ 右（优先处理 + 快速入口）
 *
 * 与原型的差异只有两处，都是因为数据模型没有：
 *   1) 第 8 个指标原型是「业务交接待办」，我们没有交接模型，换成同为待办口径的「待补单证」；
 *   2) 右侧「快速开始」原型指向四张新建表单，表单还没做，先指向各自列表。
 */
export function NeoOrderOverview({
  kpis,
  orders,
  abnormal,
  events,
  quoteCount,
  documentCount,
  receivableMoney,
  onTab,
  onOrder,
  onNavigate,
}: {
  kpis: TradeKpis;
  orders: TradeOrder[];
  abnormal: ReturnType<typeof getAbnormalOrders>;
  events: ReturnType<typeof getRecentEvents>;
  quoteCount: number;
  documentCount: number;
  receivableMoney: string;
  onTab: (tab: string) => void;
  onOrder: (order: TradeOrder) => void;
  onNavigate: (path: string) => void;
}) {
  const bucketCounts = countOrderBuckets(orders);
  const spotlight = orders[0];

  return (
    <div className="nb-order-overview">
      <NeoMetricStrip
        columns={8}
        items={[
          {
            label: '在途询盘',
            value: kpis.openInquiries,
            note: `待报价 ${kpis.pendingQuoteInquiries} 条`,
            onClick: () => onTab('inquiries'),
          },
          {
            label: '待报价',
            value: kpis.pendingQuoteInquiries,
            note: '今日需跟进',
            onClick: () => onTab('quotations'),
          },
          {
            label: '在产订单',
            value: kpis.inProduction,
            note: '预计本周完工',
            onClick: () => onTab('orders'),
          },
          {
            label: '待出运',
            value: kpis.awaitingShipment,
            note: '等订舱 / 报关',
            onClick: () => onTab('orders'),
          },
          {
            label: '待收款',
            value: receivableMoney,
            note: `${kpis.receivableOrders} 单在回款中`,
            onClick: () => onNavigate('/finance/receivables'),
          },
          {
            label: '异常订单',
            value: abnormal.length,
            note: '需要立即处理',
            onClick: () => onTab('orders'),
          },
          {
            label: '样品在途',
            value: kpis.samplesInTransit,
            note: '待寄出 / 运输中',
            onClick: () => onTab('samples'),
          },
          {
            label: '待补单证',
            value: documentCount,
            note: '影响报关或收汇',
            onClick: () => onNavigate('/documents'),
          },
        ]}
      />

      <div className="nb-work-queues">
        {/* ── 左栏：履约看板 + 最近订单 ─────────────────────────── */}
        <div className="nb-queue-stack">
          <section className="nb-operation-panel">
            <header>
              <div>
                <h2>订单履约看板</h2>
                <p>当前订单在不同阶段的分布</p>
              </div>
              <button type="button" onClick={() => onNavigate('/orders/sales')}>
                查看订单 →
              </button>
            </header>
            <div className="nb-bucket-grid">
              {ORDER_BUCKETS.map((bucket) => (
                <button
                  key={bucket}
                  type="button"
                  className={`nb-bucket${bucket === '异常' ? ' is-warning' : ''}`}
                  onClick={() => onNavigate('/orders/sales')}
                >
                  <span>{bucket}</span>
                  <strong>{bucketCounts[bucket] ?? 0}</strong>
                  <small>{bucket === '异常' ? '需处理' : '在途'}</small>
                </button>
              ))}
            </div>
            {spotlight ? (
              <div className="nb-node-row">
                <p>节点示例：{spotlight.code}</p>
                <div>
                  {spotlight.milestones.map((node) => (
                    <span
                      key={node.name}
                      className={
                        node.state === 'done'
                          ? 'is-done'
                          : node.state === 'active'
                            ? 'is-active'
                            : ''
                      }
                    >
                      {node.name}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </section>

          <section className="nb-operation-panel">
            <header>
              <div>
                <h2>最近订单</h2>
                <p>按更新时间排序</p>
              </div>
              <button type="button" onClick={() => onNavigate('/orders/sales')}>
                全部订单 →
              </button>
            </header>
            {!orders.length && <p className="nb-empty">还没有订单</p>}
            {orders.slice(0, 4).map((order) => (
              <button
                key={order.id}
                type="button"
                className="nb-order-row"
                onClick={() => onOrder(order)}
              >
                <span>
                  <strong>
                    {order.code} · {order.customer}
                  </strong>
                  <small>
                    {order.incoterm || '—'} · 交期 {order.deliveryDate || '—'} · 负责人{' '}
                    {order.owner || '未分配'}
                  </small>
                </span>
                <span>
                  <b>{formatMoney(order.totalAmount, order.currency)}</b>
                  <em>{order.status}</em>
                </span>
              </button>
            ))}
          </section>
        </div>

        {/* ── 右栏：优先处理 + 快速入口 ─────────────────────────── */}
        <div className="nb-queue-stack">
          <section className="nb-operation-panel">
            <header>
              <div>
                <h2>优先处理</h2>
                <p>先解决影响交付与回款的事项。</p>
              </div>
              <span className="nb-count">{abnormal.length}</span>
            </header>
            {!abnormal.length && <p className="nb-empty">当前没有异常订单</p>}
            {abnormal.map((item) => (
              <button
                className="nb-action-row"
                key={item.orderCode}
                onClick={() => {
                  const order = orders.find((o) => o.code === item.orderCode);
                  if (order) onOrder(order);
                }}
              >
                <span className={`nb-state-dot ${item.severity === 'high' ? 'is-warning' : ''}`} />
                <span>
                  <strong>{item.customer}</strong>
                  <small>
                    {item.orderCode} · {item.reason}
                  </small>
                </span>
                <em>查看订单 →</em>
              </button>
            ))}
          </section>

          <section className="nb-operation-panel">
            <header>
              <div>
                <h2>快速入口</h2>
                <p>从一条新需求开始</p>
              </div>
            </header>
            <div className="nb-quick-grid">
              {[
                { label: '询盘管理', hint: '登记与分配询盘', to: '/orders/inquiries' },
                { label: '报价管理', hint: '报价与审批', to: '/orders/quotes' },
                { label: '销售订单', hint: '订单全流程', to: '/orders/sales' },
                { label: '客户列表', hint: '找客户与联系人', to: '/crm/customers' },
              ].map((entry) => (
                <button
                  key={entry.label}
                  type="button"
                  onClick={() => onNavigate(entry.to)}
                >
                  <strong>{entry.label}</strong>
                  <small>{entry.hint}</small>
                </button>
              ))}
            </div>
            <div className="nb-quick-foot">
              <span>报价在途 {quoteCount}</span>
              <span>待补单证 {documentCount}</span>
            </div>
          </section>
        </div>
      </div>

      <section className="nb-operation-panel">
        <header>
          <div>
            <h2>最近业务动态</h2>
            <p>订单节点与处理记录</p>
          </div>
        </header>
        <div className="nb-event-list">
          {events.map((event, i) => (
            <div key={`${event.orderCode}-${i}`}>
              <time>{event.date}</time>
              <strong>{event.title}</strong>
              <span>
                {event.orderCode} · {event.customer}
              </span>
            </div>
          ))}
          {!events.length && <p className="nb-empty">暂无业务动态</p>}
        </div>
      </section>
    </div>
  );
}
