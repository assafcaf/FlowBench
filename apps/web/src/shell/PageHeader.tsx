/**
 * The page header: the one owner of project state (round 3). Breadcrumb (from the project; the
 * last crumb is the page's title and its only h1) · status, only when there are problems and not
 * on the canvas, which shows its own · the version chip (`v1 ▾` / `Draft · n changes ▾`) and Edit,
 * or Undo / Redo while drafting, on pages with something to edit (a quiet version word elsewhere)
 * · the Assistant · at most one primary. Each fact is said once. Projects and Assistant settings
 * are not in a project: a plain header. A page that is not there keeps the project's crumb only.
 */
import { useProjectName } from '../store/projects';
import { StatusPill } from '../validate/StatusPill';
import type { Slug } from '@flowbench/schema';
import type { ReactNode } from 'react';
import { currentWorkflow, editor, useEditor } from '../store/editor';
import { layoutStore } from './layout';
import { wfOf } from '../store/ops';
import { href, inProject, isEditable, workflowHref, type Route } from '../store/route';
import { SaveVersion, VersionControls } from '../claude/draft';
import { ClaudeToggle } from '../claude/ClaudePanel';
import { Button } from '../ui/controls';
import { Icon, TypeIcon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { ENTITY } from '../ui/types';
import { blockersOf, useAllDiagnostics } from '../validate/diagnostics';
import { useTrail } from './WorkflowNav';
import { isStarted, unknownWorkflow } from './wfTree';
import { useRunTitle } from '../runs/store';
import { RunButton } from '../runs/RunDialog';
import { WorkflowMenu } from './WorkflowMenu';

type Crumb = { label: ReactNode; href: string; title?: string };

/** A top-level page's title: its sidebar icon + its name, the same on every page. */
const titled = (icon: IconName, text: string): ReactNode => (
  <>
    <Icon name={icon} className="x-eg" />
    {text}
  </>
);
const libCrumb = (): Crumb => ({ label: titled('library', 'Library'), href: href({ screen: 'library', tab: 'agent' }) });
// Versions sit under Project settings (the sidebar highlights it there too).
const setCrumb = (): Crumb => ({ label: titled('settings', 'Project settings'), href: href({ screen: 'project' }) });

function ProjectCrumb() {
  const name = useProjectName();
  return (
    <a className="x-proj" href={href({ screen: 'home' })}>
      <Icon name="project" className="x-g" />
      <span className="x-n">{name}</span>
    </a>
  );
}

function RunTitle({ rid }: { rid: string }) {
  return <>{useRunTitle(rid)}</>;
}

/** Crumbs between the project and the page title, and the title itself. */
function useTitle(route: Route): { crumbs: Crumb[]; title: ReactNode } {
  const doc = useEditor((s) => s.doc);
  const wfId = useEditor(currentWorkflow);
  const trail = useTrail();
  const nameOf = (id: Slug) => wfOf(doc, id)?.name ?? id;
  const missing = useEditor(unknownWorkflow);
  if (missing) return { crumbs: [], title: 'Nothing here' };
  switch (route.screen) {
    case 'workflow': {
      const started = isStarted(doc, wfId);
      return {
        crumbs: trail.slice(0, -1).map((id, i) => ({
          label: (
            <>
              <TypeIcon kind={i === 0 && isStarted(doc, id) ? { entity: 'workflow' } : { step: 'workflow' }} className="x-g" />
              {nameOf(id)}
            </>
          ),
          href: workflowHref(id, trail.slice(0, i)),
        })),
        // The title opens the workflow's own details (its name and description) beside the canvas.
        title: (
          <button
            type="button"
            className="x-tbtn"
            title="Name and description"
            onClick={() => {
              editor().getState().select(null);
              layoutStore.getState().setDetails(!layoutStore.getState().details);
            }}
          >
            <TypeIcon kind={started ? { entity: 'workflow' } : { step: 'workflow' }} className="x-eg" />
            {nameOf(wfId)}
          </button>
        ),
      };
    }
    case 'library':
      return { crumbs: [libCrumb()], title: ENTITY[route.tab].plural };
    case 'entity':
      return {
        crumbs: [
          libCrumb(),
          { label: ENTITY[route.kind].plural, href: href({ screen: 'library', tab: route.kind }) },
        ],
        title: (
          <>
            <TypeIcon kind={{ entity: route.kind }} className="x-eg" />
            {route.name}
          </>
        ),
      };
    case 'compile':
      return { crumbs: [], title: titled('compile', 'Compile') };
    case 'export':
      return { crumbs: [], title: titled('dress', 'Dress') };
    case 'home':
      return { crumbs: [], title: 'Home' };
    case 'project':
      return { crumbs: [], title: titled('settings', 'Project settings') };
    case 'versions':
      return { crumbs: [setCrumb()], title: 'Versions' };
    case 'version':
      return {
        crumbs: [setCrumb(), { label: 'Versions', href: href({ screen: 'versions' }) }],
        title: route.vs !== undefined ? `v${route.n} vs v${route.vs}` : `v${route.n}`,
      };
    case 'proposal':
      return { crumbs: [setCrumb(), { label: 'Versions', href: href({ screen: 'versions' }) }], title: `Proposal ${route.name}` };
    case 'projects':
      return { crumbs: [], title: titled('project', 'Projects') };
    case 'settings':
      return { crumbs: [], title: titled('assistant', 'Settings') };
    case 'runs':
      return { crumbs: [], title: titled('runs', 'Runs') };
    case 'run':
      return { crumbs: [{ label: titled('runs', 'Runs'), href: href({ screen: 'runs' }) }], title: <RunTitle rid={route.rid} /> };
    case 'notfound':
      return { crumbs: [], title: 'Nothing here' };
  }
}

/** The one primary. While a draft is open: Save version, everywhere (on a workflow, Run sits
 *  beside it as a plain button: it runs the saved version). Otherwise Run on a workflow and
 *  Compile on the project home; elsewhere nothing. */
function NextStep({ route }: { route: Route }) {
  const drafting = useEditor((s) => !!s.draft);
  const errs = blockersOf(useAllDiagnostics()).length;
  // Save version where the draft is edited; an output page (Compile, Dress, Versions) keeps its own.
  if (drafting)
    return isEditable(route) ? (
      <>
        {route.screen === 'workflow' ? <RunButton primary={false} /> : null}
        <SaveVersion />
      </>
    ) : null;
  if (route.screen === 'workflow') return <RunButton primary />;
  if (route.screen !== 'home') return null;
  return (
    <Button kind="primary" disabled={errs > 0} onClick={() => (location.hash = href({ screen: 'compile' }))} title={errs ? 'Fix the errors first' : undefined}>
      Compile
    </Button>
  );
}

export function PageHeader() {
  const route = useEditor((s) => s.route);
  const scoped = inProject(route);
  const { crumbs, title } = useTitle(route);
  const drafting = useEditor((s) => !!s.draft);
  const missing = useEditor(unknownWorkflow) || route.screen === 'notfound';
  const runsPage = route.screen === 'runs' || route.screen === 'run';
  return (
    <header className={`fb-head fb-ph${scoped ? ' is-project' : ' is-plain'}${drafting ? ' is-draft' : ''}`}>
      <nav className="x-crumbs" aria-label="You are here">
        {scoped ? (
          <>
            <ProjectCrumb />
            <span className="x-sep" aria-hidden>
              /
            </span>
          </>
        ) : null}
        {crumbs.map((c, i) => (
          <span key={i} className="x-c">
            <a href={c.href} title={c.title}>
              {c.label}
            </a>
            <span className="x-sep" aria-hidden>
              /
            </span>
          </span>
        ))}
        <h1 aria-current="page">{title}</h1>
      </nav>
      {scoped && !missing ? (
        <div className="x-acts">
          {/* the canvas shows status on its own route */}
          {route.screen === 'workflow' || runsPage ? null : <StatusPill />}
          {/* a run carries its own version; the project's editing state is not its fact */}
          {runsPage ? null : <VersionControls />}
          {route.screen === 'workflow' ? <WorkflowMenu /> : null}
          {/* the Assistant edits the workflow: it lives on the canvas only */}
          {route.screen === 'workflow' ? <ClaudeToggle /> : null}
          <NextStep route={route} />
        </div>
      ) : null}
    </header>
  );
}
