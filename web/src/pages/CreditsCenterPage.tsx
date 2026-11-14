/**
 * 积分中心（客户页）：余额卡（低余额<50 显著提醒充值）、兑换码输入、
 * 流水列表（余额/变动/时间/事由）、今日消耗进度。
 *
 * 文案红线：客户可见处只用"积分余额/积分消耗/充值/兑换码"，
 * 禁止 Token/模型名/美元/成本等术语。
 */

import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  Wallet,
  Ticket,
  ArrowDownCircle,
  ArrowUpCircle,
  AlertTriangle,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';

import { PageShell } from '../components/layout/PageShell';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCreditsStore } from '../stores/credits';
import { useAuthStore } from '../stores/auth';
import { QuotaCard } from '../components/credits/QuotaCard';

/** 金额展示：一位小数。 */
function fmt(value: number | undefined | null): string {
  return (value ?? 0).toFixed(1);
}

/** 时间展示：YYYY-MM-DD HH:mm。 */
function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function CreditsCenterPage() {
  // 【T09①】角色分流：admin（运营方，org_id 为空）不走客户积分视图——
  // 重定向到积分运营后台；普通客户（有组织）不受影响。
  const user = useAuthStore((s) => s.user);
  const isOperator = user?.role === 'admin' || !user?.org_id;
  if (isOperator) {
    return <Navigate to="/credits-admin" replace />;
  }
  const summary = useCreditsStore((s) => s.summary);
  const transactions = useCreditsStore((s) => s.transactions);
  const loading = useCreditsStore((s) => s.loading);
  const redeeming = useCreditsStore((s) => s.redeeming);
  const redeemError = useCreditsStore((s) => s.redeemError);
  const redeemSuccess = useCreditsStore((s) => s.redeemSuccess);
  const loadSummary = useCreditsStore((s) => s.loadSummary);
  const loadTransactions = useCreditsStore((s) => s.loadTransactions);
  const redeem = useCreditsStore((s) => s.redeem);
  const clearRedeemFeedback = useCreditsStore((s) => s.clearRedeemFeedback);
  const [code, setCode] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void loadSummary();
    void loadTransactions(50);
  }, [loadSummary, loadTransactions]);

  const handleRedeem = async () => {
    clearRedeemFeedback();
    const ok = await redeem(code);
    if (ok) {
      setCode('');
      toast.success('兑换成功，积分已到账');
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadSummary(), loadTransactions(50)]);
    setRefreshing(false);
  };

  // 多席位：组织剩余额度 + 本月个人用量进度（成员视角）；
  // 兑换入口仅 org_owner 且付费档显示（充值仅组织管理员，P0-11②）
  const isMultiseat = summary?.plan != null;
  const orgBalance = summary?.orgBalance ?? summary?.balance ?? 0;
  const monthUsed = summary?.monthUsed ?? 0;
  const monthlyCap = summary?.monthlyCap ?? 0;
  const monthPercent =
    monthlyCap > 0
      ? Math.min(100, Math.round((monthUsed / monthlyCap) * 100))
      : 0;
  const isOrgOwner = summary?.orgRole === 'org_owner';
  const isPaidPlan =
    summary?.plan === 'standard' ||
    summary?.plan === 'upgrade' ||
    summary?.plan === 'flagship';
  const showRedeem = !isMultiseat || (isOrgOwner && isPaidPlan);
  const lowBalance = summary?.lowBalance ?? false;
  const blockedReason = summary?.blocked?.reason ?? null;

  return (
    <PageShell
      title="积分中心"
      subtitle="查看组织剩余额度、本月用量与消耗明细"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={handleRefresh}
          disabled={refreshing}
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          刷新
        </Button>
      }
    >
      {/* 【T19⑤】GLM 席位配额卡（org_owner/admin；403 自动隐藏） */}
      <QuotaCard />
      <div className={`grid gap-4 ${showRedeem ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>
        {/* 额度卡（多席位=组织剩余额度；一期=个人余额） */}
        <section
          className="rounded-xl border border-border bg-card p-5"
          aria-label="剩余额度"
        >
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Wallet className="h-4 w-4" />
            {isMultiseat ? '组织剩余额度' : '积分余额'}
          </div>
          <div className="mt-2 text-4xl font-semibold tabular-nums">
            {fmt(orgBalance)}
            <span className="ml-1 text-base font-normal text-muted-foreground">
              积分
            </span>
          </div>
          {lowBalance && (
            <div
              className="mt-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300"
              role="alert"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>
                {isMultiseat
                  ? '组织积分余额不足，请联系您的组织管理员充值。'
                  : '积分余额不足，请联系服务商充值。服务商会为您提供兑换码，在下方输入即可到账。'}
              </span>
            </div>
          )}
          {blockedReason && (
            <div
              className="mt-3 rounded-lg bg-muted p-3 text-sm text-muted-foreground"
              role="status"
            >
              {blockedReason}
            </div>
          )}
        </section>

        {/* 兑换卡（仅 org_owner 付费档；成员隐藏充值入口） */}
        {showRedeem && (
          <section
            className="rounded-xl border border-border bg-card p-5"
            aria-label="兑换充值"
          >
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Ticket className="h-4 w-4" />
              兑换充值{isMultiseat ? '（入组织池）' : ''}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              已向服务商付款？输入对方提供的兑换码，积分即时
              {isMultiseat ? '入组织池，全员共享。' : '到账。'}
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
              <Button onClick={handleRedeem} disabled={redeeming || !code.trim()}>
                {redeeming ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  '兑换'
                )}
              </Button>
            </div>
            {redeemError && (
              <p className="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">
                {redeemError}
              </p>
            )}
            {redeemSuccess && (
              <p
                className="mt-2 text-sm text-emerald-600 dark:text-emerald-400"
                role="status"
              >
                {redeemSuccess}
              </p>
            )}
          </section>
        )}

        {/* 本月用量卡（多席位月上限；一期保持今日消耗展示兼容） */}
        <section
          className="rounded-xl border border-border bg-card p-5"
          aria-label="本月用量"
        >
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <ArrowDownCircle className="h-4 w-4" />
            {isMultiseat ? '本月个人用量' : '今日消耗'}
          </div>
          {isMultiseat ? (
            <>
              <div className="mt-2 text-2xl font-semibold tabular-nums">
                {fmt(monthUsed)}
                <span className="ml-1 text-sm font-normal text-muted-foreground">
                  / {fmt(monthlyCap)} 积分
                </span>
              </div>
              <div
                className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuenow={monthPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`h-full rounded-full transition-all ${
                    monthPercent >= 100 ? 'bg-red-500' : 'bg-primary'
                  }`}
                  style={{ width: `${monthPercent}%` }}
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {monthPercent >= 100
                  ? '本月积分用量已达上限，下月自动恢复'
                  : `本月已使用 ${monthPercent}%`}
              </p>
            </>
          ) : (
            <>
              <div className="mt-2 text-2xl font-semibold tabular-nums">
                {fmt(summary?.todayUsed ?? 0)}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                消耗按实际使用量计费
              </p>
            </>
          )}
        </section>
      </div>

      {/* 流水列表 */}
      <section className="mt-6" aria-label="积分流水">
        <h2 className="mb-3 text-sm font-medium text-foreground">积分流水</h2>
        {loading && transactions.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            正在加载流水…
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title="暂无积分流水"
            description="使用 AI 功能或兑换充值后，这里会显示每一条积分变动记录"
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">时间</th>
                  <th className="px-4 py-2.5 font-medium">事由</th>
                  <th className="px-4 py-2.5 text-right font-medium">变动</th>
                  <th className="px-4 py-2.5 text-right font-medium">余额</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((t) => {
                  const isGain = t.amount >= 0;
                  return (
                    <tr
                      key={t.id}
                      className="border-b border-border/60 last:border-0"
                    >
                      <td className="px-4 py-2.5 text-muted-foreground tabular-nums">
                        {fmtTime(t.createdAt)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center gap-1.5">
                          {isGain ? (
                            <ArrowUpCircle className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <ArrowDownCircle className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                          {t.reason}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-medium tabular-nums ${
                          isGain
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-foreground'
                        }`}
                      >
                        {isGain ? '+' : ''}
                        {fmt(t.amount)}
                      </td>
                      <td className="px-4 py-2.5 text-right text-muted-foreground tabular-nums">
                        {fmt(t.balanceAfter)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </PageShell>
  );
}
