/** Screens per route (hash). T09 mounts its two screens at #/compile and #/export. */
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
  let screen;
  switch (route.screen) {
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
  }
  return <AppShell>{screen}</AppShell>;
}
