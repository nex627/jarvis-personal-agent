import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Info, X } from 'lucide-react';
import type { Tone } from './types';
import { initials } from './helpers';

export function Card({
  children,
  className = '',
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={`bw-card ${padded ? 'bw-card-pad' : ''} ${className}`}>
      {children}
    </section>
  );
}

export function CardHead({
  title,
  subtitle,
  action,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="bw-card-head">
      <div>
        <h3>{title}</h3>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {action ? <div className="bw-card-action">{action}</div> : null}
    </div>
  );
}

export function Pill({
  tone = 'muted',
  children,
  dot = false,
}: {
  tone?: Tone;
  children: ReactNode;
  dot?: boolean;
}) {
  return (
    <span className={`bw-pill bw-pill-${tone}`}>
      {dot ? <i className="bw-dot" /> : null}
      {children}
    </span>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';

export function Button({
  children,
  variant = 'secondary',
  size = 'md',
  icon,
  className = '',
  ...rest
}: {
  children?: ReactNode;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`bw-btn bw-btn-${variant} bw-btn-${size} ${className}`}
      {...rest}
    >
      {icon ? <span className="bw-btn-icon">{icon}</span> : null}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className = '',
  ...rest
}: {
  label: string;
  children: ReactNode;
  className?: string;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`bw-icon-btn ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

const AVATAR_COLORS = [
  '#2f5d86',
  '#a1743a',
  '#3f7a58',
  '#6a5a8a',
  '#9a6c2f',
  '#5d6d7e',
];

export function Avatar({
  name,
  size = 30,
  tone,
}: {
  name: string;
  size?: number;
  tone?: number;
}) {
  const index = tone ?? Array.from(name).reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  return (
    <span
      className="bw-avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.34)),
        background: AVATAR_COLORS[index % AVATAR_COLORS.length],
      }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export function ProgressBar({
  value,
  tone = 'blue',
  label,
}: {
  value: number;
  tone?: 'blue' | 'green' | 'amber' | 'red';
  label?: string;
}) {
  return (
    <div className="bw-progress" aria-label={label}>
      <div
        className={`bw-progress-fill bw-progress-${tone}`}
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  action,
}: {
  icon?: ReactNode;
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="bw-empty">
      {icon ? <div className="bw-empty-icon">{icon}</div> : null}
      <strong>{title}</strong>
      {text ? <p>{text}</p> : null}
      {action ? <div className="bw-empty-action">{action}</div> : null}
    </div>
  );
}

export function ScopeBanner({
  title,
  text,
  action,
  tone = 'blue',
}: {
  title: string;
  text: string;
  action?: ReactNode;
  tone?: 'blue' | 'amber' | 'green';
}) {
  return (
    <div className={`bw-scope-banner bw-scope-${tone}`}>
      <span className="bw-scope-icon">
        <Info size={16} />
      </span>
      <div>
        <strong>{title}</strong>
        <p>{text}</p>
      </div>
      {action ? <div className="bw-scope-action">{action}</div> : null}
    </div>
  );
}

export function Modal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  width = 620,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: number;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div className="bw-overlay" role="presentation" onMouseDown={onClose}>
      <div
        className="bw-modal"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="bw-modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <IconButton label="关闭" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
        <div className="bw-modal-body">{children}</div>
        {footer ? <div className="bw-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Drawer({
  title,
  subtitle,
  children,
  footer,
  onClose,
  width = 620,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: number;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div className="bw-overlay bw-overlay-drawer" role="presentation" onMouseDown={onClose}>
      <aside
        className="bw-drawer"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="bw-modal-head bw-drawer-head">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <IconButton label="关闭" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
        <div className="bw-drawer-body">{children}</div>
        {footer ? <div className="bw-modal-foot">{footer}</div> : null}
      </aside>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  className = '',
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`bw-field ${className}`}>
      <span className="bw-field-label">
        {label}
        {hint ? <em>{hint}</em> : null}
      </span>
      {children}
    </label>
  );
}

export function Metric({
  label,
  value,
  hint,
  delta,
  tone = 'blue',
  icon,
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  delta?: string;
  tone?: 'blue' | 'green' | 'amber' | 'red' | 'bronze';
  icon?: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className={`bw-metric bw-metric-${tone} ${onClick ? 'bw-metric-click' : ''}`}
      onClick={onClick}
      disabled={!onClick}
    >
      <div className="bw-metric-top">
        <span>{label}</span>
        {icon ? <span className="bw-metric-icon">{icon}</span> : null}
      </div>
      <div className="bw-metric-value">{value}</div>
      <div className="bw-metric-bottom">
        {delta ? <span className="bw-metric-delta">{delta}</span> : null}
        {hint ? <span>{hint}</span> : null}
      </div>
    </button>
  );
}

export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="bw-table-wrap">{children}</div>;
}
