/** Hash routes. One place parses and formats them so links and the store agree. */
import type { Slug } from '@flowbench/schema';
import { COLLECTION, isEntityKind, type EntityKind } from '../ui/types';

export type Route =
  /** `via`: the parent workflows from the root down, when the user came through one of several
   *  parents (a workflow used by two parents has two paths). Optional; the first path otherwise. */
  | { screen: 'workflow'; workflow?: Slug; via?: Slug[] }
  | { screen: 'library'; tab: EntityKind }
  | { screen: 'entity'; kind: EntityKind; name: Slug; edit: boolean }
  /** Mount point for T09 (apps/web/src/preview). */
  | { screen: 'compile' }
  /** Mount point for T09 (apps/web/src/export). */
  | { screen: 'export' }
  /** Settings · Agent: which AI agent and model the agent panel runs. */
  | { screen: 'settings' }
  /** The open project: its workflows and Library. */
  | { screen: 'project' }
  /** Every project: open, create, delete. */
  | { screen: 'projects' };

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
    case 'settings':
      return { screen: 'settings' };
    case 'project':
      return { screen: 'project' };
    case 'projects':
      return { screen: 'projects' };
    case 'workflow': {
      const ids = parts.slice(1);
      if (!ids.length) return { screen: 'workflow' };
      const workflow = ids[ids.length - 1]!;
      return ids.length > 1 ? { screen: 'workflow', workflow, via: ids.slice(0, -1) } : { screen: 'workflow', workflow };
    }
    default:
      return { screen: 'workflow' };
  }
}

export function href(r: Route): string {
  switch (r.screen) {
    case 'workflow':
      return r.workflow ? `#/workflow/${[...(r.via ?? []), r.workflow].map(encodeURIComponent).join('/')}` : '#/workflow';
    case 'library':
      return `#/library/${COLLECTION[r.tab]}`;
    case 'entity':
      return `#/library/${r.kind}/${encodeURIComponent(r.name)}${r.edit ? '/edit' : ''}`;
    case 'compile':
      return '#/compile';
    case 'export':
      return '#/export';
    case 'settings':
      return '#/settings';
    case 'project':
      return '#/project';
    case 'projects':
      return '#/projects';
  }
}

export const entityHref = (kind: EntityKind, name: Slug, edit = false): string => href({ screen: 'entity', kind, name, edit });
export const workflowHref = (id: Slug, via?: Slug[]): string => href({ screen: 'workflow', workflow: id, ...(via?.length ? { via } : {}) });
