import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Users, Truck, ArrowUpRight } from 'lucide-react';
import { cockpitApi, type CockpitAlerts, type CockpitOwner } from '../services/business-api';

const ZONES = [['上海', 'Asia/Shanghai'], ['伦敦', 'Europe/London'], ['纽约', 'America/New_York'], ['迪拜', 'Asia/Dubai']];
function WorldTimes() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 60000); return () => clearInterval(timer); }, []);
  return <div className="neo-tools-strip">{ZONES.map(([name, timeZone]) => <div key={name}><span>{name}</span><b>{now.toLocaleTimeString('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false })}</b></div>)}
    <div title="当前系统没有统一的实时汇率接口；报价继续使用各单据的汇率。"><span>实时汇率</span><span className="neo-muted">未接入</span></div>
  </div>;
}
function Row({ title, detail, to, label = '查看' }: { title: string; detail: string; to: string; label?: string }) {
  return <Link className="neo-reminder-row" to={to}><span><strong>{title}</strong><small>{detail}</small></span><em>{label}</em><ArrowUpRight size={14} /></Link>;
}
export function NeoBusinessOverview() {
  const [alerts, setAlerts] = useState<CockpitAlerts | null>(null);
  const [owner, setOwner] = useState<CockpitOwner | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    Promise.all([cockpitApi.alerts(), cockpitApi.owner()]).then(([a, o]) => {
      if (cancelled) return;
      setAlerts(a.ok ? a.data : null); setOwner(o.ok ? o.data : null);
      setError([a.ok ? '' : a.error, o.ok ? '' : o.error].filter(Boolean).join('；')); setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);
  return <>
    <div className="nb-overview-heading"><div><h1>经营总览</h1><p className="neo-muted">先处理重要的事，再看业务的进展。</p></div><WorldTimes /></div>
    {error && <p role="alert" className="neo-muted">部分数据暂不可用：{error}</p>}
    <div className="neo-summary-grid">
      <Link to="/crm">今日待跟进<strong>{owner?.today.followups_due_today ?? '—'}</strong><span className="neo-muted">逾期 {owner?.today.followups_overdue ?? '—'} 项</span></Link>
      <Link to="/orders?view=receivables">待收款<strong className="nb-money">{owner ? owner.money.receivable_all.length ? owner.money.receivable_all.map((m) => <span key={m.currency}>{m.currency} {m.amount.toLocaleString()}</span>) : '暂无待收款' : '—'}</strong><span className="neo-muted">按币种分别统计</span></Link>
      <Link to="/orders">执行中订单<strong>{owner?.delivery.orders_open ?? '—'}</strong><span className="neo-muted">延误 {owner?.delivery.orders_delayed ?? '—'} 项</span></Link>
      <Link to="/todo-center">我的待办<strong>{owner?.today.todos_open ?? '—'}</strong><span className="neo-muted">待审批 {owner?.health.pending_approvals ?? '—'} 项</span></Link>
    </div>
    <div className="neo-reminder-grid">
      <section className="neo-note"><header><h2><Users size={18} className="inline mr-2" />客户联系与跟进</h2><Link to="/todo-center">待办中心 →</Link></header>
        <p className="neo-muted">优先处理到期联系、报价和客户回复</p>
        {loading && <p className="neo-muted"><RefreshCw size={14} className="inline animate-spin" /> 正在同步提醒…</p>}
        {alerts?.due_followups.map((c) => <Row key={c.id} title={c.name} detail={`计划跟进 ${c.next_follow_up_at?.slice(0,10) || '待确认'}`} to={`/crm?customer=${encodeURIComponent(c.id)}`} label="客户档案" />)}
        {alerts?.expiring_quotations.map((q) => <Row key={q.id} title={`报价即将到期 · ${q.quotation_no}`} detail={`${q.valid_until?.slice(0,10) || '待确认'} · ${q.currency} ${q.total_amount.toLocaleString()}`} to="/orders?view=quotations" />)}
        {alerts && !alerts.due_followups.length && !alerts.expiring_quotations.length && <p className="neo-muted py-10">目前没有到期跟进或临期报价</p>}
        {!loading && !alerts && <p className="neo-muted py-10">提醒数据暂不可用，请在客户列表中查看。</p>}
      </section>
      <section className="neo-note"><header><h2><Truck size={18} className="inline mr-2" />收款与发货</h2><Link to="/orders">订单中心 →</Link></header>
        <p className="neo-muted">关注逾期回款和延误出运，金额按币种展示</p>
        {loading && <p className="neo-muted">正在同步订单…</p>}
        {alerts?.overdue_receivables.map((r) => <Row key={r.id} title={`待收款 · ${r.order_no}`} detail={`${r.currency} ${r.amount.toLocaleString()} · 到期 ${r.due_date}`} to="/orders?view=receivables" />)}
        {alerts?.delayed_orders.map((o) => <Row key={o.id} title={`出运延误 · ${o.order_no}`} detail={`计划 ${o.ship_date?.slice(0,10) || '待确认'} · ${o.status}`} to="/orders?view=fulfillment" />)}
        {alerts && !alerts.overdue_receivables.length && !alerts.delayed_orders.length && <p className="neo-muted py-10">目前没有逾期回款或延误出运</p>}
        {!loading && !alerts && <p className="neo-muted py-10">订单提醒暂不可用，请在订单中心查看。</p>}
      </section>
    </div>
    {owner && <div className="nb-overview-foot"><Link to="/crm">客户资产 {owner.customers.total} · 公海 {owner.customers.public_pool} · 私海 {owner.customers.private}</Link><Link to="/email-business">近七天邮件 · 发送 {owner.outreach.sent_7d} · 客户回复 {owner.outreach.replied_7d} →</Link></div>}
  </>;
}
