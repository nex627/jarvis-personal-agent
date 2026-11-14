/**
 * 组织管理（org_owner 专属）：四 Tab —— 成员 / 积分池 / 用量报表 / 组织信息。
 *
 * 数据红线（P0-3③）：本页只展示组织级聚合数字（成员用量数字/组织余额/
 * 总账流水），零对话内容、零成员私有客户展示。
 * 文案红线：客户可见处零 Token/模型/美元术语。
 */

import { useEffect, useState } from 'react';
import {
  Users,
  Wallet,
  TrendingUp,
  Settings2,
  RefreshCw,
  Loader2,
  UserPlus,
  UserMinus,
  RotateCcw,
  Ticket,
} from 'lucide-react';
import { toast } from 'sonner';

import { PageShell } from '../components/layout/PageShell';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useOrgStore } from '../stores/org';
import { orgApi, type OrgWalletTxItem } from '../api/org';
import { useCreditsStore } from '../stores/credits';

type Tab = 'members' | 'wallet' | 'usage' | 'settings';

const TABS: { key: Tab; label: string; icon: typeof Users }[] = [
  { key: 'members', label: '成员', icon: Users },
  { key: 'wallet', label: '积分池', icon: Wallet },
  { key: 'usage', label: '用量报表', icon: TrendingUp },
  { key: 'settings', label: '组织信息', icon: Settings2 },
];

