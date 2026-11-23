/**
 * 单证面板（订单维度）：单证中心与订单中心「物流与单证」Tab **共用同一套组件**。
 *
 *   能力：齐套分数 + 缺件清单 + 按类型分组卡片 + 新建/登记 + 提交审核/签发/驳回/
 *        归档/重新签发 + 一键生成商业发票与装箱单（服务端 HTML → 浏览器打印）。
 *   数据口径：全部来自 /api/business/documents，与单证中心同源。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  FilePlus2,
  FileText,
  Loader2,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  checkOrderDocuments,
  createDocument,
  generateOrderDocument,
  listDocumentTypes,
  patchDocument,
  reissueDocument,
  runOrderDocumentCheck,
  scoreTone,
  statusLabelOf,
  transitionDocument,
  type CompletenessResult,
  type DocumentType,
  type TradeDocument,
} from '@/services/documents-api';

interface Props {
  orderId: string;
  /** 订单号（用于列表展示/编号预览） */
  orderNo?: string;
  /** 只读模式（示例数据/无权限时不给操作入口） */
  readOnly?: boolean;
  onChanged?: () => void;
}

const TONE_CLASS: Record<'ok' | 'warn' | 'bad', string> = {
  ok: 'text-emerald-600',
  warn: 'text-amber-600',
  bad: 'text-rose-600',
};

const STATUS_CLASS: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-600',
  pending_review: 'bg-amber-100 text-amber-700',
  issued: 'bg-emerald-100 text-emerald-700',
  archived: 'bg-slate-200 text-slate-600',
  rejected: 'bg-rose-100 text-rose-700',
  superseded: 'bg-slate-100 text-slate-400 line-through',
};

/** 列表接口按订单过滤：面板内自己拉一次，保证与单证中心同源 */
async function fetchOrderDocuments(orderId: string, includeSuperseded = false) {
  const { listDocuments } = await import('@/services/documents-api');
  const res = await listDocuments({
    order_id: orderId,
    page_size: 200,
    include_superseded: includeSuperseded,
  });
  return res.documents;
}

