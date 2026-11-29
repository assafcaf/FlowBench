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
  /** Dress (install the harness on a repo) and Download .zip: apps/web/src/export. `#/dress`
   *  (sidebar word = title = route); `#/export` still opens it. */
  | { screen: 'export' }
  /** Assistant settings: which coding agent and model the Assistant panel runs. Not in a project. */
  | { screen: 'settings' }
  /** The open project: its settings. */
  | { screen: 'project' }
  /** Every project: open, create, delete. Not in a project. */
  | { screen: 'projects' }
  /** A hash nothing answers: says so instead of showing another page under the wrong URL. */
  | { screen: 'notfound'; path: string };

/** Routes that are about the open project (the header shows its versions, lock and loop). */
export const inProject = (r: Route): boolean => r.screen !== 'projects' && r.screen !== 'settings' && r.screen !== 'notfound';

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
    case 'dress':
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
    case undefined:
      return { screen: 'workflow' };
    default:
      return { screen: 'notfound', path: parts.join('/') };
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
      return '#/dress';
    case 'settings':
      return '#/settings';
    case 'project':
      return '#/project';
    case 'projects':
      return '#/projects';
    case 'notfound':
      return `#/${r.path.split('/').map(encodeURIComponent).join('/')}`;
  }
}

export const entityHref = (kind: EntityKind, name: Slug, edit = false): string => href({ screen: 'entity', kind, name, edit });
export const workflowHref = (id: Slug, via?: Slug[]): string => href({ screen: 'workflow', workflow: id, ...(via?.length ? { via } : {}) });
