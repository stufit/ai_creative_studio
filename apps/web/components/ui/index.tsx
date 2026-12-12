import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { useId } from 'react';

/** Small, unopinionated primitives on top of the tokens in app/globals.css. Screens compose these. */

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({ variant = 'primary', size, block, loading, className, children, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm'; block?: boolean; loading?: boolean }) {
  return (
    <button {...rest} disabled={disabled || loading} aria-busy={loading || undefined}
      className={cx('btn', `btn--${variant}`, size === 'sm' && 'btn--sm', block && 'btn--block', className)}>
      {loading ? '처리 중…' : children}
    </button>
  );
}

interface FieldProps { label: string; hint?: string; error?: string }
export function TextField({ label, hint, error, id, className, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const auto = useId(), inputId = id ?? auto;
  return (
    <div className={cx('field', className)}>
      <label className="field__label" htmlFor={inputId}>{label}</label>
      <input {...rest} id={inputId} className="input" aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${inputId}-err` : hint ? `${inputId}-hint` : undefined} />
      {hint && !error && <span className="field__hint" id={`${inputId}-hint`}>{hint}</span>}
      {error && <span className="field__error" id={`${inputId}-err`} role="alert">{error}</span>}
    </div>
  );
}
export function TextArea({ label, hint, error, id, className, ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const auto = useId(), inputId = id ?? auto;
  return (
    <div className={cx('field', className)}>
      <label className="field__label" htmlFor={inputId}>{label}</label>
      <textarea {...rest} id={inputId} className="input" aria-invalid={error ? true : undefined} />
      {hint && !error && <span className="field__hint">{hint}</span>}
      {error && <span className="field__error" role="alert">{error}</span>}
    </div>
  );
}

export function Card({ children, className, as: Tag = 'section' }: { children: ReactNode; className?: string; as?: 'section' | 'div' | 'article' }) {
  return <Tag className={cx('card', className)}>{children}</Tag>;
}

export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info';
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx('badge', tone !== 'neutral' && `badge--${tone}`)}>{children}</span>;
}

export function Alert({ tone = 'info', children }: { tone?: Exclude<Tone, 'neutral' | 'primary'>; children: ReactNode }) {
  return <div className={`alert alert--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>{children}</div>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p className="page-header__desc">{description}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

// ---------------------------------------------------------------- shared screen states (platform web)
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty" role="status">
      <p className="empty__title">{title}</p>
      {children && <div className="muted">{children}</div>}
      {action && <div className="row" style={{ justifyContent: 'center' }}>{action}</div>}
    </div>
  );
}
/** API failure: say so and offer a retry. Numbers are not shown (never guessed as 0). */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Alert tone="danger">
      <span style={{ flex: 1 }}>{message}</span>
      {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>다시 시도</Button>}
    </Alert>
  );
}
export function Loading({ label = '불러오는 중…' }: { label?: string }) {
  return <div className="loading" role="status" aria-live="polite"><span className="spinner" aria-hidden />{label}</div>;
}

export function Select({ label, hint, error, id, className, children, ...rest }: FieldProps & import('react').SelectHTMLAttributes<HTMLSelectElement>) {
  const auto = useId(), inputId = id ?? auto;
  return (
    <div className={cx('field', className)}>
      <label className="field__label" htmlFor={inputId}>{label}</label>
      <select {...rest} id={inputId} className="input" aria-invalid={error ? true : undefined}>{children}</select>
      {hint && !error && <span className="field__hint">{hint}</span>}
      {error && <span className="field__error" role="alert">{error}</span>}
    </div>
  );
}
export function Checkbox({ label, hint, className, ...rest }: { label: ReactNode; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={cx('check', className)}>
      <input type="checkbox" {...rest} />
      <span><span>{label}</span>{hint && <span className="field__hint" style={{ display: 'block' }}>{hint}</span>}</span>
    </label>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { key: T; label: ReactNode }[]; value: T; onChange: (k: T) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" aria-selected={value === t.key} className="tabs__tab" onClick={() => onChange(t.key)}>{t.label}</button>
      ))}
    </div>
  );
}

/** Accessible dialog: Escape and the backdrop close it; focus moves into it. Renders nothing when closed. */
export function Modal({ open, title, onClose, children, footer, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const id = useId();
  if (!open) return null;
  return (
    <div className="modal" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <button type="button" className="modal__backdrop" aria-label="닫기" onClick={onClose} />
      <div className={cx('modal__panel', wide && 'modal__panel--wide')} role="dialog" aria-modal="true" aria-labelledby={id} ref={(el) => el?.focus()} tabIndex={-1}>
        <header className="modal__head"><h2 id={id}>{title}</h2><Button variant="ghost" size="sm" onClick={onClose} aria-label="닫기">✕</Button></header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__foot">{footer}</footer>}
      </div>
    </div>
  );
}

/** KPI tile. `value` null shows `—` with a "데이터 없음" tooltip (null ≠ 0). */
export function StatTile({ label, value, hint, tone }: { label: string; value: ReactNode | null; hint?: ReactNode; tone?: Tone }) {
  return (
    <div className={cx('tile', tone && `tile--${tone}`)}>
      <span className="tile__label">{label}</span>
      <span className="tile__value" title={value === null ? '데이터 없음' : undefined}>{value === null ? '—' : value}</span>
      {hint && <span className="tile__hint">{hint}</span>}
    </div>
  );
}

export function Chip({ children, tone = 'neutral', title }: { children: ReactNode; tone?: Tone; title?: string }) {
  return <span className={cx('chip', tone !== 'neutral' && `chip--${tone}`)} title={title}>{children}</span>;
}

/** Sub-navigation (settings, detail tabs that are separate routes). */
export function SubNav({ items, current }: { items: { href: string; label: string }[]; current: string }) {
  return (
    <nav className="subnav" aria-label="하위 메뉴">
      {items.map((i) => <a key={i.href} href={i.href} aria-current={current === i.href ? 'page' : undefined}>{i.label}</a>)}
    </nav>
  );
}
