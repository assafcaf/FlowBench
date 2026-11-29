/** Canvas actions shared by the palette, the quick-add, the context menu, keys and the Validate
 *  drawer. Every write goes through one `edit()` (one undo step). */
import { workflowPorts } from '@flowbench/core';
import type { Connection, Slug, StepKind } from '@flowbench/schema';
import { currentWorkflow, editor, LOCKED } from '../store/editor';
import {
  addConnectedStep,
  canGive,
  canTake,
  connectionArtifact,
  copySteps,
  keepPositions,
  makeRoom,
  pasteSteps,
  removeConnection,
  removeStep,
  setConnectionKind,
  spliceStep,
  stepOf,
  wfOf,
  type NewStepOpts,
  type WireEnd,
} from '../store/ops';
import { workflowHref } from '../store/route';
import { editThen } from '../ui/editGate';
import { STEP, WIRE } from '../ui/types';
import { probeKind } from './connect';
import { CARD_W, COL_GAP, estimateSize } from './layout';
import { clipboard, useCanvasUi, view, type QuickReq } from './ui';

/** True when the project is open for editing; otherwise says so (keys and drags only: buttons
 *  use editThen and open the draft themselves). */
export function canEdit(): boolean {
  const st = editor().getState();
  if (st.draft) return true;
  st.toast(LOCKED);
  return false;
}

const shown = () => view.positions;
const sizeOf = (id: Slug) => view.sizes.get(id) ?? { width: CARD_W, height: 120 };

/** A free place for a card near `p`: moves down until nothing it would cover is there. */
function freeSpot(p: { x: number; y: number }, h = 120): { x: number; y: number } {
  const all = Object.entries(shown());
  let q = { x: Math.round(p.x), y: Math.round(p.y) };
  for (let i = 0; i < 40 && all.some(([id, o]) => Math.abs(o.x - q.x) < CARD_W + 24 && o.y < q.y + h + 16 && o.y + sizeOf(id).height + 16 > q.y); i++) q = { x: q.x, y: q.y + 40 };
  return q;
}

/** Where a new block goes: right of the selected block, else at the centre of what you see. */
export function placeFor(wfId: Slug): { x: number; y: number } {
  const st = editor().getState();
  const wf = wfOf(st.doc, wfId);
  if (!wf || !wf.steps.length) return { x: 0, y: 0 };
  const sel = st.ui.selection?.kind === 'step' ? shown()[st.ui.selection.id] : undefined;
  if (sel) return freeSpot({ x: sel.x + CARD_W + COL_GAP, y: sel.y });
  const c = view.centre();
  return freeSpot({ x: c.x - CARD_W / 2, y: c.y - 60 });
}

/** The first output of a block that nothing reads yet (where "add after" connects). */
export function freeOutput(wfId: Slug, stepId: Slug): WireEnd | undefined {
  const st = editor().getState();
  const wf = wfOf(st.doc, wfId);
  const s = wf?.steps.find((x) => x.id === stepId);
  if (!wf || !s || !canGive(s.kind)) return undefined;
  const outs = workflowPorts(wf, st.doc.library).get(stepId)?.outputs ?? [];
  const free = outs.find((p) => !wf.connections.some((c) => c.from.step === stepId && c.from.port === p.name));
  return free ? { step: stepId, port: free.name, ...(free.artifact ? { artifact: free.artifact } : {}) } : undefined;
}

/** Selects a new block and pans to it when it is out of view (the inspector does not jump open
 *  on its own; it shows the block because it is selected). */
function land(wfId: Slug, id: Slug): void {
  editor().getState().goToStep(wfId, id);
}

/** Adds a block as the quick-add asked: on a wire, after an output, before an input, or at a
 *  place. The new block arrives connected and typed. */
