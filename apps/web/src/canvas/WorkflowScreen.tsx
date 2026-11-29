/**
 * The workflow screen, canvas first (round 2): the canvas owns the screen; everything else
 * floats over it and never reflows it (Figma, n8n 2.0 focus panel).
 * - A slim left rail of icon tabs (Add blocks, Outline) opens one floating panel; Esc closes it.
 * - The inspector slides in on the right only while a block or a wire is selected, or while the
 *   workflow's details are asked for from the floating workflow card.
 */
import { useEffect, useRef } from 'react';
import { Inspector } from '../inspector/Inspector';
import { layoutStore, useLayout, type LeftPanel as LeftKind } from '../shell/layout';
import { useEditor } from '../store/editor';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons';
import { CanvasScreen } from './Canvas';
import { Outline } from './Outline';
import { Palette } from './Palette';
import './workflow-screen.css';

const TABS: Array<{ id: LeftKind; icon: IconName; label: string; key: string }> = [
  { id: 'blocks', icon: 'add', label: 'Add blocks', key: 'B' },
  { id: 'outline', icon: 'outline', label: 'Outline', key: 'O' },
];

function LeftDock() {
  const left = useLayout((s) => s.left);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!left) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !panel.current?.contains(document.activeElement)) return;
      if ((e.target as HTMLElement).closest('input, textarea, .fb-otree .x-rename')) return;
      e.stopPropagation();
      layoutStore.getState().openLeft(null);
      document.querySelector<HTMLElement>(`.fb-lrail [data-tab="${left}"]`)?.focus();
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [left]);
  // Focus moves into a panel opened from the rail.
  useEffect(() => {
    if (left) requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], .x-item:not(:disabled)')?.focus());
  }, [left]);
  return (
    <>
      {left ? (
        <aside className="fb-left fb-lpanel" aria-label={left === 'blocks' ? 'Add blocks' : 'Outline'} ref={panel}>
          <header>
            <h2>{left === 'blocks' ? 'Add a block' : 'Outline'}</h2>
            <button type="button" className="x-close" aria-label="Close the panel" title="Close (Esc)" onClick={() => layoutStore.getState().openLeft(null)}>
              <Icon name="close" size={16} />
            </button>
          </header>
          {left === 'blocks' ? <Palette /> : <Outline />}
        </aside>
      ) : null}
      <div className="fb-lrail" role="toolbar" aria-label="Blocks and outline" aria-orientation="vertical">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            data-tab={t.id}
            className={left === t.id ? 'is-on' : undefined}
            aria-pressed={left === t.id}
            aria-label={t.label}
            title={t.label}
            onClick={() => layoutStore.getState().openLeft(left === t.id ? null : t.id)}
          >
            <Icon name={t.icon} size={18} />
          </button>
        ))}
      </div>
    </>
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
