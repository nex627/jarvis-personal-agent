// 外贸 ERP — 供应商 / 产品 / 销售订单 / 采购订单 / 库存 / 发票 / 收付款
// （2026-11-05：本页「往来单位」改为只列供应商，客户归 CRM）
// 可见性模型与 CRM 客户模块一致：私海（仅 owner/admin 可见可改）+ 公海（全员可见可认领）。
// 订单/发票明细行落独立表（erp_order_lines / erp_invoice_lines），非 JSON 数组字段。
// 采购/库存/收付款领域模型参照 Odoo 社区版（purchase.order / stock.move / account.payment）移植。

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';

/**
 * 保存/删除结果的统一提示。
 *
 * 🔴 为什么不能只 toast.success：切到 Odoo 之后，前端表单的字段并不都能落库
 *    （例：客户的币种/账期/银行信息，产品的标准/材质/HS 编码）。
 *    后端把这些放进 `warnings` 回来 —— 如果前端只看成功码就提示「已保存」，
 *    用户会以为全部存上了，下次打开发现少了一半，这种静默丢失最难查。
 */
function toastWriteResult(
  res: { warnings?: string[] } | undefined | null,
  okText: string,
) {
  const w = (res?.warnings || []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!w.length) {
    toast.success(okText);
    return;
  }
  // sonner 的 warning toast 停留久一点，避免用户没看到就消失
  toast.warning(w.join('；'), { duration: 8000 });
}
import {
  ChevronRight,
  Plus,
  Pencil,
  Trash2,
  Search,
  Users,
  Package,
  FileText,
  Receipt,
  X,
  HandCoins,
  ShoppingCart,
  Wallet,
  Download,
  Upload,
  Calculator,
  Coins,
  Printer,
  RefreshCw,
  ArrowRightLeft,
  MoreHorizontal,
  PackageCheck,
  ClipboardList,
  Truck,
  AlertTriangle,
  CalendarClock,
} from 'lucide-react';

import { api } from '../api/client';
import { useUiStyle } from '../hooks/useUiStyle';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { NeoContentFrame } from '../components/common/NeoModuleNav';
import { downloadFromUrl } from '../utils/download';
// 报价单抬头（示例数据）与外贸订单中心的报价单 / PI 打印共用同一份常量与样式
import {
  SELLER_INFO,
  DEFAULT_QUOTE_BRAND,
  quoteCss,
  quoteLetterheadHtml,
  quoteFooterHtml,
  amountToEnglish,
  fmtMoney as fmtAmount,
} from '../utils/quotation-print';
import { useAuthStore } from '../stores/auth';
import { EmptyState } from '@/components/common/EmptyState';
import { Stat, StatGrid, Panel as BizPanel, EmptyHint } from '@/components/biz/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { usePageActions } from '@/stores/page-actions';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

// ---------------------------------------------------------------------------
// 类型（与 src/routes/erp.ts 返回结构对齐）
// ---------------------------------------------------------------------------

type Pool = 'public' | 'private';

interface Partner {
  id: string;
  owner_user_id: string;
  name: string;
  partner_type: string;
  contact_name?: string;
  contact_phone?: string;
  contact_email?: string;
  address?: string;
  country?: string;
  tax_no?: string;
  currency: string;
  payment_terms?: string;
  bank_info?: string;
  notes?: string;
  tags: string[];
  pool: Pool;
  updated_at: string;
}

interface Product {
  id: string;
  owner_user_id: string;
  sku: string;
  name: string;
  category?: string;
  unit: string;
  hs_code?: string;
  spec?: string;
  std?: string | null;
  material?: string | null;
  pressure_class?: string | null;
  size_spec?: string | null;
  wall_sched?: string | null;
  facing?: string | null;
  net_weight_kg?: number | null;
  gross_weight_kg?: number | null;
  pack_volume_m3?: number | null;
  packing?: string | null;
  unit_price: number;
  currency: string;
  notes?: string;
  tags: string[];
  pool: Pool;
  updated_at: string;
}

interface LineItem {
  id?: string;
  product_id?: string | null;
  product_name: string;
  qty: number;
  unit_price: number;
  amount?: number;
}

interface Order {
  id: string;
  owner_user_id: string;
  order_no: string;
  partner_id: string;
  partner_name?: string;
  order_date: string;
  delivery_date?: string;
  incoterm?: string;
  currency: string;
  status: string;
  total_amount: number;
  notes?: string;
  tags: string[];
  pool: Pool;
  lines?: LineItem[];
  updated_at: string;
}

interface Invoice {
  id: string;
  owner_user_id: string;
  invoice_no: string;
  order_id?: string | null;
  partner_id: string;
  partner_name?: string;
  invoice_date: string;
  due_date?: string;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
  notes?: string;
  tags: string[];
  pool: Pool;
  lines?: LineItem[];
  updated_at: string;
}

interface PurchaseLine extends LineItem {
  id?: string;
  received_qty?: number;
  /** 单位由 Odoo `product_uom_id` 带回（如 Units / 件），老数据可能没有 */
  unit?: string;
}

interface QuoteLine {
  id?: string;
  product_id?: string | null;
  product_name: string;
  spec_text?: string;
  std?: string;
  material?: string;
  unit?: string;
  qty: number;
  unit_cost?: number;
  cost_currency?: string;
  unit_price: number;
  line_gross_weight_kg?: number;
  line_pack_volume_m3?: number;
}

interface Quotation {
  id: string;
  owner_user_id: string;
  quote_no: string;
  partner_id?: string | null;
  partner_name?: string | null;
  partner_country?: string | null;
  partner_contact?: string | null;
  partner_payment_terms?: string | null;
  quote_date?: string;
  valid_until?: string | null;
  incoterm?: string | null;
  port_loading?: string | null;
  port_destination?: string | null;
  currency: string;
  exchange_rate: number;
  markup_percent: number;
  freight_amount: number;
  payment_terms?: string | null;
  lead_time?: string | null;
  status: string;
  notes?: string | null;
  total_amount: number;
  total_gross_weight_kg: number;
  total_pack_volume_m3: number;
  converted_order_id?: string | null;
  line_count?: number;
  lines?: QuoteLine[];
  tags: string[];
  pool: Pool;
  updated_at: string;
}

interface SupplierPrice {
  id: string;
  owner_user_id: string;
  partner_id?: string | null;
  partner_name?: string | null;
  product_id?: string | null;
  product_name?: string | null;
  product_sku?: string | null;
  sku?: string | null;
  spec_text?: string | null;
  currency: string;
  unit_price: number;
  valid_from?: string | null;
  valid_until?: string | null;
  source?: string | null;
  notes?: string | null;
  tags: string[];
  pool: Pool;
  updated_at: string;
}
interface PurchaseOrder {
  id: string;
  owner_user_id: string;
  order_no: string;
  partner_id: string;
  partner_name?: string;
  order_date: string;
  expected_date?: string;
  currency: string;
  status: string;
  total_amount: number;
  paid_amount: number;
  notes?: string;
  tags: string[];
  pool: Pool;
  lines?: PurchaseLine[];
  updated_at: string;
}

interface StockLevel {
  product_id: string;
  sku: string;
  product_name: string;
  unit: string;
  stock_qty: number;
}

interface StockMove {
  id: string;
  owner_user_id: string;
  product_id: string;
  product_name?: string;
  sku?: string;
  move_type: string;
  qty: number;
  move_date: string;
  ref_type: string;
  ref_id?: string | null;
  ref_no?: string;
  note?: string;
  updated_at: string;
}

interface Payment {
  id: string;
  owner_user_id: string;
  direction: '收款' | '付款';
  partner_id?: string | null;
  partner_name?: string;
  invoice_id?: string | null;
  invoice_no?: string | null;
  purchase_id?: string | null;
  purchase_no?: string | null;
  amount: number;
  currency: string;
  pay_date: string;
  method?: string;
  ref_no?: string;
  notes?: string;
  updated_at: string;
}

interface CurrencyAmount {
  currency: string;
  amount: number;
}

interface ErpStats {
  sales_month: CurrencyAmount[];
  receivable: CurrencyAmount[];
  payable: CurrencyAmount[];
  orders_by_status: { status: string; count: number }[];
  overdue_invoices: number;
  stock: { product_count: number; move_count_month: number };
  top_customers: {
    partner_id: string;
    partner_name: string;
    currency: string;
    amount: number;
  }[];
}

const CURRENCIES = ['USD', 'EUR', 'CNY', 'GBP', 'JPY', 'HKD'];
const INCOTERMS = ['EXW', 'FOB', 'CIF', 'CFR', 'DDP', 'DAP', 'FCA'];
const PO_STATUSES = ['草稿', '已确认', '已入库', '已完成', '已取消'];
const MOVE_TYPES = ['入库', '出库', '调整'];
const PAY_METHODS = ['T/T', 'L/C', 'D/P', 'D/A', 'PayPal', '现金'];
const ORDER_STATUSES = [
  '草稿',
  '已确认',
  '生产中',
  '已发货',
  '已完成',
  '已取消',
];
const INVOICE_STATUSES = ['未付款', '部分付款', '已付清', '已作废'];
const QUOTE_STATUSES = ['草稿', '已发送', '已成交', '已失效', '已转订单'];

const QUOTE_STATUS_BADGE: Record<string, string> = {
  草稿: 'bg-slate-100 text-slate-700',
  已发送: 'bg-sky-100 text-sky-700',
  已成交: 'bg-emerald-100 text-emerald-700',
  已失效: 'bg-muted text-muted-foreground',
  已转订单: 'bg-violet-100 text-violet-700',
};

const ORDER_STATUS_BADGE: Record<string, string> = {
  草稿: 'bg-slate-100 text-slate-700',
  已确认: 'bg-sky-100 text-sky-700',
  生产中: 'bg-amber-100 text-amber-700',
  已发货: 'bg-violet-100 text-violet-700',
  已完成: 'bg-emerald-100 text-emerald-700',
  已取消: 'bg-muted text-muted-foreground',
};

const INVOICE_STATUS_BADGE: Record<string, string> = {
  未付款: 'bg-slate-100 text-slate-700',
  部分付款: 'bg-amber-100 text-amber-700',
  已付清: 'bg-emerald-100 text-emerald-700',
  已作废: 'bg-muted text-muted-foreground',
};

const PO_STATUS_BADGE: Record<string, string> = {
  草稿: 'bg-slate-100 text-slate-700',
  已确认: 'bg-sky-100 text-sky-700',
  已入库: 'bg-violet-100 text-violet-700',
  已完成: 'bg-emerald-100 text-emerald-700',
  已取消: 'bg-muted text-muted-foreground',
};

const MOVE_TYPE_BADGE: Record<string, string> = {
  入库: 'bg-emerald-100 text-emerald-700',
  出库: 'bg-amber-100 text-amber-700',
  调整: 'bg-sky-100 text-sky-700',
};

const MOVE_REF_LABEL: Record<string, string> = {
  purchase: '采购入库',
  sales: '销售出库',
  manual: '手动',
};

