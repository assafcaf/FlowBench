/**
 * The workflow screen, canvas first: the canvas owns the screen; everything else floats over it
 * and never reflows it (Figma, n8n 2.0 focus panel).
 * - The canvas's one tool rail (top left) adds a block (the shared quick-add) or opens the
 *   keyboard Outline as a floating panel; Esc closes it.
 * - The inspector slides in on the right only while a block or a wire is selected, or while the
 *   workflow's details are asked for (the breadcrumb).
 */
import { useEffect, useRef } from 'react';
import { Inspector } from '../inspector/Inspector';
import { layoutStore, useLayout } from '../shell/layout';
import { editor, useEditor } from '../store/editor';
import { Icon } from '../ui/Icon';
import { editThen } from '../ui/editGate';
import { quickAfter } from './actions';
import { CanvasScreen } from './Canvas';
import { Outline } from './Outline';
import './workflow-screen.css';

function LeftDock() {
  const left = useLayout((s) => s.left);
  const panel = useRef<HTMLDivElement>(null);
  // "Add blocks" (older callers) is the quick-add now: one list for every way of adding.
  useEffect(() => {
    if (left !== 'blocks') return;
    layoutStore.getState().openLeft(null);
    const sel = editor().getState().ui.selection;
    editThen(() => quickAfter(sel?.kind === 'step' ? sel.id : undefined));
  }, [left]);
  useEffect(() => {
    if (left !== 'outline') return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !panel.current?.contains(document.activeElement)) return;
      if ((e.target as HTMLElement).closest('input, textarea, .fb-otree .x-rename')) return;
      e.stopPropagation();
      layoutStore.getState().openLeft(null);
      document.querySelector<HTMLElement>('.fb-lrail [data-tab="outline"]')?.focus();
    };
    window.addEventListener('keydown', esc, true);
    // Focus moves into the panel.
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus());
    return () => window.removeEventListener('keydown', esc, true);
  }, [left]);
  if (left !== 'outline') return null;
  return (
    <aside className="fb-left fb-lpanel" aria-label="Outline" ref={panel}>
      <header>
        <h2>Outline</h2>
        <button type="button" className="x-close" aria-label="Close the panel" title="Close (Esc)" onClick={() => layoutStore.getState().openLeft(null)}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <Outline />
    </aside>
  );
}

function InspectorDock() {
  const sel = useEditor((s) => s.ui.selection);
  const details = useLayout((s) => s.details);
  // Selecting a block or wire replaces the workflow's details; clearing it closes the panel.
  useEffect(() => {
    if (sel && layoutStore.getState().details) layoutStore.getState().setDetails(false);
  }, [sel]);
  if (!sel && !details) return null;
  return (
    <div className="fb-idock">
      <Inspector />
    </div>
  );
}

export function WorkflowScreen() {
  // Leaving the workflow screen closes the floating panels.
  useEffect(
    () => () => {
      layoutStore.getState().openLeft(null);
      layoutStore.getState().setDetails(false);
    },
    [],
  );
  const wfId = useEditor((s) => (s.route.screen === 'workflow' ? s.route.workflow : ''));
  useEffect(() => layoutStore.getState().setDetails(false), [wfId]);
  return (
    <div className="fb-editor fb-wfx">
      <CanvasScreen />
      <LeftDock />
      <InspectorDock />
    </div>
  );
}
