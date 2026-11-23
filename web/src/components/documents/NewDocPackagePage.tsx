/**
 * 新建单证包（`/documents/packages/new`，原型 `newDocPackagePage`）
 *
 * ⚠️ 与原型**有一处刻意的形状差异**，必须写清楚：
 *
 * 原型的「新建单证包」是创建一个**独立实体**（自己填目的地、条款、负责人、语言）。
 * 我们的单证包是**订单的投影**（见 `doc-package.ts`），不能脱离订单存在——
 * 若允许手工填一张和订单无关的包，就会出现"包里有 7 份单证、关联订单是空的"这种孤儿数据。
 *
 * 所以这一页的语义是「**先选订单，再确认规则命中**」：
 *   1. 选订单 → 自动带出客户/金额/条款/船期（全部只读，来源订单）
 *   2. 目的地 / 条款 / 到期日可改，改的是**这一包的校验口径**，改了会重新命中规则
 *   3. 右栏实时显示规则命中了哪几条清单、带出哪些必备单证（真实调 `/checklists`）
 *   4. 主按钮是「按该订单打开单证包」——因为包已经随着订单存在了，
 *      "创建"这个动作在本系统里等于"打开"。
 *
 * 提交按钮**不假装创建**：没有写接口，就不给一个会报错的"创建"按钮。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Globe2, Info, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CARD, PageBody, Panel } from '@/components/biz/ui';
import {
  getDocumentBoard,
  listChecklists,
  listDocumentTypes,
  type DocBoardOrder,
  type DocumentType,
} from '@/services/documents-api';
import { fmtMoney } from './doc-package';

const FIELD = 'mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-[13px] text-foreground outline-none focus:ring-2 focus:ring-ring';
const LABEL = 'text-[11px] font-medium text-muted-foreground';

/** 条款里取贸易术语：'FOB Ningbo' → 'FOB'（后端清单按术语精确匹配，必须干净） */
function incotermOf(terms: string | null | undefined): string {
  const head = String(terms ?? '').trim().split(/[\s/]+/)[0] ?? '';
  return head.toUpperCase();
}

