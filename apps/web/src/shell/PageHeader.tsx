import { StatusPill } from '../validate/StatusPill';
/**
 * The page header contract (expert review 2026-11-29: IA F1/F5/F6, product F1, design-system F4).
 * Every route gets: a breadcrumb that starts at the project (the unit that is drafted, versioned,
 * compiled and dressed), the page title as the last crumb, and at most ONE primary button, which
 * is the next step of the core loop. Inside a project the header also carries the loop
 * (Design · Check · Compile · Dress, each a link to its screen), the version identity and lock,
 * and the Assistant. Projects and Assistant settings are not in a project: a plain header.
 */
import type { Slug } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { currentWorkflow, useEditor } from '../store/editor';
import { wfOf } from '../store/ops';
import { href, inProject, workflowHref, type Route } from '../store/route';
import { SaveVersion, VersionControls } from '../claude/draft';
import { ClaudeToggle } from '../claude/ClaudePanel';
import { Button } from '../ui/controls';
import { ICON } from '../ui/icons';
import { ENTITY } from '../ui/types';
import { errorsOf, useDiagnostics } from '../validate/diagnostics';
import { layoutStore, useLayout } from './layout';
import { useTrail } from './WorkflowNav';
import { isStarted, monogram } from './wfTree';

type Crumb = { label: ReactNode; href: string; title?: string };

function ProjectCrumb() {
  const name = useEditor((s) => (s.draft ? s.draft.base : s.doc).harness.name);
  return (
    <a className="x-proj" href={href({ screen: 'project' })} title={`Project ${name}: its settings`}>
      <span className="x-g" aria-hidden>
        {ICON.project}
      </span>
      <span className="x-n">{name}</span>
    </a>
  );
}

/** Crumbs between the project and the page title, the title itself, and a kind word after it. */
function useTitle(route: Route): { crumbs: Crumb[]; title: ReactNode; kind?: string } {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const trail = useTrail();
  const nameOf = (id: Slug) => wfOf(doc, id)?.name ?? id;
  switch (route.screen) {
    case 'workflow': {
      const started = isStarted(doc, wfId);
      return {
        crumbs: trail.slice(0, -1).map((id, i) => ({
          label: (
            <>
              <span className={`x-mono${i === 0 && isStarted(doc, id) ? ' is-root' : ''}`} aria-hidden>
                {monogram(nameOf(id))}
              </span>
              {nameOf(id)}
            </>
          ),
          href: workflowHref(id, trail.slice(0, i)),
        })),
        title: (
          <>
            <span className={`x-mono${started ? ' is-root' : ''}`} aria-hidden>
              {monogram(nameOf(wfId))}
            </span>
            {nameOf(wfId)}
          </>
        ),
        kind: started ? 'Workflow' : 'Sub-workflow',
      };
    }
    case 'library':
      return { crumbs: [{ label: 'Library', href: href({ screen: 'library', tab: 'agent' }) }], title: ENTITY[route.tab].plural };
    case 'entity':
      return {
        crumbs: [
          { label: 'Library', href: href({ screen: 'library', tab: 'agent' }) },
          { label: ENTITY[route.kind].plural, href: href({ screen: 'library', tab: route.kind }) },
        ],
        title: (
          <>
            <span className="x-eg" aria-hidden style={{ color: ENTITY[route.kind].hue }}>
              {ENTITY[route.kind].glyph}
            </span>
            {route.name}
          </>
        ),
      };
    case 'compile':
      return { crumbs: [], title: 'Compile' };
    case 'export':
      return { crumbs: [], title: 'Dress', kind: 'install on a repo' };
    case 'project':
      return { crumbs: [], title: 'Project settings' };
    case 'projects':
      return { crumbs: [], title: 'Projects' };
    case 'settings':
      return { crumbs: [], title: 'Assistant settings' };
    case 'notfound':
      return { crumbs: [], title: 'Nothing here' };
  }
}

/** Show or hide the Blocks palette and the Inspector beside the canvas. */
function PanelToggles() {
  const palette = useLayout((s) => s.palette);
  const inspector = useLayout((s) => s.inspector);
  return (
    <div className="fb-undo">
      <button type="button" className={`fb-btn is-quiet is-small${palette ? ' is-on' : ''}`} aria-pressed={palette} onClick={() => layoutStore.getState().toggle('palette')} title={palette ? 'Hide the Blocks panel' : 'Show the Blocks panel'} aria-label="Blocks panel">
        ◧
      </button>
      <button type="button" className={`fb-btn is-quiet is-small${inspector ? ' is-on' : ''}`} aria-pressed={inspector} onClick={() => layoutStore.getState().toggle('inspector')} title={inspector ? 'Hide the Inspector' : 'Show the Inspector'} aria-label="Inspector">
        ◨
      </button>
    </div>
  );
}

/** The one primary: the next step of the loop for this page. While a draft is open that is
 *  Save version, everywhere (Compile and Dress stay one click away in the sidebar). */
function NextStep({ route }: { route: Route }) {
  const drafting = useEditor((s) => !!s.draft);
  const errs = errorsOf(useDiagnostics()).length;
  const go = (r: Route) => () => (location.hash = href(r));
  const s = route.screen;
  if (drafting) return <SaveVersion />;
  if (s === 'workflow' || s === 'project')
    return (
      <Button kind="primary" disabled={errs > 0} onClick={go({ screen: 'compile' })} title={errs ? 'Fix the errors first: Compile stays off while there are errors' : 'See the files this project compiles to'}>
        Compile
      </Button>
    );
  if (s === 'compile')
    return (
      <Button kind="primary" disabled={errs > 0} onClick={go({ screen: 'export' })} title="Next: download the harness, or dress a repo with it (install it on a repo)">
        Download or dress
      </Button>
    );
  return null;
}

export function PageHeader() {
  const route = useEditor((s) => s.route);
  const scoped = inProject(route);
  const { crumbs, title, kind } = useTitle(route);
  const drafting = useEditor((s) => !!s.draft);
  return (
    <header className={`fb-head fb-ph${scoped ? ' is-project' : ' is-plain'}${drafting ? ' is-draft' : ''}`}>
      <nav className="x-crumbs" aria-label="You are here">
        {scoped ? (
          <>
            <ProjectCrumb />
            <span className="x-sep" aria-hidden>
              ›
            </span>
          </>
        ) : null}
        {crumbs.map((c, i) => (
          <span key={i} className="x-c">
            <a href={c.href} title={c.title}>
              {c.label}
            </a>
            <span className="x-sep" aria-hidden>
              ›
            </span>
          </span>
        ))}
        <h1 aria-current="page">
          {title}
        </h1>
        {kind ? <span className="x-kind">{kind}</span> : null}
      </nav>
      {scoped ? <StatusPill /> : null}
      {scoped ? (
        <div className="x-acts">
          <VersionControls />
          <span className="x-div" aria-hidden />
          {route.screen === 'workflow' ? <PanelToggles /> : null}
          <ClaudeToggle />
          <NextStep route={route} />
        </div>
      ) : null}
    </header>
  );
}
