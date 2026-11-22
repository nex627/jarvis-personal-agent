import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Boxes,
  ClipboardCheck,
  Factory,
  PackageSearch,
  ShieldOff,
  ShoppingCart,
  Star,
  Truck,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { PurchaseRequest } from '../types';
import { formatMoney } from '../helpers';
import {
  Card,
  CardHead,
  EmptyState,
  Metric,
  Pill,
  ProgressBar,
  ScopeBanner,
  TableWrap,
} from '../ui';
import {
  INVENTORY_ALERTS,
  PURCHASE_REQUESTS,
  SUPPLIERS,
} from '../data';

export function PurchaseModule({
  ctx,
  sub,
}: {
  ctx: WorkbenchCtx;
  sub: string;
}) {
  const { view } = ctx;
  const canSeeCost = view.canSeeCost;

  if (sub === 'suppliers') {
    return <SuppliersBoard canSeeCost={canSeeCost} />;
  }
  if (sub === 'inventory') {
    return <InventoryBoard ctx={ctx} />;
  }
  return <PurchaseRequests ctx={ctx} canSeeCost={canSeeCost} />;
}

function requestTone(status: PurchaseRequest['status']) {
  if (status === '待审批') return 'amber';
  if (status === '采购中') return 'blue';
  if (status === '已到货') return 'green';
  return 'purple';
}

