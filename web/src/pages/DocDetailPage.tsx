/**
 * 单份单证详情整页 `/documents/:id`（docs/145 §2.1 第四项）
 *
 * 原型 `docDetailPage()` 结构：
 *   entity-hero（单证代码 · id · 单证包 / 类型 + 状态 + 版本 / 关联订单·客户·目的地·负责人·到期）
 *   → 左：单证预览（按字段生成）+ 版本与审核（两列时间线）
 *   → 右：关键字段 / 审核动作 / 关联对象
 *
 * 数据用单证域现有管线：`listDocuments({ include_superseded: true })` 拉全量按 id 找
 * （后端无按 id 单取接口）；审核动作直接复用 transitionDocument / reissueDocument /
 * patchDocument，改完回到本页刷新，不另造状态。
 *
 * 取舍（不编数）：
 *   - TradeDocument.meta 里的单证字段不固定 → 有的就渲染，没有的用 doc_no/doc_date/
 *     issuer/expires_at 这些真字段；「预览」是字段表，不是伪造的 PDF 版面；
 *   - 原型 versions[] / audit[] 是结构化历史，我们只有当前 version + reviewed_by/at +
 *     created_at → 只显示这些真值，历史版本时间线用「生成记录」按当前 version 说明，
 *     不编造逐条版本记录；
 *   - 目的地/负责人：TradeDocument 没有这两个字段 → `—`，不猜。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Download,
  FileText,
  Info,
  Link2,
  RotateCcw,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageBody, Panel } from '@/components/biz/ui';
import {
  listDocuments,
  patchDocument,
  reissueDocument,
  statusLabelOf,
  transitionDocument,
  type TradeDocument,
} from '@/services/documents-api';

const STATUS_CLASS: Record<string, string> = {
  draft: 'bg-muted text-muted-foreground',
  pending_review: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  issued: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  archived: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  rejected: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  superseded: 'bg-muted text-muted-foreground line-through',
};

/** meta 里的单证字段 → 展示用键值对（值可能是任意 JSON 标量） */
function metaEntries(meta: Record<string, unknown> | null | undefined): Array<[string, string]> {
  if (!meta || typeof meta !== 'object') return [];
  return Object.entries(meta)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
}

