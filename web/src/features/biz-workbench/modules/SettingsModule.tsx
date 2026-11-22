import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Bell,
  BellRing,
  Building2,
  Check,
  Clock3,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  ShieldOff,
  UserRound,
  UsersRound,
} from 'lucide-react';
import type { WorkbenchCtx } from '../ctx';
import type { AuditEvent, Grant, Scope, User } from '../types';
import {
  formatNumber,
  roleLabel,
  scopeLabel,
  visibleCustomers,
} from '../helpers';
import {
  Avatar,
  Card,
  CardHead,
  EmptyState,
  Field,
  Metric,
  Modal,
  Pill,
  ScopeBanner,
  TableWrap,
} from '../ui';
import {
  AUDIT_EVENTS,
  GRANTS,
  TEAMS,
  USERS,
} from '../data';

export type SettingsTab = 'account' | 'notifications' | 'permissions';

type NotifKey =
  | 'quote'
  | 'quoteChange'
  | 'shipment'
  | 'overdue'
  | 'daily'
  | 'sound';

type NotifPrefs = Record<NotifKey, boolean>;

export function SettingsModule({
  ctx,
  tab,
  onTabChange,
}: {
  ctx: WorkbenchCtx;
  tab: string;
  onTabChange: (tab: SettingsTab) => void;
}) {
  const { view } = ctx;
  const active: SettingsTab =
    tab === 'notifications' || tab === 'permissions' ? tab : 'account';
  const [users, setUsers] = useState<User[]>(USERS);
  const [grants, setGrants] = useState<Grant[]>(GRANTS);
  const [audit, setAudit] = useState<AuditEvent[]>(AUDIT_EVENTS);
  const [grantOpen, setGrantOpen] = useState(false);
  const [prefs, setPrefs] = useState<NotifPrefs>({
    quote: true,
    quoteChange: true,
    shipment: true,
    overdue: true,
    daily: false,
    sound: false,
  });

  const tabs: Array<{
    key: SettingsTab;
    label: string;
    icon: typeof UserRound;
    hidden: boolean;
  }> = [
    { key: 'account', label: '账户与数据范围', icon: UserRound, hidden: false },
    { key: 'notifications', label: '通知偏好', icon: Bell, hidden: false },
    {
      key: 'permissions',
      label: '权限与成员',
      icon: ShieldCheck,
      hidden: !view.canManagePermissions,
    },
  ];

  const scopedCustomers = visibleCustomers(view, ctx.customers);

  const changeScope = (userId: string, scope: Scope) => {
    setUsers((list) =>
      list.map((item) =>
        item.id === userId
          ? { ...item, scope, title: item.title }
          : item,
      ),
    );
    const user = users.find((item) => item.id === userId);
    setAudit((list) => [
      {
        id: `a-${Date.now()}`,
        at: '刚刚',
        actor: view.name,
        action: '调整成员数据范围',
        object: `${user?.name ?? userId} → ${scopeLabel(scope)}`,
        result: '成功',
      },
      ...list,
    ]);
    toast.success('数据范围已更新', {
      description: `${user?.name ?? ''} → ${scopeLabel(scope)}，变更已写入审计。`,
    });
  };

  const revokeGrant = (grant: Grant) => {
    setGrants((list) =>
      list.map((item) =>
        item.id === grant.id ? { ...item, status: '已失效' } : item,
      ),
    );
    setAudit((list) => [
      {
        id: `a-${Date.now()}`,
        at: '刚刚',
        actor: view.name,
        action: '回收临时授权',
        object: `${grant.userName} · ${grant.target}`,
        result: '成功',
      },
      ...list,
    ]);
    toast.success('临时授权已回收', {
      description: `${grant.userName} · ${grant.target}`,
    });
  };

  const createGrant = (payload: {
    userId: string;
    target: string;
    reason: string;
    expires: string;
  }) => {
    const user = users.find((item) => item.id === payload.userId);
    if (!user || !payload.target.trim()) return;
    const grant: Grant = {
      id: `g-${Date.now()}`,
      userId: user.id,
      userName: user.name,
      target: payload.target.trim(),
      reason: payload.reason.trim() || '临时协作需要',
      expires: payload.expires || '11-30 23:59',
      status: '生效中',
      grantedBy: view.name,
    };
    setGrants((list) => [grant, ...list]);
    setAudit((list) => [
      {
        id: `a-${Date.now()}`,
        at: '刚刚',
        actor: view.name,
        action: '新增临时授权',
        object: `${user.name} · ${grant.target}`,
        result: '成功',
      },
      ...list,
    ]);
    setGrantOpen(false);
    toast.success('临时授权已创建', {
      description: `${user.name} · ${grant.target} · ${grant.expires} 到期`,
    });
  };

  const togglePref = (key: NotifKey, label: string) => {
    setPrefs((value) => ({ ...value, [key]: !value[key] }));
    toast.success(`${label}已${prefs[key] ? '关闭' : '开启'}`);
  };

  return (
    <>
      <div className="bw-page-head">
        <div>
          <span className="bw-page-eyebrow">SETTINGS</span>
          <h1>设置</h1>
          <p>
            权限与成员统一在设置中维护，业务模块只展示数据范围结果和跳转入口。
          </p>
        </div>
        <div className="bw-page-actions">
          <Pill tone={view.canManagePermissions ? 'green' : 'muted'}>
            {view.canManagePermissions
              ? '业务管理员'
              : `${roleLabel(view.role)} · 只读`}
          </Pill>
        </div>
      </div>

      <div className="bw-settings-grid">
        <aside className="bw-settings-nav">
          {tabs
            .filter((item) => !item.hidden)
            .map((item) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.key}
                  className={active === item.key ? 'bw-active' : ''}
                  onClick={() => onTabChange(item.key)}
                >
                  <Icon size={14} />
                  {item.label}
                </button>
              );
            })}
          <div className="bw-permission-note" style={{ margin: '12px 8px 0' }}>
            <Lock size={13} />
            数据范围与临时授权只在这里配置，不散落在业务模块。
          </div>
        </aside>

        <div className="bw-stack">
          {active === 'account' ? (
            <AccountPanel
              ctx={ctx}
              scopedCount={scopedCustomers.length}
            />
          ) : null}
          {active === 'notifications' ? (
            <NotificationsPanel prefs={prefs} onToggle={togglePref} />
          ) : null}
          {active === 'permissions' && view.canManagePermissions ? (
            <PermissionsPanel
              users={users}
              grants={grants}
              audit={audit}
              onChangeScope={changeScope}
              onRevoke={revokeGrant}
              onNewGrant={() => setGrantOpen(true)}
            />
          ) : null}
          {active === 'permissions' && !view.canManagePermissions ? (
            <Card>
              <EmptyState
                icon={<ShieldOff size={22} />}
                title="没有权限管理权限"
                text="只有业务管理员可以在设置中调整成员范围、团队与临时授权。"
              />
            </Card>
          ) : null}
        </div>
      </div>

      {grantOpen ? (
        <GrantModal
          users={users.filter(
            (item) => item.status === 'active' && item.id !== view.userId,
          )}
          onClose={() => setGrantOpen(false)}
          onCreate={createGrant}
        />
      ) : null}
    </>
  );
}

