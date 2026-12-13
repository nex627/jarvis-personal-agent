// 准备投标（海江演示，2026-12-10）
//
// 标书不是一份独立文档，是线索的一个状态。所以入口在线索行尾 ⋯ 里，不新开一个「标书管理」页。
//
// 抽屉三步，一屏内完成：
//   ① 选投标主体（只显示代号 HJ-A/B/C，不暴露集团结构）
//   ② 看响应清单（实抓公告正文 → 拆条款 → 逐条给证据位），顺带查出查重三态
//   ③ 生成 .docx 初稿 → 自动登记为「在写」，查重状态随之变化
//
// 为什么抽屉里是"条目"不是"表格"：抽屉宽 768px，五列表格必然横向滚动。
// 表格形态放进 docx（A4 纸宽才装得下），屏幕上按条目读更顺。
//
// 数据来源：/base-test/hj-api/*（宿主 9207，nginx 反代），不经过底座 base-server。
import { useEffect, useMemo, useState } from 'react';
import { Calculator, ChevronDown, Download, ExternalLink, Loader2, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { withBasePath } from '@/utils/url';
import { importBidToMaterials } from './bidTransfer';

/* ── 数据类型（对应 /hj-api 的返回）────────────────────────────────────── */
export type BidLead = {
  id: string;
  title: string;
  url: string;
  region: string | null;
  purchaser: string | null;
  agency: string | null;
  deadline: string | null;
  projectKey: string;
};

type Clause = {
  seq: number;
  type: string;
  title: string;
  requirement: string;
  response: string;
  evidence: string;
  substantive: boolean;
};

type ReqResp = {
  draft: Clause[];
  devices: string[];
  byType: Record<string, number>;
  itemCount: number;
  substantiveCount: number;
  pendingEvidence: number;
  cached: boolean;
  fetchedAt: string;
  note: string;
  warning?: string | null;
};

type OrgRow = { org: string; label: string; status: string; at: string };

type Uniqueness = {
  state: 'clear' | 'self' | 'conflict' | 'unknown';
  message: string;
  others?: OrgRow[];
  mine?: OrgRow[];
  note?: string;
};

/* 投标主体：只给代号。集团里有几家公司、谁投哪个标段，不在界面上展开。 */
const BIDDERS = ['HJ-A', 'HJ-B', 'HJ-C'] as const;
const bidderLabel = (code: string) => `海江-${code.replace(/^HJ-/, '')} 公司`;

const p2 = (n: number) => String(n).padStart(2, '0');
function hhmm(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/** 抽屉里同一时刻只做一件事：先抓清单，抓到才谈查重与生成 */
type Phase = 'loading' | 'ready' | 'failed';

export default function BidDrawer({
  lead,
  onClose,
}: {
  lead: BidLead | null;
  onClose: () => void;
}) {
  const [bidder, setBidder] = useState<string>('HJ-A');
  const [phase, setPhase] = useState<Phase>('loading');
  const [req, setReq] = useState<ReqResp | null>(null);
  const [reqErr, setReqErr] = useState<{ message: string; hint?: string } | null>(null);
  const [uni, setUni] = useState<Uniqueness | null>(null);
  const [docxBusy, setDocxBusy] = useState(false);
  const [docxErr, setDocxErr] = useState<string | null>(null);
  const [docxOk, setDocxOk] = useState<string | null>(null);
  /** P4：生成初稿后（=登记在写），可一键转入核算 —— 线索→标书→核算 一条业务走到底 */
  const [transferred, setTransferred] = useState(false);
  /** 格式性条款是否展开：默认收起（观众是老板，他要看"哪几条会否决我"，不是 32 条作业清单） */
  const [showAll, setShowAll] = useState(false);

  const leadId = lead?.id ?? '';

  /* 打开即实抓（fresh=1）：演示时要看到"刚刚从公告拆出来的"，不是六小时前的缓存 */
  useEffect(() => {
    if (!leadId) return;
    let alive = true;
    setPhase('loading');
    setReq(null);
    setReqErr(null);
    setUni(null);
    setDocxErr(null);
    setDocxOk(null);
    setTransferred(false);
    setShowAll(false);

    fetch(withBasePath(`/hj-api/requirements?leadId=${encodeURIComponent(leadId)}&fresh=1`), {
      cache: 'no-store',
    })
      .then(async (r) => {
        const j = (await r.json()) as ReqResp & { error?: string; hint?: string; message?: string };
        if (!r.ok || j.error) {
          throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { hint: j.hint, detail: j.message });
        }
        return j as ReqResp;
      })
      .then((j) => {
        if (!alive) return;
        setReq(j);
        setPhase('ready');
      })
      .catch((e: Error & { hint?: string }) => {
        if (!alive) return;
        setReqErr({ message: e.message, hint: e.hint });
        setPhase('failed');
      });

    return () => {
      alive = false;
    };
  }, [leadId]);

  /* 查重跟主体走：换主体就重查（同一项目 A 公司登记过，B 公司看是"冲突"） */
  const projectKey = lead?.projectKey ?? '';
  useEffect(() => {
    if (!projectKey) return;
    let alive = true;
    fetch(
      withBasePath(
        `/hj-api/uniqueness?projectKey=${encodeURIComponent(projectKey)}&bidderOrg=${encodeURIComponent(bidder)}`,
      ),
      { cache: 'no-store' },
    )
      .then((r) => r.json() as Promise<Uniqueness>)
      .then((j) => {
        if (alive) setUni(j);
      })
      .catch(() => {
        if (alive) setUni(null);
      });
    return () => {
      alive = false;
    };
  }, [projectKey, bidder]);

  const stats = useMemo(() => {
    if (!req) return null;
    const pendingKinds = new Set(
      req.draft.map((x) => x.evidence).filter(Boolean).map((e) => e.replace(/^【待填：|】$/g, '')),
    );
    return {
      total: req.itemCount,
      substantive: req.substantiveCount,
      pendingKinds: pendingKinds.size,
      devices: req.devices.length,
    };
  }, [req]);

  /* 实质性 / 格式性分组。substantive 是抽取阶段就判断好的字段（影响资格审查结论的条款），
     这里只是决定"先给谁看"，没有新增任何判断逻辑 —— 也就没有新增出错面。
     若一条实质性都没有，就全展开：抽屉里空一片比乱更糟。 */
  const groups = useMemo(() => {
    const all = req?.draft ?? [];
    return {
      subs: all.filter((x) => x.substantive),
      rest: all.filter((x) => !x.substantive),
      all,
    };
  }, [req]);

  async function makeDocx() {
    if (!lead) return;
    setDocxBusy(true);
    setDocxErr(null);
    setDocxOk(null);
    try {
      const r = await fetch(withBasePath('/hj-api/docx'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          leadId: lead.id,
          bidderOrg: bidder,
          draft: req?.draft ?? [],
          devices: req?.devices ?? [],
        }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error || `HTTP ${r.status}`);
      }
      const cd = r.headers.get('content-disposition') || '';
      const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
      const name = m ? decodeURIComponent(m[1]) : `${lead.title.slice(0, 40)}.docx`;
      const blob = await r.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      a.click();
      URL.revokeObjectURL(href);

      // 生成了就登记为「在写」——这是查重能生效的前提，不登记等于没投过
      await fetch(withBasePath('/hj-api/register'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectKey: lead.projectKey,
          bidderOrg: bidder,
          title: lead.title,
          status: 'drafting',
        }),
      }).catch(() => null);

      const again = await fetch(
        withBasePath(
          `/hj-api/uniqueness?projectKey=${encodeURIComponent(lead.projectKey)}&bidderOrg=${encodeURIComponent(bidder)}`,
        ),
        { cache: 'no-store' },
      )
        .then((x) => x.json() as Promise<Uniqueness>)
        .catch(() => null);
      if (again) setUni(again);

      setDocxOk(`已生成并下载，同时登记为「在写」（${bidderLabel(bidder)}）`);
    } catch (e) {
      setDocxErr(String((e as Error).message || e));
    } finally {
      setDocxBusy(false);
    }
  }

  /** P4 转入核算：项目名/客户/地区/预算自动带过去，bidProjectKey 记住来源。
      演示版写 localStorage（bidTransfer），接 materials.db 时换成 POST。 */
  function transferToMaterials() {
    if (!lead) return;
    importBidToMaterials({
      projectKey: lead.projectKey,
      title: lead.title,
      purchaser: lead.purchaser,
      agency: lead.agency,
      region: lead.region,
      bidderOrg: bidder,
    });
    setTransferred(true);
  }

  const open = !!lead;

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      {/* 宽度：Sheet 原始组件的默认值是 data-[side=right]:sm:max-w-sm（变体类），
          直接写 sm:max-w-3xl 不会覆盖它（tailwind-merge 不跨变体去重，两边都生效，
          后者按样式表顺序反而赢）。所以用同样的变体前缀重写一次。
          mat-lg-pop：leads 页字级对齐 materials 新档后，弹层同步挂映射（2026-12-11）。 */}
      <SheetContent className="mat-lg-pop flex w-full flex-col gap-0 data-[side=right]:sm:max-w-3xl">
        <SheetHeader className="flex-none">
          <SheetTitle className="pr-8 text-[15px] leading-snug">{lead?.title ?? ''}</SheetTitle>
          <SheetDescription className="text-[11px] leading-relaxed">
            {[lead?.region, lead?.purchaser, lead?.deadline ? `截止 ${lead.deadline}` : null]
              .filter(Boolean)
              .join(' · ') || '—'}
          </SheetDescription>
        </SheetHeader>

        {/* ① 投标主体：只给代号 */}
        <div className="flex flex-none items-center gap-2 border-b border-navy-900/[0.06] px-4 pb-3">
          <span className="text-[11px] text-muted-foreground">投标主体</span>
          <div className="flex items-center gap-1">
            {BIDDERS.map((b) => (
              <Button
                key={b}
                size="xs"
                variant={b === bidder ? 'default' : 'outline'}
                onClick={() => setBidder(b)}
                className="tabular-nums"
              >
                {b}
              </Button>
            ))}
          </div>
          <span className="ml-auto text-[11px] text-muted-foreground">{bidderLabel(bidder)}</span>
        </div>

        {/* ② 查重三态：告警不拦截。硬禁会让人绕开系统，查重反而失效。 */}
        <div className="flex-none px-4 pt-3">
          <UniqBar uni={uni} bidder={bidder} />
        </div>

        {/* ③ 响应清单 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
          {phase === 'loading' && (
            <div className="flex items-center gap-2 py-10 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在抓取公告正文并逐条拆解资格要求…（约 3–10 秒，现场实抓，不是样例）
            </div>
          )}

          {phase === 'failed' && (
            <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive">
              <b className="font-semibold">抓取失败：{reqErr?.message}</b>
              <div className="mt-1 leading-relaxed text-destructive/80">
                {reqErr?.hint || '源站超时或页面结构变化。'}
              </div>
              {lead?.url && (
                <a
                  href={lead.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1.5 inline-flex items-center gap-1 underline"
                >
                  打开原文人工核对 <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}

          {phase === 'ready' && req && (
            <>
              <div className="mb-2 flex items-baseline gap-3 pt-3">
                <span className="text-[13px] font-semibold text-navy-900">资格要求响应清单</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {stats?.total ?? 0} 条 · 实质性 {stats?.substantive ?? 0} 条 · 待备材料{' '}
                  {stats?.pendingKinds ?? 0} 类
                  {stats?.devices ? ` · 设备 ${stats.devices} 项` : ''}
                </span>
                <span className="ml-auto text-[11px] text-muted-foreground">
                  {req.cached ? '缓存' : '实抓'} {hhmm(req.fetchedAt)}
                </span>
              </div>

              {req.warning && (
                <div className="mb-2 rounded-lg border border-amber-600/25 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-700">
                  {req.warning}
                </div>
              )}

              {!req.draft.length && (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  该公告正文未含可拆解的资格要求条款。可打开原文核对，或直接按招标文件编写。
                </p>
              )}

              <div className="divide-y divide-navy-900/[0.05]">
                {(groups.subs.length === 0 || showAll ? groups.all : groups.subs).map((x) => (
                  <ClauseRow key={x.seq} x={x} />
                ))}
              </div>

              {/* 折叠条：格式性条款不是"不重要"，是"照着模板填就行"。
                  展开后按原序号列出 —— 序号必须和 docx 里的编号一致，不能重排。 */}
              {groups.subs.length > 0 && groups.rest.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  data-folded={showAll ? '0' : '1'}
                  className="mt-2 flex w-full items-center gap-2 rounded-lg border border-dashed border-navy-900/[0.14] px-3 py-2 text-left text-[11px] text-muted-foreground transition-colors hover:bg-navy-900/[0.02]"
                >
                  <ChevronDown className={`h-3.5 w-3.5 flex-none transition-transform ${showAll ? 'rotate-180' : ''}`} />
                  <span className="min-w-0">
                    {showAll ? (
                      <>收起这 <b className="font-semibold text-navy-900">{groups.rest.length}</b> 条格式性条款</>
                    ) : (
                      <>
                        另外 <b className="font-semibold text-navy-900">{groups.rest.length}</b> 条为格式性条款
                        （营业执照、承诺书一类，照模板填即可；<b className="font-medium text-navy-900/70">编号沿用原序号</b>）
                      </>
                    )}
                  </span>
                </button>
              )}

              <p className="mt-3 border-t border-navy-900/[0.06] pt-2 text-[11px] leading-relaxed text-muted-foreground">
                {req.note ||
                  '清单由公告正文逐条拆出，未编造任何资质、业绩、证书编号。标注「需备材料」的须投标人提供原件核验。'}
              </p>
            </>
          )}
        </div>

        {/* ④ 生成 docx */}
        <div className="flex-none border-t border-navy-900/[0.06] px-4 py-3">
          {docxOk && (
            <div className="mb-2 rounded-lg border border-primary/25 bg-primary/[0.06] px-2.5 py-1.5 text-[11px] text-primary">
              {docxOk}
            </div>
          )}
          {docxErr && (
            <div className="mb-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive">
              生成失败：{docxErr}
            </div>
          )}
          <div className="flex items-center gap-2">
            <span className="text-[11px] leading-relaxed text-muted-foreground">
              生成的是<b className="font-semibold text-foreground">资格响应部分</b>初稿（封面 + 响应表 + 待补清单），
              证书编号、业绩合同一律留空待填。
            </span>
            <div className="ml-auto flex flex-none items-center gap-1.5">
              {/* P4 转入核算：中标后要报价，报价前要核算成本 —— 这就是两个模块的连接点。
                  生成初稿（=登记在写）后出现；转过去后核算台账多一行「源：投标」。 */}
              {(docxOk || transferred) && (
                <Button size="sm" variant={transferred ? 'outline' : 'default'} disabled={transferred} onClick={transferToMaterials}>
                  <Calculator className="mr-1 h-3.5 w-3.5" />
                  {transferred ? '已转入核算' : '转入核算'}
                </Button>
              )}
              <Button
                size="sm"
                disabled={phase !== 'ready' || !req?.draft.length || docxBusy}
                onClick={() => void makeDocx()}
              >
                {docxBusy ? (
                  <>
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                    生成中
                  </>
                ) : (
                  <>
                    <Download className="mr-1 h-3.5 w-3.5" />
                    生成标书初稿
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** 单条条款：序号 + 类型胶囊 + 正文 + 需备材料。折叠与展开共用同一个渲染，避免两套长相。 */
function ClauseRow({ x }: { x: Clause }) {
  return (
    <div className="flex gap-3 py-2.5" data-clause={x.seq} data-substantive={x.substantive ? '1' : '0'}>
      <span className="w-5 flex-none pt-0.5 text-right text-[11px] tabular-nums text-muted-foreground">
        {x.seq}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex rounded-full bg-navy-900/[0.05] px-2 py-0.5 text-[11px] font-medium text-navy-900/75">
            {x.type}
          </span>
          {x.substantive && (
            <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
              实质性
            </span>
          )}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-navy-900">{x.requirement}</p>
        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
          {x.evidence ? (
            <>
              需备材料：<span className="text-amber-700">{x.evidence.replace(/^【待填：|】$/g, '')}</span>
            </>
          ) : (
            '承诺响应即可，无需另附材料'
          )}
        </p>
      </div>
    </div>
  );
}

/** 查重三态条：绿=可投、灰=自己已登记、红=别家已登记 */
function UniqBar({ uni, bidder }: { uni: Uniqueness | null; bidder: string }) {
  if (!uni) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-navy-900/[0.08] px-3 py-2 text-[11px] text-muted-foreground">
        <ShieldQuestion className="h-3.5 w-3.5" />
        正在查询本项目标书登记情况…
      </div>
    );
  }

  if (uni.state === 'conflict') {
    return (
      <div className="rounded-lg border border-destructive/35 bg-destructive/[0.06] px-3 py-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-destructive">
          <ShieldAlert className="h-3.5 w-3.5" />
          {uni.message}
        </div>
        <div className="mt-1 text-[11px] leading-relaxed text-destructive/80">
          {uni.note}
          {(uni.others ?? []).length > 0 && (
            <span className="ml-1">
              （{uni.others!.map((o) => `${o.label} ${hhmm(o.at)}`).join('；')}）
            </span>
          )}
        </div>
      </div>
    );
  }

  if (uni.state === 'self') {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-navy-900/[0.10] bg-navy-900/[0.03] px-3 py-2 text-[11px] text-navy-900/75">
        <ShieldCheck className="h-3.5 w-3.5" />
        {uni.message}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/[0.06] px-3 py-2 text-[11px] text-primary">
      <ShieldCheck className="h-3.5 w-3.5" />
      {bidder} 可投：本项目下无其他公司标书登记
    </div>
  );
}
