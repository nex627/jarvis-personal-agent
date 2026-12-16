// 招标文件上传（2026-12-15）
//
// 为什么要它：页面上「待上传招标文件后解析」这句文案，此前只是个 Pending 标签，
// 点不了、背后也没有上传入口 —— 等于承诺了一个不存在的动作。这里把动作补上。
//
// 边界（说清楚，避免误以为能解析）：
// · 本组件只负责把文件传上去、落盘、登记（parse_status=pending）；
// · 解析引擎还没接，所以传完状态是「待解析」，不是「已解析」；
// · 不伪造解析结果 —— 传了 PDF 也不会凭空冒出评分点。
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, FileText, Loader2, Trash2, Upload, XCircle } from 'lucide-react';

import { Card } from './ModuleUI';
import { withBasePath } from '@/utils/url';

type Doc = {
  id: string;
  fileName: string;
  size: number;
  mime: string | null;
  parseStatus: 'pending' | 'parsing' | 'done' | 'failed';
  parseNote: string | null;
  uploadedAt: string;
};

const STATUS: Record<Doc['parseStatus'], { label: string; cls: string }> = {
  pending: { label: '待解析', cls: 'bg-amber-50 text-amber-700' },
  parsing: { label: '解析中', cls: 'bg-blue-50 text-blue-700' },
  done: { label: '已解析', cls: 'bg-emerald-50 text-emerald-700' },
  failed: { label: '解析失败', cls: 'bg-rose-50 text-rose-700' },
};

/** 人类可读大小 */
function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 文件（或分片 Blob）读成 base64（去掉 data: 前缀由后端处理） */
function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('读取文件失败'));
    r.readAsDataURL(file);
  });
}

/** EX-06 断点续传：上传会话按「项目+文件名+大小」记在本地，中断后重选同一文件接着传 */
const upKeyOf = (projectId: string, file: File) => `hj_upload_${projectId}_${file.name}_${file.size}`;

type UpResume = { uploadId: string; received: number };

async function jfetch<T>(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const r = await fetch(withBasePath(path), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers || {}) },
  });
  const data = (await r.json().catch(() => ({}))) as T;
  return { ok: r.ok, status: r.status, data };
}

