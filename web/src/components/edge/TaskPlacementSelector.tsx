// 任务创建的「运行位置」选择器（T04 / PRD P0-5 客户视角文案，零术语）
//   云端执行：任务到点由平台自动执行（不依赖成员电脑开机）
//   本机执行：任务到点在成员本人电脑上执行（输出落本机；电脑关机时顺延到开机后补做）

import { Cloud, Laptop } from 'lucide-react';

export type TaskRunLocation = 'cloud' | 'device';

export interface TaskPlacementSelectorProps {
  value: TaskRunLocation;
  onChange: (value: TaskRunLocation) => void;
  /** 设备可用性（false 时本机选项禁用并提示绑定引导） */
  deviceAvailable: boolean;
  disabled?: boolean;
}

export function TaskPlacementSelector({ value, onChange, deviceAvailable, disabled }: TaskPlacementSelectorProps) {
  const options: Array<{
    key: TaskRunLocation;
    icon: typeof Cloud;
    title: string;
    desc: string;
    disabledOption: boolean;
  }> = [
    {
      key: 'cloud',
      icon: Cloud,
      title: '云端执行',
      desc: '到点自动执行，不受成员电脑开关机影响（推荐）',
      disabledOption: false,
    },
    {
      key: 'device',
      icon: Laptop,
      title: '在本机执行',
      desc: deviceAvailable
        ? '到点在成员本人电脑上执行，结果保存在本机；电脑关机时顺延，开机后自动补做'
        : '需要成员先在电脑上安装并登录客户端（当前未检测到绑定设备）',
      disabledOption: !deviceAvailable,
    },
  ];

  return (
    <div role="radiogroup" aria-label="任务执行位置" className="grid grid-cols-2 gap-2">
      {options.map((opt) => {
        const selected = value === opt.key;
        const Icon = opt.icon;
        return (
          <button
            key={opt.key}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled || opt.disabledOption}
            onClick={() => onChange(opt.key)}
            className={`rounded-xl border p-3 text-left transition-colors ${
              selected
                ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                : 'border-border hover:bg-muted/50'
            } ${opt.disabledOption ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
          >
            <div className="flex items-center gap-2">
              <Icon className={`h-4 w-4 ${selected ? 'text-[var(--primary)]' : 'text-muted-foreground'}`} />
              <span className="text-sm font-medium">{opt.title}</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{opt.desc}</p>
          </button>
        );
      })}
    </div>
  );
}

/** 数据放置说明（PRD P0-5：任务产出数据放哪——与本机执行联动展示） */
export function TaskDataPlacementNote({ runLocation }: { runLocation: TaskRunLocation }) {
  if (runLocation === 'cloud') {
    return (
      <p className="text-xs text-muted-foreground">
        任务结果将保存在云端，成员在应用内查看。
      </p>
    );
  }
  return (
    <p className="text-xs text-muted-foreground">
      任务结果将保存在成员本机的「Sanshi-输出」文件夹（加密），不上传云端。
    </p>
  );
}
