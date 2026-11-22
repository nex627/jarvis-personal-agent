import { useMemo } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Boxes,
  ClipboardList,
  FileText,
  MessageSquare,
  PackageCheck,
  Plus,
  Receipt,
  ShoppingCart,
  TrendingUp,
  Truck,
  Wallet,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import {
  collabTone,
  formatMoney,
  orderTone,
  shipTone,
  todoTone,
  visibleCollabs,
} from '../helpers';
import {
  Card,
  CardHead,
  EmptyState,
  Metric,
  Pill,
  ScopeBanner,
  TableWrap,
} from '../ui';
import { INVENTORY_ALERTS, PIPELINE, REVENUE_TREND } from '../data';

export function DashboardModule({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;

  const activeCollabs = useMemo(
    () =>
      visibleCollabs(view, ctx.collabs).filter(
        (item) => item.status !== '已完成' && item.status !== '已撤回',
      ),
    [ctx.collabs, view],
  );
  const pendingQuotes = activeCollabs.filter(
    (item) => item.options.length > 0 && item.status === '报价待确认',
  );
  const exceptions = ctx.orders.filter(
    (item) => item.shipStatus === '出库异常',
  );
  const revenue = ctx.orders
    .filter((item) => item.status !== '待确认')
    .reduce((sum, item) => sum + item.amount, 0);
  const receivable = ctx.orders.reduce(
    (sum, item) => sum + item.amount * (1 - item.paidRatio),
    0,
  );
  const pendingShip = ctx.orders.filter(
    (item) => item.shipStatus === '待出库' || item.shipStatus === '部分出库',
  );
  const docsPending = ctx.orders.filter(
    (item) => item.docsStatus === '待补充' || item.docsStatus === '制作中',
  );

  const metrics = useMemo(() => {
    if (view.role === 'procurement') {
      return [
        {
          label: '询价处理中',
          value: String(activeCollabs.length),
          hint: '其中 2 条临期',
          tone: 'amber' as const,
          icon: <ClipboardList size={15} />,
          onClick: () => ctx.navigate('orders', 'collab'),
        },
        {
          label: '待提交报价',
          value: String(activeCollabs.filter((item) => item.options.length === 0).length),
          hint: '最早明天 12:00 到期',
          tone: 'red' as const,
          icon: <MessageSquare size={15} />,
          onClick: () => ctx.navigate('orders', 'collab'),
        },
        {
          label: '本月采购额',
          value: formatMoney(286400, true),
          hint: '较上月 +8.2%',
          tone: 'blue' as const,
          icon: <ShoppingCart size={15} />,
          onClick: () => ctx.navigate('purchase'),
        },
        {
          label: '到货待检',
          value: '4',
          hint: '2 条低于安全库存',
          tone: 'bronze' as const,
          icon: <Boxes size={15} />,
          onClick: () => ctx.navigate('purchase', 'inventory'),
        },
        {
          label: '供应商异常',
          value: '1',
          hint: '常州瑞达已暂停',
          tone: 'red' as const,
          icon: <AlertTriangle size={15} />,
          onClick: () => ctx.navigate('purchase', 'suppliers'),
        },
      ];
    }
    if (view.role === 'docs') {
      return [
        {
          label: '待出库订单',
          value: String(pendingShip.length),
          hint: '今天计划 1 单',
          tone: 'amber' as const,
          icon: <PackageCheck size={15} />,
          onClick: () => ctx.navigate('orders', 'shipment'),
        },
        {
          label: '本月已出库',
          value: String(
            ctx.orders.filter(
              (item) =>
                item.shipStatus === '已出库' || item.status === '已完成',
            ).length,
          ),
          hint: '其中 1 单已签收',
          tone: 'green' as const,
          icon: <Truck size={15} />,
          onClick: () => ctx.navigate('orders', 'shipment'),
        },
        {
          label: '单证待补充',
          value: String(docsPending.length),
          hint: '最早 11-23 出库',
          tone: 'red' as const,
          icon: <FileText size={15} />,
          onClick: () => ctx.navigate('orders', 'docs'),
        },
        {
          label: '出库异常',
          value: String(exceptions.length),
          hint: '箱唛信息待确认',
          tone: 'red' as const,
          icon: <AlertTriangle size={15} />,
          onClick: () => ctx.navigate('orders', 'shipment'),
        },
        {
          label: '待回款订单',
          value: String(ctx.orders.filter((item) => item.paidRatio < 1).length),
          hint: '财务口径同源',
          tone: 'blue' as const,
          icon: <Wallet size={15} />,
          onClick: () => ctx.navigate('finance'),
        },
      ];
    }
    return [
      {
        label: '本月销售额',
        value: formatMoney(revenue, true),
        hint: '较上月 +12.8%',
        tone: 'green' as const,
        icon: <TrendingUp size={15} />,
        onClick: () => ctx.navigate('finance'),
      },
      {
        label: '应收待回款',
        value: formatMoney(receivable, true),
        hint: '1 笔已逾期',
        tone: 'blue' as const,
        icon: <Wallet size={15} />,
        onClick: () => ctx.navigate('finance', 'receivables'),
      },
      {
        label: '询价进行中',
        value: String(activeCollabs.length),
        hint: '2 条今天到期',
        tone: 'amber' as const,
        icon: <ClipboardList size={15} />,
        onClick: () => ctx.navigate('orders', 'collab'),
      },
      {
        label: '报价待确认',
        value: String(pendingQuotes.length),
        hint: '需销售确认',
        tone: 'bronze' as const,
        icon: <MessageSquare size={15} />,
        onClick: () => ctx.navigate('orders', 'collab'),
      },
      {
        label: '出库异常',
        value: String(exceptions.length),
        hint: '已生成处理待办',
        tone: 'red' as const,
        icon: <AlertTriangle size={15} />,
        onClick: () => ctx.navigate('orders', 'shipment'),
      },
    ];
  }, [
    activeCollabs,
    ctx,
    docsPending.length,
    exceptions.length,
    pendingQuotes.length,
    pendingShip.length,
    receivable,
    revenue,
    view.role,
  ]);

  const trendFactor =
    view.role === 'admin' ? 1 : view.role === 'manager' ? 0.72 : 0.42;
  const trend = REVENUE_TREND.map((item) => ({
    ...item,
    value: Math.round((item.value * trendFactor) / 1000) * 1000,
  }));
  const maxTrend = Math.max(...trend.map((item) => item.value), 1);

  const pipeline = useMemo(() => {
    if (view.role === 'procurement') {
      return [
        { stage: '待响应', count: 3, amount: 168000 },
        { stage: '询价中', count: 2, amount: 124000 },
        { stage: '待确认', count: 2, amount: 78000 },
        { stage: '已采用', count: 1, amount: 49280 },
        { stage: '已完成', count: 4, amount: 218000 },
      ];
    }
    if (view.role === 'docs') {
      return [
        { stage: '待制单', count: 2, amount: 0 },
        { stage: '制作中', count: 1, amount: 0 },
        { stage: '待出库', count: 2, amount: 0 },
        { stage: '已出库', count: 2, amount: 0 },
        { stage: '已归档', count: 1, amount: 0 },
      ];
    }
    return PIPELINE;
  }, [view.role]);
  const maxPipeline = Math.max(...pipeline.map((item) => item.amount || item.count), 1);

  const scopeText =
    view.role === 'admin'
      ? {
          title: '当前为全公司视角',
          text: '可查看所有客户、订单、询价与成本层数据；权限与成员在设置中集中维护。',
          tone: 'green' as const,
        }
      : view.role === 'manager'
        ? {
            title: `当前数据范围：本团队 · ${view.teamName}`,
            text: '可查看团队成员负责的客户、订单与待办；供应商名称与采购成本始终不可见。',
            tone: 'amber' as const,
          }
        : view.role === 'sales'
          ? {
              title: '当前数据范围：仅本人',
              text: '仅显示李哲负责的客户与订单；采购成本、供应商与团队其他成员数据均不可见。',
              tone: 'amber' as const,
            }
          : view.role === 'procurement'
            ? {
                title: '当前为采购视角',
                text: '可查看询价、供应商与成本层数据；客户联系方式按询价协作需要脱敏展示。',
                tone: 'blue' as const,
              }
            : {
                title: '当前为单证视角',
                text: '可查看订单、出库与单证资料；采购成本、供应商与客户联系方式默认隐藏。',
                tone: 'blue' as const,
              };

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">BUSINESS OVERVIEW</span>
          <h1>
            {view.role === 'admin'
              ? '早上好，张萌'
              : `早上好，${view.name}`}
          </h1>
          <p>
            2026年11月22日 · 周日 · 这是今天需要关注的经营动态与协作事项。
          </p>
        </div>
        <div className="bw-page-actions">
          <button
            type="button"
            className="bw-btn bw-btn-ghost bw-btn-md"
            onClick={() => ctx.navigate('todo')}
          >
            查看全部待办
          </button>
          <button
            type="button"
            className="bw-btn bw-btn-primary bw-btn-md"
            onClick={() => ctx.openNewInquiry()}
          >
            <Plus size={14} />
            发起询价
          </button>
        </div>
      </div>

      <ScopeBanner
        tone={scopeText.tone}
        title={scopeText.title}
        text={scopeText.text}
        action={
          <button
            type="button"
            className="bw-link-btn"
            onClick={() =>
              ctx.openSettings(view.canManagePermissions ? 'permissions' : 'account')
            }
          >
            查看权限说明 →
          </button>
        }
      />

      <div className="bw-metrics">
        {metrics.map((metric) => (
          <Metric key={metric.label} {...metric} />
        ))}
      </div>

      <div className="bw-dash-grid">
        <div className="bw-stack">
          <Card>
            <CardHead
              title={view.role === 'procurement' ? '询价与报价节奏' : '近 7 日成交金额'}
              subtitle={
                view.role === 'procurement'
                  ? '按天统计进入采购处理的询价数量与报价完成情况'
                  : '已确认订单的成交金额，按负责人数据范围汇总'
              }
              action={
                <Pill tone="green" dot>
                  环比 +12.8%
                </Pill>
              }
            />
            <div className="bw-trend">
              {trend.map((item, index) => (
                <div className="bw-trend-col" key={item.day}>
                  <span className="bw-trend-value">
                    {formatMoney(item.value, true)}
                  </span>
                  <div
                    className="bw-trend-bar"
                    style={{
                      height: `${Math.max(8, (item.value / maxTrend) * 126)}px`,
                      opacity: 0.72 + index * 0.04,
                    }}
                  />
                  <span>{item.day}</span>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHead
              title={
                view.role === 'procurement'
                  ? '询价管道'
                  : view.role === 'docs'
                    ? '交付与单证管道'
                    : '商机管道'
              }
              subtitle={
                view.role === 'procurement'
                  ? '按当前采购协作状态汇总'
                  : view.role === 'docs'
                    ? '按订单出库与单证状态汇总'
                    : '按阶段统计在跟商机数量与金额'
              }
              action={
                <button
                  type="button"
                  className="bw-link-btn"
                  onClick={() =>
                    ctx.navigate(view.role === 'docs' ? 'orders' : 'crm')
                  }
                >
                  查看明细
                </button>
              }
            />
            <div className="bw-pipeline">
              {pipeline.map((item) => (
                <div className="bw-pipeline-row" key={item.stage}>
                  <span>{item.stage}</span>
                  <div className="bw-pipeline-bar">
                    <i
                      style={{
                        width: `${Math.max(8, ((item.amount || item.count) / maxPipeline) * 100)}%`,
                      }}
                    />
                  </div>
                  <em>
                    {item.amount ? formatMoney(item.amount, true) : item.count}
                  </em>
                </div>
              ))}
            </div>
          </Card>

          <Card padded={false}>
            <div className="bw-card-pad" style={{ paddingBottom: 4 }}>
              <CardHead
                title="最近订单"
                subtitle="按当前数据范围显示，点击订单查看交付详情"
                action={
                  <button
                    type="button"
                    className="bw-link-btn"
                    onClick={() => ctx.navigate('orders')}
                  >
                    全部订单
                  </button>
                }
              />
            </div>
            <TableWrap>
              <table className="bw-table">
                <thead>
                  <tr>
                    <th>订单</th>
                    <th>客户</th>
                    <th>金额</th>
                    <th>状态</th>
                    <th>交付</th>
                  </tr>
                </thead>
                <tbody>
                  {ctx.orders.slice(0, 4).map((order) => (
                    <tr
                      key={order.id}
                      className="bw-row-click"
                      onClick={() => ctx.openOrder(order.id)}
                    >
                      <td>
                        <span className="bw-cell-strong">{order.no}</span>
                        <span className="bw-cell-sub">
                          {order.date} · {order.ownerName}
                        </span>
                      </td>
                      <td>
                        <span className="bw-cell-title">{order.customer}</span>
                        <span className="bw-cell-sub">{order.items} 项明细</span>
                      </td>
                      <td>
                        <span className="bw-cell-strong">
                          {formatMoney(order.amount)}
                        </span>
                      </td>
                      <td>
                        <Pill tone={orderTone(order.status)}>
                          {order.status}
                        </Pill>
                      </td>
                      <td>
                        <Pill tone={shipTone(order.shipStatus)} dot>
                          {order.shipStatus}
                        </Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Card>
        </div>

        <div className="bw-stack">
          <Card>
            <CardHead
              title="待办与待确认"
              subtitle={`当前有 ${ctx.todos.filter((item) => item.status !== 'done').length} 项未完成`}
              action={
                <button
                  type="button"
                  className="bw-link-btn"
                  onClick={() => ctx.navigate('todo')}
                >
                  全部
                </button>
              }
            />
            <div className="bw-mini-list">
              {ctx.todos
                .filter((item) => item.status !== 'done')
                .slice(0, 4)
                .map((todo) => (
                  <button
                    key={todo.id}
                    type="button"
                    className="bw-mini-row"
                    onClick={() => ctx.openTodo(todo.id)}
                  >
                    <Pill tone={todoTone(todo)}>
                      {todo.kind === 'approval'
                        ? '待审批'
                        : todo.kind === 'notice'
                          ? '通知'
                          : '工作'}
                    </Pill>
                    <div className="bw-mini-main">
                      <span className="bw-mini-title">{todo.title}</span>
                      <span className="bw-mini-sub">
                        {todo.source} · {todo.customer ?? todo.refNo}
                      </span>
                    </div>
                    <div className="bw-mini-side">
                      <Pill tone={todo.priority === 'high' ? 'red' : 'muted'}>
                        {todo.due}
                      </Pill>
                      <small>{todo.ownerName}</small>
                    </div>
                  </button>
                ))}
            </div>
          </Card>

          <Card>
            <CardHead
              title="询价协作"
              subtitle="销售与采购之间的报价协同"
              action={
                <button
                  type="button"
                  className="bw-link-btn"
                  onClick={() => ctx.navigate('orders', 'collab')}
                >
                  进入协作
                </button>
              }
            />
            {activeCollabs.length === 0 ? (
              <EmptyState
                icon={<ClipboardList size={20} />}
                title="暂无进行中的询价"
                text="从客户详情或订单模块发起询价，采购会收到待办。"
                action={
                  <button
                    type="button"
                    className="bw-btn bw-btn-secondary bw-btn-sm"
                    onClick={() => ctx.openNewInquiry()}
                  >
                    发起询价
                  </button>
                }
              />
            ) : (
              <div className="bw-mini-list">
                {activeCollabs.slice(0, 4).map((collab) => (
                  <button
                    key={collab.id}
                    type="button"
                    className="bw-mini-row"
                    onClick={() => ctx.openCollab(collab.id)}
                  >
                    <div className="bw-mini-main">
                      <span className="bw-mini-title">{collab.customer}</span>
                      <span className="bw-mini-sub">
                        {collab.no} · {collab.items.length} 项 ·{' '}
                        {collab.assigneeName}
                      </span>
                    </div>
                    <div className="bw-mini-side">
                      <Pill tone={collabTone(collab.status)} dot>
                        {collab.status}
                      </Pill>
                      <small>{collab.due}</small>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHead
              title="交付与出库动态"
              subtitle="出库只通知，异常才生成待办"
              action={
                <button
                  type="button"
                  className="bw-link-btn"
                  onClick={() => ctx.navigate('orders', 'shipment')}
                >
                  全部
                </button>
              }
            />
            {ctx.shipments.slice(0, 3).map((event) =>
              event.tone === 'red' ? (
                <div className="bw-alert-row" key={event.id}>
                  <span className="bw-alert-icon">
                    <AlertTriangle size={13} />
                  </span>
                  <div>
                    <strong>
                      {event.orderNo} · {event.type}
                    </strong>
                    <p>{event.text}</p>
                  </div>
                </div>
              ) : (
                <button
                  key={event.id}
                  type="button"
                  className="bw-mini-row"
                  onClick={() => ctx.openOrder(event.orderId)}
                >
                  <div className="bw-mini-main">
                    <span className="bw-mini-title">{event.type} · {event.orderNo}</span>
                    <span className="bw-mini-sub">{event.text}</span>
                  </div>
                  <div className="bw-mini-side">
                    {event.read ? null : <Pill tone="blue">未读</Pill>}
                    <small>{event.at}</small>
                  </div>
                </button>
              ),
            )}
          </Card>

          <Card>
            <CardHead
              title={view.role === 'procurement' ? '库存预警' : '报价与库存提醒'}
              subtitle="需要在本周内处理"
              action={<BadgeCheck size={15} color="#a1743a" />}
            />
            {INVENTORY_ALERTS.slice(0, 3).map((alert) => (
              <div className="bw-mini-row" key={alert.id}>
                <span
                  className="bw-metric-icon"
                  style={{ flex: '0 0 27px', marginTop: 1 }}
                >
                  <Boxes size={13} />
                </span>
                <div className="bw-mini-main">
                  <span className="bw-mini-title">{alert.name}</span>
                  <span className="bw-mini-sub">
                    {alert.warehouse} · 库存 {alert.stock} {alert.unit}
                  </span>
                </div>
                <div className="bw-mini-side">
                  <Pill tone="amber">{alert.status}</Pill>
                </div>
              </div>
            ))}
          </Card>

          {view.role !== 'procurement' && view.role !== 'docs' ? (
            <Card>
              <CardHead
                title="快捷入口"
                subtitle="常用业务动作"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 8,
                }}
              >
                {[
                  {
                    icon: <MessageSquare size={14} />,
                    label: '发起询价',
                    onClick: () => ctx.openNewInquiry(),
                  },
                  {
                    icon: <ClipboardList size={14} />,
                    label: '待办中心',
                    onClick: () => ctx.navigate('todo'),
                  },
                  {
                    icon: <PackageCheck size={14} />,
                    label: '交付跟踪',
                    onClick: () => ctx.navigate('orders', 'shipment'),
                  },
                  {
                    icon: <Receipt size={14} />,
                    label: '应收台账',
                    onClick: () => ctx.navigate('finance', 'receivables'),
                  },
                ].map((item) => (
                  <button
                    type="button"
                    className="bw-btn bw-btn-secondary bw-btn-md"
                    key={item.label}
                    onClick={item.onClick}
                    style={{ justifyContent: 'flex-start' }}
                  >
                    {item.icon}
                    {item.label}
                  </button>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
