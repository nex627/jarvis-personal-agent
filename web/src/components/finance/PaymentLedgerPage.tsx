/**
 * 收付款流水 `/finance/payments`（docs/139 §5.2）
 *
 * 数据：`GET /api/erp/payments`（Odoo account.payment，含核销到的发票/采购单）。
 * 只呈现，不在此页新建/撤销 —— 撤销涉及 Odoo 反核销，走 ERP 收付款页更安全。
 */
import { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Loader2, Scale, Search } from 'lucide-react';
import {
  EmptyHint,
  PageBody,
  Panel,
  Stat,
  StatGrid,
  TD,
  TH,
  TR,
  TABLE,
} from '@/components/biz/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { usePageActions } from '@/stores/page-actions';
import { downloadCsv, money, toCny, useFinanceData, wan } from './finance-data';

const DIRECTIONS = ['全部', '收款', '付款'] as const;
type Direction = (typeof DIRECTIONS)[number];

export function PaymentLedgerPage() {
  const { payments, loading, error, reload } = useFinanceData();
  const [direction, setDirection] = useState<Direction>('全部');
  const [q, setQ] = useState('');

  const rows = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return payments
      .filter((p) => (direction === '全部' ? true : p.direction === direction))
      .filter((p) => {
        if (!kw) return true;
        return `${p.partner_name} ${p.invoice_no ?? ''} ${p.purchase_no ?? ''} ${p.ref_no ?? ''}`
          .toLowerCase()
          .includes(kw);
      })
      .sort((a, b) => (b.pay_date || '').localeCompare(a.pay_date || ''));
  }, [payments, direction, q]);

  const kpi = useMemo(() => {
    const inCny = payments
      .filter((p) => p.direction === '收款')
      .reduce((s, p) => s + toCny(p.amount, p.currency), 0);
    const outCny = payments
      .filter((p) => p.direction === '付款')
      .reduce((s, p) => s + toCny(p.amount, p.currency), 0);
    const thisMonth = new Date().toISOString().slice(0, 7);
    const monthCount = payments.filter((p) => (p.pay_date || '').startsWith(thisMonth)).length;
    return { inCny, outCny, netCny: inCny - outCny, monthCount };
  }, [payments]);

  usePageActions('finance-payments', {
    'export-payments': () => {
      if (!rows.length) {
        toast.info('当前没有可导出的流水');
        return;
      }
      downloadCsv(
        '收付款流水',
        ['日期', '方向', '往来单位', '金额', '币种', '方式', '关联单据', '凭证号'],
        rows.map((p) => [
          (p.pay_date || '').slice(0, 10),
          p.direction,
          p.partner_name ?? '',
          p.amount,
          p.currency,
          p.method ?? '',
          p.invoice_no || p.purchase_no || '',
          p.ref_no ?? '',
        ]),
      );
      toast.success(`已导出 ${rows.length} 笔流水`);
    },
  });

  const counts = useMemo(
    () => ({
      全部: payments.length,
      收款: payments.filter((p) => p.direction === '收款').length,
      付款: payments.filter((p) => p.direction === '付款').length,
    }),
    [payments],
  );

  return (
    <PageBody>
      <section aria-label="收付款指标">
        <StatGrid>
          <Stat
            icon={ArrowDownLeft}
            tone="green"
            label="收款合计（折 CNY）"
            value={loading ? '—' : wan(kpi.inCny)}
            meta={`${counts.收款} 笔到账`}
          />
          <Stat
            icon={ArrowUpRight}
            tone="amber"
            label="付款合计（折 CNY）"
            value={loading ? '—' : wan(kpi.outCny)}
            meta={`${counts.付款} 笔支出`}
          />
          <Stat
            icon={Scale}
            tone={kpi.netCny >= 0 ? 'green' : 'red'}
            label="净流入（折 CNY）"
            value={loading ? '—' : wan(kpi.netCny)}
            meta="收款 − 付款"
          />
          <Stat
            icon={Search}
            tone="navy"
            label="本月流水笔数"
            value={loading ? '—' : String(kpi.monthCount)}
            meta="用于核对当月到账与付款"
          />
        </StatGrid>
      </section>

      <Panel>
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-3">
          <div className="flex items-center gap-1">
            {DIRECTIONS.map((d) => {
              const active = direction === d;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDirection(d)}
                  aria-pressed={active}
                  className={[
                    'flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors',
                    active
                      ? 'bg-accent font-semibold text-accent-foreground'
                      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                  ].join(' ')}
                >
                  {d}
                  <span className="tabular-nums opacity-70">{counts[d]}</span>
                </button>
              );
            })}
            {/* 原型 paymentLedgerView 有「待核销」档，核销状态模型无字段 → 占位提示 */}
            <button
              type="button"
              aria-pressed={false}
              onClick={() => toast.info('核销状态字段未接入，暂无法按待核销筛选')}
              className="flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              待核销
            </button>
          </div>
          <div className="relative ml-auto">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索客户、发票号、凭证号"
              className="h-8 w-60 pl-8 text-[13px]"
              aria-label="搜索流水"
            />
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在读取收付款…
          </div>
        ) : error && !payments.length ? (
          <EmptyHint
            title={error}
            hint="收付款来自 Odoo，请确认连接后重试。"
            action={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                重新加载
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyHint
            title={payments.length ? '没有符合筛选条件的流水' : '还没有收付款记录'}
            hint={
              payments.length
                ? '切换方向或清空搜索。'
                : '在 ERP 发票/采购单上登记收付款后，这里会自动出现（本页只读）。'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className={TABLE}>
                <thead>
                  <tr className="border-b border-border/60 bg-secondary/40">
                    {/* 原型 paymentLedgerView 10 列；核销状态/负责人/操作模型无字段 → 占位；凭证号并入流水号副行 */}
                    <th className={TH}>流水号</th>
                    <th className={TH}>日期</th>
                    <th className={TH}>方向</th>
                    <th className={TH}>对方</th>
                    <th className={TH}>关联单据</th>
                    <th className={`${TH} text-right`}>金额</th>
                    <th className={TH}>方式 / 账户</th>
                    <th className={TH}>核销状态</th>
                    <th className={TH}>负责人</th>
                    <th className={`${TH} text-right`}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => {
                    const inbound = p.direction === '收款';
                    return (
                      <tr key={p.id} className={TR}>
                        {/* 1 流水号（凭证号收进副行，不裁） */}
                        <td className={TD}>
                          <span className="block font-mono text-xs">{p.id}</span>
                          {p.ref_no && (
                            <span className="block text-xs text-muted-foreground">凭证 {p.ref_no}</span>
                          )}
                        </td>
                        <td className={`${TD} tabular-nums`}>{(p.pay_date || '').slice(0, 10) || '—'}</td>
                        <td className={TD}>
                          <span
                            className={[
                              'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs',
                              inbound
                                ? 'bg-success-bg text-success'
                                : 'bg-bronze-100 text-bronze-600',
                            ].join(' ')}
                          >
                            {inbound ? (
                              <ArrowDownLeft className="size-3" aria-hidden />
                            ) : (
                              <ArrowUpRight className="size-3" aria-hidden />
                            )}
                            {p.direction}
                          </span>
                        </td>
                        <td className={TD}>
                          <span className="block max-w-[240px] truncate">{p.partner_name || '—'}</span>
                        </td>
                        <td className={TD}>
                          <span className="font-mono text-xs text-muted-foreground">
                            {p.invoice_no || p.purchase_no || '—'}
                          </span>
                        </td>
                        <td
                          className={[
                            `${TD} text-right font-medium tabular-nums`,
                            inbound ? 'text-success' : '',
                          ].join(' ')}
                        >
                          {money(p.amount, p.currency)}
                        </td>
                        <td className={`${TD} text-muted-foreground`}>{p.method || '—'}</td>
                        <td className={`${TD} text-muted-foreground`}>—</td>
                        <td className={`${TD} text-muted-foreground`}>—</td>
                        <td className={`${TD} text-right text-muted-foreground`}>—</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-5 py-2.5 text-xs text-muted-foreground">
              <span>{rows.length} 笔流水</span>
              <span>金额按原币展示；顶部合计按参考汇率折 CNY，不做币种混加</span>
            </div>
          </>
        )}
      </Panel>
    </PageBody>
  );
}
