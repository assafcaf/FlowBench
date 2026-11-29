/**
 * The page head (design-system F4, IA F5): a type tile, a kicker line (breadcrumb slot), the
 * title, a meta line, and the page's own actions (at most one primary). The shell (W1) can wire
 * it into the header; Library pages use it in the page today.
 */
import type { ReactNode } from 'react';
import { TypeTile } from './Chip';
import type { EntityKind } from './types';

export interface PageHeaderProps {
  title: ReactNode;
  /** Type tile before the title (Library entity or workflow). */
  kind?: EntityKind | 'workflow';
  /** Breadcrumb or kind line above the title. */
  crumbs?: ReactNode;
  /** One line under the title: description or counts. */
  meta?: ReactNode;
  /** The page's own actions; one primary at most. */
  actions?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function PageHeader({ title, kind, crumbs, meta, actions, compact, className }: PageHeaderProps) {
  return (
    <header className={['fb-phead', compact ? 'is-compact' : '', className ?? ''].filter(Boolean).join(' ')}>
      {kind ? <TypeTile kind={kind} size={compact ? 32 : 40} /> : null}
      <div className="x-t">
        {crumbs ? <div className="x-crumbs">{crumbs}</div> : null}
        <h1>{title}</h1>
        {meta ? <div className="x-meta">{meta}</div> : null}
      </div>
      {actions ? <div className="x-acts">{actions}</div> : null}
    </header>
  );
}
