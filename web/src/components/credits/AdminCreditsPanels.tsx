/**
 * 积分运营后台六面板子组件：
 * ① 客户管理（列表/停启用/调积分留痕）
 * ② 兑换码批次（生成/作废/导出/兑换记录）
 * ③ 用量报表（按客户/按日峰谷 + CSV 导出）
 * ④ 余额告警（列表/标记跟进）
 * ⑤ 费率配置（峰谷价格/切换时刻/日上限/告警线/输出上限）
 * ⑥ 计费审计（【T09③】包装 billing 侧 AdminAuditLog——/billing 下线后审计唯一入口）
 *
 * 仅管理员可达（路由 + 后端双重鉴权）；本页允许内部计量字段。
 */

import { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Ban,
  CheckCircle2,
  Ticket,
  Download,
  TrendingUp,
  AlertTriangle,
  SlidersHorizontal,
  Loader2,
  Plus,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/common/EmptyState';
import AdminAuditLog from '../billing/AdminAuditLog';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  creditsAdminApi,
  downloadCreditsCsv,
  type CreditAlertRow,
  type CreditBatchRow,
  type CreditCustomerRow,
  type CreditDailyRow,
  type CreditRateConfigView,
  type CreditRatePatch,
  type RedeemRecordItem,
} from '../../api/credits-admin';

