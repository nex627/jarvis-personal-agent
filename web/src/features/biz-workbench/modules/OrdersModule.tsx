import { useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  FileText,
  PackageCheck,
  Plus,
  Search,
  Truck,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { Order, Todo } from '../types';
import {
  collabTone,
  formatMoney,
  orderTone,
  shipTone,
  visibleCollabs,
  visibleOrders,
  visibleShipments,
} from '../helpers';
import {
  Avatar,
  Card,
  CardHead,
  Drawer,
  EmptyState,
  Metric,
  Pill,
  ProgressBar,
  ScopeBanner,
  TableWrap,
} from '../ui';

export function OrdersModule({ ctx, sub }: { ctx: WorkbenchCtx; sub: string }) {
  if (sub === 'collab') return <CollabList ctx={ctx} />;
  if (sub === 'shipment') return <ShipmentBoard ctx={ctx} />;
  if (sub === 'docs') return <DocsBoard ctx={ctx} />;
  return <OrderList ctx={ctx} />;
}

/* ── 订单列表 ─────────────────────────────────────────────────────────── */

function OrderList({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('all');

  const orders = visibleOrders(view, ctx.orders);
  const filtered = orders.filter((item) => {
    if (status !== 'all' && item.status !== status) return false;
    if (!keyword.trim()) return true;
    const q = keyword.trim().toLowerCase();
    return [item.no, item.customer, item.ownerName, item.tracking ?? '']
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  const total = orders.reduce((sum, item) => sum + item.amount, 0);
  const pendingShip = orders.filter(
    (item) => item.shipStatus === '待出库' || item.shipStatus === '部分出库',
  ).length;
  const exceptions = orders.filter((item) => item.shipStatus === '出库异常').length;
  const docsPending = orders.filter(
    (item) => item.docsStatus === '待补充' || item.docsStatus === '制作中',
  ).length;

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">ORDER & DELIVERY</span>
          <h1>订单与交付</h1>
          <p>
            订单、生产进度、出库与单证在同一条交付链上；出库只发通知，异常才生成处理待办。
          </p>
        </div>
        <div className="bw-page-actions">
          <button
            type="button"
            className="bw-btn bw-btn-secondary bw-btn-md"
            onClick={() => ctx.navigate('orders', 'shipment')}
          >
            <Truck size={14} />
            出库与物流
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
        title={
          view.role === 'admin'
            ? '全公司订单视角'
            : view.role === 'manager'
              ? `本团队订单 · ${view.teamName}`
              : view.role === 'sales'
                ? '仅本人负责的订单'
                : view.role === 'docs'
                  ? '单证与出库视角'
                  : '采购协同视角'
        }
        text={
          view.canSeeCost
            ? '可查看订单与交付全量信息；采购成本仍在采购模块内单独管控。'
            : '仅展示订单销售金额与交付状态；采购成本、供应商名称不对当前角色开放。'
        }
        tone={view.role === 'admin' ? 'green' : 'blue'}
      />

      <div className="bw-metrics">
        <Metric
          label="当前订单金额"
          value={formatMoney(total, true)}
          hint={`${orders.length} 个订单`}
          tone="blue"
          icon={<ClipboardList size={15} />}
        />
        <Metric
          label="待出库"
          value={String(pendingShip)}
          hint="含部分出库"
          tone="amber"
          icon={<PackageCheck size={15} />}
          onClick={() => ctx.navigate('orders', 'shipment')}
        />
        <Metric
          label="出库异常"
          value={String(exceptions)}
          hint="已生成处理待办"
          tone="red"
          icon={<AlertTriangle size={15} />}
          onClick={() => ctx.navigate('orders', 'shipment')}
        />
        <Metric
          label="单证待处理"
          value={String(docsPending)}
          hint="制作中与待补充"
          tone="bronze"
          icon={<FileText size={15} />}
          onClick={() => ctx.navigate('orders', 'docs')}
        />
      </div>

      <div className="bw-toolbar">
        <div className="bw-search">
          <Search size={14} />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索订单号、客户或运单号"
            aria-label="搜索订单"
          />
        </div>
        <select
          className="bw-select"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="按订单状态筛选"
        >
          <option value="all">全部状态</option>
          <option value="待确认">待确认</option>
          <option value="生产中">生产中</option>
          <option value="待出库">待出库</option>
          <option value="已出库">已出库</option>
          <option value="已完成">已完成</option>
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">{filtered.length} 条</Pill>
      </div>

      <div className="bw-card">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<ClipboardList size={20} />}
            title="当前范围内没有订单"
            text="切换状态筛选，或确认当前账号的数据范围。"
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>订单</th>
                  <th>客户 / 负责人</th>
                  <th>金额</th>
                  <th>交付进度</th>
                  <th>出库</th>
                  <th>单证</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((order) => (
                  <tr
                    key={order.id}
                    className="bw-row-click"
                    onClick={() => ctx.openOrder(order.id)}
                  >
                    <td>
                      <div className="bw-cell-main">
                        <span className="bw-doc-icon">
                          <ClipboardList size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{order.no}</span>
                          <span className="bw-cell-sub">
                            {order.date} · {order.items} 项
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-strong">{order.customer}</span>
                      <span className="bw-cell-sub">{order.ownerName}</span>
                    </td>
                    <td>
                      <span className="bw-cell-strong">
                        {formatMoney(order.amount)}
                      </span>
                      <span className="bw-cell-sub">
                        已收 {Math.round(order.paidRatio * 100)}%
                      </span>
                    </td>
                    <td style={{ minWidth: 120 }}>
                      <div className="bw-cell-main" style={{ gap: 8 }}>
                        <ProgressBar
                          value={order.progress}
                          tone={
                            order.shipStatus === '出库异常'
                              ? 'red'
                              : order.progress >= 90
                                ? 'green'
                                : 'blue'
                          }
                          label={`交付进度 ${order.progress}%`}
                        />
                        <span className="bw-cell-muted">{order.progress}%</span>
                      </div>
                    </td>
                    <td>
                      <Pill tone={shipTone(order.shipStatus)}>
                        {order.shipStatus}
                      </Pill>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{order.docsStatus}</span>
                    </td>
                    <td>
                      <Pill tone={orderTone(order.status)} dot>
                        {order.status}
                      </Pill>
                    </td>
                    <td className="bw-cell-actions">
                      <button
                        type="button"
                        className="bw-link-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          ctx.openOrder(order.id);
                        }}
                      >
                        查看
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </>
  );
}

/* ── 询价协作列表 ─────────────────────────────────────────────────────── */

function CollabList({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('all');

  const collabs = visibleCollabs(view, ctx.collabs);
  const filtered = collabs.filter((item) => {
    if (status !== 'all' && item.status !== status) return false;
    if (!keyword.trim()) return true;
    const q = keyword.trim().toLowerCase();
    return [item.no, item.customer, item.requesterName, item.assigneeName]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  const counts = {
    waiting: collabs.filter((item) => item.status === '待采购响应').length,
    working: collabs.filter((item) => item.status === '采购处理中').length,
    quoting: collabs.filter((item) => item.status === '报价待确认').length,
    adopted: collabs.filter(
      (item) => item.status === '已采用' || item.status === '已完成',
    ).length,
  };

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">INQUIRY COLLABORATION</span>
          <h1>询价协作</h1>
          <p>
            销售提交询价，采购回填多供应商方案；销售只看到匿名方案与建议销售价，成本与供应商始终隐藏。
          </p>
        </div>
        <div className="bw-page-actions">
          {view.role !== 'procurement' && view.role !== 'docs' ? (
            <button
              type="button"
              className="bw-btn bw-btn-primary bw-btn-md"
              onClick={() => ctx.openNewInquiry()}
            >
              <Plus size={14} />
              发起询价
            </button>
          ) : (
            <Pill tone="blue">成本层 · 仅采购与管理员可见</Pill>
          )}
        </div>
      </div>

      <ScopeBanner
        title={
          view.role === 'procurement'
            ? '采购视角 · 可查看供应商与成本层'
            : view.role === 'sales'
              ? '销售视角 · 仅本人发起的询价'
              : view.role === 'manager'
                ? `销售主管视角 · ${view.teamName} 的询价`
                : '协作视角 · 只读'
        }
        text={
          view.canSeeCost
            ? '报价采用成本层 / 可售层双轨；供应商方案按 A/B/C 编号，改价会生成新版本并通知销售。'
            : '供应商名称、采购成本与毛利不进入销售视图；销售只能看到方案编号、交期、MOQ、建议销售价与最低销售价。'
        }
        tone={view.canSeeCost ? 'green' : 'amber'}
      />

      <div className="bw-scope-cards" style={{ marginBottom: 14 }}>
        {[
          { label: '待采购响应', value: counts.waiting, hint: '采购收到待办' },
          { label: '采购处理中', value: counts.working, hint: '询价 / 比价' },
          { label: '报价待确认', value: counts.quoting, hint: '销售需确认' },
          { label: '已采用 / 完成', value: counts.adopted, hint: '可生成销售报价' },
        ].map((item) => (
          <div className="bw-scope-card" key={item.label}>
            <span>{item.label}</span>
            <strong>{item.value}</strong>
            <small>{item.hint}</small>
          </div>
        ))}
      </div>

      <div className="bw-toolbar">
        <div className="bw-search">
          <Search size={14} />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索询价单号、客户或经办人"
            aria-label="搜索询价"
          />
        </div>
        <select
          className="bw-select"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="按询价状态筛选"
        >
          <option value="all">全部状态</option>
          <option value="待采购响应">待采购响应</option>
          <option value="采购处理中">采购处理中</option>
          <option value="报价待确认">报价待确认</option>
          <option value="已采用">已采用</option>
          <option value="已完成">已完成</option>
          <option value="已撤回">已撤回</option>
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">{filtered.length} 条</Pill>
      </div>

      <div className="bw-card">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<ClipboardList size={20} />}
            title="当前没有询价"
            text="销售可以从客户详情或待办中心发起询价。"
            action={
              view.role !== 'procurement' && view.role !== 'docs' ? (
                <button
                  type="button"
                  className="bw-btn bw-btn-primary bw-btn-md"
                  onClick={() => ctx.openNewInquiry()}
                >
                  发起询价
                </button>
              ) : undefined
            }
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>询价单</th>
                  <th>客户</th>
                  <th>发起 / 采购</th>
                  <th>明细</th>
                  <th>版本</th>
                  <th>截止</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((collab) => (
                  <tr
                    key={collab.id}
                    className="bw-row-click"
                    onClick={() => ctx.openCollab(collab.id)}
                  >
                    <td>
                      <div className="bw-cell-main">
                        <span className="bw-doc-icon">
                          <ClipboardList size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{collab.no}</span>
                          <span className="bw-cell-sub">{collab.createdAt}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-strong">{collab.customer}</span>
                      <span className="bw-cell-sub">
                        {collab.items.length} 项 · {collab.items[0]?.name ?? ''}
                      </span>
                    </td>
                    <td>
                      <div className="bw-cell-main">
                        <Avatar name={collab.requesterName} size={22} />
                        <span>{collab.requesterName}</span>
                      </div>
                      <span className="bw-cell-sub">
                        采购 {collab.assigneeName}
                      </span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">
                        {collab.items.length} 项
                      </span>
                      <span className="bw-cell-sub">
                        {collab.options.length
                          ? `${collab.options.length} 个方案`
                          : '待回价'}
                      </span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">
                        {collab.versions.length
                          ? collab.versions[collab.versions.length - 1].version
                          : 'V1'}
                      </span>
                    </td>
                    <td>
                      <span
                        className="bw-cell-muted"
                        style={{
                          color:
                            collab.due.includes('今天') &&
                            collab.status !== '已完成'
                              ? 'var(--bw-red)'
                              : undefined,
                        }}
                      >
                        {collab.due}
                      </span>
                    </td>
                    <td>
                      <Pill tone={collabTone(collab.status)} dot>
                        {collab.status}
                      </Pill>
                    </td>
                    <td className="bw-cell-actions">
                      <button
                        type="button"
                        className="bw-link-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          ctx.openCollab(collab.id);
                        }}
                      >
                        {view.role === 'procurement' ? '处理报价' : '查看方案'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </>
  );
}

/* ── 出库与物流 ───────────────────────────────────────────────────────── */

function ShipmentBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const shipments = visibleShipments(view, ctx.shipments);
  const orders = visibleOrders(view, ctx.orders);
  const pending = orders.filter(
    (item) =>
      item.shipStatus === '待出库' ||
      item.shipStatus === '部分出库' ||
      item.shipStatus === '出库异常',
  );
  const exceptions = orders.filter((item) => item.shipStatus === '出库异常');

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">SHIPMENT & LOGISTICS</span>
          <h1>出库与物流</h1>
          <p>
            仓库完成出库后自动通知对应销售；销售只需阅读，无需确认。异常才会生成处理待办。
          </p>
        </div>
      </div>

      {exceptions.length ? (
        <ScopeBanner
          tone="amber"
          title={`${exceptions.length} 个订单存在出库异常`}
          text="异常订单已暂停装柜并生成处理待办；补齐资料后可恢复出库，处理过程写入时间线。"
          action={
            <button
              type="button"
              className="bw-link-btn"
              onClick={() => ctx.navigate('todo')}
            >
              前往待办中心 →
            </button>
          }
        />
      ) : (
        <ScopeBanner
          title="出库通知为单向通知"
          text="销售与销售主管阅读通知即可，不设置“确认出库”动作；异常由单证与仓库协同处理。"
          tone="blue"
        />
      )}

      <div className="bw-split">
        <Card padded={false}>
          <div style={{ padding: '18px 18px 0' }}>
            <CardHead
              title="出库动态"
              subtitle={`${shipments.filter((item) => !item.read).length} 条未读`}
              action={<Pill tone="blue">仅通知</Pill>}
            />
          </div>
          <div style={{ padding: '0 18px 16px' }}>
            {shipments.length === 0 ? (
              <EmptyState
                icon={<Truck size={20} />}
                title="当前范围内没有出库动态"
                text="新的出库通知与异常提醒会出现在这里。"
              />
            ) : (
              <div className="bw-doc-list">
                {shipments.map((event) => (
                  <div className="bw-doc-item" key={event.id}>
                    <span
                      className="bw-doc-icon"
                      style={{
                        background:
                          event.tone === 'red'
                            ? 'var(--bw-red-bg)'
                            : event.tone === 'green'
                              ? 'var(--bw-green-bg)'
                              : 'var(--bw-blue-bg)',
                        color:
                          event.tone === 'red'
                            ? 'var(--bw-red)'
                            : event.tone === 'green'
                              ? 'var(--bw-green)'
                              : 'var(--bw-blue)',
                      }}
                    >
                      {event.type === '异常提醒' ? (
                        <AlertTriangle size={13} />
                      ) : event.type === '已签收' ? (
                        <CheckCircle2 size={13} />
                      ) : (
                        <Truck size={13} />
                      )}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong>
                        {event.orderNo}
                        {!event.read ? (
                          <i
                            style={{
                              display: 'inline-block',
                              width: 5,
                              height: 5,
                              marginLeft: 6,
                              borderRadius: '50%',
                              background: 'var(--bw-red)',
                              verticalAlign: 'middle',
                            }}
                          />
                        ) : null}
                      </strong>
                      <span>
                        {event.at} · {event.type}
                      </span>
                      <span>{event.text}</span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        alignItems: 'flex-end',
                        flex: '0 0 auto',
                      }}
                    >
                      <button
                        type="button"
                        className="bw-link-btn"
                        onClick={() => ctx.openOrder(event.orderId)}
                      >
                        查看订单
                      </button>
                      {!event.read ? (
                        <button
                          type="button"
                          className="bw-link-btn"
                          style={{ color: 'var(--bw-soft)' }}
                          onClick={() => {
                            ctx.markShipmentRead(event.id);
                            toast.success('已标记为已读', {
                              description: `${event.orderNo} · ${event.type}`,
                            });
                          }}
                        >
                          标记已读
                        </button>
                      ) : (
                        <span
                          style={{
                            color: 'var(--bw-soft)',
                            fontSize: 9,
                          }}
                        >
                          已读
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>

        <Card padded={false}>
          <div style={{ padding: '18px 18px 0' }}>
            <CardHead
              title="待出库订单"
              subtitle={`${pending.length} 个订单等待或正在出库`}
              action={<Pill tone="amber">交付跟进</Pill>}
            />
          </div>
          {pending.length === 0 ? (
            <EmptyState
              icon={<PackageCheck size={20} />}
              title="暂无待出库订单"
              text="所有订单均已完成出库或尚未进入出库阶段。"
            />
          ) : (
            <TableWrap>
              <table className="bw-table">
                <thead>
                  <tr>
                    <th>订单</th>
                    <th>客户</th>
                    <th>计划出库</th>
                    <th>单证</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {pending.map((order) => (
                    <tr
                      key={order.id}
                      className="bw-row-click"
                      onClick={() => ctx.openOrder(order.id)}
                    >
                      <td>
                        <span className="bw-cell-title">{order.no}</span>
                        <span className="bw-cell-sub">{order.ownerName}</span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{order.customer}</span>
                      </td>
                      <td>
                        <span
                          className="bw-cell-muted"
                          style={{
                            color:
                              order.shipStatus === '出库异常'
                                ? 'var(--bw-red)'
                                : undefined,
                          }}
                        >
                          {order.plannedShip}
                        </span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">
                          {order.docsStatus}
                        </span>
                      </td>
                      <td>
                        <Pill tone={shipTone(order.shipStatus)}>
                          {order.shipStatus}
                        </Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      </div>
    </>
  );
}

/* ── 单证资料 ─────────────────────────────────────────────────────────── */

function DocsBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const orders = visibleOrders(view, ctx.orders);
  const [filter, setFilter] = useState('all');
  const filtered = orders.filter(
    (item) => filter === 'all' || item.docsStatus === filter,
  );

  const pending = orders.filter(
    (item) => item.docsStatus === '待补充' || item.docsStatus === '制作中',
  ).length;

  const createTodo = (order: Order) => {
    const todo: Todo = {
      id: `td-doc-${order.id}-${Date.now()}`,
      kind: 'work',
      title: `补齐 ${order.customer} 的单证资料`,
      summary: `${order.no} 当前单证状态为“${order.docsStatus}”，请补齐资料后同步仓库恢复出库。`,
      source: '单证资料',
      refNo: order.no,
      customer: order.customer,
      ownerId: view.userId,
      ownerName: view.name,
      teamId: view.teamId,
      priority: 'high',
      due: '今天 18:00',
      status: 'open',
      read: false,
      orderId: order.id,
      createdAt: '刚刚',
      timeline: [{ at: '刚刚', text: `${view.name} 创建单证补交待办。` }],
    };
    ctx.addTodo(todo);
    toast.success('已创建单证补交待办', {
      description: `${order.no} · 已进入我的工作`,
    });
  };

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">DOCUMENT PACKAGE</span>
          <h1>单证资料</h1>
          <p>
            单证按订单归档，与出库节点联动；资料缺失会阻断出库，但不会向销售暴露采购成本。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone={pending ? 'amber' : 'green'}>
            {pending ? `${pending} 个订单待补充` : '单证齐套'}
          </Pill>
        </div>
      </div>

      <ScopeBanner
        title="单证资料按订单与角色授权"
        text={
          view.role === 'docs'
            ? '单证部可查看订单交付资料与出库节点，采购成本、供应商与销售毛利默认隐藏。'
            : '可查看当前数据范围内的订单单证状态；文件操作会写入审计记录。'
        }
        tone="blue"
      />

      <div className="bw-toolbar">
        <select
          className="bw-select"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          aria-label="按单证状态筛选"
        >
          <option value="all">全部单证状态</option>
          <option value="未开始">未开始</option>
          <option value="制作中">制作中</option>
          <option value="待补充">待补充</option>
          <option value="已归档">已归档</option>
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">{filtered.length} 个订单</Pill>
      </div>

      <div className="bw-card">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<FileText size={20} />}
            title="当前没有符合条件的单证任务"
            text="调整筛选条件，或等待新的出库计划进入单证环节。"
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>订单</th>
                  <th>客户</th>
                  <th>出库状态</th>
                  <th>计划出库</th>
                  <th>单证状态</th>
                  <th>负责人</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((order) => (
                  <tr
                    key={order.id}
                    className="bw-row-click"
                    onClick={() => ctx.openOrder(order.id)}
                  >
                    <td>
                      <div className="bw-cell-main">
                        <span className="bw-doc-icon">
                          <FileText size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{order.no}</span>
                          <span className="bw-cell-sub">
                            {order.items} 项 · {order.date}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{order.customer}</span>
                    </td>
                    <td>
                      <Pill tone={shipTone(order.shipStatus)}>
                        {order.shipStatus}
                      </Pill>
                    </td>
                    <td>
                      <span className="bw-cell-muted">
                        {order.plannedShip}
                      </span>
                    </td>
                    <td>
                      <Pill
                        tone={
                          order.docsStatus === '已归档'
                            ? 'green'
                            : order.docsStatus === '待补充'
                              ? 'red'
                              : order.docsStatus === '制作中'
                                ? 'amber'
                                : 'muted'
                        }
                      >
                        {order.docsStatus}
                      </Pill>
                    </td>
                    <td>
                      <div className="bw-cell-main">
                        <Avatar name={order.ownerName} size={22} />
                        <span>{order.ownerName}</span>
                      </div>
                    </td>
                    <td className="bw-cell-actions">
                      {order.docsStatus === '待补充' ? (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            createTodo(order);
                          }}
                        >
                          创建补交待办
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            ctx.openOrder(order.id);
                          }}
                        >
                          查看资料
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </>
  );
}

/* ── 订单详情抽屉 ─────────────────────────────────────────────────────── */

export function OrderDrawer({
  order,
  ctx,
  onClose,
}: {
  order: Order;
  ctx: WorkbenchCtx;
  onClose: () => void;
}) {
  const relatedCollabs = ctx.collabs.filter(
    (item) => item.customerId === order.customerId,
  );
  const relatedShipments = ctx.shipments.filter(
    (item) => item.orderId === order.id,
  );

  const steps = [
    {
      label: '订单确认',
      done: true,
      current: order.status === '待确认',
      text: `下单 ${order.date}`,
    },
    {
      label: '生产 / 备货',
      done: ['生产中', '待出库', '已出库', '已完成'].includes(order.status),
      current: order.status === '生产中',
      text: `进度 ${order.progress}%`,
    },
    {
      label: '出库',
      done: ['已出库', '已完成'].includes(order.status),
      current:
        order.status === '待出库' || order.shipStatus === '部分出库',
      text: order.tracking ?? `计划 ${order.plannedShip}`,
    },
    {
      label: '已签收',
      done: order.status === '已完成',
      current: order.status === '已出库',
      text: order.status === '已完成' ? '客户已签收' : '等待物流签收',
    },
  ];

  const resolveException = () => {
    ctx.updateOrder(order.id, {
      shipStatus: '待出库',
      exception: undefined,
      docsStatus: '制作中',
    });
    relatedShipments
      .filter((event) => !event.read)
      .forEach((event) => ctx.markShipmentRead(event.id));
    toast.success('异常已标记为处理完成', {
      description: `${order.no} 已恢复待出库，单证进入制作中。`,
    });
  };

  const createDocsTodo = () => {
    ctx.addTodo({
      id: `td-order-doc-${order.id}-${Date.now()}`,
      kind: 'work',
      title: `补齐 ${order.no} 的单证资料`,
      summary: `${order.customer} 的单证当前为“${order.docsStatus}”，请在出库前完成资料补齐。`,
      source: '单证资料',
      refNo: order.no,
      customer: order.customer,
      ownerId: ctx.view.userId,
      ownerName: ctx.view.name,
      teamId: ctx.view.teamId,
      priority: 'high',
      due: '今天 18:00',
      status: 'open',
      read: false,
      orderId: order.id,
      createdAt: '刚刚',
      timeline: [{ at: '刚刚', text: '创建单证补交待办。' }],
    });
    toast.success('已创建单证补交待办', {
      description: '可在待办中心 → 我的工作中查看。',
    });
  };

  return (
    <Drawer
      title={`订单 ${order.no}`}
      subtitle={`${order.customer} · ${order.ownerName} 负责`}
      onClose={onClose}
      width={720}
      footer={
        <>
          <button
            type="button"
            className="bw-btn bw-btn-ghost bw-btn-md"
            onClick={onClose}
          >
            关闭
          </button>
          {order.shipStatus === '出库异常' ? (
            <button
              type="button"
              className="bw-btn bw-btn-danger bw-btn-md"
              onClick={resolveException}
            >
              <AlertTriangle size={13} />
              标记异常已处理
            </button>
          ) : null}
          {order.docsStatus === '待补充' ? (
            <button
              type="button"
              className="bw-btn bw-btn-secondary bw-btn-md"
              onClick={createDocsTodo}
            >
              <FileText size={13} />
              创建补交待办
            </button>
          ) : null}
          <button
            type="button"
            className="bw-btn bw-btn-primary bw-btn-md"
            onClick={() => ctx.openNewInquiry(order.customer)}
          >
            <Plus size={13} />
            发起询价
          </button>
        </>
      }
    >
      <div className="bw-detail-meta" style={{ marginTop: 0 }}>
        <Pill tone={orderTone(order.status)} dot>
          {order.status}
        </Pill>
        <Pill tone={shipTone(order.shipStatus)}>
          出库：{order.shipStatus}
        </Pill>
        <Pill
          tone={
            order.docsStatus === '已归档'
              ? 'green'
              : order.docsStatus === '待补充'
                ? 'red'
                : 'amber'
          }
        >
          单证：{order.docsStatus}
        </Pill>
        <span style={{ color: 'var(--bw-soft)', fontSize: 10 }}>
          {order.date} 下单 · {order.items} 项明细
        </span>
      </div>

      {order.shipStatus === '出库异常' ? (
        <div className="bw-permission-note" style={{ marginBottom: 14 }}>
          <AlertTriangle size={14} />
          {order.exception ?? '该订单出库异常，请补齐资料后恢复装柜。'}
        </div>
      ) : null}

      <div className="bw-info-grid">
        <div className="bw-info-item">
          <span>订单金额</span>
          <strong>{formatMoney(order.amount)}</strong>
        </div>
        <div className="bw-info-item">
          <span>已收比例</span>
          <strong>{Math.round(order.paidRatio * 100)}%</strong>
        </div>
        <div className="bw-info-item">
          <span>计划出库</span>
          <strong>{order.plannedShip}</strong>
        </div>
        <div className="bw-info-item">
          <span>物流单号</span>
          <strong>{order.tracking ?? '尚未分配'}</strong>
        </div>
        <div className="bw-info-item">
          <span>负责人</span>
          <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Avatar name={order.ownerName} size={20} />
            {order.ownerName}
          </strong>
        </div>
        <div className="bw-info-item">
          <span>单证状态</span>
          <strong>{order.docsStatus}</strong>
        </div>
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>交付进度</h2>
          <span style={{ color: 'var(--bw-soft)', fontSize: 9 }}>
            {order.progress}% 完成
          </span>
        </div>
        <ProgressBar
          value={order.progress}
          tone={
            order.shipStatus === '出库异常'
              ? 'red'
              : order.progress >= 90
                ? 'green'
                : 'blue'
          }
          label="订单交付进度"
        />
        <div className="bw-ship-timeline" style={{ marginTop: 18 }}>
          {steps.map((step) => (
            <div
              className={`bw-ship-step ${step.done ? 'bw-done' : ''} ${step.current ? 'bw-current' : ''}`}
              key={step.label}
            >
              <strong>{step.label}</strong>
              <span>{step.text}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>出库动态</h2>
          <span style={{ color: 'var(--bw-soft)', fontSize: 9 }}>
            出库为通知，不需要销售确认
          </span>
        </div>
        {relatedShipments.length ? (
          <div className="bw-timeline">
            {relatedShipments.map((event) => (
              <div className="bw-timeline-item" key={event.id}>
                <span
                  className={`bw-timeline-dot ${
                    event.tone === 'red'
                      ? 'bw-red'
                      : event.tone === 'green'
                        ? 'bw-green'
                        : ''
                  }`}
                />
                <div className="bw-timeline-body">
                  <strong>
                    {event.at}
                    <span>{event.type}</span>
                  </strong>
                  <p>{event.text}</p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="bw-form-note">该订单尚无出库动态。</div>
        )}
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>单证资料</h2>
          <span style={{ color: 'var(--bw-soft)', fontSize: 9 }}>
            按订单归集 · 与出库联动
          </span>
        </div>
        <div className="bw-doc-list">
          {[
            { name: '销售合同', state: '已归档' },
            { name: '形式发票', state: order.docsStatus === '未开始' ? '未开始' : '已归档' },
            {
              name: '装箱单',
              state:
                order.docsStatus === '已归档'
                  ? '已归档'
                  : order.docsStatus === '待补充'
                    ? '待补充'
                    : '制作中',
            },
            {
              name: '报关单',
              state:
                order.docsStatus === '已归档'
                  ? '已归档'
                  : order.docsStatus === '未开始'
                    ? '未开始'
                    : '制作中',
            },
            {
              name: '提单 / 运单',
              state: order.tracking ? '已归档' : '待补充',
            },
          ].map((doc) => (
            <div className="bw-doc-item" key={doc.name}>
              <span className="bw-doc-icon">
                <FileText size={13} />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{doc.name}</strong>
                <span>{order.no} · {order.customer}</span>
              </div>
              <Pill
                tone={
                  doc.state === '已归档'
                    ? 'green'
                    : doc.state === '待补充'
                      ? 'red'
                      : doc.state === '制作中'
                        ? 'amber'
                        : 'muted'
                }
              >
                {doc.state}
              </Pill>
            </div>
          ))}
        </div>
        {!ctx.view.canSeeCost ? (
          <div className="bw-form-note" style={{ marginTop: 10 }}>
            单证视图不包含采购成本、供应商名称与销售毛利；相关字段由权限策略统一隐藏。
          </div>
        ) : null}
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>关联询价</h2>
          <Pill tone="muted">{relatedCollabs.length}</Pill>
        </div>
        {relatedCollabs.length ? (
          <div className="bw-doc-list">
            {relatedCollabs.map((collab) => (
              <button
                type="button"
                className="bw-doc-item"
                key={collab.id}
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => {
                  onClose();
                  ctx.openCollab(collab.id);
                }}
              >
                <span className="bw-doc-icon">
                  <ClipboardList size={13} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{collab.no}</strong>
                  <span>
                    {collab.items.length} 项 · 采购 {collab.assigneeName}
                  </span>
                </div>
                <Pill tone={collabTone(collab.status)}>{collab.status}</Pill>
              </button>
            ))}
          </div>
        ) : (
          <div className="bw-form-note">
            该订单尚未关联询价单，可直接发起询价补充采购方案。
          </div>
        )}
      </div>
    </Drawer>
  );
}
