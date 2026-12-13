// 项目抽屉里的「上传资料」区（2026-12-10 22:05 老牛：新建项目和上传图片不该分两个页面）
//
// 在哪个项目的抽屉里传，资料就属于哪个项目 —— 归属靠产品结构，不靠 AI 猜。
// 通道分流（与原向导第二步一致）：
// · .csv/.tsv/.txt → parseDelimited → looksLikeBom → /mat-api/estimate（9208→9206 全链）
// · 图片           → 照片通道：只数数量、不承诺含量（不出假数）
// · .xlsx          → 引导另存 CSV；.pdf/.dwg → 占位
import { useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, Image as ImageIcon, Loader2, Upload, X } from 'lucide-react';

import { withBasePath } from '@/utils/url';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

type EstPayload = {
  bom: { deviceCount: number; devices: { deviceName: string; qty: number }[] };
  weight: { copperKg: number; steelKgEstimate: number; caveat?: string };
  cost: { total?: number; breakdown?: unknown };
  confidence: string;
};

/** 简易 CSV/TSV 解析：逗号或制表符分隔，支持双引号包裹（引号内逗号不切）。 */
export function parseDelimited(text: string): string[][] {
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return [];
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const out: string[][] = [];
  for (const line of lines) {
    const cells: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === sep) { cells.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    cells.push(cur.trim());
    out.push(cells);
  }
  return out;
}

/** 猜列名：名称/设备/品名 之一 + 数量 */
function looksLikeBom(rows: string[][]): boolean {
  if (!rows.length) return false;
  const head = rows[0].join(',').toLowerCase();
  return /(名称|设备|品名|item|name)/.test(head) && /(数量|qty)/.test(head);
}

export type UploadOutcome =
  | { kind: 'estimate'; est: EstPayload; fileNames: string[] }
  | { kind: 'photo'; count: number; note: string }
  | { kind: 'pending'; note: string };

export default function DrawerUploadZone({
  projectId,
  onOutcome,
}: {
  projectId: string;
  onOutcome: (o: UploadOutcome) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const bomFile = useMemo(() => files.find((f) => /\.(csv|tsv|txt)$/i.test(f.name)), [files]);
  const photoFiles = useMemo(() => files.filter((f) => /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)), [files]);
  const xlsxFiles = useMemo(() => files.filter((f) => /\.(xlsx|xls)$/i.test(f.name)), [files]);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      if (bomFile) {
        const text = await bomFile.text();
        const rows = parseDelimited(text);
        if (!looksLikeBom(rows)) {
          setErr('清单表头没认出来（需要 名称/规格/数量/单位），请核对列名后重传。');
          return;
        }
        const r = await fetch(withBasePath('/mat-api/estimate'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rows }),
        });
        const j = (await r.json()) as EstPayload & { error?: string };
        if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
        onOutcome({ kind: 'estimate', est: j, fileNames: [bomFile.name] });
        setFiles([]);
        return;
      }
      if (photoFiles.length) {
        // 照片通道：演示版不接视觉模型，只给口径（这正是「仅数量」档的诚实呈现）
        onOutcome({
          kind: 'photo',
          count: photoFiles.length,
          note:
            '照片/航拍已记录（' + photoFiles.length + ' 张）。按柜顶编号数数量比数抽屉层可靠；' +
            '铜在柜体内部，照片物理上拍不到 —— 不承诺含量。含量需开柜清点或拿图纸。',
        });
        setFiles([]);
        return;
      }
      setErr('没有可处理的文件：传 CSV 清单或照片。');
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2" data-upload-zone={projectId}>
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          setFiles((f) => [...f, ...Array.from(e.dataTransfer.files)]);
        }}
        onClick={() => inputRef.current?.click()}
        className={cn(
          'flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-3.5 text-center transition-colors',
          dragOver ? 'border-bronze-500 bg-bronze-500/[0.05]' : 'border-navy-900/[0.18] hover:bg-navy-900/[0.02]',
        )}
      >
        <Upload className="h-4 w-4 text-muted-foreground" />
        <p className="text-xs text-navy-900">点击或拖拽上传资料（可多选）</p>
        <p className="text-[10px] leading-relaxed text-muted-foreground">
          配置清单 .csv/.txt（xlsx 请先另存为 CSV）· 现场照片 · 图纸 pdf/dwg
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf,.dwg,.dxf,.png,.jpg,.jpeg,.webp"
          onChange={(e) => {
            // 先取文件再清 value：React 批处理下 setter 同步执行后 e.target.files 立即变空（已实测踩坑）
            const picked = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (picked.length) setFiles((f) => [...f, ...picked]);
          }}
        />
      </div>

      {files.length > 0 && (
        <div className="space-y-1">
          {files.map((f, i) => (
            <div key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-md border border-navy-900/[0.08] px-2.5 py-1.5 text-xs">
              {/\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name) ? (
                <ImageIcon className="h-3.5 w-3.5 flex-none text-muted-foreground" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5 flex-none text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="flex-none text-[10px] text-muted-foreground">
                {/\.(csv|tsv|txt)$/i.test(f.name)
                  ? '清单 → AI 全链核算'
                  : /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)
                    ? '照片 → 仅数数量'
                    : /\.(pdf|dwg|dxf)$/i.test(f.name)
                      ? '图纸 → 区间 ±20%（排程）'
                      : 'xlsx 请另存为 CSV'}
              </span>
              <button
                type="button"
                className="flex-none text-muted-foreground hover:text-destructive"
                onClick={() => setFiles((arr) => arr.filter((_, j) => j !== i))}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {xlsxFiles.length > 0 && (
        <div className="rounded-lg border border-amber-600/25 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800">
          xlsx 演示版暂不直接解析：在 Excel 里「另存为 → CSV UTF-8」再传即可。
        </div>
      )}

      <div className="rounded-lg bg-navy-900/[0.03] px-2.5 py-2 text-[10px] leading-relaxed text-muted-foreground">
        <b className="font-medium text-navy-900/70">传什么、出什么，档位自己会说话：</b>
        清单 → ≤10% 绿（真调 AI 全链）；照片 → 仅数量（铜在柜内拍不到，不硬给数）；图纸 → ±20% 区间（排程解析）。
      </div>

      {err && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-[11px] text-destructive">
          {err}
        </div>
      )}

      <Button size="sm" className="w-full" disabled={busy || !files.length} onClick={() => void submit()}>
        {busy ? (
          <>
            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
            AI 核算中…
          </>
        ) : (
          '上传并核算'
        )}
      </Button>
    </div>
  );
}
