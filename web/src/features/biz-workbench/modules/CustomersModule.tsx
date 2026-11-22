import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Building2,
  EyeOff,
  MapPin,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  UserRoundCheck,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { Customer } from '../types';
import { formatMoney } from '../helpers';
import {
  Avatar,
  Button,
  Card,
  Drawer,
  EmptyState,
  Pill,
  ScopeBanner,
  TableWrap,
} from '../ui';

export function CustomersModule({
  ctx,
  sub,
}: {
  ctx: WorkbenchCtx;
  sub: string;
}) {
  const { view } = ctx;
  const [keyword, setKeyword] = useState('');
  const [stage, setStage] = useState('all');
  const [selected, setSelected] = useState<Customer | null>(null);

  const customers = ctx.customers;
  const canSeeAmount = view.role !== 'procurement' && view.role !== 'docs';
  const canSeeContact = view.role !== 'procurement' && view.role !== 'docs';
  const stages = useMemo(
    () => Array.from(new Set(customers.map((item) => item.stage))),
    [customers],
  );
  const filtered = customers.filter((item) => {
    if (stage !== 'all' && item.stage !== stage) return false;
    if (!keyword.trim()) return true;
    const q = keyword.trim().toLowerCase();
    return [item.name, item.ownerName, item.region, item.tags.join(' ')]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  const totalAmount = customers.reduce((sum, item) => sum + item.amount, 0);

  const scopeText =
    view.role === 'admin'
      ? '全公司客户可见。客户归属、团队与临时授权在设置 → 权限与成员中统一维护。'
      : view.role === 'manager'
        ? `仅显示 ${view.teamName} 成员负责的客户；其他团队客户不可见，成本与供应商不可见。`
        : view.role === 'sales'
          ? '仅显示李哲本人负责的客户；其他销售、其他团队与公海客户不可见。'
          : view.role === 'procurement'
            ? '仅显示与当前询价协作关联的客户，隐藏客户归属、联系方式与商机金额。'
            : '仅显示与当前订单交付相关的客户，隐藏客户归属、联系方式与商机金额。';

  if (sub === 'scope') {
    return (
      <>
        <div className="bw-page-head">
          <div>
            <span className="bw-page-eyebrow">CUSTOMER ACCESS</span>
            <h1>客户数据范围</h1>
            <p>
              客户可见范围由角色、团队与临时授权共同决定，业务模块只展示结果，不在这里改权限。
            </p>
          </div>
          <div className="bw-page-actions">
            <button
              type="button"
              className="bw-btn bw-btn-secondary bw-btn-md"
              onClick={() => ctx.openSettings(view.canManagePermissions ? 'permissions' : 'account')}
            >
              <ShieldCheck size={14} />
              前往设置查看
            </button>
          </div>
        </div>

        <ScopeBanner
          title={`当前账号：${view.name} · ${view.title}`}
          text={scopeText}
          tone={view.role === 'admin' ? 'green' : 'amber'}
          action={
            <span className="bw-pill bw-pill-blue">
              数据范围：{view.scope === 'all' ? '全公司' : view.scope === 'team' ? '本团队' : '仅本人'}
            </span>
          }
        />

        <div className="bw-team-grid">
          {[
            {
              title: '销售',
              desc: '只看本人负责的客户、商机、订单与询价；不可见采购成本与供应商。',
              tone: '仅本人',
            },
            {
              title: '销售主管',
              desc: '可看本团队全部客户与订单；仍不可见采购成本与供应商名称。',
              tone: '本团队',
            },
            {
              title: '采购 / 单证',
              desc: '按协作单据查看必要字段；客户归属、联系方式与销售商机默认脱敏。',
              tone: '按单据',
            },
            {
              title: '业务管理员',
              desc: '可看全公司数据与成本层；在设置中配置成员范围、团队、临时授权与审计。',
              tone: '全公司',
            },
          ].map((item) => (
            <Card key={item.title}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div>
                  <h3
                    style={{
                      margin: 0,
                      color: 'var(--bw-navy)',
                      fontSize: 13,
                    }}
                  >
                    {item.title}
                  </h3>
                  <p
                    style={{
                      margin: '5px 0 0',
                      color: 'var(--bw-muted)',
                      fontSize: 10.5,
                      lineHeight: 1.65,
                    }}
                  >
                    {item.desc}
                  </p>
                </div>
                <Pill tone={item.title === '业务管理员' ? 'green' : 'blue'}>
                  {item.tone}
                </Pill>
              </div>
            </Card>
          ))}
        </div>

        <div className="bw-section">
          <Card>
            <div className="bw-card-head">
              <div>
                <h3>当前账号的字段可见性</h3>
                <p>这里是权限判定后的实际结果，字段隐藏不可通过前端绕过。</p>
              </div>
            </div>
            <TableWrap>
              <table className="bw-table">
                <thead>
                  <tr>
                    <th>字段 / 对象</th>
                    <th>当前结果</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['客户归属与联系人', canSeeContact ? '可见' : '不可见', '按角色与单据关联判断'],
                    ['商机金额', canSeeAmount ? '可见' : '不可见', '销售机会金额属于业务敏感字段'],
                    ['采购成本', view.canSeeCost ? '可见' : '不可见', '销售与销售主管硬隐藏'],
                    ['供应商名称', view.canSeeCost ? '可见' : '不可见', '销售只看到匿名方案 A/B/C'],
                    ['其他团队成员客户', view.role === 'admin' ? '可见' : '不可见', '由团队范围与临时授权决定'],
                  ].map(([field, result, note]) => (
                    <tr key={field}>
                      <td>
                        <span className="bw-cell-title">{field}</span>
                      </td>
                      <td>
                        <Pill
                          tone={
                            result === '可见'
                              ? 'green'
                              : result === '不可见'
                                ? 'muted'
                                : 'blue'
                          }
                        >
                          {result}
                        </Pill>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{note}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Card>
        </div>
      </>
    );
  }

  if (sub === 'pipeline') {
    return (
      <>
        <div className="bw-page-head">
          <div>
            <span className="bw-page-eyebrow">PIPELINE</span>
            <h1>商机管道</h1>
            <p>
              当前范围内共 {customers.length} 个客户、{formatMoney(totalAmount, true)} 商机金额。
            </p>
          </div>
          <div className="bw-page-actions">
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
          title={`数据范围：${view.scope === 'all' ? '全公司' : view.scope === 'team' ? '本团队' : '仅本人'}`}
          text={scopeText}
          tone={view.role === 'admin' ? 'green' : 'amber'}
        />

        <div className="bw-kanban">
          {['初步接洽', '需求确认', '报价中', '商务谈判', '已成交'].map((column) => {
            const items = customers.filter((item) => item.stage === column);
            return (
              <div className="bw-kanban-col" key={column}>
                <div className="bw-kanban-head">
                  <span>{column}</span>
                  <em>{items.length}</em>
                </div>
                {items.map((customer) => (
                  <button
                    type="button"
                    className="bw-kanban-card"
                    key={customer.id}
                    onClick={() => setSelected(customer)}
                  >
                    <strong>{customer.shortName}</strong>
                    <span>{customer.region} · {customer.ownerName}</span>
                    {canSeeAmount ? (
                      <em>{formatMoney(customer.amount, true)}</em>
                    ) : (
                      <em style={{ color: 'var(--bw-soft)' }}>金额不可见</em>
                    )}
                    <div className="bw-tag-list">
                      {customer.tags.slice(0, 2).map((tag) => (
                        <span className="bw-tag" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  </button>
                ))}
                {items.length === 0 ? (
                  <div className="bw-kanban-empty">暂无商机</div>
                ) : null}
              </div>
            );
          })}
        </div>

        {selected ? (
          <CustomerDrawer
            customer={selected}
            ctx={ctx}
            canSeeAmount={canSeeAmount}
            canSeeContact={canSeeContact}
            onClose={() => setSelected(null)}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">CUSTOMER & OPPORTUNITY</span>
          <h1>客户与商机</h1>
          <p>
            按数据范围展示客户与商机；发起询价时会自动带上客户、负责人和协作上下文。
          </p>
        </div>
        <div className="bw-page-actions">
          {canSeeContact ? (
            <button
              type="button"
              className="bw-btn bw-btn-primary bw-btn-md"
              onClick={() => ctx.openNewInquiry()}
            >
              <Plus size={14} />
              发起询价
            </button>
          ) : null}
        </div>
      </div>

      <ScopeBanner
        title={`数据范围：${view.scope === 'all' ? '全公司' : view.scope === 'team' ? '本团队' : '仅本人'}`}
        text={scopeText}
        tone={view.role === 'admin' ? 'green' : 'amber'}
        action={
          <button
            type="button"
            className="bw-link-btn"
            onClick={() => ctx.navigate('crm', 'scope')}
          >
            字段可见性 →
          </button>
        }
      />

      <div className="bw-scope-cards" style={{ marginBottom: 14 }}>
        <div className="bw-scope-card">
          <span>客户总数</span>
          <strong>{customers.length}</strong>
          <small>当前范围内</small>
        </div>
        <div className="bw-scope-card">
          <span>{canSeeAmount ? '商机金额' : '协作客户'}</span>
          <strong>{canSeeAmount ? formatMoney(totalAmount, true) : customers.length}</strong>
          <small>{canSeeAmount ? '不含已关闭商机' : '与询价 / 订单关联'}</small>
        </div>
        <div className="bw-scope-card">
          <span>本周待跟进</span>
          <strong>
            {customers.filter((item) => item.nextFollow.includes('11-2')).length}
          </strong>
          <small>按承诺跟进时间</small>
        </div>
        <div className="bw-scope-card">
          <span>数据范围</span>
          <strong>
            {view.scope === 'all' ? '全公司' : view.scope === 'team' ? '本团队' : '仅本人'}
          </strong>
          <small>{view.teamName}</small>
        </div>
      </div>

      <div className="bw-toolbar">
        <div className="bw-search">
          <Search size={14} />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索客户、地区、负责人或标签"
            aria-label="搜索客户"
          />
        </div>
        <select
          className="bw-select"
          value={stage}
          onChange={(event) => setStage(event.target.value)}
          aria-label="按阶段筛选"
        >
          <option value="all">全部阶段</option>
          {stages.map((item) => (
            <option value={item} key={item}>
              {item}
            </option>
          ))}
        </select>
        <div className="bw-toolbar-spacer" />
        <span style={{ color: 'var(--bw-soft)', fontSize: 10 }}>
          共 {filtered.length} 个客户
        </span>
      </div>

      <Card padded={false}>
        {filtered.length === 0 ? (
          <EmptyState
            icon={<Building2 size={20} />}
            title="没有符合条件的客户"
            text="调整筛选条件，或切换数据范围后查看。"
          />
        ) : (
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>客户</th>
                  <th>地区 / 行业</th>
                  {canSeeContact ? <th>负责人</th> : null}
                  <th>阶段</th>
                  {canSeeAmount ? <th>商机金额</th> : null}
                  <th>下次跟进</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((customer) => (
                  <tr
                    key={customer.id}
                    className="bw-row-click"
                    onClick={() => setSelected(customer)}
                  >
                    <td>
                      <div className="bw-cell-main">
                        <span
                          className="bw-doc-icon"
                          style={{ background: '#f4ead8', color: '#a1743a' }}
                        >
                          <Building2 size={13} />
                        </span>
                        <div>
                          <span className="bw-cell-title">{customer.name}</span>
                          <span className="bw-cell-sub">
                            {customer.tags.slice(0, 2).join(' · ')}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{customer.region}</span>
                      <span className="bw-cell-sub">{customer.industry}</span>
                    </td>
                    {canSeeContact ? (
                      <td>
                        <div className="bw-cell-main">
                          <Avatar name={customer.ownerName} size={22} />
                          <span>{customer.ownerName}</span>
                        </div>
                      </td>
                    ) : null}
                    <td>
                      <Pill
                        tone={
                          customer.stage === '已成交'
                            ? 'green'
                            : customer.stage === '商务谈判'
                              ? 'amber'
                              : 'blue'
                        }
                      >
                        {customer.stage}
                      </Pill>
                    </td>
                    {canSeeAmount ? (
                      <td>
                        <span className="bw-cell-strong">
                          {formatMoney(customer.amount)}
                        </span>
                      </td>
                    ) : null}
                    <td>
                      <span className="bw-cell-muted">{customer.nextFollow}</span>
                    </td>
                    <td className="bw-cell-actions">
                      <button
                        type="button"
                        className="bw-link-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelected(customer);
                        }}
                      >
                        查看 <ArrowUpRight size={10} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>

      {selected ? (
        <CustomerDrawer
          customer={selected}
          ctx={ctx}
          canSeeAmount={canSeeAmount}
          canSeeContact={canSeeContact}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

function CustomerDrawer({
  customer,
  ctx,
  canSeeAmount,
  canSeeContact,
  onClose,
}: {
  customer: Customer;
  ctx: WorkbenchCtx;
  canSeeAmount: boolean;
  canSeeContact: boolean;
  onClose: () => void;
}) {
  const relatedCollabs = ctx.collabs.filter(
    (item) => item.customerId === customer.id,
  );
  const relatedOrders = ctx.orders.filter(
    (item) => item.customerId === customer.id,
  );

  return (
    <Drawer
      title={customer.name}
      subtitle={`${customer.region} · ${customer.industry}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          {canSeeContact ? (
            <Button
              variant="primary"
              icon={<Plus size={13} />}
              onClick={() => {
                onClose();
                ctx.openNewInquiry(customer.name);
              }}
            >
              发起询价
            </Button>
          ) : (
            <Pill tone="muted" dot>
              协作客户 · 只读
            </Pill>
          )}
        </>
      }
    >
      <div className="bw-customer-hero">
        <h2>{customer.shortName}</h2>
        <p>{customer.name}</p>
        <div className="bw-customer-hero-metrics">
          <div>
            <span>阶段</span>
            <strong>{customer.stage}</strong>
          </div>
          {canSeeAmount ? (
            <div>
              <span>商机金额</span>
              <strong>{formatMoney(customer.amount)}</strong>
            </div>
          ) : null}
          <div>
            <span>下次跟进</span>
            <strong>{customer.nextFollow}</strong>
          </div>
          <div>
            <span>关联单据</span>
            <strong>{relatedCollabs.length + relatedOrders.length}</strong>
          </div>
        </div>
      </div>

      <div className="bw-tag-list" style={{ marginBottom: 14 }}>
        {customer.tags.map((tag) => (
          <span className="bw-tag" key={tag}>
            {tag}
          </span>
        ))}
      </div>

      {canSeeContact ? (
        <div className="bw-info-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <div className="bw-info-item">
            <span>负责人</span>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Avatar name={customer.ownerName} size={20} />
              {customer.ownerName}
            </strong>
          </div>
          <div className="bw-info-item">
            <span>联系人</span>
            <strong>{customer.contactName}</strong>
          </div>
          <div className="bw-info-item">
            <span>联系电话</span>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Phone size={11} />
              {customer.contactPhone}
            </strong>
          </div>
          <div className="bw-info-item">
            <span>所在地</span>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <MapPin size={11} />
              {customer.region}
            </strong>
          </div>
        </div>
      ) : (
        <div className="bw-scope-banner bw-scope-amber" style={{ marginBottom: 14 }}>
          <span className="bw-scope-icon">
            <EyeOff size={15} />
          </span>
          <div>
            <strong>联系方式与客户归属已隐藏</strong>
            <p>当前角色仅可查看与协作单据相关的客户名称与交付信息。</p>
          </div>
        </div>
      )}

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>客户备注</h2>
        </div>
        <p
          style={{
            margin: 0,
            color: 'var(--bw-muted)',
            fontSize: 10.5,
            lineHeight: 1.7,
          }}
        >
          {customer.note}
        </p>
      </div>

      <div className="bw-section">
        <div className="bw-section-head">
          <h2>最近动态</h2>
        </div>
        <div className="bw-timeline">
          {customer.activities.map((activity, index) => (
            <div className="bw-timeline-item" key={`${activity.at}-${index}`}>
              <span className={`bw-timeline-dot ${index === 0 ? 'bw-green' : 'bw-muted'}`} />
              <div className="bw-timeline-body">
                <strong>
                  {activity.at}
                  <span>{index === 0 ? '最近' : '记录'}</span>
                </strong>
                <p>{activity.text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {relatedCollabs.length ? (
        <div className="bw-section">
          <div className="bw-section-head">
            <h2>关联询价</h2>
            <span style={{ color: 'var(--bw-soft)', fontSize: 9 }}>
              {relatedCollabs.length} 条
            </span>
          </div>
          <div className="bw-doc-list">
            {relatedCollabs.map((collab) => (
              <button
                type="button"
                className="bw-doc-item"
                key={collab.id}
                onClick={() => {
                  onClose();
                  ctx.openCollab(collab.id);
                }}
                style={{ textAlign: 'left' }}
              >
                <span className="bw-doc-icon">
                  <UserRoundCheck size={13} />
                </span>
                <div style={{ flex: 1 }}>
                  <strong>{collab.no}</strong>
                  <span>
                    {collab.status} · {collab.items.length} 项 · 采购 {collab.assigneeName}
                  </span>
                </div>
                <ArrowUpRight size={13} color="#8a8173" />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}
