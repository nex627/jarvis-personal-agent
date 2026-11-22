/**
 * 财务板块入口（docs/139，docs/142 §7.5 补齐后两页）
 *
 * 六个页面共用 `/finance` 前缀，按 pathname 分派：
 *   /finance                → 资金总览（原型 financeHomePage）
 *   /finance/cashflow       → 现金流与授信（原型 cashflowPage）
 *   /finance/profitability  → 客户与订单盈利（原型 profitabilityPage）
 *   /finance/invoices       → 发票台账
 *   /finance/payments       → 收付款流水
 *   /finance/receivables    → 应收台账
 *
 * 为什么不像客户与商机那样全塞在一个 175KB 的页面文件里：财务六页各有独立筛选与表格，
 * 拆文件后每个页面只加载自己那段，改一页也不容易碰坏另一页。
 *
 * 现金流与盈利两页的口径限制（不是"没做完"，是数据模型没有）写在各自文件头部：
 * 现金流只画已知应收应付的到期分布（无预算表/无账户余额）；盈利只算收入（无成本）。
 */
import { useLocation } from 'react-router-dom';
import { FinanceDashboard } from '@/components/finance/FinanceDashboard';
import { CashflowPage } from '@/components/finance/CashflowPage';
import { ProfitabilityPage } from '@/components/finance/ProfitabilityPage';
import { InvoiceLedgerPage } from '@/components/finance/InvoiceLedgerPage';
import { PaymentLedgerPage } from '@/components/finance/PaymentLedgerPage';
import { ReceivableLedgerPage } from '@/components/finance/ReceivableLedgerPage';

export default function FinancePage() {
  const { pathname } = useLocation();

  if (pathname.startsWith('/finance/cashflow')) return <CashflowPage />;
  if (pathname.startsWith('/finance/profitability')) return <ProfitabilityPage />;
  if (pathname.startsWith('/finance/invoices')) return <InvoiceLedgerPage />;
  if (pathname.startsWith('/finance/payments')) return <PaymentLedgerPage />;
  if (pathname.startsWith('/finance/receivables')) return <ReceivableLedgerPage />;
  return <FinanceDashboard />;
}
