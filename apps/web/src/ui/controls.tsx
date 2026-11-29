/** Small controls shared by every screen. */
import { useEffect, useRef, useState, type ReactNode } from 'react';

type BtnProps = {
  children: ReactNode;
  onClick?: () => void;
  kind?: 'primary' | 'ghost' | 'quiet' | 'danger';
  disabled?: boolean;
  title?: string;
  small?: boolean;
  type?: 'button' | 'submit';
  className?: string;
  'aria-pressed'?: boolean;
};

export function Button({ children, onClick, kind, disabled, title, small, type = 'button', className, ...rest }: BtnProps) {
  return (
    <button
      type={type}
      className={['fb-btn', kind ? `is-${kind}` : '', small ? 'is-small' : '', className ?? ''].filter(Boolean).join(' ')}
      onClick={onClick}
      disabled={disabled}
      title={title}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  small,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; title?: string; disabled?: boolean }>;
  onChange: (v: T) => void;
  label: string;
  small?: boolean;
}) {
  return (
    <div className={`fb-seg${small ? ' is-small' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} title={o.title} aria-disabled={o.disabled || undefined} className={o.value === value ? 'is-on' : ''} onClick={() => !o.disabled && onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, inline }: { label: string; hint?: ReactNode; children: ReactNode; inline?: boolean }) {
  return (
    <label className={`fb-field${inline ? ' is-inline' : ''}`}>
      <span className="x-l">{label}</span>
      {children}
      {hint ? <span className="x-h">{hint}</span> : null}
    </label>
  );
}

/** A field shown but not editable: derived values say what they are. */
export function ReadOnly({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="fb-field is-ro">
      <span className="x-l">{label}</span>
      <div className="x-ro">{children}</div>
      {hint ? <span className="x-h">{hint}</span> : null}
    </div>
  );
}

/** Text input bound to the doc on every keystroke (the store folds the keystrokes into one undo). */
export function TextInput({ value, onChange, placeholder, mono, ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean; ariaLabel?: string }) {
  return <input className={`fb-input${mono ? ' is-mono' : ''}`} value={value} placeholder={placeholder} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />;
}

/** Text input that commits on blur or Enter (names and ids: cleaned up before they land). */
export function CommitInput({ value, onCommit, placeholder, mono, ariaLabel }: { value: string; onCommit: (v: string) => void; placeholder?: string; mono?: boolean; ariaLabel?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className={`fb-input${mono ? ' is-mono' : ''}`}
      value={v}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setV(value);
      }}
    />
  );
}

export function TextArea({ value, onChange, rows = 4, placeholder, mono }: { value: string; onChange: (v: string) => void; rows?: number; placeholder?: string; mono?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return <textarea ref={ref} className={`fb-input fb-area${mono ? ' is-mono' : ''}`} rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

export function Stepper({ value, min, max, onChange, ariaLabel, placeholder }: { value: number | undefined; min: number; max: number; onChange: (v: number | undefined) => void; ariaLabel: string; placeholder?: string }) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <div className="fb-stepper" aria-label={ariaLabel}>
      <button type="button" aria-label="Fewer" onClick={() => onChange(clamp((value ?? min + 1) - 1))} disabled={value !== undefined && value <= min}>
        −
      </button>
      <input
        inputMode="numeric"
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(e) => {
          const t = e.target.value.trim();
          if (!t) return onChange(undefined);
          const n = Number.parseInt(t, 10);
          if (Number.isFinite(n)) onChange(clamp(n));
        }}
      />
      <button type="button" aria-label="More" onClick={() => onChange(clamp((value ?? min - 1) + 1))} disabled={value !== undefined && value >= max}>
        +
      </button>
    </div>
  );
}

/** A list of short typed strings (tools, decisions, approvers, args) as removable tokens. */
export function TagInput({
  values,
  onChange,
  placeholder,
  suggestions,
  clean,
  mono,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  clean?: (s: string) => string;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const id = useRef(`dl-${Math.random().toString(36).slice(2)}`).current;
  const add = () => {
    const v = (clean ? clean(draft) : draft).trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setDraft('');
  };
  return (
    <div className="fb-tags">
      {values.map((v) => (
        <span key={v} className={`fb-token${mono ? '' : ' is-sans'}`}>
          {v}
          <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
            ×
          </button>
        </span>
      ))}
      <input
        className="x-add"
        value={draft}
        list={suggestions ? id : undefined}
        placeholder={placeholder ?? 'Add…'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft && add()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
          if (e.key === 'Backspace' && !draft && values.length) onChange(values.slice(0, -1));
        }}
      />
      {suggestions ? (
        <datalist id={id}>
          {suggestions.filter((s) => !values.includes(s)).map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      ) : null}
    </div>
  );
}

export function Fold({ title, children, open, meta }: { title: ReactNode; children: ReactNode; open?: boolean; meta?: ReactNode }) {
  return (
    <details className="fb-fold" open={open}>
      <summary>
        <span className="x-caret" aria-hidden>
          ▸
        </span>
        <span className="x-t">{title}</span>
        {meta ? <span className="x-m">{meta}</span> : null}
      </summary>
      <div className="x-body">{children}</div>
    </details>
  );
}

export function Section({ title, children, actions }: { title: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="fb-sec">
      <header>
        <h3>{title}</h3>
        {actions}
      </header>
      {children}
    </section>
  );
}

/** Plain-language empty state: what is missing and the one thing to do. */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="fb-empty">{children}</div>;
}
