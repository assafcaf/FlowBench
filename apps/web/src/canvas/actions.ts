/** Canvas actions shared by the palette, the quick-add, the context menu, keys and the Validate
 *  drawer. Every write goes through one `edit()` (one undo step). */
import { nameNow, nameOf as stepNameOf } from '../store/names';
import { workflowPorts } from '@flowbench/core';
import type { Connection, Slug, StepKind, WorkflowFile } from '@flowbench/schema';
import { currentWorkflow, editor, LOCKED } from '../store/editor';
import {
  addConnection,
  addConnectedStep,
  addStep,
  inputFor,
  nestedPorts,
  outputFor,
  canGive,
  canTake,
  connectionArtifact,
  copySteps,
  keepPositions,
  pasteSteps,
  setPosition,
  removeConnection,
  removeStepJoining,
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
import { endWire, isNoPort } from './derive';
import { CARD_W, COL_GAP, estimateSize, gapFor, pullLeft, pushRight, upstreamOf, widen } from './layout';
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
const sizeOf = (id: Slug) => view.sizes.get(id) ?? { width: CARD_W, height: 60 };

/** A free place for a card near `p`: moves down until nothing it would cover is there. */
function freeSpot(p: { x: number; y: number }, h = 60): { x: number; y: number } {
  const all = Object.entries(shown());
  let q = { x: Math.round(p.x), y: Math.round(p.y) };
  for (let i = 0; i < 40 && all.some(([id, o]) => Math.abs(o.x - q.x) < CARD_W + 24 && o.y < q.y + h + 16 && o.y + sizeOf(id).height + 16 > q.y); i++) q = { x: q.x, y: q.y + 24 };
  return q;
}

/** The block a new one goes after when nothing is selected: the one that feeds End (else the
 *  right-most block that is not an End), so it lands next to the flow, never mid-view. */
export function lastBlock(wfId: Slug): Slug | undefined {
  const wf = wfOf(editor().getState().doc, wfId);
  if (!wf) return undefined;
  const end = wf.steps.find((s) => s.kind === 'end');
  const feed = end && wf.connections.find((c) => c.to.step === end.id && c.kind !== 'loop' && shown()[c.from.step]);
  if (feed) return feed.from.step;
  const rest = wf.steps.filter((s) => s.kind !== 'end' && shown()[s.id]);
  return rest.sort((a, b) => shown()[b.id]!.x - shown()[a.id]!.x)[0]?.id;
}

/** Where a new block goes: right of the selected block, else right of the last block. */
export function placeFor(wfId: Slug): { x: number; y: number } {
  const st = editor().getState();
  const wf = wfOf(st.doc, wfId);
  if (!wf || !wf.steps.length) return { x: 0, y: 0 };
  const id = st.ui.selection?.kind === 'step' ? st.ui.selection.id : lastBlock(wfId);
  const at = id ? shown()[id] : undefined;
  if (at) return freeSpot({ x: at.x + sizeOf(id!).width + COL_GAP, y: at.y });
  const c = view.centre();
  return freeSpot({ x: c.x - CARD_W / 2, y: c.y - 30 });
}

/** The first output of a block that nothing reads yet (where "add after" connects). */
export function freeOutput(wfId: Slug, stepId: Slug): WireEnd | undefined {
  const st = editor().getState();
  const wf = wfOf(st.doc, wfId);
  const s = wf?.steps.find((x) => x.id === stepId);
  if (!wf || !s || !canGive(s.kind)) return undefined;
  const outs = workflowPorts(wf, st.doc).get(stepId)?.outputs ?? [];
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
export function placeBlock(kind: StepKind, opts: NewStepOpts, req: Omit<QuickReq, 'screen'>, make?: (d: WorkflowFile) => NewStepOpts): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  let id = '';
  let loopTo: Slug | undefined;
  // A Gate named after what it decides on ("Approve spec"), not a bare "Approve".
  const conn = req.splice ? wfOf(st.doc, wfId)?.connections.find((x) => x.id === req.splice) : undefined;
  const wfNow = wfOf(st.doc, wfId);
  const art = req.from?.artifact ?? req.to?.artifact ?? (conn && wfNow ? connectionArtifact(st.doc, wfNow, conn) : undefined);
  if (kind === 'gate' && art && !opts.name) opts = { ...opts, name: `Approve ${art.replace(/-/g, ' ')}` };
  let refused = '';
  st.edit((d) => {
    const wf = wfOf(d, wfId);
    if (!wf) return;
    // What the block runs, made in this same edit (a new Library entity or sub-workflow).
    if (make) opts = { ...opts, ...make(d) };
    keepPositions(wf, shown());
    if (req.splice) {
      const c = wf.connections.find((x) => x.id === req.splice);
      if (!c) return;
      const at = shown()[c.to.step];
      refused = kind === 'workflow' ? cannotCarry(d, c, opts.workflow) : '';
      if (refused) return;
      const r = kind === 'gate' || kind === 'check' ? spliceStep(d, wfId, c.id, kind, opts) : spliceOwn(d, wfId, c, kind, opts);
      if (!r) return;
      ({ id, loopTo } = r);
      // The new block goes where the wire's receiver was; the receiver and what comes after it move
      // right by the new card and the room its wire out needs. Nothing before it moves (#18).
      const s = wf.steps.find((x) => x.id === id);
      const from = shown()[c.from.step];
      if (at && s && from && at.x > from.x) {
        const sz = estimateSize({ ...s, name: nameNow(d, wfId, id) });
        const size = (x: Slug) => (x === id ? sz : sizeOf(x));
        const out = wf.connections.find((x) => x.from.step === id && x.to.step === c.to.step && x.kind !== 'loop');
        setPosition(wf, id, { x: at.x, y: at.y + Math.round((sizeOf(c.to.step).height - sz.height) / 2) });
        const pos = wf.layout?.positions ?? {};
        pushRight(wf, pos, size, c.to.step, sz.width + gapFor(out?.kind ?? 'handoff'), new Set([...upstreamOf(wf, c.from.step), c.from.step, id]));
        // Each wire of the new block gets the room its kind needs (a dispatch shows its mark and "+").
        for (const x of wf.connections) if (x.from.step === id || x.to.step === id) widen(wf, pos, size, x);
      } else setPosition(wf, id, req.at);
      return;
    }
    ({ id } = addConnectedStep(d, wfId, kind, {
      ...opts,
      position: req.at,
      ...(req.from && canTake(kind) ? { from: req.from } : {}),
      ...(req.to && canGive(kind) ? { to: req.to } : {}),
    }));
  });
  if (refused) return st.toast(refused);
  if (!id) return;
  land(wfId, id);
  const s = stepOf(editor().getState().doc, wfId, id);
  const back = loopTo && stepOf(editor().getState().doc, wfId, loopTo);
  if (back && s)
    st.toast(
      `Added "${stepNameOf(editor().getState().doc, wfId, s.id)}". ${kind === 'gate' ? 'Reject' : 'Fail'} goes back to "${stepNameOf(editor().getState().doc, wfId, back.id)}", at most 3 tries.`,
      true,
    );
}

/**
 * Why a sub-workflow block can't go on wire `c`, or '' when it can: it must take something (its
 * Trigger hands it on) unless the wire only orders, and give something unless the wire only
 * orders. Refused before anything changes, so the wire stays as it was.
 */
export function cannotCarry(d: WorkflowFile, c: Connection, nested: Slug | undefined): string {
  if (c.kind === 'after' || !c.from.port || !c.to.port) return '';
  const ports = nested ? nestedPorts(d, nested) : undefined;
  if (!nested || !ports) return '';
  const name = wfOf(d, nested)?.name ?? nested;
  if (!ports.inputs.length) return `"${name}" takes nothing, so it can't go on a wire that carries ${c.from.port}. Give its Start an output first, or connect it by hand.`;
  if (!ports.outputs.length) return `"${name}" gives nothing back, so it can't go on a wire that carries ${c.from.port}. Give its End an input first, or connect it by hand.`;
  return '';
}

/**
 * Puts a block on a wire with the block's own ports (round 4, ux F1): it takes what the wire
 * carries; what it gives goes on to the wire's receiver when the types match, and an End takes
 * whatever it gives (its input fed only by this wire is retyped). A new agent with one untyped
 * output passes the type on. No pass-through of the upstream artifact past an agent that makes
 * its own: a Gate put after it then approves the agent's output.
 */
export function spliceOwn(d: WorkflowFile, wfId: Slug, c: Connection, kind: StepKind, opts: NewStepOpts): { id: Slug; loopTo?: Slug } | undefined {
  const wf = wfOf(d, wfId);
  if (!wf || !c.from.port || !c.to.port || c.kind === 'after') return spliceStep(d, wfId, c.id, kind, opts);
  const art = connectionArtifact(d, wf, c);
  const target = wf.steps.find((x) => x.id === c.to.step);
  if (!target) return undefined;
  wf.connections = wf.connections.filter((x) => x.id !== c.id);
  const id = addStep(d, wfId, kind, opts);
  const s = wf.steps.find((x) => x.id === id)!;
  const inPort = inputFor(d, wf, s, {
    step: c.from.step,
    port: c.from.port,
    ...(art ? { artifact: art } : {}),
  });
  if (inPort)
    addConnection(wf, {
      kind: c.kind === 'loop' ? 'handoff' : c.kind,
      from: { step: c.from.step, port: c.from.port },
      to: { step: id, port: inPort },
    });
  const outs = workflowPorts(wf, d).get(id)?.outputs ?? [];
  const same = outs.find((p) => art && p.artifact === art);
  if (same) {
    addConnection(wf, { kind: 'handoff', from: { step: id, port: same.name }, to: { step: target.id, port: c.to.port } });
  } else if (!outs.length || (outs.length === 1 && !outs[0]!.artifact)) {
    const port = outputFor(d, wf, s, { step: target.id, port: c.to.port, ...(art ? { artifact: art } : {}) });
    if (port) addConnection(wf, { kind: 'handoff', from: { step: id, port }, to: { step: target.id, port: c.to.port } });
  } else {
    const own = outs[0]!;
    if (target.kind === 'end' && !wf.connections.some((x) => x.to.step === target.id && x.to.port === c.to.port)) target.inputs = (target.inputs ?? []).filter((p) => p.name !== c.to.port);
    const port = inputFor(d, wf, target, { step: id, port: own.name, ...(own.artifact ? { artifact: own.artifact } : {}) });
    if (port) addConnection(wf, { kind: 'handoff', from: { step: id, port: own.name }, to: { step: target.id, port } });
  }
  return { id };
}

/** The wire an insert "after this block" goes on: its main way out (not a loop, a message or a
 *  reject / fail path; artifact wires before After), to the nearest block to its right. */
export function wireAfter(wfId: Slug, stepId: Slug): Connection | undefined {
  const wf = wfOf(editor().getState().doc, wfId);
  if (!wf) return undefined;
  const p = (id: Slug) => shown()[id] ?? { x: 0, y: 0 };
  return wf.connections
    .filter((c) => c.from.step === stepId && c.kind !== 'loop' && c.kind !== 'message' && !isNoPort(c.from.port ?? ''))
    .sort((a, b) => Number(a.kind === 'after') - Number(b.kind === 'after') || p(a.to.step).x - p(b.to.step).x || p(a.to.step).y - p(b.to.step).y)[0];
}

/**
 * The one insert (rail "+", N, "Add a block after it…"; the wire "+" calls quickOnWire): into the
 * flow, after the selected block (on its way out), else on the wire into End. Only a block with
 * no way out (a new, unwired one) gets the old "after its free output" placement.
 */
export function quickAfter(stepId: Slug | undefined, screen?: { x: number; y: number }): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const wf = wfOf(st.doc, wfId);
  const s = stepId ? wf?.steps.find((x) => x.id === stepId) : undefined;
  const wire = s && s.kind !== 'end' ? wireAfter(wfId, s.id) : wf ? endWire(wf, shown()) : undefined;
  if (wire) return quickOnWire(wire.id, screen);
  const anchor = stepId ?? lastBlock(wfId);
  const from = anchor ? freeOutput(wfId, anchor) : undefined;
  const p = anchor ? shown()[anchor] : undefined;
  const at = p ? freeSpot({ x: p.x + sizeOf(anchor!).width + COL_GAP, y: p.y }) : placeFor(wfId);
  const sp = screen ?? view.toScreen({ x: at.x, y: at.y + 20 });
  useCanvasUi.getState().openQuick({ screen: sp, at, ...(from ? { from } : {}) });
}

