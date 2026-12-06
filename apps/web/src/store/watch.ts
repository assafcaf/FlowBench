/**
 * What the editor store does after a change, installed with the store (installEditor), on every
 * screen and across canvas remounts:
 * - the shown layout is frozen into the draft on the first edit (freezeShown);
 * - an Undo toast acts on the workflow it was raised in: it does not follow you into another,
 *   and it is done once its edit is undone.
 * The canvas tells the store what it shows (publishShown); the store never imports the canvas.
 */
import type { Slug, Workflow } from '@flowbench/schema';
import type { StoreApi } from 'zustand/vanilla';
import { currentWorkflow, type EditorState } from './editor';
import { asShown } from './names';
import { wfOf } from './ops';

type Pos = Record<Slug, { x: number; y: number }>;

/** What the canvas shows right now: its workflow, each block's place, and whether a saved
 *  layout would overlap with the app's cards. Unset until a canvas has drawn. */
const shown: { wf?: Slug; positions: Pos; overlaps: (wf: Workflow, pos: Pos) => boolean } = { positions: {}, overlaps: () => false };

/** Called by the canvas on every render. */
export function publishShown(wf: Slug, positions: Pos, overlaps: (wf: Workflow, pos: Pos) => boolean): void {
  shown.wf = wf;
  shown.positions = positions;
  shown.overlaps = overlaps;
}

/** True when an edit (not an undo, a redo or a load) changed the doc. */
const isEdit = (s: EditorState, prev: EditorState) => !!s.draft && s.draft === prev.draft && s.doc !== prev.doc && s.future.length === 0 && s.doc !== prev.future[0];

/**
 * Freezes what the canvas shows into the draft on the first edit that leaves the layout alone
 * (canvas F1): a tidied-for-display layout would otherwise re-tidy around every add, delete or
 * rewire and move blocks nobody touched. Written in place, in the same undo step as the edit.
 */
function freezeShown(store: StoreApi<EditorState>, s: EditorState, prev: EditorState): void {
  const wfId = shown.wf;
  if (!wfId) return;
  const wf = wfOf(s.doc, wfId);
  const was = wfOf(prev.doc, wfId);
  if (!wf || !was) return;
  const saved = wf.layout?.positions ?? {};
  const old = was.layout?.positions ?? {};
  const same = (a?: { x: number; y: number }, b?: { x: number; y: number }) => a?.x === b?.x && a?.y === b?.y;
  // The edit placed blocks itself (a drag, Tidy up, a block put on a wire): leave it.
  if (wf.steps.some((x) => !same(saved[x.id], old[x.id]) && was.steps.some((y) => y.id === x.id))) return;
  const complete = wf.steps.every((x) => saved[x.id]);
  // measured as drawn: cards are as wide as the names they show (ADR-0052)
  if (complete && !shown.overlaps(wfOf(asShown(s.doc), wfId) ?? wf, saved)) return;
  const positions = { ...saved };
  for (const x of wf.steps) if (shown.positions[x.id]) positions[x.id] = shown.positions[x.id]!;
  const doc = { ...s.doc, workflows: s.doc.workflows.map((w) => (w.id === wfId ? { ...w, layout: { ...(w.layout ?? {}), positions } } : w)) };
  store.setState({ doc });
}

const watched = new WeakSet<StoreApi<EditorState>>();

/** Subscribes the after-change duties above to `store` (once per store). */
export function watchEdits(store: StoreApi<EditorState>): void {
  if (watched.has(store)) return;
  watched.add(store);
  let raisedIn: string | undefined;
  store.subscribe((s, prev) => {
    if (isEdit(s, prev)) freezeShown(store, s, prev);
    // An Undo toast is done once its edit is undone (Ctrl+Z, the header's Undo or the toast's own).
    if (s.ui.toast?.undo && s.ui.toast === prev.ui.toast && s.future.length > prev.future.length) {
      raisedIn = undefined;
      return s.setUi({ toast: null });
    }
    if (s.ui.toast !== prev.ui.toast) raisedIn = s.ui.toast?.undo ? currentWorkflow(s) : undefined;
    else if (raisedIn && s.ui.toast?.undo && currentWorkflow(s) !== raisedIn) {
      raisedIn = undefined;
      s.setUi({ toast: null });
    }
  });
}
