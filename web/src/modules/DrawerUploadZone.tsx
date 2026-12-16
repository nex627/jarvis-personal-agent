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
import { FEATURE } from './feature-mask';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

type EstPayload = {
  channel?: 'devices' | 'bom';
  bom: { deviceCount?: number; devices: { deviceName?: string; type?: string; qty: number }[] };
  weight: { copperKg: number; steelKgEstimate: number; aluminumKg?: number; stainlessKg?: number; caveat?: string };
  cost: { total?: number; breakdown?: unknown; error?: string };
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

const numOf = (s: string | undefined): number => {
  const m = String(s ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
};

/** EST-C02 设备台账通道：表头含「单重(kg)」与材质占比列时（台数 × 单重 × 占比），
    走 /estimate 的 items 通道直接算铜/钢/铝/不锈钢，不依赖清单 BOM 抽取。 */
function parseDeviceItems(rows: string[][]): { name: string; qty: number; unitWeightKg: number; copperPct: number; steelPct: number; aluminumPct: number; stainlessPct: number }[] | null {
  if (rows.length < 2) return null;
  const head = rows[0].map((h) => h.toLowerCase());
  const idx = (re: RegExp) => head.findIndex((h) => re.test(h));
  const iName = idx(/(名称|设备|品名|item|name)/);
  const iQty = idx(/(数量|qty)/);
  const iUw = idx(/(单重|unit.?weight|重量)/);
  if (iName < 0 || iQty < 0 || iUw < 0) return null;
  const iCu = idx(/(铜|copper)/);
  const iFe = idx(/(钢|steel)/);
  const iAl = idx(/(铝|alum)/);
  const iSs = idx(/(不锈钢|stainless)/);
  if (iCu < 0 && iFe < 0 && iAl < 0 && iSs < 0) return null;
  const items = rows.slice(1).map((r) => ({
    name: String(r[iName] ?? '').trim() || '设备',
    qty: numOf(r[iQty]),
    unitWeightKg: numOf(r[iUw]),
    copperPct: iCu >= 0 ? numOf(r[iCu]) : 0,
    steelPct: iFe >= 0 ? numOf(r[iFe]) : 0,
    aluminumPct: iAl >= 0 ? numOf(r[iAl]) : 0,
    stainlessPct: iSs >= 0 ? numOf(r[iSs]) : 0,
  })).filter((x) => x.qty > 0 && x.unitWeightKg > 0);
  return items.length ? items : null;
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
        /* 两条通道自动识别：带「单重(kg)+材质占比」→ 设备台账通道；否则 → 配置清单全链通道 */
        const deviceItems = parseDeviceItems(rows);
        if (!deviceItems && !looksLikeBom(rows)) {
          setErr('清单表头没认出来（配置清单需要 名称/数量；设备台账需要 名称/数量/单重kg + 铜%/钢%/铝% 之一），请核对列名后重传。');
          return;
        }
        const r = await fetch(withBasePath('/mat-api/estimate'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(deviceItems ? { items: deviceItems } : { rows }),
        });
        const j = (await r.json()) as EstPayload & { error?: string };
        if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
        onOutcome({ kind: 'estimate', est: j, fileNames: [bomFile.name] });
        setFiles([]);
        return;
      }
      if (photoFiles.length) {
        /* 已屏蔽：现场照片通道（FEATURE.matPhotoChannel 改回 true 即恢复） */
        if (!FEATURE.matPhotoChannel) {
          setErr('现场照片通道已屏蔽（识别能力未建设）；本期请传配置清单 CSV 或设备台账。');
          return;
        }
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
          配置清单 .csv/.txt（名称+数量）· 设备台账（名称+数量+单重kg+铜%/钢%/铝%）{FEATURE.matPhotoChannel ? ' · 现场照片' : ''} · 图纸 pdf/dwg
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          accept={FEATURE.matPhotoChannel ? '.csv,.tsv,.txt,.xlsx,.xls,.pdf,.dwg,.dxf,.png,.jpg,.jpeg,.webp' : '.csv,.tsv,.txt,.xlsx,.xls,.pdf,.dwg,.dxf'}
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
                  ? '清单/设备台账 → 自动识别通道核算'
                  : /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)
                    ? FEATURE.matPhotoChannel
                      ? '照片 → 仅数数量'
                      : '照片通道已屏蔽'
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
        配置清单 → AI 全链核算（extract_bom→calc_weight→cost_estimate）；带「单重+材质占比」的设备台账 → 台数×单重×占比直算（两通道自动识别）；{FEATURE.matPhotoChannel ? '照片 → 仅数量；' : ''}图纸 → ±20% 区间。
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
