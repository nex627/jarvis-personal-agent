// HC-OWN ──────────────────────────────────────────────────────────────────
// 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-ARCH-01（WorkHub 融合 M1·D 方案 L4）
// 用途: 对话内结构化业务卡片（替代纯 markdown 表格）—— 订单/工单/调拨卡，
//       「确认订单」等按钮**直接发送消息**（走对话流，审计在工具侧）。
// 数据: 引擎在 agent 回复定稿时抽取正文里的 ```wh-card 围栏，写入
//       channel_context.bizCard（见 src/web.ts extractBizCards）
// 设计: docs/workhub-integration/01-INTERACTION-SPEC.md §5（L4 卡片）
// ──────────────────────────────────────────────────────────────────────────
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { getBizDetail, type PurchaseDetail } from '@/services/bizDetail';
import { downloadXlsx } from '@/utils/xlsx-lite';
import { rfqFileName, rfqSheetFromCard, rfqSheetFromDetail } from '@/utils/export-rfq';

import { useChatStore } from '../../stores/chat';
import { useSideDock } from '../../stores/sideDock';
import { useResourcePanelStore } from '../../stores/resource-panel';

export interface BizCardEntry {
  tool: string;
  data: Record<string, unknown>;
  actions?: { label: string; message: string }[];
}

export type CardKind =
  | 'sale'
  | 'mo'
  | 'picking'
  | 'product'
  | 'partner'
  | 'bom'
  | 'routing'
  | 'rfq'
  | 'po'
  | 'invoice'
  | 'lead'
  | 'buyer'
  | 'quote'
  | 'expense'
  | 'ticket'
  | 'employee'
  | 'leave'
  | 'qcorder'
  | 'qcline'
  /**
   * 通用单据卡（2026-11-06）：Odoo 任意模型的写操作回执。
   * 布局与其它 kind 相同（标题 + 徽章 + 两列 rows），只是没有专属图标语义。
   * 🔴 有了它，引擎侧就不必为每个新模型加 kind。
   */
  | 'record';

/** 渲染用的规范化卡片（模型直给 / 由工具数据推断，两种来源收敛到同一形状）。 */
export interface RenderedCard {
  kind: CardKind;
  name: string;
  title: string;
  badge: string;
  badgeTone: 'amber' | 'green' | 'blue' | 'red';
  rows: [string, string][];
  editable: boolean;
  /**
   * 机器可读的业务主键（buyer=海关画像 id，lead=CRM 客户 id）。
   *
   * 🔴 为什么不能只用 name 查详情：海关买家的唯一键是 (名称, 国家)，
   *    同名不同国是真实存在的（同一集团在不同国家有法人）。用名字查会串。
   *    有 ref 就用 ref，没有才回落到 name。
   */
  ref?: string;
  /**
   * true = 这张卡没有可查的详情（例如海关买家：数据在海关库，不是 Odoo 单据）。
   * 🔴 必须能透传：否则按钮照样渲染、点下去 400，用户以为系统坏了。
   */
  noDetail?: boolean;
  /**
   * true = **预演卡**：这是"将要做什么"的计划，系统里还没有发生任何变化。
   * 渲染差异：虚线边框 + ⏳待确认徽章 + 「确认执行 / 取消」。
   * 🔴 预演卡**不给「查看详情」**——单据还不存在，点下去必然 502。
   */
  pending?: boolean;
}

/** 与引擎 BIZ_CARD_KINDS、详情面板保持一致。改动要三处一起改。 */
const CARD_KINDS: CardKind[] = [
  'sale', 'mo', 'picking', 'product', 'partner', 'bom', 'routing', 'rfq', 'po', 'invoice',
  'lead', 'buyer', 'quote', 'expense', 'ticket', 'employee', 'leave', 'qcorder', 'qcline',
  'record',
];