/* ── 账户与数据范围 ───────────────────────────────────────────────────── */

function AccountPanel({
  ctx,
  scopedCount,
}: {
  ctx: WorkbenchCtx;
  scopedCount: number;
}) {
  const { view } = ctx;
  const source =
    view.role === 'admin'
      ? '角色默认 · 业务管理员拥有全公司范围'
      : view.role === 'manager'
        ? '团队默认 · 销售主管默认本团队范围'
        : view.role === 'sales'
          ? '角色默认 · 销售仅本人客户'
          : '角色默认 · 按协作单据限定字段';

  return (
    <>
      <Card>
        <div className="bw-profile-strip">
          <Avatar name={view.name} size={46} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2>{view.name}</h2>
            <p>
              {view.title} · {view.teamName} · {roleLabel(view.role)}
            </p>
          </div>
          <Pill tone="blue">账号正常</Pill>
        </div>
        <div className="bw-info-grid">
          <div className="bw-info-item">
            <span>账号角色</span>
            <strong>{roleLabel(view.role)}</strong>
          </div>
          <div className="bw-info-item">
            <span>所属团队</span>
            <strong>{view.teamName}</strong>
          </div>
          <div className="bw-info-item">
            <span>数据范围</span>
            <strong>{scopeLabel(view.scope)}</strong>
          </div>
          <div className="bw-info-item">
            <span>可见客户</span>
            <strong>{formatNumber(scopedCount)} 个</strong>
          </div>
          <div className="bw-info-item">
            <span>成本层权限</span>
            <strong>{view.canSeeCost ? '已授权' : '未授权'}</strong>
          </div>
          <div className="bw-info-item">
            <span>权限管理</span>
            <strong>{view.canManagePermissions ? '可维护' : '不可维护'}</strong>
          </div>
        </div>
      </Card>

      <Card>
        <CardHead
          title="权限来源"
          subtitle="最终可见范围 = 角色默认 ∩ 团队范围 ∪ 临时授权"
          action={<Pill tone="amber">统一在设置维护</Pill>}
        />
        <div className="bw-kv">
          <span>角色默认</span>
          <strong>{source}</strong>
        </div>
        <div className="bw-kv">
          <span>团队范围</span>
          <strong>
            {view.scope === 'team'
              ? `${view.teamName} 全部成员`
              : view.scope === 'all'
                ? '全公司'
                : '不适用（仅本人）'}
          </strong>
        </div>
        <div className="bw-kv">
          <span>临时授权</span>
          <strong>
            {view.role === 'sales'
              ? '当前无生效授权'
              : '按需申请，到期自动失效'}
          </strong>
        </div>
        <div className="bw-kv">
          <span>成本层</span>
          <strong>
            {view.canSeeCost
              ? '可查看采购成本与供应商'
              : '硬隐藏采购成本、供应商与毛利'}
          </strong>
        </div>
      </Card>

      <div className="bw-scope-cards">
        {[
          {
            label: '字段级隔离',
            value: view.canSeeCost ? '成本可见' : '成本隐藏',
            hint: '按角色返回不同字段',
          },
          {
            label: '行级隔离',
            value: scopeLabel(view.scope),
            hint: '查询自动附带范围条件',
          },
          {
            label: '临时授权',
            value: '到期失效',
            hint: '授权变更写入审计',
          },
          {
            label: '越权访问',
            value: '直接拒绝',
            hint: '接口返回 403，不返回空数据',
          },
        ].map((item) => (
          <div className="bw-scope-card" key={item.label}>
            <span>{item.label}</span>
            <strong style={{ fontSize: 14 }}>{item.value}</strong>
            <small>{item.hint}</small>
          </div>
        ))}
      </div>

      <Card>
        <CardHead title="安全与登录" subtitle="账号级安全设置" />
        <div className="bw-doc-list">
          <div className="bw-doc-item">
            <span className="bw-doc-icon">
              <KeyRound size={13} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>登录密码</strong>
              <span>最近修改 30 天前，建议定期更换。</span>
            </div>
            <button
              type="button"
              className="bw-link-btn"
              onClick={() => toast('密码修改请前往账号安全中心')}
            >
              修改
            </button>
          </div>
          <div className="bw-doc-item">
            <span className="bw-doc-icon">
              <Clock3 size={13} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>登录设备</strong>
              <span>当前设备 · Chrome · 上海</span>
            </div>
            <Pill tone="green">安全</Pill>
          </div>
        </div>
      </Card>
    </>
  );
}

