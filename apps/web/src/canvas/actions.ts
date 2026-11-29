/** Canvas actions shared by the palette, the outline, keyboard and the Validate drawer. */
import type { Slug, StepKind } from '@flowbench/schema';
import { currentWorkflow, editor } from '../store/editor';
import { addStep, removeConnection, removeStep, stepOf, wfOf, type NewStepOpts } from '../store/ops';
import { workflowHref } from '../store/route';
import { STEP } from '../ui/types';
import { positionsOf } from './derive';
import { CARD_W } from './layout';

/** Where a new block goes: right of the selected block, else right of the rightmost one. */
export function placeFor(wfId: Slug): { x: number; y: number } {
  const st = editor().getState();
  const wf = wfOf(st.doc, wfId);
  if (!wf || !wf.steps.length) return { x: 0, y: 0 };
  const pos = positionsOf(wf);
  const sel = st.ui.selection?.kind === 'step' ? pos[st.ui.selection.id] : undefined;
  const all = Object.values(pos);
  let p = sel ? { x: sel.x + CARD_W + 80, y: sel.y } : { x: Math.max(...all.map((q) => q.x)) + CARD_W + 80, y: Math.min(...all.map((q) => q.y)) };
  while (all.some((q) => Math.abs(q.x - p.x) < CARD_W && Math.abs(q.y - p.y) < 90)) p = { x: p.x, y: p.y + 120 };
  return p;
}

function create(kind: StepKind, opts: NewStepOpts = {}): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const position = placeFor(wfId);
  let id = '';
  st.edit((d) => {
    id = addStep(d, wfId, kind, { ...opts, position });
  });
  st.goToStep(wfId, id);
}

/** Adds a block of `kind`. Blocks that run something pick it first (never an empty id). */
export function addBlock(kind: StepKind): void {
  const st = editor().getState();
  switch (kind) {
    case 'agent':
      return st.pick({ kind: 'agent', title: 'Which agent runs this step?', allowNew: true, onPick: (agent) => create('agent', { agent }) });
    case 'script':
    case 'check':
      return st.pick({ kind: 'script', title: kind === 'check' ? 'Which script decides pass or fail?' : 'Which script runs?', allowNew: true, onPick: (script) => create(kind, { script }) });
    case 'workflow':
      return st.pick({ kind: 'workflow', title: 'Which workflow does this block run?', allowNew: true, onPick: (workflow) => create('workflow', { workflow }) });
    default:
      return create(kind);
  }
}

/** Deletes the selection, with an Undo toast. */
export function deleteSelection(): void {
  const st = editor().getState();
  const sel = st.ui.selection;
  if (!sel) return;
  const wfId = currentWorkflow(st);
  if (sel.kind === 'step') {
    const s = stepOf(st.doc, wfId, sel.id);
    st.edit((d) => removeStep(d, wfId, sel.id));
    st.select(null);
    st.toast(`Deleted ${s ? `${STEP[s.kind].word.toLowerCase()} "${s.name}"` : 'block'}`, true);
  } else {
    st.edit((d) => {
      const wf = wfOf(d, wfId);
      if (wf) removeConnection(wf, sel.id);
    });
    st.select(null);
    st.toast('Deleted the connection', true);
  }
}

/** Opens a nested workflow on the canvas; `via` is the path to its parent (breadcrumb). */
export function enterWorkflow(id: Slug, via?: Slug[]): void {
  location.hash = workflowHref(id, via);
}