/**
 * "Connect to… › New block…" (authoring #21): the quick-add for a block that arrives wired to
 * `origin`, after the block for an output, before it for an input. From a port, that port is the
 * one wired; from a block, its first free output (or input).
 */
export function quickConnect(origin: { step: Slug; port?: string; dir: 'in' | 'out' }): void {
  const st = editor().getState();
  const wfId = currentWorkflow(st);
  const wf = wfOf(st.doc, wfId);
  if (!wf) return;
  const ports = workflowPorts(wf, st.doc).get(origin.step);
  const list = (origin.dir === 'out' ? ports?.outputs : ports?.inputs) ?? [];
  const taken = (name: string) => wf.connections.some((c) => (origin.dir === 'out' ? c.from.step === origin.step && c.from.port === name : c.to.step === origin.step && c.to.port === name));
  const port = origin.port !== undefined ? list.find((x) => x.name === origin.port) : list.find((x) => !taken(x.name));
  const end = port ? { step: origin.step, port: port.name, ...(port.artifact ? { artifact: port.artifact } : {}) } : undefined;
  const p = shown()[origin.step];
  const at = p ? freeSpot(origin.dir === 'out' ? { x: p.x + sizeOf(origin.step).width + COL_GAP, y: p.y } : { x: p.x - CARD_W - COL_GAP, y: p.y }) : placeFor(wfId);
  useCanvasUi.getState().openQuick({ screen: view.toScreen({ x: at.x, y: at.y + 20 }), at, ...(end ? (origin.dir === 'out' ? { from: end } : { to: end }) : {}) });
}