/* ── 通知偏好 ─────────────────────────────────────────────────────────── */

function NotificationsPanel({
  prefs,
  onToggle,
}: {
  prefs: NotifPrefs;
  onToggle: (key: NotifKey, label: string) => void;
}) {
  const items: Array<{
    key: NotifKey;
    title: string;
    text: string;
    icon: typeof Bell;
  }> = [
    {
      key: 'quote',
      title: '询价待办',
      text: '采购收到新的询价、销售收到新的报价时通知。',
      icon: BellRing,
    },
    {
      key: 'quoteChange',
      title: '报价版本变更',
      text: '采购调整成本或方案并生成新版本时通知发起销售。',
      icon: BellRing,
    },
    {
      key: 'shipment',
      title: '出库与物流通知',
      text: '出库、部分出库、签收与异常提醒。出库只通知、不要求销售确认。',
      icon: Bell,
    },
    {
      key: 'overdue',
      title: '应收逾期提醒',
      text: '应收到期前 3 天与逾期当天通知订单负责人。',
      icon: Bell,
    },
    {
      key: 'daily',
      title: '每日工作摘要',
      text: '每天 09:00 汇总昨日询价、订单、回款与异常。',
      icon: Bell,
    },
    {
      key: 'sound',
      title: '声音提醒',
      text: '仅对高优先级待办与出库异常生效。',
      icon: Bell,
    },
  ];

  return (
    <>
      <ScopeBanner
        title="通知与待办分开记录"
        text="通知负责“送达”，待办负责“闭环”。阅读通知不会自动完成任务，处理动作会写入业务时间线。"
        tone="blue"
      />
      <Card>
        <CardHead
          title="通知偏好"
          subtitle={`${Object.values(prefs).filter(Boolean).length} 项已开启`}
          action={<Pill tone="blue">即时生效</Pill>}
        />
        <div className="bw-doc-list">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <div className="bw-doc-item" key={item.key}>
                <span className="bw-doc-icon">
                  <Icon size={13} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{item.title}</strong>
                  <span>{item.text}</span>
                </div>
                <button
                  type="button"
                  className={`bw-switch ${prefs[item.key] ? 'bw-on' : ''}`}
                  aria-pressed={prefs[item.key]}
                  aria-label={item.title}
                  onClick={() => onToggle(item.key, item.title)}
                />
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <CardHead title="免打扰时段" subtitle="仅高优先级事项会穿透" />
        <div className="bw-info-grid">
          <div className="bw-info-item">
            <span>工作日</span>
            <strong>20:00 – 08:30</strong>
          </div>
          <div className="bw-info-item">
            <span>周末</span>
            <strong>全天免打扰</strong>
          </div>
          <div className="bw-info-item">
            <span>穿透规则</span>
            <strong>出库异常 / 逾期提醒</strong>
          </div>
          <div className="bw-info-item">
            <span>汇总推送</span>
            <strong>次日 09:00</strong>
          </div>
        </div>
        <div className="bw-permission-note" style={{ marginTop: 12 }}>
          <Bell size={14} />
          免打扰只影响提醒方式，待办仍会按时生成，截止时间不会顺延。
        </div>
      </Card>
    </>
  );
}

