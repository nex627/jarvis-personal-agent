// 三个新增业务模块页的共用壳与组件（docs/226 §18）。
// 视觉对齐 prototypes/additions-prototype.html：顶栏只有页面名，操作区在右上角，
// 搜索在左、新增在右；正文只放 KPI 与台账，不放解释性副标题。

import { useState, type ReactNode } from 'react';
import { Plus, Search } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * 模块页外壳：固定页头（h-14）+ 内容区。
 *
 * noHeader：页面自己已经有贴顶导航条时用（2026-12-14 招投标改成顶部横向导航，
 * 页头「标题+采集按钮」与导航条会并成两条横条）。置 true 后不渲染页头，
 * title/actions 由页面自己在导航条里排 —— 不要两边都写，否则就是两条。
 */
export function ModulePageShell({
  title,
  actions,
  large,
  noHeader,
  children,
}: {
  /** 页头标题。noHeader 时页面自己的导航条里已有应用名，这里不渲染 */
  title: string;
  actions?: ReactNode;
  large?: boolean;
  noHeader?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={large ? 'mat-lg min-h-full bg-[#FAF9F6]' : 'min-h-full bg-[#FAF9F6]'}>
      {!noHeader && (
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-navy-900/[0.07] bg-[#FAF9F6]/95 px-6 backdrop-blur">
          {/* large 档页头 15→17px：用 .mat-page-title 精确点名，不靠通用映射 */}
          <h1 className={large ? 'mat-page-title truncate font-semibold text-navy-900' : 'truncate text-[15px] font-semibold text-navy-900'}>{title}</h1>
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        </header>
      )}
      {/* noHeader：去掉上下内边距，让页面自己的贴顶导航条真正贴住顶部（y=0） */}
      <div className={noHeader ? 'px-4 pb-4 lg:px-6' : 'px-6 py-6'}>{children}</div>
    </div>
  );
}

const toneCls: Record<string, string> = {
  blue: 'bg-blue-50 text-blue-600',
  amber: 'bg-amber-50 text-amber-600',
  green: 'bg-emerald-50 text-emerald-600',
  purple: 'bg-violet-50 text-violet-600',
};

export type KpiItem = { label: string; value: string; meta: string; icon?: ReactNode; tone?: keyof typeof toneCls };

export function KpiGrid({ items, large }: { items: KpiItem[]; large?: boolean }) {
  if (large) {
    // 原型 materials-font-proto.html 的布局：icon 独立左列，右侧 label/value/meta 垂直排。
    // 只在 large 页生效（materials）；其余页走下方默认分支，DOM 逐字不变。
    return (
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {items.map((it) => (
          <section key={it.label} className="flex items-start gap-3 rounded-xl border border-navy-900/[0.08] bg-white p-4 shadow-sm">
            <span className={cn('flex h-9 w-9 flex-none items-center justify-center rounded-lg', toneCls[it.tone || 'blue'])}>{it.icon}</span>
            <div className="min-w-0">
              <div className="mat-kpi-label font-medium text-muted-foreground">{it.label}</div>
              <div className="mat-kpi-num mt-1 font-bold leading-none text-navy-900">{it.value}</div>
              <div className="mat-kpi-meta mt-1 text-muted-foreground">{it.meta}</div>
            </div>
          </section>
        ))}
      </div>
    );
  }
  return (
    <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((it) => (
        <section key={it.label} className="rounded-xl border border-navy-900/[0.08] bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            {it.icon && <span className={cn('flex h-6 w-6 items-center justify-center rounded-md', toneCls[it.tone || 'blue'])}>{it.icon}</span>}
            {/* large 档：11→12 / 22→26 / 10→11，映射规则在 globals.css .mat-lg */}
            <span className={cn(large ? 'mat-kpi-label' : 'text-[11px]', 'font-medium text-muted-foreground')}>{it.label}</span>
          </div>
          <div className={cn(large ? 'mat-kpi-num' : 'text-[22px]', 'mt-2 font-bold leading-none text-navy-900')}>{it.value}</div>
          <div className={cn('mt-1.5 text-muted-foreground', large ? 'mat-kpi-meta' : 'text-[10px]')}>{it.meta}</div>
        </section>
      ))}
    </div>
  );
}

