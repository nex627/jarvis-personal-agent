import { NeoMetricStrip } from './common/NeoModuleNav';
import type { TradeOrder, TradeKpis, getAbnormalOrders, getRecentEvents } from '../services/trade-order-demo';

export function NeoOrderOverview({ kpis, orders, abnormal, events, quoteCount, documentCount, onTab, onOrder }: {
  kpis: TradeKpis; orders: TradeOrder[]; abnormal: ReturnType<typeof getAbnormalOrders>; events: ReturnType<typeof getRecentEvents>;
  quoteCount: number; documentCount: number; onTab: (tab: string) => void; onOrder: (order: TradeOrder) => void;
}) {
  return <div className="nb-order-overview">
    <NeoMetricStrip items={[
      { label: '在途询盘', value: kpis.openInquiries, note: `待报价 ${kpis.pendingQuoteInquiries} 条`, onClick: () => onTab('inquiries') },
      { label: '销售订单', value: orders.length, note: '含已完成与已取消', onClick: () => onTab('orders') },
      { label: '生产中 / 待出运', value: `${kpis.inProduction} / ${kpis.awaitingShipment}`, onClick: () => onTab('fulfillment') },
      { label: '待收款订单', value: kpis.receivableOrders, note: '在回款明细中核对金额', onClick: () => onTab('receivables') },
    ]} />
    <div className="nb-work-queues">
      <section className="nb-operation-panel"><header><div><h2>优先处理</h2><p>先解决影响交付与回款的事项。</p></div><span className="nb-count">{abnormal.length}</span></header>
        {!abnormal.length && <p className="nb-empty">当前没有异常订单</p>}
        {abnormal.map((item) => <button className="nb-action-row" key={item.orderCode} onClick={() => { const order = orders.find((o) => o.code === item.orderCode); if (order) onOrder(order); }}><span className={`nb-state-dot ${item.severity === 'high' ? 'is-warning' : ''}`} /><span><strong>{item.customer}</strong><small>{item.orderCode} · {item.reason}</small></span><em>查看订单 →</em></button>)}
      </section>
      <section className="nb-operation-panel"><header><div><h2>业务交接</h2><p>按当前节点，进入对应业务列表。</p></div></header>
        {[{label:'报价在途',note:'待审批、已批准或已发送',value:quoteCount,tab:'quotations'},{label:'样品进行中',note:'寄出、签收与反馈',value:kpis.samplesInTransit,tab:'samples'},{label:'待补单证',note:'检查报关和收汇所需材料',value:documentCount,tab:'documents'}].map((item) => <button className="nb-action-row" key={item.tab} onClick={() => onTab(item.tab)}><span><strong>{item.label}</strong><small>{item.note}</small></span><b>{item.value}</b><em>→</em></button>)}
      </section>
    </div>
    <section className="nb-operation-panel"><header><div><h2>最近业务动态</h2><p>订单节点与处理记录</p></div></header><div className="nb-event-list">{events.map((event,i) => <div key={`${event.orderCode}-${i}`}><time>{event.date}</time><strong>{event.title}</strong><span>{event.orderCode} · {event.customer}</span></div>)}{!events.length && <p className="nb-empty">暂无业务动态</p>}</div></section>
  </div>;
}
