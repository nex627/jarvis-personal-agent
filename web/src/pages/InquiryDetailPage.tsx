/**
 * 询盘详情整页 `/orders/inquiries/:id`（docs/145 §2.1 第一项）
 *
 * 原型 `inquiryDetailPage()` 结构：
 *   entity-hero（INQUIRY · 编号 / 产品 + 状态 + 优先级 / 客户·来源·负责人·日期）
 *   → stat-strip 4 格（目标价 / 产品数量 / 期望交期 / 报价进度）
 *   → 左：需求信息 + 产品明细 + 跟进记录；右：客户摘要 + 报价历史 + 建议下一步
 *
 * 数据复用订单中心同一条管线（trade-order-demo.ts → loadTradeBoardFromApi）：
 *   它同时填充 TRADE_INQUIRIES 与 TRADE_QUOTATIONS，不另起第二套读取。
 *
 * 取舍（不编数，docs/145 §2.0 口径）：
 *   - 原型「产品明细」是 i.lines[] 多行，我们的 TradeInquiry 只有单个产品字段 →
 *     渲染一行真值，并说明「多行明细暂无数据源」，不拆出假的多行；
 *   - 原型「跟进记录」是 i.followups[]，我们无随访模型 → 只显示创建事件（真值
 *     createdAt） + 一条空态说明，不编造时间线；
 *   - 原型「客户摘要」的等级/阶段/累计合作来自 CRM 客户对象，我们只有客户名 →
 *     按名字匹配 CRM 客户 id 给「打开客户 360」入口，匹配不到降级；等级/累计合作
 *     一律 `—`；
 *   - 「报价历史」按客户名在 TRADE_QUOTATIONS 里反查（真值），无则空态；
 *   - 「建议下一步」按状态给出文案（这是提示语，不是业务数据）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  FileText,
  MessageSquareText,
  Package,
  Sparkles,
  Target,
  UserRound,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { api } from '@/api/client';
import { EmptyHint, PageBody, Panel, Stat, StatGrid, TABLE, TD, TH } from '@/components/biz/ui';
import { formatMoney, loadTradeBoardFromApi, TRADE_INQUIRIES, TRADE_QUOTATIONS, type TradeInquiry } from '@/services/trade-order-demo';
import { invokeDigitalEmployee } from '@/utils/agent-bridge';

const STATUS_TONE: Record<string, string> = {
  新建: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  已分配: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
  跟进中: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  已报价: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  已转订单: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  已丢失: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  已作废: 'bg-muted text-muted-foreground line-through',
};
const PRIORITY_TONE: Record<string, string> = {
  高: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  中: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  低: 'bg-muted text-muted-foreground',
  未设置: 'bg-muted text-muted-foreground',
};

/** 备注可能带 HTML 片段（历史导入/Odoo note 字段），渲染前剥成纯文本，避免把标签当正文显示 */
function plainText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function nextAction(inq: TradeInquiry, quoted: boolean): string {
  if (inq.status === '已转订单') return '询盘已转订单，后续履约、单证和收款以销售订单为准。';
  if (inq.status === '已丢失' || inq.status === '已作废')
    return '询盘已结束；如客户重新启动需求，建议新建询盘以保留完整历史。';
  if (quoted) return '已存在关联报价，建议跟进审批或客户反馈，并确认交期。';
  if (inq.status === '新建') return '询盘刚进入，先「领取并分配」到业务员，再对客跟进。';
  if (inq.status === '已分配') return '已分配待跟进，确认需求与目标价后推进到「跟进中」。';
  if (inq.status === '跟进中') return '已可转报价：用右上「转报价」复用这张 Odoo 草稿单，不另开新单据。';
  return '客户目标价与需求已明确，建议先完成首版报价并确认交期。';
}

