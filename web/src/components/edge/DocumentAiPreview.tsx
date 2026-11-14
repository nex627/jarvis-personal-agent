// 「本次将传给 AI 的内容」预览确认弹层（主设计 §5.1 时序：fragments+preview → 确认 → 发送）
// 术语红线：文案不出现 Token/模型名/密钥（用户可见层）。
// 三态：未初始化（引导启用）/锁定（恢复引导）/就绪。
// D1（T02b）：纯网页/手机端在桌面桥不可用时走云端同源管道（/api/edge/doc/*），
//   同一预览组件复用，副标题标注「云端处理」。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, Loader2, Lock, ShieldCheck, X } from 'lucide-react';
import { getSanshiEdge, unwrap, type EdgeBuildResult, type EdgeFragment, type EdgeParseResult } from '@/utils/sanshi-edge';
import { getSanshiLocal } from '@/utils/sanshi-local';
import { showToast } from '@/utils/toast';

export interface DocumentAiPreviewProps {
  open: boolean;
  /** 已解析文档信息（parseDocument 成功后由入口传入） */
  parsed: EdgeParseResult | null;
  onClose: () => void;
  /** 用户确认后回调：payload 为确认的片段文本（调用方直接作为消息内容发送） */
  onConfirm: (payload: string, meta: { fileName: string; masked: boolean; fragmentCount: number }) => void;
  /** 默认处理意图（用户可改） */
  defaultInstruction?: string;
}

interface FragmentRow {
  index: number;
  preview: string;
  estTokens: number;
}

