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
