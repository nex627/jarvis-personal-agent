// 交易驾驶舱 · 商机与交付（AI 业务驾驶舱 · 方案C 浅色动效升级）
//
// 数据全部来自业务库实时记录（CRM 客户 / 项目 / 方案报价），前端聚合：
//   ① 商机指标卡 ×6   商机总数、加权预估金额、高意向、本月新增线索、已签约·续约、平均成交周期
//   ② 交易漏斗        生命周期 8 阶段计数 + 逐级转化率 ｜ 实时交易动态流
//   ③ 商机金额 TOP5   加权金额排序 + 成交概率徽标 ｜ 行业 / 区域分布
//   ④ 项目交付带      5 级交付阶段计数 + 代表项目里程碑进度
// 动效：数字滚动、条形生长（错峰）、动态滑入、TOP 榜悬停发光、实时呼吸灯。
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  LIFECYCLE_STAGES,
  PROJECT_STAGES,
  type BizProject,
  type BizProposal,
  type CrmCustomer,
} from '../stores/business';
import { parseBudgetWan, fmtWan } from '../utils/finance';
import { useCountUp } from '../hooks/useCountUp';
const PROVINCE_RE =
  /^(北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆|香港|澳门)/;

/** "河北省石家庄市" → "河北"；直辖市/无省名原样截断 */
function shortRegion(region: string | undefined | null): string {
  if (!region) return '其他';
  const m = region.match(PROVINCE_RE);
  if (m) return m[1];
  return region.length > 4 ? region.slice(0, 4) : region;
}