function fmtMoney(n: number | undefined, currency: string) {
  return `${(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

function errMsg(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

/** 公海/私海徽标，复用 CRM 的视觉语言 */
function PoolBadge({ pool }: { pool: Pool }) {
  return pool === 'public' ? (
    <Badge variant="outline" className="border-brand-300 text-primary">
      公海
    </Badge>
  ) : (
    <Badge variant="outline" className="border-border text-muted-foreground">
      私海
    </Badge>
  );
}

/** 认领 / 放回公海 —— 与 CRM 客户模块一致的池操作按钮 */
function PoolActions({
  pool,
  canRelease,
  onClaim,
  onRelease,
}: {
  pool: Pool;
  canRelease: boolean;
  onClaim: () => void;
  onRelease: () => void;
}) {
  if (pool === 'public') {
    return (
      <Button size="sm" variant="outline" onClick={onClaim}>
        认领
      </Button>
    );
  }
  if (!canRelease) return null;
  return (
    <Button size="sm" variant="outline" onClick={onRelease}>
      放回公海
    </Button>
  );
}


/** tab ←→ 独立 URL 的映射（对应悬浮栏的六个标签） */
const ERP_TAB_PATH: Record<string, string> = {
  dashboard: '/erp',
  partners: '/erp/suppliers',
  products: '/erp/products',
  // 原型产品页 quoteLedger 的外销报价台账：独立 URL，但不进悬浮栏六标签（docs/143）
  quotations: '/erp/quotations',
  purchases: '/erp/purchases',
  stock: '/erp/stock',
  manufacturing: '/erp/manufacturing',
  // 【docs/143】这两个不进悬浮栏（原型归财务板块），由总览页的「财务单据」入口进来
  invoices: '/erp/invoices',
  payments: '/erp/payments',
};

export function ErpPage() {
  const { user } = useAuthStore();
  const [tab, setTab] = useState('dashboard');
  const { uiStyle } = useUiStyle();
  // 【docs/137 第四轮】悬浮栏六个标签是独立 URL（/erp、/erp/suppliers …）。
  // 双向同步，规则与 OrderCenterPage 一致。
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // URL → tab
  // 【docs/142 P0】采购管理有三个视图共用一个 tab（/erp/purchases、/plan、/receipts），
  // 所以这里不能精确匹配：'/erp' 必须精确，其余按前缀。否则子路径会掉回总览。
  useEffect(() => {
    if (pathname === '/erp') {
      setTab('dashboard');
      return;
    }
    const next = Object.entries(ERP_TAB_PATH).find(
      ([key, p]) => key !== 'dashboard' && (pathname === p || pathname.startsWith(p + '/')),
    )?.[0];
    if (next) setTab(next);
  }, [pathname]);
  // tab → URL：跳过挂载那一轮（理由同 OrderCenterPage）
  const tabSyncedRef = useRef(false);
  useEffect(() => {
    if (!tabSyncedRef.current) {
      tabSyncedRef.current = true;
      return;
    }
    const target = ERP_TAB_PATH[tab];
    // 采购 / 产品 / 库存都有页内子视图，共用同一个标签；
    // 子路径由页面内的视图条自己导航，这里不能覆盖回父路径（否则点进去就弹回来）
    if (
      (tab === 'purchases' && pathname.startsWith('/erp/purchases')) ||
      (tab === 'products' && pathname.startsWith('/erp/products')) ||
      (tab === 'stock' && pathname.startsWith('/erp/stock'))
    )
      return;
    if (target && target !== pathname) navigate(target, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get('view');
  useEffect(() => {
    if (
      uiStyle === 'neo' &&
      requestedTab &&
      [
        'dashboard',
        'partners',
        'products',
        'prices',
        'quotations',
        'purchases',
        'manufacturing',
        'stock',
        'pickings',
        'invoices',
        'payments',
      ].includes(requestedTab)
    )
      setTab(requestedTab);
  }, [uiStyle, requestedTab]);
  // 【docs/143】页内子视图：靠 URL 判断，不用额外 state（刷新/直链都能落到正确视图）
  const productView = pathname === '/erp/products/prices' ? 'prices' : 'products';
  const stockView = pathname === '/erp/stock/pickings' ? 'pickings' : 'stock';
  const [partners, setPartners] = useState<Partner[]>([]);
  const [products, setProducts] = useState<Product[]>([]);

  const loadPartners = useCallback(async () => {
    try {
      const res = await api.get<{ partners: Partner[] }>('/api/erp/partners');
      setPartners(res.partners);
    } catch (err) {
      toast.error(errMsg(err, '加载供应商失败'));
    }
  }, []);

  const loadProducts = useCallback(async () => {
    try {
      const res = await api.get<{ products: Product[] }>('/api/erp/products');
      setProducts(res.products);
    } catch (err) {
      toast.error(errMsg(err, '加载产品失败'));
    }
  }, []);

  useEffect(() => {
    loadPartners();
    loadProducts();
  }, [loadPartners, loadProducts]);

  return (
    <div
      data-neo-page="erp"
      data-neo-phase2={uiStyle === 'neo' ? 'erp' : undefined}
      className="p-4 space-y-4"
    >
      {/* 标题与板块切换都在悬浮栏（「采购与库存」+ 六个页签）。
          【docs/143】页内**不放垂直导航** —— 原型全站没有垂直导航，板块切换只在顶栏；
          需要多个视图的页面用横向 view-tabs（与「采购管理」三视图同款）。 */}
      <Tabs value={tab} onValueChange={setTab}>
        <NeoContentFrame enabled={uiStyle === 'neo'}>
          <TabsContent value="dashboard">
            <DashboardTab />
          </TabsContent>
          <TabsContent value="partners">
            <PartnersTab partners={partners} reload={loadPartners} />
          </TabsContent>
          <TabsContent value="products">
            <div className="space-y-3 pt-3">
              <ErpViewTabs items={PRODUCT_VIEWS} value={productView} />
              {productView === 'prices' ? (
                <SupplierPricesTab
                  partners={partners}
                  products={products}
                  userId={user?.id ?? ''}
                  isAdmin={user?.role === 'admin'}
                />
              ) : (
                <ProductsTab
                  products={products}
                  userId={user?.id ?? ''}
                  isAdmin={user?.role === 'admin'}
                  reload={loadProducts}
                />
              )}
            </div>
          </TabsContent>
          <TabsContent value="quotations">
            <QuotationsTab
              partners={partners}
              products={products}
              userId={user?.id ?? ''}
              isAdmin={user?.role === 'admin'}
              classic={uiStyle !== 'neo'}
            />
          </TabsContent>
          <TabsContent value="orders">
            <OrdersTab
              partners={partners}
              products={products}
              userId={user?.id ?? ''}
              isAdmin={user?.role === 'admin'}
            />
          </TabsContent>
          <TabsContent value="purchases">
            <PurchaseOrdersTab
              partners={partners}
              products={products}
              userId={user?.id ?? ''}
              isAdmin={user?.role === 'admin'}
              view={
                pathname === '/erp/purchases/plan'
                  ? 'plan'
                  : pathname === '/erp/purchases/receipts'
                    ? 'receipts'
                    : 'orders'
              }
            />
          </TabsContent>
          <TabsContent value="stock">
            <div className="space-y-3 pt-3">
              <ErpViewTabs items={STOCK_VIEWS} value={stockView} />
              {stockView === 'pickings' ? (
                <PickingsTab />
              ) : (
                <StockTab
                  userId={user?.id ?? ''}
                  isAdmin={user?.role === 'admin'}
                />
              )}
            </div>
          </TabsContent>
          <TabsContent value="manufacturing">
            <ManufacturingTab />
          </TabsContent>
          <TabsContent value="invoices">
            <InvoicesTab
              partners={partners}
              products={products}
              userId={user?.id ?? ''}
              isAdmin={user?.role === 'admin'}
            />
          </TabsContent>
          <TabsContent value="payments">
            <PaymentsTab
              userId={user?.id ?? ''}
              isAdmin={user?.role === 'admin'}
            />
          </TabsContent>
    </NeoContentFrame>
      </Tabs>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 供应商（原「往来单位」）
//
// 2026-11-05 用户要求：ERP 这一页只放供应商，客户归 CRM。
//   · 列表只显示 partner_type 含「供应商」的记录（客户不再出现在这里）；
//   · 新建默认就是供应商，类型下拉也只给「供应商 / 客户+供应商」两档 ——
//     保留「客户+供应商」是因为同一家既卖给我们也买我们的情况真实存在，
//     但**不能只选「客户」**：那会建出一条本页看不见的记录（客户该在 CRM 建）。
//   · 销售订单/报价的客户下拉不受影响，它们仍从完整 partners 列表取。
// ---------------------------------------------------------------------------

const EMPTY_PARTNER: Partial<Partner> = {
  name: '',
  partner_type: '供应商',
  currency: 'USD',
};

/** 本页可选的类型：只允许供应商（含兼营客户），不含纯客户。 */
const SUPPLIER_TYPES = ['供应商', '客户+供应商'];

/** 这条往来单位能不能算供应商（「客户+供应商」也算）。 */
function isSupplier(p: Partner): boolean {
  return p.partner_type.includes('供应商');
}

// 🔴 2026-11-07 用户要求：供应商页去掉「归属」「操作」两列。
//    归属 = 公海/私海徽标，本质是把 CRM 抢客户的模型套在供应商上 ——
//    供应商是公司共享资源，三个业务员同时向同一家询价是常态，不该有"谁认领"。
//    两列去掉后，编辑入口移到「名称」单元格（信息不许裁：编辑/删除仍可用）。
function PartnersTab({ partners, reload }: { partners: Partner[]; reload: () => void }) {
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Partial<Partner> | null>(null);
  const [removing, setRemoving] = useState<Partner | null>(null);
  const [saving, setSaving] = useState(false);
  // 悬浮栏「新建供应商」直接开本页的对话框（docs/137 第四轮）
  usePageActions('erp-partners', { 'new-partner': () => setEditing({ ...EMPTY_PARTNER }) });

  const filtered = useMemo(() => {
    // 先按类型收窄：本页只列供应商（含「客户+供应商」），客户去 CRM 看
    const suppliers = partners.filter(isSupplier);
    const term = q.trim().toLowerCase();
    if (!term) return suppliers;
    return suppliers.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        (p.contact_name || '').toLowerCase().includes(term) ||
        (p.tax_no || '').toLowerCase().includes(term),
    );
  }, [partners, q]);

  const save = async () => {
    if (!editing?.name?.trim()) {
      toast.error('供应商名称必填');
      return;
    }
    setSaving(true);
    try {
      const res = editing.id
        ? await api.put<{ warnings?: string[] }>(`/api/erp/partners/${editing.id}`, editing)
        : await api.post<{ warnings?: string[] }>('/api/erp/partners', editing);
      toastWriteResult(res, '已保存');
      setEditing(null);
      reload();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      const res = await api.delete<{ warnings?: string[] }>(`/api/erp/partners/${removing.id}`);
      toastWriteResult(res, '已删除');
      setRemoving(null);
      reload();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  return (
    <div className="space-y-3 pt-3">
      {/* 等级标签 + 品类下拉（原型 supplierListPage；模型无 level/category 字段 → 占位不筛） */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-2.5">
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {['全部等级', 'A 级供应商', 'B 级供应商'].map((label) => (
            <button
              key={label}
              type="button"
              aria-pressed={label === '全部等级'}
              onClick={() => { if (label !== '全部等级') toast.info('供应商等级字段未接入，暂无法按等级筛选'); }}
              className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                label === '全部等级'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          aria-label="品类筛选"
          value="all"
          onChange={(e) => { if (e.target.value !== 'all') toast.info('供应商品类字段未接入，暂无法按品类筛选'); }}
          className="h-8 rounded-md border border-border bg-card px-2 text-[13px] text-foreground"
        >
          <option value="all">全部品类</option>
        </select>
      </div>
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索供应商名称 / 联系人 / 税号"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" variant="outline" onClick={() => toast.info('供应商导出：后端接口待开发')}>
          <Download className="size-4 mr-1" />
          导出
        </Button>
        <Button size="sm" onClick={() => setEditing({ ...EMPTY_PARTNER })}>
          <Plus className="size-4 mr-1" />
          新建供应商
        </Button>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Users}
          title={q.trim() ? '没有匹配的供应商' : '暂无供应商'}
          description={
            q.trim()
              ? '换个关键词试试，或清空搜索框'
              : '点击右上角「新建供应商」录入；客户请在 CRM 里管理'
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">供应商</th>
                {/* 原型 supplierListPage 9 列；模型无下列字段 → 占位，不裁列 */}
                <th className="px-3 py-2">品类</th>
                <th className="px-3 py-2">等级</th>
                <th className="px-3 py-2">准入状态</th>
                <th className="px-3 py-2">准时率</th>
                <th className="px-3 py-2">来料合格率</th>
                <th className="px-3 py-2">待付余额</th>
                <th className="px-3 py-2">负责人</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((p) => (
                <tr key={p.id} className="hover:bg-muted/30">
                  <td className="px-3 py-2 font-medium text-foreground">
                    {/* 【docs/142 P1】供应商名进 360 整页；联系人/国家/币种收进副行（不裁信息） */}
                    <Link
                      to={`/erp/suppliers/${encodeURIComponent(p.id)}`}
                      className="text-left hover:text-brand-600 hover:underline"
                    >
                      {p.name}
                    </Link>
                    <span className="mt-0.5 block max-w-[220px] truncate text-[11px] font-normal text-muted-foreground">
                      {p.contact_name || '—'}{p.contact_phone ? ` · ${p.contact_phone}` : ''}
                      {p.country ? ` · ${p.country}` : ''}
                      {p.currency ? ` · ${p.currency}` : ''}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-muted-foreground">—</td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <Link to={`/erp/suppliers/${encodeURIComponent(p.id)}`}>
                        <Button size="sm" variant="outline">档案</Button>
                      </Link>
                      <Button size="icon" variant="ghost" onClick={() => setEditing(p)} aria-label="编辑">
                        <Pencil className="size-4" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.id ? '编辑供应商' : '新建供应商'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div>
                <Label>名称 *</Label>
                <Input
                  value={editing.name || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, name: e.target.value })
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>类型</Label>
                  <Select
                    value={editing.partner_type || '供应商'}
                    onValueChange={(v) =>
                      setEditing({ ...editing, partner_type: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SUPPLIER_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>结算币种</Label>
                  <Select
                    value={editing.currency || 'USD'}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cur) => (
                        <SelectItem key={cur} value={cur}>
                          {cur}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>联系人</Label>
                  <Input
                    value={editing.contact_name || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, contact_name: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>联系电话</Label>
                  <Input
                    value={editing.contact_phone || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, contact_phone: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>邮箱</Label>
                  <Input
                    value={editing.contact_email || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, contact_email: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>国家/地区</Label>
                  <Input
                    value={editing.country || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, country: e.target.value })
                    }
                  />
                </div>
              </div>
              <div>
                <Label>地址</Label>
                <Input
                  value={editing.address || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, address: e.target.value })
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>税号 / VAT</Label>
                  <Input
                    value={editing.tax_no || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, tax_no: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>结算条款</Label>
                  <Input
                    value={editing.payment_terms || ''}
                    placeholder="如 30% 预付，70% 发货前付清"
                    onChange={(e) =>
                      setEditing({ ...editing, payment_terms: e.target.value })
                    }
                  />
                </div>
              </div>
              <div>
                <Label>银行信息</Label>
                <Textarea
                  rows={2}
                  value={editing.bank_info || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, bank_info: e.target.value })
                  }
                />
              </div>
              <div>
                <Label>备注</Label>
                <Textarea
                  rows={2}
                  value={editing.notes || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter className="sm:justify-between">
            {editing?.id ? (
              <Button
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={() => {
                  const target = partners.find((x) => x.id === editing.id) ?? null;
                  setEditing(null);
                  if (target) setRemoving(target);
                }}
              >
                <Trash2 className="size-4 mr-1" />
                删除
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setEditing(null)}>
                取消
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除供应商</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除「{removing?.name}」？存在关联采购单/发票时无法删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 产品
// ---------------------------------------------------------------------------

const EMPTY_PRODUCT: Partial<Product> = {
  sku: '',
  name: '',
  unit: '件',
  unit_price: 0,
  currency: 'USD',
};

// 规格摘要：报价行业口径（法兰/管件）= 标准 + 压力等级 + 口径 + 壁厚系列 + 材质 + 密封面
function productSpecText(p: Product): string {
  return (
    [p.std, p.pressure_class, p.size_spec, p.wall_sched, p.material, p.facing]
      .filter((v) => v != null && v !== '')
      .join(' ') || '—'
  );
}

// 导入模板表头（与后端 GET /api/erp/products/import-template 保持一致）
const PRODUCT_IMPORT_COLUMNS: { header: string; key: string }[] = [
  { header: 'SKU', key: 'sku' },
  { header: '名称', key: 'name' },
  { header: '分类', key: 'category' },
  { header: '计量单位', key: 'unit' },
  { header: '尺寸标准', key: 'std' },
  { header: '压力等级', key: 'pressure_class' },
  { header: '口径', key: 'size_spec' },
  { header: '壁厚系列', key: 'wall_sched' },
  { header: '材质', key: 'material' },
  { header: '密封面', key: 'facing' },
  { header: '单件净重kg', key: 'net_weight_kg' },
  { header: '单件毛重kg', key: 'gross_weight_kg' },
  { header: '包装体积m3', key: 'pack_volume_m3' },
  { header: '包装方式', key: 'packing' },
  { header: 'HS编码', key: 'hs_code' },
  { header: '规格描述', key: 'spec' },
  { header: '单价', key: 'unit_price' },
  { header: '币种', key: 'currency' },
  { header: '备注', key: 'notes' },
];

// 极简 CSV 解析：支持双引号包裹、转义引号、CRLF/LF；模板由本系统导出，格式可控。
function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.some((v) => v !== '')) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// 把模板 CSV 文本解析为后端 /products/import 需要的规范行对象
function parseProductCsv(text: string): Record<string, unknown>[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const colByKey = new Map<number, string>(
    PRODUCT_IMPORT_COLUMNS.filter((c) => header.includes(c.header)).map((c) => [
      header.indexOf(c.header),
      c.key,
    ]),
  );
  if (colByKey.size === 0) return [];
  const numericKeys = new Set([
    'net_weight_kg',
    'gross_weight_kg',
    'pack_volume_m3',
    'unit_price',
  ]);
  return rows
    .slice(1)
    .map((cells) => {
      const obj: Record<string, unknown> = {};
      cells.forEach((cell, idx) => {
        const key = colByKey.get(idx);
        if (!key) return;
        const v = cell.trim();
        if (v === '') return;
        obj[key] = numericKeys.has(key) ? Number(v) : v;
      });
      return obj;
    })
    .filter((o) => Object.keys(o).length > 0);
}

function ProductsTab({
  products,
  userId,
  isAdmin,
  reload,
}: {
  products: Product[];
  userId: string;
  isAdmin: boolean;
  reload: () => void;
}) {
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Partial<Product> | null>(null);
  // 悬浮栏「新增产品」
  usePageActions('erp-products', { 'new-product': () => setEditing({ ...EMPTY_PRODUCT }) });
  const [removing, setRemoving] = useState<Product | null>(null);
  const [saving, setSaving] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [specRaw, setSpecRaw] = useState('');
  const [parsing, setParsing] = useState(false);

  // 粘贴「ASME B16.5 WN RF Class150 2" A105」→ 自动识别结构化行业字段
  const parseSpecInto = async () => {
    if (!specRaw.trim() || !editing) return;
    setParsing(true);
    try {
      const res = await api.post<{
        parsed: Record<string, string>;
        matched_product: Product | null;
      }>('/api/erp/spec/parse', { text: specRaw });
      const p = res.parsed || {};
      setEditing({
        ...editing,
        std: p.std || editing.std || '',
        pressure_class: p.pressure_class || editing.pressure_class || '',
        size_spec: p.size_spec || editing.size_spec || '',
        wall_sched: p.wall_sched || editing.wall_sched || '',
        material: p.material || editing.material || '',
        facing: p.facing || editing.facing || '',
      });
      const hits = Object.entries(p).filter(([, v]) => v);
      if (hits.length === 0) {
        toast.error('没有识别出行业规格字段，请手工填写');
        return;
      }
      toast.success(
        `已识别 ${hits.length} 个字段` +
          (res.matched_product
            ? `，匹配到现有产品：${res.matched_product.name}`
            : ''),
      );
      setSpecRaw('');
    } catch (err) {
      toast.error(errMsg(err, '解析失败'));
    } finally {
      setParsing(false);
    }
  };

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        p.sku.toLowerCase().includes(term) ||
        (p.hs_code || '').toLowerCase().includes(term),
    );
  }, [products, q]);

  const save = async () => {
    if (!editing?.name?.trim() || !editing?.sku?.trim()) {
      toast.error('产品名称和编码(SKU)必填');
      return;
    }
    setSaving(true);
    try {
      const res = editing.id
        ? await api.put<{ warnings?: string[] }>(`/api/erp/products/${editing.id}`, editing)
        : await api.post<{ warnings?: string[] }>('/api/erp/products', editing);
      toastWriteResult(res, '已保存');
      setEditing(null);
      reload();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      const res = await api.delete<{ warnings?: string[] }>(`/api/erp/products/${removing.id}`);
      toastWriteResult(res, '已删除');
      setRemoving(null);
      reload();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  const claim = async (p: Product) => {
    try {
      await api.post(`/api/erp/products/${p.id}/claim`);
      reload();
    } catch (err) {
      toast.error(errMsg(err, '认领失败'));
    }
  };
  const release = async (p: Product) => {
    try {
      await api.post(`/api/erp/products/${p.id}/release`);
      reload();
    } catch (err) {
      toast.error(errMsg(err, '操作失败'));
    }
  };

  const downloadTemplate = async () => {
    try {
      await downloadFromUrl(
        '/api/erp/products/import-template',
        'erp-products-import-template.csv',
      );
    } catch (err) {
      toast.error(errMsg(err, '模板下载失败'));
    }
  };

  const onImportFile = async (file: File) => {
    setImporting(true);
    try {
      const rows = parseProductCsv(await file.text());
      if (rows.length === 0) {
        toast.error('没有解析到数据行，请使用「导入模板」的表头格式');
        return;
      }
      const res = await api.post<{
        inserted: number;
        updated: number;
        skipped: { sku: string; reason: string }[];
      }>('/api/erp/products/import', { rows });
      const skippedNote = res.skipped.length
        ? `，跳过 ${res.skipped.length} 行（如 ${res.skipped[0].sku}: ${res.skipped[0].reason}）`
        : '';
      toast.success(
        `导入完成：新增 ${res.inserted} 行，更新 ${res.updated} 行${skippedNote}`,
      );
      reload();
    } catch (err) {
      toast.error(errMsg(err, '导入失败'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* 品类标签（原型 productListPage；品类筛选沿用搜索，标签作占位提示） */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-2.5">
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {['全部品类', '法兰', '管件', '包装', '机加工件'].map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={c === '全部品类'}
              onClick={() => { if (c !== '全部品类') toast.info('品类筛选标签为版式占位，请用搜索框输入品类'); }}
              className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                c === '全部品类'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground">
          采购价取参考单价；外销报价 / MOQ / 交期 / 有效期 / 可用库存 / 价格数字段未接入，以 — 占位
        </span>
      </div>
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索名称 / SKU / HS编码"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {/* 原型产品页的「外销报价台账」是同一页的第二张表；我们做成 ERP 独立 URL，这里给入口 */}
        <Button size="sm" variant="outline" asChild>
          <Link to="/erp/quotations">
            <FileText className="size-4 mr-1" />
            外销报价台账
          </Link>
        </Button>
        <Button size="sm" variant="outline" onClick={() => toast.info('导出价格表：后端接口待开发')}>
          <Download className="size-4 mr-1" />
          导出价格表
        </Button>
        <Button size="sm" variant="outline" onClick={() => toast.info('价格对比接口待开发')}>
          价格对比
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={importing}
          onClick={() => importInputRef.current?.click()}
        >
          <Upload className="size-4 mr-1" />
          {importing ? '导入中…' : '导入'}
        </Button>
        <Button size="sm" variant="outline" onClick={downloadTemplate}>
          导入模板
        </Button>
        <Button size="sm" onClick={() => setEditing({ ...EMPTY_PRODUCT })}>
          <Plus className="size-4 mr-1" />
          新建产品
        </Button>
        <input
          ref={importInputRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onImportFile(file);
          }}
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Package}
          title="暂无产品"
          description="点击右上角新建产品/服务"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                {/* 原型 productListPage 11 列；无主供应商/外销报价/包装/MOQ/有效期/库存/价格数字段 → 占位 */}
                <th className="px-3 py-2">产品</th>
                <th className="px-3 py-2">SKU</th>
                <th className="px-3 py-2">主供应商</th>
                <th className="px-3 py-2">采购价</th>
                <th className="px-3 py-2">外销报价</th>
                <th className="px-3 py-2">包装 / 尺寸</th>
                <th className="px-3 py-2">MOQ / 交期</th>
                <th className="px-3 py-2">价格有效期</th>
                <th className="px-3 py-2">可用库存</th>
                <th className="px-3 py-2">价格数</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((p) => {
                const canEdit = isAdmin || p.owner_user_id === userId;
                return (
                  <tr key={p.id} className="hover:bg-muted/30">
                    {/* 1 产品：规格/材质/单重/HS/归属收进副行，不裁信息 */}
                    <td className="px-3 py-2">
                      <span className="font-medium text-foreground">{p.name}</span>
                      <span className="mt-0.5 block max-w-[220px] truncate text-[11px] text-muted-foreground">
                        {productSpecText(p) || '—'}{p.net_weight_kg != null ? ` · 单重 ${p.net_weight_kg}kg` : ''}{p.hs_code ? ` · HS ${p.hs_code}` : ''}
                      </span>
                      <span className="mt-0.5 block"><PoolBadge pool={p.pool} /></span>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{p.sku}</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2">{fmtMoney(p.unit_price, p.currency)}</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1.5">
                        <PoolActions
                          pool={p.pool}
                          canRelease={canEdit}
                          onClaim={() => claim(p)}
                          onRelease={() => release(p)}
                        />
                        {canEdit && (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setEditing(p)}
                            >
                              <Pencil className="size-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setRemoving(p)}
                            >
                              <Trash2 className="size-4 text-destructive" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing?.id ? '编辑产品' : '新建产品'}</DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>SKU / 产品编码 *</Label>
                  <Input
                    value={editing.sku || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, sku: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>名称 *</Label>
                  <Input
                    value={editing.name || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, name: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>分类</Label>
                  <Input
                    value={editing.category || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, category: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>计量单位</Label>
                  <Input
                    value={editing.unit || '件'}
                    onChange={(e) =>
                      setEditing({ ...editing, unit: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>HS 编码</Label>
                  <Input
                    value={editing.hs_code || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, hs_code: e.target.value })
                    }
                  />
                </div>
              </div>
              <div>
                <Label>规格描述</Label>
                <Textarea
                  rows={2}
                  value={editing.spec || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, spec: e.target.value })
                  }
                />
              </div>
              <div className="rounded-md border border-border/60 p-3 space-y-3">
                <div className="text-xs text-muted-foreground">
                  行业规格（法兰 / 管件）— 报价与重量计算的数据源
                </div>
                <div className="flex gap-2">
                  <Input
                    className="flex-1"
                    placeholder={`粘贴规格自动识别，如：ASME B16.5 WN RF Class150 2" A105`}
                    value={specRaw}
                    onChange={(e) => setSpecRaw(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && parseSpecInto()}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={parsing}
                    onClick={parseSpecInto}
                  >
                    {parsing ? '识别中…' : '识别'}
                  </Button>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <Label>尺寸标准</Label>
                    <Input
                      placeholder="ASME B16.5"
                      value={editing.std || ''}
                      onChange={(e) =>
                        setEditing({ ...editing, std: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label>压力等级</Label>
                    <Input
                      placeholder="Class 150 / PN16"
                      value={editing.pressure_class || ''}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          pressure_class: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div>
                    <Label>口径</Label>
                    <Input
                      placeholder='DN80 / 3"'
                      value={editing.size_spec || ''}
                      onChange={(e) =>
                        setEditing({ ...editing, size_spec: e.target.value })
                      }
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <Label>壁厚系列</Label>
                    <Input
                      placeholder="Sch40 / Std"
                      value={editing.wall_sched || ''}
                      onChange={(e) =>
                        setEditing({ ...editing, wall_sched: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label>材质</Label>
                    <Input
                      placeholder="A105 / 316L"
                      value={editing.material || ''}
                      onChange={(e) =>
                        setEditing({ ...editing, material: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label>密封面</Label>
                    <Input
                      placeholder="RF / FF / RTJ"
                      value={editing.facing || ''}
                      onChange={(e) =>
                        setEditing({ ...editing, facing: e.target.value })
                      }
                    />
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-3">
                  <div>
                    <Label>单件净重kg</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={editing.net_weight_kg ?? ''}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          net_weight_kg:
                            e.target.value === ''
                              ? null
                              : Number(e.target.value),
                        })
                      }
                    />
                  </div>
                  <div>
                    <Label>单件毛重kg</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={editing.gross_weight_kg ?? ''}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          gross_weight_kg:
                            e.target.value === ''
                              ? null
                              : Number(e.target.value),
                        })
                      }
                    />
                  </div>
                  <div>
                    <Label>包装体积m³</Label>
                    <Input
                      type="number"
                      step="0.001"
                      value={editing.pack_volume_m3 ?? ''}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          pack_volume_m3:
                            e.target.value === ''
                              ? null
                              : Number(e.target.value),
                        })
                      }
                    />
                  </div>
                  <div>
                    <Label>包装方式</Label>
                    <Input
                      placeholder="免熏蒸木箱"
                      value={editing.packing || ''}
                      onChange={(e) =>
                        setEditing({ ...editing, packing: e.target.value })
                      }
                    />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>单价</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={editing.unit_price ?? 0}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        unit_price: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div>
                  <Label>币种</Label>
                  <Select
                    value={editing.currency || 'USD'}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cur) => (
                        <SelectItem key={cur} value={cur}>
                          {cur}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label>备注</Label>
                <Textarea
                  rows={2}
                  value={editing.notes || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除产品</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除「{removing?.name}」？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 明细行编辑器（订单 / 发票共用）
// ---------------------------------------------------------------------------

function LineEditor({
  lines,
  products,
  currency,
  onChange,
}: {
  lines: LineItem[];
  products: Product[];
  currency: string;
  onChange: (lines: LineItem[]) => void;
}) {
  const addLine = () => {
    onChange([...lines, { product_name: '', qty: 1, unit_price: 0 }]);
  };
  const updateLine = (idx: number, patch: Partial<LineItem>) => {
    const next = lines.slice();
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };
  const removeLine = (idx: number) => {
    onChange(lines.filter((_, i) => i !== idx));
  };
  const pickProduct = (idx: number, productId: string) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    updateLine(idx, {
      product_id: product.id,
      product_name: product.name,
      unit_price: product.unit_price,
    });
  };
  const total = lines.reduce(
    (sum, l) => sum + Number(l.qty || 0) * Number(l.unit_price || 0),
    0,
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>明细行</Label>
        <Button size="sm" variant="outline" onClick={addLine}>
          <Plus className="size-3.5 mr-1" />
          添加一行
        </Button>
      </div>
      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground py-2">
          暂无明细，点击"添加一行"
        </p>
      ) : (
        <div className="space-y-2">
          {lines.map((line, idx) => (
            <div
              key={idx}
              className="flex items-center gap-2 rounded-md border border-border p-2"
            >
              <Select
                value={line.product_id || ''}
                onValueChange={(v) => pickProduct(idx, v)}
              >
                <SelectTrigger className="w-40 shrink-0">
                  <SelectValue placeholder="选产品(可选)" />
                </SelectTrigger>
                <SelectContent>
                  {products.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                className="flex-1 min-w-0"
                placeholder="品名"
                value={line.product_name}
                onChange={(e) =>
                  updateLine(idx, { product_name: e.target.value })
                }
              />
              <Input
                className="w-20 shrink-0"
                type="number"
                placeholder="数量"
                value={line.qty}
                onChange={(e) =>
                  updateLine(idx, { qty: Number(e.target.value) })
                }
              />
              <Input
                className="w-24 shrink-0"
                type="number"
                step="0.01"
                placeholder="单价"
                value={line.unit_price}
                onChange={(e) =>
                  updateLine(idx, { unit_price: Number(e.target.value) })
                }
              />
              <div className="w-24 shrink-0 text-right text-sm text-muted-foreground">
                {fmtMoney(
                  Number(line.qty || 0) * Number(line.unit_price || 0),
                  currency,
                )}
              </div>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => removeLine(idx)}
              >
                <X className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="flex justify-end text-sm font-medium text-foreground">
        合计：{fmtMoney(total, currency)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 销售订单
// ---------------------------------------------------------------------------

const EMPTY_ORDER = () => ({
  partner_id: '',
  order_date: new Date().toISOString().slice(0, 10),
  currency: 'USD',
  // 🔴 订单页新建 = 确认订单（Odoo 里「草稿」等同报价单，会从订单页消失）。
  //    要草稿请去「报价单」页新建。
  status: '已确认',
  lines: [] as LineItem[],
});

function OrdersTab({
  partners,
  products,
  userId,
  isAdmin,
}: {
  partners: Partner[];
  products: Product[];
  userId: string;
  isAdmin: boolean;
}) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Partial<Order> | null>(null);
  const [removing, setRemoving] = useState<Order | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ orders: Order[] }>(
        `/api/erp/orders${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      );
      setOrders(res.orders);
    } catch (err) {
      toast.error(errMsg(err, '加载订单失败'));
    }
  }, [q]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => setEditing(EMPTY_ORDER());

  const openEdit = async (order: Order) => {
    try {
      const res = await api.get<{ order: Order }>(
        `/api/erp/orders/${order.id}`,
      );
      setEditing(res.order);
    } catch (err) {
      toast.error(errMsg(err, '加载订单详情失败'));
    }
  };

  const save = async () => {
    if (!editing?.partner_id) {
      toast.error('请选择客户或供应商');
      return;
    }
    if (!editing?.order_date) {
      toast.error('订单日期必填');
      return;
    }
    setSaving(true);
    try {
      // Odoo 里的 warnings = 「存了但这几项没存进去」，必须提示出来，不能只报成功
      const res = editing.id
        ? await api.put<{ warnings?: string[] }>(`/api/erp/orders/${editing.id}`, editing)
        : await api.post<{ warnings?: string[] }>('/api/erp/orders', editing);
      toastWriteResult(res, '已保存');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      const res = await api.delete<{ warnings?: string[] }>(`/api/erp/orders/${removing.id}`);
      toastWriteResult(res, '已删除');
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  const claim = async (o: Order) => {
    try {
      await api.post(`/api/erp/orders/${o.id}/claim`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '认领失败'));
    }
  };
  const release = async (o: Order) => {
    try {
      await api.post(`/api/erp/orders/${o.id}/release`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '操作失败'));
    }
  };

  /** 发货出库：按明细行生成出库流水，订单置为已发货 */
  const ship = async (o: Order) => {
    try {
      await api.post(`/api/erp/orders/${o.id}/ship`, {});
      toast.success('已出库，库存流水已生成');
      load();
    } catch (err) {
      toast.error(errMsg(err, '出库失败'));
    }
  };

  return (
    <div className="space-y-3 pt-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索订单号 / 客户"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" onClick={openCreate} disabled={partners.length === 0}>
          <Plus className="size-4 mr-1" />
          新建订单
        </Button>
      </div>
      {partners.length === 0 && (
        <p className="text-sm text-muted-foreground">
          请先在 CRM 里新建客户，再创建订单
        </p>
      )}

      {orders.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="暂无订单"
          description="点击右上角新建销售订单"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">订单号</th>
                <th className="px-3 py-2">客户</th>
                <th className="px-3 py-2">下单日期</th>
                <th className="px-3 py-2">Incoterm</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">金额</th>
                <th className="px-3 py-2">归属</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {orders.map((o) => {
                const canEdit = isAdmin || o.owner_user_id === userId;
                return (
                  <tr key={o.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2 font-mono text-xs">
                      {o.order_no}
                    </td>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {o.partner_name}
                    </td>
                    <td className="px-3 py-2">{o.order_date}</td>
                    <td className="px-3 py-2">{o.incoterm || '—'}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={ORDER_STATUS_BADGE[o.status] || ''}
                      >
                        {o.status}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">
                      {fmtMoney(o.total_amount, o.currency)}
                    </td>
                    <td className="px-3 py-2">
                      <PoolBadge pool={o.pool} />
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1.5">
                        <PoolActions
                          pool={o.pool}
                          canRelease={canEdit}
                          onClaim={() => claim(o)}
                          onRelease={() => release(o)}
                        />
                        {canEdit &&
                          !['已发货', '已完成', '已取消'].includes(
                            o.status,
                          ) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => ship(o)}
                            >
                              出库
                            </Button>
                          )}
                        {canEdit && (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => openEdit(o)}
                            >
                              <Pencil className="size-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setRemoving(o)}
                            >
                              <Trash2 className="size-4 text-destructive" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.id
                ? `编辑订单 ${editing.order_no ?? ''}`
                : '新建销售订单'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>客户 *</Label>
                  <Select
                    value={editing.partner_id || ''}
                    onValueChange={(v) =>
                      setEditing({ ...editing, partner_id: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择客户" />
                    </SelectTrigger>
                    <SelectContent>
                      {partners.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>订单日期 *</Label>
                  <Input
                    type="date"
                    value={editing.order_date || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, order_date: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>交货日期</Label>
                  <Input
                    type="date"
                    value={editing.delivery_date || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, delivery_date: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>Incoterm</Label>
                  <Select
                    value={editing.incoterm || ''}
                    onValueChange={(v) =>
                      setEditing({ ...editing, incoterm: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择条款" />
                    </SelectTrigger>
                    <SelectContent>
                      {INCOTERMS.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>币种</Label>
                  <Select
                    value={editing.currency || 'USD'}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cur) => (
                        <SelectItem key={cur} value={cur}>
                          {cur}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label>状态</Label>
                <Select
                  value={editing.status || '草稿'}
                  onValueChange={(v) => setEditing({ ...editing, status: v })}
                >
                  <SelectTrigger className="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ORDER_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <LineEditor
                lines={editing.lines || []}
                products={products}
                currency={editing.currency || 'USD'}
                onChange={(lines) => setEditing({ ...editing, lines })}
              />
              <div>
                <Label>备注</Label>
                <Textarea
                  rows={2}
                  value={editing.notes || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除订单</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除订单「{removing?.order_no}」？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 发票
// ---------------------------------------------------------------------------

const EMPTY_INVOICE = () => ({
  partner_id: '',
  invoice_date: new Date().toISOString().slice(0, 10),
  currency: 'USD',
  status: '未付款',
  lines: [] as LineItem[],
});

function InvoicesTab({
  partners,
  products,
  userId,
  isAdmin,
}: {
  partners: Partner[];
  products: Product[];
  userId: string;
  isAdmin: boolean;
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Partial<Invoice> | null>(null);
  const [removing, setRemoving] = useState<Invoice | null>(null);
  const [payTarget, setPayTarget] = useState<Invoice | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ invoices: Invoice[] }>(
        `/api/erp/invoices${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      );
      setInvoices(res.invoices);
    } catch (err) {
      toast.error(errMsg(err, '加载发票失败'));
    }
  }, [q]);

  useEffect(() => {
    load();
  }, [load]);

  // 订单列表用于"从订单生成发票"下拉选择（仅展示已确认及以后状态）
  useEffect(() => {
    api
      .get<{ orders: Order[] }>('/api/erp/orders')
      .then((res) => setOrders(res.orders))
      .catch(() => {});
  }, []);

  const openCreate = () => setEditing(EMPTY_INVOICE());

  const openEdit = async (invoice: Invoice) => {
    try {
      const res = await api.get<{ invoice: Invoice }>(
        `/api/erp/invoices/${invoice.id}`,
      );
      setEditing(res.invoice);
    } catch (err) {
      toast.error(errMsg(err, '加载发票详情失败'));
    }
  };

  const fillFromOrder = async (orderId: string) => {
    try {
      const res = await api.get<{ order: Order }>(`/api/erp/orders/${orderId}`);
      setEditing((prev) => ({
        ...prev,
        order_id: orderId,
        partner_id: res.order.partner_id,
        currency: res.order.currency,
        lines: res.order.lines || [],
      }));
    } catch (err) {
      toast.error(errMsg(err, '读取订单明细失败'));
    }
  };

  const save = async () => {
    if (!editing?.partner_id) {
      toast.error('请选择客户或供应商');
      return;
    }
    if (!editing?.invoice_date) {
      toast.error('开票日期必填');
      return;
    }
    setSaving(true);
    try {
      const res = editing.id
        ? await api.put<{ warnings?: string[] }>(`/api/erp/invoices/${editing.id}`, editing)
        : await api.post<{ warnings?: string[] }>('/api/erp/invoices', editing);
      toastWriteResult(res, '已保存');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      const res = await api.delete<{ warnings?: string[] }>(`/api/erp/invoices/${removing.id}`);
      toastWriteResult(res, '已删除');
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  const claim = async (inv: Invoice) => {
    try {
      await api.post(`/api/erp/invoices/${inv.id}/claim`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '认领失败'));
    }
  };
  const release = async (inv: Invoice) => {
    try {
      await api.post(`/api/erp/invoices/${inv.id}/release`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '操作失败'));
    }
  };

  const recordPayment = async () => {
    if (!payTarget) return;
    const amount = Number(payAmount);
    if (!(amount > 0)) {
      toast.error('请输入有效的收款金额');
      return;
    }
    try {
      // 收款走 Odoo 的核销向导；warnings 里会有「部分收款，剩余应收 X」这类提示
      const res = await api.post<{ warnings?: string[] }>(
        `/api/erp/invoices/${payTarget.id}/payment`,
        { amount },
      );
      toastWriteResult(res, '已记录收款');
      setPayTarget(null);
      setPayAmount('');
      load();
    } catch (err) {
      toast.error(errMsg(err, '记录收款失败'));
    }
  };

  return (
    <div className="space-y-3 pt-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索发票号 / 客户"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" onClick={openCreate} disabled={partners.length === 0}>
          <Plus className="size-4 mr-1" />
          新建发票
        </Button>
      </div>

      {invoices.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title="暂无发票"
          description="点击右上角新建发票，或从订单生成"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">发票号</th>
                <th className="px-3 py-2">客户</th>
                <th className="px-3 py-2">开票日期</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">金额 / 已收</th>
                <th className="px-3 py-2">归属</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {invoices.map((inv) => {
                const canEdit = isAdmin || inv.owner_user_id === userId;
                return (
                  <tr key={inv.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2 font-mono text-xs">
                      {inv.invoice_no}
                    </td>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {inv.partner_name}
                    </td>
                    <td className="px-3 py-2">{inv.invoice_date}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={INVOICE_STATUS_BADGE[inv.status] || ''}
                      >
                        {inv.status}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">
                      {fmtMoney(inv.total_amount, inv.currency)}
                      <span className="text-muted-foreground">
                        {' '}
                        / 已收 {fmtMoney(inv.paid_amount, inv.currency)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <PoolBadge pool={inv.pool} />
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1.5">
                        <PoolActions
                          pool={inv.pool}
                          canRelease={canEdit}
                          onClaim={() => claim(inv)}
                          onRelease={() => release(inv)}
                        />
                        {canEdit &&
                          inv.status !== '已付清' &&
                          inv.status !== '已作废' && (
                            <Button
                              size="icon"
                              variant="ghost"
                              title="记录收款"
                              onClick={() => setPayTarget(inv)}
                            >
                              <HandCoins className="size-4" />
                            </Button>
                          )}
                        {canEdit && (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => openEdit(inv)}
                            >
                              <Pencil className="size-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setRemoving(inv)}
                            >
                              <Trash2 className="size-4 text-destructive" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.id
                ? `编辑发票 ${editing.invoice_no ?? ''}`
                : '新建发票'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              {!editing.id && orders.length > 0 && (
                <div>
                  <Label>从销售订单生成（可选）</Label>
                  <Select
                    value={editing.order_id || ''}
                    onValueChange={fillFromOrder}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择订单自动带出客户与明细" />
                    </SelectTrigger>
                    <SelectContent>
                      {orders.map((o) => (
                        <SelectItem key={o.id} value={o.id}>
                          {o.order_no} · {o.partner_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>客户 *</Label>
                  <Select
                    value={editing.partner_id || ''}
                    onValueChange={(v) =>
                      setEditing({ ...editing, partner_id: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择客户" />
                    </SelectTrigger>
                    <SelectContent>
                      {partners.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>开票日期 *</Label>
                  <Input
                    type="date"
                    value={editing.invoice_date || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, invoice_date: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>到期日</Label>
                  <Input
                    type="date"
                    value={editing.due_date || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, due_date: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>币种</Label>
                  <Select
                    value={editing.currency || 'USD'}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cur) => (
                        <SelectItem key={cur} value={cur}>
                          {cur}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>状态</Label>
                  <Select
                    value={editing.status || '未付款'}
                    onValueChange={(v) => setEditing({ ...editing, status: v })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {INVOICE_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <LineEditor
                lines={editing.lines || []}
                products={products}
                currency={editing.currency || 'USD'}
                onChange={(lines) => setEditing({ ...editing, lines })}
              />
              <div>
                <Label>备注</Label>
                <Textarea
                  rows={2}
                  value={editing.notes || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!payTarget}
        onOpenChange={(open) => !open && setPayTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>记录收款 — {payTarget?.invoice_no}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              应收{' '}
              {fmtMoney(payTarget?.total_amount, payTarget?.currency || 'USD')}
              ，已收{' '}
              {fmtMoney(payTarget?.paid_amount, payTarget?.currency || 'USD')}
            </p>
            <Label>本次收款金额</Label>
            <Input
              type="number"
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayTarget(null)}>
              取消
            </Button>
            <Button onClick={recordPayment}>确认收款</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除发票</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除发票「{removing?.invoice_no}」？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 经营总览
// ---------------------------------------------------------------------------

function KpiCard({
  label,
  hint,
  hintTone = 'muted',
  children,
  onClick,
}: {
  label: string;
  hint?: ReactNode;
  hintTone?: 'muted' | 'red' | 'green';
  children: ReactNode;
  /** 原型 `kpi()` 的 navPath：整张卡可点，右侧出现箭头提示 */
  onClick?: () => void;
}) {
  const hintCls =
    hintTone === 'red'
      ? 'text-rose-600'
      : hintTone === 'green'
        ? 'text-emerald-600'
        : 'text-muted-foreground';
  const body = (
    <>
      <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        {label}
        {onClick && <ChevronRight className="size-3 opacity-60" />}
      </p>
      <div className="mt-2 space-y-0.5">{children}</div>
      {hint != null && <p className={`mt-2 text-xs ${hintCls}`}>{hint}</p>}
    </>
  );
  if (!onClick) {
    return <div className="rounded-lg border border-border p-4">{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-lg border border-border p-4 text-left transition-colors hover:border-primary/40 hover:bg-muted/40"
    >
      {body}
    </button>
  );
}

function AmountLines({ amounts }: { amounts: CurrencyAmount[] }) {
  if (!amounts.length)
    return <p className="text-xl font-semibold text-muted-foreground">—</p>;
  return (
    <>
      {amounts.map((a) => (
        <p
          key={a.currency}
          className="text-xl font-semibold tabular-nums tracking-tight text-foreground"
        >
          {a.amount.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}
          <span className="ml-1 text-xs font-medium text-muted-foreground">
            {a.currency}
          </span>
        </p>
      ))}
    </>
  );
}

function Panel({
  title,
  extra,
  className = '',
  children,
}: {
  title: string;
  extra?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`rounded-lg border border-border p-4 ${className}`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {extra}
      </div>
      {children}
    </div>
  );
}

/* ────────────────────────────────────────────
 * 总览图形（手写 SVG —— 项目未引入 ECharts/Recharts，
 * 沿用既有「零依赖图表」做法，包体积不变）
 * ──────────────────────────────────────────── */

/** 订单状态配色（SVG 用十六进制，与徽标色系一致） */
const ORDER_STATUS_COLOR: Record<string, string> = {
  草稿: '#94a3b8',
  已确认: '#38bdf8',
  生产中: '#fbbf24',
  已发货: '#a78bfa',
  已完成: '#34d399',
  已取消: '#fda4af',
};

/** 币种配色：同一币种在整页图形中保持同色 */
const CURRENCY_COLOR: Record<string, string> = {
  USD: '#4a6080',
  EUR: '#7489a8',
  CNY: '#c98a3a',
  GBP: '#7e6f9a',
  JPY: '#6f8f6a',
  HKD: '#a8714d',
};

const currencyColor = (currency: string) =>
  CURRENCY_COLOR[currency] || '#94a3b8';

/** 金额紧凑写法：1234567 → 123.5万（坐标轴刻度用） */
function fmtCompact(n: number) {
  const abs = Math.abs(n);
  if (abs >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (abs >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

const AXIS_TEXT = '#71717a';
const GRID_LINE = '#e4e4e7';

/** 近 12 个月销售额折线（单币种，避免多币种同轴压缩失真） */
function SalesTrendChart({
  labels,
  values,
  currency,
}: {
  labels: string[];
  values: number[];
  currency: string;
}) {
  const W = 640;
  const H = 210;
  const PAD = { l: 54, r: 14, t: 14, b: 26 };
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const maxV = Math.max(1, ...values);
  const stepX = values.length > 1 ? innerW / (values.length - 1) : 0;
  const x = (i: number) => PAD.l + i * stepX;
  const y = (v: number) => PAD.t + innerH - (v / maxV) * innerH;
  const line = values
    .map(
      (v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`,
    )
    .join(' ');
  const area = `${line} L${x(values.length - 1).toFixed(1)},${(
    PAD.t + innerH
  ).toFixed(1)} L${x(0).toFixed(1)},${(PAD.t + innerH).toFixed(1)} Z`;
  const color = currencyColor(currency);
  const gradientId = `erpTrendFill-${currency}`;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full"
      role="img"
      aria-label={`近 12 个月 ${currency} 销售额趋势`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.26" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const gy = PAD.t + innerH * (1 - t);
        return (
          <g key={t}>
            <line
              x1={PAD.l}
              x2={W - PAD.r}
              y1={gy}
              y2={gy}
              stroke={GRID_LINE}
              strokeWidth="1"
              strokeDasharray={t === 0 ? undefined : '3 4'}
            />
            <text
              x={PAD.l - 8}
              y={gy + 4}
              textAnchor="end"
              fontSize="11"
              fill={AXIS_TEXT}
            >
              {fmtCompact(maxV * t)}
            </text>
          </g>
        );
      })}
      <path d={area} fill={`url(#${gradientId})`} />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {values.map((v, i) => (
        <g key={labels[i]}>
          <circle
            cx={x(i)}
            cy={y(v)}
            r="3"
            fill="#fff"
            stroke={color}
            strokeWidth="2"
          >
            <title>{`${labels[i]}：${fmtMoney(v, currency)}`}</title>
          </circle>
        </g>
      ))}
      {labels.map((l, i) =>
        i % 2 === 0 || i === labels.length - 1 ? (
          <text
            key={l}
            x={x(i)}
            y={H - 8}
            textAnchor="middle"
            fontSize="11"
            fill={AXIS_TEXT}
          >
            {`${Number(l.slice(5))}月`}
          </text>
        ) : null,
      )}
    </svg>
  );
}

/** 订单状态占比环形图 */
function StatusDonut({
  slices,
  total,
  unit,
}: {
  slices: { label: string; value: number; color: string }[];
  total: number;
  unit: string;
}) {
  const R = 54;
  const SW = 18;
  const C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <svg
      viewBox="0 0 140 140"
      className="h-36 w-36 shrink-0"
      role="img"
      aria-label="订单状态占比"
    >
      <g transform="rotate(-90 70 70)">
        <circle
          cx="70"
          cy="70"
          r={R}
          fill="none"
          stroke="#f1f1f2"
          strokeWidth={SW}
        />
        {slices.map((s) => {
          const frac = total > 0 ? s.value / total : 0;
          const seg = (
            <circle
              key={s.label}
              cx="70"
              cy="70"
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth={SW}
              strokeDasharray={`${(frac * C).toFixed(2)} ${(C - frac * C).toFixed(2)}`}
              strokeDashoffset={(-acc * C).toFixed(2)}
            >
              <title>{`${s.label}：${s.value} ${unit}`}</title>
            </circle>
          );
          acc += frac;
          return seg;
        })}
      </g>
      <text
        x="70"
        y="68"
        textAnchor="middle"
        fontSize="22"
        fontWeight="600"
        fill="#18181b"
      >
        {total}
      </text>
      <text x="70" y="86" textAnchor="middle" fontSize="11" fill={AXIS_TEXT}>
        {unit}
      </text>
    </svg>
  );
}

const AGING_BUCKETS = [
  { label: '未到期', color: '#cbd5e1' },
  { label: '逾期 1-30 天', color: '#fcd34d' },
  { label: '逾期 31-60 天', color: '#fb923c' },
  { label: '逾期 61-90 天', color: '#f87171' },
  { label: '逾期 90 天以上', color: '#dc2626' },
];

/** 应收账龄分档：每币种一条堆叠条 + 分档金额 */
function AgingBars({
  rows,
}: {
  rows: { currency: string; buckets: number[] }[];
}) {
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">没有未结清发票</p>;
  return (
    <div className="space-y-4">
      {rows.map((row) => {
        const sum = row.buckets.reduce((s, v) => s + v, 0);
        return (
          <div key={row.currency} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">
                {row.currency}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {fmtMoney(sum, row.currency)}
              </span>
            </div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
              {row.buckets.map((v, i) =>
                v > 0 ? (
                  <div
                    key={AGING_BUCKETS[i].label}
                    className="h-full"
                    style={{
                      width: `${sum > 0 ? (v / sum) * 100 : 0}%`,
                      backgroundColor: AGING_BUCKETS[i].color,
                    }}
                    title={`${AGING_BUCKETS[i].label}：${fmtMoney(v, row.currency)}`}
                  />
                ) : null,
              )}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
              {row.buckets.map((v, i) =>
                v > 0 ? (
                  <span key={AGING_BUCKETS[i].label} className="tabular-nums">
                    <span
                      className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle"
                      style={{ backgroundColor: AGING_BUCKETS[i].color }}
                    />
                    {AGING_BUCKETS[i].label} {fmtCompact(v)}
                  </span>
                ) : null,
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 应收 / 应付对比条（同币种成对，长度按两者最大值归一） */
function CompareBars({
  rows,
}: {
  rows: { currency: string; receivable: number; payable: number }[];
}) {
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">暂无应收应付数据</p>;
  const max = Math.max(1, ...rows.flatMap((r) => [r.receivable, r.payable]));
  return (
    <div className="space-y-3.5">
      {rows.map((r) => (
        <div key={r.currency} className="space-y-1.5">
          <div className="text-xs font-medium text-foreground">
            {r.currency}
          </div>
          {(
            [
              { label: '应收', value: r.receivable, color: '#4a6080' },
              { label: '应付', value: r.payable, color: '#c98a3a' },
            ] as const
          ).map((bar) => (
            <div key={bar.label} className="flex items-center gap-2">
              <span className="w-8 shrink-0 text-[11px] text-muted-foreground">
                {bar.label}
              </span>
              <div className="h-2.5 min-w-0 flex-1 rounded-full bg-muted">
                <div
                  className="h-2.5 rounded-full"
                  style={{
                    width: `${(bar.value / max) * 100}%`,
                    backgroundColor: bar.color,
                  }}
                />
              </div>
              <span className="w-24 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                {fmtCompact(bar.value)}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function DashboardTab() {
  const { uiStyle } = useUiStyle();
  const navigate = useNavigate();
  const [statsError, setStatsError] = useState('');
  const [stats, setStats] = useState<ErpStats | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [moves, setMoves] = useState<StockMove[]>([]);
  const [stock, setStock] = useState<StockLevel[]>([]);
  const [trendCurrency, setTrendCurrency] = useState('');

  useEffect(() => {
    api
      .get<ErpStats>('/api/erp/stats')
      .then(setStats)
      .catch((err) => {
        const message = errMsg(err, '加载经营总览失败');
        setStatsError(message);
        toast.error(message);
      });
    // 以下为总览下方的图形与明细板块，加载失败静默处理，不打扰主指标展示
    api
      .get<{ orders: Order[] }>('/api/erp/orders')
      .then((r) => setOrders(r.orders))
      .catch(() => {});
    api
      .get<{ invoices: Invoice[] }>('/api/erp/invoices')
      .then((r) => setInvoices(r.invoices))
      .catch(() => {});
    api
      .get<{ payments: Payment[] }>('/api/erp/payments')
      .then((r) => setPayments(r.payments))
      .catch(() => {});
    api
      .get<{ moves: StockMove[] }>('/api/erp/stock/moves')
      .then((r) => setMoves(r.moves))
      .catch(() => {});
    api
      .get<{ stock: StockLevel[] }>('/api/erp/stock')
      .then((r) => setStock(r.stock))
      .catch(() => {});
  }, []);

  if (!stats)
    return uiStyle === 'neo' ? (
      <p className="nb-empty" role={statsError ? 'alert' : 'status'}>
        {statsError || '正在加载 ERP 业务概况…'}
      </p>
    ) : null;

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const monthLabel = `${now.getMonth() + 1} 月销售订单合计（不含已取消）`;

  // ── 趋势：近 12 个月销售额。逐币种独立成线，不做跨币种求和
  const monthKeys: string[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthKeys.push(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    );
  }
  const validOrders = orders.filter((o) => o.status !== '已取消');
  const trendTotals = new Map<string, number>();
  for (const o of validOrders) {
    if (!monthKeys.includes(o.order_date.slice(0, 7))) continue;
    trendTotals.set(
      o.currency,
      (trendTotals.get(o.currency) || 0) + o.total_amount,
    );
  }
  const trendCurrencies = [...trendTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([currency]) => currency);
  const activeTrendCurrency =
    trendCurrency && trendTotals.has(trendCurrency)
      ? trendCurrency
      : trendCurrencies[0] || '';
  const trendValues = monthKeys.map((key) =>
    validOrders
      .filter(
        (o) =>
          o.currency === activeTrendCurrency &&
          o.order_date.slice(0, 7) === key,
      )
      .reduce((s, o) => s + o.total_amount, 0),
  );

  // ── 占比：订单状态
  const orderTotal = stats.orders_by_status.reduce((s, o) => s + o.count, 0);
  const statusSlices = stats.orders_by_status.map((s) => ({
    label: s.status,
    value: s.count,
    color: ORDER_STATUS_COLOR[s.status] || '#cbd5e1',
  }));

  // ── 账龄：未结清发票按逾期天数分档（未到期 / 1-30 / 31-60 / 61-90 / 90+）
  const unpaidInvoices = invoices.filter(
    (i) => i.status === '未付款' || i.status === '部分付款',
  );
  const agingMap = new Map<string, number[]>();
  for (const inv of unpaidInvoices) {
    const remaining = inv.total_amount - inv.paid_amount;
    if (remaining <= 0) continue;
    const days = inv.due_date
      ? Math.floor((Date.parse(today) - Date.parse(inv.due_date)) / 86400000)
      : 0;
    const idx =
      days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
    const buckets = agingMap.get(inv.currency) || [0, 0, 0, 0, 0];
    buckets[idx] += remaining;
    agingMap.set(inv.currency, buckets);
  }
  const agingRows = [...agingMap.entries()]
    .map(([currency, buckets]) => ({
      currency,
      buckets,
      sum: buckets.reduce((s, v) => s + v, 0),
    }))
    .sort((a, b) => b.sum - a.sum)
    .map(({ currency, buckets }) => ({ currency, buckets }));

  // ── 对比：应收 / 应付
  const compareRows = [
    ...new Set([...stats.receivable, ...stats.payable].map((r) => r.currency)),
  ]
    .map((currency) => ({
      currency,
      receivable:
        stats.receivable.find((r) => r.currency === currency)?.amount ?? 0,
      payable: stats.payable.find((r) => r.currency === currency)?.amount ?? 0,
    }))
    .sort((a, b) => b.receivable + b.payable - (a.receivable + a.payable));

  const maxByCurrency: Record<string, number> = {};
  for (const c of stats.top_customers)
    maxByCurrency[c.currency] = Math.max(
      maxByCurrency[c.currency] || 0,
      c.amount,
    );
  const openInvoices = [...unpaidInvoices]
    .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''))
    .slice(0, 6);
  const lowStock = stock.filter((s) => s.stock_qty <= 0);

  return (
    <div data-erp-overview className="space-y-4 pt-3">
      {/* KPI 行 */}
      <div data-erp-metrics className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <KpiCard label="本月销售额" hint={monthLabel}>
          <AmountLines amounts={stats.sales_month} />
        </KpiCard>
        <KpiCard
          label="应收余额"
          onClick={() => navigate('/erp/invoices')}
          hint={
            stats.overdue_invoices > 0
              ? `⚠ 逾期发票 ${stats.overdue_invoices} 张，请尽快跟进`
              : '无逾期发票'
          }
          hintTone={stats.overdue_invoices > 0 ? 'red' : 'green'}
        >
          <AmountLines amounts={stats.receivable} />
        </KpiCard>
        <KpiCard
          label="应付余额"
          onClick={() => navigate('/erp/payments')}
          hint="供应商未结货款"
        >
          <AmountLines amounts={stats.payable} />
        </KpiCard>
        <KpiCard
          label="库存"
          hint={
            lowStock.length > 0
              ? `⚠ ${lowStock.length} 个 SKU 库存为 0，需补货`
              : `本月 ${stats.stock.move_count_month} 笔出入库`
          }
          hintTone={lowStock.length > 0 ? 'red' : 'muted'}
        >
          <p className="text-xl font-semibold tabular-nums tracking-tight text-foreground">
            {stats.stock.product_count}
            <span className="ml-1 text-xs font-medium text-muted-foreground">
              个 SKU 有流水
            </span>
          </p>
        </KpiCard>
      </div>

      {/* 趋势 + 订单状态占比 */}
      <div data-erp-analysis className="grid gap-3 xl:grid-cols-3">
        <Panel
          title="近 12 个月销售额"
          className="xl:col-span-2"
          extra={
            trendCurrencies.length > 1 ? (
              <div className="flex flex-wrap items-center justify-end gap-1">
                {trendCurrencies.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setTrendCurrency(c)}
                    aria-pressed={c === activeTrendCurrency}
                    className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                      c === activeTrendCurrency
                        ? 'border-transparent font-medium text-white'
                        : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                    style={
                      c === activeTrendCurrency
                        ? { backgroundColor: currencyColor(c) }
                        : undefined
                    }
                  >
                    {c}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">不含已取消</span>
            )
          }
        >
          {trendCurrencies.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              近 12 个月暂无销售订单
            </p>
          ) : (
            <SalesTrendChart
              labels={monthKeys}
              values={trendValues}
              currency={activeTrendCurrency}
            />
          )}
        </Panel>
        <Panel
          title="订单状态占比"
          extra={
            <span className="text-xs text-muted-foreground">
              共 {orderTotal} 单
            </span>
          }
        >
          {statusSlices.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无订单</p>
          ) : (
            <div className="flex items-center gap-4">
              <StatusDonut slices={statusSlices} total={orderTotal} unit="单" />
              <ul className="min-w-0 flex-1 space-y-1.5">
                {statusSlices.map((s) => (
                  <li
                    key={s.label}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                      <span
                        className="inline-block size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: s.color }}
                      />
                      <span className="truncate">{s.label}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-foreground">
                      {s.value} 单
                      <span className="ml-1 text-muted-foreground">
                        {orderTotal
                          ? Math.round((s.value / orderTotal) * 100)
                          : 0}
                        %
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>

      {/* 账龄 / 应收应付对比 / Top 客户 */}
      <div className="grid gap-3 xl:grid-cols-3">
        <Panel
          title="应收账龄"
          extra={
            <span className="text-xs text-muted-foreground">未结清发票</span>
          }
        >
          <AgingBars rows={agingRows} />
        </Panel>
        <Panel
          title="应收 / 应付"
          extra={<span className="text-xs text-muted-foreground">按币种</span>}
        >
          <CompareBars rows={compareRows} />
        </Panel>
        <Panel
          title="本年 Top 客户"
          extra={
            <span className="text-xs text-muted-foreground">不含已取消</span>
          }
        >
          {stats.top_customers.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无销售数据</p>
          ) : (
            <ul className="space-y-2.5">
              {stats.top_customers.map((c) => {
                const pct = Math.max(
                  4,
                  Math.round(
                    (c.amount / (maxByCurrency[c.currency] || c.amount)) * 100,
                  ),
                );
                return (
                  <li
                    key={`${c.partner_id}-${c.currency}`}
                    className="space-y-1"
                  >
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="truncate font-medium text-foreground">
                        {c.partner_name}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {fmtMoney(c.amount, c.currency)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-muted">
                      <div
                        className="h-1.5 rounded-full"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: currencyColor(c.currency),
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      {/* 待收发票 + 最近收付款 */}
      <div data-erp-cashflow className="grid gap-3 xl:grid-cols-2">
        <Panel
          title="待收发票"
          extra={
            <span className="text-xs text-muted-foreground">按到期日排序</span>
          }
        >
          {openInvoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">没有未结清发票</p>
          ) : (
            <ul className="divide-y divide-border">
              {openInvoices.map((i) => {
                const remaining = i.total_amount - i.paid_amount;
                const overdue = !!i.due_date && i.due_date < today;
                const overdueDays =
                  overdue && i.due_date
                    ? Math.floor(
                        (Date.parse(today) - Date.parse(i.due_date)) / 86400000,
                      )
                    : 0;
                return (
                  <li
                    key={i.id}
                    className="flex items-center justify-between gap-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {i.invoice_no}
                        <span className="ml-2 font-normal text-muted-foreground">
                          {i.partner_name}
                        </span>
                      </p>
                      <p
                        className={`text-xs ${overdue ? 'text-rose-600' : 'text-muted-foreground'}`}
                      >
                        {overdue
                          ? `已逾期 ${overdueDays} 天（${i.due_date} 到期）`
                          : `${i.due_date} 到期`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge
                        variant="outline"
                        className={INVOICE_STATUS_BADGE[i.status] || ''}
                      >
                        {i.status}
                      </Badge>
                      <span className="text-sm font-semibold tabular-nums text-foreground">
                        {fmtMoney(remaining, i.currency)}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        <Panel
          title="最近收付款"
          extra={
            <span className="text-xs text-muted-foreground">最新 6 笔</span>
          }
        >
          {payments.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无收付款记录</p>
          ) : (
            <ul className="divide-y divide-border">
              {payments.slice(0, 6).map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between gap-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge
                      variant="outline"
                      className={
                        p.direction === '收款'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-700'
                      }
                    >
                      {p.direction}
                    </Badge>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {p.partner_name || '—'}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[p.invoice_no, p.purchase_no, p.method]
                          .filter(Boolean)
                          .join(' · ') || p.ref_no}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p
                      className={`text-sm font-semibold tabular-nums ${
                        p.direction === '收款'
                          ? 'text-emerald-600'
                          : 'text-amber-600'
                      }`}
                    >
                      {p.direction === '收款' ? '+' : '−'}
                      {fmtMoney(p.amount, p.currency)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {p.pay_date}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* 库存余额 + 最近出入库 */}
      <div className="grid gap-3 xl:grid-cols-3">
        <Panel
          title="库存余额"
          extra={
            <span className="text-xs text-muted-foreground">
              {stock.length} 个 SKU
            </span>
          }
        >
          {stock.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无库存数据</p>
          ) : (
            <ul className="space-y-2">
              {[...stock]
                .sort((a, b) => a.stock_qty - b.stock_qty)
                .slice(0, 8)
                .map((s) => (
                  <li
                    key={s.product_id}
                    className="flex items-center justify-between gap-2 text-sm"
                  >
                    <span className="min-w-0 truncate text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {s.sku}
                      </span>{' '}
                      · {s.product_name}
                    </span>
                    <span
                      className={`shrink-0 tabular-nums ${
                        s.stock_qty <= 0
                          ? 'font-semibold text-rose-600'
                          : 'text-foreground'
                      }`}
                    >
                      {s.stock_qty} {s.unit}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </Panel>
        <Panel
          title="最近出入库"
          className="xl:col-span-2"
          extra={
            <span className="text-xs text-muted-foreground">最新 7 笔</span>
          }
        >
          {moves.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无出入库流水</p>
          ) : (
            <ul className="divide-y divide-border">
              {moves.slice(0, 7).map((m) => (
                <li
                  key={m.id}
                  className="flex items-center justify-between gap-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge
                      variant="outline"
                      className={MOVE_TYPE_BADGE[m.move_type] || ''}
                    >
                      {m.move_type}
                    </Badge>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {m.sku} · {m.product_name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[MOVE_REF_LABEL[m.ref_type], m.ref_no, m.note]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p
                      className={`text-sm font-semibold tabular-nums ${
                        m.move_type === '出库'
                          ? 'text-amber-600'
                          : m.move_type === '入库'
                            ? 'text-emerald-600'
                            : 'text-sky-600'
                      }`}
                    >
                      {m.move_type === '出库' ? '−' : '+'}
                      {m.qty}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {m.move_date}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 采购订单
// ---------------------------------------------------------------------------

const EMPTY_PO = () => ({
  partner_id: '',
  order_date: new Date().toISOString().slice(0, 10),
  currency: 'USD',
  status: '草稿',
  lines: [] as LineItem[],
});

type PurchasesView = 'orders' | 'plan' | 'receipts';

/** 采购管理三视图（原型 `purchaseListPage` 的 viewTabs 逐项对应） */
const PURCHASES_VIEWS: { key: PurchasesView; label: string; to: string }[] = [
  { key: 'orders', label: '采购订单', to: '/erp/purchases' },
  { key: 'plan', label: '采购计划', to: '/erp/purchases/plan' },
  { key: 'receipts', label: '到货入库', to: '/erp/purchases/receipts' },
];

/**
 * 【docs/143】页内视图条。原型没有垂直导航，需要多个视图的页面统一用这套横向按钮，
 * 与「采购管理」三视图同款；每个视图都有独立 URL，切换走整页导航。
 */
function ErpViewTabs({
  items,
  value,
}: {
  items: { key: string; label: string; to: string }[];
  value: string;
}) {
  const navigate = useNavigate();
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-border">
      {items.map((v) => (
        <button
          key={v.key}
          type="button"
          onClick={() => navigate(v.to)}
          aria-current={value === v.key ? 'page' : undefined}
          className={`px-3 py-1.5 text-xs font-medium transition-colors ${
            value === v.key
              ? 'bg-primary text-primary-foreground'
              : 'bg-background text-muted-foreground hover:text-foreground'
          }`}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

/** 产品与价格：原型 productsPage 的 viewTabs（产品 / 供应商价格） */
const PRODUCT_VIEWS = [
  { key: 'products', label: '产品', to: '/erp/products' },
  { key: 'prices', label: '供应商价格', to: '/erp/products/prices' },
];

/** 库存：库存台账 / 入库单（入库单是库存变动的来源单据，同属仓储） */
const STOCK_VIEWS = [
  { key: 'stock', label: '库存台账', to: '/erp/stock' },
  { key: 'pickings', label: '入库单', to: '/erp/stock/pickings' },
];

/**
 * 后端采购单状态 → 原型语义。**改后端之前先看这段**（docs/142 §2）。
 *
 * 后端 `poStatusOf()`（src/services/erp-odoo-purchase.ts）只产出 5 种：
 *   草稿   ← Odoo draft / sent / to approve（原型叫「待审批」）
 *   已确认 ← 已下单但一行没到（原型叫「待到货」）
 *   已入库 ← **部分到货**（`any && !all`）。名字和语义不一致，展示时按「部分到货」
 *   已完成 ← 全部到货
 *   已取消 ← Odoo cancel
 * 原型有 6 种（待审批 / 已确认 / 部分到货 / 已入库 / 已完成 / 已取消），我们没有
 * 独立的「已入库」态 —— 全到即已完成。不要再造一个假状态来对齐。
 */
const PO_STATUS_LABEL: Record<string, string> = {
  草稿: '待审批',
  已确认: '待到货',
  已入库: '部分到货',
  已完成: '已完成',
  已取消: '已取消',
};

/**
 * 采购订单列表状态标签（原型 purchaseListPage 6 档，docs/145 §2.0 #4）。
 * 用后端真实 status 作 key、展示名走 PO_STATUS_LABEL —— 不造「已入库」假态：
 * 我们的模型里全到即「已完成」，部分到货即「已入库」，这是 docs/142 §7.1 的既定口径。
 */
const PO_FILTERS: { key: string; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: '草稿', label: '待审批' },
  { key: '已确认', label: '待到货' },
  { key: '已入库', label: '部分到货' },
  { key: '已完成', label: '已完成' },
  { key: '已取消', label: '已取消' },
];

/** 采购单到货进度百分比；无明细行时返回 null（展示 `—`，不画 0） */
function poReceivePct(po: PurchaseOrder): number | null {
  const lines = po.lines ?? [];
  if (!lines.length) return null;
  const qty = lines.reduce((s, l) => s + Number(l.qty || 0), 0);
  if (qty <= 0) return null;
  const received = lines.reduce((s, l) => s + Number(l.received_qty || 0), 0);
  return Math.round((received / qty) * 100);
}

/** 距今天数（正=未来，负=已过期，无法解析=NaN） */
function daysFromToday(date?: string): number {
  if (!date) return NaN;
  const t = Date.parse(`${String(date).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(t)) return NaN;
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((t - base) / 86400000);
}

/** 去掉 Odoo 把空 note 写成字符串 "false" 的情况 */
function cleanNote(note?: string): string {
  const s = String(note ?? '').trim();
  return !s || s === 'false' || s === 'False' ? '' : s;
}

/** `[ELPF-DN600] 椭圆法兰 DN600 厚34` → { spec: 'ELPF-DN600', name: '椭圆法兰 DN600 厚34' } */
function splitProductName(raw?: string): { product: string; spec: string } {
  const name = String(raw || '').trim() || '—';
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(name);
  return m ? { product: m[2] || name, spec: m[1] } : { product: name, spec: '—' };
}

type PlanBucket = 'pending' | 'in_transit' | 'partial' | 'ready';

interface PlanRow {
  key: string;
  poId: string;
  poNo: string;
  supplier: string;
  note: string;
  product: string;
  spec: string;
  qty: number;
  received: number;
  unit: string;
  needBy: string;
  poStatus: string;
  bucket: PlanBucket;
}

/**
 * 采购计划行 = 采购单的未齐套行。
 *
 * ⚠️ 原型 `procurementPlanRows()` 有**三类来源**：
 *   ① 订单执行采购（采购单 qty - received）   ✅ 有
 *   ② 生产工单 BOM 缺料                        ❌ 需 Odoo MRP 明细
 *   ③ 安全库存补货（available < safety）       ❌ 需产品 safety_stock / lead_days
 * 这里只做 ①。②③ 的 KPI 与提示按「未接入」显式标注，不编数（docs/142 §3.4）。
 */
function planRowsOf(pos: PurchaseOrder[]): PlanRow[] {
  const out: PlanRow[] = [];
  for (const po of pos) {
    if (po.status === '已取消') continue;
    const lines = po.lines ?? [];
    lines.forEach((l, i) => {
      const qty = Number(l.qty || 0);
      const received = Number(l.received_qty || 0);
      const bucket: PlanBucket =
        po.status === '草稿'
          ? 'pending'
          : qty > 0 && received >= qty
            ? 'ready'
            : received > 0
              ? 'partial'
              : 'in_transit';
      const { product, spec } = splitProductName(l.product_name);
      out.push({
        key: `${po.id}-${l.id ?? i}`,
        poId: po.id,
        poNo: po.order_no,
        supplier: po.partner_name || '—',
        note: cleanNote(po.notes),
        product,
        spec,
        qty,
        received,
        unit: l.unit || '件',
        needBy: po.expected_date || '',
        poStatus: po.status,
        bucket,
      });
    });
  }
  return out;
}

const PLAN_BUCKET_LABEL: Record<PlanBucket, string> = {
  pending: '待下单',
  in_transit: '在途',
  partial: '部分到货',
  ready: '已齐套',
};

const PLAN_BUCKET_BADGE: Record<PlanBucket, string> = {
  pending: 'bg-amber-100 text-amber-700',
  in_transit: 'bg-sky-100 text-sky-700',
  partial: 'bg-violet-100 text-violet-700',
  ready: 'bg-emerald-100 text-emerald-700',
};

const PLAN_FILTERS: { key: 'all' | PlanBucket; label: string }[] = [
  { key: 'all', label: '全部需求' },
  { key: 'pending', label: '待下单' },
  { key: 'in_transit', label: '在途' },
  { key: 'partial', label: '部分到货' },
  { key: 'ready', label: '已齐套' },
];

/** 采购计划（原型 `procurementPlanView`） */
function ProcurementPlanView({
  pos,
  loading,
  onOpenPo,
}: {
  pos: PurchaseOrder[];
  loading: boolean;
  onOpenPo: (poId: string) => void;
}) {
  const [filter, setFilter] = useState<'all' | PlanBucket>('all');
  const [q, setQ] = useState('');

  const rows = useMemo(() => planRowsOf(pos), [pos]);
  const countOf = (b: PlanBucket) => rows.filter((r) => r.bucket === b).length;
  const openRows = rows.filter((r) => r.bucket !== 'ready');
  const dueSoon = openRows.filter((r) => {
    const d = daysFromToday(r.needBy);
    return d >= 0 && d <= 7;
  }).length;

  const keyword = q.trim().toLowerCase();
  const visible = rows.filter(
    (r) =>
      (filter === 'all' || r.bucket === filter) &&
      `${r.poNo} ${r.supplier} ${r.product} ${r.spec} ${r.note}`
        .toLowerCase()
        .includes(keyword),
  );

  return (
    <div className="space-y-3">
      <section aria-label="采购计划指标">
        <StatGrid>
          <Stat
            icon={ClipboardList}
            tone="navy"
            label="采购需求"
            value={loading ? '—' : `${rows.length} 项`}
            meta="当前仅采购单来源"
          />
          <Stat
            icon={CalendarClock}
            tone={countOf('pending') ? 'amber' : 'green'}
            label="待下单"
            value={loading ? '—' : `${countOf('pending')} 项`}
            meta="采购单尚未确认的行"
          />
          <Stat
            icon={Truck}
            tone="navy"
            label="在途与部分到货"
            value={loading ? '—' : `${countOf('in_transit') + countOf('partial')} 项`}
            meta={dueSoon ? `${dueSoon} 项 7 天内应到` : '7 天内无到货'}
          />
          {/* 第 4 张不编数：缺 BOM 齐套口径，显示「—」比显示 0 诚实 */}
          <Stat
            icon={AlertTriangle}
            tone="amber"
            label="生产缺料"
            value="—"
            meta="BOM 齐套数据未接入"
          />
        </StatGrid>
      </section>

      <BizPanel
        title="采购需求明细"
        subtitle="一类来源：采购单未齐套行。生产缺料与安全库存补货接入后自动出现在这里。"
        action={
          <div className="relative w-56">
            <Search className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input
              className="h-8 pl-8 text-xs"
              placeholder="搜索采购单 / 供应商 / 物料"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-5 py-2.5">
          <div className="inline-flex overflow-hidden rounded-lg border border-border">
            {PLAN_FILTERS.map((f) => {
              const n = f.key === 'all' ? rows.length : countOf(f.key);
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  aria-pressed={filter === f.key}
                  className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    filter === f.key
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {f.label}
                  <span className="ml-1 opacity-60">{n}</span>
                </button>
              );
            })}
          </div>
        </div>

        {visible.length === 0 ? (
          <EmptyHint
            title={loading ? '正在加载采购单…' : '没有匹配的采购需求'}
            hint={
              loading
                ? undefined
                : '调整筛选或搜索条件。「生产工单缺料」「安全库存补货」两类来源尚未接入。'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">需求来源</th>
                  <th className="px-3 py-2 font-medium">用途</th>
                  <th className="px-3 py-2 font-medium">物料</th>
                  <th className="px-3 py-2 text-right font-medium">需求数量</th>
                  <th className="px-3 py-2 text-right font-medium">已下单</th>
                  <th className="px-3 py-2 text-right font-medium">已到货</th>
                  <th className="px-3 py-2 text-right font-medium">缺口</th>
                  <th className="px-3 py-2 font-medium">需要日期</th>
                  {/* 原型有负责人列，采购单行未带负责人名字 → 占位 */}
                  <th className="px-3 py-2 font-medium">负责人</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {visible.map((r) => {
                  const gap = Math.max(0, r.qty - r.received);
                  const d = daysFromToday(r.needBy);
                  const late = r.bucket !== 'ready' && !Number.isNaN(d) && d < 0;
                  return (
                    <tr key={r.key} className="hover:bg-muted/20">
                      <td className="px-4 py-2">
                        <Link
                          to={`/erp/purchases/${encodeURIComponent(r.poId)}`}
                          className="font-mono text-xs text-primary hover:underline"
                        >
                          {r.poNo}
                        </Link>
                        <div className="text-[11px] text-muted-foreground">
                          {PO_STATUS_LABEL[r.poStatus] || r.poStatus} · {r.supplier}
                        </div>
                      </td>
                      <td className="max-w-[200px] px-3 py-2 text-[11px] text-muted-foreground">
                        <span className="line-clamp-2 whitespace-normal">
                          {r.note || '订单执行采购'}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="text-foreground">{r.product}</div>
                        <div className="text-[11px] text-muted-foreground">{r.spec}</div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.qty} {r.unit}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {/* 草稿单还没确认，已下单按 0 算；显示「—」会让人以为漏了数据 */}
                        {r.bucket === 'pending' ? '0' : `${r.qty} ${r.unit}`}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.received}</td>
                      <td
                        className={`px-3 py-2 text-right font-medium tabular-nums ${
                          gap ? 'text-destructive' : 'text-success'
                        }`}
                      >
                        {gap}
                      </td>
                      <td className="px-3 py-2">
                        <div className="tabular-nums text-foreground">
                          {r.needBy ? r.needBy.slice(5) : '—'}
                        </div>
                        <div
                          className={`text-[11px] ${
                            late ? 'text-destructive' : 'text-muted-foreground'
                          }`}
                        >
                          {r.bucket === 'ready'
                            ? '已齐套'
                            : !r.needBy || Number.isNaN(d)
                              ? '无预计日期'
                              : late
                                ? `已逾期 ${Math.abs(d)} 天`
                                : d <= 7
                                  ? '7 天内'
                                  : '计划内'}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">—</td>
                      <td className="px-3 py-2">
                        {/* 这里显示**需求**状态（筛选口径），采购单状态已挪到「需求来源」副行 */}
                        <Badge variant="outline" className={PLAN_BUCKET_BADGE[r.bucket]}>
                          {PLAN_BUCKET_LABEL[r.bucket]}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button size="sm" variant="outline" onClick={() => onOpenPo(r.poId)}>
                          采购单
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </BizPanel>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        采购计划不是采购订单：它汇总需求，确认后才转成采购单，转单后继续在采购订单里跟踪到货与付款。
        目前只有「采购单未齐套」一类来源可用；生产工单缺料需 Odoo BOM 明细，安全库存补货需产品的
        安全库存 / 交期字段，两者接入后自动出现在同一张表里。
      </p>
    </div>
  );
}

type ReceiptStatus = '待到货' | '部分到货' | '逾期未到' | '已到货';

interface ReceiptRow {
  key: string;
  po: PurchaseOrder;
  poNo: string;
  supplier: string;
  product: string;
  spec: string;
  qty: number;
  received: number;
  remaining: number;
  unit: string;
  expected: string;
  status: ReceiptStatus;
}

const RECEIPT_FILTERS: { key: 'all' | ReceiptStatus; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: '待到货', label: '待到货' },
  { key: '部分到货', label: '部分到货' },
  { key: '逾期未到', label: '逾期未到' },
  { key: '已到货', label: '已到货' },
];

/** 到货入库行：按采购**行**展开（原型 `procurementReceiptRows` 同口径），已取消单不参与 */
function receiptRowsOf(pos: PurchaseOrder[]): ReceiptRow[] {
  const out: ReceiptRow[] = [];
  for (const po of pos) {
    if (po.status === '已取消') continue;
    const d = daysFromToday(po.expected_date);
    (po.lines ?? []).forEach((l, i) => {
      const qty = Number(l.qty || 0);
      const received = Number(l.received_qty || 0);
      const remaining = Math.max(0, qty - received);
      const status: ReceiptStatus =
        remaining === 0
          ? '已到货'
          : !Number.isNaN(d) && d < 0
            ? '逾期未到'
            : received > 0
              ? '部分到货'
              : '待到货';
      const { product, spec } = splitProductName(l.product_name);
      out.push({
        key: `${po.id}-${l.id ?? i}`,
        po,
        poNo: po.order_no,
        supplier: po.partner_name || '—',
        product,
        spec,
        qty,
        received,
        remaining,
        unit: l.unit || '件',
        expected: po.expected_date || '',
        status,
      });
    });
  }
  return out;
}

/** 到货入库（原型 `procurementReceiptView`） */
function GoodsReceiptView({
  pos,
  loading,
  canEdit,
  onReceive,
}: {
  pos: PurchaseOrder[];
  loading: boolean;
  canEdit: boolean;
  onReceive: (po: PurchaseOrder) => void;
}) {
  const [filter, setFilter] = useState<'all' | ReceiptStatus>('all');
  const [q, setQ] = useState('');

  const rows = useMemo(() => receiptRowsOf(pos), [pos]);
  const open = rows.filter((r) => r.remaining > 0);
  const week = open.filter((r) => {
    const d = daysFromToday(r.expected);
    return d >= 0 && d <= 7;
  });
  const late = open.filter((r) => {
    const d = daysFromToday(r.expected);
    return !Number.isNaN(d) && d < 0;
  });
  const done = rows.filter((r) => r.remaining === 0);
  const poCount = new Set(open.map((r) => r.po.id)).size;

  const keyword = q.trim().toLowerCase();
  const visible = rows.filter(
    (r) =>
      (filter === 'all' || r.status === filter) &&
      `${r.poNo} ${r.supplier} ${r.product} ${r.spec}`.toLowerCase().includes(keyword),
  );

  return (
    <div className="space-y-3">
      <section aria-label="到货入库指标">
        <StatGrid>
          <Stat
            icon={Truck}
            tone="navy"
            label="在途采购行"
            value={loading ? '—' : `${open.length} 行`}
            meta={poCount ? `覆盖 ${poCount} 张采购单` : '暂无在途采购'}
          />
          <Stat
            icon={CalendarClock}
            tone={week.length ? 'amber' : 'green'}
            label="本周应到"
            value={loading ? '—' : `${week.length} 行`}
            meta={
              week[0]
                ? `${week[0].poNo} · ${week[0].expected.slice(5)}`
                : '本周无到货安排'
            }
          />
          <Stat
            icon={AlertTriangle}
            tone={late.length ? 'red' : 'green'}
            label="逾期未到"
            value={loading ? '—' : `${late.length} 行`}
            meta={late[0] ? `${late[0].poNo} 已超期` : '暂无逾期到货'}
          />
          <Stat
            icon={PackageCheck}
            tone="green"
            label="已到货行"
            value={loading ? '—' : `${done.length} 行`}
            meta={`全部 ${rows.length} 行 · 含历史入库`}
          />
        </StatGrid>
      </section>

      <BizPanel
        title="到货明细"
        subtitle="按采购行登记到货，累计已到数量后自动判断部分到货 / 已入库。"
        action={
          <div className="relative w-56">
            <Search className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input
              className="h-8 pl-8 text-xs"
              placeholder="搜索采购单 / 供应商 / 物料"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-5 py-2.5">
          <div className="inline-flex overflow-hidden rounded-lg border border-border">
            {RECEIPT_FILTERS.map((f) => {
              const n =
                f.key === 'all' ? rows.length : rows.filter((r) => r.status === f.key).length;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  aria-pressed={filter === f.key}
                  className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    filter === f.key
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {f.label}
                  <span className="ml-1 opacity-60">{n}</span>
                </button>
              );
            })}
          </div>
        </div>

        {visible.length === 0 ? (
          <EmptyHint
            title={loading ? '正在加载采购单…' : '没有匹配的到货记录'}
            hint={loading ? undefined : '调整筛选或搜索条件。'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">采购单 / 供应商</th>
                  <th className="px-3 py-2 font-medium">物料</th>
                  <th className="px-3 py-2 text-right font-medium">订购数量</th>
                  <th className="px-3 py-2 font-medium">已到货</th>
                  <th className="px-3 py-2 text-right font-medium">待收</th>
                  <th className="px-3 py-2 font-medium">预计到货</th>
                  {/* 原型有负责人列，采购单行未带负责人名字 → 占位 */}
                  <th className="px-3 py-2 font-medium">负责人</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {visible.map((r) => {
                  const pct = r.qty ? Math.round((r.received / r.qty) * 100) : 0;
                  const d = daysFromToday(r.expected);
                  return (
                    <tr key={r.key} className="hover:bg-muted/20">
                      <td className="px-4 py-2">
                        <div className="font-mono text-xs text-foreground">{r.poNo}</div>
                        <div className="text-[11px] text-muted-foreground">{r.supplier}</div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="text-foreground">{r.product}</div>
                        <div className="text-[11px] text-muted-foreground">{r.spec}</div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.qty} {r.unit}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                            <div
                              className={r.remaining === 0 ? 'h-full bg-success' : 'h-full bg-bronze-400'}
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className="text-[11px] tabular-nums text-muted-foreground">
                            {r.received}
                          </span>
                        </div>
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-medium tabular-nums ${
                          r.remaining ? 'text-[var(--warning)]' : 'text-success'
                        }`}
                      >
                        {r.remaining} {r.unit}
                      </td>
                      <td className="px-3 py-2">
                        <div className="tabular-nums text-foreground">
                          {r.expected ? r.expected.slice(5) : '—'}
                        </div>
                        <div
                          className={`text-[11px] ${
                            r.status === '逾期未到' ? 'text-destructive' : 'text-muted-foreground'
                          }`}
                        >
                          {r.status === '已到货'
                            ? '已收齐'
                            : Number.isNaN(d)
                              ? '无预计日期'
                              : r.status === '逾期未到'
                                ? `已逾期 ${Math.abs(d)} 天`
                                : '计划到货'}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">—</td>
                      <td className="px-3 py-2">
                        <Badge
                          variant="outline"
                          className={
                            r.status === '已到货'
                              ? 'bg-emerald-100 text-emerald-700'
                              : r.status === '逾期未到'
                                ? 'bg-red-100 text-red-700'
                                : r.status === '部分到货'
                                  ? 'bg-violet-100 text-violet-700'
                                  : 'bg-sky-100 text-sky-700'
                          }
                        >
                          {r.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {r.remaining > 0 && canEdit ? (
                          <Button size="sm" onClick={() => onReceive(r.po)}>
                            <PackageCheck className="mr-1 size-3.5" />
                            登记到货
                          </Button>
                        ) : r.remaining > 0 ? (
                          <span className="text-[11px] text-muted-foreground">无权操作</span>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">已收齐</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </BizPanel>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        登记到货会回写采购行的已到数量并更新库存；全部收满后采购单自动变为「已完成」。
        逾期判断依据采购单的预计到货日，不是供应商账期。
      </p>
    </div>
  );
}


function PurchaseOrdersTab({
  partners,
  products,
  userId,
  isAdmin,
  view = 'orders',
}: {
  partners: Partner[];
  products: Product[];
  userId: string;
  isAdmin: boolean;
  /** 采购管理的三个视图（原型 purchaseListPage 的 viewTabs），由 pathname 决定 */
  view?: PurchasesView;
}) {
  const suppliers = partners.filter((p) => p.partner_type.includes('供应商'));
  const navigate = useNavigate();
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  /** 采购管理 orders 视图的状态筛选（原型 purchaseListPage 6 档标签，docs/145 §2.0 #4） */
  const [statusFilter, setStatusFilter] = useState('all');
  const [editing, setEditing] = useState<Partial<PurchaseOrder> | null>(null);
  const [removing, setRemoving] = useState<PurchaseOrder | null>(null);
  const [saving, setSaving] = useState(false);
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null);
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [payTarget, setPayTarget] = useState<PurchaseOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ purchase_orders: PurchaseOrder[] }>(
        `/api/erp/purchase-orders${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      );
      setPos(res.purchase_orders);
    } catch (err) {
      toast.error(errMsg(err, '加载采购单失败'));
    } finally {
      setLoading(false);
    }
  }, [q]);

  useEffect(() => {
    load();
  }, [load]);

  /** 状态标签筛选后的采购单（原型 purchaseListPage 状态标签，docs/145 §2.0 #4） */
  const visiblePos = statusFilter === 'all' ? pos : pos.filter((p) => p.status === statusFilter);

  const openCreate = () => setEditing(EMPTY_PO());
  // 悬浮栏「新建采购单」直接开本页对话框
  usePageActions('erp-purchases', { 'new-purchase': openCreate });

  const openEdit = async (po: PurchaseOrder) => {
    try {
      const res = await api.get<{ purchase_order: PurchaseOrder }>(
        `/api/erp/purchase-orders/${po.id}`,
      );
      setEditing(res.purchase_order);
    } catch (err) {
      toast.error(errMsg(err, '加载采购单详情失败'));
    }
  };

  const save = async () => {
    if (!editing?.partner_id) {
      toast.error('请选择供应商');
      return;
    }
    if (!editing?.order_date) {
      toast.error('下单日期必填');
      return;
    }
    setSaving(true);
    try {
      const res = editing.id
        ? await api.put<{ warnings?: string[] }>(`/api/erp/purchase-orders/${editing.id}`, editing)
        : await api.post<{ warnings?: string[] }>('/api/erp/purchase-orders', editing);
      toastWriteResult(res, '已保存');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      const res = await api.delete<{ warnings?: string[] }>(
        `/api/erp/purchase-orders/${removing.id}`,
      );
      toastWriteResult(res, '已删除');
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  const openReceive = async (po: PurchaseOrder) => {
    try {
      const res = await api.get<{ purchase_order: PurchaseOrder }>(
        `/api/erp/purchase-orders/${po.id}`,
      );
      setReceiving(res.purchase_order);
      setReceiveQty({});
    } catch (err) {
      toast.error(errMsg(err, '加载采购单详情失败'));
    }
  };

  /** 全部入库：不传 lines，后端按剩余量收满；按数量入库：只提交填了数量的行 */
  const doReceive = async (all: boolean) => {
    if (!receiving) return;
    const lines = Object.entries(receiveQty)
      .filter(([, qty]) => Number(qty) > 0)
      .map(([line_id, qty]) => ({ line_id, qty: Number(qty) }));
    if (!all && lines.length === 0) {
      toast.error('请先填写本次入库数量');
      return;
    }
    try {
      const res = await api.post<{ warnings?: string[] }>(
        `/api/erp/purchase-orders/${receiving.id}/receive`,
        all ? {} : { lines },
      );
      toastWriteResult(res, '入库完成，库存已更新');
      setReceiving(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '入库失败'));
    }
  };

  const recordPayment = async () => {
    if (!payTarget) return;
    const amount = Number(payAmount);
    if (!(amount > 0)) {
      toast.error('付款金额必须大于 0');
      return;
    }
    try {
      const res = await api.post<{ warnings?: string[] }>('/api/erp/payments', {
        direction: '付款',
        purchase_id: payTarget.id,
        amount,
        pay_date: payDate,
      });
      toastWriteResult(res, '付款已记录');
      setPayTarget(null);
      setPayAmount('');
      load();
    } catch (err) {
      toast.error(errMsg(err, '记录付款失败'));
    }
  };

  const claim = async (po: PurchaseOrder) => {
    try {
      await api.post(`/api/erp/purchase-orders/${po.id}/claim`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '认领失败'));
    }
  };
  const release = async (po: PurchaseOrder) => {
    try {
      await api.post(`/api/erp/purchase-orders/${po.id}/release`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '操作失败'));
    }
  };

  return (
    <div className="space-y-3 pt-3">
      {/* 【docs/142 P0】采购管理三视图，对应原型 purchaseListPage 的 viewTabs。
          各有独立 URL，切换走整页导航，顶栏「采购管理」标签保持选中。
          【docs/143】改用通用视图条，与产品、库存两页同款。 */}
      <ErpViewTabs items={PURCHASES_VIEWS} value={view} />

      {view === 'plan' ? (
        <ProcurementPlanView
          pos={pos}
          loading={loading}
          onOpenPo={(poId) => navigate(`/erp/purchases/${poId}`)}
        />
      ) : view === 'receipts' ? (
        <GoodsReceiptView
          pos={pos}
          loading={loading}
          canEdit={isAdmin}
          onReceive={openReceive}
        />
      ) : (
        <>
          {/* 状态标签（原型 purchaseListPage：全部/待审批/待到货/部分到货/已完成/已取消，带计数） */}
          {pos.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-2.5">
              <div className="inline-flex flex-wrap overflow-hidden rounded-lg border border-border">
                {PO_FILTERS.map((f) => {
                  const n = f.key === 'all' ? pos.length : pos.filter((p) => p.status === f.key).length;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setStatusFilter(f.key)}
                      aria-pressed={statusFilter === f.key}
                      className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        statusFilter === f.key
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {f.label}
                      <span className="ml-1 opacity-60">{n}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索采购单号 / 供应商"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button
          size="sm"
          onClick={openCreate}
          disabled={suppliers.length === 0}
        >
          <Plus className="size-4 mr-1" />
          新建采购单
        </Button>
      </div>
      {suppliers.length === 0 && (
        <p className="text-sm text-muted-foreground">
          请先在「供应商」页新建供应商，再创建采购单
        </p>
      )}

      {visiblePos.length === 0 ? (
        <EmptyState
          icon={ShoppingCart}
          title={pos.length === 0 ? '暂无采购单' : '该状态下没有采购单'}
          description={pos.length === 0 ? '点击右上角新建采购订单' : '换个状态标签，或点「全部」查看'}
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">采购单</th>
                <th className="px-3 py-2">供应商</th>
                {/* 原型有关联销售订单列，后端采购单不带此字段 → 占位 */}
                <th className="px-3 py-2">关联销售订单</th>
                <th className="px-3 py-2">采购金额</th>
                <th className="px-3 py-2">下单日</th>
                <th className="px-3 py-2">预计到货</th>
                {/* 到货进度由 lines.received_qty/qty 算真值 */}
                <th className="px-3 py-2">到货进度</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visiblePos.map((po) => {
                const canEdit = isAdmin || po.owner_user_id === userId;
                const outstanding = Math.max(
                  0,
                  (po.total_amount ?? 0) - (po.paid_amount ?? 0),
                );
                const receivePct = poReceivePct(po);
                return (
                  <tr key={po.id} className="hover:bg-muted/30">
                    {/* 1 采购单 */}
                    <td className="px-3 py-2 font-mono text-xs">
                      <Link
                        to={`/erp/purchases/${encodeURIComponent(po.id)}`}
                        className="text-primary hover:underline"
                      >
                        {po.order_no}
                      </Link>
                    </td>
                    {/* 2 供应商（副行挂公海归属，把原「归属」列收进来，不裁信息） */}
                    <td className="px-3 py-2">
                      <span className="font-medium text-foreground">{po.partner_name}</span>
                      <span className="mt-0.5 block"><PoolBadge pool={po.pool} /></span>
                    </td>
                    {/* 3 关联销售订单：后端采购单不带此字段 → 占位 */}
                    <td className="px-3 py-2 text-muted-foreground">—</td>
                    {/* 4 采购金额 */}
                    <td className="px-3 py-2 tabular-nums">
                      {fmtMoney(po.total_amount, po.currency)}
                    </td>
                    {/* 5 下单日 */}
                    <td className="px-3 py-2">{po.order_date}</td>
                    {/* 6 预计到货 */}
                    <td className="px-3 py-2">{po.expected_date || '—'}</td>
                    {/* 7 到货进度（lines 算真值，无明细占位） */}
                    <td className="px-3 py-2">
                      {receivePct === null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{ width: `${Math.min(100, receivePct)}%` }}
                            />
                          </div>
                          <span className="text-xs tabular-nums text-muted-foreground">{receivePct}%</span>
                        </div>
                      )}
                    </td>
                    {/* 8 状态 */}
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={PO_STATUS_BADGE[po.status] || ''}
                      >
                        {po.status}
                      </Badge>
                    </td>
                    {/* 9 操作：付款 + 入库 + 编辑 + 删除 + 公海动作，全部收进一列（不裁能力） */}
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1.5">
                        {outstanding > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setPayTarget(po);
                              setPayAmount(String(outstanding));
                            }}
                          >
                            <HandCoins className="size-3.5 mr-1" />
                            付款
                          </Button>
                        )}
                        {outstanding <= 0 && (
                          <span className="text-xs text-muted-foreground">已付清</span>
                        )}
                        <PoolActions
                          pool={po.pool}
                          canRelease={canEdit}
                          onClaim={() => claim(po)}
                          onRelease={() => release(po)}
                        />
                        {canEdit &&
                          !['已完成', '已取消'].includes(po.status) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openReceive(po)}
                            >
                              入库
                            </Button>
                          )}
                        {canEdit && (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => openEdit(po)}
                            >
                              <Pencil className="size-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setRemoving(po)}
                            >
                              <Trash2 className="size-4 text-destructive" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
        </>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.id
                ? `编辑采购单 ${editing.order_no ?? ''}`
                : '新建采购订单'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>供应商 *</Label>
                  <Select
                    value={editing.partner_id || ''}
                    onValueChange={(v) =>
                      setEditing({ ...editing, partner_id: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择供应商" />
                    </SelectTrigger>
                    <SelectContent>
                      {suppliers.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>下单日期 *</Label>
                  <Input
                    type="date"
                    value={editing.order_date || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, order_date: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>预计到货</Label>
                  <Input
                    type="date"
                    value={editing.expected_date || ''}
                    onChange={(e) =>
                      setEditing({ ...editing, expected_date: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>币种</Label>
                  <Select
                    value={editing.currency || 'USD'}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cur) => (
                        <SelectItem key={cur} value={cur}>
                          {cur}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>状态</Label>
                  <Select
                    value={editing.status || '草稿'}
                    onValueChange={(v) => setEditing({ ...editing, status: v })}
                  >
                    <SelectTrigger className="w-36">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PO_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <LineEditor
                lines={editing.lines || []}
                products={products}
                currency={editing.currency || 'USD'}
                onChange={(lines) => setEditing({ ...editing, lines })}
              />
              <div>
                <Label>备注</Label>
                <Textarea
                  rows={2}
                  value={editing.notes || ''}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!receiving}
        onOpenChange={(open) => !open && setReceiving(null)}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>采购入库 — {receiving?.order_no}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            {(receiving?.lines || []).map((line) => {
              const remaining = (line.qty ?? 0) - (line.received_qty ?? 0);
              return (
                <div
                  key={line.id}
                  className="flex items-center gap-2 rounded-md border border-border p-2"
                >
                  <span className="flex-1 min-w-0 truncate text-sm">
                    {line.product_name}
                  </span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    剩 {remaining}
                  </span>
                  <Input
                    className="w-24 shrink-0"
                    type="number"
                    placeholder="本次入库"
                    value={receiveQty[line.id || ''] ?? ''}
                    onChange={(e) =>
                      setReceiveQty({
                        ...receiveQty,
                        [line.id || '']: e.target.value,
                      })
                    }
                  />
                </div>
              );
            })}
            {receiving?.lines?.length === 0 && (
              <p className="text-sm text-muted-foreground">
                该采购单没有明细行
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReceiving(null)}>
              取消
            </Button>
            <Button variant="outline" onClick={() => doReceive(false)}>
              按数量入库
            </Button>
            <Button onClick={() => doReceive(true)}>全部入库</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!payTarget}
        onOpenChange={(open) => !open && setPayTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>记录付款 — {payTarget?.order_no}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              应付{' '}
              {fmtMoney(payTarget?.total_amount, payTarget?.currency || 'USD')}
              ，已付{' '}
              {fmtMoney(payTarget?.paid_amount, payTarget?.currency || 'USD')}
            </p>
            <Label>本次付款金额</Label>
            <Input
              type="number"
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              autoFocus
            />
            <Label>付款日期</Label>
            <Input
              type="date"
              value={payDate}
              onChange={(e) => setPayDate(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayTarget(null)}>
              取消
            </Button>
            <Button onClick={recordPayment}>确认付款</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除采购单</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除采购单「{removing?.order_no}」？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 库存 —— 余额 + 出入库流水
// ---------------------------------------------------------------------------

interface MoveDraft {
  product_id: string;
  move_type: string;
  qty: string;
  move_date: string;
  note: string;
}

const EMPTY_MOVE = (): MoveDraft => ({
  product_id: '',
  move_type: '入库',
  qty: '',
  move_date: new Date().toISOString().slice(0, 10),
  note: '',
});

function StockTab({ userId, isAdmin }: { userId: string; isAdmin: boolean }) {
  const [levels, setLevels] = useState<StockLevel[]>([]);
  const [moves, setMoves] = useState<StockMove[]>([]);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<MoveDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [stockRes, moveRes] = await Promise.all([
        api.get<{ stock: StockLevel[] }>(
          `/api/erp/stock${q ? `?q=${encodeURIComponent(q)}` : ''}`,
        ),
        api.get<{ moves: StockMove[] }>('/api/erp/stock/moves'),
      ]);
      setLevels(stockRes.stock);
      setMoves(moveRes.moves);
    } catch (err) {
      toast.error(errMsg(err, '加载库存失败'));
    }
  }, [q]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!editing?.product_id) {
      toast.error('请选择产品');
      return;
    }
    if (!(Number(editing.qty) > 0)) {
      toast.error('数量必须大于 0');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ warnings?: string[] }>('/api/erp/stock/moves', {
        ...editing,
        qty: Number(editing.qty),
      });
      toastWriteResult(res, '流水已记录');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '记录失败'));
    } finally {
      setSaving(false);
    }
  };

  const removeMove = async (m: StockMove) => {
    try {
      // Odoo 不允许删除已过账流水 ⇒ 后端生成反向调整，并把这件事说清楚
      const res = await api.delete<{ warnings?: string[] }>(`/api/erp/stock/moves/${m.id}`);
      toastWriteResult(res, '流水已撤销');
      load();
    } catch (err) {
      toast.error(errMsg(err, '撤销失败'));
    }
  };

  return (
    <div className="space-y-3">
      {/* 仓库标签 + 低库存勾选（原型 stockPage；StockLevel 无 warehouse/batch 等字段 → 占位不筛） */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-2.5">
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {['全部仓库', '主仓库', '在途'].map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={w === '全部仓库'}
              onClick={() => { if (w !== '全部仓库') toast.info('仓库字段未接入，暂无法按仓库筛选'); }}
              className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                w === '全部仓库'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              {w}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <input type="checkbox" disabled onChange={() => {}} /> 只看低于安全库存
        </label>
        <span className="ml-auto text-[11px] text-muted-foreground">仓库/库龄数据未接入</span>
      </div>
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索产品名 / SKU"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" variant="outline" onClick={() => toast.info('库存导出：后端接口待开发')}>
          <Download className="size-4 mr-1" />
          导出
        </Button>
        <Button size="sm" onClick={() => setEditing(EMPTY_MOVE())}>
          <Plus className="size-4 mr-1" />
          出入库 / 盘点
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-muted-foreground">
            <tr>
              {/* 原型 stockPage 批次明细 10 列；模型无仓库/批次/分配/安全/库龄字段 → 占位，不裁列 */}
              <th className="px-3 py-2">产品</th>
              <th className="px-3 py-2">仓库</th>
              <th className="px-3 py-2">批次</th>
              <th className="px-3 py-2 text-right">在库</th>
              <th className="px-3 py-2 text-right">已分配</th>
              <th className="px-3 py-2 text-right">可用</th>
              <th className="px-3 py-2 text-right">安全库存</th>
              <th className="px-3 py-2">库龄</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {levels.map((l) => (
              <tr key={l.product_id} className="hover:bg-muted/30">
                <td className="px-3 py-2">
                  <span className="font-medium text-foreground">{l.product_name}</span>
                  <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">
                    {l.sku} · {l.unit}
                  </span>
                </td>
                <td className="px-3 py-2 text-muted-foreground">—</td>
                <td className="px-3 py-2 text-muted-foreground">—</td>
                <td className="px-3 py-2 text-right font-medium">{l.stock_qty}</td>
                <td className="px-3 py-2 text-right text-muted-foreground">—</td>
                {/* 原型可用=在库-已分配；无已分配字段，不拿在库冒充可用 → 占位 */}
                <td className="px-3 py-2 text-right text-muted-foreground">—</td>
                <td className="px-3 py-2 text-right text-muted-foreground">—</td>
                <td className="px-3 py-2 text-muted-foreground">—</td>
                <td className="px-3 py-2 text-muted-foreground">—</td>
                <td className="px-3 py-2">
                  <div className="flex items-center justify-end gap-1.5">
                    {(['入库', '出库'] as const).map((t) => (
                      <Button
                        key={t}
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setEditing({
                            ...EMPTY_MOVE(),
                            product_id: l.product_id,
                            move_type: t,
                          })
                        }
                      >
                        {t}
                      </Button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
            {levels.length === 0 && (
              <tr>
                <td
                  colSpan={10}
                  className="px-3 py-6 text-center text-muted-foreground"
                >
                  暂无产品，请先在「产品」页创建
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div>
        <p className="mb-2 text-sm font-medium">最近出入库流水</p>
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">日期</th>
                <th className="px-3 py-2">产品</th>
                <th className="px-3 py-2">类型</th>
                <th className="px-3 py-2 text-right">数量</th>
                <th className="px-3 py-2">来源</th>
                <th className="px-3 py-2">备注</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {moves.map((m) => {
                const canEdit = isAdmin || m.owner_user_id === userId;
                return (
                  <tr key={m.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2">{m.move_date}</td>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {m.product_name || m.sku || m.product_id}
                    </td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={MOVE_TYPE_BADGE[m.move_type] || ''}
                      >
                        {m.move_type}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-right">{m.qty}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {MOVE_REF_LABEL[m.ref_type] || m.ref_type}
                      {m.ref_no ? ` · ${m.ref_no}` : ''}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {m.note || '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end">
                        {canEdit && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => removeMove(m)}
                          >
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {moves.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-3 py-6 text-center text-muted-foreground"
                  >
                    暂无出入库流水
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>出入库 / 盘点调整</DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div>
                <Label>产品 *</Label>
                <Select
                  value={editing.product_id}
                  onValueChange={(v) =>
                    setEditing({ ...editing, product_id: v })
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择产品" />
                  </SelectTrigger>
                  <SelectContent>
                    {levels.map((l) => (
                      <SelectItem key={l.product_id} value={l.product_id}>
                        {l.product_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>类型</Label>
                  <Select
                    value={editing.move_type}
                    onValueChange={(v) =>
                      setEditing({ ...editing, move_type: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MOVE_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>数量 *</Label>
                  <Input
                    type="number"
                    value={editing.qty}
                    onChange={(e) =>
                      setEditing({ ...editing, qty: e.target.value })
                    }
                  />
                </div>
              </div>
              <div>
                <Label>日期</Label>
                <Input
                  type="date"
                  value={editing.move_date}
                  onChange={(e) =>
                    setEditing({ ...editing, move_date: e.target.value })
                  }
                />
              </div>
              <div>
                <Label>备注</Label>
                <Input
                  value={editing.note}
                  onChange={(e) =>
                    setEditing({ ...editing, note: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '记录'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 收付款台账
// ---------------------------------------------------------------------------

interface PaymentDraft {
  direction: '收款' | '付款';
  invoice_id: string;
  purchase_id: string;
  amount: string;
  pay_date: string;
  method: string;
  ref_no: string;
  notes: string;
}

const EMPTY_PAYMENT = (): PaymentDraft => ({
  direction: '收款',
  invoice_id: '',
  purchase_id: '',
  amount: '',
  pay_date: new Date().toISOString().slice(0, 10),
  method: 'T/T',
  ref_no: '',
  notes: '',
});

function PaymentsTab({
  userId,
  isAdmin,
}: {
  userId: string;
  isAdmin: boolean;
}) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [direction, setDirection] = useState('');
  const [editing, setEditing] = useState<PaymentDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const query = direction
        ? `?direction=${encodeURIComponent(direction)}`
        : '';
      const [payRes, invRes, poRes] = await Promise.all([
        api.get<{ payments: Payment[] }>(`/api/erp/payments${query}`),
        api.get<{ invoices: Invoice[] }>('/api/erp/invoices'),
        api.get<{ purchase_orders: PurchaseOrder[] }>(
          '/api/erp/purchase-orders',
        ),
      ]);
      setPayments(payRes.payments);
      setInvoices(invRes.invoices);
      setPos(poRes.purchase_orders);
    } catch (err) {
      toast.error(errMsg(err, '加载收付款失败'));
    }
  }, [direction]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!editing) return;
    const amount = Number(editing.amount);
    if (!(amount > 0)) {
      toast.error('金额必须大于 0');
      return;
    }
    if (editing.direction === '收款' && !editing.invoice_id) {
      toast.error('请选择要收款的发票');
      return;
    }
    if (editing.direction === '付款' && !editing.purchase_id) {
      toast.error('请选择要付款的采购单');
      return;
    }
    setSaving(true);
    try {
      await api.post('/api/erp/payments', {
        direction: editing.direction,
        invoice_id: editing.invoice_id || undefined,
        purchase_id: editing.purchase_id || undefined,
        amount,
        pay_date: editing.pay_date,
        method: editing.method,
        ref_no: editing.ref_no,
        notes: editing.notes,
      });
      toast.success('已记录');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '记录失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (p: Payment) => {
    try {
      await api.delete(`/api/erp/payments/${p.id}`);
      toast.success('已撤销，关联单据余额已重算');
      load();
    } catch (err) {
      toast.error(errMsg(err, '撤销失败'));
    }
  };

  return (
    <div className="space-y-3 pt-3">
      <div className="flex items-center gap-2">
        <Select value={direction} onValueChange={setDirection}>
          <SelectTrigger className="w-40">
            <SelectValue placeholder="全部方向" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部方向</SelectItem>
            <SelectItem value="收款">收款</SelectItem>
            <SelectItem value="付款">付款</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Button size="sm" onClick={() => setEditing(EMPTY_PAYMENT())}>
          <Plus className="size-4 mr-1" />
          记一笔
        </Button>
      </div>

      {payments.length === 0 ? (
        <EmptyState
          icon={Wallet}
          title="暂无收付款记录"
          description="发票收款、采购付款与手动流水都会出现在这里"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">日期</th>
                <th className="px-3 py-2">方向</th>
                <th className="px-3 py-2">关联单据</th>
                <th className="px-3 py-2">供应商</th>
                <th className="px-3 py-2">金额</th>
                <th className="px-3 py-2">方式</th>
                <th className="px-3 py-2">备注</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {payments.map((p) => {
                const canEdit = isAdmin || p.owner_user_id === userId;
                const ref =
                  p.direction === '收款'
                    ? p.invoice_no || '—'
                    : p.purchase_no || '—';
                return (
                  <tr key={p.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2">{p.pay_date}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="outline"
                        className={
                          p.direction === '收款'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-amber-100 text-amber-700'
                        }
                      >
                        {p.direction}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{ref}</td>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {p.partner_name || '—'}
                    </td>
                    <td className="px-3 py-2">
                      {fmtMoney(p.amount, p.currency)}
                    </td>
                    <td className="px-3 py-2">{p.method || '—'}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {p.notes || p.ref_no || '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end">
                        {canEdit && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => remove(p)}
                          >
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>记一笔收付款</DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div>
                <Label>方向</Label>
                <Select
                  value={editing.direction}
                  onValueChange={(v) =>
                    setEditing({ ...editing, direction: v as '收款' | '付款' })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="收款">收款（客户付我）</SelectItem>
                    <SelectItem value="付款">付款（我付供应商）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {editing.direction === '收款' ? (
                <div>
                  <Label>关联发票 *</Label>
                  <Select
                    value={editing.invoice_id}
                    onValueChange={(v) =>
                      setEditing({ ...editing, invoice_id: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择发票" />
                    </SelectTrigger>
                    <SelectContent>
                      {invoices.map((inv) => (
                        <SelectItem key={inv.id} value={inv.id}>
                          {inv.invoice_no} · {inv.partner_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div>
                  <Label>关联采购单 *</Label>
                  <Select
                    value={editing.purchase_id}
                    onValueChange={(v) =>
                      setEditing({ ...editing, purchase_id: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择采购单" />
                    </SelectTrigger>
                    <SelectContent>
                      {pos.map((po) => (
                        <SelectItem key={po.id} value={po.id}>
                          {po.order_no} · {po.partner_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>金额 *</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={editing.amount}
                    onChange={(e) =>
                      setEditing({ ...editing, amount: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>日期</Label>
                  <Input
                    type="date"
                    value={editing.pay_date}
                    onChange={(e) =>
                      setEditing({ ...editing, pay_date: e.target.value })
                    }
                  />
                </div>
              </div>
              <div>
                <Label>方式</Label>
                <Select
                  value={editing.method}
                  onValueChange={(v) => setEditing({ ...editing, method: v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAY_METHODS.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>备注</Label>
                <Input
                  value={editing.notes}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '记录'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 报价引擎 —— 报价按件；售价 = 供应商现行最低进价 × (1+加价率) ÷ 汇率
// 重量/体积来自产品主数据，仅用于运费与装箱；转订单复用 erp_orders 出库/发票链。
// ---------------------------------------------------------------------------

interface QuoteDraft {
  id?: string;
  quote_no?: string;
  partner_id: string;
  quote_date: string;
  valid_until: string;
  incoterm: string;
  port_loading: string;
  port_destination: string;
  currency: string;
  exchange_rate: number;
  markup_percent: number;
  freight_amount: number;
  payment_terms: string;
  lead_time: string;
  status: string;
  notes: string;
  lines: QuoteLine[];
}

const EMPTY_QUOTE = (): QuoteDraft => ({
  partner_id: '',
  quote_date: new Date().toISOString().slice(0, 10),
  valid_until: '',
  incoterm: 'FOB',
  port_loading: '',
  port_destination: '',
  currency: 'USD',
  exchange_rate: 7.2,
  markup_percent: 18,
  freight_amount: 0,
  payment_terms: '',
  lead_time: '',
  status: '草稿',
  notes: '',
  lines: [],
});

function quoteWeightKg(products: Product[], productId?: string | null): number {
  const p = products.find((x) => x.id === productId);
  if (!p) return 0;
  return Number(p.gross_weight_kg ?? p.net_weight_kg ?? 0);
}

function quoteVolumeM3(products: Product[], productId?: string | null): number {
  const p = products.find((x) => x.id === productId);
  return p ? Number(p.pack_volume_m3 ?? 0) : 0;
}

function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 中英文对照报价单打印视图（浏览器打印为 PDF，A4 竖版）。 */
function openQuotePrintWindow(quote: Quotation) {
  const w = window.open('', '_blank');
  if (!w) return false;
  const terms = [
    quote.incoterm,
    quote.port_loading
      ? `${quote.port_loading}${quote.port_destination ? ` → ${quote.port_destination}` : ''}`
      : '',
  ]
    .filter(Boolean)
    .join('  ');
  const lines = (quote.lines || []) as QuoteLine[];
  const lineRows = lines
    .map(
      (l, i) => `
      <tr>
        <td class="c">${i + 1}</td>
        <td>${escHtml(l.product_name)}${
          l.spec_text ? `<span class="spec">${escHtml(l.spec_text)}</span>` : ''
        }</td>
        <td>${escHtml(l.std || '—')}${
          l.material ? `<span class="spec">${escHtml(l.material)}</span>` : ''
        }</td>
        <td class="c">${escHtml(l.unit || '件')}</td>
        <td class="r">${Number(l.qty || 0).toLocaleString('en-US')}</td>
        <td class="r">${fmtAmount(Number(l.unit_price || 0))}</td>
        <td class="r">${fmtAmount(Number(l.qty || 0) * Number(l.unit_price || 0))}</td>
      </tr>`,
    )
    .join('');
  const freightRow =
    Number(quote.freight_amount || 0) > 0
      ? `<tr class="sumrow"><td colspan="6" class="r">Freight 运费（${escHtml(
          terms,
        )}）</td><td class="r">${fmtAmount(Number(quote.freight_amount))}</td></tr>`
      : '';
  const bankBox = SELLER_INFO.bank
    ? `<div class="box">
        <div class="cap">Beneficiary 收款信息</div>
        <div class="rowline">
          <b>收款人</b>${escHtml(SELLER_INFO.bank.beneficiary)}<br/>
          <b>开户行</b>${escHtml(SELLER_INFO.bank.bankName)}<br/>
          <b>A/C NO. 账号</b>${escHtml(SELLER_INFO.bank.accountNo)}<br/>
          <b>SWIFT CODE</b>${escHtml(SELLER_INFO.bank.swift)}<br/>
          <b>银行地址</b>${escHtml(SELLER_INFO.bank.bankAddress)}
        </div>
      </div>`
    : '';
  const weightText = Number(quote.total_gross_weight_kg || 0).toLocaleString(
    'en-US',
    { maximumFractionDigits: 2 },
  );
  const volumeText = Number(quote.total_pack_volume_m3 || 0).toLocaleString(
    'en-US',
    { maximumFractionDigits: 3 },
  );
  w.document.write(`<!doctype html><html lang="zh"><head><meta charset="utf-8">
  <title>${escHtml(quote.quote_no)}</title>
  <style>${quoteCss(DEFAULT_QUOTE_BRAND)}</style></head><body>
  <div class="sheet">
    ${quoteLetterheadHtml()}

    <div class="band">
      <div class="t">QUOTATION</div>
      <div class="s">报 价 单 / PROFORMA INVOICE</div>
    </div>

    <div class="parties">
      <div class="card">
        <div class="cap">Buyer 客户</div>
        <div class="nm">${escHtml(quote.partner_name || '—')}</div>
        ${quote.partner_country ? `<div class="ln">${escHtml(quote.partner_country)}</div>` : ''}
      </div>
      <div class="card meta">
        <div class="cap">Document 单据信息</div>
        <table class="kv">
          <tr><td>QUOTATION NO. 单号</td><td>${escHtml(quote.quote_no)}</td></tr>
          <tr><td>DATE 日期</td><td>${escHtml(quote.quote_date || '—')}</td></tr>
          <tr><td>VALIDITY 有效期至</td><td>${escHtml(quote.valid_until || '—')}</td></tr>
          <tr><td>CURRENCY 币制</td><td>${escHtml(quote.currency)}</td></tr>
          <tr><td>RATE 汇率</td><td>1 ${escHtml(quote.currency)} = ${escHtml(quote.exchange_rate)} CNY</td></tr>
        </table>
      </div>
    </div>

    <table class="items">
      <thead><tr>
        <th style="width:6%">NO.<span class="en">序号</span></th>
        <th style="width:34%">DESCRIPTION<span class="en">品名及规格</span></th>
        <th style="width:16%">STD / MATERIAL<span class="en">标准 · 材质</span></th>
        <th style="width:8%">UNIT<span class="en">单位</span></th>
        <th style="width:10%">QTY<span class="en">数量</span></th>
        <th style="width:13%">UNIT PRICE<span class="en">单价</span></th>
        <th style="width:13%">AMOUNT<span class="en">金额</span></th>
      </tr></thead>
      <tbody>${lineRows}${freightRow}
        <tr class="total"><td colspan="6" class="r">TOTAL 总计（${escHtml(
          quote.currency,
        )}）</td>
        <td class="r">${fmtAmount(Number(quote.total_amount || 0))}</td></tr>
      </tbody>
    </table>

    <div class="rowline" style="margin-top:7px;font-size:10px;color:#5b6472">
      Total Gross Weight 总毛重：<b>${weightText}</b> kg &nbsp;·&nbsp;
      Total Volume 总体积：<b>${volumeText}</b> m³
    </div>

    <div class="say"><b>SAY TOTAL 金额大写：</b>${escHtml(quote.currency)} ${escHtml(
      amountToEnglish(Number(quote.total_amount || 0)),
    )}</div>

    <div class="boxes">
      <div class="box">
        <div class="cap">Terms &amp; Conditions 条款</div>
        <div class="rowline">
          <b>TRADE TERM 贸易条款</b>${escHtml(terms || '—')}<br/>
          <b>PAYMENT 付款条件</b>${escHtml(quote.payment_terms || '—')}<br/>
          <b>DELIVERY 交货期</b>${escHtml(quote.lead_time || '—')}<br/>
          <b>REMARKS 备注</b>${escHtml(quote.notes || '—')}
        </div>
      </div>
      ${bankBox}
    </div>

    <div class="sign">
      <div class="col"><div class="line">SELLER 卖方签章 / Authorized Signature</div></div>
      <div class="col"><div class="line">BUYER 买方确认 / Confirmed by Buyer</div></div>
    </div>

    ${quoteFooterHtml()}
  </div>
  <script>window.onload = function () { window.print(); };</script>
  </body></html>`);
  w.document.close();
  return true;
}

function QuotationsTab({
  partners,
  products,
  userId,
  isAdmin,
  classic = true,
}: {
  partners: Partner[];
  products: Product[];
  userId: string;
  isAdmin: boolean;
  /** 经典版版式开关：Neo 版传 false，列表结构与弹窗宽度一律保持原样 */
  classic?: boolean;
}) {
  // 经典版列表：9 列塞不进内容区时，报价单号会折成三行、客户被挤成一字一行。
  // 对策仅作用于经典版 —— 数字/状态/操作列不换行、客户列给最小宽度、
  // 「毛重」「体积」并成一列上下两行。Neo 版传 classic=false，走原样输出。
  const th = (extra = '') =>
    `px-3 py-2 ${classic ? 'whitespace-nowrap ' : ''}${extra}`.trim();
  const td = (extra = '') =>
    `px-3 py-2 ${classic ? 'whitespace-nowrap ' : ''}${extra}`.trim();

  const [quotes, setQuotes] = useState<Quotation[]>([]);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<QuoteDraft | null>(null);
  const [removing, setRemoving] = useState<Quotation | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ quotations: Quotation[] }>(
        '/api/erp/quotations',
      );
      setQuotes(res.quotations);
    } catch (err) {
      toast.error(errMsg(err, '加载报价单失败'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const goodsTotal = (draft: QuoteDraft) =>
    draft.lines.reduce(
      (s, l) => s + Number(l.qty || 0) * Number(l.unit_price || 0),
      0,
    );

  const draftWeight = (draft: QuoteDraft) =>
    draft.lines.reduce(
      (s, l) => s + Number(l.qty || 0) * quoteWeightKg(products, l.product_id),
      0,
    );

  const draftVolume = (draft: QuoteDraft) =>
    draft.lines.reduce(
      (s, l) => s + Number(l.qty || 0) * quoteVolumeM3(products, l.product_id),
      0,
    );

  // 让台账给整单现行价（新建未保存的报价单也能用）
  const repriceDraft = async (draft: QuoteDraft): Promise<QuoteDraft> => {
    const ids = Array.from(
      new Set(
        draft.lines.map((l) => l.product_id).filter((v): v is string => !!v),
      ),
    );
    if (ids.length === 0) return draft;
    const res = await api.post<{
      items: {
        product_id: string;
        has_price: boolean;
        unit_cost: number;
        cost_currency: string;
        unit_price: number;
      }[];
    }>('/api/erp/quotations/price-preview', {
      product_ids: ids,
      currency: draft.currency,
      exchange_rate: draft.exchange_rate,
      markup_percent: draft.markup_percent,
    });
    const byId = new Map(res.items.map((it) => [it.product_id, it]));
    let missing = 0;
    const lines = draft.lines.map((l) => {
      const it = l.product_id ? byId.get(l.product_id) : undefined;
      if (!it || !it.has_price) {
        if (l.product_id) missing += 1;
        return l;
      }
      return {
        ...l,
        unit_cost: it.unit_cost,
        cost_currency: it.cost_currency,
        unit_price: it.unit_price,
      };
    });
    if (missing) toast.warning(`${missing} 行没有现行供应商价格，请手工填单价`);
    else toast.success('已按供应商现行价格重算');
    return { ...draft, lines };
  };

  const openEdit = async (quote: Quotation) => {
    try {
      const res = await api.get<{ quotation: Quotation }>(
        `/api/erp/quotations/${quote.id}`,
      );
      const qt = res.quotation;
      setEditing({
        id: qt.id,
        quote_no: qt.quote_no,
        partner_id: qt.partner_id || '',
        quote_date: qt.quote_date || '',
        valid_until: qt.valid_until || '',
        incoterm: qt.incoterm || '',
        port_loading: qt.port_loading || '',
        port_destination: qt.port_destination || '',
        currency: qt.currency || 'USD',
        exchange_rate: Number(qt.exchange_rate ?? 7.2),
        markup_percent: Number(qt.markup_percent ?? 18),
        freight_amount: Number(qt.freight_amount ?? 0),
        payment_terms: qt.payment_terms || '',
        lead_time: qt.lead_time || '',
        status: qt.status || '草稿',
        notes: qt.notes || '',
        lines: (qt.lines || []).map((l) => ({ ...l })),
      });
    } catch (err) {
      toast.error(errMsg(err, '加载报价单失败'));
    }
  };

  const save = async () => {
    if (!editing) return;
    if (editing.lines.length === 0) {
      toast.error('报价至少需要一行明细');
      return;
    }
    setSaving(true);
    try {
      const body = {
        ...editing,
        lines: editing.lines.map((l) => ({
          product_id: l.product_id || null,
          product_name: l.product_name,
          qty: Number(l.qty || 0),
          unit_price: Number(l.unit_price || 0),
          unit: l.unit || '件',
        })),
      };
      // 手工价以编辑为准；只有「按台账重算」才用台账覆盖
      const payload = { ...body, apply_ledger: false };
      const res = editing.id
        ? await api.put<{ warnings?: string[] }>(`/api/erp/quotations/${editing.id}`, payload)
        : await api.post<{ warnings?: string[] }>('/api/erp/quotations', payload);
      toastWriteResult(res, '报价单已保存');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      const res = await api.delete<{ warnings?: string[] }>(`/api/erp/quotations/${removing.id}`);
      toastWriteResult(res, '已删除');
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  const repriceSaved = async (quote: Quotation) => {
    setBusyId(quote.id);
    try {
      const res = await api.post<{ quotation: Quotation; missing: string[] }>(
        `/api/erp/quotations/${quote.id}/reprice`,
        {},
      );
      toast.success(
        res.missing?.length
          ? `已重算，${res.missing.length} 行无现行价格`
          : '已按供应商现行价格重算',
      );
      load();
    } catch (err) {
      toast.error(errMsg(err, '重算失败'));
    } finally {
      setBusyId('');
    }
  };

  const convert = async (quote: Quotation) => {
    setBusyId(quote.id);
    try {
      const res = await api.post<{ order: Order }>(
        `/api/erp/quotations/${quote.id}/convert`,
        {},
      );
      toast.success(`已生成销售订单 ${res.order.order_no}`);
      load();
    } catch (err) {
      toast.error(errMsg(err, '转订单失败'));
    } finally {
      setBusyId('');
    }
  };

  const print = async (quote: Quotation) => {
    try {
      const res = await api.get<{ quotation: Quotation }>(
        `/api/erp/quotations/${quote.id}`,
      );
      if (!openQuotePrintWindow(res.quotation))
        toast.error('浏览器拦截了打印窗口，请允许弹出窗口后重试');
    } catch (err) {
      toast.error(errMsg(err, '加载报价单失败'));
    }
  };

  const exportCsv = async (quote: Quotation) => {
    try {
      await downloadFromUrl(
        `/api/erp/quotations/${quote.id}/export.csv`,
        `${quote.quote_no}.csv`,
      );
    } catch (err) {
      toast.error(errMsg(err, '导出失败'));
    }
  };

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return quotes;
    return quotes.filter(
      (t) =>
        t.quote_no.toLowerCase().includes(term) ||
        (t.partner_name || '').toLowerCase().includes(term),
    );
  }, [quotes, q]);

  const updateLine = (idx: number, patch: Partial<QuoteLine>) => {
    if (!editing) return;
    const lines = editing.lines.slice();
    lines[idx] = { ...lines[idx], ...patch };
    setEditing({ ...editing, lines });
  };

  const pickLineProduct = async (idx: number, productId: string) => {
    if (!editing) return;
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    updateLine(idx, {
      product_id: product.id,
      product_name: product.name,
      unit: product.unit || '件',
      spec_text: productSpecText(product),
    });
    try {
      const res = await api.post<{
        items: {
          product_id: string;
          has_price: boolean;
          unit_cost: number;
          cost_currency: string;
          unit_price: number;
        }[];
      }>('/api/erp/quotations/price-preview', {
        product_ids: [productId],
        currency: editing.currency,
        exchange_rate: editing.exchange_rate,
        markup_percent: editing.markup_percent,
      });
      const it = res.items?.[0];
      if (it?.has_price) {
        updateLine(idx, {
          unit_cost: it.unit_cost,
          cost_currency: it.cost_currency,
          unit_price: it.unit_price,
        });
      } else {
        toast.warning(`${product.name} 没有现行供应商价格，请手工填单价`);
      }
    } catch {
      // 取不到台账价时保留手工填单价的能力
    }
  };

  return (
    <div className="space-y-3 pt-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索报价单号 / 客户"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" onClick={() => setEditing({ ...EMPTY_QUOTE() })}>
          <Plus className="size-4 mr-1" />
          新建报价
        </Button>
      </div>

      <div className="text-xs text-muted-foreground">
        口径：报价按件；单价 = 供应商现行最低进价 × (1 + 加价率) ÷ 汇率（1
        报价币种 = N 人民币）。改了加价率/汇率后点「按台账重算」生效。
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Calculator}
          title="暂无报价单"
          description="点击右上角「新建报价」创建第一张报价单"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className={th()}>报价单号</th>
                <th
                  className={classic ? 'px-3 py-2 min-w-[150px]' : 'px-3 py-2'}
                >
                  客户
                </th>
                {classic ? (
                  <>
                    <th className={th()}>条款</th>
                    <th className={th()}>金额</th>
                    <th className={th()}>毛重 / 体积</th>
                  </>
                ) : (
                  <>
                    {/* 原型产品页 quoteLedger 外销报价台账 10 列 */}
                    <th className={th()}>报价日期</th>
                    <th className={th()}>有效期至</th>
                    <th className={th()}>币种汇率</th>
                    <th className={th()}>数量 / 单价</th>
                    <th className={th()}>金额</th>
                  </>
                )}
                <th className={th()}>状态</th>
                {!classic && <th className={th()}>来源备注</th>}
                <th className={th('text-right')}>操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((t) => {
                const canEdit = isAdmin || t.owner_user_id === userId;
                return (
                  <tr key={t.id} className="hover:bg-muted/30">
                    <td className={td('font-mono text-xs')}>
                      {t.quote_no}
                      <span className="block font-sans text-xs text-muted-foreground">
                        {classic
                          ? `${t.line_count ?? (t.lines?.length || 0)} 行`
                          : [t.incoterm, t.port_loading].filter(Boolean).join(' ') || '条款未填'}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-medium text-foreground">
                      {t.partner_name || '—'}
                    </td>
                    {classic ? (
                      <>
                        <td className={td('text-muted-foreground')}>
                          {[t.incoterm, t.port_loading].filter(Boolean).join(' ') || '—'}
                        </td>
                        <td className={td('tabular-nums')}>
                          {fmtMoney(t.total_amount, t.currency)}
                        </td>
                        <td className={td('tabular-nums')}>
                          {Number(t.total_gross_weight_kg || 0).toLocaleString(
                            'en-US',
                            { maximumFractionDigits: 1 },
                          )}{' '}
                          kg
                          <span className="block text-xs text-muted-foreground">
                            {Number(t.total_pack_volume_m3 || 0).toFixed(3)} m³
                          </span>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className={td('whitespace-nowrap tabular-nums')}>
                          {t.quote_date || '—'}
                        </td>
                        <td className={td('whitespace-nowrap tabular-nums')}>
                          {t.valid_until || '—'}
                        </td>
                        <td className={td('whitespace-nowrap tabular-nums')}>
                          {t.currency} @ {t.exchange_rate ?? '—'}
                        </td>
                        <td className={td('tabular-nums')}>
                          {t.line_count ?? (t.lines?.length || 0)} 项
                          <span className="block text-xs text-muted-foreground">
                            {fmtMoney(t.total_amount, t.currency)}
                          </span>
                        </td>
                        <td className={td('tabular-nums')}>
                          {fmtMoney(t.total_amount, t.currency)}
                        </td>
                      </>
                    )}
                    <td className={td()}>
                      <Badge
                        variant="outline"
                        className={QUOTE_STATUS_BADGE[t.status] || ''}
                      >
                        {t.status}
                      </Badge>
                    </td>
                    {!classic && (
                      <td className={td('max-w-[180px]')}>
                        <span className="block truncate" title={t.notes || ''}>
                          {t.notes || '—'}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          毛重 {Number(t.total_gross_weight_kg || 0).toLocaleString('en-US', { maximumFractionDigits: 1 })} kg · 体积 {Number(t.total_pack_volume_m3 || 0).toFixed(3)} m³
                        </span>
                      </td>
                    )}
                    <td className={td()}>
                      <div className="flex items-center justify-end gap-1">
                        {canEdit && !t.converted_order_id && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === t.id}
                            onClick={() => repriceSaved(t)}
                          >
                            <RefreshCw className="size-3.5 mr-1" />
                            重算
                          </Button>
                        )}
                        {canEdit && !t.converted_order_id && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === t.id}
                            onClick={() => convert(t)}
                          >
                            <ArrowRightLeft className="size-3.5 mr-1" />
                            转订单
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => print(t)}
                        >
                          <Printer className="size-3.5 mr-1" />
                          打印
                        </Button>
                        {/* 经典版：操作列排 6 个按钮要 362px，是整表超宽 119px 的唯一来源。
                            把「导出 CSV / 编辑 / 删除」收进「⋯」，操作列降到约 290px，
                            表格就能落进容器、不再横向滚动。Neo 版保持 6 个按钮原样。 */}
                        {classic ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                size="icon"
                                variant="ghost"
                                title="更多操作"
                              >
                                <MoreHorizontal className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => exportCsv(t)}>
                                导出 CSV
                              </DropdownMenuItem>
                              {canEdit && (
                                <DropdownMenuItem onSelect={() => openEdit(t)}>
                                  编辑
                                </DropdownMenuItem>
                              )}
                              {canEdit && !t.converted_order_id && (
                                <DropdownMenuItem
                                  onSelect={() => setRemoving(t)}
                                  className="text-destructive focus:text-destructive"
                                >
                                  删除
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : (
                          <>
                            <Button
                              size="icon"
                              variant="ghost"
                              title="导出 CSV"
                              onClick={() => exportCsv(t)}
                            >
                              <Download className="size-4" />
                            </Button>
                            {canEdit && (
                              <>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => openEdit(t)}
                                >
                                  <Pencil className="size-4" />
                                </Button>
                                {!t.converted_order_id && (
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    onClick={() => setRemoving(t)}
                                  >
                                    <Trash2 className="size-4 text-destructive" />
                                  </Button>
                                )}
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {/* 原型 quoteLedger 的 table-foot：条数 + 币种/汇率口径 */}
      {!classic && filtered.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          <span>当前显示 {filtered.length} 张报价单 · 按更新时间排序</span>
          <span>金额按报价币种展示，汇率仅供折算参考；毛重与体积见「来源备注」副行</span>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        {/* 注意：DialogContent 默认带 sm:max-w-lg，光写 max-w-4xl 在 ≥640px 会被它压掉，
            必须写成 sm:max-w-4xl 才能真正生效（否则弹窗被裁在 512px 宽）。
            Neo 版按「保持现状」口径，仍走原来的 max-w-4xl。 */}
        <DialogContent
          className={
            classic
              ? 'sm:max-w-4xl max-h-[90vh] overflow-y-auto'
              : 'max-w-4xl max-h-[90vh] overflow-y-auto'
          }
        >
          <DialogHeader>
            <DialogTitle>
              {editing?.id
                ? `编辑报价单 ${editing.quote_no || ''}`
                : '新建报价单'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div className="grid grid-cols-4 gap-3">
                <div>
                  <Label>客户</Label>
                  <Select
                    value={editing.partner_id}
                    onValueChange={(v) =>
                      setEditing({ ...editing, partner_id: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择客户" />
                    </SelectTrigger>
                    <SelectContent>
                      {partners.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>报价日期</Label>
                  <Input
                    type="date"
                    value={editing.quote_date}
                    onChange={(e) =>
                      setEditing({ ...editing, quote_date: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>有效期至</Label>
                  <Input
                    type="date"
                    value={editing.valid_until}
                    onChange={(e) =>
                      setEditing({ ...editing, valid_until: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>状态</Label>
                  <Select
                    value={editing.status}
                    onValueChange={(v) => setEditing({ ...editing, status: v })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {QUOTE_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-4 gap-3">
                <div>
                  <Label>贸易条款</Label>
                  <Select
                    value={editing.incoterm}
                    onValueChange={(v) =>
                      setEditing({ ...editing, incoterm: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {INCOTERMS.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>装货港</Label>
                  <Input
                    placeholder="Qingdao"
                    value={editing.port_loading}
                    onChange={(e) =>
                      setEditing({ ...editing, port_loading: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>目的港</Label>
                  <Input
                    placeholder="Hamburg"
                    value={editing.port_destination}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        port_destination: e.target.value,
                      })
                    }
                  />
                </div>
                <div>
                  <Label>币种</Label>
                  <Select
                    value={editing.currency}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cu) => (
                        <SelectItem key={cu} value={cu}>
                          {cu}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-4 gap-3">
                <div>
                  <Label>汇率（1 {editing.currency} = ? CNY）</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={editing.exchange_rate}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        exchange_rate: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div>
                  <Label>加价率 %</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={editing.markup_percent}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        markup_percent: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div>
                  <Label>运费（{editing.currency}）</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={editing.freight_amount}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        freight_amount: Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div>
                  <Label>交货期</Label>
                  <Input
                    placeholder="30 days after PO"
                    value={editing.lead_time}
                    onChange={(e) =>
                      setEditing({ ...editing, lead_time: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>付款条件</Label>
                  <Input
                    placeholder="30% T/T advance, balance against B/L copy"
                    value={editing.payment_terms}
                    onChange={(e) =>
                      setEditing({ ...editing, payment_terms: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>备注（显示在报价单上）</Label>
                  <Input
                    value={editing.notes}
                    onChange={(e) =>
                      setEditing({ ...editing, notes: e.target.value })
                    }
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <Label>明细（选产品自动带出台账价与规格）</Label>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () =>
                      setEditing(await repriceDraft(editing))
                    }
                  >
                    <RefreshCw className="size-3.5 mr-1" />
                    按台账重算
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setEditing({
                        ...editing,
                        lines: [
                          ...editing.lines,
                          {
                            product_id: null,
                            product_name: '',
                            qty: 1,
                            unit_price: 0,
                            unit: '件',
                          },
                        ],
                      })
                    }
                  >
                    <Plus className="size-3.5 mr-1" />
                    添加一行
                  </Button>
                </div>
              </div>
              {editing.lines.length === 0 ? (
                <p className="text-sm text-muted-foreground py-2">
                  暂无明细，点击「添加一行」
                </p>
              ) : (
                <div className="space-y-2">
                  {editing.lines.map((line, idx) => {
                    const weight =
                      Number(line.qty || 0) *
                      quoteWeightKg(products, line.product_id);
                    return (
                      <div
                        key={idx}
                        className="flex items-center gap-2 rounded-md border border-border p-2"
                      >
                        <Select
                          value={line.product_id || ''}
                          onValueChange={(v) => pickLineProduct(idx, v)}
                        >
                          <SelectTrigger className="w-52 shrink-0">
                            <SelectValue placeholder="选产品" />
                          </SelectTrigger>
                          <SelectContent>
                            {products.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          className="flex-1 min-w-0"
                          placeholder="品名"
                          value={line.product_name}
                          onChange={(e) =>
                            updateLine(idx, { product_name: e.target.value })
                          }
                        />
                        <Input
                          className="w-16 shrink-0"
                          type="number"
                          placeholder="数量"
                          value={line.qty}
                          onChange={(e) =>
                            updateLine(idx, { qty: Number(e.target.value) })
                          }
                        />
                        <Input
                          className="w-24 shrink-0"
                          type="number"
                          step="0.01"
                          title={`进价 ${line.unit_cost ?? 0} ${
                            line.cost_currency || 'CNY'
                          }`}
                          value={line.unit_price}
                          onChange={(e) =>
                            updateLine(idx, {
                              unit_price: Number(e.target.value),
                            })
                          }
                        />
                        <div
                          className="w-28 shrink-0 text-right text-sm text-muted-foreground"
                          title="行金额 / 折合毛重"
                        >
                          {fmtMoney(
                            Number(line.qty || 0) *
                              Number(line.unit_price || 0),
                            editing.currency,
                          )}
                          <div className="text-xs">{weight.toFixed(1)} kg</div>
                        </div>
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() =>
                            setEditing({
                              ...editing,
                              lines: editing.lines.filter((_, i) => i !== idx),
                            })
                          }
                        >
                          <X className="size-4" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="flex justify-end gap-6 text-sm font-medium text-foreground">
                <span>
                  总毛重：
                  {draftWeight(editing).toLocaleString('en-US', {
                    maximumFractionDigits: 1,
                  })}{' '}
                  kg
                </span>
                <span>总体积：{draftVolume(editing).toFixed(3)} m³</span>
                <span>
                  总计：
                  {fmtMoney(
                    goodsTotal(editing) + Number(editing.freight_amount || 0),
                    editing.currency,
                  )}
                </span>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存报价单'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除报价单</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除 {removing?.quote_no}
              ？明细行一并删除，不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 供应商价格台账 —— 价格表锚定供应商价格；价格梳理 = 追加新价 + 旧价封口
// ---------------------------------------------------------------------------

interface PriceDraft {
  old_price_id?: string;
  old_price?: number;
  product_id: string;
  partner_id: string;
  currency: string;
  unit_price: string;
  valid_from: string;
  valid_until: string;
  source: string;
  notes: string;
}

const EMPTY_PRICE = (): PriceDraft => ({
  product_id: '',
  partner_id: '',
  currency: 'CNY',
  unit_price: '',
  valid_from: new Date().toISOString().slice(0, 10),
  valid_until: '',
  source: '',
  notes: '',
});

function supplierPriceStatus(p: SupplierPrice): { label: string; cls: string } {
  const today = new Date().toISOString().slice(0, 10);
  if (p.valid_from && p.valid_from > today)
    return { label: '未生效', cls: 'bg-sky-100 text-sky-700' };
  if (p.valid_until && p.valid_until < today)
    return { label: '已失效', cls: 'bg-muted text-muted-foreground' };
  return { label: '现行', cls: 'bg-emerald-100 text-emerald-700' };
}

function dayBefore(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function SupplierPricesTab({
  partners,
  products,
  userId,
  isAdmin,
}: {
  partners: Partner[];
  products: Product[];
  userId: string;
  isAdmin: boolean;
}) {
  const [prices, setPrices] = useState<SupplierPrice[]>([]);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<PriceDraft | null>(null);
  const [removing, setRemoving] = useState<SupplierPrice | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ prices: SupplierPrice[] }>(
        '/api/erp/supplier-prices',
      );
      setPrices(res.prices);
    } catch (err) {
      toast.error(errMsg(err, '加载价格台账失败'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!editing) return;
    if (!editing.product_id) {
      toast.error('请选择产品');
      return;
    }
    if (!(Number(editing.unit_price) > 0)) {
      toast.error('单价必填且需大于 0');
      return;
    }
    setSaving(true);
    try {
      await api.post('/api/erp/supplier-prices', {
        product_id: editing.product_id,
        partner_id: editing.partner_id || null,
        currency: editing.currency,
        unit_price: Number(editing.unit_price),
        valid_from: editing.valid_from || null,
        valid_until: editing.valid_until || null,
        source: editing.source,
        notes: editing.notes,
      });
      // 价格梳理：给旧价封口（失效日 = 新价生效日前一天），保留完整价格史
      if (editing.old_price_id) {
        await api.put(`/api/erp/supplier-prices/${editing.old_price_id}`, {
          valid_until: dayBefore(editing.valid_from),
        });
      }
      toast.success('价格已记录');
      setEditing(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await api.delete(`/api/erp/supplier-prices/${removing.id}`);
      toast.success('已删除');
      setRemoving(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, '删除失败'));
    }
  };

  // Odoo 价格表接口只回 partner_id / product_id，**不回名称**（2026-11-22 实测），
  // 直接用会整列显示「—」。供应商与产品本页已加载，按 id 本地回填。
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const partnerById = useMemo(() => new Map(partners.map((p) => [p.id, p])), [partners]);
  // Odoo 的 spec 是富文本（`<p>…</p>`），直接塞进表格会露出标签
  const plain = (v?: string | null) =>
    (v || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const rows = useMemo(
    () =>
      prices.map((p) => {
        const prod = p.product_id ? productById.get(p.product_id) : undefined;
        const part = p.partner_id ? partnerById.get(p.partner_id) : undefined;
        return {
          ...p,
          product_name: p.product_name || prod?.name || '',
          product_sku: p.product_sku || p.sku || prod?.sku || '',
          spec_text: plain(p.spec_text) || plain(prod?.spec) || '',
          partner_name: p.partner_name || part?.name || '',
        };
      }),
    [prices, productById, partnerById],
  );

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter(
      (p) =>
        (p.product_name || '').toLowerCase().includes(term) ||
        (p.partner_name || '').toLowerCase().includes(term) ||
        (p.spec_text || '').toLowerCase().includes(term),
    );
  }, [rows, q]);

  return (
    <div className="space-y-3 pt-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索产品 / 供应商 / 规格"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" onClick={() => setEditing({ ...EMPTY_PRICE() })}>
          <Plus className="size-4 mr-1" />
          录入价格
        </Button>
      </div>

      <div className="text-xs text-muted-foreground">
        价格表锚定供应商：报价取「现行」最低进价。调价不要改旧记录 ——
        点行上的「调价」录入新价，系统自动把旧价封口保留历史，报价可追溯。
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Coins}
          title="暂无价格记录"
          description="点击右上角「录入价格」登记供应商报价"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2">产品</th>
                <th className="px-3 py-2">供应商</th>
                <th className="px-3 py-2">规格</th>
                <th className="px-3 py-2">单价</th>
                <th className="px-3 py-2">生效期</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">来源</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((p) => {
                const st = supplierPriceStatus(p);
                const canEdit = isAdmin || p.owner_user_id === userId;
                return (
                  <tr key={p.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2">
                      <div className="font-medium text-foreground">
                        {p.product_name || '—'}
                      </div>
                      <div className="text-xs font-mono text-muted-foreground">
                        {p.product_sku || ''}
                      </div>
                    </td>
                    <td className="px-3 py-2">{p.partner_name || '—'}</td>
                    <td className="max-w-[220px] px-3 py-2 text-muted-foreground">
                      <div className="truncate" title={p.spec_text || undefined}>
                        {p.spec_text || '—'}
                      </div>
                    </td>
                    <td className="px-3 py-2 tabular-nums">
                      {fmtMoney(p.unit_price, p.currency)}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {p.valid_from || '即日'} ~ {p.valid_until || '长期'}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant="outline" className={st.cls}>
                        {st.label}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {p.source || '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1">
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setEditing({
                                old_price_id: p.id,
                                old_price: p.unit_price,
                                product_id: p.product_id || '',
                                partner_id: p.partner_id || '',
                                currency: p.currency || 'CNY',
                                unit_price: '',
                                valid_from: new Date()
                                  .toISOString()
                                  .slice(0, 10),
                                valid_until: '',
                                source: p.source || '',
                                notes: '',
                              })
                            }
                          >
                            调价
                          </Button>
                        )}
                        {canEdit && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setRemoving(p)}
                          >
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={!!editing}
        onOpenChange={(open) => !open && setEditing(null)}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing?.old_price_id
                ? `调价（现行价 ${editing.old_price} ${editing.currency} 将封口留档）`
                : '录入供应商价格'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div>
                <Label>产品 *</Label>
                <Select
                  value={editing.product_id}
                  onValueChange={(v) =>
                    setEditing({ ...editing, product_id: v })
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择产品" />
                  </SelectTrigger>
                  <SelectContent>
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}（{p.sku}）
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>供应商</Label>
                <Select
                  value={editing.partner_id}
                  onValueChange={(v) =>
                    setEditing({ ...editing, partner_id: v })
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择供应商（可空）" />
                  </SelectTrigger>
                  <SelectContent>
                    {partners
                      .filter((p) => p.partner_type.includes('供应商'))
                      .map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>币种</Label>
                  <Select
                    value={editing.currency}
                    onValueChange={(v) =>
                      setEditing({ ...editing, currency: v })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((cu) => (
                        <SelectItem key={cu} value={cu}>
                          {cu}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>单价（按件）*</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={editing.unit_price}
                    onChange={(e) =>
                      setEditing({ ...editing, unit_price: e.target.value })
                    }
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>生效日</Label>
                  <Input
                    type="date"
                    value={editing.valid_from}
                    onChange={(e) =>
                      setEditing({ ...editing, valid_from: e.target.value })
                    }
                  />
                </div>
                <div>
                  <Label>失效日（可空 = 长期）</Label>
                  <Input
                    type="date"
                    value={editing.valid_until}
                    onChange={(e) =>
                      setEditing({ ...editing, valid_until: e.target.value })
                    }
                  />
                </div>
              </div>
              <div>
                <Label>来源（报价单号 / 询价记录）</Label>
                <Input
                  value={editing.source}
                  onChange={(e) =>
                    setEditing({ ...editing, source: e.target.value })
                  }
                />
              </div>
              <div>
                <Label>备注</Label>
                <Input
                  value={editing.notes}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除价格记录</AlertDialogTitle>
            <AlertDialogDescription>
              删除后报价将取不到该进价。确定删除该条价格记录？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// 排产单 / 入库单（2026-11-05，演示脚本 B 方案）
//
// 数据源：Odoo `mrp.production` / `stock.picking`（只读）。
// 为什么只读：车间执行（开工/报工/完工）在产线侧，本平台只负责「看清状态 + 催单」。
// 演示里说的是「AI 生成排产单并通知车间」，落点是 Odoo 单据 + 平台可查，不改车间作业方式。
// ══════════════════════════════════════════════════════════════════════════

interface MfgRow {
  id: string;
  order_no: string;
  product: string;
  product_sku: string;
  qty: number;
  uom: string;
  state: string;
  state_label: string;
  date_start: string;
  date_finished: string;
  date_deadline: string;
  qty_produced: number;
  origin: string;
  archived: boolean;
}

interface MfgAlertRow {
  id: string;
  order_no: string;
  product: string;
  message: string;
  level: 'chase' | 'pack' | 'overdue';
  days_left: number;
  overdue_days: number;
}

interface PickingRowUi {
  id: string;
  order_no: string;
  partner: string;
  picking_type: string;
  direction: 'incoming' | 'outgoing' | 'internal';
  state: string;
  state_label: string;
  scheduled_date: string;
  date_done: string;
  origin: string;
}

/** 排产单状态徽章：生产中/待生产给强调色，已完成给中性色，不假装认识未知状态。 */
function mfgBadgeClass(state: string): string {
  switch (state) {
    case 'progress':
      return 'bg-emerald-100 text-emerald-700';
    case 'confirmed':
      return 'bg-amber-100 text-amber-800';
    case 'done':
      return 'bg-muted text-muted-foreground';
    case 'draft':
      return 'bg-slate-100 text-slate-700';
    default:
      return 'bg-muted text-muted-foreground';
  }
}

function ManufacturingTab() {
  const [rows, setRows] = useState<MfgRow[]>([]);
  const [alerts, setAlerts] = useState<MfgAlertRow[]>([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    order_no: string;
    product: string;
    qty: number;
    uom: string;
    state: string;
    qty_produced: number;
    date_start: string;
    date_finished: string;
    date_deadline: string;
    origin: string;
    components: Array<{ product: string; product_sku: string; qty: number; uom: string }>;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, alertRes] = await Promise.all([
        api.get<{ manufacturing: MfgRow[] }>(
          `/api/erp/manufacturing${q ? `?q=${encodeURIComponent(q)}` : ''}`,
        ),
        api.get<{ alerts: MfgAlertRow[] }>('/api/erp/manufacturing/alerts'),
      ]);
      setRows(listRes.manufacturing);
      setAlerts(alertRes.alerts);
      setErr(null);
    } catch (e) {
      setErr(errMsg(e, '加载排产单失败'));
    } finally {
      setLoading(false);
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = async (r: MfgRow) => {
    try {
      const res = await api.get<{ manufacturing: NonNullable<typeof detail> }>(
        `/api/erp/manufacturing/${encodeURIComponent(r.id)}`,
      );
      setDetail(res.manufacturing);
    } catch (e) {
      toast.error(errMsg(e, '加载排产明细失败'));
    }
  };

  return (
    <div className="space-y-3 pt-3">
      {alerts.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
          <div className="mb-1.5 flex items-center gap-2 text-sm font-medium text-amber-900">
            <RefreshCw className="size-4" />
            交货期预警 {alerts.length} 条
          </div>
          <ul className="space-y-1 text-xs text-amber-800">
            {alerts.slice(0, 5).map((a) => (
              <li key={`${a.id}-${a.level}`} className="flex items-start gap-1.5">
                <span
                  className={
                    a.level === 'overdue'
                      ? 'mt-1 size-1.5 shrink-0 rounded-full bg-red-600'
                      : 'mt-1 size-1.5 shrink-0 rounded-full bg-amber-500'
                  }
                />
                <span>
                  <span className="font-mono">{a.order_no}</span>
                  {' · '}
                  {a.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 阶段标签 + 工单列表/排产视图切换（原型 manufacturingPage；按交期排序说明保留） */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-2.5">
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          {['全部工单', '待开工', '生产中', '待质检', '已完工'].map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === '全部工单'}
              onClick={() => { if (s !== '全部工单') toast.info('工单阶段字段未接入，暂无法按阶段筛选'); }}
              className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                s === '全部工单'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="inline-flex overflow-hidden rounded-lg border border-border">
          <button type="button" aria-pressed className="bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground">工单列表</button>
          <button type="button" onClick={() => toast.info('排产视图接口待开发')} className="bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">排产视图</button>
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground">按交期排序</span>
      </div>
      <div className="flex items-center gap-2">
        <div className="relative max-w-sm flex-1">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索排产单号"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Button size="sm" variant="outline" onClick={() => toast.info('导出计划：后端接口待开发')}>
          <Download className="mr-1 size-4" />
          导出计划
        </Button>
        <Button size="sm" variant="outline" onClick={() => toast.info('新建工单接口待开发')}>
          <Plus className="mr-1 size-4" />
          新建工单
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void load()}>
          <RefreshCw className="mr-1 size-4" />
          刷新
        </Button>
      </div>

      {err && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {err}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-muted-foreground">
            <tr>
              {/* 原型 manufacturingPage 10 列；无物料/负责人字段 → 占位，进度/关联订单算真值 */}
              <th className="px-3 py-2">工单</th>
              <th className="px-3 py-2">产品</th>
              <th className="px-3 py-2 text-right">数量</th>
              <th className="px-3 py-2">关联订单</th>
              <th className="px-3 py-2">物料</th>
              <th className="px-3 py-2">进度</th>
              <th className="px-3 py-2">交期</th>
              <th className="px-3 py-2">负责人</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading && rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                  加载中…
                </td>
              </tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                  暂无排产单
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr
                key={r.id}
                className="cursor-pointer hover:bg-muted/30"
                onClick={() => void openDetail(r)}
              >
                <td className="px-3 py-2 font-mono text-xs">
                  {r.order_no}
                  {r.archived && (
                    <span className="ml-1.5 rounded bg-muted px-1 text-[10px] text-muted-foreground">
                      归档
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <div className="font-medium text-foreground">{r.product}</div>
                  {r.product_sku && (
                    <div className="font-mono text-[11px] text-muted-foreground">{r.product_sku}</div>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {r.qty} {r.uom}
                </td>
                {/* 4 关联订单（origin 真值） */}
                <td className="max-w-[180px] truncate px-3 py-2 text-xs text-muted-foreground">
                  {r.origin || '—'}
                </td>
                {/* 5 物料：模型无字段 → 占位 */}
                <td className="px-3 py-2 text-muted-foreground">—</td>
                {/* 6 进度：qty_produced/qty 算真值 */}
                <td className="px-3 py-2">
                  {r.qty > 0 ? (
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                        <div
                          className={r.qty_produced / r.qty >= 0.9 ? 'h-full bg-success' : 'h-full bg-bronze-400'}
                          style={{ width: `${Math.min(100, Math.round((r.qty_produced / r.qty) * 100))}%` }}
                        />
                      </div>
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {Math.round((r.qty_produced / r.qty) * 100)}%
                      </span>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3 py-2 tabular-nums">{r.date_deadline || '—'}</td>
                {/* 8 负责人：模型无字段 → 占位 */}
                <td className="px-3 py-2 text-muted-foreground">—</td>
                <td className="px-3 py-2">
                  <span
                    className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] ${mfgBadgeClass(
                      r.state,
                    )}`}
                  >
                    {r.state_label}
                  </span>
                </td>
                {/* 10 操作：详情（整行点击已能开 drawer，这里补显式入口对齐原型） */}
                <td className="px-3 py-2 text-right">
                  <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); void openDetail(r); }}>
                    详情
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={!!detail} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>排产单 {detail?.order_no}</DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                <div>
                  <span className="text-muted-foreground">产品：</span>
                  {detail.product}
                </div>
                <div>
                  <span className="text-muted-foreground">数量：</span>
                  {detail.qty} {detail.uom}
                </div>
                <div>
                  <span className="text-muted-foreground">已完工：</span>
                  {detail.qty_produced}
                </div>
                <div>
                  <span className="text-muted-foreground">来源单：</span>
                  {detail.origin || '—'}
                </div>
                <div>
                  <span className="text-muted-foreground">计划开工：</span>
                  {detail.date_start || '—'}
                </div>
                <div>
                  <span className="text-muted-foreground">承诺交期：</span>
                  {detail.date_deadline || '—'}
                </div>
              </div>

              <div>
                <div className="mb-1 text-muted-foreground">投料明细（BOM 组件）</div>
                {detail.components.length === 0 ? (
                  <div className="text-xs text-muted-foreground">该排产单没有登记组件</div>
                ) : (
                  <div className="overflow-hidden rounded border border-border">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/50 text-left text-muted-foreground">
                        <tr>
                          <th className="px-2 py-1.5">SKU</th>
                          <th className="px-2 py-1.5">物料</th>
                          <th className="px-2 py-1.5 text-right">用量</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {detail.components.map((c, i) => (
                          <tr key={`${c.product_sku}-${i}`}>
                            <td className="px-2 py-1.5 font-mono">{c.product_sku || '—'}</td>
                            <td className="px-2 py-1.5">{c.product}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">
                              {c.qty} {c.uom}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDetail(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PickingsTab() {
  const [rows, setRows] = useState<PickingRowUi[]>([]);
  const [dir, setDir] = useState<'incoming' | 'outgoing' | 'all'>('incoming');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{ pickings: PickingRowUi[] }>(
        `/api/erp/pickings?direction=${dir}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      );
      setRows(res.pickings);
    } catch (e) {
      toast.error(errMsg(e, '加载入库单失败'));
    } finally {
      setLoading(false);
    }
  }, [dir, q]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative max-w-xs flex-1">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="搜索单据号 / 来源单"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="flex gap-1">
          {(
            [
              { key: 'incoming', label: '入库' },
              { key: 'outgoing', label: '出库' },
              { key: 'all', label: '全部' },
            ] as const
          ).map((it) => (
            <Button
              key={it.key}
              size="sm"
              variant={dir === it.key ? 'default' : 'outline'}
              onClick={() => setDir(it.key)}
            >
              {it.label}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          <RefreshCw className="mr-1 size-4" />
          刷新
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-muted-foreground">
            <tr>
              <th className="px-3 py-2">单据号</th>
              <th className="px-3 py-2">类型</th>
              <th className="px-3 py-2">供应商 / 客户</th>
              <th className="px-3 py-2">计划日期</th>
              <th className="px-3 py-2">完成日期</th>
              <th className="px-3 py-2">来源单</th>
              <th className="px-3 py-2">状态</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading && rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                  加载中…
                </td>
              </tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                  暂无单据
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-muted/30">
                <td className="px-3 py-2 font-mono text-xs">{r.order_no}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground">{r.picking_type}</td>
                <td className="px-3 py-2">{r.partner || '—'}</td>
                <td className="px-3 py-2 tabular-nums">{r.scheduled_date || '—'}</td>
                <td className="px-3 py-2 tabular-nums text-muted-foreground">
                  {r.date_done || '—'}
                </td>
                <td className="max-w-[160px] truncate px-3 py-2 text-xs text-muted-foreground">
                  {r.origin || '—'}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] ${
                      r.state === 'done'
                        ? 'bg-muted text-muted-foreground'
                        : r.state === 'assigned'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {r.state_label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