export default function DocDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [doc, setDoc] = useState<TradeDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await listDocuments({ include_superseded: true, page_size: 500 });
      const hit = (res.documents ?? []).find((d) => d.id === id) ?? null;
      setDoc(hit);
    } catch {
      /* 保留空态 */
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const fields = useMemo(() => {
    if (!doc) return [];
    const base: Array<[string, string]> = [
      ['单证编号', doc.doc_no || '—'],
      ['单证日期', doc.doc_date ? String(doc.doc_date).slice(0, 10) : '—'],
      ['签发机构', doc.issuer || '—'],
      ['签发日期', doc.issued_at ? String(doc.issued_at).slice(0, 10) : '—'],
      ['到期日', doc.expires_at ? String(doc.expires_at).slice(0, 10) : '—'],
    ];
    const meta = metaEntries(doc.meta).filter(([k]) => !base.some(([bk]) => bk === k));
    return [...base, ...meta].slice(0, 12);
  }, [doc]);

  const doTransition = async (action: 'submit' | 'approve' | 'reject' | 'archive' | 'reopen', note?: string) => {
    if (!doc) return;
    setBusy(true);
    try {
      await transitionDocument(doc.id, action, note);
      toast.success('单证状态已更新');
      await load();
    } catch (err) {
      toast.error(`操作失败：${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const doReissue = async () => {
    if (!doc) return;
    const reason = window.prompt('重新签发原因（可留空）') ?? '';
    setBusy(true);
    try {
      await reissueDocument(doc.id, reason.trim() || undefined);
      toast.success(`已生成 v${doc.version + 1} 草稿，旧版本标记为「已被替代」`);
      await load();
    } catch (err) {
      toast.error(`操作失败：${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const doPatchNo = async () => {
    if (!doc) return;
    const value = window.prompt('单证编号', doc.doc_no || '') ?? '';
    if (!value.trim()) return;
    setBusy(true);
    try {
      await patchDocument(doc.id, { doc_no: value.trim() });
      toast.success('单证编号已保存');
      await load();
    } catch (err) {
      toast.error(`操作失败：${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const doDownload = () => {
    if (!doc?.file_ref) {
      toast.info('该单证暂无可下载文件（file_ref 为空）');
      return;
    }
    const fileId = String(doc.file_ref).replace(/^files\//, '');
    window.open(`/api/business/files/${encodeURIComponent(fileId)}/download`, '_blank');
  };

  if (loading) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center text-sm text-muted-foreground">正在加载单证…</div>
      </PageBody>
    );
  }
  if (!doc) {
    return (
      <PageBody>
        <div className="px-6 py-16 text-center">
          <p className="text-sm text-foreground">没有找到这份单证</p>
          <p className="mt-1 text-xs text-muted-foreground">它可能已被删除，或链接里的编号不正确。</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate('/documents')}>
            <ArrowLeft className="mr-1 size-3.5" /> 返回单证包列表
          </Button>
        </div>
      </PageBody>
    );
  }

  const generated = doc.review_status !== 'draft';
  const statusText = statusLabelOf(doc.review_status);

  return (
    <PageBody>
      {/* ── 实体头 ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-600">
          <FileText className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {doc.doc_type || 'DOCUMENT'} · {doc.id} · {doc.order_no || doc.order_id}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">{doc.doc_type_name || doc.name}</h1>
            <Badge variant="outline" className={STATUS_CLASS[doc.review_status] ?? 'bg-muted text-muted-foreground'}>
              {statusText}
            </Badge>
            <Badge variant="outline">v{doc.version}</Badge>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            关联 {doc.order_no || doc.order_id} · {doc.customer_name || '客户未接入'} · 目的地 — · 负责人 — · 到期 {doc.expires_at ? String(doc.expires_at).slice(0, 10) : '—'}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/documents/packages/${encodeURIComponent(doc.order_id)}`}>
            <Button variant="outline" size="sm">
              <ArrowLeft className="mr-1 size-3.5" /> 返回单证包
            </Button>
          </Link>
          <Button variant="outline" size="sm" disabled={busy} onClick={doPatchNo}>
            <FileText className="mr-1 size-3.5" /> 编辑字段
          </Button>
          {generated ? (
            <Button size="sm" onClick={doDownload}>
              <Download className="mr-1 size-3.5" /> 下载 / 打印
            </Button>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void doTransition('submit')}>
              <ShieldCheck className="mr-1 size-3.5" /> 提交审核
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        {/* ── 左栏 ─────────────────────────────────────────────────── */}
        <div className="space-y-4 xl:col-span-2">
          <Panel
            title="单证预览"
            subtitle={generated ? '按当前字段生成，下载前请核对' : '单证尚未生成，以下为字段占位预览'}
          >
            <div className="px-5 py-4">
              {!generated && (
                <div className="mb-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  单证还在草稿状态，补齐关键字段并提交审核后才能签发。
                </div>
              )}
              <div className="rounded-lg border border-border/70 bg-background">
                <div className="border-b border-border/70 px-4 py-3 text-center text-sm font-semibold tracking-wide">
                  {doc.doc_type_name || doc.name}
                </div>
                <dl className="grid gap-x-6 gap-y-2 px-4 py-4 sm:grid-cols-2">
                  {fields.map(([k, v]) => (
                    <div key={k} className="flex items-start justify-between gap-3 text-sm">
                      <dt className="shrink-0 text-muted-foreground">{k}</dt>
                      <dd className={`text-right ${v === '—' ? 'text-muted-foreground' : 'text-foreground'}`}>{v}</dd>
                    </div>
                  ))}
                </dl>
                {doc.reject_reason && (
                  <p className="border-t border-border/70 px-4 py-3 text-sm text-rose-600 dark:text-rose-400">
                    驳回理由：{doc.reject_reason}
                  </p>
                )}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                这是字段预览，不是文件版面；正式 PDF 以签发后下载的文件为准。
              </p>
            </div>
          </Panel>

          <Panel title="版本与审核" subtitle="当前版本与审核结果">
            <div className="grid gap-6 px-5 py-4 sm:grid-cols-2">
              <div>
                <div className="mb-2 text-xs font-medium text-muted-foreground">版本记录</div>
                <div className="flex gap-3">
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-sky-500" />
                  <div className="text-sm">
                    <div>v{doc.version} · 当前版本</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {doc.created_at ? String(doc.created_at).slice(0, 16).replace('T', ' ') : '—'} 创建
                    </div>
                  </div>
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  逐条历史版本（含被替代版本）在单证包详情的「生成记录」里查看。
                </p>
              </div>
              <div>
                <div className="mb-2 text-xs font-medium text-muted-foreground">审核记录</div>
                {doc.reviewed_at || doc.reviewed_by ? (
                  <div className="flex gap-3">
                    <span className={`mt-1.5 size-2 shrink-0 rounded-full ${doc.review_status === 'rejected' ? 'bg-rose-500' : 'bg-emerald-500'}`} />
                    <div className="text-sm">
                      <div>{doc.reviewed_by || '审核人未接入'} · {statusText}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {doc.reviewed_at ? String(doc.reviewed_at).slice(0, 16).replace('T', ' ') : '—'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">生成后可提交审核。</p>
                )}
              </div>
            </div>
          </Panel>
        </div>

        {/* ── 右栏 ─────────────────────────────────────────────────── */}
        <div className="space-y-4">
          <Panel title="关键字段" subtitle="签发信息一览">
            <div className="space-y-2.5 px-5 py-4 text-sm">
              {fields.slice(0, 8).map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-3">
                  <span className="shrink-0 text-muted-foreground">{k}</span>
                  <span className={`break-all text-right ${v === '—' ? 'text-muted-foreground' : 'text-foreground'}`}>{v}</span>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="审核动作">
            <div className="space-y-3 px-5 py-4">
              {doc.reject_reason && (
                <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                  {doc.reject_reason}
                </div>
              )}
              {doc.review_status === 'draft' || doc.review_status === 'rejected' ? (
                <Button size="sm" className="w-full" disabled={busy} onClick={() => void doTransition('submit')}>
                  <ShieldCheck className="mr-1 size-3.5" /> 提交审核
                </Button>
              ) : doc.review_status === 'pending_review' ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="flex-1" disabled={busy} onClick={() => {
                    const reason = window.prompt('请填写驳回理由（必填）') ?? '';
                    if (!reason.trim()) { toast.error('驳回必须填写理由'); return; }
                    void doTransition('reject', reason.trim());
                  }}>驳回</Button>
                  <Button size="sm" className="flex-1" disabled={busy} onClick={() => void doTransition('approve')}>通过</Button>
                </div>
              ) : doc.review_status === 'issued' ? (
                <div className="check-list space-y-2 text-sm">
                  <div className="flex items-center gap-2 text-emerald-600">
                    <CheckCircle2 className="size-4" /> 审核通过，可下载 PDF 并归档
                  </div>
                  <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={() => void doReissue()}>
                    <RotateCcw className="mr-1 size-3.5" /> 生成新版本
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">当前状态「{statusText}」，无需审核动作。</p>
              )}
              <p className="border-t border-border/70 pt-3 text-xs text-muted-foreground">
                审核遵循「制单人 ≠ 审核人」；签发后的单证不可改字段，变更请走「重新签发」。
              </p>
            </div>
          </Panel>

          <Panel title="关联对象">
            <div className="space-y-2 px-5 py-4">
              <Link to={`/documents/packages/${encodeURIComponent(doc.order_id)}`} className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/50">
                <span className="flex items-center gap-1.5"><Link2 className="size-3.5 text-muted-foreground" /> 单证包</span>
                <span className="flex items-center gap-1 text-xs text-muted-foreground">{doc.order_no || doc.order_id} <ArrowRight className="size-3" /></span>
              </Link>
              <Link to={`/orders/sales/${encodeURIComponent(doc.order_id)}`} className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/50">
                <span className="flex items-center gap-1.5"><FileText className="size-3.5 text-muted-foreground" /> 销售订单</span>
                <span className="flex items-center gap-1 text-xs text-muted-foreground">{doc.order_no || doc.order_id} <ArrowRight className="size-3" /></span>
              </Link>
              <div className="flex items-center justify-between rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
                <span className="flex items-center gap-1.5"><CalendarClock className="size-3.5" /> 到期日</span>
                <span className="text-xs">{doc.expires_at ? String(doc.expires_at).slice(0, 10) : '—'}</span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
                <span className="flex items-center gap-1.5"><UserRound className="size-3.5" /> 负责人</span>
                <span className="text-xs">未接入</span>
              </div>
            </div>
          </Panel>
        </div>
      </div>
    </PageBody>
  );
}