export function placeBlock(kind: StepKind, opts: NewStepOpts, req: Omit<QuickReq, 'screen'>): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  let id = '';
  let loopTo: Slug | undefined;
  // A Gate named after what it decides on ("Approve spec"), not a bare "Approve".
  const conn = req.splice ? wfOf(st.doc, wfId)?.connections.find((x) => x.id === req.splice) : undefined;
  const wfNow = wfOf(st.doc, wfId);
  const art = req.from?.artifact ?? req.to?.artifact ?? (conn && wfNow ? connectionArtifact(st.doc, wfNow, conn) : undefined);
  if (kind === 'gate' && art && !opts.name) opts = { ...opts, name: `Approve ${art.replace(/-/g, ' ')}` };
  st.edit((d) => {
    const wf = wfOf(d, wfId);
    if (!wf) return;
    keepPositions(wf, shown());
    if (req.splice) {
      const c = wf.connections.find((x) => x.id === req.splice);
      const at = c && shown()[c.to.step];
      if (at) makeRoom(wf, at, estimateSize({ id: '', kind, name: '' } as never, 1).height, CARD_W + COL_GAP);
      const r = spliceStep(d, wfId, req.splice, kind, { ...opts, ...(at ? { position: at } : { position: req.at }) });
      if (r) ({ id, loopTo } = r);
      return;
    }
    ({ id } = addConnectedStep(d, wfId, kind, {
      ...opts,
      position: req.at,
      ...(req.from && canTake(kind) ? { from: req.from } : {}),
      ...(req.to && canGive(kind) ? { to: req.to } : {}),
    }));
  });
  if (!id) return;
  land(wfId, id);
  const s = stepOf(editor().getState().doc, wfId, id);
  const back = loopTo && stepOf(editor().getState().doc, wfId, loopTo);
  if (back && s) st.toast(`Added ${STEP[kind].word} "${s.name}". ${kind === 'gate' ? 'Reject' : 'Fail'} goes back to "${back.name}", at most 3 tries.`, true);
}

/** Picks what a block runs (never an empty id), then calls `go` with it. */
export function pickFor(kind: StepKind, go: (opts: NewStepOpts) => void): void {
  const st = editor().getState();
  switch (kind) {
    case 'agent':
      return st.pick({ kind: 'agent', title: 'Which agent runs this step?', allowNew: true, onPick: (agent) => go({ agent }) });
    case 'script':
    case 'check':
      return st.pick({ kind: 'script', title: kind === 'check' ? 'Which script decides pass or fail?' : 'Which script runs?', allowNew: true, onPick: (script) => go({ script }) });
    case 'workflow':
      return st.pick({ kind: 'workflow', title: 'Which sub-workflow does this block run?', allowNew: true, onPick: (workflow) => go({ workflow }) });
    default:
      return go({});
  }
}

/** Palette: adds a block next to the selected one (wired to its free output when it can take
 *  it), else at the centre of the view. Opens the draft when the project is locked. */
export function addBlock(kind: StepKind): void {
  editThen(() =>
    pickFor(kind, (opts) => {
      const st = editor().getState();
      const wfId = currentWorkflow(st);
      const sel = st.ui.selection?.kind === 'step' ? st.ui.selection.id : undefined;
      const from = sel && canTake(kind) ? freeOutput(wfId, sel) : undefined;
      placeBlock(kind, opts, { at: placeFor(wfId), ...(from ? { from } : {}) });
    }),
  );
}

/** Opens the quick-add after a block's free output (keys `/` and N, menu "Add after"). */
export function quickAfter(stepId: Slug | undefined): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const from = stepId ? freeOutput(wfId, stepId) : undefined;
  const at = stepId && shown()[stepId] ? freeSpot({ x: shown()[stepId]!.x + CARD_W + COL_GAP, y: shown()[stepId]!.y }) : placeFor(wfId);
  const sp = view.toScreen({ x: at.x, y: at.y + 20 });
  useCanvasUi.getState().openQuick({ screen: sp, at, ...(from ? { from } : {}) });
}

/** Opens the quick-add to put a block on a wire. */
export function quickOnWire(connId: Slug, screen?: { x: number; y: number }): void {
  const st = editor().getState();
  const wf = wfOf(st.doc, currentWorkflow(st));
  const c = wf?.connections.find((x) => x.id === connId);
  if (!c || c.kind === 'loop') return;
  const at = shown()[c.to.step] ?? view.centre();
  useCanvasUi.getState().openQuick({ screen: screen ?? view.toScreen(at), at, splice: connId });
}

