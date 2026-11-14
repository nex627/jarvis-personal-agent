/**
 * 我的组织（前台 · 所有人可见）
 *
 * ── 这一页在纠正什么 ──────────────────────────────────────────────────────
 * 早先「组织」是平台给分配的：一个人在哪个租户里，登录就落在哪个组织，
 * 想多进一个组只能让平台去开账号。现在按真实形态做成**群组**：
 *
 *   · 谁都能建一个组，建完就是群主（owner）；
 *   · 别人拿邀请码进、或者按群设置申请、或直接加入（open）；
 *   · 同一个人在 A 组是群主、在 B 组是普通成员 —— 角色是**组内身份**；
 *   · 平台不在这里出现：平台只管审核与解散（在 /console/orgs）。
 *
 * ── 为什么切组要写 localStorage ──────────────────────────────────────────
 * /admin/v1 的所有查询都按 org_id 硬隔离，服务端得知道「这一屏站在哪个组」。
 * 切组写 X-Base-Org 头，服务端按成员关系重算角色；改 localStorage 拿不到
 * 别的组的权限，最多是切不过去（服务端会忽略非成员的组织）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  Check,
  Clock3,
  Copy,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Trash2,
  Users,
} from 'lucide-react';

import { PageShell } from '@/components/layout/PageShell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { setActiveOrg, getActiveOrg } from '@/api/activeOrg';
import {
  orgsApi,
  type JoinPolicy,
  type JoinRequest,
  type MyOrg,
  type OrgInvite,
  type OrgMember,
  type OrgRole,
} from '@/api/orgs';

const ROLE_LABEL: Record<string, string> = {
  owner: '群主',
  admin: '管理员',
  member: '成员',
  viewer: '只读',
};

const POLICY_LABEL: Record<JoinPolicy, string> = {
  open: '任何人可加入',
  apply: '申请后批准',
  invite: '仅邀请码',
};

const REVIEW_BADGE: Record<string, { text: string; variant: 'warning' | 'success' | 'error' }> = {
  pending: { text: '待平台审核', variant: 'warning' },
  approved: { text: '已审核', variant: 'success' },
  rejected: { text: '审核驳回', variant: 'error' },
};

type Tab = 'overview' | 'members' | 'invites' | 'requests';

export default function MyOrgsPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<MyOrg[]>([]);
  const [selected, setSelected] = useState<string>(getActiveOrg());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 建组 / 加入 的表单
  const [panel, setPanel] = useState<'none' | 'create' | 'join'>('none');
  const [form, setForm] = useState({ orgId: '', name: '', desc: '', policy: 'invite' as JoinPolicy });
  const [joinCode, setJoinCode] = useState('');

  const current = useMemo(
    () => items.find((o) => o.org_id === selected) || null,
    [items, selected],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await orgsApi.mine();
      setItems(list);
      // 选中的组若已不在列表（被解散/移出），回落到第一个
      setSelected((prev) => {
        if (prev && list.some((o) => o.org_id === prev)) return prev;
        return list[0]?.org_id || '';
      });
    } catch (err) {
      setError((err as { message?: string })?.message || '读取组织失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const switchTo = (orgId: string) => {
    setSelected(orgId);
    setActiveOrg(orgId);
    setNotice(null);
  };

  const run = async (fn: () => Promise<void>, successText: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(successText);
      await load();
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = () =>
    run(async () => {
      if (!form.name.trim()) throw { message: '组织名称必填' };
      const res = await orgsApi.create({
        org_id: form.orgId.trim() || undefined,
        display_name: form.name.trim(),
        description: form.desc.trim() || undefined,
        join_policy: form.policy,
      });
      setPanel('none');
      setForm({ orgId: '', name: '', desc: '', policy: 'invite' });
      switchTo(res.org.org_id);
    }, '组织已创建，你是群主');

  const submitJoin = () =>
    run(async () => {
      const res = await orgsApi.join(joinCode.trim().toUpperCase());
      setPanel('none');
      setJoinCode('');
      switchTo(res.org_id);
    }, '已加入组织');

  return (
    <PageShell
      title="我的组织"
      subtitle="组织就像群组：自己建一个，或拿邀请码加入。同一个账号可以在多个组里，角色各算各的。"
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            刷新
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPanel(panel === 'join' ? 'none' : 'join')}>
            <Ticket className="size-3.5" />
            用邀请码加入
          </Button>
          <Button size="sm" onClick={() => setPanel(panel === 'create' ? 'none' : 'create')}>
            <Plus className="size-3.5" />
            新建组织
          </Button>
        </div>
      }
    >
      {(error || notice) && (
        <div
          className={`mb-4 rounded-lg border px-3 py-2 text-[12px] ${
            error
              ? 'border-destructive/30 bg-destructive/5 text-destructive'
              : 'border-success/30 bg-success-bg text-success'
          }`}
        >
          {error || notice}
        </div>
      )}

      {panel !== 'none' && (
        <Card className="mb-4 border-dashed">
          <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
            {panel === 'create' ? (
              <>
                <div className="lg:col-span-2">
                  <Label className="mb-1 block text-[11px] text-muted-foreground">组织名称</Label>
                  <Input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="例如：三施智造 · 外贸组"
                  />
                </div>
                <div>
                  <Label className="mb-1 block text-[11px] text-muted-foreground">
                    标识（可空，自动生成）
                  </Label>
                  <Input
                    value={form.orgId}
                    onChange={(e) => setForm({ ...form, orgId: e.target.value })}
                    placeholder="waimao-group"
                  />
                </div>
                <div>
                  <Label className="mb-1 block text-[11px] text-muted-foreground">加入方式</Label>
                  <select
                    value={form.policy}
                    onChange={(e) => setForm({ ...form, policy: e.target.value as JoinPolicy })}
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-[13px]"
                  >
                    <option value="invite">仅邀请码</option>
                    <option value="apply">申请后批准</option>
                    <option value="open">任何人可加入</option>
                  </select>
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <Label className="mb-1 block text-[11px] text-muted-foreground">一句话说明</Label>
                  <Input
                    value={form.desc}
                    onChange={(e) => setForm({ ...form, desc: e.target.value })}
                    placeholder="这个组是干什么的"
                  />
                </div>
                <div className="flex items-end">
                  <Button className="w-full" onClick={() => void submitCreate()} disabled={busy}>
                    创建并成为群主
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="sm:col-span-2">
                  <Label className="mb-1 block text-[11px] text-muted-foreground">邀请码</Label>
                  <Input
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="8 位邀请码"
                    className="font-mono tracking-widest"
                  />
                </div>
                <div className="flex items-end">
                  <Button className="w-full" onClick={() => void submitJoin()} disabled={busy || !joinCode.trim()}>
                    加入
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        {/* ── 左：我的组 ─────────────────────────────────────────────── */}
        <div className="space-y-2">
          {loading && <div className="text-[12px] text-muted-foreground">读取中…</div>}
          {!loading && items.length === 0 && (
            <Card>
              <CardContent className="p-4 text-[12px] leading-relaxed text-muted-foreground">
                你还不属于任何组织。建一个，或者找群主要一个邀请码。
                <br />
                没有组织也能用自己的工作台 —— 组织只决定「和谁共享任务与额度」。
              </CardContent>
            </Card>
          )}
          {items.map((o) => {
            const active = o.org_id === selected;
            const review = REVIEW_BADGE[o.review_status] || REVIEW_BADGE.approved;
            return (
              <button
                key={o.org_id}
                onClick={() => switchTo(o.org_id)}
                className={`w-full rounded-xl border p-3 text-left transition-colors ${
                  active ? 'border-primary/40 bg-primary/5' : 'border-border bg-card hover:bg-muted/40'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <Building2 className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-[13px] font-medium">
                        {o.display_name || o.org_id}
                      </span>
                      {active && <Check className="size-3.5 shrink-0 text-primary" />}
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                      {o.org_id}
                    </div>
                  </div>
                  <Badge variant={o.role === 'owner' ? 'default' : 'secondary'} className="shrink-0">
                    {ROLE_LABEL[o.role] || o.role}
                  </Badge>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Badge variant={review.variant}>{review.text}</Badge>
                  <span className="text-[10px] text-muted-foreground">
                    {POLICY_LABEL[o.join_policy]}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* ── 右：当前组的详情 ───────────────────────────────────────── */}
        <div>
          {!current ? (
            <Card>
              <CardContent className="flex h-40 items-center justify-center text-[12px] text-muted-foreground">
                选一个组织看详情
              </CardContent>
            </Card>
          ) : (
            <OrgDetailPanel
              key={current.org_id}
              org={current}
              busy={busy}
              onChanged={load}
              onRun={run}
              onOpenWorkspace={() => {
                setActiveOrg(current.org_id);
                navigate(current.is_admin ? '/org' : '/chat');
              }}
            />
          )}
        </div>
      </div>
    </PageShell>
  );
}

// ---------------------------------------------------------------- 详情面板
function OrgDetailPanel({
  org,
  busy,
  onRun,
  onOpenWorkspace,
}: {
  org: MyOrg;
  busy: boolean;
  onChanged: () => Promise<void>;
  onRun: (fn: () => Promise<void>, successText: string) => Promise<void>;
  onOpenWorkspace: () => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [invites, setInvites] = useState<OrgInvite[]>([]);
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [loading, setLoading] = useState(false);

  const admin = org.is_admin;

  const loadTab = useCallback(async () => {
    if (!admin) return;
    setLoading(true);
    try {
      if (tab === 'members') setMembers(await orgsApi.members(org.org_id));
      if (tab === 'invites') setInvites(await orgsApi.invites(org.org_id));
      if (tab === 'requests') setRequests(await orgsApi.joinRequests(org.org_id));
    } catch {
      /* 错误由面板内的空态提示，不弹窗 */
    } finally {
      setLoading(false);
    }
  }, [admin, org.org_id, tab]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'overview', label: '概览' },
    ...(admin
      ? ([
          { key: 'members', label: '成员' },
          { key: 'invites', label: '邀请码' },
          { key: 'requests', label: '加入申请' },
        ] as const)
      : []),
  ];

  const review = REVIEW_BADGE[org.review_status] || REVIEW_BADGE.approved;

  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[15px] font-medium">{org.display_name || org.org_id}</h2>
              <Badge variant={org.role === 'owner' ? 'default' : 'secondary'}>
                {ROLE_LABEL[org.role] || org.role}
              </Badge>
              <Badge variant={review.variant}>{review.text}</Badge>
            </div>
            <p className="mt-1 text-[12px] text-muted-foreground">
              {org.description || '这个组织还没有写说明'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {admin && (
              <Button variant="outline" size="sm" onClick={onOpenWorkspace}>
                <ShieldCheck className="size-3.5" />
                组织管理
              </Button>
            )}
            {org.role !== 'owner' && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void onRun(async () => {
                    await orgsApi.leave(org.org_id);
                  }, '已退出该组织')
                }
              >
                <LogOut className="size-3.5" />
                退出
              </Button>
            )}
          </div>
        </div>

        <div className="flex gap-1 border-b border-border px-3">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-3 py-2 text-[12px] transition-colors ${
                tab === t.key
                  ? 'border-b-2 border-primary font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-4">
          {tab === 'overview' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <InfoRow label="组织标识" value={<span className="font-mono">{org.org_id}</span>} />
              <InfoRow label="加入方式" value={POLICY_LABEL[org.join_policy]} />
              <InfoRow label="我的身份" value={ROLE_LABEL[org.role] || org.role} />
              <InfoRow
                label="加入时间"
                value={org.joined_at ? new Date(org.joined_at).toLocaleString() : '—'}
              />
              <div className="sm:col-span-2 rounded-lg border border-border bg-muted/40 p-3 text-[12px] leading-relaxed text-muted-foreground">
                组织像群组：任务、成员和积分都记在这个组里，切到别的组就看不到这里的。
                同一个账号可以在多个组里，角色各算各的。
              </div>
            </div>
          )}

          {tab === 'members' && (
            <div className="space-y-2">
              {loading && <div className="text-[12px] text-muted-foreground">读取中…</div>}
              {members.map((m) => (
                <div
                  key={m.user_id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px]">
                      <Users className="size-3.5 text-muted-foreground" />
                      <span className="truncate">{m.username}</span>
                      {m.status !== 'active' && (
                        <Badge variant="neutral">{m.status === 'left' ? '已退出' : '停用'}</Badge>
                      )}
                    </div>
                    <div className="mt-0.5 text-[10px] text-muted-foreground">
                      {m.role === 'owner' ? '群主' : m.invited_by ? `由 ${m.invited_by} 引入` : '—'}
                    </div>
                  </div>
                  {m.role === 'owner' ? (
                    <Badge>群主</Badge>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <select
                        value={m.role}
                        onChange={(e) =>
                          void onRun(async () => {
                            await orgsApi.updateMember(org.org_id, m.user_id, {
                              role: e.target.value as OrgRole,
                            });
                          }, '角色已更新')
                        }
                        className="h-7 rounded-md border border-input bg-background px-1.5 text-[11px]"
                      >
                        <option value="admin">管理员</option>
                        <option value="member">成员</option>
                        <option value="viewer">只读</option>
                      </select>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void onRun(async () => {
                            await orgsApi.removeMember(org.org_id, m.user_id);
                          }, '已移出成员')
                        }
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              {!loading && members.length === 0 && <Empty text="还没有成员" />}
            </div>
          )}

          {tab === 'invites' && <InvitesPanel orgId={org.org_id} invites={invites} loading={loading} refresh={loadTab} onRun={onRun} />}

          {tab === 'requests' && (
            <div className="space-y-2">
              {loading && <div className="text-[12px] text-muted-foreground">读取中…</div>}
              {requests.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px]">
                      <Clock3 className="size-3.5 text-muted-foreground" />
                      <span className="truncate">{r.username}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {r.note || '（没写说明）'} · {new Date(r.created_at).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void onRun(async () => {
                          await orgsApi.decide(org.org_id, r.id, 'approve');
                        }, '已批准加入')
                      }
                    >
                      批准
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void onRun(async () => {
                          await orgsApi.decide(org.org_id, r.id, 'reject');
                        }, '已驳回')
                      }
                    >
                      驳回
                    </Button>
                  </div>
                </div>
              ))}
              {!loading && requests.length === 0 && <Empty text="没有待处理的申请" />}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function InvitesPanel({
  orgId,
  invites,
  loading,
  refresh,
  onRun,
}: {
  orgId: string;
  invites: OrgInvite[];
  loading: boolean;
  refresh: () => Promise<void>;
  onRun: (fn: () => Promise<void>, successText: string) => Promise<void>;
}) {
  const [role, setRole] = useState<OrgRole>('member');
  const [uses, setUses] = useState(5);

  const copy = (code: string) => {
    void navigator.clipboard?.writeText(code);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-dashed border-border p-3">
        <div>
          <Label className="mb-1 block text-[10px] text-muted-foreground">进组身份</Label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as OrgRole)}
            className="h-8 rounded-md border border-input bg-background px-2 text-[12px]"
          >
            <option value="member">成员</option>
            <option value="viewer">只读</option>
            <option value="admin">管理员</option>
          </select>
        </div>
        <div>
          <Label className="mb-1 block text-[10px] text-muted-foreground">可用次数</Label>
          <Input
            type="number"
            min={1}
            value={uses}
            onChange={(e) => setUses(Number(e.target.value) || 1)}
            className="h-8 w-24 text-[12px]"
          />
        </div>
        <Button
          size="sm"
          onClick={() =>
            void onRun(async () => {
              await orgsApi.createInvite(orgId, { role, max_uses: uses, ttl_hours: 72 });
            }, '邀请码已生成（72 小时有效）')
          }
        >
          <Ticket className="size-3.5" />
          生成邀请码
        </Button>
      </div>

      {loading && <div className="text-[12px] text-muted-foreground">读取中…</div>}
      {invites.map((i) => (
        <div
          key={i.code}
          className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
        >
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[13px] tracking-widest">{i.code}</span>
              <Button variant="ghost" size="sm" onClick={() => copy(i.code)}>
                <Copy className="size-3.5" />
              </Button>
              {i.revoked === 1 && <Badge variant="neutral">已撤销</Badge>}
            </div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">
              {ROLE_LABEL[i.role] || i.role} · 已用 {i.used}/{i.max_uses}
              {i.expires_at ? ` · ${new Date(i.expires_at).toLocaleDateString()} 过期` : ''}
            </div>
          </div>
          {i.revoked !== 1 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void onRun(async () => {
                  await orgsApi.revokeInvite(orgId, i.code);
                  await refresh();
                }, '邀请码已撤销')
              }
            >
              撤销
            </Button>
          )}
        </div>
      ))}
      {!loading && invites.length === 0 && <Empty text="还没有邀请码，生成一个发给同事" />}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-[13px]">{value}</div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="py-6 text-center text-[12px] text-muted-foreground">{text}</div>;
}
