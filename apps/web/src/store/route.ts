/** Hash routes. One place parses and formats them so links and the store agree. */
import type { Slug } from '@flowbench/schema';
import { COLLECTION, isEntityKind, type EntityKind } from '../ui/types';

export type Route =
  | { screen: 'workflow'; workflow?: Slug }
  | { screen: 'library'; tab: EntityKind }
  | { screen: 'entity'; kind: EntityKind; name: Slug; edit: boolean }
  /** Mount point for T09 (apps/web/src/preview). */
  | { screen: 'compile' }
  /** Mount point for T09 (apps/web/src/export). */
  | { screen: 'export' };

const TAB_OF: Record<string, EntityKind> = Object.fromEntries(Object.entries(COLLECTION).map(([k, v]) => [v, k as EntityKind]));

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [head, a, b, c] = parts;
  switch (head) {
    case 'library': {
      if (a && b && isEntityKind(a)) return { screen: 'entity', kind: a, name: b, edit: c === 'edit' };
      return { screen: 'library', tab: (a && TAB_OF[a]) || 'agent' };
    }
    case 'compile':
      return { screen: 'compile' };
    case 'export':
      return { screen: 'export' };
    case 'workflow':
      return a ? { screen: 'workflow', workflow: a } : { screen: 'workflow' };
    default:
      return { screen: 'workflow' };
  }
}

export function href(r: Route): string {
  switch (r.screen) {
    case 'workflow':
      return r.workflow ? `#/workflow/${encodeURIComponent(r.workflow)}` : '#/workflow';
    case 'library':
      return `#/library/${COLLECTION[r.tab]}`;
    case 'entity':
      return `#/library/${r.kind}/${encodeURIComponent(r.name)}${r.edit ? '/edit' : ''}`;
    case 'compile':
      return '#/compile';
    case 'export':
      return '#/export';
  }
}

export const entityHref = (kind: EntityKind, name: Slug, edit = false): string => href({ screen: 'entity', kind, name, edit });
export const workflowHref = (id: Slug): string => href({ screen: 'workflow', workflow: id });