/* ── 权限与成员 ───────────────────────────────────────────────────────── */

function PermissionsPanel({
  users,
  grants,
  audit,
  onChangeScope,
  onRevoke,
  onNewGrant,
}: {
  users: User[];
  grants: Grant[];
  audit: AuditEvent[];
  onChangeScope: (userId: string, scope: Scope) => void;
  onRevoke: (grant: Grant) => void;
  onNewGrant: () => void;
}) {
  const [tab, setTab] = useState<'members' | 'grants' | 'audit'>('members');
  const activeGrants = grants.filter((item) => item.status !== '已失效');
  const costUsers = users.filter((item) => item.canSeeCost).length;

  const teamMembers = useMemo(
    () =>
      TEAMS.map((team) => ({
        ...team,
        members: users.filter((user) => user.teamId === team.id),
      })),
    [users],
  );

  return (
    <>
      <ScopeBanner
        title="权限与成员统一维护"
        text="成员范围、团队、临时授权与审计集中在这里；业务模块不再出现独立的权限入口。"
        tone="green"
        action={<Pill tone="green">仅业务管理员</Pill>}
      />

      <div className="bw-metrics">
        <Metric
          label="成员"
          value={String(users.length)}
          hint="含邀请中账号"
          tone="blue"
          icon={<UsersRound size={15} />}
        />
        <Metric
          label="团队"
          value={String(TEAMS.length)}
          hint="销售 / 采购 / 单证"
          tone="bronze"
          icon={<Building2 size={15} />}
        />
        <Metric
          label="生效授权"
          value={String(activeGrants.length)}
          hint="到期自动失效"
          tone="amber"
          icon={<KeyRound size={15} />}
        />
        <Metric
          label="成本层可见"
          value={String(costUsers)}
          hint="采购 + 管理员"
          tone="green"
          icon={<ShieldCheck size={15} />}
        />
      </div>

      <div className="bw-tabs">
        {[
          { key: 'members' as const, label: '成员与范围', count: users.length },
          { key: 'grants' as const, label: '临时授权', count: activeGrants.length },
          { key: 'audit' as const, label: '审计日志', count: audit.length },
        ].map((item) => (
          <button
            type="button"
            key={item.key}
            className={`bw-tab ${tab === item.key ? 'bw-active' : ''}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
            <em>{item.count}</em>
          </button>
        ))}
      </div>

      {tab === 'members' ? (
        <>
          <div className="bw-card">
            <TableWrap>
              <table className="bw-table">
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>角色</th>
                    <th>团队</th>
                    <th>数据范围</th>
                    <th>成本层</th>
                    <th>状态</th>
                    <th>最近活跃</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td>
                        <div className="bw-cell-main">
                          <Avatar name={user.name} size={24} />
                          <div>
                            <span className="bw-cell-title">{user.name}</span>
                            <span className="bw-cell-sub">{user.email}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{user.title}</span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">
                          {TEAMS.find((team) => team.id === user.teamId)?.name ??
                            '—'}
                        </span>
                      </td>
                      <td>
                        <select
                          className="bw-select"
                          value={user.scope}
                          onChange={(event) =>
                            onChangeScope(user.id, event.target.value as Scope)
                          }
                          aria-label={`调整 ${user.name} 的数据范围`}
                        >
                          <option value="self">仅本人</option>
                          <option value="team">本团队</option>
                          <option value="all">全公司</option>
                        </select>
                      </td>
                      <td>
                        {user.canSeeCost ? (
                          <Pill tone="green">可见</Pill>
                        ) : (
                          <Pill tone="muted">
                            <Lock size={10} />
                            硬隐藏
                          </Pill>
                        )}
                      </td>
                      <td>
                        <Pill
                          tone={
                            user.status === 'active'
                              ? 'green'
                              : user.status === 'invited'
                                ? 'blue'
                                : 'muted'
                          }
                          dot={user.status === 'active'}
                        >
                          {user.status === 'active'
                            ? '正常'
                            : user.status === 'invited'
                              ? '待加入'
                              : '已停用'}
                        </Pill>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{user.lastActive}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>

          <Card>
            <CardHead
              title="团队"
              subtitle="销售团队为销售主管 + 销售的单层结构"
            />
            <div className="bw-team-grid">
              {teamMembers.map((team) => (
                <div className="bw-team-card" key={team.id}>
                  <h4>{team.name}</h4>
                  <p>{team.focus}</p>
                  <div className="bw-team-meta">
                    <span>主管：{team.managerName}</span>
                    <span>{team.members.length} 人</span>
                  </div>
                  <div className="bw-team-avatars">
                    {team.members.map((member) => (
                      <Avatar key={member.id} name={member.name} size={24} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="bw-permission-note" style={{ marginTop: 12 }}>
              <ShieldOff size={14} />
              销售与销售主管不可授予成本层权限；采购成本与供应商名称对其始终硬隐藏。
            </div>
          </Card>
        </>
      ) : null}

      {tab === 'grants' ? (
        <Card padded={false}>
          <div style={{ padding: '18px 18px 0' }}>
            <CardHead
              title="临时授权"
              subtitle="按需开放，到期自动失效；续期需重新审批"
              action={
                <button
                  type="button"
                  className="bw-btn bw-btn-primary bw-btn-sm"
                  onClick={onNewGrant}
                >
                  <Plus size={12} />
                  新增授权
                </button>
              }
            />
          </div>
          {grants.length === 0 ? (
            <EmptyState
              icon={<KeyRound size={20} />}
              title="暂无临时授权"
              text="需要跨范围协作时，可创建有期限的只读授权。"
            />
          ) : (
            <TableWrap>
              <table className="bw-table">
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>授权范围</th>
                    <th>原因</th>
                    <th>到期</th>
                    <th>状态</th>
                    <th>授予人</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {grants.map((grant) => (
                    <tr key={grant.id}>
                      <td>
                        <span className="bw-cell-strong">{grant.userName}</span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{grant.target}</span>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{grant.reason}</span>
                      </td>
                      <td>
                        <span
                          className="bw-cell-muted"
                          style={{
                            color:
                              grant.status === '即将到期'
                                ? 'var(--bw-amber)'
                                : undefined,
                          }}
                        >
                          {grant.expires}
                        </span>
                      </td>
                      <td>
                        <Pill
                          tone={
                            grant.status === '生效中'
                              ? 'green'
                              : grant.status === '即将到期'
                                ? 'amber'
                                : 'muted'
                          }
                          dot={grant.status === '生效中'}
                        >
                          {grant.status}
                        </Pill>
                      </td>
                      <td>
                        <span className="bw-cell-muted">{grant.grantedBy}</span>
                      </td>
                      <td className="bw-cell-actions">
                        {grant.status !== '已失效' ? (
                          <button
                            type="button"
                            className="bw-link-btn"
                            style={{ color: 'var(--bw-red)' }}
                            onClick={() => onRevoke(grant)}
                          >
                            回收
                          </button>
                        ) : (
                          <span className="bw-cell-muted">已失效</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      ) : null}

      {tab === 'audit' ? (
        <Card padded={false}>
          <div style={{ padding: '18px 18px 0' }}>
            <CardHead
              title="审计日志"
              subtitle="权限变更与敏感访问全量留痕"
              action={<Pill tone="blue">不可修改</Pill>}
            />
          </div>
          <TableWrap>
            <table className="bw-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>动作</th>
                  <th>对象</th>
                  <th>结果</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((event) => (
                  <tr key={event.id}>
                    <td>
                      <span className="bw-cell-muted">{event.at}</span>
                    </td>
                    <td>
                      <span className="bw-cell-strong">{event.actor}</span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{event.action}</span>
                    </td>
                    <td>
                      <span className="bw-cell-muted">{event.object}</span>
                    </td>
                    <td>
                      <Pill
                        tone={event.result === '成功' ? 'green' : 'red'}
                        dot
                      >
                        {event.result}
                      </Pill>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      ) : null}
    </>
  );
}

/* ── 新增临时授权 ─────────────────────────────────────────────────────── */

function GrantModal({
  users,
  onClose,
  onCreate,
}: {
  users: User[];
  onClose: () => void;
  onCreate: (payload: {
    userId: string;
    target: string;
    reason: string;
    expires: string;
  }) => void;
}) {
  const [userId, setUserId] = useState(users[0]?.id ?? '');
  const [target, setTarget] = useState('查看指定客户（只读）');
  const [reason, setReason] = useState('');
  const [expires, setExpires] = useState('11-29 23:59');

  return (
    <Modal
      title="新增临时授权"
      subtitle="临时授权用于跨团队协作，到期自动失效并写入审计。"
      onClose={onClose}
      width={560}
      footer={
        <>
          <button
            type="button"
            className="bw-btn bw-btn-ghost bw-btn-md"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="bw-btn bw-btn-primary bw-btn-md"
            disabled={!userId || !target.trim()}
            onClick={() => onCreate({ userId, target, reason, expires })}
          >
            <Check size={13} />
            创建授权
          </button>
        </>
      }
    >
      <div className="bw-form-grid">
        <Field label="成员">
          <select
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
          >
            {users.map((user) => (
              <option value={user.id} key={user.id}>
                {user.name} · {user.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="到期时间" hint="最长 30 天">
          <input
            value={expires}
            onChange={(event) => setExpires(event.target.value)}
          />
        </Field>
        <Field label="授权范围" className="bw-span-2">
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder="例如：查看华东销售一组客户（只读）"
          />
        </Field>
        <Field label="申请原因" className="bw-span-2">
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="说明协作场景，便于后续审计追溯"
          />
        </Field>
      </div>
      <div className="bw-permission-note" style={{ marginTop: 12 }}>
        <ShieldCheck size={14} />
        临时授权只能扩大行级数据范围，不能授予成本层权限；成本层始终仅采购与业务管理员可见。
      </div>
    </Modal>
  );
}
