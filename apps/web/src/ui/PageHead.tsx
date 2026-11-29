/**
 * The one page head (design-system F2; Polaris Page, HIG large title): an optional 20px type icon
 * (no tile), the title, one optional quiet line, and the page's actions (at most one primary).
 * No eyebrow: the breadcrumb already names where the page sits.
 */
import type { ReactNode } from 'react';
import { TypeIcon, type TypeIconKind } from './Icon';

export interface PageHeadProps {
  /** Leave it out when the shell header already names the page: the head then carries only the line and actions. */
  title?: ReactNode;
  /** The type icon before the title (an entity or a workflow page). */
  icon?: TypeIconKind;
  /** One line under the title: a description or quiet meta (see ui/Meta). */
  line?: ReactNode;
  /** The page's own actions; one primary at most. */
  actions?: ReactNode;
  className?: string;
}

export function PageHead({ title, icon, line, actions, className }: PageHeadProps) {
  return (
    <header className={['fb-phead', title ? '' : 'is-untitled', className ?? ''].filter(Boolean).join(' ')}>
      <div className="x-t">
        {title ? (
          <h1>
            {icon ? <TypeIcon kind={icon} size={20} className="x-icon" /> : null}
            {title}
          </h1>
        ) : null}
        {line ? <div className="x-meta">{line}</div> : null}
      </div>
      {actions ? <div className="x-acts">{actions}</div> : null}
    </header>
  );
}
