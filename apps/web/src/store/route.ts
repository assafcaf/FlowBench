/**
 * Hash routes. One place parses and formats them so links and the store agree.
 *
 * Every page about a project is addressed under that project (IA review F1, round 2):
 * `#/p/<project>` is its home, `#/p/<project>/workflow/…`, `/library/…`, `/versions/…`, `/settings`,
 * `/compile`, `/dress`. `#/projects` and `#/settings` (Assistant settings) are not in a project.
 * The project a link is written for is the open one (`setProjectScope`); the old unscoped routes
 * (`#/workflow/x`, `#/project`, …) still parse and mean the open project, and the app rewrites
 * them to the scoped form.
 */
import type { Slug } from '@flowbench/schema';
import { COLLECTION, isEntityKind, type EntityKind } from '../ui/types';

export type Route =
  /** The project's home: who it is, its workflows, its Library at a glance, versions, compile and dress. */
  | { screen: 'home' }
  /** `via`: the parent workflows from the root down, when the user came through one of several
   *  parents (a workflow used by two parents has two paths). Optional; the first path otherwise. */
  | { screen: 'workflow'; workflow?: Slug; via?: Slug[] }
  | { screen: 'library'; tab: EntityKind }
  | { screen: 'entity'; kind: EntityKind; name: Slug; edit: boolean }
  /** Mount point for T09 (apps/web/src/preview). */
  | { screen: 'compile' }
  /** Dress (install the harness on a repo) and Download .zip: apps/web/src/export. `…/dress`
   *  (sidebar word = title = route); `#/export` still opens it. */
  | { screen: 'export' }
  /** Assistant settings: which coding agent and model the Assistant panel runs. Not in a project. */
  | { screen: 'settings' }
  /** The open project's settings: harness, targets, model map, params (`…/settings`). */
  | { screen: 'project' }
  /** The project's saved versions (`…/versions`). */
  | { screen: 'versions' }
  /** One version: what changed from the one before it, or from `vs` (`…/versions/3`, `…/versions/3/vs/1`). */
  | { screen: 'version'; n: number; vs?: number }
  /** Every project: open, create, delete. Not in a project. */
  | { screen: 'projects' }
  /** A hash nothing answers: says so instead of showing another page under the wrong URL. */
  | { screen: 'notfound'; path: string };

/** Routes that are about the open project (the header shows its versions, lock and loop). */
export const inProject = (r: Route): boolean => r.screen !== 'projects' && r.screen !== 'settings' && r.screen !== 'notfound';

/* ───────── project scope ───────── */

let scopeOf: () => string = () => '';
/** Which project links are written for (the open one). Unset (tests, tools): the unscoped form. */
export function setProjectScope(get: () => string): void {
  scopeOf = get;
}
export const projectScope = (): string => scopeOf();

const TAB_OF: Record<string, EntityKind> = Object.fromEntries(Object.entries(COLLECTION).map(([k, v]) => [v, k as EntityKind]));
const num = (s: string | undefined): number | undefined => (s && /^v?\d+$/.test(s) ? Number(s.replace(/^v/, '')) : undefined);

/** The route of the parts after `#/p/<project>/` (or of an old unscoped hash). */
function parseParts(parts: string[], scoped: boolean): Route {
  const [head, a, b, c, d] = parts;
  switch (head) {
    case undefined:
      return { screen: 'home' };
    case 'library': {
      if (a && b && isEntityKind(a)) return { screen: 'entity', kind: a, name: b, edit: c === 'edit' };
      return { screen: 'library', tab: (a && TAB_OF[a]) || 'agent' };
    }
    case 'compile':
      return { screen: 'compile' };
    case 'export':
    case 'dress':
      return { screen: 'export' };
    // Inside a project, settings are the project's; outside, the Assistant's (machine level).
    case 'settings':
      return scoped ? { screen: 'project' } : { screen: 'settings' };
    // The old Project page was the project's settings.
    case 'project':
      return { screen: 'project' };
    case 'home':
      return { screen: 'home' };
    case 'projects':
      return { screen: 'projects' };
    case 'versions': {
      const n = num(a);
      if (a === undefined) return { screen: 'versions' };
      if (n === undefined) return { screen: 'notfound', path: parts.join('/') };
      const vs = b === 'vs' ? num(c) : undefined;
      return vs !== undefined && d === undefined ? { screen: 'version', n, vs } : { screen: 'version', n };
    }
    case 'workflow': {
      const ids = parts.slice(1);
      if (!ids.length) return { screen: 'workflow' };
      const workflow = ids[ids.length - 1]!;
      return ids.length > 1 ? { screen: 'workflow', workflow, via: ids.slice(0, -1) } : { screen: 'workflow', workflow };
    }
    default:
      return { screen: 'notfound', path: parts.join('/') };
  }
}

/** The project the hash names (null: an unscoped hash, which means the open project) and its route. */
export function parseLocation(hash: string): { project: string | null; route: Route } {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'p' && parts[1]) return { project: parts[1], route: parseParts(parts.slice(2), true) };
  if (parts[0] === 'p') return { project: null, route: { screen: 'projects' } };
  return { project: null, route: parseParts(parts, false) };
}

export const parseRoute = (hash: string): Route => parseLocation(hash).route;

const enc = (xs: string[]) => xs.map(encodeURIComponent).join('/');

/** The path inside the project ('' for its home). */
function inner(r: Route): string {
  switch (r.screen) {
    case 'home':
      return '';
    case 'workflow':
      return r.workflow ? `workflow/${enc([...(r.via ?? []), r.workflow])}` : 'workflow';
    case 'library':
      return `library/${COLLECTION[r.tab]}`;
    case 'entity':
      return `library/${r.kind}/${encodeURIComponent(r.name)}${r.edit ? '/edit' : ''}`;
    case 'compile':
      return 'compile';
    case 'export':
      return 'dress';
    case 'project':
      return 'settings';
    case 'versions':
      return 'versions';
    case 'version':
      return `versions/${r.n}${r.vs !== undefined ? `/vs/${r.vs}` : ''}`;
    default:
      return '';
  }
}

/** The hash of a route, in `project` (default: the open project). */
export function href(r: Route, project: string = scopeOf()): string {
  switch (r.screen) {
    case 'settings':
      return '#/settings';
    case 'projects':
      return '#/projects';
    case 'notfound':
      return `#/${enc(r.path.split('/'))}`;
  }
  const path = inner(r);
  if (project) return `#/p/${encodeURIComponent(project)}${path ? `/${path}` : ''}`;
  // Unscoped (no open project known): the old forms.
  if (r.screen === 'home') return '#/home';
  if (r.screen === 'project') return '#/project';
  return `#/${path}`;
}

export const entityHref = (kind: EntityKind, name: Slug, edit = false): string => href({ screen: 'entity', kind, name, edit });
export const workflowHref = (id: Slug, via?: Slug[]): string => href({ screen: 'workflow', workflow: id, ...(via?.length ? { via } : {}) });
export const versionHref = (n: number, vs?: number): string => href({ screen: 'version', n, ...(vs !== undefined ? { vs } : {}) });