/** 相对时间文案 */
function relTime(at: number): string {
  const diff = Date.now() - at;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}天前`;
  const d = new Date(at);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/** 滚动数值展示：fmt 接收滚动中的数字 */
function RollNum({
  value,
  fmt,
  className,
}: {
  value: number;
  fmt: (n: number) => string;
  className?: string;
}) {
  const n = useCountUp(value);
  return <span className={`tabular-nums ${className ?? ''}`}>{fmt(n)}</span>;
}

/** 挂载后 50ms 置真，配合 transition-[width] 实现条形从 0 生长 */
function useGrown(delayMs = 50): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setGrown(true), delayMs);
    return () => clearTimeout(t);
  }, [delayMs]);
  return grown;
}

/* ── 聚合 ── */

interface CockpitData {
  total: number;
  publicN: number;
  privateN: number;
  weighted: number;
  highIntent: number;
  newThisMonth: number;
  momLabel: string;
  signed: number;
  landed: number;
  renewing: number;
  avgCycleDays: number | null;
  funnel: Array<{ stage: string; n: number; conv: number | null }>;
  top: Array<{ id: string; name: string; score: number; amt: number; p: number }>;
  industry: Array<{ name: string; n: number }>;
  region: Array<{ name: string; n: number }>;
  feed: Array<{ key: string; at: number; text: string; sub: string; hot: boolean }>;
  delivery: Array<{ stage: string; n: number }>;
  ongoingProjects: BizProject[];
}

function aggregate(
  customers: CrmCustomer[],
  projects: BizProject[],
  proposals: BizProposal[],
): CockpitData {
  const active = customers.filter((c) => c.stage !== '搁置流失');

  // ── 指标卡 ──
  const total = active.length;
  const publicN = active.filter((c) => c.pool !== 'private').length;
  const privateN = total - publicN;
  const weighted = active.reduce(
    (s, c) =>
      s + parseBudgetWan(c.budget_estimate) * ((c.deal_probability ?? 0) / 100),
    0,
  );
  const highIntent = active.filter((c) => (c.deal_probability ?? 0) >= 60).length;

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const newThisMonth = active.filter(
    (c) => Date.parse(c.created_at) >= monthStart,
  ).length;
  const newLastMonth = active.filter(
    (c) =>
      Date.parse(c.created_at) >= prevStart &&
      Date.parse(c.created_at) < monthStart,
  ).length;
  const momLabel =
    newLastMonth > 0
      ? `环比 ${newThisMonth >= newLastMonth ? '+' : ''}${Math.round(((newThisMonth - newLastMonth) / newLastMonth) * 100)}%`
      : '本月起点';

  const signed = customers.filter((c) => c.stage === '成交签约').length;
  const landed = active.filter((c) => c.lifecycle_stage === '落地').length;
  const renewing = active.filter((c) => c.lifecycle_stage === '续约').length;
  const signedDurations = customers
    .filter((c) => c.stage === '成交签约')
    .map(
      (c) => (Date.parse(c.updated_at) - Date.parse(c.created_at)) / 86_400_000,
    );
  const avgCycleDays =
    signedDurations.length > 0
      ? Math.round(
          signedDurations.reduce((s, d) => s + d, 0) / signedDurations.length,
        )
      : null;

  // ── 漏斗 ──
  const funnel = LIFECYCLE_STAGES.map((stage, i) => {
    const n = active.filter((c) => c.lifecycle_stage === stage).length;
    const prev = i > 0 ? active.filter((c) => c.lifecycle_stage === LIFECYCLE_STAGES[i - 1]).length : 0;
    return { stage, n, conv: i > 0 && prev > 0 ? Math.round((n / prev) * 100) : null };
  });

  // ── TOP5（加权金额 = 预算中值 × 成交概率；同公司多条记录取最高分去重）──
  const top = active
    .map((c) => {
      const amt = parseBudgetWan(c.budget_estimate);
      const p = c.deal_probability ?? 0;
      return { id: c.id, name: c.name, amt, p, score: amt * (p / 100) };
    })
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((t, i, arr) => arr.findIndex((x) => x.name === t.name) === i)
    .slice(0, 5);

  // ── 行业 / 区域 ──
  const byCount = (keyOf: (c: CrmCustomer) => string) => {
    const map = new Map<string, number>();
    active.forEach((c) => {
      const k = keyOf(c);
      map.set(k, (map.get(k) ?? 0) + 1);
    });
    return [...map.entries()]
      .map(([name, n]) => ({ name, n }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 5);
  };
  const industry = byCount((c) => c.industry || '其他');
  const region = byCount((c) => shortRegion(c.region));

  // ── 实时动态流：客户新建 + 生命周期推进 + 方案报价发送 ──
  const custByid = new Map(customers.map((c) => [c.id, c]));
  interface Ev { at: number; text: string; sub: string; hot: boolean }
  const events: Ev[] = [];
  active.forEach((c) => {
    events.push({
      at: Date.parse(c.created_at),
      text: `${c.name} 新线索进入${c.pool === 'private' ? '私海' : '公海'}`,
      sub: `${c.industry || '未分类'} · ${shortRegion(c.region)}`,
      hot: false,
    });
    try {
      const hist = c.stage_history ?? [];
      hist
        .filter((h) => h.note !== '初始建档')
        .slice(-2)
        .forEach((h) =>
          events.push({
            at: Date.parse(h.at),
            text: `${c.name} 推进至 ${h.stage}`,
            sub: h.note || '阶段跃迁',
            hot: ['洽谈', '试点', '落地', '续约'].includes(h.stage),
          }),
        );
    } catch { /* history 解析失败忽略 */ }
  });
  // 方案报价：同名同版本只保留最新一条（示例数据有重复版本）
  const seenQuote = new Set<string>();
  proposals
    .slice()
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .forEach((p) => {
      const dedupeKey = `${p.name}|${p.version}`;
      if (seenQuote.has(dedupeKey)) return;
      seenQuote.add(dedupeKey);
      const cust = p.related_customer_id ? custByid.get(p.related_customer_id) : null;
      events.push({
        at: Date.parse(p.created_at),
        text: cust ? `${cust.name} 方案报价 ${p.version} 已发送` : `新方案报价 ${p.name}`,
        sub: '方案报价',
        hot: false,
      });
    });
  const feed = events
    .filter((e) => Number.isFinite(e.at))
    .sort((a, b) => b.at - a.at)
    // 同文案（同公司同动作）只保留最新一条，避免副本记录刷屏
    .filter((e, i, arr) => arr.findIndex((x) => x.text === e.text) === i)
    .slice(0, 6)
    .map((e, i) => ({ key: `ev-${i}-${e.at}`, ...e }));

  // ── 交付带 ──
  const ongoing = projects.filter((p) => p.status !== '已暂停');
  const delivery = PROJECT_STAGES.map((stage) => ({
    stage,
    n: ongoing.filter((p) => p.stage === stage).length,
  }));

  return {
    total,
    publicN,
    privateN,
    weighted,
    highIntent,
    newThisMonth,
    momLabel,
    signed,
    landed,
    renewing,
    avgCycleDays,
    funnel,
    top,
    industry,
    region,
    feed,
    delivery,
    ongoingProjects: ongoing,
  };
}

/** 项目阶段序号（PROJECT_STAGES 为字面量联合，indexOf 需按 string 数组匹配） */
function stageIdx(stage: string): number {
  return (PROJECT_STAGES as readonly string[]).indexOf(stage);
}

/** 里程碑进度：解析 acceptance_milestones 里的 M1（9/10）日期，统计已过节点 */
function milestoneProgress(p: BizProject): { done: number; total: number } | null {
  if (!p.acceptance_milestones) return null;
  const re = /M\d+[^（(;；]*[（(](\d{1,2})\s*\/\s*(\d{1,2})/g;
  const now = new Date();
  let total = 0;
  let done = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p.acceptance_milestones))) {
    total++;
    const d = new Date(now.getFullYear(), Number(m[1]) - 1, Number(m[2]));
    if (d.getTime() <= now.getTime()) done++;
  }
  return total > 0 ? { done, total } : null;
}

/* ── 视觉 ── */

const KEYFRAMES = `
@keyframes cockpitFeedIn { from { opacity: 0; translate: -10px 0; } to { opacity: 1; translate: 0 0; } }
@keyframes cockpitCardIn { from { opacity: 0; translate: 0 12px; } to { opacity: 1; translate: 0 0; } }
`;

const GOLD_BAR = 'linear-gradient(90deg, #8a5f2e 0%, #c9974f 100%)';
const CYAN_BAR = 'linear-gradient(90deg, #2e8f89 0%, #7fd8d3 100%)';
const GREEN_BAR = 'linear-gradient(90deg, #287849 0%, #6fbf8f 100%)';

function Bar({
  ratio,
  color,
  delayMs = 0,
  className,
}: {
  ratio: number;
  color: string;
  delayMs?: number;
  className?: string;
}) {
  const grown = useGrown(50 + delayMs);
  return (
    <div
      className={`h-full rounded-full transition-[width] duration-700 ease-out ${className ?? ''}`}
      style={{ width: grown ? `${Math.max(4, Math.min(100, ratio * 100))}%` : '0%', background: color }}
    />
  );
}

/* ── 主组件 ── */

export function TransactionCockpit({
  customers,
  projects,
  proposals,
}: {
  customers: CrmCustomer[];
  projects: BizProject[];
  proposals: BizProposal[];
}) {
  const data = useMemo(
    () => aggregate(customers, projects, proposals),
    [customers, projects, proposals],
  );

  const metrics: Array<{
    label: string;
    node: React.ReactNode;
    sub: string;
    link?: string;
  }> = [
    {
      label: '商机总数',
      node: <RollNum value={data.total} fmt={(n) => String(Math.round(n))} />,
      sub: `公海 ${data.publicN} · 私海 ${data.privateN}`,
      link: '/crm',
    },
    {
      label: '加权预估金额',
      node: <RollNum value={data.weighted} fmt={fmtWan} />,
      sub: 'Σ 成交概率 × 预算',
    },
    {
      label: '高意向商机',
      node: <RollNum value={data.highIntent} fmt={(n) => String(Math.round(n))} />,
      sub: '成交概率 ≥ 60%',
      link: '/crm',
    },
    {
      label: '本月新增线索',
      node: <RollNum value={data.newThisMonth} fmt={(n) => String(Math.round(n))} />,
      sub: data.momLabel,
    },
    {
      label: '已签约 · 续约',
      node: <RollNum value={data.signed + data.renewing} fmt={(n) => String(Math.round(n))} />,
      sub: `落地 ${data.landed} · 续约 ${data.renewing}`,
    },
    {
      label: '平均成交周期',
      node:
        data.avgCycleDays !== null ? (
          <RollNum value={data.avgCycleDays} fmt={(n) => `${Math.round(n)}天`} />
        ) : (
          <span>—</span>
        ),
      sub: '建档 → 签约',
    },
  ];

  const maxFunnel = Math.max(1, ...data.funnel.map((f) => f.n));
  const topMax = Math.max(1, ...data.top.map((t) => t.score));
  const indMax = Math.max(1, ...data.industry.map((d) => d.n));
  const regMax = Math.max(1, ...data.region.map((d) => d.n));

  // 代表项目：取阶段最靠前的进行中项目
  const focusProject =
    data.ongoingProjects
      .slice()
      .sort((a, b) => stageIdx(b.stage) - stageIdx(a.stage))[0] ?? null;
  const focusMs = focusProject ? milestoneProgress(focusProject) : null;

  const panel = 'rounded-xl border border-[#e8dfcf] bg-white';

  return (
    <section className="cockpit">
      <style>{KEYFRAMES}</style>

      {/* 驾驶舱岛（浅色 C 版）：暖白底 + 米金描边 */}
      <div className="rounded-2xl border border-[#e2d8cc] bg-[#fffdf8] p-4 shadow-[0_2px_18px_rgba(120,100,60,0.08)] sm:p-5">
        {/* 岛头 */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-bold text-[#a1743a]">
              交易驾驶舱 · 商机与交付
            </span>
            <span className="hidden text-[10px] tracking-widest text-[#9a8f7b]/70 sm:inline">
              TRANSACTION COCKPIT
            </span>
            <span className="flex items-center gap-1 rounded-full border border-[#a1743a]/40 px-2 py-0.5 text-[10px] text-[#a1743a]">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#a1743a]/60" />
                <span className="relative inline-flex size-1.5 rounded-full bg-[#a1743a]" />
              </span>
              实时
            </span>
          </div>
          <Link to="/crm" className="text-xs text-[#a1743a] hover:underline">
            查看 CRM 商机 →
          </Link>
        </div>

        {/* ① 指标卡 ×6 */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
          {metrics.map((m, i) => {
            const inner = (
              <div
                className={`h-full rounded-xl border border-[#e8dfcf] bg-white p-3 transition-all duration-300 hover:-translate-y-0.5 hover:border-[#c9974f]/60 hover:shadow-[0_6px_18px_rgba(161,116,58,0.14)] ${m.link ? 'cursor-pointer' : ''}`}
                style={{ animation: `cockpitCardIn 0.5s ease both`, animationDelay: `${i * 70}ms` }}
              >
                <div className="text-[11px] text-[#9a8f7b]">{m.label}</div>
                <div className="mt-1.5 text-[22px] font-bold leading-none text-[#a1743a]">
                  {m.node}
                </div>
                <div className="mt-1.5 text-[10px] text-[#9a8f7b]/90">{m.sub}</div>
              </div>
            );
            return m.link ? (
              <Link key={m.label} to={m.link} className="block">
                {inner}
              </Link>
            ) : (
              <div key={m.label}>{inner}</div>
            );
          })}
        </div>

        {/* ② 漏斗 + 实时动态 */}
        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[3fr_2fr]">
          <div className={`${panel} p-4`}>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-[#3d3427]">
                交易漏斗 · 客户生命周期
              </span>
              <span className="text-[11px] text-[#287849]">
                线索→意向{' '}
                {(() => {
                  const a = data.funnel[0]?.n ?? 0;
                  const b = data.funnel[2]?.n ?? 0;
                  return a > 0 ? `${Math.round((b / a) * 100)}%` : '—';
                })()}
              </span>
            </div>
            <div className="space-y-[9px]">
              {data.funnel.map((f, i) => (
                <div key={f.stage} className="flex items-center gap-2">
                  <span className="w-8 shrink-0 text-right text-[11px] text-[#9a8f7b]">
                    {f.stage}
                  </span>
                  <div className="h-[18px] flex-1 overflow-hidden rounded-full bg-[#f0ead9]">
                    <Bar
                      ratio={f.n / maxFunnel}
                      color={GOLD_BAR}
                      delayMs={i * 60}
                      className="opacity-[1]"
                    />
                  </div>
                  <span className="w-11 shrink-0 text-right text-[11px] font-semibold text-[#a1743a] tabular-nums">
                    {f.n} 家
                  </span>
                  <span className="w-9 shrink-0 text-right text-[10px] text-[#9a8f7b] tabular-nums">
                    {f.conv !== null ? `${f.conv}%` : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className={`${panel} p-4`}>
            <div className="mb-3 flex items-center gap-2">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#287849]/50" />
                <span className="relative inline-flex size-2 rounded-full bg-[#287849]" />
              </span>
              <span className="text-sm font-semibold text-[#3d3427]">实时交易动态</span>
            </div>
            <div className="space-y-1">
              {data.feed.length === 0 && (
                <div className="py-6 text-center text-xs text-[#9a8f7b]">
                  暂无交易动态——CRM 中新建商机或推进阶段后自动出现
                </div>
              )}
              {data.feed.map((e, i) => (
                <div
                  key={e.key}
                  className="relative rounded-lg px-3 py-[7px] transition-colors hover:bg-[#faf5ea]"
                  style={{ animation: 'cockpitFeedIn 0.4s ease both', animationDelay: `${i * 90}ms` }}
                >
                  {i < data.feed.length - 1 && (
                    <span className="absolute bottom-[-4px] left-[13px] top-[16px] w-px bg-[#e8dfcf]" />
                  )}
                  <span
                    className={`absolute left-[7px] top-[12px] size-[7px] rounded-full ${
                      e.hot ? 'bg-[#a1743a] shadow-[0_0_6px_rgba(161,116,58,0.6)]' : 'bg-[#7fd8d3]'
                    }`}
                  />
                  <div
                    className={`truncate text-[12.5px] font-medium ${
                      e.hot ? 'text-[#a1743a]' : 'text-[#3d3427]'
                    }`}
                    title={e.text}
                  >
                    {e.text}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[10px] text-[#9a8f7b]">
                    <span className="truncate">{e.sub}</span>
                    <span className="ml-2 shrink-0">{relTime(e.at)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ③ TOP5 + 行业/区域 */}
        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[3fr_2fr]">
          <div className={`${panel} p-4`}>
            <div className="mb-3 text-sm font-semibold text-[#3d3427]">
              商机金额 TOP {data.top.length}（加权预估）
            </div>
            <div className="space-y-2">
              {data.top.length === 0 && (
                <div className="py-6 text-center text-xs text-[#9a8f7b]">
                  暂无带预算与概率的商机
                </div>
              )}
              {data.top.map((t, i) => (
                <div
                  key={t.id}
                  className="group flex items-center gap-2 rounded-lg px-1 py-1 transition-all hover:bg-[#faf5ea] hover:shadow-[inset_0_0_0_1px_rgba(201,151,79,0.35)]"
                >
                  <span
                    className={`flex size-[22px] shrink-0 items-center justify-center rounded-md text-[11px] font-bold ${
                      i === 0
                        ? 'bg-[#a1743a] text-white shadow-[0_0_8px_rgba(161,116,58,0.45)]'
                        : 'bg-[#f0ead9] text-[#9a8f7b]'
                    }`}
                  >
                    {i + 1}
                  </span>
                  <span
                    className="w-[104px] shrink-0 truncate text-[12.5px] font-semibold text-[#3d3427]"
                    title={t.name}
                  >
                    {t.name}
                  </span>
                  <div className="h-3.5 flex-1 overflow-hidden rounded-full bg-[#f0ead9]">
                    <Bar
                      ratio={t.score / topMax}
                      color={GOLD_BAR}
                      delayMs={150 + i * 70}
                      className="group-hover:brightness-110"
                    />
                  </div>
                  <span className="w-[62px] shrink-0 text-right text-[12px] font-bold text-[#a1743a] tabular-nums">
                    {fmtWan(t.amt)}
                  </span>
                  <span className="w-[42px] shrink-0 rounded-full border border-[#2e8f89]/50 py-0.5 text-center text-[10px] font-medium text-[#2e8f89] tabular-nums">
                    {t.p}%
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className={`${panel} p-4`}>
            <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2">
              <div>
                <div className="mb-2 text-[13px] font-semibold text-[#3d3427]">行业分布</div>
                <div className="space-y-[9px]">
                  {data.industry.map((d, i) => (
                    <div key={d.name} className="flex items-center gap-2">
                      <span className="w-[76px] shrink-0 truncate text-[10.5px] text-[#9a8f7b]" title={d.name}>
                        {d.name}
                      </span>
                      <div className="h-3 flex-1 overflow-hidden rounded-full bg-[#eef3f1]">
                        <Bar ratio={d.n / indMax} color={CYAN_BAR} delayMs={200 + i * 60} />
                      </div>
                      <span className="w-4 shrink-0 text-right text-[10.5px] font-semibold text-[#2e8f89] tabular-nums">
                        {d.n}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="mt-3 sm:mt-0">
                <div className="mb-2 text-[13px] font-semibold text-[#3d3427]">区域分布</div>
                <div className="space-y-[9px]">
                  {data.region.map((d, i) => (
                    <div key={d.name} className="flex items-center gap-2">
                      <span className="w-[52px] shrink-0 truncate text-[10.5px] text-[#9a8f7b]">
                        {d.name}
                      </span>
                      <div className="h-3 flex-1 overflow-hidden rounded-full bg-[#eef3ee]">
                        <Bar ratio={d.n / regMax} color={GREEN_BAR} delayMs={260 + i * 60} />
                      </div>
                      <span className="w-4 shrink-0 text-right text-[10.5px] font-semibold text-[#287849] tabular-nums">
                        {d.n}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ④ 项目交付带 */}
        <div className={`${panel} mt-3 p-4`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#3d3427]">
              项目交付带 · {data.ongoingProjects.length} 个进行中项目
            </span>
            <Link to="/projects" className="text-[11px] text-[#9a8f7b] hover:text-[#a1743a]">
              查看项目 →
            </Link>
          </div>
          <div className="grid grid-cols-5 gap-2">
            {data.delivery.map((d, i) => {
              const on = d.n > 0;
              return (
                <div key={d.stage} className="relative">
                  <div
                    className={`flex h-[72px] flex-col items-center justify-center rounded-lg transition-all duration-500 ${
                      on
                        ? 'bg-[#a1743a] text-white shadow-[0_4px_14px_rgba(161,116,58,0.3)]'
                        : 'bg-[#f0ead9] text-[#b6ab94]'
                    }`}
                    style={{
                      animation: 'cockpitCardIn 0.5s ease both',
                      animationDelay: `${400 + i * 80}ms`,
                    }}
                  >
                    <span className="text-[20px] font-bold leading-none tabular-nums">{d.n}</span>
                    <span className={`mt-1.5 text-[10.5px] ${on ? 'text-[#f5e6c8]' : ''}`}>
                      {d.stage}
                    </span>
                  </div>
                  {i < data.delivery.length - 1 && (
                    <span className="absolute -right-[9px] top-[30px] size-0 border-y-[5px] border-l-[7px] border-y-transparent border-l-[#c9974f]/60" />
                  )}
                </div>
              );
            })}
          </div>
          {focusProject && (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="truncate text-[12px] text-[#6d6353]" title={focusProject.name}>
                {focusProject.name}（{focusProject.stage} · 里程碑{' '}
                {focusMs ? `${focusMs.done}/${focusMs.total}` : '制定中'}）
              </span>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#f0ead9] sm:w-1/2">
                <Bar
                  ratio={
                    focusMs
                      ? focusMs.done / focusMs.total
                      : (stageIdx(focusProject.stage) + 0.5) /
                        PROJECT_STAGES.length
                  }
                  color={GOLD_BAR}
                  delayMs={700}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
