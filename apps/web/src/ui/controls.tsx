/** Small controls shared by every screen. */
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { GlyphIcon, Icon, TypeIcon, type TypeIconKind } from './Icon';
import type { IconName } from './icons';

export type ButtonKind = 'primary' | 'ghost' | 'quiet' | 'danger';
/** Two sizes, named by their height token: md = 28 (header, toolbar, row), lg = 32 (page and
 *  dialog actions). Nothing else. */
export type ButtonSize = 'md' | 'lg';

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
  children: ReactNode;
  kind?: ButtonKind;
  size?: ButtonSize;
  /** @deprecated Use size="md". */
  small?: boolean;
  /** An icon-only button: square, and `aria-label` is required. */
  icon?: boolean;
  type?: 'button' | 'submit';
  ref?: Ref<HTMLButtonElement>;
};

/**
 * The one button (round 4, system F1; Primer Button, Radix size enum). Kinds: default (bordered),
 * primary (the one fill on a page), ghost (bordered, no fill), quiet (text only), danger.
 */
export function Button({ children, kind, size, small, icon, type = 'button', className, ...rest }: ButtonProps) {
  const md = size ? size === 'md' : !!small;
  return (
    <button type={type} className={['fb-btn', kind ? `is-${kind}` : '', md ? 'is-md' : '', icon ? 'is-icon' : '', className ?? ''].filter(Boolean).join(' ')} {...rest}>
      {children}
    </button>
  );
}

/** Arrow-key movement shared by Segmented and Tabs (APG radio group / tabs): ←/→ (and ↑/↓ for a
 *  radio group), Home, End; disabled items are skipped. Returns the index to move to, or undefined. */
function rovingTarget(key: string, i: number, n: number, enabled: (j: number) => boolean, vertical: boolean): number | undefined {
  const step = key === 'ArrowRight' || (vertical && key === 'ArrowDown') ? 1 : key === 'ArrowLeft' || (vertical && key === 'ArrowUp') ? -1 : 0;
  const from = key === 'Home' ? -1 : key === 'End' ? n : i;
  const dir = key === 'Home' ? 1 : key === 'End' ? -1 : step;
  if (!dir || !n) return undefined;
  for (let k = 1; k <= n; k++) {
    const j = key === 'Home' || key === 'End' ? from + dir * k : (((from + dir * k) % n) + n) % n;
    if (j < 0 || j >= n) break;
    if (enabled(j)) return j;
  }
  return undefined;
}

