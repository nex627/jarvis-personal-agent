import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CircleDollarSign,
  Download,
  Lock,
  Receipt,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { Receivable } from '../types';
import {
  formatMoney,
  quoteTotal,
  receivableTone,
  visibleOrders,
} from '../helpers';
import {
  Avatar,
  Card,
  CardHead,
  EmptyState,
  Metric,
  Pill,
  ProgressBar,
  ScopeBanner,
  TableWrap,
} from '../ui';
import { RECEIVABLES } from '../data';

export function FinanceModule({ ctx, sub }: { ctx: WorkbenchCtx; sub: string }) {
  if (sub === 'cashflow') return <CashflowBoard ctx={ctx} />;
  if (sub === 'margin') return <MarginBoard ctx={ctx} />;
  return <ReceivablesBoard ctx={ctx} />;
}

function visibleReceivables(ctx: WorkbenchCtx): Receivable[] {
  const { view } = ctx;
  if (view.role === 'admin' || view.role === 'procurement' || view.role === 'docs') {
    return RECEIVABLES;
  }
  if (view.role === 'manager') {
    return RECEIVABLES.filter((item) => item.teamId === view.teamId);
  }
  return RECEIVABLES.filter((item) => item.ownerId === view.userId);
}

function ReceivablesBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const [status, setStatus] = useState('all');
  const list = visibleReceivables(ctx);
  const filtered = list.filter(
    (item) => status === 'all' || item.status === status,
  );

  const outstanding = list
    .filter((item) => item.status !== '已回款')
    .reduce((sum, item) => sum + item.amount, 0);
  const overdue = list
    .filter((item) => item.status === '已逾期')
    .reduce((sum, item) => sum + item.amount, 0);
  const soon = list
    .filter((item) => item.daysLeft >= 0 && item.daysLeft <= 7)
    .reduce((sum, item) => sum + item.amount, 0);
  const collectedRatio = list.length
    ? Math.round(
        (list.filter((item) => item.status === '已回款').length / list.length) * 100,
      )
    : 0;

  const buckets = [
    {
      label: '已逾期',
      value: list
        .filter((item) => item.daysLeft < 0)
        .reduce((sum, item) => sum + item.amount, 0),
      tone: 'red' as const,
      hint: '需立即跟进',
    },
    {
      label: '7 天内到期',
      value: soon,
      tone: 'amber' as const,
      hint: '本周回款重点',
    },
    {
      label: '8–30 天',
      value: list
        .filter((item) => item.daysLeft > 7 && item.daysLeft <= 30)
        .reduce((sum, item) => sum + item.amount, 0),
      tone: 'blue' as const,
      hint: '按计划推进',
    },
    {
      label: '30 天以上',
      value: list
        .filter((item) => item.daysLeft > 30)
        .reduce((sum, item) => sum + item.amount, 0),
      tone: 'green' as const,
      hint: '正常账期',
    },
  ];

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">RECEIVABLE LEDGER</span>
          <h1>财务</h1>
          <p>
            应收台账与订单同源；销售只看本人回款，主管看团队，管理员看全公司。毛利与成本单独授权。
          </p>
        </div>
        <div className="bw-page-actions">
          <button
            type="button"
            className="bw-btn bw-btn-secondary bw-btn-md"
            onClick={() =>
              toast.success('已生成应收台账导出任务', {
                description: '导出操作会写入审计日志。',
              })
            }
          >
            <Download size={14} />
            导出台账
          </button>
        </div>
      </div>

      <ScopeBanner
        title={
          view.role === 'admin'
            ? '全公司应收视图'
            : view.role === 'manager'
              ? `本团队应收 · ${view.teamName}`
              : view.role === 'sales'
                ? '仅本人负责的应收'
                : '订单交付相关应收'
        }
        text="应收金额与回款状态按数据范围展示；采购成本与销售毛利不在本台账中混用。"
        tone={view.role === 'admin' ? 'green' : 'blue'}
      />

      <div className="bw-metrics">
        <Metric
          label="应收待回款"
          value={formatMoney(outstanding, true)}
          hint={`${list.filter((item) => item.status !== '已回款').length} 笔未结清`}
          tone="blue"
          icon={<Wallet size={15} />}
        />
        <Metric
          label="已逾期"
          value={formatMoney(overdue, true)}
          hint="1 笔超过账期"
          tone="red"
          icon={<AlertTriangle size={15} />}
        />
        <Metric
          label="7 天内到期"
          value={formatMoney(soon, true)}
          hint="本周回款重点"
          tone="amber"
          icon={<CalendarClock size={15} />}
        />
        <Metric
          label="台账结清率"
          value={`${collectedRatio}%`}
          hint="按笔数统计"
          tone="green"
          icon={<CircleDollarSign size={15} />}
        />
      </div>

      <div className="bw-toolbar">
        <select
          className="bw-select"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="按回款状态筛选"
        >
          <option value="all">全部状态</option>
          <option value="待回款">待回款</option>
          <option value="部分回款">部分回款</option>
          <option value="已逾期">已逾期</option>
          <option value="已回款">已回款</option>
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">{filtered.length} 笔</Pill>
      </div>

      <div className="bw-card">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Receipt size={20} />}
            title="当前没有应收记录"
            text="切换状态筛选，或确认当前账号的数据范围。"
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>应收单</th>
                  <th>订单</th>
                  <th>客户</th>
                  <th>负责人</th>
                  <th>金额</th>
                  <th>到期</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id} className="bw-row-click" onClick={() => {
                    const order = ctx.orders.find((entry) => entry.no === item.orderNo);
                    if (order) ctx.openOrder(order.id);
                  }}>
                    <td>
                      <div className="bw-cell-main">
                        <span className="bw-doc-icon">
                          <Receipt size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{item.no}</span>
                          <span className="bw-cell-sub">
                            {item.daysLeft < 0
                              ? `逾期 ${Math.abs(item.daysLeft)} 天`
                              : `剩余 ${item.daysLeft} 天`}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{item.orderNo}</span>
                    </td>
                    <td>
                      <span className="bw-cell-strong">{item.customer}</span>
                    </td>
                    <td>
                      <div className="bw-cell-main">
                        <Avatar name={item.ownerName} size={22} />
                        <span>{item.ownerName}</span>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-strong">
                        {formatMoney(item.amount)}
                      </span>
                    </td>
                    <td>
                      <span
                        className="bw-cell-muted"
                        style={{
                          color:
                            item.status === '已逾期'
                              ? 'var(--bw-red)'
                              : undefined,
                        }}
                      >
                        {item.due}
                      </span>
                    </td>
                    <td>
                      <Pill tone={receivableTone(item.status)} dot>
                        {item.status}
                      </Pill>
                    </td>
                    <td className="bw-cell-actions">
                      {item.status === '已回款' ? (
                        <span className="bw-cell-muted">已结清</span>
                      ) : (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            toast.success('已发送回款提醒', {
                              description: `${item.customer} · ${item.no}`,
                            });
                          }}
                        >
                          催款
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

      <div className="bw-scope-cards" style={{ marginTop: 14 }}>
        {buckets.map((bucket) => (
          <div className="bw-scope-card" key={bucket.label}>
            <span>{bucket.label}</span>
            <strong>{formatMoney(bucket.value, true)}</strong>
            <small>{bucket.hint}</small>
            <div style={{ marginTop: 7 }}>
              <ProgressBar
                value={outstanding ? (bucket.value / outstanding) * 100 : 0}
                tone={bucket.tone}
                label={bucket.label}
              />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function CashflowBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const orders = visibleOrders(view, ctx.orders);
  const list = visibleReceivables(ctx);
  const sales = orders.reduce((sum, item) => sum + item.amount, 0);
  const received = orders.reduce(
    (sum, item) => sum + item.amount * item.paidRatio,
    0,
  );
  const outstanding = sales - received;
  const rate = sales ? Math.round((received / sales) * 100) : 0;

  const weeks = useMemo(() => {
    const buckets = [
      { label: '本周', min: -99, max: 7 },
      { label: '下周', min: 7, max: 14 },
      { label: '本月内', min: 14, max: 30 },
      { label: '下月', min: 30, max: 999 },
    ];
    return buckets.map((bucket) => ({
      label: bucket.label,
      value: list
        .filter(
          (item) => item.daysLeft > bucket.min && item.daysLeft <= bucket.max,
        )
        .reduce((sum, item) => sum + item.amount, 0),
    }));
  }, [list]);
  const maxWeek = Math.max(...weeks.map((item) => item.value), 1);

  const upcoming = [...list]
    .filter((item) => item.status !== '已回款')
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .slice(0, 5);

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">CASH FLOW</span>
          <h1>回款分析</h1>
          <p>
            聚焦未来 30 天回款节奏；回款计划与订单、客户跟进联动，逾期自动生成待办。
          </p>
        </div>
      </div>

      <ScopeBanner
        title="回款口径与订单同源"
        text="已回款 = 订单已收比例 × 订单金额；回款提醒会通知订单负责人，不改变订单归属。"
        tone="blue"
      />

      <div className="bw-metrics">
        <Metric
          label="当前订单金额"
          value={formatMoney(sales, true)}
          hint={`${orders.length} 个订单`}
          tone="blue"
          icon={<Banknote size={15} />}
        />
        <Metric
          label="已回款"
          value={formatMoney(received, true)}
          hint={`回款率 ${rate}%`}
          tone="green"
          icon={<CircleDollarSign size={15} />}
        />
        <Metric
          label="待回款"
          value={formatMoney(outstanding, true)}
          hint="含未到期与逾期"
          tone="amber"
          icon={<Wallet size={15} />}
        />
        <Metric
          label="未来 7 天"
          value={formatMoney(weeks[0].value, true)}
          hint="本周应收回款"
          tone="bronze"
          icon={<CalendarClock size={15} />}
        />
      </div>

      <div className="bw-split">
        <Card>
          <CardHead
            title="回款节奏"
            subtitle="按应收到期日归集"
            action={<Pill tone="blue">未来 30 天</Pill>}
          />
          <div className="bw-trend">
            {weeks.map((week) => (
              <div className="bw-trend-col" key={week.label}>
                <span className="bw-trend-value">
                  {formatMoney(week.value, true)}
                </span>
                <div
                  className="bw-trend-bar"
                  style={{ height: `${(week.value / maxWeek) * 100}%` }}
                />
                <span>{week.label}</span>
              </div>
            ))}
          </div>
          <div className="bw-info-grid" style={{ marginTop: 14 }}>
            <div className="bw-info-item">
              <span>平均回款周期</span>
              <strong>38 天</strong>
            </div>
            <div className="bw-info-item">
              <span>最快回款客户</span>
              <strong>海川机械 · 6 天</strong>
            </div>
            <div className="bw-info-item">
              <span>本周应回款</span>
              <strong>{formatMoney(weeks[0].value)}</strong>
            </div>
            <div className="bw-info-item">
              <span>逾期占比</span>
              <strong>
                {outstanding
                  ? `${Math.round(
                      (list
                        .filter((item) => item.status === '已逾期')
                        .reduce((sum, item) => sum + item.amount, 0) /
                        outstanding) *
                        100,
                    )}%`
                  : '0%'}
              </strong>
            </div>
          </div>
        </Card>

        <Card>
          <CardHead title="最近到期" subtitle="按到期日排序" />
          <div className="bw-doc-list">
            {upcoming.map((item) => (
              <div className="bw-doc-item" key={item.id}>
                <span className="bw-doc-icon">
                  <Receipt size={13} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{item.customer}</strong>
                  <span>
                    {item.no} · 到期 {item.due}
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 3,
                  }}
                >
                  <strong style={{ fontSize: 10.5 }}>
                    {formatMoney(item.amount)}
                  </strong>
                  <Pill tone={receivableTone(item.status)}>
                    {item.status === '已逾期'
                      ? `逾期 ${Math.abs(item.daysLeft)} 天`
                      : `剩 ${item.daysLeft} 天`}
                  </Pill>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}

function MarginBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;

  if (view.role !== 'admin') {
    return (
      <>
        <div className="bw-page-head">
          <div>
            <span className="bw-page-eyebrow">GROSS MARGIN</span>
            <h1>毛利分析</h1>
            <p>毛利 = 销售金额 − 采购成本；采购成本不对当前角色开放。</p>
          </div>
          <div className="bw-page-actions">
            <Pill tone="amber">
              <Lock size={11} />
              成本层受限
            </Pill>
          </div>
        </div>

        <ScopeBanner
          title="当前角色无法查看毛利分析"
          text="销售、销售主管、采购与单证均不展示订单毛利。成本层 / 可售层双轨隔离，避免通过毛利反推供应商成本。"
          tone="amber"
          action={
            <button
              type="button"
              className="bw-link-btn"
              onClick={() => ctx.openSettings('account')}
            >
              查看权限说明 →
            </button>
          }
        />

        <Card>
          <EmptyState
            icon={<Lock size={22} />}
            title="毛利数据已锁定"
            text="如需查看毛利，需要业务管理员在设置 → 权限与成员中授予成本层权限；授权有期限并写入审计。"
          />
        </Card>
      </>
    );
  }

  const orders = visibleOrders(view, ctx.orders);
  const rows = orders.map((order, index) => {
    const collab = ctx.collabs.find(
      (item) => item.customerId === order.customerId && item.options.length > 0,
    );
    const option =
      collab?.options.find((item) => item.id === collab.selectedOptionId) ??
      collab?.options[0];
    const costRatio = option
      ? quoteTotal(option, 'cost') / Math.max(quoteTotal(option, 'sell'), 1)
      : 0.62 + (index % 3) * 0.04;
    const cost = Math.round(order.amount * costRatio);
    const profit = order.amount - cost;
    return {
      order,
      cost,
      profit,
      margin: order.amount ? (profit / order.amount) * 100 : 0,
      source: option ? '按已采用采购方案' : '按标准成本估算',
    };
  });
  const sales = rows.reduce((sum, item) => sum + item.order.amount, 0);
  const cost = rows.reduce((sum, item) => sum + item.cost, 0);
  const profit = sales - cost;
  const marginRate = sales ? (profit / sales) * 100 : 0;

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">GROSS MARGIN</span>
          <h1>毛利分析</h1>
          <p>
            成本来自已采用的采购方案；未关联询价的订单使用标准成本估算，仅供参考。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone="green">仅业务管理员可见</Pill>
        </div>
      </div>

      <ScopeBanner
        title="管理员 · 成本层可见"
        text="销售与销售主管始终看不到供应商与成本；本页毛利数据仅用于经营分析，不进入销售报价视图。"
        tone="green"
      />

      <div className="bw-metrics">
        <Metric
          label="销售金额"
          value={formatMoney(sales, true)}
          hint={`${rows.length} 个订单`}
          tone="blue"
          icon={<CircleDollarSign size={15} />}
        />
        <Metric
          label="采购成本"
          value={formatMoney(cost, true)}
          hint="按采购方案折算"
          tone="bronze"
          icon={<Wallet size={15} />}
        />
        <Metric
          label="毛利"
          value={formatMoney(profit, true)}
          hint="销售金额 − 采购成本"
          tone="green"
          icon={<TrendingUp size={15} />}
        />
        <Metric
          label="综合毛利率"
          value={`${marginRate.toFixed(1)}%`}
          hint="目标 ≥ 30%"
          tone="amber"
          icon={<CircleDollarSign size={15} />}
        />
      </div>

      <div className="bw-card">
        <TableWrap>
          <table className="bw-table">
            <thead>
              <tr>
                <th>订单</th>
                <th>客户</th>
                <th>销售金额</th>
                <th>采购成本</th>
                <th>毛利</th>
                <th>毛利率</th>
                <th>成本来源</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.order.id}
                  className="bw-row-click"
                  onClick={() => ctx.openOrder(row.order.id)}
                >
                  <td>
                    <span className="bw-cell-title">{row.order.no}</span>
                    <span className="bw-cell-sub">{row.order.ownerName}</span>
                  </td>
                  <td>
                    <span className="bw-cell-muted">{row.order.customer}</span>
                  </td>
                  <td>
                    <span className="bw-cell-strong">
                      {formatMoney(row.order.amount)}
                    </span>
                  </td>
                  <td>
                    <span className="bw-cell-muted">
                      {formatMoney(row.cost)}
                    </span>
                  </td>
                  <td>
                    <span className="bw-cell-strong">
                      {formatMoney(row.profit)}
                    </span>
                  </td>
                  <td>
                    <Pill
                      tone={
                        row.margin >= 30
                          ? 'green'
                          : row.margin >= 22
                            ? 'amber'
                            : 'red'
                      }
                    >
                      {row.margin.toFixed(1)}%
                    </Pill>
                  </td>
                  <td>
                    <span className="bw-cell-muted">{row.source}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>

      <div className="bw-permission-note" style={{ marginTop: 14 }}>
        <Lock size={14} />
        本页包含成本层数据。切换为销售或主管视图后，毛利 tab 会自动锁定，接口层也会返回 403。
      </div>
    </>
  );
}