function PurchaseRequests({
  ctx,
  canSeeCost,
}: {
  ctx: WorkbenchCtx;
  canSeeCost: boolean;
}) {
  const { view } = ctx;
  const [requests, setRequests] = useState<PurchaseRequest[]>(PURCHASE_REQUESTS);
  const [status, setStatus] = useState('all');

  const filtered = requests.filter(
    (item) => status === 'all' || item.status === status,
  );
  const pending = requests.filter((item) => item.status === '待审批').length;
  const purchasing = requests.filter((item) => item.status === '采购中').length;
  const total = requests.reduce((sum, item) => sum + item.amount, 0);

  const approve = (request: PurchaseRequest) => {
    setRequests((list) =>
      list.map((item) =>
        item.id === request.id ? { ...item, status: '采购中' } : item,
      ),
    );
    toast.success('采购申请已批准', {
      description: `${request.no} 已进入采购执行。`,
    });
  };

  const openSource = (request: PurchaseRequest) => {
    const collab = ctx.collabs.find((item) => item.no === request.sourceNo);
    if (collab) {
      ctx.openCollab(collab.id);
      return;
    }
    const order = ctx.orders.find((item) => item.no === request.sourceNo);
    if (order) {
      ctx.openOrder(order.id);
      return;
    }
    toast('来源单据暂不可用', { description: request.sourceNo });
  };

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">PROCUREMENT REQUEST</span>
          <h1>采购与库存</h1>
          <p>
            采购申请、供应商与库存预警集中在这里；销售与主管视图自动屏蔽成本、供应商名称与采购金额。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone={canSeeCost ? 'green' : 'amber'}>
            {canSeeCost ? '成本层已授权' : '成本层已隐藏'}
          </Pill>
        </div>
      </div>

      <ScopeBanner
        title={
          canSeeCost
            ? view.role === 'admin'
              ? '管理员 · 全公司采购视图'
              : '采购视角 · 可查看供应商与成本'
            : '当前角色无采购成本权限'
        }
        text={
          canSeeCost
            ? '采购申请、供应商比价、库存与到货节点在同一条链路；审批结果写入审计。'
            : '采购申请金额、供应商名称与成本不进入当前视图；仅保留与订单交付相关的库存状态。'
        }
        tone={canSeeCost ? 'green' : 'amber'}
        action={
          view.canManagePermissions ? (
            <button
              type="button"
              className="bw-link-btn"
              onClick={() => ctx.openSettings('permissions')}
            >
              权限设置 →
            </button>
          ) : undefined
        }
      />

      <div className="bw-metrics">
        <Metric
          label="待审批申请"
          value={String(pending)}
          hint="需业务管理员审批"
          tone="amber"
          icon={<ClipboardCheck size={15} />}
        />
        <Metric
          label="采购执行中"
          value={String(purchasing)}
          hint="含部分到货"
          tone="blue"
          icon={<ShoppingCart size={15} />}
        />
        <Metric
          label="采购金额"
          value={canSeeCost ? formatMoney(total, true) : '••••'}
          hint={canSeeCost ? '当前未结申请' : '成本数据受限'}
          tone="bronze"
          icon={<Boxes size={15} />}
        />
        <Metric
          label="库存预警"
          value={String(INVENTORY_ALERTS.length)}
          hint="低于安全库存 / 临期"
          tone="red"
          icon={<AlertTriangle size={15} />}
          onClick={() => ctx.navigate('purchase', 'inventory')}
        />
      </div>

      <div className="bw-toolbar">
        <select
          className="bw-select"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="按采购申请状态筛选"
        >
          <option value="all">全部状态</option>
          <option value="待审批">待审批</option>
          <option value="采购中">采购中</option>
          <option value="部分到货">部分到货</option>
          <option value="已到货">已到货</option>
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">{filtered.length} 条</Pill>
      </div>

      <div className="bw-card">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<ShoppingCart size={20} />}
            title="当前没有采购申请"
            text="销售询价与低库存补货都会生成采购申请。"
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>采购申请</th>
                  <th>来源单据</th>
                  <th>申请人</th>
                  <th>金额</th>
                  <th>预计到货</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((request) => (
                  <tr key={request.id}>
                    <td>
                      <div className="bw-cell-main">
                        <span className="bw-doc-icon">
                          <ShoppingCart size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{request.no}</span>
                          <span className="bw-cell-sub">
                            {request.createdAt}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="bw-link-btn"
                        onClick={() => openSource(request)}
                      >
                        {request.sourceNo}
                      </button>
                      <span className="bw-cell-sub">查看来源</span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">
                        {request.applicant}
                      </span>
                    </td>
                    <td>
                      <span className="bw-cell-strong">
                        {canSeeCost ? formatMoney(request.amount) : '••••'}
                      </span>
                      {!canSeeCost ? (
                        <span className="bw-cell-sub">成本数据受限</span>
                      ) : null}
                    </td>
                    <td>
                      <span className="bw-cell-muted">{request.eta}</span>
                    </td>
                    <td>
                      <Pill tone={requestTone(request.status)} dot>
                        {request.status}
                      </Pill>
                    </td>
                    <td className="bw-cell-actions">
                      {request.status === '待审批' &&
                      view.role === 'admin' ? (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={() => approve(request)}
                        >
                          审批通过
                        </button>
                      ) : request.status === '待审批' ? (
                        <span className="bw-cell-muted">等待管理员审批</span>
                      ) : (
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={() => openSource(request)}
                        >
                          查看来源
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

      {!canSeeCost ? (
        <div className="bw-permission-note" style={{ marginTop: 14 }}>
          <ShieldOff size={14} />
          采购金额、供应商与成本字段按权限策略隐藏；审批与成本维护仅对采购和业务管理员开放。
        </div>
      ) : null}
    </>
  );
}

function SuppliersBoard({ canSeeCost }: { canSeeCost: boolean }) {
  const [category, setCategory] = useState('all');
  const categories = useMemo(
    () => Array.from(new Set(SUPPLIERS.map((item) => item.category.split(' / ')[0]))),
    [],
  );
  const list = SUPPLIERS.filter(
    (item) => category === 'all' || item.category.startsWith(category),
  );

  if (!canSeeCost) {
    return (
      <>
        <div className="bw-page-head">
          <div>
            <span className="bw-page-eyebrow">SUPPLIER NETWORK</span>
            <h1>供应商</h1>
            <p>供应商名称、成本与绩效仅对采购与业务管理员开放。</p>
          </div>
        </div>
        <ScopeBanner
          title="供应商信息已隐藏"
          text="当前角色不具备供应商与成本查看权限。如需在询价协作中确认技术参数，请通过临时授权申请，授权到期自动失效。"
          tone="amber"
        />
        <Card>
          <EmptyState
            icon={<ShieldOff size={22} />}
            title="无供应商访问权限"
            text="销售、销售主管与单证默认不可查看供应商名称、成本与绩效。"
          />
        </Card>
      </>
    );
  }

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">SUPPLIER NETWORK</span>
          <h1>供应商</h1>
          <p>
            按品类维护供应商交付与质量表现；同一产品可保留多家供应商，询价时按方案 A/B/C 输出。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone="green">仅采购与管理员可见</Pill>
        </div>
      </div>

      <ScopeBanner
        title="供应商信息不进销售视图"
        text="销售只能看到匿名方案编号、交期、MOQ 与建议销售价；供应商名称与成本只在采购和业务管理员视图中出现。"
        tone="green"
      />

      <div className="bw-toolbar">
        <select
          className="bw-select"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          aria-label="按品类筛选供应商"
        >
          <option value="all">全部品类</option>
          {categories.map((item) => (
            <option value={item} key={item}>
              {item}
            </option>
          ))}
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="muted">{list.length} 家供应商</Pill>
      </div>

      <div className="bw-team-grid">
        {list.map((supplier) => (
          <Card key={supplier.id}>
            <div className="bw-card-head">
              <div>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Factory size={14} />
                  {supplier.name}
                </h3>
                <p>{supplier.category}</p>
              </div>
              <Pill
                tone={
                  supplier.status === '合作中'
                    ? 'green'
                    : supplier.status === '观察中'
                      ? 'amber'
                      : 'muted'
                }
              >
                {supplier.status}
              </Pill>
            </div>
            <div className="bw-info-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="bw-info-item">
                <span>准时交付率</span>
                <strong>{supplier.onTime}%</strong>
              </div>
              <div className="bw-info-item">
                <span>质量评分</span>
                <strong style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Star size={12} />
                  {supplier.quality}
                </strong>
              </div>
              <div className="bw-info-item">
                <span>近 12 月订单</span>
                <strong>{supplier.orders} 单</strong>
              </div>
              <div className="bw-info-item">
                <span>合作状态</span>
                <strong>{supplier.status}</strong>
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <ProgressBar
                value={supplier.onTime}
                tone={
                  supplier.onTime >= 90
                    ? 'green'
                    : supplier.onTime >= 80
                      ? 'amber'
                      : 'red'
                }
                label={`${supplier.name} 准时交付率`}
              />
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}

function InventoryBoard({ ctx }: { ctx: WorkbenchCtx }) {
  const { view } = ctx;
  const [filter, setFilter] = useState('all');
  const list = INVENTORY_ALERTS.filter(
    (item) => filter === 'all' || item.status === filter,
  );

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">INVENTORY ALERT</span>
          <h1>库存预警</h1>
          <p>
            低于安全库存、临期与待复检物料集中展示；补货会生成采购申请并回到采购链路。
          </p>
        </div>
      </div>

      <ScopeBanner
        title={`当前账号：${view.name} · ${view.title}`}
        text="库存状态对销售与单证可见，帮助判断可承诺交期；库存成本与供应商仍仅对采购和管理员开放。"
        tone="blue"
      />

      <div className="bw-toolbar">
        <select
          className="bw-select"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          aria-label="按库存预警类型筛选"
        >
          <option value="all">全部预警</option>
          <option value="低于安全库存">低于安全库存</option>
          <option value="临期">临期</option>
          <option value="待复检">待复检</option>
        </select>
        <div className="bw-toolbar-spacer" />
        <Pill tone="amber">{list.length} 条预警</Pill>
      </div>

      <div className="bw-card">
        {list.length === 0 ? (
          <EmptyState
            icon={<Boxes size={20} />}
            title="当前没有库存预警"
            text="所有物料均在安全库存与有效期内。"
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>物料</th>
                  <th>仓库</th>
                  <th>当前库存</th>
                  <th>安全库存</th>
                  <th>水位</th>
                  <th>预警</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((item) => {
                  const ratio = Math.round((item.stock / item.safety) * 100);
                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="bw-cell-main">
                          <span className="bw-doc-icon">
                            <PackageSearch size={13} />
                          </span>
                          <div>
                            <span className="bw-cell-title">{item.name}</span>
                            <span className="bw-cell-sub">{item.sku}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{item.warehouse}</span>
                      </td>
                      <td>
                        <span className="bw-cell-strong">
                          {item.stock} {item.unit}
                        </span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">
                          {item.safety} {item.unit}
                        </span>
                      </td>
                      <td style={{ minWidth: 120 }}>
                        <div className="bw-cell-main" style={{ gap: 8 }}>
                          <ProgressBar
                            value={Math.min(ratio, 100)}
                            tone={ratio < 60 ? 'red' : ratio < 90 ? 'amber' : 'green'}
                            label={`${item.name} 库存水位`}
                          />
                          <span className="bw-cell-muted">{ratio}%</span>
                        </div>
                      </td>
                      <td>
                        <Pill tone={item.status === '临期' ? 'amber' : 'red'}>
                          {item.status}
                        </Pill>
                      </td>
                      <td className="bw-cell-actions">
                        <button
                          type="button"
                          className="bw-link-btn"
                          onClick={() =>
                            toast.success('补货申请已创建', {
                              description: `${item.name} · ${item.warehouse} 已加入采购队列。`,
                            })
                          }
                        >
                          发起补货
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>

      <div className="bw-split" style={{ marginTop: 14 }}>
        <Card>
          <CardHead
            title="到货与质检"
            subtitle="最近采购到货节点"
            action={<Pill tone="blue">采购跟进</Pill>}
          />
          <div className="bw-doc-list">
            {[
              { name: '法兰盘 DN80 / 304', text: '宁波华钢机械 · 预计 11-25 到货', tone: 'blue' as const, icon: <Truck size={13} /> },
              { name: '不锈钢螺栓 M16×80', text: '苏州恒立精工 · 预计 11-24 到货', tone: 'green' as const, icon: <Truck size={13} /> },
              { name: '密封垫 DN80 / PTFE', text: '无锡东辰五金 · 部分到货 60%', tone: 'amber' as const, icon: <Boxes size={13} /> },
            ].map((item) => (
              <div className="bw-doc-item" key={item.name}>
                <span className="bw-doc-icon">{item.icon}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{item.name}</strong>
                  <span>{item.text}</span>
                </div>
                <Pill tone={item.tone}>在途</Pill>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHead title="安全库存规则" subtitle="按物料类别设置" />
          <div className="bw-kv">
            <span>法兰件</span>
            <strong>安全库存 80 件 / 补货点 120 件</strong>
          </div>
          <div className="bw-kv">
            <span>紧固件</span>
            <strong>安全库存 600 套 / 补货点 900 套</strong>
          </div>
          <div className="bw-kv">
            <span>密封件</span>
            <strong>安全库存 200 件 / 补货点 300 件</strong>
          </div>
          <div className="bw-permission-note" style={{ marginTop: 12 }}>
            <AlertTriangle size={14} />
            规则调整需要采购与业务管理员双重确认，变更写入权限审计。
          </div>
        </Card>
      </div>
    </>
  );
}
