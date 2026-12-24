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
import { TARGET_IDS, type Slug, type TargetId } from '@flowbench/schema';
import { COLLECTION, isEntityKind, type EntityKind } from '../ui/types';

export type Route =
  /** The project's home: who it is, its workflows, its Library at a glance, versions, compile and dress. */
  | { screen: 'home' }
  /** `via`: the parent workflows from the root down, when the user came through one of several
   *  parents (a workflow used by two parents has two paths). Optional; the first path otherwise. */
  | { screen: 'workflow'; workflow?: Slug; via?: Slug[] }
  | { screen: 'library'; tab: EntityKind }
  | { screen: 'entity'; kind: EntityKind; name: Slug; edit: boolean }
  /** Mount point for T09 (apps/web/src/preview). `…/compile/<target>/<file path>` (or
   *  `…/compile/<file path>`) opens one compiled file; the path stays in the URL. */
  | { screen: 'compile'; target?: TargetId; file?: string }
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
  /** ADR-0067: one proposal beside the draft, compared with the version it started from (`…/versions/proposal/<name>`). */
  | { screen: 'proposal'; name: string }
  /** Every project: open, create, delete. Not in a project. `create` (`#/projects/new`): the
   *  new-project name field has the focus (the switcher's New project). */
  | { screen: 'projects'; create?: true }
  /** The project's runs (`…/runs`) and one run (`…/runs/<rid>`), design-2 §2. The old unscoped
   *  `#/runs` means the open project's; `#/runs/<rid>` opens the run's own project (routes.tsx). */
  | { screen: 'runs' }
  /** `item`: one of its needs-you requests (`…/runs/<rid>/item/<id>`), scrolled to and focused. */
  | { screen: 'run'; rid: string; item?: string; review?: true }
  /** A hash nothing answers: says so instead of showing another page under the wrong URL. */
  | { screen: 'notfound'; path: string; /** Under `#/p/<project>/`: keeps the project's chrome. */ scoped?: boolean };

/** Routes that are about the open project (the sidebar and the crumb wear the project). */
export const inProject = (r: Route): boolean => r.screen !== 'projects' && r.screen !== 'settings' && (r.screen !== 'notfound' || !!r.scoped);

/** Routes with something to edit: they show the version chip and Edit (round 4: one edit model).
 *  Compile, Dress and the Versions pages are outputs: a quiet version word at most. */
export const isEditable = (r: Route): boolean => ['home', 'workflow', 'library', 'entity', 'project'].includes(r.screen);

/** The block or connection selected on the canvas, as the URL carries it (`…/step/<id>`, `…/wire/<id>`). */
export type RouteSelection = { kind: 'step'; id: string } | { kind: 'connection'; id: string } | null;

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
  const nf = (): Route => (scoped ? { screen: 'notfound', path: parts.join('/'), scoped } : { screen: 'notfound', path: parts.join('/') });
  const [head, a, b, c, d] = parts;
  switch (head) {
    case undefined:
      return { screen: 'home' };
    case 'library': {
      if (a && b && isEntityKind(a)) return { screen: 'entity', kind: a, name: b, edit: c === 'edit' };
      return { screen: 'library', tab: (a && TAB_OF[a]) || 'agent' };
    }
    case 'compile': {
      const rest = parts.slice(1);
      const target = TARGET_IDS.find((t) => t === rest[0]);
      const file = (target ? rest.slice(1) : rest).join('/');
      return { screen: 'compile', ...(target ? { target } : {}), ...(file ? { file } : {}) };
    }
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
      if (a === 'new' && b === undefined) return { screen: 'projects', create: true };
      return a === undefined ? { screen: 'projects' } : nf();
    case 'runs':
      if (a && b === 'item' && c && d === undefined) return { screen: 'run', rid: a, item: c };
      if (a && b === 'review' && c === undefined) return { screen: 'run', rid: a, review: true };
      if (b !== undefined) return nf();
      return a ? { screen: 'run', rid: a } : { screen: 'runs' };
    case 'versions': {
      const n = num(a);
      if (a === undefined) return { screen: 'versions' };
      if (a === 'proposal') return b !== undefined && c === undefined ? { screen: 'proposal', name: b } : nf();
      if (n === undefined) return nf();
      const vs = b === 'vs' ? num(c) : undefined;
      return vs !== undefined && d === undefined ? { screen: 'version', n, vs } : { screen: 'version', n };
    }
    case 'workflow': {
      const ids = workflowIds(parts);
      if (!ids.length) return { screen: 'workflow' };
      const workflow = ids[ids.length - 1]!;
      return ids.length > 1 ? { screen: 'workflow', workflow, via: ids.slice(0, -1) } : { screen: 'workflow', workflow };
    }
    default:
      return nf();
  }
}

