/** Screens per route (hash). Every project page lives under `#/p/<project>/…` (store/route.ts);
 *  the project home is the landing page. This file also keeps the URL and the open project in
 *  step: a link to another project opens it, switching projects rewrites the URL, and an old
 *  unscoped hash is rewritten to its scoped form. */
import { useProjectName } from './store/projects';
import { useEffect } from 'react';
import { WorkflowScreen } from './canvas/WorkflowScreen';
import { DressExport } from './export';
import { EntityPage } from './library/EntityPage';
import { LibraryList } from './library/LibraryList';
import { CompilePreview } from './preview';
import { AppShell } from './shell/AppShell';
import type { MountProps } from './shell/mounts';
import { currentWorkflow, editor, useEditor } from './store/editor';
import { hasErrors } from '@flowbench/core';
import { useAllDiagnostics } from './validate/diagnostics';
import { AgentSettings } from './settings/AgentSettings';
import { ProjectPage, ProjectsPage } from './project/ProjectPage';
import { href, parseLocation, setProjectScope } from './store/route';
import { unknownWorkflow } from './shell/wfTree';
import { locationOf, selectFromHash, syncSelectionUrl } from './canvas/route';
import { openProjectAt, projects } from './store/projects';
import { HomePage } from './home/HomePage';
import { VersionPage, VersionsPage } from './versions/VersionsPage';
import { RunsPage } from './runs/RunsPage';
import { RunPage } from './runs/RunPage';
import { runsStore } from './runs/store';
import { getRun } from './runs/api';

// Links are written for the open project.
setProjectScope(() => projects.getState().current);

/** The hash names a project: open it (when it is another one) and go where the hash says. Then
 *  write the canonical hash in place (an old unscoped hash becomes `#/p/<project>/…`). */
function followLocation() {
  // This listener runs first (registered at load), so location.hash is still what was asked for.
  // Kept: navigating below rewrites location.hash to the route alone (no selection in it).
  const asked = location.hash;
  const { project, route } = parseLocation(asked);
  const st = editor().getState();
  // An old unscoped `#/runs/<rid>` opens in the run's own project (its summary says which).
  if (!project && route.screen === 'run') void openRunProject(route.rid);
  if (project && project !== projects.getState().current) {
    if (!projects.getState().items.some((p) => p.id === project)) st.toast(`No project "${project}" here: showing ${projects.getState().current}.`);
    else void openProjectAt(project, route);
  } else if (href(route) !== href(st.route)) st.navigate(route);
  // A block or connection in the hash (`…/step/<id>`, `…/wire/<id>`) opens selected.
  selectFromHash(editor(), asked);
  const h = locationOf(editor().getState());
  if (location.hash !== h) history.replaceState(null, '', h);
}

/** Moves an unscoped run link into the run's project, once its summary is known. */
async function openRunProject(rid: string) {
  const known = runsStore().getState().runs.find((r) => r.rid === rid);
  let p = known?.project;
  if (!known) {
    try {
      p = (await getRun(rid)).run.project;
    } catch {
      return; // the run page says what is wrong
    }
  }
  const r = projects.getState();
  if (!p || p === r.current || !r.items.some((x) => x.id === p)) return;
  const at = editor().getState().route;
  if (at.screen === 'run' && at.rid === rid) void openProjectAt(p, at);
}

// Registered when this module loads, so it runs before main.tsx's own hashchange listener (which
// would otherwise first rewrite a link to another project into the open one).
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', followLocation);
  // Switching the project in the switcher changes the URL.
  projects.subscribe((r, p) => {
    if (r.current === p.current) return;
    // After the switch has also moved the route (openProject), so this adds no history entry of its own.
    queueMicrotask(() => {
      const h = href(editor().getState().route);
      if (location.hash !== h) location.hash = h;
    });
  });
}

/** On first load: the hash picks the project, and an old unscoped hash becomes the scoped one. */
function useProjectUrls() {
  useEffect(() => {
    followLocation();
    // Selecting on the canvas writes the selection into the URL (replaceState: no history spam).
    return syncSelectionUrl(editor());
  }, []);
}

/** A hash nothing answers: the header says "Nothing here"; the page offers the way home. Inside
 *  a project it keeps the project's chrome. */
function NotFound() {
  const name = useProjectName();
  const scoped = useEditor((s) => s.route.screen !== 'notfound' || !!s.route.scoped);
  return (
    <div className="fb-mount fb-notfound">
      <a className="fb-link" href={scoped ? href({ screen: 'home' }) : href({ screen: 'projects' })}>
        {scoped ? `Go to ${name}` : 'Go to your projects'}
      </a>
    </div>
  );
}

function useMountProps(): MountProps {
  const doc = useEditor((s) => s.doc);
  const workflow = useEditor(currentWorkflow);
  const selection = useEditor((s) => s.ui.selection);
  const diagnostics = useAllDiagnostics();
  return { doc, diagnostics, hasErrors: hasErrors(diagnostics), workflow, selection, goToStep: (w, s) => editor().getState().goToStep(w, s) };
}

function CompileRoute() {
  // A link to another compiled file (`…/compile/<target>/<path>`) opens it: the preview reads the
  // file it was linked to when it mounts.
  const file = useEditor((s) => (s.route.screen === 'compile' ? `${s.route.target ?? ''}/${s.route.file ?? ''}` : ''));
  return <CompilePreview key={file} {...useMountProps()} />;
}
function ExportRoute() {
  return <DressExport {...useMountProps()} />;
}

export function Routes() {
  const route = useEditor((s) => s.route);
  const unknownWf = useEditor(unknownWorkflow);
  useProjectUrls();
  let screen;
  switch (route.screen) {
    case 'home':
      screen = <HomePage />;
      break;
    case 'versions':
      screen = <VersionsPage />;
      break;
    case 'version':
      screen = <VersionPage n={route.n} vs={route.vs} />;
      break;
    case 'workflow':
      // A workflow the project does not have is not found (not the root under the wrong URL).
      screen = unknownWf ? <NotFound /> : <WorkflowScreen />;
      break;
    case 'library':
      screen = <LibraryList tab={route.tab} />;
      break;
    case 'entity':
      screen = <EntityPage kind={route.kind} name={route.name} edit={route.edit} />;
      break;
    case 'compile':
      screen = <CompileRoute />;
      break;
    case 'export':
      screen = <ExportRoute />;
      break;
    case 'settings':
      screen = <AgentSettings />;
      break;
    case 'project':
      screen = <ProjectPage />;
      break;
    case 'projects':
      screen = <ProjectsPage {...(route.create ? { create: true } : {})} />;
      break;
    case 'runs':
      screen = <RunsPage />;
      break;
    case 'run':
      screen = <RunPage rid={route.rid} {...(route.item ? { item: route.item } : {})} {...(route.review ? { review: true } : {})} />;
      break;
    case 'notfound':
      screen = <NotFound />;
      break;
  }
  return <AppShell>{screen}</AppShell>;
}