/** Changes a wire's kind on the canvas; refused (with the reason) when core would refuse it. */
export function setWireKind(connId: Slug, kind: Exclude<Connection['kind'], 'loop'>): void {
  editThen(() => {
    const st = editor().getState();
    const wfId = currentWorkflow(st);
    const c = wfOf(st.doc, wfId)?.connections.find((x) => x.id === connId);
    if (!c || c.kind === kind) return;
    const p = probeKind(st.doc, wfId, c, kind);
    if (!p.ok) return st.toast(p.reason);
    st.edit((d) => {
      const x = wfOf(d, wfId)?.connections.find((y) => y.id === connId);
      if (x) setConnectionKind(x, kind);
    });
    st.toast(`Now a ${WIRE[kind].word.toLowerCase()}: ${WIRE[kind].hint.toLowerCase()}.`, true);
  });
}

/** Deletes one block, with an Undo toast. */
export function deleteStep(id: Slug): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const s = stepOf(st.doc, wfId, id);
  if (!s) return;
  st.edit((d) => removeStep(d, wfId, id));
  if (st.ui.selection?.id === id) st.select(null);
  st.toast(`Deleted ${STEP[s.kind].word.toLowerCase()} "${s.name}"`, true);
}

/** Deletes one connection, with an Undo toast. */
export function deleteConnection(id: Slug): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  st.edit((d) => {
    const wf = wfOf(d, wfId);
    if (wf) removeConnection(wf, id);
  });
  if (st.ui.selection?.id === id) st.select(null);
  st.toast('Deleted the connection', true);
}

/** Deletes the selection, with an Undo toast. */
export function deleteSelection(): void {
  const sel = editor().getState().ui.selection;
  if (!sel) return;
  if (sel.kind === 'step') deleteStep(sel.id);
  else deleteConnection(sel.id);
}

/** Copy: the block into the canvas clipboard. */
export function copyStep(id: Slug): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const wf = wfOf(st.doc, wfId);
  const s = wf?.steps.find((x) => x.id === id);
  if (!wf || !s) return;
  clipboard.clip = copySteps(wf, [id], shown());
  clipboard.from = wfId;
  clipboard.pastes = 0;
  st.toast(`Copied "${s.name}". Paste with ${MOD}V.`);
}

/** Paste: the clipboard at the pointer (or next to the selection), selected. */
export function paste(at?: { x: number; y: number }): void {
  const clip = clipboard.clip;
  const st = editor().getState();
  if (!clip) return st.toast('Nothing copied yet: select a block and press ' + MOD + 'C.');
  const wfId = currentWorkflow(st);
  clipboard.pastes++;
  const first = Object.values(clip.positions)[0];
  const spot = at ?? (first && clipboard.from === wfId ? freeSpot({ x: first.x + 24 * clipboard.pastes, y: first.y + 40 * clipboard.pastes }) : placeFor(wfId));
  let r: { ids: Slug[]; skipped: string[] } = { ids: [], skipped: [] };
  st.edit((d) => {
    const wf = wfOf(d, wfId);
    if (wf) keepPositions(wf, shown());
    r = pasteSteps(d, wfId, clip, spot);
  });
  if (r.ids[0]) land(wfId, r.ids[0]);
  if (r.skipped.length) st.toast(`Left out ${r.skipped.map((n) => `"${n}"`).join(', ')}: a workflow starts at one Trigger and cannot run itself.`);
}

/** Duplicate: a copy of the block just below it, selected. */
export function duplicate(id: Slug): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const wf = wfOf(st.doc, wfId);
  const s = wf?.steps.find((x) => x.id === id);
  const p = shown()[id];
  if (!wf || !s || !p) return;
  if (s.kind === 'trigger') return st.toast('A workflow starts at one Trigger, so it cannot be duplicated.');
  const clip = copySteps(wf, [id], shown());
  let r: { ids: Slug[]; skipped: string[] } = { ids: [], skipped: [] };
  st.edit((d) => {
    const w = wfOf(d, wfId);
    if (w) keepPositions(w, shown());
    r = pasteSteps(d, wfId, clip, freeSpot({ x: p.x, y: p.y + sizeOf(id).height + 32 }, sizeOf(id).height));
  });
  if (r.ids[0]) land(wfId, r.ids[0]);
}

export const MOD = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl+';

/** Opens a nested workflow on the canvas; `via` is the path to its parent (breadcrumb). */
export function enterWorkflow(id: Slug, via?: Slug[]): void {
  location.hash = workflowHref(id, via);
}