/**
 * 🔴 2026-10-17：8 类**全部**有真实详情接口（ai-odoo-tools /api/odoo/detail/:kind）。
 * 此前只有 sale/mo/picking 三类，其余点「看详情」是**发一句话让模型现查** ——
 * 既白烧 token，答案还来自对话上下文而不是系统。这类假按钮一律不许再有。
 *
 * `buyer` 不在其中：海关买家不是 Odoo 单据，详情走引擎 /api/internal/customs。
 * 见 bizDetail.ts 的 buyer 分支。
 *
 * 🔴 2026-11-06：`record`（通用单据卡）**没有**详情接口 —— 它是任意模型的写操作
 *    回执，引擎不知道拿哪个 detail 路由去查。放进列表会渲染出一个点下去必然 502
 *    的按钮，所以这里显式用 `Exclude<…,'record'>` 卡住类型。
 */
const DETAIL_KINDS: Array<Exclude<CardKind, 'record'>> = [
  ...CARD_KINDS.filter((k): k is Exclude<CardKind, 'record'> => k !== 'record'),
];

const BADGE_TONE_CLS: Record<RenderedCard['badgeTone'], string> = {
  amber: 'bg-amber-50 text-amber-700 ring-amber-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  blue: 'bg-sky-50 text-sky-700 ring-sky-200',
  red: 'bg-rose-50 text-rose-700 ring-rose-200',
};

const KIND_META: Record<CardKind, { icon: string; label: string; title: string }> = {
  sale: { icon: '📋', label: '销售订单', title: '销售订单' },
  mo: { icon: '🏭', label: '生产工单', title: '生产工单' },
  picking: { icon: '🚚', label: '调拨单', title: '调拨单' },
  product: { icon: '📦', label: '物料档案', title: '成品建档' },
  partner: { icon: '👥', label: '往来单位', title: '客户/供应商' },
  bom: { icon: '🧾', label: '物料清单', title: '物料清单' },
  routing: { icon: '⚙️', label: '工艺路线', title: '工艺路线' },
  rfq: { icon: '📨', label: '询价单', title: '询价单' },
  po: { icon: '📥', label: '采购单', title: '采购单' },
  invoice: { icon: '💰', label: '发票', title: '发票' },
  lead: { icon: '🎯', label: '线索/商机', title: '线索商机' },
  buyer: { icon: '🌍', label: '潜在客户', title: '海关买家' },
  quote: { icon: '🧮', label: '报价单', title: '报价单' },
  expense: { icon: '🧾', label: '报销单', title: '报销单' },
  ticket: { icon: '🛠️', label: '售后工单', title: '售后工单' },
  employee: { icon: '🧑‍💼', label: '员工档案', title: '员工档案' },
  leave: { icon: '🏖️', label: '请假单', title: '请假单' },
  qcorder: { icon: '🔍', label: '质检单', title: '质检单' },
  qcline: { icon: '📐', label: '检验项', title: '检验项' },
  record: { icon: '🗂️', label: '业务单据', title: '业务单据' },
};

/**
 * 兜底元数据。
 * 🔴 引擎以后加新 kind 时，老前端不该因为 `KIND_META[kind]` 是 undefined 而白屏 ——
 *    一张不认识的卡退化成通用样式，比整块消息渲染不出来好得多。
 */
const FALLBACK_META = { icon: '🗂️', label: '业务单据', title: '业务单据' };
const metaOf = (kind: CardKind) => KIND_META[kind] ?? FALLBACK_META;

/**
 * 卡片直给（wh-card 围栏 / 工具回执）——kind/name 必填，rows 可空。
 * 工具回执只给「身份 + 状态 + 关键几行」，所以**不再因为 rows 为空就丢弃**：
 * 有 name 就能渲染，明细由用户点按钮现查。
 */
function directCard(data: Record<string, unknown>): RenderedCard | null {
  const kind = str(data.kind);
  if (!kind || !CARD_KINDS.includes(kind as CardKind)) return null;
  const name = str(data.name);
  if (!name) return null;
  const rows = Array.isArray(data.rows)
    ? (data.rows as unknown[])
        .map((r) => (Array.isArray(r) && r.length >= 2 ? [str(r[0]) ?? '', str(r[1]) ?? ''] : null))
        .filter((r): r is [string, string] => r !== null)
    : [];
  const meta = metaOf(kind as CardKind);
  const rawTone = data.badgeTone ?? data.badgeCls ?? data.tone;
  const badgeTone: RenderedCard['badgeTone'] =
    rawTone === 'green' || rawTone === 'blue' || rawTone === 'red' ? rawTone : 'amber';
  return {
    kind: kind as CardKind,
    name,
    title: str(data.title) ?? `${meta.icon} ${meta.title}`,
    badge: str(data.badge) ?? '已创建',
    badgeTone,
    rows,
    editable: data.editable === true,
    pending: data.pending === true,
    ...(str(data.ref) ? { ref: str(data.ref)! } : {}),
    ...(data.noDetail === true ? { noDetail: true } : {}),
  };
}

