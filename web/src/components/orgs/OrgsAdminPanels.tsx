/**
 * 后台组织面板子组件（管理端，admin 视图允许组织运营字段）：
 * ① 组织列表（档位/席位/有效期/余额/月消耗/海关）
 * ② 开通/变更/续费/增购席位操作弹窗
 * ③ 到期告警子列表（30/7 天）
 * ④ 组织报表（按组织/成员/日，CSV 导出）
 * 与 OrgsAdminPage 配套。
 */

import { useEffect, useState } from 'react';
import {
  RefreshCw,
  Loader2,
  Plus,
  UserPlus,
  AlertTriangle,
  Download,
  Building2,
  KeyRound,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/common/EmptyState';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  orgsAdminApi,
  type AdminExpiringOrg,
  type AdminOrgSummary,
} from '../../api/org';
import { OnboardWizard } from './OnboardWizard';

function fmt(value: number | null | undefined): string {
  return (value ?? 0).toFixed(1);
}

function fmtDate(iso: string | null): string {
  if (!iso) return '不过期';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const PLAN_LABELS: Record<string, string> = {
  free: '免费体验版',
  standard: '标准版',
  upgrade: '升级版',
  flagship: '旗舰版',
};

const STATUS_VARIANTS: Record<string, 'secondary' | 'outline' | 'destructive'> = {
  active: 'secondary',
  read_only: 'outline',
  disabled: 'destructive',
};

// ─── 组织列表面板 ──────────────────────────────────────────────────────────

export function OrgsPanel() {
  const [items, setItems] = useState<AdminOrgSummary[]>([]);
  const [month, setMonth] = useState('');
  const [loading, setLoading] = useState(false);
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [openDialog, setOpenDialog] = useState<
    | { kind: 'open' }
    | { kind: 'plan'; org: AdminOrgSummary }
    | { kind: 'renew'; org: AdminOrgSummary }
    | { kind: 'seats'; org: AdminOrgSummary }
    | null
  >(null);

  const load = async () => {
    setLoading(true);
    try {
      const result = await orgsAdminApi.listOrgs();
      setItems(result.items);
      setMonth(result.month);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-4">
      <OnboardWizard
        open={onboardOpen}
        onClose={() => setOnboardOpen(false)}
        onDone={() => {
          setOnboardOpen(false);
          void load();
        }}
      />
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-foreground">
          客户组织（{items.length} 个 · {month}）
        </h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          <Button size="sm" onClick={() => setOnboardOpen(true)}>
            <UserPlus className="h-3.5 w-3.5" />
            给客户开户
          </Button>
          <Button variant="outline" size="sm" onClick={() => setOpenDialog({ kind: 'open' })}>
            <Plus className="h-3.5 w-3.5" />
            仅开通组织
          </Button>
        </div>
      </div>

      {loading && items.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在加载组织…
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="暂无客户组织"
          description="点击「开通组织」为客户主账号开通版本档位，赠送积分自动入池"
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">组织</th>
                <th className="px-4 py-2.5 font-medium">档位</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 text-right font-medium">席位</th>
                <th className="px-4 py-2.5 font-medium">有效期至</th>
                <th className="px-4 py-2.5 text-right font-medium">组织余额</th>
                <th className="px-4 py-2.5 text-right font-medium">本月消耗</th>
                <th className="px-4 py-2.5 text-right font-medium">海关解锁</th>
                <th className="px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((o) => (
                <tr
                  key={o.org_id}
                  className="border-b border-border/60 last:border-0"
                >
                  <td className="px-4 py-2.5">
                    <div className="font-medium">{o.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {o.org_id}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge variant="outline">
                      {PLAN_LABELS[o.plan] ?? o.plan}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge variant={STATUS_VARIANTS[o.status] ?? 'outline'}>
                      {o.status === 'active'
                        ? '正常'
                        : o.status === 'read_only'
                          ? '只读'
                          : '停用'}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {o.seats_used}/{o.seats_limit}
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    {fmtDate(o.valid_to)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {fmt(o.balance)}
                    <span className="ml-1 text-xs text-muted-foreground">
                      (赠{fmt(o.granted_balance)})
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {fmt(o.month_consumed)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {o.customs_limit === -1
                      ? `${o.customs_used}/不限`
                      : `${o.customs_used}/${o.customs_limit}`}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setOpenDialog({ kind: 'plan', org: o })}
                      >
                        变更
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setOpenDialog({ kind: 'renew', org: o })}
                      >
                        续费
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setOpenDialog({ kind: 'seats', org: o })}
                      >
                        席位
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-destructive hover:bg-destructive/10"
                        onClick={() => {
                          if (
                            window.confirm(
                              `确定删除组织「${o.name}」？\n\n仅限测试户/错开户：存在积分流水的组织无法删除（会提示改用停用）。\n删除后成员账号保留但解除组织归属，此操作不可恢复。`,
                            )
                          ) {
                            void orgsAdminApi
                              .deleteOrg(o.org_id, '管理后台删除')
                              .then((r) => {
                                toast.success(
                                  `已删除「${r.orgName}」，解除 ${r.membersUnbound} 个成员归属`,
                                );
                                void load();
                              })
                              .catch((err) =>
                                toast.error(
                                  (err as { message?: string })?.message ?? '删除失败',
                                ),
                              );
                          }
                        }}
                      >
                        删除
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {openDialog && (
        <OrgActionDialog
          dialog={openDialog}
          onClose={() => setOpenDialog(null)}
          onDone={() => void load()}
        />
      )}
    </div>
  );
}

// ─── 操作弹窗 ──────────────────────────────────────────────────────────────

type PlanKey = 'free' | 'standard' | 'upgrade' | 'flagship';

function OrgActionDialog({
  dialog,
  onClose,
  onDone,
}: {
  dialog:
    | { kind: 'open' }
    | { kind: 'plan'; org: AdminOrgSummary }
    | { kind: 'renew'; org: AdminOrgSummary }
    | { kind: 'seats'; org: AdminOrgSummary };
  onClose: () => void;
  onDone: () => void;
}) {
  const [ownerUserId, setOwnerUserId] = useState('');
  const [plan, setPlan] = useState<PlanKey>('standard');
  const [validTo, setValidTo] = useState('');
  const [extraSeats, setExtraSeats] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const title =
    dialog.kind === 'open'
      ? '开通组织'
      : dialog.kind === 'plan'
        ? `变更档位 · ${dialog.org.name}`
        : dialog.kind === 'renew'
          ? `续费 · ${dialog.org.name}`
          : `增购席位 · ${dialog.org.name}`;

  const submit = async () => {
    setBusy(true);
    try {
      if (dialog.kind === 'open') {
        await orgsAdminApi.openOrg({
          ownerUserId: ownerUserId.trim(),
          plan,
          validTo: validTo ? new Date(validTo).toISOString() : null,
          note: note.trim() || undefined,
        });
        toast.success('组织开通成功，赠送积分已入池');
      } else if (dialog.kind === 'plan') {
        await orgsAdminApi.changePlan(dialog.org.org_id, {
          plan,
          validTo: validTo ? new Date(validTo).toISOString() : undefined,
          note: note.trim() || undefined,
        });
        toast.success('档位已变更（旧赠送作废、新档赠送已发放）');
      } else if (dialog.kind === 'renew') {
        await orgsAdminApi.renewOrg(dialog.org.org_id, {
          validTo: new Date(validTo).toISOString(),
          note: note.trim() || undefined,
        });
        toast.success('续费成功（赠送已重新发放）');
      } else {
        await orgsAdminApi.setExtraSeats(dialog.org.org_id, {
          extraSeats,
          note: note.trim() || undefined,
        });
        toast.success('席位已更新');
      }
      onDone();
      onClose();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {dialog.kind === 'open' && (
            <div className="space-y-2">
              <Label htmlFor="org-owner">客户主账号 ID</Label>
              <Input
                id="org-owner"
                value={ownerUserId}
                onChange={(e) => setOwnerUserId(e.target.value)}
                placeholder="该账号将成为组织管理员（客户主账号）"
              />
            </div>
          )}
          {(dialog.kind === 'open' || dialog.kind === 'plan') && (
            <div className="space-y-2">
              <Label>版本档位</Label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['free', '免费体验版（每日20）'],
                    ['standard', '标准版（1席·赠750）'],
                    ['upgrade', '升级版（3席·赠7500）'],
                    ['flagship', '旗舰版（5席·赠12000）'],
                  ] as Array<[PlanKey, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPlan(key)}
                    className={`rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                      plan === key
                        ? 'border-primary bg-primary/10 font-medium'
                        : 'border-border hover:bg-muted'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {(dialog.kind === 'open' ||
            dialog.kind === 'plan' ||
            dialog.kind === 'renew') && (
            <div className="space-y-2">
              <Label htmlFor="org-valid-to">
                有效期至{dialog.kind === 'renew' ? '（必填）' : '（可留空=不过期）'}
              </Label>
              <Input
                id="org-valid-to"
                type="date"
                value={validTo}
                onChange={(e) => setValidTo(e.target.value)}
              />
            </div>
          )}
          {dialog.kind === 'seats' && (
            <div className="space-y-2">
              <Label htmlFor="org-seats">
                增购席位（0~3；旗舰 5+3=8 封顶，不送积分）
              </Label>
              <Input
                id="org-seats"
                type="number"
                min={0}
                max={3}
                value={extraSeats}
                onChange={(e) =>
                  setExtraSeats(
                    Math.max(0, Math.min(3, Number(e.target.value) || 0)),
                  )
                }
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="org-note">
              备注（差价折算/变更原因——金额线下算，系统只记结果）
            </Label>
            <Textarea
              id="org-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="例如：升级差价按剩余 8 个月折算 5,320 元（线下已收）"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              onClick={submit}
              disabled={
                busy ||
                (dialog.kind === 'open' && !ownerUserId.trim()) ||
                (dialog.kind === 'renew' && !validTo)
              }
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              确认
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── 到期告警面板 ──────────────────────────────────────────────────────────

export function ExpiringPanel() {
  const [items, setItems] = useState<AdminExpiringOrg[]>([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const result = await orgsAdminApi.listExpiring(30);
      setItems(result.items);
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
          到期提醒（30 天内 · 7 天内为紧急）
        </h2>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      </div>
      {loading && items.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在加载…
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={AlertTriangle}
          title="暂无到期提醒"
          description="30 天内到期的组织会出现在这里，便于提前跟进续费"
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">组织</th>
                <th className="px-4 py-2.5 font-medium">档位</th>
                <th className="px-4 py-2.5 font-medium">到期日</th>
                <th className="px-4 py-2.5 text-right font-medium">剩余天数</th>
                <th className="px-4 py-2.5 text-right font-medium">组织余额</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr
                  key={r.org_id}
                  className="border-b border-border/60 last:border-0"
                >
                  <td className="px-4 py-2.5 font-medium">{r.name}</td>
                  <td className="px-4 py-2.5">
                    <Badge variant="outline">
                      {PLAN_LABELS[r.plan] ?? r.plan}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    {fmtDate(r.valid_to)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Badge variant={r.urgent ? 'destructive' : 'outline'}>
                      {r.days_left} 天
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {fmt(r.balance)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── 组织报表面板 ──────────────────────────────────────────────────────────

export function OrgsReportPanel() {
  const [orgs, setOrgs] = useState<AdminOrgSummary[]>([]);
  const [members, setMembers] = useState<
    Array<{
      org_id: string;
      org_name: string;
      user_id: string;
      username: string | null;
      credits_used: number;
      request_count: number;
    }>
  >([]);
  const [month, setMonth] = useState('');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const result = await orgsAdminApi.monthlyReport();
      setOrgs(result.orgs);
      setMembers(result.members);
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

  const exportCsv = () => {
    window.open(
      `/api/orgs/admin/orgs/report/export.csv${month ? `?month=${month}` : ''}`,
      '_blank',
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-foreground">
          组织月度报表（{month}）
        </h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" />
            导出 CSV
          </Button>
        </div>
      </div>

      {loading && orgs.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在加载报表…
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">组织</th>
                  <th className="px-4 py-2.5 font-medium">档位</th>
                  <th className="px-4 py-2.5 text-right font-medium">本月消耗</th>
                  <th className="px-4 py-2.5 text-right font-medium">组织余额</th>
                </tr>
              </thead>
              <tbody>
                {orgs.map((o) => (
                  <tr
                    key={o.org_id}
                    className="border-b border-border/60 last:border-0"
                  >
                    <td className="px-4 py-2.5 font-medium">{o.name}</td>
                    <td className="px-4 py-2.5">
                      {PLAN_LABELS[o.plan] ?? o.plan}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {fmt(o.month_consumed)}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {fmt(o.balance)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {members.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <div className="border-b border-border bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground">
                按成员月用量（{members.length} 条）
              </div>
              <table className="w-full text-sm">
                <tbody>
                  {members.map((m) => (
                    <tr
                      key={`${m.org_id}-${m.user_id}`}
                      className="border-b border-border/60 last:border-0"
                    >
                      <td className="px-4 py-2 text-muted-foreground">
                        {m.org_name}
                      </td>
                      <td className="px-4 py-2">{m.username ?? m.user_id}</td>
                      <td className="px-4 py-2 text-right tabular-nums">
                        {fmt(m.credits_used)} 积分
                      </td>
                      <td className="px-4 py-2 text-right text-muted-foreground tabular-nums">
                        {m.request_count} 次
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── 带宽观测面板（端云分工 T05 / Q6 口径） ────────────────────────────────

interface BandwidthRow {
  orgId: string;
  orgName: string;
  month: string;
  uploadBytes: number;
  dedupedBytes: number;
  messageCount: number;
  activeSeats: number;
  isBaselineMonth: boolean;
}

function fmtBytes(n: number): string {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function BandwidthPanel() {
  const [rows, setRows] = useState<BandwidthRow[]>([]);
  const [baselineMonth, setBaselineMonth] = useState('');
  const [currentMonth, setCurrentMonth] = useState('');
  const [months, setMonths] = useState(2);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const result = await orgsAdminApi.bandwidthReport(months);
      setRows(result.rows);
      setBaselineMonth(result.baselineMonth);
      setCurrentMonth(result.currentMonth);
    } catch {
      /* 静默 */
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [months]);

  // 按组织聚合：月均带宽 = 各月（上传 + 下行近似）字节和 / 月数；席位取当前月
  const byOrg = new Map<
    string,
    { name: string; totalBytes: number; deduped: number; monthCount: number; seats: number }
  >();
  for (const r of rows) {
    const cur = byOrg.get(r.orgId) ?? {
      name: r.orgName,
      totalBytes: 0,
      deduped: 0,
      monthCount: 0,
      seats: 0,
    };
    cur.totalBytes += r.uploadBytes;
    cur.deduped += r.dedupedBytes;
    cur.monthCount += 1;
    if (r.month === currentMonth) cur.seats = r.activeSeats;
    byOrg.set(r.orgId, cur);
  }
  const summary = [...byOrg.entries()]
    .map(([orgId, v]) => ({
      orgId,
      name: v.name,
      monthlyAvg: v.monthCount ? Math.round(v.totalBytes / v.monthCount) : 0,
      deduped: v.deduped,
      seats: v.seats,
      perSeat:
        v.seats && v.monthCount
          ? Math.round(v.totalBytes / v.monthCount / v.seats)
          : 0,
    }))
    .sort((a, b) => b.monthlyAvg - a.monthlyAvg);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium text-foreground">带宽观测</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            口径：组织月均带宽 / 活跃席位。仅采集字节数与计数，不含任何明文内容。
            {baselineMonth ? `基线月 ${baselineMonth}（采集中，次月起可对比）` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <select
            value={months}
            onChange={(e) => setMonths(Number(e.target.value))}
            className="h-8 rounded-md border border-border bg-background px-2 text-xs"
          >
            <option value={1}>近 1 月</option>
            <option value={2}>近 2 月</option>
            <option value={6}>近 6 月</option>
          </select>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {loading && summary.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          正在采集…
        </div>
      ) : summary.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          暂无带宽数据（本月尚未有上传或消息活动）
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">组织</th>
                <th className="px-4 py-2.5 text-right font-medium">月均带宽</th>
                <th className="px-4 py-2.5 text-right font-medium">每席位</th>
                <th className="px-4 py-2.5 text-right font-medium">秒传省去</th>
                <th className="px-4 py-2.5 text-right font-medium">活跃席位</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((o) => (
                <tr key={o.orgId} className="border-b border-border/60 last:border-0">
                  <td className="px-4 py-2.5 font-medium">{o.name}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {fmtBytes(o.monthlyAvg)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {fmtBytes(o.perSeat)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {fmtBytes(o.deduped)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{o.seats}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        提示：上线前两周为基线采集期，之后同口径对比即可验证带宽下降目标。
      </p>
    </div>
  );
}

// ─── 免费体验邀请面板 ──────────────────────────────────────────────────────

export function FreeTrialPanel() {
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    setBusy(true);
    try {
      const result = await orgsAdminApi.createFreeTrialInvite(14);
      setCode(result.code);
      toast.success('免费体验邀请码已生成（仅超管可发起）');
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '生成失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl space-y-4">
      <section className="rounded-xl border border-border bg-card p-5">
        <h2 className="text-sm font-medium text-foreground">
          免费体验邀请（邀请制统一入口，防薅）
        </h2>
        <p className="mt-2 text-xs text-muted-foreground">
          生成邀请码发给潜在客户：注册当天起每日 20 积分（当日有效次日重发），
          可体验核心功能；CRM 限 50 客户、仅微信渠道。升级标准版即解除限制。
        </p>
        <div className="mt-4 flex items-center gap-3">
          <Button onClick={generate} disabled={busy}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <KeyRound className="h-4 w-4" />
            )}
            生成邀请码（14 天有效）
          </Button>
          {code && (
            <code className="rounded-md border border-border bg-muted px-3 py-1.5 font-mono text-sm tracking-wider">
              {code}
            </code>
          )}
        </div>
      </section>
    </div>
  );
}