export function DocumentAiPreview({
  open,
  parsed,
  onClose,
  onConfirm,
  defaultInstruction = '汇总这份文档里的关键信息',
}: DocumentAiPreviewProps) {
  const [instruction, setInstruction] = useState(defaultInstruction);
  const [building, setBuilding] = useState(false);
  const [result, setResult] = useState<EdgeBuildResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  // 打开/换文档时重置
  useEffect(() => {
    if (!open) {
      setResult(null);
      setSelected(new Set());
      setError(null);
      setBuilding(false);
    }
  }, [open]);

  const build = useCallback(async () => {
    const edge = getSanshiEdge();
    if (!parsed?.docId) return;
    setBuilding(true);
    setError(null);
    try {
      if (parsed.cloudMode) {
        // D1 云端模式：解析时已按 instruction 裁剪好片段（服务端同规则）
        setResult({
          fragments: parsed.fragments ?? [],
          totalTokens: parsed.totalTokens ?? 0,
          masked: parsed.masked ?? false,
        });
        setSelected(new Set((parsed.fragments ?? []).map((f) => f.index)));
        return;
      }
      if (!edge) return;
      const built = unwrap(await edge.pipeline.buildFragments(parsed.docId, instruction, 4096));
      setResult(built);
      setSelected(new Set(built.fragments.map((f) => f.index))); // 默认全选
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBuilding(false);
    }
  }, [parsed?.docId, instruction]);

  const toggle = (index: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const confirm = useCallback(async () => {
    if (!parsed?.docId || selected.size === 0) return;
    setBuilding(true);
    try {
      let sealedPayload: string;
      if (parsed.cloudMode) {
        // D1 云端模式：POST /api/edge/doc/confirm
        const res = await fetch('/api/edge/doc/confirm', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ docId: parsed.docId, indexes: [...selected].sort((a, b) => a - b) }),
        });
        const body = (await res.json()) as { sealedPayload?: string; error?: string };
        if (!res.ok || !body.sealedPayload) throw new Error(body.error ?? '确认失败');
        sealedPayload = body.sealedPayload;
      } else {
        const edge = getSanshiEdge();
        if (!edge) return;
        ({ sealedPayload } = unwrap(
          await edge.pipeline.confirmFragments(parsed.docId, [...selected].sort((a, b) => a - b)),
        ));
      }
      const fileName = parsed.error ? '' : `${parsed.rows !== undefined ? `（${parsed.rows} 行）` : parsed.pages !== undefined ? `（${parsed.pages} 页）` : ''}`;
      onConfirm(sealedPayload, {
        fileName: fileName,
        masked: result?.masked ?? false,
        fragmentCount: selected.size,
      });
      onClose();
    } catch (err) {
      showToast('操作失败', (err as Error).message);
    } finally {
      setBuilding(false);
    }
  }, [parsed?.docId, selected, result?.masked, onConfirm, onClose]);

  const docLabel = useMemo(() => {
    if (!parsed) return '';
    if (parsed.kind === 'excel_customer') return `Excel 客户表${parsed.sheets?.length ? ` · ${parsed.sheets[0]}` : ''}`;
    if (parsed.kind === 'pdf_customs') return `PDF 报关单 · ${parsed.pages ?? '?'} 页`;
    return parsed.error ?? '暂不支持本地解析';
  }, [parsed]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl bg-white shadow-2xl dark:bg-slate-900">
        {/* 头部 */}
        <div className="flex items-center gap-3 border-b border-slate-200 p-4 dark:border-slate-700">
          <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-500" />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">发送前确认</h3>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              以下内容将在您的电脑上完成解析和筛选，仅片段文字会发送
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 文档信息 */}
        {parsed && (
          <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 text-sm dark:border-slate-800">
            <FileText className="h-4 w-4 text-slate-400" />
            <span className="font-medium text-slate-700 dark:text-slate-200">{docLabel}</span>
            {parsed.hitFields && parsed.hitFields.length > 0 && (
              <span className="ml-auto text-xs text-slate-400">
                已识别：{parsed.hitFields.slice(0, 5).join('、')}
              </span>
            )}
          </div>
        )}

        {/* 意图输入 */}
        <div className="border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <label className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-slate-400">
            想让 AI 关注什么？（决定选取哪些内容）
          </label>
          <div className="flex gap-2">
            <input
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="例如：提取收货人和商品编码 / 汇总客户联系方式"
              className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              onClick={() => void build()}
              disabled={building || !parsed?.docId}
              className="shrink-0 rounded-lg bg-blue-500 px-3 py-2 text-sm font-medium text-white hover:bg-blue-600 disabled:opacity-50"
            >
              {building ? <Loader2 className="h-4 w-4 animate-spin" /> : '生成预览'}
            </button>
          </div>
        </div>

        {/* 片段列表 */}
        <div className="min-h-[120px] flex-1 overflow-y-auto p-4">
          {error && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
              {error}
            </div>
          )}
          {!result && !error && (
            <p className="py-8 text-center text-sm text-slate-400">
              点击「生成预览」查看将发送的内容片段
            </p>
          )}
          {result && result.fragments.length === 0 && (
            <p className="py-8 text-center text-sm text-slate-400">没有匹配的内容，试试换一个关注点</p>
          )}
          <div className="space-y-2">
            {(result?.fragments ?? []).map((f: FragmentRow) => (
              <label
                key={f.index}
                className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition ${
                  selected.has(f.index)
                    ? 'border-blue-300 bg-blue-50/60 dark:border-blue-700 dark:bg-blue-900/20'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={selected.has(f.index)}
                  onChange={() => toggle(f.index)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-3 whitespace-pre-wrap break-all text-slate-700 dark:text-slate-200">
                    {f.preview}
                    {f.preview.length >= 200 ? '…' : ''}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">片段 {f.index + 1}</p>
                </div>
              </label>
            ))}
          </div>
          {result && result.masked && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <Lock className="h-3.5 w-3.5" />
              已按组织设置隐藏敏感信息（客户名/邮箱/电话以编号代替，编号对应关系只保存在您自己的电脑上）
            </p>
          )}
        </div>

        {/* 底部 */}
        <div className="flex items-center justify-between border-t border-slate-200 p-4 dark:border-slate-700">
          <p className="text-xs text-slate-400">
            {selected.size > 0 ? `已选 ${selected.size} 个片段` : '请至少选择一个片段'}
          </p>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              取消
            </button>
            <button
              onClick={() => void confirm()}
              disabled={building || selected.size === 0}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
            >
              确认发送
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 本地解析入口（挂在输入区旁）：选择文件 → 解析 → 打开本预览弹层。
 * 返回 null 表示环境不具备（纯网页/桥不可用/本地库未就绪），调用方不渲染。
 *
 * D1（T02b）：桌面桥不可用（纯网页/手机）时回落云端同源管道——
 *   上传走 /api/edge/doc/pipeline（服务端同规则裁剪），组件与文案一致。
 */
export function useLocalDocumentParse(): {
  canUse: boolean;
  blockedReason: string | null;
  parsed: EdgeParseResult | null;
  picking: boolean;
  pickAndParse: () => Promise<void>;
  clearParsed: () => void;
} {
  const [parsed, setParsed] = useState<EdgeParseResult | null>(null);
  const [picking, setPicking] = useState(false);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [canUse, setCanUse] = useState(false);

  useEffect(() => {
    const edge = getSanshiEdge();
    if (!edge) {
      // D1：云端管道可用（组织成员）；桌面专属文案不出现
      setCanUse(true);
      setBlockedReason(null);
      return;
    }
    let cancelled = false;
    void edge.db.status().then((envelope) => {
      if (cancelled) return;
      if (!envelope.ok) { setCanUse(false); return; }
      const status = envelope.data!;
      if (status.health === 'not_initialized') {
        setCanUse(false);
        setBlockedReason('本地加密库未启用：请到「设置 → 数据与安全」开启后再使用本地解析');
      } else if (status.health === 'key_lost') {
        setCanUse(false);
        setBlockedReason('本地库已锁定：请到「设置 → 数据与安全」完成恢复后使用');
      } else {
        setCanUse(true);
        setBlockedReason(null);
      }
    }).catch(() => setCanUse(false));
    return () => { cancelled = true; };
  }, []);

  const pickAndParse = useCallback(async () => {
    const local = getSanshiLocal();
    const edge = getSanshiEdge();
    setPicking(true);
    try {
      // ① 桌面端优先：原生对话框 + 本机解析（内容零上传）
      if (edge && local?.pickDocument) {
        const picked = unwrap(await local.pickDocument());
        if (!picked) return; // 用户取消
        const parseResult = unwrap(await edge.pipeline.parseDocument({ filePath: picked.filePath }));
        if (parseResult.kind === 'unsupported' || !parseResult.docId) {
          showToast('无法解析', parseResult.error ?? '暂不支持解析该文件');
          return;
        }
        setParsed(parseResult);
        return;
      }
      // ② D1 云端管道（纯网页/手机）：input[type=file] → /api/edge/doc/pipeline
      const file = await pickFileViaInput();
      if (!file) return; // 用户取消
      const form = new FormData();
      form.append('file', file);
      form.append('instruction', '汇总这份文档里的关键信息');
      form.append('budgetTokens', '4096');
      const res = await fetch('/api/edge/doc/pipeline', { method: 'POST', body: form });
      interface CloudPipelineOk {
        kind: 'excel_customer' | 'pdf_customs';
        docId: string; fragments: EdgeFragment[]; totalTokens: number; masked: boolean;
        pages?: number; rows?: number; hitFields?: string[];
      }
      type CloudPipelineBody = CloudPipelineOk | { kind: 'unsupported'; error?: string } | { kind?: undefined; error: string };
      const body = (await res.json()) as CloudPipelineBody;
      if (!res.ok || body.kind === 'unsupported' || body.kind === undefined || !('docId' in body)) {
        showToast('无法解析', (body as { error?: string }).error ?? '暂不支持解析该文件');
        return;
      }
      setParsed({
        docId: body.docId, kind: body.kind,
        fragments: body.fragments, totalTokens: body.totalTokens, masked: body.masked,
        pages: body.pages, rows: body.rows, hitFields: body.hitFields,
        cloudMode: true,
      });
    } catch (err) {
      showToast('操作失败', (err as Error).message);
    } finally {
      setPicking(false);
    }
  }, []);

  return { canUse, blockedReason, parsed, picking, pickAndParse, clearParsed: () => setParsed(null) };
}

/** 网页文件选择（D1 云端管道用；取消返回 null） */
function pickFileViaInput(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.xls,.pdf';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}