function saleCard(data: Record<string, unknown>): RenderedCard {
  const order = str(data.order) ?? '—';
  const state = str(data.state) ?? 'draft';
  const confirmed = state === 'sale' || data.already_confirmed === true;
  return {
    kind: 'sale',
    name: order,
    title: confirmed ? '销售订单已确认' : '销售订单已创建（草稿）',
    badge: confirmed ? '已确认' : '待确认',
    badgeTone: confirmed ? 'green' : 'amber',
    rows: [
      ['客户', str(data.customer ?? data.partner) ?? '—'],
      ['产品', str(data.product) ?? '—'],
      ['数量', str(data.qty) ? `×${data.qty}` : '—'],
      ['金额', money(data.amount ?? data.total ?? data.amount_total, data.currency)],
    ] as [string, string][],
    editable: !confirmed,
  };
}

function moCard(data: Record<string, unknown>): RenderedCard {
  const mo = str(data.mo) ?? '—';
  return {
    kind: 'mo',
    name: mo,
    title: '生产工单已创建（草稿）',
    badge: '排产中',
    badgeTone: 'blue',
    rows: [
      ['产品', str(data.product) ?? '—'],
      ['数量', str(data.qty) ? `×${data.qty}` : '—'],
      ...(str(data.order) ? [['来源订单', str(data.order)!]] : []),
    ] as [string, string][],
    editable: false,
  };
}

/** 首选模型直给（data.kind）；否则按工具/字段推断（legacy 兼容）。 */
export function pickCard(entry: BizCardEntry): RenderedCard | null {
  const { tool, data } = entry;
  const direct = directCard(data);
  if (direct) return direct;
  if (/confirm/.test(tool) || str(data.order)?.startsWith('S')) return saleCard(data);
  if (str(data.mo)) return moCard(data);
  if (/production/.test(tool)) return moCard(data);
  if (/sale_order/.test(tool)) return saleCard(data);
  return null;
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);
/** 货币代码 → 符号。原实现「非 USD 一律 ¥」，EUR/GBP 会被错误标成人民币。 */
const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  CNY: '¥',
  RMB: '¥',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  HKD: 'HK$',
  TWD: 'NT$',
};
const money = (v: unknown, cur?: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '0'));
  if (Number.isNaN(n)) return String(v ?? '—');
  const code = String(cur ?? 'CNY').toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code] ?? code;
  return `${symbol}${n.toLocaleString('zh-CN')}`;
};