function fmt(value: number | null | undefined): string {
  return (value ?? 0).toFixed(1);
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const STATUS_LABELS: Record<string, string> = {
  active: '正常',
  disabled: '已停用',
};
const ROLE_LABELS: Record<string, string> = {
  org_owner: '组织管理员',
  member: '成员',
};

export default function OrgManagePage() {
  const [tab, setTab] = useState<Tab>('members');
  const overview = useOrgStore((s) => s.overview);
  const overviewLoaded = useOrgStore((s) => s.overviewLoaded);
  const overviewForbidden = useOrgStore((s) => s.overviewForbidden);
  const loadOverview = useOrgStore((s) => s.loadOverview);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  if (!overviewLoaded) {
    return (
      <PageShell title="组织管理" subtitle="加载中…">
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在加载组织信息…
        </div>
      </PageShell>
    );
  }

  if (overviewForbidden || !overview) {
    return (
      <PageShell title="组织管理" subtitle="仅组织管理员可访问">
        <EmptyState
          icon={Users}
          title="无组织管理权限"
          description="组织管理入口仅对组织管理员（客户主账号）开放；成员如需充值或查询额度，请前往积分中心。"
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      title="组织管理"
      subtitle={`${overview.name} · ${overview.planLabel} · 席位 ${overview.seatsUsed}/${overview.seatsLimit}`}
      badge={
        overview.status === 'active' ? (
          <Badge variant="secondary">正常使用</Badge>
        ) : (
          <Badge variant="destructive">
            {overview.status === 'read_only' ? '已到期（只读）' : '已停用'}
          </Badge>
        )
      }
      tabs={
        <nav
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label="组织管理面板"
        >
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                tab === key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
      }
    >
      {tab === 'members' && (
        <MembersTab
          onRefresh={() => {
            void loadOverview();
            void useOrgStore.getState().loadMembers();
          }}
        />
      )}
      {tab === 'wallet' && <WalletTab />}
      {tab === 'usage' && <UsageTab />}
      {tab === 'settings' && <SettingsTab />}
    </PageShell>
  );
}

// ─── 成员 Tab ──────────────────────────────────────────────────────────────

function MembersTab({ onRefresh }: { onRefresh: () => void }) {
  const members = useOrgStore((s) => s.members);
  const loading = useOrgStore((s) => s.loading);
  const month = useOrgStore((s) => s.membersMonth);
  const overview = useOrgStore((s) => s.overview);
  const [inviting, setInviting] = useState(false);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (members.length === 0 && !loading) {
      void useOrgStore.getState().loadMembers();
    }
  }, [members.length, loading]);

  const handleInvite = async () => {
    setInviting(true);
    try {
      const result = await orgApi.createInvite();
      setInviteCode(result.code);
      toast.success('邀请码已生成，发送给团队成员即可注册加入');
      onRefresh();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '生成邀请码失败');
    } finally {
      setInviting(false);
    }
  };

  const handleDeactivate = async (userId: string, name: string) => {
    setBusyId(userId);
    try {
      await orgApi.deactivateMember(userId, '组织管理员停用');
      toast.success(`已停用 ${name}，席位已释放`);
      onRefresh();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '停用失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleReactivate = async (userId: string, name: string) => {
    setBusyId(userId);
    try {
      await orgApi.reactivateMember(userId);
      toast.success(`已恢复 ${name}`);
      onRefresh();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '恢复失败');
    } finally {
      setBusyId(null);
    }
  };

  /** 【数据范围】切换成员可见范围：仅本人（业务岗）/ 全部（采购等职能岗） */
  const handleDataScope = async (
    userId: string,
    dataScope: 'self' | 'all',
    name: string,
  ) => {
    setBusyId(userId);
    try {
      await orgApi.setMemberDataScope(userId, dataScope);
      toast.success(
        dataScope === 'all'
          ? `已改为「全部」：${name} 可看到全公司单据`
          : `已改为「仅本人」：${name} 只看自己负责的单据`,
      );
      onRefresh();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '设置失败');
    } finally {
      setBusyId(null);
    }
  };

  const seatFull = overview ? overview.seatsUsed >= overview.seatsLimit : false;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={handleInvite} disabled={inviting || seatFull}>
          {inviting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <UserPlus className="h-4 w-4" />
          )}
          邀请成员
        </Button>
        {seatFull && (
          <span className="text-sm text-muted-foreground">
            席位已满（{overview?.seatsUsed}/{overview?.seatsLimit}），升级版本可增加席位
          </span>
        )}
        {inviteCode && (
          <code className="rounded-md border border-border bg-muted px-3 py-1.5 font-mono text-sm tracking-wider">
            {inviteCode}
          </code>
        )}
      </div>

      {loading && members.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在加载成员…
        </div>
      ) : members.length === 0 ? (
        <EmptyState
          icon={Users}
          title="暂无成员"
          description="点击「邀请成员」生成邀请码，团队成员注册后自动加入组织"
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">成员</th>
                <th className="px-4 py-2.5 font-medium">角色</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 font-medium">数据范围</th>
                <th className="px-4 py-2.5 text-right font-medium">
                  本月用量（{month}）
                </th>
                <th className="px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr
                  key={m.userId}
                  className="border-b border-border/60 last:border-0"
                >
                  <td className="px-4 py-2.5">
                    <div className="font-medium">
                      {m.displayName || m.username}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {m.username}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    {ROLE_LABELS[m.orgRole ?? ''] ?? m.orgRole ?? '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge
                      variant={m.status === 'active' ? 'secondary' : 'outline'}
                    >
                      {STATUS_LABELS[m.status] ?? m.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5">
                    {m.orgRole === 'org_owner' || m.orgRole === 'org_manager' ? (
                      <span className="text-xs text-muted-foreground">全部（管理）</span>
                    ) : m.status === 'active' ? (
                      <div className="flex items-center gap-1">
                        {(['self', 'all'] as const).map((v) => (
                          <button
                            key={v}
                            type="button"
                            disabled={busyId === m.userId}
                            onClick={() => void handleDataScope(m.userId, v, m.displayName || m.username)}
                            title={
                              v === 'self'
                                ? '只看自己负责的客户/单据（业务岗）'
                                : '看全公司单据并做后续动作（采购/单证/车间/财务）'
                            }
                            className={
                              (m.dataScope ?? 'self') === v
                                ? 'rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground'
                                : 'rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted'
                            }
                          >
                            {v === 'self' ? '仅本人' : '全部'}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {fmt(m.monthUsed)}
                    <span className="ml-1 text-xs text-muted-foreground">
                      / {overview ? overview.monthlySeatCap : '—'} 积分
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {m.orgRole === 'org_owner' ? (
                      <span className="text-xs text-muted-foreground">—</span>
                    ) : m.status === 'active' ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === m.userId}
                        onClick={() =>
                          void handleDeactivate(
                            m.userId,
                            m.displayName || m.username,
                          )
                        }
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                        停用
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === m.userId}
                        onClick={() =>
                          void handleReactivate(
                            m.userId,
                            m.displayName || m.username,
                          )
                        }
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        恢复
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        成员停用后席位立即释放，可邀请新成员；90 天内可恢复。成员的对话内容与私有客户不会展示给组织管理员。
      </p>
    </div>
  );
}

// ─── 积分池 Tab ────────────────────────────────────────────────────────────

function WalletTab() {
  const overview = useOrgStore((s) => s.overview);
  const summary = useCreditsStore((s) => s.summary);
  const loadSummary = useCreditsStore((s) => s.loadSummary);
  const [items, setItems] = useState<OrgWalletTxItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const LIMIT = 20;

  const load = async (nextOffset = 0) => {
    setLoading(true);
    try {
      const result = await orgApi.getWalletTransactions(LIMIT, nextOffset);
      setItems(result.items);
      setTotal(result.total);
      setOffset(nextOffset);
    } catch {
      /* 静默 */
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(0);
    void loadSummary();
  }, [loadSummary]);

  const handleRedeem = async () => {
    const trimmed = code.trim();
    if (!trimmed) return;
    setRedeeming(true);
    try {
      const { creditsApi } = await import('../api/credits');
      const result = await creditsApi.redeem(trimmed);
      toast.success(result.message || '兑换成功，积分已入组织池');
      setCode('');
      await Promise.all([load(0), loadSummary()]);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '兑换失败');
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <section
          className="rounded-xl border border-border bg-card p-5"
          aria-label="组织剩余额度"
        >
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Wallet className="h-4 w-4" />
            组织剩余额度
          </div>
          <div className="mt-2 text-4xl font-semibold tabular-nums">
            {fmt(overview?.balance ?? summary?.orgBalance ?? 0)}
            <span className="ml-1 text-base font-normal text-muted-foreground">
              积分
            </span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            含赠送部分 {fmt(overview?.grantedBalance ?? 0)} 积分（随版本年度作废）
          </p>
        </section>

        <section
          className="rounded-xl border border-border bg-card p-5"
          aria-label="充值"
        >
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Ticket className="h-4 w-4" />
            兑换充值
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            已向服务商付款？输入对方提供的兑换码，积分即时入组织池，全员共享。
          </p>
          <div className="mt-3 flex gap-2">
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="请输入16位兑换码"
              maxLength={64}
              className="font-mono tracking-wider"
              aria-label="兑换码"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !redeeming) void handleRedeem();
              }}
            />
            <Button
              onClick={handleRedeem}
              disabled={redeeming || !code.trim()}
            >
              {redeeming ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                '兑换'
              )}
            </Button>
          </div>
        </section>

        <section
          className="rounded-xl border border-border bg-card p-5"
          aria-label="版本信息"
        >
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <TrendingUp className="h-4 w-4" />
            版本信息
          </div>
          <dl className="mt-2 space-y-1.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">当前版本</dt>
              <dd className="font-medium">{overview?.planLabel ?? '—'}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">有效期至</dt>
              <dd className="font-medium">
                {overview?.validTo ? fmtDate(overview.validTo) : '不过期'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">席位月上限</dt>
              <dd className="font-medium tabular-nums">
                {overview ? overview.monthlySeatCap : '—'} 积分/月
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <section aria-label="组织总账流水">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium text-foreground">
            组织总账流水（共 {total} 条）
          </h2>
          <Button variant="outline" size="sm" onClick={() => void load(offset)}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
        {loading && items.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            正在加载流水…
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title="暂无组织流水"
            description="充值或成员消耗后，这里会显示组织积分池的全部变动记录"
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">时间</th>
                  <th className="px-4 py-2.5 font-medium">事由</th>
                  <th className="px-4 py-2.5 text-right font-medium">变动</th>
                  <th className="px-4 py-2.5 text-right font-medium">
                    组织余额
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr
                    key={t.id}
                    className="border-b border-border/60 last:border-0"
                  >
                    <td className="px-4 py-2.5 text-muted-foreground tabular-nums">
                      {fmtDate(t.created_at)}
                    </td>
                    <td className="px-4 py-2.5">{t.reason}</td>
                    <td
                      className={`px-4 py-2.5 text-right font-medium tabular-nums ${
                        t.amount >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-foreground'
                      }`}
                    >
                      {t.amount >= 0 ? '+' : ''}
                      {fmt(t.amount)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-muted-foreground tabular-nums">
                      {fmt(t.balance_after)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted-foreground">
              <span>
                第 {offset + 1}-{Math.min(offset + LIMIT, total)} 条 / 共 {total} 条
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => void load(Math.max(0, offset - LIMIT))}
                >
                  上一页
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset + LIMIT >= total}
                  onClick={() => void load(offset + LIMIT)}
                >
                  下一页
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// ─── 用量报表 Tab ──────────────────────────────────────────────────────────

function UsageTab() {
  const [items, setItems] = useState<
    Array<{ user_id: string; username: string | null; display_name: string | null; credits_used: number; request_count: number }>
  >([]);
  const [month, setMonth] = useState('');
  const [loading, setLoading] = useState(false);

  const load = async (m?: string) => {
    setLoading(true);
    try {
      const result = await orgApi.getMonthlyUsage(m);
      setItems(result.items);
      setMonth(result.month);
    } catch {
      /* 静默 */
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-foreground">
          成员月度用量（{month || '…'}）
        </h2>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      </div>
      {loading && items.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在加载报表…
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={TrendingUp}
          title="本月暂无用量"
          description="成员使用 AI 功能后，这里会按成员汇总本月积分用量数字"
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">成员</th>
                <th className="px-4 py-2.5 text-right font-medium">
                  本月用量（积分）
                </th>
                <th className="px-4 py-2.5 text-right font-medium">请求数</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr
                  key={r.user_id}
                  className="border-b border-border/60 last:border-0"
                >
                  <td className="px-4 py-2.5">
                    {r.display_name || r.username || r.user_id}
                  </td>
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                    {fmt(r.credits_used)}
                  </td>
                  <td className="px-4 py-2.5 text-right text-muted-foreground tabular-nums">
                    {r.request_count}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        报表只展示成员用量数字汇总，不包含对话内容。
      </p>
    </div>
  );
}

// ─── 组织信息 Tab ──────────────────────────────────────────────────────────

function SettingsTab() {
  const overview = useOrgStore((s) => s.overview);
  const loadOverview = useOrgStore((s) => s.loadOverview);
  const [name, setName] = useState(overview?.name ?? '');
  const [sharing, setSharing] = useState(overview?.crmSharingEnabled ?? true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (overview) {
      setName(overview.name);
      setSharing(overview.crmSharingEnabled);
    }
  }, [overview]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await orgApi.updateSettings({ name: name.trim(), crmSharingEnabled: sharing });
      toast.success('组织信息已保存');
      await loadOverview();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-xl space-y-6">
      <section className="rounded-xl border border-border bg-card p-5">
        <h2 className="text-sm font-medium text-foreground">基本信息</h2>
        <div className="mt-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="org-name">组织名称</Label>
            <Input
              id="org-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              placeholder="输入组织名称"
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <div className="text-sm font-medium">客户共享功能</div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                开启后，成员可将自己的客户主动共享到组织共享池；共享池客户留在组织，成员离职不随人走。
              </p>
            </div>
            <label className="ml-4 inline-flex cursor-pointer items-center">
              <input
                type="checkbox"
                checked={sharing}
                onChange={(e) => setSharing(e.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
                aria-label="客户共享功能开关"
              />
            </label>
          </div>
          <Button onClick={handleSave} disabled={saving || !name.trim()}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            保存
          </Button>
        </div>
      </section>

      {/* 端云分工（edge）T03：数据与安全开关（masking / 纯本地聊天） */}
      <EdgeSwitchesSection />
      <p className="text-xs text-muted-foreground">
        组织管理员可以查看组织余额与成员用量数字，但不能查看成员的对话内容与私有客户。
      </p>
    </div>
  );
}

/** 数据与安全开关区（组织级；改动即时生效并留痕） */
function EdgeSwitchesSection() {
  const [masking, setMasking] = useState(false);
  const [pureLocal, setPureLocal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void orgApi.getEdgeSwitches()
      .then((r) => {
        if (cancelled) return;
        setMasking(r.maskingEnabled);
        setPureLocal(r.pureLocalChat);
      })
      .catch(() => { /* 加载失败保持默认关闭 */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const update = async (patch: { maskingEnabled?: boolean; pureLocalChat?: boolean }, key: string) => {
    setSavingKey(key);
    try {
      await orgApi.updateEdgeSwitches(patch);
      toast.success('设置已保存（即时生效）');
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '保存失败');
      // 回滚 UI 状态
      if (patch.maskingEnabled !== undefined) setMasking(!patch.maskingEnabled);
      if (patch.pureLocalChat !== undefined) setPureLocal(!patch.pureLocalChat);
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="text-sm font-medium text-foreground">数据与安全</h2>
      {loading ? (
        <div className="mt-4 flex justify-center py-4">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <div className="text-sm font-medium">发送前隐藏敏感信息</div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                开启后，成员把资料发给 AI 时，客户名称、邮箱、电话会自动替换为编号，
                编号与原文的对应关系只保存在成员自己的电脑上。
              </p>
            </div>
            <label className="ml-4 inline-flex cursor-pointer items-center">
              <input
                type="checkbox"
                checked={masking}
                disabled={savingKey === 'masking'}
                onChange={(e) => {
                  setMasking(e.target.checked);
                  void update({ maskingEnabled: e.target.checked }, 'masking');
                }}
                className="h-4 w-4 accent-[var(--primary)]"
                aria-label="发送前隐藏敏感信息开关"
              />
            </label>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <div className="text-sm font-medium">聊天记录只存本机</div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                开启后，成员的新聊天内容只保存在其本人电脑的加密库里，云端不再保留副本
                （在电脑上安装客户端后生效）。历史云端数据可由成员自助下迁。
              </p>
            </div>
            <label className="ml-4 inline-flex cursor-pointer items-center">
              <input
                type="checkbox"
                checked={pureLocal}
                disabled={savingKey === 'pureLocal'}
                onChange={(e) => {
                  setPureLocal(e.target.checked);
                  void update({ pureLocalChat: e.target.checked }, 'pureLocal');
                }}
                className="h-4 w-4 accent-[var(--primary)]"
                aria-label="聊天记录只存本机开关"
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