/** Opens the quick-add to put a block on a wire, anchored at the wire's middle unless told. */
export function quickOnWire(connId: Slug, screen?: { x: number; y: number }): void {
  const st = editor().getState();
  const wf = wfOf(st.doc, currentWorkflow(st));
  const c = wf?.connections.find((x) => x.id === connId);
  if (!c || c.kind === 'loop') return;
  const at = shown()[c.to.step] ?? view.centre();
  const a = shown()[c.from.step];
  const mid = a ? { x: (a.x + sizeOf(c.from.step).width + at.x) / 2, y: (a.y + at.y) / 2 + 40 } : at;
  useCanvasUi.getState().openQuick({ screen: screen ?? view.toScreen(mid), at, splice: connId });
}

/**
 * Inside an edit, after a wire's kind changed: the room its new kind needs between its blocks (a
 * dispatch or message shows its mark and the "+"), made by moving its receiver and what comes after
 * it right. Nothing when the canvas does not show both of its blocks.
 */
export function roomForWire(d: WorkflowFile, wfId: Slug, connId: Slug): void {
  const wf = wfOf(d, wfId);
  const c = wf?.connections.find((x) => x.id === connId);
  if (!wf || !c || !shown()[c.from.step] || !shown()[c.to.step]) return;
  keepPositions(wf, shown());
  if (wf.layout) widen(wf, wf.layout.positions, sizeOf, c);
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
      roomForWire(d, wfId, connId);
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
  let joined: { from: string; to: string } | undefined;
  st.edit((d) => {
    const wf = wfOf(d, wfId);
    const at = shown()[id];
    // What it fed moves left into the room it leaves, as far as the rest allows; nothing before it moves.
    const fed = wf ? wf.connections.filter((c) => c.from.step === id && c.to.step !== id && c.kind !== 'loop').map((c) => c.to.step) : [];
    if (wf && at) keepPositions(wf, shown());
    joined = removeStepJoining(d, wfId, id);
    if (wf && at && wf.layout) pullLeft(wf, wf.layout.positions, sizeOf, fed, sizeOf(id).width + COL_GAP);
  });
  if (st.ui.selection?.id === id) st.select(null);
  st.toast(`Deleted ${STEP[s.kind].word.toLowerCase()} "${stepNameOf(st.doc, wfId, s.id)}"${joined ? `; "${joined.from}" now goes to "${joined.to}"` : ''}`, true);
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
  st.toast(`Copied "${stepNameOf(st.doc, wfId, s.id)}". Paste with ${MOD}V.`);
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
