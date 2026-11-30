/**
 * Quiet values (design-system F3; Primer CounterLabel): a version, a hash, a count are plain text,
 * never boxed, drawn one way everywhere. `Meta` joins them into one secondary line with " · ".
 */
import { Children, Fragment, type ReactNode } from 'react';

/** "v3", or "Draft" while drafting on top of a version. */
export function Version({ n, draft }: { n: number; draft?: boolean }) {
  return <span className="fb-meta-v">{draft ? 'Draft' : `v${n}`}</span>;
}

/** A content hash: mono, --fg-2, the first 8 characters (the full one in the tooltip). */
export function Hash({ value }: { value: string }) {
  const short = value.replace(/^#/, '').slice(0, 8);
  return (
    <code className="fb-meta-hash" title={value}>
      {short}
    </code>
  );
}

/** A count: tabular numerals in --fg-3, with an optional noun ("3 blocks"). */
export function Count({ n, one, many }: { n: number; one?: string; many?: string }) {
  const noun = one ? ` ${n === 1 ? one : (many ?? `${one}s`)}` : '';
  return (
    <span className="fb-meta-n">
      {n}
      {noun}
    </span>
  );
}

/** One quiet line of values separated by " · " (empty children are skipped). */
export function Meta({ children, className }: { children: ReactNode; className?: string }) {
  const items = Children.toArray(children).filter((c) => c !== '');
  return (
    <p className={['fb-meta', className ?? ''].filter(Boolean).join(' ')}>
      {items.map((c, i) => (
        <Fragment key={i}>
          {i ? <span aria-hidden> · </span> : null}
          {c}
        </Fragment>
      ))}
    </p>
  );
}