export default function BidDocUpload({ projectId, onChanged }: { projectId: string; onChanged?: () => void }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  /** 分片上传进度：让用户看到传到哪、断点是否已保留 */
  const [progress, setProgress] = useState<{ name: string; pct: number; uploaded: number; total: number; note?: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    fetch(withBasePath(`/hj-api/documents/list?projectId=${encodeURIComponent(projectId)}`), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { rows: [] }))
      .then((j) => setDocs(j.rows ?? []))
      .catch(() => setDocs([]));
  }, [projectId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const remove = async (d: Doc) => {
    setMsg(null);
    try {
      const r = await fetch(withBasePath('/hj-api/documents/delete'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: d.id, by: '当前账号' }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(e.error || `HTTP ${r.status}`);
      }
      setMsg({ kind: 'ok', text: `已删除「${d.fileName}」，可以重新上传。` });
      refresh();
      onChanged?.();
    } catch (e) {
      setMsg({ kind: 'err', text: `删除失败：${(e as Error).message}` });
    }
  };

  /** 单文件分片上传（init → 逐片 chunk(offset) → complete），失败保留断点 */
  const uploadChunked = async (file: File) => {
    const key = upKeyOf(projectId, file);
    let resume: UpResume | null = null;
    try {
      const raw = localStorage.getItem(key);
      if (raw) resume = JSON.parse(raw) as UpResume;
    } catch { resume = null; }

    let uploadId = '';
    let received = 0;
    let chunkSize = 1024 * 1024;
    let total = file.size;

    if (resume?.uploadId) {
      const st = await jfetch<{ ok?: boolean; received?: number; total?: number; status?: string; error?: string }>(
        `/hj-api/documents/upload/status?id=${encodeURIComponent(resume.uploadId)}`,
      );
      if (st.ok && st.data.status === 'uploading' && typeof st.data.received === 'number') {
        uploadId = resume.uploadId;
        received = st.data.received;
        total = st.data.total ?? file.size;
        setProgress({ name: file.name, pct: total ? Math.round((received / total) * 100) : 0, uploaded: received, total, note: '已发现上次断点，继续续传' });
      } else {
        localStorage.removeItem(key);
      }
    }

    if (!uploadId) {
      const init = await jfetch<{ ok?: boolean; uploadId?: string; chunkSize?: number; error?: string }>('/hj-api/documents/upload/init', {
        method: 'POST',
        body: JSON.stringify({ projectId, fileName: file.name, size: file.size, mime: file.type || null }),
      });
      if (!init.ok || !init.data.uploadId) throw new Error(init.data.error || `初始化上传失败（HTTP ${init.status}）`);
      uploadId = init.data.uploadId;
      chunkSize = init.data.chunkSize || chunkSize;
      total = file.size;
      received = 0;
    }
    setProgress({ name: file.name, pct: total ? Math.round((received / total) * 100) : 0, uploaded: received, total, note: received > 0 ? '从断点续传' : undefined });

    try {
      while (received < total) {
        const end = Math.min(received + chunkSize, total);
        const dataBase64 = await readBase64(file.slice(received, end));
        const res = await jfetch<{ ok?: boolean; received?: number; expected?: number; error?: string }>('/hj-api/documents/upload/chunk', {
          method: 'POST',
          body: JSON.stringify({ uploadId, offset: received, dataBase64 }),
        });
        if (!res.ok) {
          if (res.status === 409 && typeof res.data.expected === 'number') {
            // 偏移对不上（例如另一处已续传）：按服务端期望位置重试
            received = res.data.expected;
            localStorage.setItem(key, JSON.stringify({ uploadId, received }));
            continue;
          }
          throw new Error(res.data.error || `分片上传失败（HTTP ${res.status}）`);
        }
        received = res.data.received ?? end;
        localStorage.setItem(key, JSON.stringify({ uploadId, received }));
        setProgress({ name: file.name, pct: Math.round((received / total) * 100), uploaded: received, total });
      }
      const done = await jfetch<{ ok?: boolean; id?: string; error?: string; resume?: boolean }>('/hj-api/documents/upload/complete', {
        method: 'POST',
        body: JSON.stringify({ uploadId }),
      });
      if (!done.ok) throw new Error(done.data.error || `完成上传失败（HTTP ${done.status}）`);
      localStorage.removeItem(key);
    } catch (e) {
      const pct = total ? Math.round((received / total) * 100) : 0;
      setProgress({ name: file.name, pct, uploaded: received, total, note: `已中断，断点已保留（${pct}%），重新选择同一文件可续传` });
      throw e;
    }
  };

  const onPick = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setBusy(true);
    setMsg(null);
    let ok = 0;
    let fail = 0;
    for (const file of Array.from(files)) {
      try {
        await uploadChunked(file);
        ok++;
      } catch (e) {
        fail++;
        setMsg({ kind: 'err', text: `${file.name}：${(e as Error).message}` });
      }
    }
    setBusy(false);
    if (ok) setMsg({ kind: 'ok', text: `已上传 ${ok} 个文件${fail ? `（${fail} 个失败）` : ''}。状态为「待解析」——不会自动解析，需到上方「评分点拆解」点「解析招标文件」。` });
    if (inputRef.current) inputRef.current.value = '';
    refresh();
    onChanged?.();
  };

  return (
    <Card
      title="招标文件"
      right={
        <span className="text-[11px] text-muted-foreground">
          支持 PDF / Word / Excel / 图片扫描件，单文件 ≤ 200MB · 分片断点续传
        </span>
      }
    >
      <div className="px-4 pt-4">
        {/* 拖拽/点击上传区 */}
        <label
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void onPick(e.dataTransfer.files);
          }}
          className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-navy-900/20 bg-[#FAF8F4] px-4 py-6 text-center transition-colors hover:border-navy-900/35"
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.tif,.tiff"
            className="hidden"
            onChange={(e) => void onPick(e.target.files)}
          />
          {busy ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin text-navy-900/50" />
              <span className="text-[12px] text-navy-900/70">上传中…</span>
            </>
          ) : (
            <>
              <Upload className="h-5 w-5 text-navy-900/40" />
              <span className="text-[12px] font-medium text-navy-900/80">点击或拖拽文件到此处上传</span>
              <span className="text-[11px] text-muted-foreground">
                招标公告正文、评分办法、技术规范书、投标人须知都可以传；
                传错可删除重传，文件按最新一份为准
              </span>
            </>
          )}
        </label>

        {progress && (
          <div className="mt-3 rounded-lg border border-navy-900/[0.08] bg-[#FAF8F4] px-3 py-2">
            <div className="flex items-center justify-between text-[11px] text-navy-900/75">
              <span className="min-w-0 truncate font-medium">{progress.name}</span>
              <span className="ml-2 flex-none tabular-nums">
                {progress.pct}% · {humanSize(progress.uploaded)} / {humanSize(progress.total)}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-navy-900/[0.08]">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${progress.pct}%` }} />
            </div>
            {progress.note && <div className="mt-1 text-[11px] text-amber-700">{progress.note}</div>}
          </div>
        )}

        {msg && (
          <div
            className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-[11px] leading-relaxed ${
              msg.kind === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'
            }`}
          >
            {msg.kind === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 flex-none" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 flex-none" />
            )}
            <span className="min-w-0 flex-1">{msg.text}</span>
            <button type="button" className="flex-none underline opacity-70" onClick={() => setMsg(null)}>
              关闭
            </button>
          </div>
        )}

        {/* 能力边界常驻说明：不能等用户传完才告诉他"其实不会自动解析" */}
        <p className="mt-2.5 text-[11px] leading-relaxed text-navy-900/50">
          <b className="font-medium text-navy-900/70">当前能力边界</b>：上传只做接收、存档与登记，
          <b className="font-medium text-navy-900/70">不会自动解析正文</b>——
          需到「评分点拆解」点「解析招标文件」，由标书专家读取文本后按结构返回——支持 .txt，以及 .docx/.pdf 的本地文本提取（PERF-01：扫描件或 CID 字体 PDF 提取不到可读文本时如实提示，不编造）。
          未点解析前文件保持「待解析」状态，不做假解析。
        </p>

        {/* 已上传清单 */}
        {docs.length > 0 && (
          <ul className="mt-3 divide-y divide-navy-900/[0.05] rounded-lg border border-navy-900/[0.07]">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center gap-2.5 px-3 py-2.5">
                <FileText className="h-4 w-4 flex-none text-navy-900/35" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-medium text-navy-900">{d.fileName}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {humanSize(d.size)} · {d.uploadedAt.slice(0, 16).replace('T', ' ')}
                  </div>
                </div>
                <span className={`flex-none rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS[d.parseStatus].cls}`}>
                  {STATUS[d.parseStatus].label}
                </span>
                {/* 传错了要能撤：没有删除就只能重传一份，列表越堆越乱 */}
                <button
                  type="button"
                  onClick={() => void remove(d)}
                  className="flex-none rounded-md p-1 text-navy-900/35 transition-colors hover:bg-rose-50 hover:text-rose-600"
                  title={`删除「${d.fileName}」`}
                  aria-label={`删除 ${d.fileName}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {docs.length > 0 && (
          <p className="mt-2 text-[11px] leading-relaxed text-navy-900/50">
            文件按上传时间倒序，最新一份在顶部。传错了可以删除后重传。
          </p>
        )}
      </div>
    </Card>
  );
}