export function DocumentOrderPanel({ orderId, orderNo, readOnly, onChanged }: Props) {
  const [docs, setDocs] = useState<TradeDocument[]>([]);
  const [types, setTypes] = useState<DocumentType[]>([]);
  const [check, setCheck] = useState<CompletenessResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [newType, setNewType] = useState('packing_list');
  const [newNo, setNewNo] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const reload = useCallback(async () => {
    if (!orderId) {
      setDocs([]);
      setCheck(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [list, typesRes, checkRes] = await Promise.all([
        fetchOrderDocuments(orderId, showHistory),
        listDocumentTypes().catch(() => ({ types: [] as DocumentType[] })),
        checkOrderDocuments(orderId).catch(() => null),
      ]);
      setDocs(list);
      setTypes(typesRes.types ?? []);
      setCheck(checkRes?.check ?? null);
    } catch (err) {
      toast.error(`单证加载失败：${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [orderId, showHistory]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const grouped = useMemo(() => {
    const map = new Map<string, TradeDocument[]>();
    for (const doc of docs) {
      const list = map.get(doc.doc_type_name) ?? [];
      list.push(doc);
      map.set(doc.doc_type_name, list);
    }
    return [...map.entries()];
  }, [docs]);

  const guard = async (label: string, fn: () => Promise<void>): Promise<void> => {
    if (readOnly) {
      toast.error('当前为示例/只读模式，操作不可用');
      return;
    }
    setBusy(label);
    try {
      await fn();
      await reload();
      onChanged?.();
    } catch (err) {
      toast.error(`${label}失败：${(err as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  const addDoc = () =>
    guard('登记单证', async () => {
      if (!orderId) throw new Error('请先选择订单');
      await createDocument({
        order_id: orderId,
        doc_type: newType,
        doc_no: newNo.trim() || undefined,
        name: types.find((t) => t.code === newType)?.name ?? newType,
        file_ref: '',
      });
      setNewNo('');
      toast.success('已登记为草稿单证');
    });

  const runCheck = () =>
    guard('齐套检查', async () => {
      const res = await runOrderDocumentCheck(orderId);
      setCheck(res.check);
      toast.success(`齐套检查完成：${res.check.score}%`);
    });

  const generate = (kind: 'invoice' | 'packing_list') =>
    guard(kind === 'invoice' ? '生成发票' : '生成装箱单', async () => {
      const res = await generateOrderDocument(orderId, kind);
      if (res.warnings.length > 0) {
        toast.warning(res.warnings.join('；'));
      }
      toast.success('已生成草稿单证，可点击「打印」核对后签发');
      window.open(res.print_url, '_blank', 'noopener');
    });

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> 正在读取单证…
      </div>
    );
  }

  if (!orderId) {
    return (
      <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
        先选择一张订单，即可查看该票的单证齐套情况并生成发票/装箱单。
      </div>
    );
  }

  const tone = check ? scoreTone(check.score) : 'warn';
  const severeCount = check?.issues.filter((i) => i.severity === 'severe').length ?? 0;

  return (
    <div className="space-y-3">
      {/* 齐套进度 + 生成入口 */}
      <div className="rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <ShieldCheck className={`size-4 ${TONE_CLASS[tone]}`} />
          <b className="text-xs text-foreground">单证齐套</b>
          <span className={`text-sm font-semibold ${TONE_CLASS[tone]}`}>
            {check ? `${check.score}%` : '—'}
          </span>
          {check && check.required.length > 0 && (
            <span className="text-[10px] text-muted-foreground">
              已签发 {check.issued.length}/{check.required.length}
              {check.checklist_names.length > 0 ? ` · 清单：${check.checklist_names.join('/')}` : ''}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1.5">
            <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={!!busy} onClick={() => void runCheck()}>
              {busy === '齐套检查' ? <Loader2 className="mr-1 size-3 animate-spin" /> : <RefreshCw className="mr-1 size-3" />}
              跑齐套检查
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={!!busy || readOnly} onClick={() => void generate('invoice')}>
              {busy === '生成发票' ? <Loader2 className="mr-1 size-3 animate-spin" /> : <FileText className="mr-1 size-3" />}
              生成发票
            </Button>
            <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={!!busy || readOnly} onClick={() => void generate('packing_list')}>
              {busy === '生成装箱单' ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Printer className="mr-1 size-3" />}
              生成装箱单
            </Button>
          </span>
        </div>

        {check && check.issues.length > 0 && (
          <div className="mt-2 space-y-1">
            <p className="text-[10px] text-muted-foreground">
              问题 {check.issues.length} 条（严重 {severeCount}）
            </p>
            {check.issues.slice(0, 8).map((issue, index) => (
              <p
                key={`${issue.type}-${issue.doc_type ?? ''}-${index}`}
                className={`flex items-start gap-1 text-[11px] ${
                  issue.severity === 'severe' ? 'text-rose-600' : 'text-amber-700'
                }`}
              >
                {issue.severity === 'severe' ? (
                  <XCircle className="mt-0.5 size-3 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                )}
                {issue.message}
              </p>
            ))}
            {check.issues.length > 8 && (
              <p className="text-[10px] text-muted-foreground">…… 其余 {check.issues.length - 8} 条略</p>
            )}
          </div>
        )}
        {check && check.issues.length === 0 && (
          <p className="mt-2 flex items-center gap-1 text-[11px] text-emerald-600">
            <CheckCircle2 className="size-3" /> 必备单证齐全，无问题项。
          </p>
        )}
      </div>

      {/* 登记入口 */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <select
          value={newType}
          onChange={(e) => setNewType(e.target.value)}
          aria-label="单证类型"
          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
        >
          {types.map((type) => (
            <option key={type.code} value={type.code}>
              {type.name}
            </option>
          ))}
        </select>
        <Input
          value={newNo}
          onChange={(e) => setNewNo(e.target.value)}
          placeholder="单证编号（留空自动生成）"
          className="h-8 w-56 text-xs"
        />
        <Button size="sm" className="h-8 text-[11px]" disabled={!!busy || readOnly} onClick={() => void addDoc()}>
          {busy === '登记单证' ? <Loader2 className="mr-1 size-3 animate-spin" /> : <FilePlus2 className="mr-1 size-3" />}
          登记单证
        </Button>
        <label className="ml-auto flex items-center gap-1 text-[10px] text-muted-foreground">
          <input type="checkbox" checked={showHistory} onChange={(e) => setShowHistory(e.target.checked)} />
          显示已被替代的历史版本
        </label>
        {orderNo ? <span className="text-[10px] text-muted-foreground">订单 {orderNo}</span> : null}
      </div>

      {/* 按类型分组 */}
      {grouped.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
          该订单还没有单证。可「登记单证」，或直接「生成发票」「生成装箱单」。
        </div>
      ) : (
        <div className="space-y-2">
          {grouped.map(([typeName, list]) => (
            <div key={typeName} className="rounded-xl border border-border bg-card p-3">
              <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                <FileText className="size-3.5 text-muted-foreground" />
                {typeName}
                <span className="text-[10px] text-muted-foreground">×{list.length}</span>
              </p>
              <div className="space-y-1.5">
                {list.map((doc) => (
                  <DocRow
                    key={doc.id}
                    doc={doc}
                    busy={busy}
                    readOnly={readOnly}
                    onTransition={(action, note) =>
                      guard(
                        action === 'submit'
                          ? '提交审核'
                          : action === 'approve'
                            ? '审核通过'
                            : action === 'reject'
                              ? '驳回'
                              : action === 'archive'
                                ? '归档'
                                : '退回草稿',
                        async () => {
                          await transitionDocument(doc.id, action, note);
                        },
                      )
                    }
                    onReissue={(reason) =>
                      guard('重新签发', async () => {
                        await reissueDocument(doc.id, reason);
                        toast.success(`已生成 v${doc.version + 1} 草稿，旧版本标记为「已被替代」`);
                      })
                    }
                    onPatch={(patch) =>
                      guard('保存字段', async () => {
                        await patchDocument(doc.id, patch);
                      })
                    }
                    onPrint={() => {
                      const fileId = String(doc.file_ref ?? '').replace(/^files\//, '');
                      if (!fileId) {
                        toast.error('该单证没有可打印的生成件（外部上传件请用原文件）');
                        return;
                      }
                      window.open(`/api/business/documents/files/${fileId}`, '_blank', 'noopener');
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DocRow({
  doc,
  busy,
  readOnly,
  onTransition,
  onReissue,
  onPatch,
  onPrint,
}: {
  doc: TradeDocument;
  busy: string;
  readOnly?: boolean;
  onTransition: (action: 'submit' | 'approve' | 'reject' | 'archive' | 'reopen', note?: string) => void;
  onReissue: (reason?: string) => void;
  onPatch: (patch: Record<string, unknown>) => void;
  onPrint: () => void;
}): React.ReactElement {
  const status = statusLabelOf(doc.review_status);
  const editable = doc.review_status === 'draft' || doc.review_status === 'rejected';
  const [docNo, setDocNo] = useState(String(doc.doc_no ?? ''));
  const [expiresAt, setExpiresAt] = useState(String(doc.expires_at ?? ''));
  const dirty = docNo !== String(doc.doc_no ?? '') || expiresAt !== String(doc.expires_at ?? '');

  return (
    <div className="rounded-lg bg-muted/40 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-1.5 py-0.5 text-[9px] font-medium ${STATUS_CLASS[doc.review_status] ?? 'bg-muted'}`}>
          {status}
        </span>
        <span className="text-[11px] font-medium text-foreground">{doc.name}</span>
        <span className="text-[10px] text-muted-foreground">v{doc.version}</span>
        {doc.doc_no ? <span className="font-mono text-[10px] text-muted-foreground">{doc.doc_no}</span> : null}
        {doc.expires_at ? (
          <span className="text-[10px] text-amber-700">到期 {String(doc.expires_at).slice(0, 10)}</span>
        ) : null}
        {doc.reject_reason ? (
          <span className="text-[10px] text-rose-600">驳回理由：{doc.reject_reason}</span>
        ) : null}

        <span className="ml-auto flex items-center gap-1">
          {doc.review_status === 'draft' || doc.review_status === 'rejected' ? (
            <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={!!busy || readOnly}
              onClick={() => onTransition('submit')}>
              <Send className="mr-0.5 size-3" /> 提交审核
            </Button>
          ) : null}
          {doc.review_status === 'pending_review' ? (
            <>
              <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px] text-emerald-700" disabled={!!busy || readOnly}
                onClick={() => onTransition('approve')}>
                <CheckCircle2 className="mr-0.5 size-3" /> 通过
              </Button>
              <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px] text-rose-600" disabled={!!busy || readOnly}
                onClick={() => {
                  const reason = window.prompt('请填写驳回理由（必填）') ?? '';
                  if (!reason.trim()) {
                    toast.error('驳回必须填写理由');
                    return;
                  }
                  onTransition('reject', reason.trim());
                }}>
                <XCircle className="mr-0.5 size-3" /> 驳回
              </Button>
            </>
          ) : null}
          {doc.review_status === 'issued' ? (
            <>
              <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={!!busy || readOnly}
                onClick={() => onTransition('archive')}>
                归档
              </Button>
              <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={!!busy || readOnly}
                onClick={() => {
                  const reason = window.prompt('重新签发原因（可留空）') ?? '';
                  onReissue(reason.trim() || undefined);
                }}>
                重新签发
              </Button>
            </>
          ) : null}
          {doc.review_status === 'rejected' ? (
            <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={!!busy || readOnly}
              onClick={() => onTransition('reopen')}>
              回草稿
            </Button>
          ) : null}
          <Link
            to={`/documents/${encodeURIComponent(doc.id)}`}
            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-brand-600 hover:bg-muted"
          >
            详情
          </Link>
          <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={!!busy} onClick={onPrint}>
            打印
          </Button>
        </span>
      </div>

      {editable ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Input value={docNo} onChange={(e) => setDocNo(e.target.value)} placeholder="单证编号"
            className="h-6 w-40 text-[11px]" />
          <Input value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} placeholder="到期日 YYYY-MM-DD"
            className="h-6 w-36 text-[11px]" />
          <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" disabled={!dirty || !!busy || readOnly}
            onClick={() => onPatch({ doc_no: docNo, expires_at: expiresAt || null })}>
            保存
          </Button>
          <span className="text-[10px] text-muted-foreground">已签发的单证不可改字段，变更请走「重新签发」</span>
        </div>
      ) : null}
    </div>
  );
}

export default DocumentOrderPanel;