/** The workflow path of `workflow/<a>/<b>/step/<id>`: what comes before a `step` or `wire` segment. */
function workflowIds(parts: string[]): string[] {
  const ids = parts.slice(1);
  const at = ids.findIndex((x, i) => (x === 'step' || x === 'wire') && i === ids.length - 2);
  return at >= 0 ? ids.slice(0, at) : ids;
}

/** The selection a hash names (`…/workflow/<path>/step/<id>` or `…/wire/<id>`), else null. */
export function parseSelection(hash: string): RouteSelection {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const rest = parts[0] === 'p' ? parts.slice(2) : parts;
  if (rest[0] !== 'workflow' || rest.length < 3) return null;
  const [k, id] = rest.slice(-2);
  if (!id) return null;
  return k === 'step' ? { kind: 'step', id } : k === 'wire' ? { kind: 'connection', id } : null;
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
      return ['compile', r.target ?? '', ...(r.file ? r.file.split('/') : [])].filter(Boolean).map((x, i) => (i ? encodeURIComponent(x) : x)).join('/');
    case 'export':
      return 'dress';
    case 'project':
      return 'settings';
    case 'versions':
      return 'versions';
    case 'version':
      return `versions/${r.n}${r.vs !== undefined ? `/vs/${r.vs}` : ''}`;
    case 'proposal':
      return `versions/proposal/${encodeURIComponent(r.name)}`;
    case 'runs':
      return 'runs';
    case 'run':
      return `runs/${encodeURIComponent(r.rid)}${r.item ? `/item/${encodeURIComponent(r.item)}` : r.review ? '/review' : ''}`;
    case 'notfound':
      return enc(r.path.split('/'));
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
      return r.create ? '#/projects/new' : '#/projects';
    case 'notfound':
      if (!r.scoped || !project) return `#/${enc(r.path.split('/'))}`;
  }
  const path = inner(r);
  if (project) return `#/p/${encodeURIComponent(project)}${path ? `/${path}` : ''}`;
  // Unscoped (no open project known): the old forms.
  if (r.screen === 'home') return '#/home';
  if (r.screen === 'project') return '#/project';
  return `#/${path}`;
}

export const runsHref = (project?: string): string => href({ screen: 'runs' }, project);
/** A run's review (docs/run-view-spec.md §Review). */
export const reviewHref = (rid: string, project?: string): string => href({ screen: 'run', rid, review: true }, project);
/** One run, in `project` (default: the open one). */
export const runHref = (rid: string, project?: string, item?: string): string => href({ screen: 'run', rid, ...(item ? { item } : {}) }, project);

export const entityHref = (kind: EntityKind, name: Slug, edit = false): string => href({ screen: 'entity', kind, name, edit });
export const workflowHref = (id: Slug, via?: Slug[]): string => href({ screen: 'workflow', workflow: id, ...(via?.length ? { via } : {}) });
export const proposalHref = (name: string): string => href({ screen: 'proposal', name });
export const versionHref = (n: number, vs?: number): string => href({ screen: 'version', n, ...(vs !== undefined ? { vs } : {}) });

/** A block on its workflow's canvas: `…/workflow/<path>/step/<id>` (opens it selected). */
export const stepHref = (wf: Slug, step: Slug, via?: Slug[]): string => `${workflowHref(wf, via)}/step/${encodeURIComponent(step)}`;
/** A connection on its workflow's canvas: `…/workflow/<path>/wire/<id>`. */
export const wireHref = (wf: Slug, wire: Slug, via?: Slug[]): string => `${workflowHref(wf, via)}/wire/${encodeURIComponent(wire)}`;
/** One compiled file: `…/compile/<target>/<path>` (or `…/compile/<path>` for every target). */
export const compileHref = (file?: string, target?: TargetId): string => href({ screen: 'compile', ...(target ? { target } : {}), ...(file ? { file } : {}) });

/** The hash of a route with the canvas selection on it (only a workflow route carries one). */
export function hrefWith(r: Route, sel: RouteSelection, project?: string): string {
  const h = href(r, project);
  if (r.screen !== 'workflow' || !sel) return h;
  return `${h}/${sel.kind === 'step' ? 'step' : 'wire'}/${encodeURIComponent(sel.id)}`;
}