/** A value picker (APG radio group): which value. One tab stop (the chosen option); arrow keys
 *  move and choose. For "where am I" use Tabs. */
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
  const ref = useRef<HTMLDivElement>(null);
  const cur = options.findIndex((o) => o.value === value);
  const stop = cur >= 0 ? cur : options.findIndex((o) => !o.disabled);
  const onKey = (e: KeyboardEvent) => {
    const to = rovingTarget(e.key, stop, options.length, (j) => !options[j]!.disabled, true);
    if (to === undefined) return;
    e.preventDefault();
    onChange(options[to]!.value);
    ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };
  return (
    <div ref={ref} className={`fb-seg${small ? ' is-small' : ''}`} role="radiogroup" aria-label={label} onKeyDown={onKey}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={i === stop ? 0 : -1}
          title={o.title}
          aria-disabled={o.disabled || undefined}
          className={o.value === value ? 'is-on' : ''}
          onClick={() => !o.disabled && onChange(o.value)}
        >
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

/**
 * What an empty field means, or what to type, said under the field (authoring #22). A field never
 * carries a placeholder: grey text inside it reads as a value that is not there. The hint is tied
 * to the field with aria-describedby.
 */
function Hinted({ hint, children }: { hint: string | undefined; children: (describedBy: string | undefined) => ReactNode }) {
  const id = useId();
  if (!hint) return <>{children(undefined)}</>;
  return (
    <span className="fb-hinted">
      {children(id)}
      <span id={id} className="fb-hint">
        {hint}
      </span>
    </span>
  );
}

/** Text input bound to the doc on every keystroke (the store folds the keystrokes into one undo). */
export function TextInput({ value, onChange, hint, mono, ariaLabel }: { value: string; onChange: (v: string) => void; hint?: string; mono?: boolean; ariaLabel?: string }) {
  return <Hinted hint={hint}>{(d) => <input className={`fb-input${mono ? ' is-mono' : ''}`} value={value} aria-label={ariaLabel} aria-describedby={d} onChange={(e) => onChange(e.target.value)} />}</Hinted>;
}

/** Text input that commits on blur or Enter (names and ids: cleaned up before they land). */
export function CommitInput({ value, onCommit, mono, ariaLabel }: { value: string; onCommit: (v: string) => void; mono?: boolean; ariaLabel?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className={`fb-input${mono ? ' is-mono' : ''}`}
      value={v}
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

export function TextArea({ value, onChange, rows = 4, placeholder, mono, ariaLabel }: { value: string; onChange: (v: string) => void; rows?: number; placeholder?: string; mono?: boolean; ariaLabel?: string }) {
  return <textarea className={`fb-input fb-area${mono ? ' is-mono' : ''}`} rows={rows} value={value} placeholder={placeholder} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />;
}

export function Stepper({ value, min, max, onChange, ariaLabel, hint, disabled }: { value: number | undefined; min: number; max: number; onChange: (v: number | undefined) => void; ariaLabel: string; hint?: string; disabled?: boolean }) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <Hinted hint={hint}>
      {(d) => (
    <div className="fb-stepper" aria-label={ariaLabel}>
      <button type="button" aria-label="Fewer" onClick={() => onChange(clamp((value ?? min + 1) - 1))} disabled={!!disabled || (value !== undefined && value <= min)}>
        <Icon name="minus" size={14} />
      </button>
      <input
        inputMode="numeric"
        disabled={disabled}
        value={value ?? ''}
        aria-label={ariaLabel}
        aria-describedby={d}
        onChange={(e) => {
          const t = e.target.value.trim();
          if (!t) return onChange(undefined);
          const n = Number.parseInt(t, 10);
          if (Number.isFinite(n)) onChange(clamp(n));
        }}
      />
      <button type="button" aria-label="More" onClick={() => onChange(clamp((value ?? min - 1) + 1))} disabled={!!disabled || (value !== undefined && value >= max)}>
        <Icon name="add" size={14} />
      </button>
    </div>
      )}
    </Hinted>
  );
}

/** A list of short typed strings (tools, decisions, approvers, args) as removable tokens. */
export function TagInput({
  values,
  onChange,
  hint,
  suggestions,
  clean,
  mono,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  hint?: string;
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
    <Hinted hint={hint}>
      {(d) => (
    <div className="fb-tags">
      {values.map((v) => (
        <span key={v} className={`fb-token${mono ? '' : ' is-sans'}`}>
          {v}
          <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
            <Icon name="close" size={14} />
          </button>
        </span>
      ))}
      <input
        className="x-add"
        value={draft}
        list={suggestions ? id : undefined}
        placeholder="Add…"
        aria-describedby={d}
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
      )}
    </Hinted>
  );
}

export function Fold({ title, children, open, meta }: { title: ReactNode; children: ReactNode; open?: boolean; meta?: ReactNode }) {
  return (
    <details className="fb-fold" open={open}>
      <summary>
        <span className="x-caret" aria-hidden>
          <Icon name="caret" size={14} />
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

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
  /** @deprecated Tabs are words (Linear, Primer): leave icons out. */
  icon?: IconName;
  type?: TypeIconKind;
  /** @deprecated Tabs are words (Linear, Primer): leave icons out. A legacy glyph value is drawn as its SVG. */
  glyph?: ReactNode;
  glyphColor?: string;
  count?: number;
  title?: string;
}

/**
 * Tabs: where am I. Words and an optional count, no icons (Linear, Primer). Real ARIA tabs: one
 * tab stop, ←/→ (and Home/End) move and select. Pair with <TabPanel> using the same `id`.
 * Segmented stays a value picker. `icon`, `type` and `glyph` on an item are ignored.
 */
export function Tabs<T extends string>({ value, items, onChange, label, id, className }: { value: T; items: Array<TabItem<T>>; onChange: (v: T) => void; label: string; id: string; /** @deprecated One Tabs size. */ small?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((t) => t.value === value);
    const to = rovingTarget(e.key, i, items.length, () => true, false);
    if (to === undefined) return;
    e.preventDefault();
    onChange(items[to]!.value);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-tab="${items[to]!.value}"]`)?.focus());
  };
  return (
    <div ref={ref} className={['fb-tabs', className ?? ''].filter(Boolean).join(' ')} role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((t) => {
        const on = t.value === value;
        return (
          <button key={t.value} type="button" role="tab" id={`${id}-tab-${t.value}`} data-tab={t.value} aria-selected={on} aria-controls={`${id}-panel`} tabIndex={on ? 0 : -1} title={t.title} onClick={() => onChange(t.value)}>
            {t.label}
            {t.count !== undefined ? <span className="x-n">{t.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** The panel a Tabs row controls. */
export function TabPanel<T extends string>({ id, value, children, className }: { id: string; value: T; children: ReactNode; className?: string }) {
  return (
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${value}`} className={className}>
      {children}
    </div>
  );
}

/**
 * The one empty state (design-system F6, Polaris): an icon on a soft disc, one sentence that says
 * what is missing, and at most one action. `inline` sits inside a section; the default is a block
 * in the page. Pass `icon` (nav) or `type` (entity/block, in its hue); `glyph` strings still work.
 */
export function EmptyState({ icon, type, glyph, glyphColor, children, action, inline, ok, className }: { icon?: IconName; type?: TypeIconKind; glyph?: ReactNode; glyphColor?: string; children: ReactNode; action?: ReactNode; inline?: boolean; ok?: boolean; className?: string }) {
  const size = inline ? 16 : 20;
  return (
    <div className={['fb-estate', inline ? 'is-inline' : '', ok ? 'is-ok' : '', className ?? ''].filter(Boolean).join(' ')}>
      <span className="x-g" style={glyphColor ? { color: glyphColor } : undefined} aria-hidden>
        {ok ? <Icon name="check" size={size} /> : type ? <TypeIcon kind={type} size={size} /> : icon ? <Icon name={icon} size={size} /> : glyph !== undefined ? <GlyphIcon glyph={glyph} size={size} plain /> : <Icon name="empty" size={size} />}
      </span>
      <p className="x-t">{children}</p>
      {action ?? null}
    </div>
  );
}

/** A short plain-language note where something is missing (the small form of EmptyState). */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="fb-empty">{children}</div>;
}
