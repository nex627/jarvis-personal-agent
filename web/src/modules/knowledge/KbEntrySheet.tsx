// 知识库录入表单（2026-12-15）
//
// 为什么需要：三类资产此前只能调接口写入（KB-02/04/06），页面上没有任何录入入口。
// 结果是「知识库指导投标」在演示里走不通 —— 用户打开知识库，只能看，不能加。
//
// 设计取舍：
// · 一个组件三种形态（素材 / 参数 / 证照），字段差异用 kind 切，不拆三个文件 ——
//   三者共用「标题 + 提交」这套骨架，拆开只会复制粘贴。
// · 证照必须填有效期：没有效期的证照等于没法判过期，投标拦截会失效，所以在提交前硬校验。
// · 提交成功后回调 onDone 让父组件刷新，不本地伪造一条塞进列表。
import { useState } from 'react';
import { Loader2, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { withBasePath } from '@/utils/url';

export type KbKind = 'bid_material' | 'material_param' | 'certificate';

const META: Record<KbKind, { title: string; desc: string; endpoint: string }> = {
  bid_material: {
    title: '新增投标素材',
    desc: '历史标书、技术方案、业绩案例。入库后可被标书生成引用。',
    endpoint: '/mat-api/kb/assets',
  },
  material_param: {
    title: '新增材质参数',
    desc: '设备 / 构件的材质占比与单重基准，估量计算直接调用。',
    endpoint: '/mat-api/kb/params',
  },
  certificate: {
    title: '新增证照',
    desc: '资质与证照。必须填有效期——没有效期的证照无法参与过期拦截。',
    endpoint: '/mat-api/kb/assets',
  },
};

const fieldCls = 'mt-1 h-8 w-full rounded-md border border-input bg-background px-2.5 text-[13px]';
const labelCls = 'text-[11px] font-medium text-navy-900/70';

export default function KbEntrySheet({
  kind,
  open,
  onOpenChange,
  onDone,
}: {
  kind: KbKind;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const meta = META[kind];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState<Record<string, string>>({});

  const set = (k: string, v: string) => setF((s) => ({ ...s, [k]: v }));
  const reset = () => {
    setF({});
    setErr(null);
  };

  const submit = async () => {
    setErr(null);
    // 前置校验：证照有效期必填，这是投标拦截的根
    if (kind === 'certificate' && !f.expiresAt) {
      setErr('证照必须填有效期，否则无法判定是否过期');
      return;
    }
    if (!f.title?.trim()) {
      setErr('标题必填');
      return;
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> =
        kind === 'material_param'
          ? {
              name: f.title.trim(),
              spec: f.spec || null,
              steelPct: f.steel === '' || f.steel === undefined ? null : Number(f.steel),
              copperPct: f.copper === '' || f.copper === undefined ? null : Number(f.copper),
              aluPct: f.alu === '' || f.alu === undefined ? null : Number(f.alu),
              stainlessPct: f.stainless === '' || f.stainless === undefined ? null : Number(f.stainless),
              unitWeight: f.unitWeight || null,
              deviation: f.deviation || null,
              samples: f.samples ? Number(f.samples) : 0,
            }
          : {
              kind,
              title: f.title.trim(),
              category: f.category || null,
              summary: f.summary || null,
              tags: (f.tags || '').split(/[,，\s]+/).filter(Boolean),
              ownerScope: f.ownerScope || 'all',
              expiresAt: f.expiresAt || null,
              certNo: f.certNo || null,
            };
      const r = await fetch(withBasePath(meta.endpoint), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      onDone();
      reset();
      onOpenChange(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(v) => (v ? onOpenChange(true) : (reset(), onOpenChange(false)))}>
      <SheetContent className="mat-lg-pop w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="text-[15px]">{meta.title}</SheetTitle>
          <SheetDescription className="text-[11px] leading-relaxed">{meta.desc}</SheetDescription>
        </SheetHeader>

        <div className="space-y-3 overflow-y-auto px-4 pb-2">
          <div>
            <label className={labelCls}>{kind === 'material_param' ? '设备 / 构件名称 *' : '标题 *'}</label>
            <Input value={f.title ?? ''} onChange={(e) => set('title', e.target.value)} className="mt-1 h-8 text-[13px]" placeholder={kind === 'certificate' ? '如 ISO/IEC 27001 信息安全管理体系' : kind === 'material_param' ? '如 三相异步电机' : '如 2024 XX 医院中标标书'} />
          </div>

          {kind === 'material_param' ? (
            <>
              <div>
                <label className={labelCls}>规格 / 型号</label>
                <Input value={f.spec ?? ''} onChange={(e) => set('spec', e.target.value)} className="mt-1 h-8 text-[13px]" placeholder="如 Y2-280M / 90 kW" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  ['steel', '钢 %'],
                  ['copper', '铜 %'],
                  ['alu', '铝 %'],
                  ['stainless', '不锈钢 %'],
                ].map(([k, lb]) => (
                  <div key={k}>
                    <label className={labelCls}>{lb}</label>
                    <Input value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} className="mt-1 h-8 text-[13px]" inputMode="decimal" placeholder="留空表示不含" />
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelCls}>单重基准</label>
                  <Input value={f.unitWeight ?? ''} onChange={(e) => set('unitWeight', e.target.value)} className="mt-1 h-8 text-[13px]" placeholder="如 0.62 t" />
                </div>
                <div>
                  <label className={labelCls}>历史偏差</label>
                  <Input value={f.deviation ?? ''} onChange={(e) => set('deviation', e.target.value)} className="mt-1 h-8 text-[13px]" placeholder="如 ±4.2%" />
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className={labelCls}>{kind === 'certificate' ? '证照编号' : '分类'}</label>
                <Input
                  value={(kind === 'certificate' ? f.certNo : f.category) ?? ''}
                  onChange={(e) => set(kind === 'certificate' ? 'certNo' : 'category', e.target.value)}
                  className="mt-1 h-8 text-[13px]"
                  placeholder={kind === 'certificate' ? '如 IS 782014' : '如 历史中标标书 / 技术方案库'}
                />
              </div>
              {kind === 'certificate' ? (
                <div>
                  <label className={labelCls}>有效期至 *</label>
                  <input
                    type="date"
                    value={f.expiresAt ?? ''}
                    onChange={(e) => set('expiresAt', e.target.value)}
                    className={fieldCls}
                  />
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    以开标日为准判定；不填就无法参与「过期禁止定稿」的拦截。
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label className={labelCls}>说明</label>
                    <Input value={f.summary ?? ''} onChange={(e) => set('summary', e.target.value)} className="mt-1 h-8 text-[13px]" placeholder="这条素材能复用什么" />
                  </div>
                  <div>
                    <label className={labelCls}>标签（逗号分隔）</label>
                    <Input value={f.tags ?? ''} onChange={(e) => set('tags', e.target.value)} className="mt-1 h-8 text-[13px]" placeholder="如 三甲医院, 智慧病房" />
                  </div>
                </>
              )}
            </>
          )}

          {err && (
            <div className="rounded-lg bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-800">{err}</div>
          )}
        </div>

        <SheetFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={() => (reset(), onOpenChange(false))} disabled={busy}>
            取消
          </Button>
          <Button size="sm" onClick={() => void submit()} disabled={busy}>
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1 h-3.5 w-3.5" />}
            提交入库
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