export function BizCardView({ entry, chatJid }: { entry: BizCardEntry; chatJid?: string }) {
  const card = pickCard(entry);
  const openDetail = useSideDock((s) => s.openDetail);
  const openResourcePanel = useResourcePanelStore((s) => s.openPanel);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const currentGroup = useChatStore((s) => s.currentGroup);
  const [sent, setSent] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** 预演卡的「取消」纯本地：不发消息（发了就是白烧一次 token 去说"好的我不执行"） */
  const [cancelled, setCancelled] = useState(false);
  if (!card) return null;
  const kind = card.kind;
  const meta = metaOf(kind);

  const fire = (label: string, message: string) => {
    // 发送后标记该按钮已点（防重复）；消息走正常对话流
    if (sent) return;
    /**
     * 🔴 2026-10-25 修复：「点了没反应」。
     *
     * 旧实现 `currentGroup || entry.data.__chatJid || 'web:main'`：
     * `currentGroup` 只在侧边栏/ChatPage 调 `selectGroup` 时才有值，而**工作台 V5**
     * 用 `<ChatView groupJid=… />` 直接渲染、从不调 selectGroup ⇒ 这里恒为 null
     * ⇒ 静默落到 `web:main`。实测证据（本地库）：预演卡消息在
     * `web:b0b16c2f…`，点「确认执行」后用户消息却落在 `web:main`，被首页的
     * 财务对账智能体接走并回了一句「法兰建档不在财务对账岗位功能范围内」——
     * 当前会话自然什么都没有，看着就是死按钮。
     *
     * 现在：**以这条消息自己所属的会话为准**（MessageBubble 传的 message.chat_jid）。
     * 拿不到 jid 就明说，绝不猜一个会话把消息发出去。
     */
    const jid =
      chatJid ||
      currentGroup ||
      (typeof entry.data.__chatJid === 'string' ? entry.data.__chatJid : '');
    if (!jid) {
      setErr('没有会话标识，无法发送（请刷新页面后重试）');
      return;
    }
    setErr(null);
    setSent(label);
    void sendMessage(jid, message).then((ok) => {
      // 失败要把按钮退回去：停在「✓ 已确认」会让人以为真的执行了。
      if (!ok) {
        setSent(null);
        setErr('消息发送失败，可重新点一次');
      }
    });
  };

  /** 预演卡（计划，未落库）——渲染与按钮都按它分支 */
  const pending = card.pending === true;

  /**
   * 🔴 2026-10-31（D-049）：「导出 Excel」。
   *
   * 导的是**明细**，不是卡片那 4 行摘要 —— 拿去给采购用，没明细等于没导。
   * 数据来源与「查看详情」同一个实时接口（`getBizDetail`），保证导出与看到的详情一致。
   *
   * 兼容老消息：D-047 修复前，拆单卡把多张单糊成一个名字「P00065 / P00066」。
   * 这种名字直接查详情必然 404，所以按 ` / ` 拆开**一单一张工作表**分别查；
   * 全都查不到才回落到卡片摘要，并在表里写明"不是完整单据"——不做假账。
   */
  const [exporting, setExporting] = useState(false);
  const exportable = kind === 'rfq' && !pending;

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setErr(null);
    try {
      const names = String(card.name)
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      const sheets = [];
      const failed: string[] = [];

      for (const nm of names.length ? names : [String(card.name)]) {
        try {
          const d = (await getBizDetail('rfq', nm)) as PurchaseDetail;
          sheets.push(rfqSheetFromDetail(d, names.length > 1 ? `单号 ${nm}` : ''));
        } catch (e) {
          failed.push(nm);
          sheets.push(
            rfqSheetFromCard(
              nm,
              (card.rows ?? []) as [string, string][],
              e instanceof Error ? e.message : '接口返回异常',
            ),
          );
        }
      }

      downloadXlsx(sheets, rfqFileName(card.name));
      toast.success(
        failed.length === 0
          ? `已导出 ${names.length || 1} 张询价单`
          : `已导出，但 ${failed.join('、')} 只有摘要（未取到明细）`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : '未知错误';
      setErr(`导出失败：${msg}`);
      toast.error(`导出失败：${msg}`);
    } finally {
      setExporting(false);
    }
  };

  const actions = entry.actions?.length
    ? entry.actions
    : pending
      ? [] // 预演卡由下方「确认执行 / 取消」接管，不混入结果卡的后续动作
      : cardDefaults(card);

  // 详情：所有 kind 都打开右侧面板（现场查接口，零 token）。
  // 只有面板真支持时才渲染按钮——**不做"看起来一样但其实是发消息"的假按钮**。
  //
  // `noDetail`：批量/汇总类卡片（「批量确认 3 张」这种）没有单一单据可查，
  // 由工具侧显式标出来，避免渲染一个点下去必然 502 的按钮。
  // `pending`：预演卡连单据都还没创建，查详情必然 502 ⇒ 同样不给。
  const canDetail = !pending
    && DETAIL_KINDS.includes(kind as Exclude<CardKind, 'record'>)
    && entry.data.noDetail !== true
    && card.noDetail !== true;
  /** 只有 canDetail 为真时才用（record 已在 DETAIL_KINDS 里被排除）。 */
  const panelKind = kind as Exclude<CardKind, 'record'>;

  return (
    <div
      className={
        pending
          ? 'my-3 w-full max-w-[26rem] overflow-hidden rounded-2xl border-2 border-dashed border-amber-300 bg-amber-50/40 dark:border-amber-700/60 dark:bg-amber-950/20'
          : 'my-3 w-full max-w-[26rem] overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.06),0_4px_12px_rgba(0,0,0,0.04)] dark:border-gray-700/60 dark:bg-gray-900'
      }
      data-biz-card={kind}
      data-biz-card-name={card.name}
      data-biz-card-pending={pending ? '1' : undefined}
    >
      {/* 头部：单据类型 + 单号 + 状态徽章。
          模型直给的 title 往往自带 emoji 前缀（如「📋 销售订单已创建（草稿）」），
          而组件左侧已渲染 meta.icon ⇒ 去掉 title 开头的 emoji，避免双图标。 */}
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-2.5 dark:border-gray-800">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden className="text-base leading-none">{meta.icon}</span>
          <span className="truncate text-[13px] font-semibold text-gray-900 dark:text-gray-100">
            {card.title.replace(
              /^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\s]+/u,
              '',
            ) || card.title}
          </span>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${BADGE_TONE_CLS[card.badgeTone]}`}
        >
          {pending ? `⏳ ${card.badge}` : card.badge}
        </span>
      </div>

      {/* 单号 + 字段行 */}
      <div className="px-4 py-3">
        <div className="mb-2 flex items-baseline gap-2">
          <span className="text-[11px] text-gray-400 dark:text-gray-500">{meta.label}</span>
          <span className="font-mono text-[15px] font-bold tracking-wide text-gray-900 dark:text-gray-50">
            {card.name}
          </span>
        </div>
        <dl className="space-y-1.5">
          {card.rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 text-[13px]">
              <dt className="shrink-0 text-gray-400 dark:text-gray-500">{k}</dt>
              <dd className="truncate text-right font-medium text-gray-800 dark:text-gray-200">{v}</dd>
            </div>
          ))}
        </dl>
      </div>

      {/* 预演卡按钮区：只有"要不要执行"这一个决定。
          🔴 「确认执行」是**人对动作的授权**，不是"发一句话让它再查一遍"——
             它属于我们允许的按钮类型（拍板类）。「取消」纯本地，不发消息、不烧 token。 */}
      {pending && (
        <div className="flex items-center gap-2 border-t border-dashed border-amber-200 bg-amber-50/60 px-4 py-2.5 dark:border-amber-800/50 dark:bg-amber-950/30">
          <button
            disabled={!!sent}
            onClick={() => fire('确认执行', `确认执行：${card.name}`)}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              sent === '确认执行'
                ? 'bg-emerald-600 text-white'
                : sent
                  ? 'cursor-not-allowed bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-600'
                  : 'bg-amber-600 text-white hover:bg-amber-700'
            }`}
          >
            {sent === '确认执行' ? '✓ 已确认' : '确认执行'}
          </button>
          <button
            disabled={!!sent}
            onClick={() => setCancelled(true)}
            className={`cursor-pointer rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 dark:border-gray-600 dark:bg-transparent dark:text-gray-300 ${
              cancelled ? 'opacity-50' : ''
            }`}
          >
            {cancelled ? '已取消' : '取消'}
          </button>
          <span className="ml-auto text-[10px] text-amber-700/80 dark:text-amber-400/80">
            {cancelled ? '不会执行' : '尚未执行'}
          </span>
        </div>
      )}

      {/* 按钮区：查看详情（真接口）+ 导出 Excel（询价单）+ 需要人拍板的决定（确认类）。 */}
      {!pending && (canDetail || actions.length > 0 || exportable) && (
        <div className="flex items-center gap-2 border-t border-gray-100 bg-gray-50/60 px-4 py-2.5 dark:border-gray-800 dark:bg-gray-800/40">
          {canDetail && (
            <button
              onClick={() => {
                // 🔴 两件事必须一起做：
                //    ① sideDock.openDetail 记住「看哪张单」并带上 ref（buyer/lead 靠它查）
                //    ② resource-panel 切到 detail Tab 并打开右侧栏
                //    只做 ① 的话面板不会出现 —— 这就是此前「点详情没反应」的原因。
                openDetail({ kind: panelKind, name: card.name, ref: card.ref });
                openResourcePanel('detail');
              }}
              className="cursor-pointer rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-900 dark:border-gray-600 dark:bg-transparent dark:text-gray-300 dark:hover:bg-gray-800"
            >
              查看详情
            </button>
          )}
          {exportable && (
            <button
              onClick={() => void handleExport()}
              disabled={exporting}
              title="导出明细到 Excel（含产品、数量、单价、小计）"
              className={`cursor-pointer rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-900 dark:border-gray-600 dark:bg-transparent dark:text-gray-300 dark:hover:bg-gray-800 ${
                exporting ? 'cursor-wait opacity-60' : ''
              }`}
            >
              {exporting ? '导出中…' : '导出 Excel'}
            </button>
          )}
          {actions.map((a) => (
            <button
              key={a.label}
              disabled={!!sent}
              onClick={() => fire(a.label, a.message)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                sent === a.label
                  ? 'bg-emerald-600 text-white'
                  : sent
                    ? 'cursor-not-allowed bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-600'
                    : 'bg-blue-600 text-white hover:bg-blue-700'
              }`}
            >
              {sent === a.label ? '✓ 已发送' : a.label}
            </button>
          ))}
        </div>
      )}

      {/* 发送失败 / 无法定位会话 —— 必须显示出来，否则又是一次「点了没反应」 */}
      {err && (
        <div
          role="alert"
          className="border-t border-rose-200 bg-rose-50 px-4 py-2 text-[11px] font-medium text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"
        >
          {err}
        </div>
      )}
    </div>
  );
}

/**
 * 卡片默认按钮 —— **只放"必须由人拍板"的决定**。
 *
 * 🔴 2026-10-17 修正：此前每个 kind 都挂了「建 BOM / 补产能 / 看料单 / 查进度」
 * 这类按钮，点下去只是把一句话发回对话。这些内容本来就能从只读接口直接拿
 * （已并入「查看详情」），再发消息纯属白烧 token，且答案来自上下文而不是系统。
 * 现在规则：**没有待拍的板，就没有按钮。**
 */
function cardDefaults(card: RenderedCard): { label: string; message: string }[] {
  switch (card.kind) {
    case 'sale':
      // 只有草稿单才存在「要不要确认」这个决定；已确认的单没有待办
      return card.editable ? [{ label: '确认订单', message: `确认 ${card.name}` }] : [];
    case 'rfq': {
      // 询价单转采购单是对外动作，必须人点头（工具侧另有 user_confirmed 硬门禁）
      // 🔴 2026-11-01（D-053）：已经确认/收货的单，「要不要转采购单」这个决定已经做过了。
      // 旧实现无条件出这个按钮 ⇒ 历史卡上「已收货」还挂着「确认转采购单」，
      // 演示时客户误点会发一条消息给智能体，它再回一堆「这单已确认」——节奏全乱。
      // 判 badge 而不是 `editable`：老消息的 data 里没有 editable 字段，
      // 用 editable 判会把**待确认**的历史卡的按钮一起吞掉（回归）。
      const settled = /已确认|已收货|已转|已关闭|已作废|已完成|已取消/.test(card.badge);
      return settled ? [] : [{ label: '确认转采购单', message: `${card.name} 这单我确认了，发出去吧` }];
    }
    default:
      return [];
  }
}

/**
 * 🔴 2026-10-25（D-044）：同一个实体的多次**同类**改动，收成一张卡。
 *
 * 用户实测：「这个工艺路线是每道工艺都要一个卡片吗？」——给一个成品配 3 道工序，
 * 对话里冒出 3 张同名单卡，每张只写一道。原因是 `routing_edit` / `mrp_workorder_report`
 * / `workorder_correct` 一次只处理**一道**工序（单值参数），每次调用各出一张回执卡
 * —— 工具粒度漏到了界面上（2026-10-26 用 `scripts/audit-card-granularity.mjs` 扫过全部
 * 40 个出卡工具，子项型的就这几个）。
 *
 * 引擎侧新回复已在落库前做同样合并（`src/card-merge.ts` 的 RULES 表）；这里补一道
 * **渲染期**合并，让**历史消息**不必改库也能看着正常。
 *
 * 🔴 两处规则必须一致（改这里就要改那里）。通用原则：
 *   ① 键 = kind + name + 动作。动作不同不许合 —— 「加一道 + 删一道」混成一张会算错；
 *   ② 只有「子项型」参与合并（rows 带子项字段：工序 / 本次实收）；
 *      其它 kind 同名一律不合 —— 那通常是真两个对象或真重复写入，合起来会把问题藏掉；
 *   ③ 合并卡**不做算术**：金额只「列出 + 末次为准」，避免自己算错。
 */
const REPORT_BADGE_RE = /^报工|工序完工/;
const CORRECT_BADGE_RE = /^已纠正|无变化/;

function cardRow(c: BizCardEntry, k: string): string {
  const rows = Array.isArray(c.data.rows) ? (c.data.rows as unknown[]) : [];
  for (const r of rows) {
    if (Array.isArray(r) && String(r[0] ?? '').trim() === k) return String(r[1] ?? '').trim();
  }
  return '';
}

type MergeRule = {
  key: (c: BizCardEntry) => string | null;
  merge: (name: string, group: BizCardEntry[]) => BizCardEntry;
};

/** 徽章/标题取本期最后一次动作；含预演一律禁「查看详情」（逐项授权不能混成一张）。 */
function withLastMeta(
  kind: string,
  name: string,
  group: BizCardEntry[],
  rows: [string, string][],
): BizCardEntry {
  const last = group[group.length - 1];
  const tone = last.data.badgeTone ?? last.data.tone;
  return {
    tool: last.tool,
    data: {
      kind,
      name,
      badge: typeof last.data.badge === 'string' ? last.data.badge : '已更新',
      badgeTone: tone === 'green' || tone === 'blue' || tone === 'red' ? tone : 'amber',
      rows,
      ...(group.some((g) => g.data.pending === true) ? { noDetail: true } : {}),
    },
    actions: [],
  };
}

/** 子项型通用规则（与引擎 lineItemRule 对应）。 */
function lineItemRule(opts: {
  kind: string;
  itemKey: string;
  detailKey?: string;
  detailLabel?: string;
  badgeTest: RegExp;
  countLabel: string;
}): MergeRule {
  return {
    key: (c) => {
      const kind = typeof c.data?.kind === 'string' ? c.data.kind : '';
      const name = typeof c.data?.name === 'string' ? c.data.name : '';
      if (kind !== opts.kind || !name) return null;
      if (!cardRow(c, opts.itemKey)) return null;
      const badge = typeof c.data.badge === 'string' ? c.data.badge : '';
      if (!opts.badgeTest.test(badge)) return null;
      return `${opts.kind}|${name}|${opts.itemKey}`;
    },
    merge: (name, group) => {
      const items = group.map((g, i) => {
        const item = cardRow(g, opts.itemKey) || `项目${i + 1}`;
        const detail = opts.detailKey ? cardRow(g, opts.detailKey) : '';
        return detail ? `${item} ${detail}` : item;
      });
      const rows: [string, string][] = [
        [opts.itemKey === '工序' ? '工序' : '项目', `${items.length} ${opts.countLabel}`],
      ];
      if (opts.detailKey) rows.push([opts.detailLabel ?? '明细', items.join(' · ')]);
      return withLastMeta(opts.kind, name, group, rows);
    },
  };
}

const routingRule: MergeRule = {
  key: (c) => {
    if (c.data?.kind !== 'routing') return null;
    const name = typeof c.data.name === 'string' ? c.data.name : '';
    if (!name || !cardRow(c, '工序')) return null;
    const badge = typeof c.data.badge === 'string' ? c.data.badge : '';
    return `routing|${name}|${badge}`;
  },
  merge: (name, group) => {
    const steps = group
      .map((g, i) => {
        const seq = Number((cardRow(g, '顺序').match(/\d+/) ?? [])[0] ?? Number.NaN);
        return {
          op: cardRow(g, '工序') || `工序${i + 1}`,
          seq: Number.isFinite(seq) ? seq : 10_000 + i,
          uph: cardRow(g, '产能'),
          idx: i,
        };
      })
      .sort((a, b) => a.seq - b.seq || a.idx - b.idx);
    const chain = steps.map((s) => `${s.seq < 10_000 ? `${s.seq} ` : ''}${s.op}`).join(' → ');
    const uphSet = new Set(steps.map((s) => s.uph).filter(Boolean));
    return withLastMeta('routing', name, group, [
      ['工序', `${steps.length} 道`],
      ['工艺', chain || '—'],
      [
        '产能',
        uphSet.size === 0
          ? '未设工时'
          : uphSet.size === 1
            ? `${[...uphSet][0]}（各道相同）`
            : `${[...uphSet][0]} 等 ${uphSet.size} 种`,
      ],
    ]);
  },
};

const paymentRule: MergeRule = {
  key: (c) => {
    if (c.data?.kind !== 'invoice') return null;
    const name = typeof c.data.name === 'string' ? c.data.name : '';
    if (!name || !cardRow(c, '本次实收')) return null;
    return `invoice|${name}|pay`;
  },
  merge: (name, group) => {
    const amounts = group.map((g) => cardRow(g, '本次实收') || '—');
    const customer = cardRow(group[0], '客户');
    const residual = cardRow(group[group.length - 1], '剩余');
    const rows: [string, string][] = [];
    if (customer) rows.push(['客户', customer]);
    rows.push(['收款', `${amounts.length} 笔`]);
    rows.push(['明细', amounts.join(' · ')]);
    if (residual) rows.push(['剩余', residual]);
    return withLastMeta('invoice', name, group, rows);
  },
};

const MERGE_RULES: MergeRule[] = [
  routingRule,
  lineItemRule({
    kind: 'mo',
    itemKey: '工序',
    detailKey: '累计',
    detailLabel: '报工明细',
    badgeTest: REPORT_BADGE_RE,
    countLabel: '道已报工',
  }),
  lineItemRule({
    kind: 'mo',
    itemKey: '工序',
    detailKey: '改前→改后',
    detailLabel: '纠正明细',
    badgeTest: CORRECT_BADGE_RE,
    countLabel: '道已纠正',
  }),
  paymentRule,
];

function mergeCards(cards: BizCardEntry[]): BizCardEntry[] {
  if (cards.length < 2) return cards;
  const assigned = cards.map((c) => {
    for (const r of MERGE_RULES) {
      const key = r.key(c);
      if (key) return { card: c, rule: r, key };
    }
    return { card: c, rule: null as MergeRule | null, key: null as string | null };
  });
  const groups = new Map<string, { rule: MergeRule; items: BizCardEntry[] }>();
  for (const a of assigned) {
    if (!a.rule || !a.key) continue;
    const g = groups.get(a.key);
    if (g) g.items.push(a.card);
    else groups.set(a.key, { rule: a.rule, items: [a.card] });
  }
  const mergeable = new Set([...groups.entries()].filter(([, g]) => g.items.length > 1).map(([k]) => k));
  if (mergeable.size === 0) return cards;

  const emitted = new Set<string>();
  const out: BizCardEntry[] = [];
  for (const a of assigned) {
    if (!a.rule || !a.key || !mergeable.has(a.key)) {
      out.push(a.card);
      continue;
    }
    if (emitted.has(a.key)) continue;
    emitted.add(a.key);
    const g = groups.get(a.key)!;
    out.push(g.rule.merge(String(a.card.data.name), g.items));
  }
  return out;
}

/**
 * 消息可能带多张卡（一轮建单+排产）。
 * `chatJid` = 这条消息所属会话，卡片按钮发消息时**必须**用它（见 fire 里的说明）。
 */
export function BizCardList({ cards, chatJid }: { cards: BizCardEntry[]; chatJid?: string }) {
  const list = useMemo(() => mergeCards(cards ?? []), [cards]);
  if (!list?.length) return null;
  return (
    <>
      {list.map((c, i) => (
        <BizCardView key={i} entry={c} chatJid={chatJid} />
      ))}
    </>
  );
}
