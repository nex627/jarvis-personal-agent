import type { ReactNode } from 'react';

export interface NeoModuleGroup { key: string; label: string; items: { key: string; label: string }[] }

/** Presentation-only navigation: the parent still owns the original page state. */
export function NeoModuleNav({ groups, value, onChange, label, rail = false }: {
  groups: NeoModuleGroup[]; value: string; onChange: (key: string) => void; label: string; rail?: boolean;
}) {
  const active = groups.find((group) => group.items.some((item) => item.key === value)) || groups[0];
  return <nav className={rail ? 'nb-module-rail' : 'nb-module-nav'} aria-label={label}>
    {rail ? groups.map((group) => <section key={group.key}><h2>{group.label}</h2>{group.items.map((item) => <button key={item.key} aria-current={item.key === value ? 'page' : undefined} onClick={() => onChange(item.key)}>{item.label}</button>)}</section>) : <>
      <div className="nb-module-groups">{groups.map((group, i) => <button key={group.key} aria-pressed={group.key === active.key} onClick={() => onChange(group.items.some((item) => item.key === value) ? value : group.items[0].key)}><small>{String(i + 1).padStart(2, '0')}</small><span>{group.label}</span></button>)}</div>
      <div className="nb-module-tools">{active.items.map((item) => <button key={item.key} aria-current={value === item.key ? 'page' : undefined} onClick={() => onChange(item.key)}>{item.label}</button>)}</div>
    </>}
  </nav>;
}

export function NeoContentFrame({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return enabled ? <div className="nb-module-content">{children}</div> : <>{children}</>;
}

export function NeoMetricStrip({ items, columns = 4 }: { items: { label: string; value: ReactNode; note?: string; onClick?: () => void }[]; columns?: 4 | 8 }) {
  return <div className={columns === 8 ? 'nb-metric-strip is-eight' : 'nb-metric-strip'}>{items.map((item) => <div key={item.label}>{item.onClick ? <button onClick={item.onClick}><span>{item.label}</span><strong>{item.value}</strong><small>{item.note || '查看明细 →'}</small></button> : <><span>{item.label}</span><strong>{item.value}</strong><small>{item.note}</small></>}</div>)}</div>;
}
