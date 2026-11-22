/**
 * 财务板块入口（docs/139）
 *
 * 四个页面共用 `/finance` 前缀，按 pathname 分派：
 *   /finance              → 资金总览（原型 financeHomePage）
 *   /finance/invoices     → 发票台账
 *   /finance/payments     → 收付款流水
 *   /finance/receivables  → 应收台账
 *
 * 为什么不像客户与商机那样全塞在一个 175KB 的页面文件里：财务四页各有独立筛选与表格，
 * 拆文件后每个页面只加载自己那段，改一页也不容易碰坏另一页。
 *
 * 原型另有 /finance/cashflow（13 周现金流 + 授信）与 /finance/profitability（客户盈利），
 * 因缺少预算/授信/订单成本数据**暂不建路由**，理由见 docs/139 §4 与 docs/138 台账。
 */
import { useLocation } from 'react-router-dom';
import { FinanceDashboard } from '@/components/finance/FinanceDashboard';
import { InvoiceLedgerPage } from '@/components/finance/InvoiceLedgerPage';
import { PaymentLedgerPage } from '@/components/finance/PaymentLedgerPage';
import { ReceivableLedgerPage } from '@/components/finance/ReceivableLedgerPage';

export default function FinancePage() {
  const { pathname } = useLocation();

  if (pathname.startsWith('/finance/invoices')) return <InvoiceLedgerPage />;
  if (pathname.startsWith('/finance/payments')) return <PaymentLedgerPage />;
  if (pathname.startsWith('/finance/receivables')) return <ReceivableLedgerPage />;
  return <FinanceDashboard />;
}
