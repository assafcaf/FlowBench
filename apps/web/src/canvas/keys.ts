/**
 * Canvas keys (canvas F6, a11y F2): one table, also shown in the keys help. The block or wire
 * that has keyboard focus is the one a key acts on; otherwise the selection. Arrow keys on a
 * selected block move it (React Flow), Tab moves between blocks.
 */
import { useEffect } from 'react';
import { currentWorkflow, editor } from '../store/editor';
import { trailTo, wfOf } from '../store/ops';
import { trailFor } from '../shell/wfTree';
import { canEdit, copyStep, deleteConnection, deleteStep, duplicate, enterWorkflow, MOD, paste, quickAfter } from './actions';
import { useCanvasUi, view } from './ui';
import { layoutStore } from '../shell/layout';

export const CANVAS_KEYS: Array<[keys: string, what: string]> = [
  ['Tab', 'Next block'],
  ['Enter', 'Show the block or wire in the inspector; again on a sub-workflow: open it'],
  ['Arrows', 'Move the selected block (Shift: further)'],
  ['N or /', 'Add a block after the selected one'],
  [`${MOD}D`, 'Duplicate the block'],
  [`${MOD}C · ${MOD}V`, 'Copy · paste the block'],
  ['Delete', 'Delete the focused or selected block or wire (Undo in the toast)'],
  ['⇧1', 'Fit the workflow in view'],
  ['Esc', 'Clear the selection; again: up to the parent workflow'],
  ['Right-click', 'Actions on a block, a wire or the canvas'],
];

/** The block (node) or wire (edge) the keyboard is on, if any. */
function focused(): { kind: 'step' | 'connection'; id: string } | undefined {
  const a = document.activeElement as HTMLElement | null;
  const n = a?.closest?.('.react-flow__node');
  if (n?.getAttribute('data-id')) return { kind: 'step', id: n.getAttribute('data-id')! };
  const e = a?.closest?.('.react-flow__edge');
  if (e?.getAttribute('data-id')) return { kind: 'connection', id: e.getAttribute('data-id')! };
  return undefined;
}

/** Keys act on the canvas only when focus is on it (or nowhere in particular). */
function onCanvas(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || !!a.closest('.fb-canvas');
}

export function useCanvasKeys(): void {
  useEffect(() => {
    // Capture: runs before React Flow's own Enter (which selects), so a second Enter on an
    // already selected sub-workflow block opens it.
    const early = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.altKey || e.ctrlKey || e.metaKey) return;
      const f = focused();
      const st = editor().getState();
      if (!f || f.kind !== 'step' || st.ui.selection?.id !== f.id) return;
      const s = wfOf(st.doc, currentWorkflow(st))?.steps.find((x) => x.id === f.id);
      if (s?.kind === 'workflow' && wfOf(st.doc, s.workflow)) {
        e.preventDefault();
        e.stopPropagation();
        const trail = trailFor(st.doc, currentWorkflow(st), st.route.screen === 'workflow' ? st.route.via : undefined, trailTo);
        enterWorkflow(s.workflow, trail);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      // a key an overlay already took (Escape closing a menu) is not the canvas's too
      if (e.defaultPrevented) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"], dialog, [popover], [role="dialog"]')) return;
      const st = editor().getState();
      if (st.ui.picker || useCanvasUi.getState().quick || useCanvasUi.getState().menu) return;
      if (e.key === 'Escape') {
        if (useCanvasUi.getState().peek) return useCanvasUi.getState().setPeek(null);
        if (st.ui.selection) return st.select(null);
        if (layoutStore.getState().details) return layoutStore.getState().setDetails(false);
        if (layoutStore.getState().left) return layoutStore.getState().openLeft(null);
        const trail = trailFor(st.doc, currentWorkflow(st), st.route.screen === 'workflow' ? st.route.via : undefined, trailTo);
        if (trail.length > 1) enterWorkflow(trail[trail.length - 2]!, trail.slice(0, -2));
        return;
      }
      if (!onCanvas()) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const f = focused();
      const sel = f ?? st.ui.selection ?? undefined;
      const selStep = sel?.kind === 'step' ? sel.id : undefined;

      if ((e.key === 'Delete' || e.key === 'Backspace') && !mod) {
        if (!sel) return;
        e.preventDefault();
        if (!canEdit()) return;
        if (sel.kind === 'step') deleteStep(sel.id);
        else deleteConnection(sel.id);
        return;
      }
      if (mod && !e.shiftKey && !e.altKey) {
        if (k === 'd' && selStep) {
          e.preventDefault();
          if (canEdit()) duplicate(selStep);
        } else if (k === 'c' && selStep && !getSelection()?.toString()) {
          e.preventDefault();
          copyStep(selStep);
        } else if (k === 'v') {
          e.preventDefault();
          if (canEdit()) paste(view.pointer);
        }
        return;
      }
      if (mod || e.altKey) return;
      if (e.key === '/' || k === 'n') {
        e.preventDefault();
        if (canEdit()) quickAfter(selStep);
        return;
      }
      if (e.key === '!' || (e.shiftKey && e.code === 'Digit1')) {
        e.preventDefault();
        st.setUi({ fitTick: Date.now() });
        return;
      }
    };
    window.addEventListener('keydown', early, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', early, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}