function fmt(value: number | null | undefined): string {
  return (value ?? 0).toFixed(1);
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayStr(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ═══════════════════════════ ① 客户管理面板 ═══════════════════════════

interface AdjustDialogState {
  open: boolean;
  customer: CreditCustomerRow | null;
  amount: string;
  reason: string;
}

export function CustomersPanel() {
  const [items, setItems] = useState<CreditCustomerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [adjust, setAdjust] = useState<AdjustDialogState>({
    open: false,
    customer: null,
    amount: '',
    reason: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = await creditsAdminApi.listCustomers();
      setItems(data.items);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载客户失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const setStatus = async (customer: CreditCustomerRow, status: 'active' | 'disabled') => {
    try {
      await creditsAdminApi.setCustomerStatus(customer.user_id, status);
      toast.success(status === 'disabled' ? '已停用' : '已启用');
      await load();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '操作失败');
    }
  };

  const submitAdjust = async () => {
    if (!adjust.customer) return;
    const amount = Number(adjust.amount);
    if (!Number.isFinite(amount) || amount === 0) {
      toast.error('请输入非零调整数额');
      return;
    }
    if (!adjust.reason.trim()) {
      toast.error('事由必填（留痕）');
      return;
    }
    setSubmitting(true);
    try {
      const result = await creditsAdminApi.adjustCredits(
        adjust.customer.user_id,
        amount,
        adjust.reason.trim(),
      );
      toast.success(`调整成功，当前余额 ${fmt(result.balanceAfter)} 积分`);
      setAdjust({ open: false, customer: null, amount: '', reason: '' });
      await load();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '调整失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          客户列表：余额 / 今日消耗 / 累计；支持停启用与手动调积分（留痕）
        </p>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      </div>
      {items.length === 0 && !loading ? (
        <EmptyState icon={Users} title="暂无客户" description="邀请注册的客户会出现在这里" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">账号</th>
                <th className="px-3 py-2 font-medium">状态</th>
                <th className="px-3 py-2 text-right font-medium">余额</th>
                <th className="px-3 py-2 text-right font-medium">今日消耗</th>
                <th className="px-3 py-2 text-right font-medium">累计消耗</th>
                <th className="px-3 py-2 font-medium">开通时间</th>
                <th className="px-3 py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.user_id} className="border-b last:border-0">
                  <td className="px-3 py-2">
                    <div className="font-medium">{c.username}</div>
                    {c.display_name && (
                      <div className="text-xs text-muted-foreground">{c.display_name}</div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {c.status === 'active' ? (
                      <Badge variant="default">正常</Badge>
                    ) : (
                      <Badge variant="destructive">已停用</Badge>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                    {fmt(c.balance)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {fmt(c.today_used)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {fmt(c.total_consumed)}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {fmtDate(c.created_at)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setAdjust({ open: true, customer: c, amount: '', reason: '' })
                        }
                      >
                        调积分
                      </Button>
                      {c.status === 'active' ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setStatus(c, 'disabled')}
                        >
                          <Ban className="h-3.5 w-3.5" />
                          停用
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setStatus(c, 'active')}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          启用
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={adjust.open}
        onOpenChange={(open) =>
          setAdjust((prev) => ({ ...prev, open, amount: open ? prev.amount : '', reason: open ? prev.reason : '' }))
        }
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              调整积分 — {adjust.customer?.username}（当前 {fmt(adjust.customer?.balance)}）
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="adjust-amount">调整数额（正=调增，负=调减）</Label>
              <Input
                id="adjust-amount"
                type="number"
                step="0.1"
                value={adjust.amount}
                onChange={(e) => setAdjust((p) => ({ ...p, amount: e.target.value }))}
                placeholder="如 100 或 -50"
              />
            </div>
            <div>
              <Label htmlFor="adjust-reason">事由（必填，留痕）</Label>
              <Textarea
                id="adjust-reason"
                value={adjust.reason}
                onChange={(e) => setAdjust((p) => ({ ...p, reason: e.target.value }))}
                placeholder="如：对公转账补录 / 修正误扣"
                rows={2}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setAdjust({ open: false, customer: null, amount: '', reason: '' })}
              >
                取消
              </Button>
              <Button onClick={submitAdjust} disabled={submitting}>
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                确认调整
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ═══════════════════════════ ② 兑换码批次面板 ═══════════════════════════

interface CreateBatchState {
  open: boolean;
  faceValue: string;
  quantity: string;
  note: string;
}

export function BatchesPanel() {
  const [batches, setBatches] = useState<CreditBatchRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [create, setCreate] = useState<CreateBatchState>({
    open: false,
    faceValue: '',
    quantity: '',
    note: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [createdCodes, setCreatedCodes] = useState<{ batchId: string; codes: string[] } | null>(null);
  const [records, setRecords] = useState<RedeemRecordItem[]>([]);
  const [recordsFor, setRecordsFor] = useState<string | null>(null);
  const [voidInput, setVoidInput] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const data = await creditsAdminApi.listBatches();
      setBatches(data.items);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载批次失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const submitCreate = async () => {
    const faceValue = Number(create.faceValue);
    const quantity = Number(create.quantity);
    if (!Number.isFinite(faceValue) || faceValue <= 0) {
      toast.error('面值必须大于 0');
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      toast.error('数量须为 1..1000');
      return;
    }
    if (!create.note.trim()) {
      toast.error('批次备注（客户名）必填，用于对账');
      return;
    }
    setSubmitting(true);
    try {
      const result = await creditsAdminApi.createBatch({
        faceValue,
        quantity,
        note: create.note.trim(),
      });
      setCreatedCodes(result);
      setCreate({ open: false, faceValue: '', quantity: '', note: '' });
      toast.success(`已生成 ${result.codes.length} 个兑换码`);
      await load();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '生成失败');
    } finally {
      setSubmitting(false);
    }
  };

  const doVoid = async () => {
    const code = voidInput.trim().toUpperCase();
    if (!code) return;
    try {
      await creditsAdminApi.voidCode(code);
      toast.success('已作废');
      setVoidInput('');
      await load();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '作废失败（仅未使用码可作废）');
    }
  };

  const showRecords = async (batchId: string) => {
    try {
      const data = await creditsAdminApi.listRedeemRecords({ batchId });
      setRecords(data.items);
      setRecordsFor(batchId);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载兑换记录失败');
    }
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          生成批次（面值×数量×客户备注）→ 导出发码 → 客户自助兑换
        </p>
        <div className="flex flex-wrap gap-2">
          <Input
            value={voidInput}
            onChange={(e) => setVoidInput(e.target.value.toUpperCase())}
            placeholder="作废码：粘贴兑换码"
            className="w-56 font-mono"
          />
          <Button variant="outline" size="sm" onClick={doVoid} disabled={!voidInput.trim()}>
            <Ban className="h-4 w-4" />
            作废
          </Button>
          <Button size="sm" onClick={() => setCreate({ open: true, faceValue: '', quantity: '', note: '' })}>
            <Plus className="h-4 w-4" />
            生成批次
          </Button>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>
      {batches.length === 0 && !loading ? (
        <EmptyState icon={Ticket} title="暂无批次" description="点击「生成批次」创建第一批兑换码" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">批次</th>
                <th className="px-3 py-2 font-medium">备注（客户）</th>
                <th className="px-3 py-2 text-right font-medium">面值</th>
                <th className="px-3 py-2 text-right font-medium">已兑换</th>
                <th className="px-3 py-2 text-right font-medium">未兑换</th>
                <th className="px-3 py-2 text-right font-medium">作废/过期</th>
                <th className="px-3 py-2 font-medium">生成时间</th>
                <th className="px-3 py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id} className="border-b last:border-0">
                  <td className="px-3 py-2 font-mono text-xs">{b.id}</td>
                  <td className="px-3 py-2">{b.note}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmt(b.face_value)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {b.used_count}（{fmt(b.used_credits)}）
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {b.unused_count}（{fmt(b.unused_credits)}）
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {b.voided_count}/{b.expired_count}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {fmtDate(b.created_at)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1">
                      <Button variant="outline" size="sm" onClick={() => showRecords(b.id)}>
                        兑换记录
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          downloadCreditsCsv(
                            `/api/credits/admin/redeem-batches/${b.id}/export.csv`,
                            `credits-${b.id}.csv`,
                          ).catch((err) => toast.error(String(err)))
                        }
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 兑换记录弹层 */}
      <Dialog open={recordsFor !== null} onOpenChange={(open) => !open && setRecordsFor(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>兑换记录 — {recordsFor}</DialogTitle>
          </DialogHeader>
          {records.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">该批次暂无兑换</p>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 font-medium">兑换码</th>
                    <th className="py-2 font-medium">兑换账号</th>
                    <th className="py-2 text-right font-medium">面值</th>
                    <th className="py-2 font-medium">时间</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((r) => (
                    <tr key={r.code} className="border-b last:border-0">
                      <td className="py-2 font-mono text-xs">{r.code}</td>
                      <td className="py-2">{r.username ?? r.redeemed_by}</td>
                      <td className="py-2 text-right tabular-nums">{fmt(r.face_value)}</td>
                      <td className="py-2 text-xs text-muted-foreground">
                        {new Date(r.redeemed_at).toLocaleString('zh-CN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 生成批次弹层 */}
      <Dialog
        open={create.open}
        onOpenChange={(open) => setCreate((p) => ({ ...p, open }))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>生成兑换码批次</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="batch-face">单码面值（积分）</Label>
              <Input
                id="batch-face"
                type="number"
                min="0.1"
                step="0.1"
                value={create.faceValue}
                onChange={(e) => setCreate((p) => ({ ...p, faceValue: e.target.value }))}
                placeholder="如 500"
              />
            </div>
            <div>
              <Label htmlFor="batch-qty">数量（1..1000）</Label>
              <Input
                id="batch-qty"
                type="number"
                min="1"
                max="1000"
                value={create.quantity}
                onChange={(e) => setCreate((p) => ({ ...p, quantity: e.target.value }))}
                placeholder="如 10"
              />
            </div>
            <div>
              <Label htmlFor="batch-note">批次备注（客户名，对账必填）</Label>
              <Input
                id="batch-note"
                value={create.note}
                onChange={(e) => setCreate((p) => ({ ...p, note: e.target.value }))}
                placeholder="如：杭州XX贸易有限公司"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCreate((p) => ({ ...p, open: false }))}>
                取消
              </Button>
              <Button onClick={submitCreate} disabled={submitting}>
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                生成
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 生成结果（码列表，可复制/导出） */}
      <Dialog open={createdCodes !== null} onOpenChange={(open) => !open && setCreatedCodes(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>批次已生成（{createdCodes?.codes.length} 个）</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            请导出 CSV 后线下发送给客户（有效期 1 年，一码一用）。
          </p>
          <div className="max-h-60 overflow-y-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs">
            {createdCodes?.codes.map((c) => <div key={c}>{c}</div>)}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard.writeText(createdCodes?.codes.join('\n') ?? '');
                toast.success('已复制到剪贴板');
              }}
            >
              复制全部
            </Button>
            <Button
              onClick={() =>
                createdCodes &&
                downloadCreditsCsv(
                  `/api/credits/admin/redeem-batches/${createdCodes.batchId}/export.csv`,
                  `credits-${createdCodes.batchId}.csv`,
                ).catch((err) => toast.error(String(err)))
              }
            >
              <Download className="h-4 w-4" />
              导出 CSV
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ═══════════════════════════ ③ 用量报表面板 ═══════════════════════════

export function ReportsPanel() {
  const [from, setFrom] = useState(todayStr(-29));
  const [to, setTo] = useState(todayStr());
  const [rows, setRows] = useState<CreditDailyRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = await creditsAdminApi.dailyReport(from, to);
      setRows(data.items);
      setLoaded(true);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载报表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totals = useMemo(
    () => ({
      peak: rows.reduce((s, r) => s + r.peak_credits, 0),
      valley: rows.reduce((s, r) => s + r.valley_credits, 0),
      total: rows.reduce((s, r) => s + r.total_credits, 0),
      requests: rows.reduce((s, r) => s + r.request_count, 0),
    }),
    [rows],
  );

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="report-from">开始日期</Label>
          <Input
            id="report-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="w-40"
          />
        </div>
        <div>
          <Label htmlFor="report-to">结束日期</Label>
          <Input
            id="report-to"
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="w-40"
          />
        </div>
        <Button size="sm" onClick={load} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <TrendingUp className="h-4 w-4" />}
          查询
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            downloadCreditsCsv(
              `/api/credits/admin/report/export.csv?from=${from}&to=${to}`,
              `credits-report-${from}-${to}.csv`,
            ).catch((err) => toast.error(String(err)))
          }
        >
          <Download className="h-4 w-4" />
          导出 CSV
        </Button>
      </div>

      {loaded && (
        <div className="mb-4 grid gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">高峰消耗合计</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{fmt(totals.peak)}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">低谷消耗合计</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{fmt(totals.valley)}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">总消耗</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{fmt(totals.total)}</div>
          </div>
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">请求数</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{totals.requests}</div>
          </div>
        </div>
      )}

      {rows.length === 0 && loaded ? (
        <EmptyState icon={TrendingUp} title="区间内无消耗" description="调整日期范围后重新查询" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">日期</th>
                <th className="px-3 py-2 font-medium">客户</th>
                <th className="px-3 py-2 text-right font-medium">高峰</th>
                <th className="px-3 py-2 text-right font-medium">低谷</th>
                <th className="px-3 py-2 text-right font-medium">合计</th>
                <th className="px-3 py-2 text-right font-medium">请求数</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.user_id}-${r.date}`} className="border-b last:border-0">
                  <td className="px-3 py-2 tabular-nums">{r.date}</td>
                  <td className="px-3 py-2">{r.username ?? r.user_id}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmt(r.peak_credits)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmt(r.valley_credits)}</td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                    {fmt(r.total_credits)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                    {r.request_count}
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

// ═══════════════════════════ ④ 余额告警面板 ═══════════════════════════

export function AlertsPanel() {
  const [items, setItems] = useState<CreditAlertRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const data = await creditsAdminApi.listAlerts();
      setItems(data.items);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载告警失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handle = async (row: CreditAlertRow) => {
    const note = window.prompt('跟进备注（可留空）：', row.handled_note ?? '') ?? '';
    try {
      await creditsAdminApi.handleAlert(row.user_id, note || undefined);
      toast.success('已标记跟进');
      await load();
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '操作失败');
    }
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          余额低于告警线的客户（余额回升后自动移出列表）；可标记已跟进
        </p>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      </div>
      {items.length === 0 ? (
        <EmptyState
          icon={AlertTriangle}
          title="暂无低余额告警"
          description="客户余额低于告警线时会出现在这里"
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">客户</th>
                <th className="px-3 py-2 text-right font-medium">余额</th>
                <th className="px-3 py-2 font-medium">最近消耗</th>
                <th className="px-3 py-2 font-medium">跟进状态</th>
                <th className="px-3 py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.user_id} className="border-b last:border-0">
                  <td className="px-3 py-2">
                    <div className="font-medium">{r.username}</div>
                    {r.display_name && (
                      <div className="text-xs text-muted-foreground">{r.display_name}</div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums text-amber-600 dark:text-amber-400">
                    {fmt(r.balance)}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {r.last_usage_at ? new Date(r.last_usage_at).toLocaleString('zh-CN') : '—'}
                  </td>
                  <td className="px-3 py-2">
                    {r.handled ? (
                      <Badge variant="secondary">已跟进{r.handled_at ? ` · ${fmtDate(r.handled_at)}` : ''}</Badge>
                    ) : (
                      <Badge variant="destructive">待跟进</Badge>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Button variant="outline" size="sm" onClick={() => handle(r)}>
                      {r.handled ? '更新跟进' : '标记跟进'}
                    </Button>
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

// ═══════════════════════════ ⑤ 费率配置面板 ═══════════════════════════

const RATE_FIELDS: Array<{
  key: keyof CreditRatePatch;
  label: string;
  hint: string;
  step?: string;
  isInt?: boolean;
}> = [
  { key: 'peak_input_per_m', label: '高峰·输入（未命中缓存）', hint: '积分/百万tokens', step: '0.1' },
  { key: 'peak_input_cached_per_m', label: '高峰·输入（命中缓存）', hint: '积分/百万tokens', step: '0.1' },
  { key: 'peak_output_per_m', label: '高峰·输出', hint: '积分/百万tokens', step: '0.1' },
  { key: 'valley_input_per_m', label: '低谷·输入（未命中缓存）', hint: '积分/百万tokens', step: '0.1' },
  { key: 'valley_input_cached_per_m', label: '低谷·输入（命中缓存）', hint: '积分/百万tokens', step: '0.1' },
  { key: 'valley_output_per_m', label: '低谷·输出', hint: '积分/百万tokens', step: '0.1' },
  { key: 'peak_start_hour', label: '高峰开始（上海时区，含）', hint: '小时，如 9', isInt: true },
  { key: 'peak_end_hour', label: '高峰结束（不含）', hint: '小时，如 21', isInt: true },
  { key: 'daily_cap_credits', label: '单客户日上限', hint: '积分/自然日', step: '0.1' },
  { key: 'low_balance_threshold', label: '低余额告警线', hint: '积分', step: '0.1' },
  { key: 'output_token_cap', label: '单任务输出上限', hint: 'tokens；0=不限', isInt: true },
];

export function RateConfigPanel() {
  const [current, setCurrent] = useState<CreditRateConfigView | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const cfg = await creditsAdminApi.getRateConfig();
      setCurrent(cfg);
      setDraft(
        Object.fromEntries(
          RATE_FIELDS.map((f) => [f.key, String(cfg[f.key as keyof CreditRateConfigView] ?? '')]),
        ),
      );
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '加载费率失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const dirty = useMemo(() => {
    if (!current) return false;
    return RATE_FIELDS.some((f) => {
      const original = String(current[f.key as keyof CreditRateConfigView] ?? '');
      return draft[f.key] !== undefined && draft[f.key] !== original;
    });
  }, [current, draft]);

  const save = async () => {
    if (!current) return;
    const patch: Record<string, number> = {};
    for (const f of RATE_FIELDS) {
      const value = draft[f.key];
      if (value === undefined || value === '') continue;
      const original = String(current[f.key as keyof CreditRateConfigView] ?? '');
      if (value === original) continue; // 只提交变更字段
      const parsed = f.isInt ? Number.parseInt(value, 10) : Number(value);
      if (!Number.isFinite(parsed)) {
        toast.error(`${f.label}：请输入有效数字`);
        return;
      }
      patch[f.key] = parsed;
    }
    if (Object.keys(patch).length === 0) {
      toast.info('没有变更');
      return;
    }
    setSaving(true);
    try {
      const next = await creditsAdminApi.updateRateConfig(patch);
      setCurrent(next);
      toast.success(`已保存为新版本 v${next.version}（仅影响新请求）`);
    } catch (err) {
      toast.error((err as { message?: string })?.message ?? '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          当前版本 v{current?.version ?? '—'}
          {current?.created_at && ` · 生效于 ${new Date(current.created_at).toLocaleString('zh-CN')}`}
          ；变更即产生新版本，仅影响新请求（历史流水保留原费率快照）
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            重置
          </Button>
          <Button size="sm" onClick={save} disabled={saving || !dirty}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <SlidersHorizontal className="h-4 w-4" />}
            保存变更
          </Button>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {RATE_FIELDS.map((f) => (
          <div key={f.key} className="rounded-lg border border-border bg-card p-3">
            <Label htmlFor={`rate-${f.key}`} className="text-xs">
              {f.label}
            </Label>
            <Input
              id={`rate-${f.key}`}
              type="number"
              step={f.step ?? '1'}
              min={f.isInt ? 0 : 0}
              value={draft[f.key] ?? ''}
              onChange={(e) => setDraft((p) => ({ ...p, [f.key]: e.target.value }))}
              className="mt-1.5"
            />
            <p className="mt-1 text-xs text-muted-foreground">{f.hint}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 【T09③】计费审计面板：包装 billing 侧 AdminAuditLog（数据源
 * /api/billing/admin/audit-log 经 useBillingStore）。
 * /billing 旧界面下线后，这里是计费审计日志的唯一管理入口。
 */
export function AuditPanel() {
  return <AdminAuditLog />;
}
