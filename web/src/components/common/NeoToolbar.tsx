import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface NeoTool { key: string; label: string; icon?: LucideIcon; count?: number }
export function NeoToolbar({ label, items, value, onChange, actions }: {
  label: string; items: NeoTool[]; value: string; onChange: (key: string) => void; actions?: ReactNode;
}) {
  return <div className="neo-toolbar">
    <nav className="neo-tool-tabs" aria-label={label}>
      {items.map(({ key, label: title, icon: Icon, count }) => <button key={key} type="button" aria-current={value === key ? 'page' : undefined} onClick={() => onChange(key)}>
        {Icon && <Icon size={18} strokeWidth={1.6} />}<span>{title}</span>{count !== undefined && <small>{count}</small>}
      </button>)}
    </nav>
    {actions && <div className="neo-toolbar-actions">{actions}</div>}
  </div>;
}