// right 可选：卡片头右侧放一个轻量切换（如「按招标人 / 按代理机构」）。
// large 可选：.mat-lg 页的卡片头 13→14px（globals.css 通用映射接管 text-[13px]，
// 这里不加类——DOM 保持与旧版逐字相同，只有外壳 div 类名经 large 分支变化）。
// 不传 large 时输出的 DOM 与旧版逐字相同 —— 伙伴管理/费用/HR 三页的 computed style 不受影响。
export function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-navy-900/[0.08] bg-white shadow-sm">
      {right ? (
        <div className="flex items-center justify-between gap-3 border-b border-navy-900/[0.06] px-4 py-3">
          <span className="min-w-0 truncate text-[13px] font-semibold text-navy-900">{title}</span>
          {right}
        </div>
      ) : (
        <div className="border-b border-navy-900/[0.06] px-4 py-3 text-[13px] font-semibold text-navy-900">{title}</div>
      )}
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

export function Table({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
    // .mat-lg 页：表 12→14、表头 11→12 由 globals.css 的 .mat-lg table/thead 接管，这里不动
    <table className="w-full min-w-[760px] text-left text-xs">
      <thead className="bg-[#FAF8F4] text-[11px] text-muted-foreground">
        <tr>{heads.map((h) => <th key={h} className="whitespace-nowrap px-4 py-2.5 font-medium">{h}</th>)}</tr>
      </thead>
      <tbody className="divide-y divide-navy-900/[0.05]">{children}</tbody>
    </table>
  );
}

export function Tag({ text, warn }: { text: string; warn?: boolean }) {
  return (
    <span className={cn(
      'inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium',
      warn ? 'bg-amber-50 text-amber-700' : 'bg-navy-900/[0.05] text-navy-900/75',
    )}>{text}</span>
  );
}

// addLabel/onAdd 可选：只读台账（伙伴资质）只传搜索，不渲染新增按钮。
export function FilterBar({ value, onChange, addLabel, onAdd }: { value: string; onChange: (v: string) => void; addLabel?: string; onAdd?: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="搜索"
          className="h-8 w-[180px] rounded-lg border border-navy-900/[0.10] bg-white pl-8 pr-2 text-xs outline-none focus:border-bronze-500"
        />
      </div>
      {addLabel && onAdd && (
        <button onClick={onAdd} className="flex h-8 items-center gap-1 rounded-lg bg-bronze-500 px-3 text-xs font-medium text-white hover:bg-bronze-600">
          <Plus className="h-3.5 w-3.5" /> {addLabel}
        </button>
      )}
    </div>
  );
}

export type FormField = { key: string; label: string; type?: 'text' | 'date' | 'select'; options?: string[]; defaultValue?: string };

export function FormCard({ title, fields, onCancel, onSave }: { title: string; fields: FormField[]; onCancel: () => void; onSave: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, f.defaultValue ?? f.options?.[0] ?? ''])),
  );
  return (
    <section className="mb-3 rounded-xl border border-navy-900/[0.08] bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-navy-900/[0.06] px-4 py-3">
        <span className="text-[13px] font-semibold text-navy-900">{title}</span>
        <button onClick={onCancel} className="rounded-md border border-navy-900/[0.10] px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50">取消</button>
      </div>
      <div className="p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {fields.map((f) => (
            <label key={f.key} className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              {f.label}
              {f.type === 'select' ? (
                <select
                  value={values[f.key]}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  className="h-8 rounded-lg border border-navy-900/[0.10] bg-white px-2 text-xs text-foreground"
                >
                  {(f.options || []).map((o) => <option key={o}>{o}</option>)}
                </select>
              ) : (
                <input
                  type={f.type === 'date' ? 'date' : 'text'}
                  value={values[f.key]}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  className="h-8 rounded-lg border border-navy-900/[0.10] bg-white px-2 text-xs text-foreground"
                />
              )}
            </label>
          ))}
        </div>
        <div className="mt-3 flex gap-2">
          <button onClick={() => onSave(values)} className="rounded-lg bg-bronze-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-bronze-600">保存</button>
        </div>
      </div>
    </section>
  );
}

export function RowAction({ label, onClick, warn }: { label: string; onClick: () => void; warn?: boolean }) {
  return (
    <button onClick={onClick} className={cn('rounded px-1.5 py-0.5 text-[11px] font-semibold hover:bg-blue-50', warn ? 'text-amber-700 hover:bg-amber-50' : 'text-blue-600')}>{label}</button>
  );
}