export function NewDocPackagePage() {
  const navigate = useNavigate();
  const [orders, setOrders] = useState<DocBoardOrder[]>([]);
  const [types, setTypes] = useState<DocumentType[]>([]);
  const [loading, setLoading] = useState(true);

  const [orderId, setOrderId] = useState('');
  const [destination, setDestination] = useState('');
  const [terms, setTerms] = useState('');
  const [due, setDue] = useState('');
  const [language, setLanguage] = useState('英文');
  const [manualDocs, setManualDocs] = useState<Set<string>>(new Set());

  /** 规则命中结果（真实接口，不是写死的 CI/PL/BL/CO/INS） */
  const [resolved, setResolved] = useState<{ required: string[]; names: string[] } | null>(null);
  const [resolving, setResolving] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [boardRes, typesRes] = await Promise.all([
          getDocumentBoard({ limit: 500 }),
          listDocumentTypes().catch(() => ({ types: [] as DocumentType[] })),
        ]);
        if (!alive) return;
        setOrders(boardRes.orders ?? []);
        setTypes(typesRes.types ?? []);
      } catch (err) {
        toast.error(`订单加载失败：${(err as Error).message}`);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const selected = useMemo(
    () => orders.find((o) => o.order_id === orderId) ?? null,
    [orders, orderId],
  );

  /** 选订单：把订单头带到表单（用户仍可改，改的是校验口径） */
  const pickOrder = (id: string) => {
    setOrderId(id);
    const o = orders.find((x) => x.order_id === id);
    setDestination(o?.destination ?? '');
    setTerms(o?.delivery_term ?? '');
    setDue(o?.ship_date ? String(o.ship_date).slice(0, 10) : '');
    setManualDocs(new Set());
  };

  /** 条款/目的地变了就重新命中（300ms 防抖，避免每敲一个字打一次接口） */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setResolving(true);
      void listChecklists(incotermOf(terms) || undefined, destination.split(/[·,，]/)[0]?.trim() || undefined)
        .then((res) => setResolved({ required: res.resolved.required, names: res.resolved.names }))
        .catch(() => setResolved(null))
        .finally(() => setResolving(false));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [terms, destination]);

  const typeName = (code: string) => types.find((t) => t.code === code)?.name ?? code;

  const checkedDocs = useMemo(() => {
    const base = resolved?.required ?? [];
    const merged = new Set([...base, ...manualDocs]);
    return [...merged];
  }, [resolved, manualDocs]);

  const toggle = (code: string) => {
    const next = new Set(manualDocs);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    setManualDocs(next);
  };

  const openPackage = () => {
    if (!selected) {
      toast.error('先选一张来源订单');
      return;
    }
    // 明确告诉用户：包不是这里"创建"的，是订单带来的
    toast.success(`单证包随订单生成，正在打开 ${selected.order_no ?? selected.order_id}`);
    navigate(`/documents/packages/${encodeURIComponent(selected.order_id)}`);
  };

  return (
    // 表单页收窄到 1280：全宽下「目的国 / 贸易条款」这些短输入框会被拉到 1600+，
    // 标签与输入框相距半屏，反而更难填（列表/详情页仍是全宽，见 ui.tsx）
    <PageBody maxWidth="wide">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
            NEW DOCUMENT PACKAGE
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-foreground">新建单证包</h1>
          <p className="mt-1 text-[11px] text-muted-foreground">
            选一张订单和目标市场，系统按规则带出必备单证。单证包随订单生成，不能脱离订单单独存在。
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8 text-[11px]"
          onClick={() => navigate('/documents')}
        >
          <ArrowLeft className="mr-1 size-3" /> 返回单证包
        </Button>
      </header>

      <div className="grid gap-4 lg:grid-cols-[1fr_320px] lg:items-start">
        <section className={[CARD, 'p-5'].join(' ')}>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> 正在读取订单…
            </div>
          ) : orders.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
              <p className="text-sm text-foreground">当前订单源没有可用的销售订单</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                单证包随已确认的销售订单生成。订单源为空时，这里没有可选的订单。
              </p>
            </div>
          ) : (
            <>
              <div>
                <h2 className="text-[13px] font-semibold text-foreground">订单与目的地</h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  客户、金额、付款条件全部继承自订单，本页不重复录入。
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="sm:col-span-2">
                    <span className={LABEL}>来源订单 *</span>
                    <select
                      className={FIELD}
                      value={orderId}
                      onChange={(e) => pickOrder(e.target.value)}
                    >
                      <option value="">请选择订单</option>
                      {orders.map((o) => (
                        <option key={o.order_id} value={o.order_id}>
                          {o.order_no ?? o.order_id} · {o.customer_name ?? '未命名客户'} ·{' '}
                          {fmtMoney(o.total_amount, o.currency)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label>
                    <span className={LABEL}>目的国 / 港口 *</span>
                    <Input
                      className="mt-1 h-9 text-[13px]"
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                      placeholder="例如：德国 · Hamburg"
                    />
                  </label>

                  <label>
                    <span className={LABEL}>贸易条款</span>
                    <Input
                      className="mt-1 h-9 text-[13px]"
                      value={terms}
                      onChange={(e) => setTerms(e.target.value)}
                      placeholder="例如：FOB Ningbo"
                    />
                  </label>

                  <label>
                    <span className={LABEL}>到期日（默认取船期）</span>
                    <Input
                      type="date"
                      className="mt-1 h-9 text-[13px]"
                      value={due}
                      onChange={(e) => setDue(e.target.value)}
                    />
                  </label>

                  <label>
                    <span className={LABEL}>单据语言</span>
                    <select
                      className={FIELD}
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                    >
                      <option>英文</option>
                      <option>中英文</option>
                      <option>目的国语言</option>
                    </select>
                  </label>

                  <div className="sm:col-span-2 rounded-lg bg-secondary/60 px-3 py-2">
                    <p className="text-[11px] text-muted-foreground">
                      包负责人：订单源未提供该字段，创建后在单证包详情里显示为「—」。
                      如需分派，需要在订单上加负责人字段（docs/142 §4 契约）。
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-5 border-t border-border/60 pt-4">
                <h2 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                  必备单证
                  {resolving && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
                </h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {resolved && resolved.names.length > 0
                    ? `已命中：${resolved.names.join(' + ')}。以下清单可手动增减，改动只影响本次核对口径。`
                    : '暂未命中规则，可手工勾选。'}
                </p>

                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {(types.length > 0
                    ? types.map((t) => t.code)
                    : resolved?.required ?? []
                  ).map((code) => {
                    const on = checkedDocs.includes(code);
                    return (
                      <label
                        key={code}
                        className={[
                          'flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 transition-colors',
                          on ? 'border-primary/40 bg-accent/40' : 'border-border/70 hover:bg-secondary/60',
                        ].join(' ')}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 size-3.5 accent-[var(--brand-500)]"
                          checked={on}
                          onChange={() => toggle(code)}
                        />
                        <span className="min-w-0">
                          <span className="block text-[13px] text-foreground">{typeName(code)}</span>
                          <span className="block text-[10px] text-muted-foreground">
                            {code}
                            {/* 三种状态分开写：未勾的不能标「手工添加」（那会读成已经加了） */}
                            {(resolved?.required ?? []).includes(code)
                              ? ' · 规则命中'
                              : on
                                ? ' · 手工添加'
                                : ' · 可选'}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-4">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-[11px]"
                  onClick={() => navigate('/documents')}
                >
                  取消
                </Button>
                <Button size="sm" className="h-8 text-[11px]" onClick={openPackage} disabled={!selected}>
                  按该订单打开单证包 <ArrowRight className="ml-1 size-3" />
                </Button>
              </div>
            </>
          )}
        </section>

        <div className="flex flex-col gap-4">
          <Panel title={<span className="flex items-center gap-1.5"><Globe2 className="size-3.5 text-muted-foreground" />规则命中</span>}>
            <div className="space-y-2 px-5 pb-4">
              <Row label="贸易术语" value={incotermOf(terms) || '—'} />
              <Row label="目的地" value={destination || '—'} />
              <Row label="单据语言" value={language} />
              <Row
                label="命中清单"
                value={
                  resolving
                    ? '匹配中…'
                    : resolved && resolved.names.length > 0
                      ? resolved.names.join(' / ')
                      : '无'
                }
              />
              <Row
                label="推荐单证"
                value={
                  resolved && resolved.required.length > 0
                    ? resolved.required.map(typeName).join(' · ')
                    : '—'
                }
              />
              <p className="mt-1 flex gap-1.5 rounded-lg bg-secondary/60 px-2.5 py-2 text-[11px] text-muted-foreground">
                <Info className="mt-px size-3 shrink-0" />
                <span>
                  规则按「贸易术语 → 通用 → 目的国」叠加拿取。目的国规则写在单证规则库里，
                  新增市场要先在「模板与规则」加一条，否则只会命中术语通用清单。
                </span>
              </p>
            </div>
          </Panel>

          <Panel title={<span className="flex items-center gap-1.5"><CheckCircle2 className="size-3.5 text-muted-foreground" />打开后会怎样</span>}>
            <ul className="space-y-2 px-5 pb-4 text-[11px] text-muted-foreground">
              <li>· 按订单带出客户、金额、条款与船期，不重复录入</li>
              <li>· 每份必备单证一列，缺的标「待生成」并给生成入口</li>
              <li>· 字段缺失时标待补齐，不阻塞其它单证生成</li>
              <li>· 生成后进入审核与版本管理，制单人不能自审</li>
            </ul>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span>
      {/* 不 truncate：推荐单证动辄五六个中文名，截断后只剩「商业发票 装箱单 提…」等于没说 */}
      <span className="min-w-0 break-words text-right text-[12px] leading-snug text-foreground">
        {value}
      </span>
    </div>
  );
}

export default NewDocPackagePage;
