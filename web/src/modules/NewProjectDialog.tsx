// 新增核算向导（方案 A，2026-12-10 老牛拍板；22:05 简化为单步）
//
// 单步 Dialog：只填项目信息（名称/客户/场景），提交即建项目。
// 上传资料不在向导里 —— 在项目抽屉（MatDrawer）的「上传资料」区随时传。
// 归属靠产品结构解决：资料在哪个项目的抽屉里传，就属于哪个项目 —— 不需要 AI 判断。
// AI 是背后的引擎：清单通道真调 /mat-api/estimate（9208 → 9206 全链），照片通道只给口径不出假数。
//
// 不装解析库（演示铁律：能不加的模块就不加）：
// · .csv/.txt/.tsv  → 自带简易解析（逗号/制表符），传 /mat-api/estimate
// · .xlsx           → 演示版引导「另存为 CSV」再传
// · 图片/pdf/dwg    → 照片/图纸通道占位：数数量不承诺含量 / 排程解析
import { useState } from 'react';
import { X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

/* ── 类型 ────────────────────────────────────────────────────────────── */
export type NewProjectInput = {
  name: string;
  customer: string;
  scene: 'bid' | 'acquisition';
};

/* ── 主组件 ──────────────────────────────────────────────────────────── */
export default function NewProjectDialog({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  /** 创建成功回调：父组件把新项目行插进台账并打开抽屉（抽屉里再传资料） */
  onCreate: (p: NewProjectInput) => void;
}) {
  const [name, setName] = useState('');
  const [customer, setCustomer] = useState('');
  const [scene, setScene] = useState<'bid' | 'acquisition'>('bid');

  const canSubmit = name.trim().length >= 2;

  const reset = () => {
    setName('');
    setCustomer('');
    setScene('bid');
  };

  const close = () => {
    onClose();
    // 关了才清，避免关抽屉瞬间闪一下空表单
    window.setTimeout(reset, 200);
  };

  // 2026-12-10 锁修复：创建后 Dialog 先关、抽屉等 Dialog 卸载后再开。
  // 原版 onCreate 直接 setOpenId —— Dialog(锁A) 没关 + Sheet(锁B) 同轮挂上，
  // react-remove-scroll 的锁计数错乱，Escape 后 body pointer-events 永久 none，
  // 整页点不动（探针 dbg-escape2.cjs 实测）。整体延迟 320ms > Dialog 关闭动画 300ms，
  // 建行和开抽屉都在 Dialog 完全卸载后发生，只调一次。
  const submit = (input: NewProjectInput) => {
    close();
    window.setTimeout(() => onCreate(input), 320);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent className="mat-lg-pop sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-[15px]">新增估量任务</DialogTitle>
          <DialogDescription className="text-[11px] leading-relaxed">
            先建项目锚定归属；资料在建好后的项目页里随时上传（清单/照片/图纸），
            AI 在背后核算、结果回填台账。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            项目名称 *（就是台账第一列）
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canSubmit) submit({ name: name.trim(), customer: customer.trim(), scene });
              }}
              placeholder="如：XX 厂房配电室更新"
              className="h-8 text-xs"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            客户 / 招标人（可空）
            <Input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="如：唐山三友集团" className="h-8 text-xs" />
          </label>
          <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            场景
            <div className="flex gap-1.5">
              <Button size="xs" variant={scene === 'bid' ? 'default' : 'outline'} onClick={() => setScene('bid')}>
                投标核算
              </Button>
              <Button size="xs" variant={scene === 'acquisition' ? 'default' : 'outline'} onClick={() => setScene('acquisition')}>
                收购粗筛
              </Button>
            </div>
            {scene === 'acquisition' && (
              <span className="text-[10px] leading-relaxed">
                收购场景按「含量吨数」口径出数，不算回收金额、不算拆解成本。
              </span>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button size="sm" variant="outline" onClick={close}>取消</Button>
            <Button
              size="sm"
              disabled={!canSubmit}
              onClick={() => submit({ name: name.trim(), customer: customer.trim(), scene })}
            >
              创建项目
            </Button>
          </div>
        </div>

        {/* 自绘关闭钮（showCloseButton=false 是为了排版可控） */}
        <button
          type="button"
          onClick={close}
          className="absolute right-3 top-3 text-muted-foreground hover:text-foreground"
          aria-label="关闭"
        >
          <X className="h-4 w-4" />
        </button>
      </DialogContent>
    </Dialog>
  );
}