export default function InquiryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [inq, setInq] = useState<TradeInquiry | null>(null);
  const [loading, setLoading] = useState(true);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const board = await loadTradeBoardFromApi(null, 'all');
      // 先按 id 找，再按单号找（链接可能用任一标识）
      const hit = TRADE_INQUIRIES.find((x) => x.id === id) ?? TRADE_INQUIRIES.find((x) => x.code === id) ?? null;
      setInq(hit);
      if (!hit) {
        if (board.source === 'demo') toast.info('询盘详情暂不可用（真实接口无数据）');
        return;
      }
      // 客户 360 链接：按名字在 CRM 客户表里匹配 id（TradeInquiry 只存客户名）
      void (async () => {
        try {
          const { api } = await import('@/api/client');
          const res = await api.get<{ customers?: { id: string; name: string }[] }>('/api/business/crm/customers');
          setCustomerId((res.customers ?? []).find((c) => c.name === hit.customer)?.id ?? null);
        } catch {
          /* 匹配不到就降级为不显示入口 */
        }
      })();
    } catch {
      /* 保留空态 */
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 报价历史：按客户名在报价表里反查（真值） */
  const relatedQuotes = useMemo(
    () => (inq ? TRADE_QUOTATIONS.filter((q) => q.customer === inq.customer) : []),
    [inq],
  );

  const runQuoteDraft = async () => {
    if (!inq) return;
    setAgentBusy(true);
    const ok = await invokeDigitalEmployee(
      'quote-draft',
      [
        `【询盘转报价】请基于以下询盘生成报价初稿（含价格、贸易条款、付款方式与有效期建议）：`,
        `询盘号：${inq.code}`,
        `客户：${inq.customer}（${inq.country}）`,
        `产品：${inq.product}，数量：${inq.qty}`,
        `客户目标价：${inq.targetPrice}`,
        `贸易条款：${inq.incoterm}，交期：${inq.deliveryTerm}`,
        `来源：${inq.source}`,
        `备注：${inq.note}`,
      ].join('\n'),
    );
    setAgentBusy(false);
    if (ok) {
      toast.success('已交给数字员工生成报价初稿，请到 AI 工作台查看');
      navigate('/chat');
    } else {
      toast.error('未找到可用工作台，请先在 AI 工作台创建会话');
    }
  };

  /** 推进询盘状态：后端状态机白名单（新建→已分配→跟进中→已报价→已转订单） */
  const advanceStatus = async (to: string) => {
    if (!inq) return;
    setStatusBusy(true);
    try {
      await api.post(`/api/business/inquiries/${encodeURIComponent(inq.id)}/status`, { status: to });
      toast.success(`询盘已推进到「${to}」`);
      await load();
    } catch (err) {
      toast.error((err as { message?: string })?.message || '状态推进失败');
    } finally {
      setStatusBusy(false);
    }
  };

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">正在加载询盘…</div>
      </PageBody>
    );
  }
  if (!inq) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">没有找到这条询盘</p>
          <p className="mt-1 text-xs text-muted-foreground">它可能已被删除，或链接里的编号不正确。</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/orders/inquiries')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回询盘列表
          </Button>
        </div>
      </PageBody>
    );
  }

  // 状态推进按钮：跟着后端状态机走，不给「一步到底」的假捷径
  const nextStep =
    inq.status === '新建'
      ? { label: '领取并分配', run: () => void advanceStatus('已分配') }
      : inq.status === '已分配'
        ? { label: '开始跟进', run: () => void advanceStatus('跟进中') }
        : inq.status === '跟进中'
          ? {
              label: '转报价',
              run: () => navigate(`/orders/quotes/new?inquiry=${encodeURIComponent(inq.id)}`),
            }
          : null;
  const canLose = ['新建', '已分配', '跟进中', '已报价'].includes(inq.status);

  return (
    <PageBody>
      {/* ── 实体头 ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
          <FileText className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            INQUIRY · {inq.code}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">{inq.product}</h1>
            <Badge variant="outline" className={STATUS_TONE[inq.status] ?? 'bg-muted text-muted-foreground'}>
              {inq.status}
            </Badge>
            <Badge variant="outline" className={PRIORITY_TONE[inq.priority] ?? 'bg-muted text-muted-foreground'}>
              {inq.priority}优先级
            </Badge>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {inq.customer}（{inq.country}） · 来源 {inq.source} · 负责人 {inq.owner} · {String(inq.createdAt).slice(0, 10)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => navigate('/orders/inquiries')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回列表
          </Button>
          {canLose && (
            <Button
              variant="ghost"
              size="sm"
              disabled={statusBusy}
              onClick={() => void advanceStatus('已丢失')}
            >
              标记已丢失
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={agentBusy} onClick={() => void runQuoteDraft()}>
            <Sparkles className="mr-1 size-3.5" /> AI 报价初稿
          </Button>
          {nextStep && (
            <Button size="sm" disabled={statusBusy} onClick={nextStep.run}>
              {statusBusy ? '处理中…' : nextStep.label}
              <ArrowRight className="ml-1 size-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* ── 指标条 ─────────────────────────────────────────────────── */}
      <StatGrid>
        <Stat icon={Target} tone="navy" label="目标价" value={inq.targetPrice} meta="客户期望单价" />
        <Stat icon={Package} tone="bronze" label="产品数量" value={inq.qty} meta={inq.product} />
        <Stat icon={CalendarClock} tone="bronze" label="期望交期" value={inq.deliveryTerm || '—'} meta={inq.incoterm || '条款未填'} />
        <Stat
          icon={FileText}
          tone={inq.status === '已转订单' ? 'green' : 'amber'}
          label="报价进度"
          value={relatedQuotes.length ? `v${relatedQuotes[0].version} · ${relatedQuotes[0].status}` : inq.status}
          meta={relatedQuotes.length ? '已有关联报价' : '尚无关联报价'}
        />
      </StatGrid>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        {/* ── 左栏 ─────────────────────────────────────────────────── */}
        <div className="space-y-4 xl:col-span-2">
          <Panel title="需求信息" subtitle="客户原始需求与关键条件">
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 px-5 pb-4 text-sm md:grid-cols-4">
              {[
                ['客户', `${inq.customer}（${inq.country}）`],
                ['联系人', '—'],
                ['来源', inq.source],
                ['优先级', inq.priority],
                ['目标价', inq.targetPrice],
                ['数量', inq.qty],
                ['贸易条款', inq.incoterm || '—'],
                ['期望交期', inq.deliveryTerm || '—'],
              ].map(([label, value]) => (
                <div key={label}>
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className="mt-0.5 text-foreground">{value || '—'}</div>
                </div>
              ))}
            </div>
            <div className="border-t border-border/70 px-5 py-3">
              <div className="text-xs font-medium text-muted-foreground">客户备注</div>
              <p className="mt-1 whitespace-pre-line text-sm leading-6 text-foreground/85">
                {plainText(inq.note) || '—'}
              </p>
            </div>
          </Panel>

          <Panel title="产品明细" subtitle="原型支持多行产品，当前询盘模型仅记录一个主产品">
            <div className="overflow-x-auto">
              <table className={TABLE}>
                <thead className="bg-muted/50">
                  <tr>
                    <th className={TH}>产品</th>
                    <th className={TH}>数量</th>
                    <th className={TH}>单位</th>
                    <th className={TH}>目标价</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-border/70">
                    <td className={TD}>{inq.product}</td>
                    <td className={TD}>{inq.qty}</td>
                    <td className={TD}>—</td>
                    <td className={TD}>{inq.targetPrice}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="px-5 py-2 text-xs text-muted-foreground">多行规格与整单目标分摊：暂无数据源，未展示。</p>
          </Panel>

          <Panel title="跟进记录" subtitle="客户与内部协作的上下文">
            <div className="px-5 py-4">
              <div className="space-y-3">
                <div className="flex gap-3">
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-emerald-500" />
                  <div>
                    <div className="text-sm text-foreground">收到客户询盘，分配至 {inq.owner}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{String(inq.createdAt).slice(0, 10)} · 系统</div>
                  </div>
                </div>
              </div>
              <p className="mt-3 border-t border-border/70 pt-3 text-xs text-muted-foreground">
                逐条跟进时间线暂无数据源（当前询盘模型不记录 followups），未编造记录。
              </p>
            </div>
          </Panel>
        </div>

        {/* ── 右栏 ─────────────────────────────────────────────────── */}
        <div className="space-y-4">
          <Panel title="客户摘要">
            <div className="space-y-2 px-5 py-4 text-sm">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-muted-foreground"><UserRound className="size-3.5" /> 客户</span>
                <span className="font-medium text-foreground">{inq.customer}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">国家 / 地区</span>
                <span className="text-foreground">{inq.country}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">客户等级 / 阶段</span>
                <span className="text-muted-foreground">—</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">累计合作</span>
                <span className="text-muted-foreground">—</span>
              </div>
              {customerId ? (
                <Link to={`/crm/customers/${customerId}`} className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted/50">
                  打开客户 360 <ArrowRight className="size-3" />
                </Link>
              ) : (
                <Link to="/crm/customers" className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/50">
                  在客户列表中查找 <ArrowRight className="size-3" />
                </Link>
              )}
            </div>
          </Panel>

          <Panel title="报价历史" subtitle="按客户名关联">
            {relatedQuotes.length ? (
              <div className="divide-y divide-border/70 px-5">
                {relatedQuotes.map((q) => (
                  <Link key={q.id} to={`/orders/quotes/${q.id}`} className="flex items-center justify-between py-3 text-sm hover:text-primary">
                    <div>
                      <div className="font-medium">{q.code} · v{q.version}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {formatMoney(q.amount, q.currency)} · {q.status}
                      </div>
                    </div>
                    <ArrowRight className="size-3.5 text-muted-foreground" />
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyHint title="还没有关联报价" hint="创建报价后会显示版本与状态。" />
            )}
          </Panel>

          <Panel title="建议下一步">
            <div className="flex gap-2 px-5 py-4">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-brand-500" />
              <p className="text-sm leading-6 text-foreground/85">{nextAction(inq, relatedQuotes.length > 0)}</p>
            </div>
            <div className="px-5 pb-4">
              <Button size="sm" className="w-full" disabled={agentBusy} onClick={() => void runQuoteDraft()}>
                <Sparkles className="mr-1 size-3.5" /> {relatedQuotes.length ? '生成报价初稿' : '创建报价'}
              </Button>
            </div>
          </Panel>

          <div className="flex flex-wrap gap-2 px-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1"><MessageSquareText className="size-3" /> 来源 {inq.source}</span>
            <span className="flex items-center gap-1"><Users className="size-3" /> 负责人 {inq.owner}</span>
          </div>
        </div>
      </div>
    </PageBody>
  );
}
