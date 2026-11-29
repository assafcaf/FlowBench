/**
 * @deprecated Use `PageHead` (ui/PageHead.tsx). Not to be confused with the shell's header bar
 * (shell/PageHeader.tsx). This adapter keeps older call sites compiling: `kind` becomes the 20px
 * type icon (no tile), `meta` the one line; `crumbs` and `compact` are ignored (no eyebrow).
 */
import type { ReactNode } from 'react';
import { PageHead } from './PageHead';
import type { EntityKind } from './types';

export interface PageHeaderProps {
  title?: ReactNode;
  kind?: EntityKind | 'workflow';
  /** @deprecated Ignored: the breadcrumb already says where the page sits. */
  crumbs?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** @deprecated Ignored: one page head size. */
  compact?: boolean;
  className?: string;
}

export function PageHeader({ title, kind, meta, actions, className }: PageHeaderProps) {
  return <PageHead title={title} icon={kind ? { entity: kind } : undefined} line={meta} actions={actions} className={className} />;
}
