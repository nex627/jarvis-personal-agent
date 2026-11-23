/**
 * 客户 360 整页 `/crm/customers/:id`（docs/142 P1 第一项）
 *
 * 原型 `customer360Page()` 的结构：
 *   entity-hero（头像 / kicker / 标题+阶段 / 副行 / 标签 / 4 动作）
 *   → stat-strip five（5 格）
 *   → 左卡 9 tab + 右栏 3 卡
 *
 * 与现有 `Customer360Drawer` 的关系：
 *   抽屉不删、不改（存量入口不动）；本页是**同一批数据源的整页组织**，
 *   因为抽屉装不下 9 个 tab，而原型要求「点客户名进 360」的动线。
 *   两边读同一组接口：客户详情 / timeline360 / follow-ups / contacts / customs。
 *
 * 取舍（不编数）：
 *   - 原型有、我们没有的：客户等级 A/B/C、AI 评分、健康度、文件柜、独立商机模型
 *     → 对应位置显式标「未接入」，不填 0 也不画假环；
 *   - 商机 tab：现有系统「客户即商机」，没有独立 crm.lead 主档 → 空态 + 说明；
 *   - 海关画像本期未搬（抽屉里已有），留给 P1 后续补齐，避免两处口径不一致。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Briefcase,
  CalendarClock,
  ClipboardList,
  FileText,
  Mail,
  MessageSquareText,
  Phone,
  Plus,
  Sparkles,
  Target,
  TrendingUp,
  UserRound,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import type { CrmCustomer } from '@/stores/business';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyHint, PageBody, Panel, Stat, StatGrid } from '@/components/biz/ui';

type TabKey =
  | 'overview'
  | 'contacts'
  | 'decision'
  | 'followups'
  | 'opportunities'
  | 'orders'
  | 'documents'
  | 'files'
  | 'ai';

interface Contact {
  id: string;
  name: string;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  is_primary?: number;
}

interface FollowUpItem {
  id: string;
  title: string;
  due_at?: string | null;
  status?: string;
  done_at?: string | null;
}

interface TimelineEvent {
  id?: string;
  kind?: string;
  title?: string;
  detail?: string;
  at?: string;
  by?: string;
}

const TABS: { key: TabKey; label: string; count?: number }[] = [
  { key: 'overview', label: '概况' },
  { key: 'contacts', label: '联系人' },
  { key: 'decision', label: '决策链' },
  { key: 'followups', label: '跟进' },
  { key: 'opportunities', label: '商机' },
  { key: 'orders', label: '订单' },
  { key: 'documents', label: '单证' },
  { key: 'files', label: '文件' },
  { key: 'ai', label: 'AI 洞察' },
];

const money = (n?: number | null, ccy = 'CNY') =>
  n == null
    ? '—'
    : `${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })} ${ccy}`;

/** 「未接入」标记：空缺不是 0，也不是「加载中」，是这块数据我们确实没有 */
function NotWired({ what }: { what: string }) {
  return (
    <span className="inline-flex items-center rounded-md border border-dashed border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
      {what}未接入
    </span>
  );
}

function Field({ label, value }: { label: string; value?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-words text-sm text-foreground">
        {value === undefined || value === null || value === '' ? '—' : value}
      </div>
    </div>
  );
}

