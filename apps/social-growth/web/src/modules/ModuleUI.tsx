// 三个新增业务模块页的共用壳与组件（docs/226 §18）。
// 视觉对齐 prototypes/additions-prototype.html：顶栏只有页面名，操作区在右上角，
// 搜索在左、新增在右；正文只放 KPI 与台账，不放解释性副标题。

import { useState, type ReactNode } from 'react';
import { Plus, Search } from 'lucide-react';

import { cn } from '@/lib/utils';

export function ModulePageShell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-full bg-[#FAF9F6]">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-navy-900/[0.07] bg-[#FAF9F6]/95 px-6 backdrop-blur">
        <h1 className="truncate text-[15px] font-semibold text-navy-900">{title}</h1>
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </header>
      <div className="px-6 py-6">{children}</div>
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

export function KpiGrid({ items }: { items: KpiItem[] }) {
  return (
    <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((it) => (
        <section key={it.label} className="rounded-xl border border-navy-900/[0.08] bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            {it.icon && <span className={cn('flex h-6 w-6 items-center justify-center rounded-md', toneCls[it.tone || 'blue'])}>{it.icon}</span>}
            <span className="text-[11px] font-medium text-muted-foreground">{it.label}</span>
          </div>
          <div className="mt-2 text-[22px] font-bold leading-none text-navy-900">{it.value}</div>
          <div className="mt-1.5 text-[10px] text-muted-foreground">{it.meta}</div>
        </section>
      ))}
    </div>
  );
}

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-navy-900/[0.08] bg-white shadow-sm">
      <div className="border-b border-navy-900/[0.06] px-4 py-3 text-[13px] font-semibold text-navy-900">{title}</div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

export function Table({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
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
