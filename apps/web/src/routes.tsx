/** Screens per route (hash). Every project page lives under `#/p/<project>/…` (store/route.ts);
 *  the project home is the landing page. This file also keeps the URL and the open project in
 *  step: a link to another project opens it, switching projects rewrites the URL, and an old
 *  unscoped hash is rewritten to its scoped form. */
import { useEffect } from 'react';
import { CanvasScreen } from './canvas/Canvas';
import { LeftPanel } from './canvas/Palette';
import { DressExport } from './export';
import { Inspector } from './inspector/Inspector';
import { EntityPage } from './library/EntityPage';
import { LibraryList } from './library/LibraryList';
import { CompilePreview } from './preview';
import { AppShell } from './shell/AppShell';
import type { MountProps } from './shell/mounts';
import { currentWorkflow, editor, useEditor } from './store/editor';
import { hasErrors } from '@flowbench/core';
import { useDiagnostics } from './validate/diagnostics';
import { useLayout } from './shell/layout';
import { AgentSettings } from './settings/AgentSettings';
import { ProjectPage, ProjectsPage } from './project/ProjectPage';
import { href, parseLocation, setProjectScope } from './store/route';
import { openProject, projects } from './store/projects';
import { HomePage } from './home/HomePage';
import { VersionPage, VersionsPage } from './versions/VersionsPage';

// Links are written for the open project.
setProjectScope(() => projects.getState().current);

/** The hash names a project: open it (when it is another one) and go where the hash says. Then
 *  write the canonical hash in place (an old unscoped hash becomes `#/p/<project>/…`). */
function followLocation() {
  // This listener runs first (registered at load), so location.hash is still what was asked for.
  const { project, route } = parseLocation(location.hash);
  const st = editor().getState();
  if (project && project !== projects.getState().current) {
    if (!projects.getState().items.some((p) => p.id === project)) st.toast(`No project "${project}" here: showing ${projects.getState().current}.`);
    else openProject(project, route);
  } else if (href(route) !== href(st.route)) st.navigate(route);
  const h = href(editor().getState().route);
  if (location.hash !== h) history.replaceState(null, '', h);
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
  useEffect(() => followLocation(), []);
}

/** A hash nothing answers: say so, with the way back, instead of another page under it. */
function NotFound({ path }: { path: string }) {
  const root = useEditor((s) => s.doc.root);
  return (
    <div className="fb-mount fb-notfound">
      <p>
        No page at <code>#/{path}</code>.
      </p>
      <p>
        <a className="fb-link" href={href({ screen: 'home' })}>
          Go to the project's home
        </a>{' '}
        ·{' '}
        <a className="fb-link" href={href({ screen: 'workflow', workflow: root })}>
          Open its workflow
        </a>
      </p>
    </div>
  );
}

function WorkflowScreen() {
  const palette = useLayout((s) => s.palette);
  const inspector = useLayout((s) => s.inspector);
  return (
    <div className={`fb-editor${palette ? '' : ' no-left'}${inspector ? '' : ' no-right'}`}>
      {palette ? <LeftPanel /> : null}
      <CanvasScreen />
      {inspector ? <Inspector /> : null}
    </div>
  );
}

function useMountProps(): MountProps {
  const doc = useEditor((s) => s.doc);
  const workflow = useEditor(currentWorkflow);
  const selection = useEditor((s) => s.ui.selection);
  const diagnostics = useDiagnostics();
  return { doc, diagnostics, hasErrors: hasErrors(diagnostics), workflow, selection, goToStep: (w, s) => editor().getState().goToStep(w, s) };
}

function CompileRoute() {
  return <CompilePreview {...useMountProps()} />;
}
function ExportRoute() {
  return <DressExport {...useMountProps()} />;
}

export function Routes() {
  const route = useEditor((s) => s.route);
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
      screen = <WorkflowScreen />;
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
      screen = <ProjectsPage />;
      break;
    case 'notfound':
      screen = <NotFound path={route.path} />;
      break;
  }
  return <AppShell>{screen}</AppShell>;
}