export function CrmCustomer360Page() {
  const { id = '' } = useParams();
  const customerId = decodeURIComponent(id);
  const navigate = useNavigate();

  const [customer, setCustomer] = useState<CrmCustomer | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<TabKey>('overview');

  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [followUps, setFollowUps] = useState<FollowUpItem[] | null>(null);
  const [timeline, setTimeline] = useState<TimelineEvent[] | null>(null);

  const [followOpen, setFollowOpen] = useState(false);
  const [followTitle, setFollowTitle] = useState('');
  const [followDue, setFollowDue] = useState('');
  const [followBusy, setFollowBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setMissing(false);
    api
      .get<{ customer: CrmCustomer }>(
        `/api/business/crm/customers/${encodeURIComponent(customerId)}`,
      )
      .then((res) => {
        if (!cancelled) setCustomer(res.customer);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  const loadRelated = useCallback(() => {
    const enc = encodeURIComponent(customerId);
    api
      .get<{ contacts: Contact[] }>(`/api/business/crm/customers/${enc}/contacts`)
      .then((d) => setContacts(d.contacts || []))
      .catch(() => setContacts([]));
    api
      .get<{ follow_ups: FollowUpItem[] }>(`/api/business/follow-ups?customer_id=${enc}&limit=20`)
      .then((d) => setFollowUps(d.follow_ups || []))
      .catch(() => setFollowUps([]));
    api
      .get<{ events: TimelineEvent[] }>(
        `/api/business/crm/customers/${enc}/timeline360?limit=60`,
      )
      .then((d) => setTimeline(d.events || []))
      .catch(() => setTimeline([]));
  }, [customerId]);

  useEffect(() => {
    setContacts(null);
    setFollowUps(null);
    setTimeline(null);
    loadRelated();
  }, [loadRelated]);

  const addFollowUp = async () => {
    if (!followTitle.trim() || followBusy) return;
    setFollowBusy(true);
    try {
      await api.post('/api/business/follow-ups', {
        customer_id: customerId,
        title: followTitle.trim(),
        due_at: followDue || null,
      });
      toast.success('已创建跟进任务');
      setFollowTitle('');
      setFollowDue('');
      setFollowOpen(false);
      loadRelated();
    } catch {
      toast.error('创建失败');
    } finally {
      setFollowBusy(false);
    }
  };

  const openFollowUps = useMemo(
    () => (followUps ?? []).filter((f) => f.status !== 'done' && !f.done_at),
    [followUps],
  );

  if (loading) {
    return (
      <div className="px-5 py-16 text-center text-sm text-muted-foreground">正在加载客户…</div>
    );
  }

  if (missing || !customer) {
    return (
      <div className="mx-auto max-w-md px-5 py-20 text-center">
        <p className="text-sm text-foreground">客户不存在或无权查看</p>
        <p className="mt-1 text-xs text-muted-foreground">
          该客户可能不在你的数据范围内，或已被释放回公海。
        </p>
        <Button className="mt-4" size="sm" onClick={() => navigate('/crm/customers')}>
          返回客户列表
        </Button>
      </div>
    );
  }

  const c = customer;
  // 头像取第一个"实字"：客户名常以【测试】/（华东）开头，直接 slice(0,1) 会取到括号
  const initial = /[\u4e00-\u9fa5A-Za-z0-9]/.exec(c.name || '')?.[0] ?? '客';
  const stageLabel = c.stage_label || c.stage || '—';
  const intent = c.intent_level || '—';
  const probability = c.deal_probability ?? null;
  const budgetWan = c.budget_estimate || '—';
  const expected = (c as CrmCustomer & { expected_revenue?: number }).expected_revenue;
  const weighted = probability != null && expected ? (expected * probability) / 100 : null;
  const commRecords = (c.comm_records ?? []) as {
    date?: string;
    channel?: string;
    summary?: string;
    direction?: string;
    by?: string;
  }[];
  const decisionChain = (c.decision_chain ?? []) as {
    name?: string;
    role?: string;
    attitude?: string;
    influence?: string;
    note?: string;
  }[];
  const stageHistory = (c.stage_history ?? []) as {
    stage?: string;
    at?: string;
    by?: string;
    note?: string;
  }[];
  const attachments = (c.attachments ?? []) as unknown[];

  return (
    // 宽度走 PageBody（全宽 + 16/24 边距）。改前是本页自写的 max-w-[1440px]，
    // 1920 视口下比 ERP 板块窄 230px，切板块时内容边缘会横跳（见 ui.tsx 注释）
    <PageBody>
      {/* ── 头部 ── */}
      <div className="rounded-xl border border-border/70 bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-accent text-lg font-semibold text-accent-foreground">
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
              CUSTOMER 360 · {c.id}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold text-foreground">{c.name}</h1>
              <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-medium text-brand-600">
                {stageLabel}
              </span>
              <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-foreground">
                意向 {intent}
              </span>
              <NotWired what="客户等级" />
            </div>
            <div className="mt-1.5 text-xs text-muted-foreground">
              {[c.industry, c.region, c.source ? `来源 ${c.source}` : '', c.owner_name ? `负责人 ${c.owner_name}` : '', probability != null ? `成交概率 ${probability}%` : '']
                .filter(Boolean)
                .join(' · ') || '—'}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {(c.tags ?? []).map((t) => (
                <span
                  key={t}
                  className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
              <span className="rounded-full bg-bronze-100 px-2 py-0.5 text-[11px] text-bronze-600">
                下次跟进 {c.next_follow_up_at || '未安排'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => navigate('/crm/customers')}>
              <ArrowLeft className="mr-1 size-3.5" />
              返回列表
            </Button>
            <Button size="sm" variant="outline" onClick={() => setFollowOpen((v) => !v)}>
              <Plus className="mr-1 size-3.5" />
              写跟进
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => toast.info('独立商机主档尚未建立，请在商机管道里按客户推进阶段')}
            >
              <Target className="mr-1 size-3.5" />
              建商机
            </Button>
            <Button size="sm" onClick={() => navigate('/orders/quotes')}>
              <Briefcase className="mr-1 size-3.5" />
              报价
            </Button>
          </div>
        </div>

        {followOpen && (
          <div className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-border/70 bg-muted/30 p-3">
            <div className="min-w-[240px] flex-1">
              <label className="text-[11px] text-muted-foreground">跟进事项</label>
              <Input
                className="mt-1 h-8"
                value={followTitle}
                onChange={(e) => setFollowTitle(e.target.value)}
                placeholder="例如：确认 DN600 法兰的材质证书"
              />
            </div>
            <div>
              <label className="text-[11px] text-muted-foreground">截止</label>
              <Input
                className="mt-1 h-8"
                type="date"
                value={followDue}
                onChange={(e) => setFollowDue(e.target.value)}
              />
            </div>
            <Button size="sm" onClick={addFollowUp} disabled={followBusy}>
              {followBusy ? '提交中…' : '创建'}
            </Button>
          </div>
        )}
      </div>

      {/* ── 5 格指标 ── */}
      <div className="mt-3">
        <section aria-label="客户 360 指标">
          <StatGrid cols={5}>
            <Stat
              icon={Users}
              tone="navy"
              label="阶段 / 意向"
              value={`${stageLabel} · ${intent}`}
              meta={c.lifecycle_stage ? `生命周期 ${c.lifecycle_stage}` : '按 Odoo 阶段同步'}
            />
            <Stat
              icon={TrendingUp}
              tone="bronze"
              label="预算 / 加权"
              value={budgetWan}
              meta={weighted != null ? `加权 ${money(Math.round(weighted))}` : '概率未填，无法加权'}
            />
            <Stat
              icon={Target}
              tone={openFollowUps.length ? 'amber' : 'green'}
              label="跟进任务"
              value={followUps == null ? '—' : `${openFollowUps.length} 项`}
              meta={
                followUps == null
                  ? '加载中'
                  : followUps.length
                    ? `共 ${followUps.length} 项 · 含已完成`
                    : '暂无跟进任务'
              }
            />
            <Stat
              icon={CalendarClock}
              tone="navy"
              label="下次跟进"
              value={c.next_follow_up_at || '未安排'}
              meta={c.owner_name ? `负责人 ${c.owner_name}` : '未分配负责人'}
            />
            <Stat icon={Sparkles} tone="amber" label="AI 评分" value="—" meta="评分服务未接入" />
          </StatGrid>
        </section>
      </div>

      {/* ── 主体：左 tab + 右栏 ── */}
      <div className="mt-3 grid grid-cols-1 items-start gap-3 lg:grid-cols-[1.9fr_1fr]">
        <Panel>
          <div className="flex flex-wrap gap-1 border-b border-border/70 px-4 pt-3">
            {TABS.map((t) => {
              const n =
                t.key === 'contacts'
                  ? contacts?.length
                  : t.key === 'decision'
                    ? decisionChain.length
                    : t.key === 'followups'
                      ? followUps?.length
                      : t.key === 'files'
                        ? attachments.length
                        : null;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  aria-current={tab === t.key ? 'page' : undefined}
                  className={`-mb-px border-b-2 px-2.5 pb-2 text-xs font-medium transition-colors ${
                    tab === t.key
                      ? 'border-primary text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t.label}
                  {n != null && n > 0 && <span className="ml-1 opacity-60">{n}</span>}
                </button>
              );
            })}
          </div>

          <div className="p-4">
            {tab === 'overview' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
                  <Field label="企业类型" value={c.company_type} />
                  <Field label="所属行业" value={c.industry} />
                  <Field label="国家 / 地区" value={c.region} />
                  <Field label="客户来源" value={c.source} />
                  <Field label="联系人" value={c.contact_name} />
                  <Field label="职位" value={c.contact_title} />
                  <Field label="电话" value={c.contact_phone} />
                  <Field label="邮箱" value={c.email} />
                  <Field label="意向产品" value={c.intent_product} />
                  <Field label="预算" value={c.budget_estimate} />
                  <Field label="预计收入" value={expected != null ? money(expected) : undefined} />
                  <Field label="成交概率" value={probability != null ? `${probability}%` : undefined} />
                </div>

                <div>
                  <h3 className="mb-1.5 text-xs font-semibold text-foreground">关键需求</h3>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                    {c.key_requirements || '—'}
                  </p>
                </div>

                {c.business_profile || c.risk_notes_360 || c.competitor_info ? (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div className="rounded-lg border border-border/70 p-3">
                      <div className="text-[11px] text-muted-foreground">业务概况</div>
                      <p className="mt-1 text-xs leading-relaxed text-foreground">
                        {c.business_profile || '—'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border/70 p-3">
                      <div className="text-[11px] text-muted-foreground">风险备注</div>
                      <p className="mt-1 text-xs leading-relaxed text-foreground">
                        {c.risk_notes_360 || '—'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border/70 p-3">
                      <div className="text-[11px] text-muted-foreground">竞争对手</div>
                      <p className="mt-1 text-xs leading-relaxed text-foreground">
                        {c.competitor_info || '—'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    业务概况、风险备注、竞争对手均未填写。
                  </p>
                )}

                <div>
                  <h3 className="mb-2 text-xs font-semibold text-foreground">阶段历史</h3>
                  {stageHistory.length === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无阶段变更记录。</p>
                  ) : (
                    <ol className="space-y-2">
                      {stageHistory.map((s, i) => (
                        <li key={`${s.stage}-${i}`} className="flex items-start gap-2">
                          <span className="mt-1 inline-block size-1.5 shrink-0 rounded-full bg-brand-500" />
                          <div className="min-w-0">
                            <div className="text-xs text-foreground">
                              {s.stage || '—'}
                              {s.note ? ` · ${s.note}` : ''}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {[s.at, s.by].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            )}

            {tab === 'contacts' && (
              <div>
                {contacts == null ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">加载中…</p>
                ) : contacts.length === 0 ? (
                  <EmptyHint
                    title="还没有独立联系人"
                    hint={`当前只记录了主联系人 ${c.contact_name || '（未填）'}，多联系人档案需要后端 contacts 接口落库。`}
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-muted/40 text-left text-[11px] text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">联系人</th>
                          <th className="px-3 py-2 font-medium">职位</th>
                          <th className="px-3 py-2 font-medium">邮箱</th>
                          <th className="px-3 py-2 font-medium">电话</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {contacts.map((p) => (
                          <tr key={p.id}>
                            <td className="px-3 py-2">
                              <span className="text-foreground">{p.name}</span>
                              {p.is_primary ? (
                                <span className="ml-1.5 rounded bg-bronze-100 px-1.5 py-0.5 text-[10px] text-bronze-600">
                                  主联系人
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">{p.title || '—'}</td>
                            <td className="px-3 py-2 text-muted-foreground">{p.email || '—'}</td>
                            <td className="px-3 py-2 text-muted-foreground">{p.phone || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {tab === 'decision' && (
              <div>
                {decisionChain.length === 0 ? (
                  <EmptyHint
                    title="决策链还没有人"
                    hint="在客户档案里补录决策参与人（支持 / 谨慎 / 否决），才能排出推进顺序。"
                  />
                ) : (
                  <ul className="divide-y divide-border/70">
                    {decisionChain.map((p, i) => (
                      <li key={`${p.name}-${i}`} className="flex items-start gap-3 py-2.5">
                        <UserRound className="mt-0.5 size-4 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm text-foreground">{p.name || '—'}</span>
                            {p.attitude && (
                              <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {p.attitude}
                              </span>
                            )}
                            {p.influence && (
                              <span className="rounded bg-brand-100 px-1.5 py-0.5 text-[10px] text-brand-600">
                                {p.influence}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {[p.role, p.note].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {tab === 'followups' && (
              <div className="space-y-4">
                <div>
                  <h3 className="mb-2 text-xs font-semibold text-foreground">跟进任务</h3>
                  {followUps == null ? (
                    <p className="text-xs text-muted-foreground">加载中…</p>
                  ) : followUps.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      暂无跟进任务。点右上「写跟进」创建。
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {followUps.map((f) => {
                        const done = f.status === 'done' || !!f.done_at;
                        return (
                          <li
                            key={f.id}
                            className="flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2"
                          >
                            <span
                              className={`inline-block size-1.5 rounded-full ${
                                done ? 'bg-success' : 'bg-warning'
                              }`}
                            />
                            <span
                              className={`min-w-0 flex-1 truncate text-xs ${
                                done ? 'text-muted-foreground line-through' : 'text-foreground'
                              }`}
                            >
                              {f.title}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {f.due_at ? f.due_at.slice(0, 10) : '无截止'}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="mb-2 text-xs font-semibold text-foreground">沟通记录</h3>
                  {commRecords.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      暂无沟通记录。WhatsApp / 邮件往来会写入这里。
                    </p>
                  ) : (
                    <ol className="space-y-2.5">
                      {commRecords.map((r, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          <div className="min-w-0">
                            <div className="text-xs text-foreground">
                              {[r.channel, r.summary].filter(Boolean).join(' · ') || '—'}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {[r.date, r.direction, r.by].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            )}

            {tab === 'opportunities' && (
              <EmptyHint
                title="本系统没有独立商机主档"
                hint="客户即商机：阶段、预算、概率都挂在客户上，推进阶段请到「商机管道」。要拆出 crm.lead 独立模型后才能给一个客户挂多条商机。"
                action={
                  <Button size="sm" variant="outline" onClick={() => navigate('/crm/opportunities')}>
                    去商机管道
                  </Button>
                }
              />
            )}

            {tab === 'orders' && (
              <EmptyHint
                title="订单要从销售订单反查"
                hint="客户名与 Odoo 销售订单需要按 partner 关联，这块关联还没做，先不显示空表以免误读成「没有订单」。"
                action={
                  <Button size="sm" variant="outline" onClick={() => navigate('/orders/sales')}>
                    去销售订单
                  </Button>
                }
              />
            )}

            {tab === 'documents' && (
              <EmptyHint
                title="单证包还没建"
                hint="单证包按订单创建，一个订单一个包。等单证包模块落地后，这里会列出该客户的包与缺件。"
                action={
                  <Button size="sm" variant="outline" onClick={() => navigate('/documents')}>
                    去单证中心
                  </Button>
                }
              />
            )}

            {tab === 'files' && (
              <div>
                {attachments.length === 0 ? (
                  <EmptyHint
                    title="还没有附件"
                    hint="合同、报价、拜访报告会归档在这里。文件柜接口未接入前只显示已上传的附件。"
                  />
                ) : (
                  <ul className="divide-y divide-border/70">
                    {attachments.map((a, i) => (
                      <li key={i} className="flex items-center gap-2 py-2">
                        <FileText className="size-4 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                          {typeof a === 'string' ? a : JSON.stringify(a)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {tab === 'ai' && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {['客户背调', '跟进纪要', '意向评估', '起草方案', '起草报价'].map((label) => (
                    <Button
                      key={label}
                      size="sm"
                      variant="outline"
                      onClick={() => toast.info(`「${label}」需要在数字员工里发起，页面内暂未接`)}
                    >
                      <Sparkles className="mr-1 size-3.5" />
                      {label}
                    </Button>
                  ))}
                </div>
                <div className="rounded-lg border border-dashed border-border p-4 text-xs leading-relaxed text-muted-foreground">
                  AI 摘要、评分、风险与机会提示都依赖挖掘结果落库（ai_summary / ai_score /
                  ai_insights 三个字段）。当前接口不返回这些值，所以这里不画空图表：
                  <span className="ml-1 inline-flex">
                    <NotWired what="AI 评分" />
                  </span>
                </div>
              </div>
            )}
          </div>
        </Panel>

        {/* ── 右栏 ── */}
        <div className="space-y-3">
          <Panel title="客户摘要">
            <div className="space-y-2.5 px-5 pb-4">
              <div className="flex items-center gap-3">
                <div
                  className="relative grid size-16 shrink-0 place-items-center rounded-full"
                  style={{
                    background:
                      probability != null
                        ? `conic-gradient(var(--success) 0 ${Math.max(0, Math.min(100, probability))}%, var(--muted) ${Math.max(0, Math.min(100, probability))}% 100%)`
                        : 'var(--muted)',
                  }}
                >
                  <div className="grid size-12 place-items-center rounded-full bg-card text-sm font-semibold text-foreground">
                    {probability != null ? `${probability}%` : '—'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    {intent}意向 · 概率 {probability != null ? `${probability}%` : '未评估'}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    {c.risk_notes_360 || '暂无风险备注'}
                  </div>
                </div>
              </div>
              <div className="space-y-1.5 border-t border-border/70 pt-2.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">负责人</span>
                  <span className="truncate text-foreground">{c.owner_name || '未分配'}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">意向产品</span>
                  <span className="max-w-[60%] truncate text-right text-foreground">
                    {c.intent_product || '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">预算</span>
                  <span className="text-foreground">{c.budget_estimate || '—'}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">下次跟进</span>
                  <span className="text-foreground">{c.next_follow_up_at || '未安排'}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">来源</span>
                  <span className="text-foreground">{c.source || '—'}</span>
                </div>
              </div>
            </div>
          </Panel>

          <Panel title="最近动态" subtitle="跟进、邮件与阶段变更的聚合时间线">
            <div className="px-5 pb-4">
              {timeline == null ? (
                <p className="py-3 text-xs text-muted-foreground">加载中…</p>
              ) : timeline.length === 0 ? (
                <p className="py-3 text-xs text-muted-foreground">暂无动态记录。</p>
              ) : (
                <ol className="space-y-2.5">
                  {timeline.slice(0, 5).map((e, i) => (
                    <li key={e.id ?? i} className="flex items-start gap-2">
                      <span className="mt-1.5 inline-block size-1.5 shrink-0 rounded-full bg-brand-500" />
                      <div className="min-w-0">
                        <div className="text-xs leading-relaxed text-foreground">
                          {e.title || e.kind || '—'}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {[e.at, e.by].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </Panel>

          <Panel title="快捷入口">
            <div className="grid grid-cols-2 gap-2 px-5 pb-4">
              <Button size="sm" variant="outline" onClick={() => navigate('/crm/opportunities')}>
                <Target className="mr-1 size-3.5" />
                商机管道
              </Button>
              <Button size="sm" variant="outline" onClick={() => navigate('/orders/sales')}>
                <ClipboardList className="mr-1 size-3.5" />
                销售订单
              </Button>
              <Button size="sm" variant="outline" onClick={() => navigate('/email-business')}>
                <Mail className="mr-1 size-3.5" />
                发邮件
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  if (c.contact_phone) {
                    navigator.clipboard?.writeText(c.contact_phone);
                    toast.success('电话已复制');
                  } else {
                    toast.info('该客户还没有电话');
                  }
                }}
              >
                <Phone className="mr-1 size-3.5" />
                复制电话
              </Button>
            </div>
          </Panel>
        </div>
      </div>

      <p className="mt-3 text-[11px] text-muted-foreground">
        数据来自 Odoo 客户主档与本地跟进任务；点「返回列表」可回客户列表。
        客户等级、AI 评分、健康度、文件柜四项尚未接入，页面按空缺标注，不显示 0。
      </p>

      {/* 顶部返回链接留给键盘用户：h1 已在头部，这里只补一个语义化的列表返回 */}
      <Link to="/crm/customers" className="sr-only">
        返回客户列表
      </Link>
    </PageBody>
  );
}

export default CrmCustomer360Page;
