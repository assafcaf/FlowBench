/**
 * Refuse bad wires while they are drawn (docs/03 principle 6). The candidate connection is added
 * to a copy of the doc and core's own validateWorkflow() is asked about it, so the canvas and
 * `flowbench validate` can never disagree: C13 (types), F6 (cycle without a loop), C1/F7 (where
 * a loop may start), C22 (one connection per decision), C19 (peers), C21/F9/F10.
 */
import { nameOf as stepNameOf } from '../store/names';
import { buildGraph, CHECK_FAIL, decisionsOf, reachable, STARTING_KINDS, validateWorkflow } from '@flowbench/core';
import { parseWorkflow, type Connection, type ConnectionKind, type Diagnostic, type Slug, type WorkflowFile } from '@flowbench/schema';
import { wfOf } from '../store/ops';

export const PROBE_ID = 'zz-probe';
export const OUT = 'out:';
export const IN = 'in:';
/** Node-level handles for `after` wires (no ports). */
export const CTL_OUT = 'ctl-out';
export const CTL_IN = 'ctl-in';
/** Hidden top / bottom handles for an After between two cards of one column (drawn, never dragged). */
export const CTL_OUT_T = 'ctl-out-t';
export const CTL_OUT_B = 'ctl-out-b';
export const CTL_IN_T = 'ctl-in-t';
export const CTL_IN_B = 'ctl-in-b';

export interface WireRequest {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export type Probe = { ok: true; conn: Omit<Connection, 'id'> } | { ok: false; reason: string };

/** Rules that refuse a wire while it is drawn (an error on the new connection). */
const REFUSING = new Set(['C13', 'F6', 'C1', 'F7', 'C22', 'C19', 'C21', 'F9', 'F10', 'C2']);

const portOf = (handle: string | null | undefined, prefix: string): string | undefined =>
  handle && handle.startsWith(prefix) ? handle.slice(prefix.length) : undefined;

let baseFor: WorkflowFile | undefined;
let baseCount = new Map<string, number>();

function counts(ds: Diagnostic[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const d of ds) if (d.level === 'error') m.set(d.rule, (m.get(d.rule) ?? 0) + 1);
  return m;
}

/** Decide whether a wire may be drawn, and as what. A hand-off drawn backwards from a Gate
 *  decision or a pass/fail block's `fail` becomes a loop (max 3 tries). */
export function probeConnection(doc: WorkflowFile, wfId: Slug, w: WireRequest, drawKind: Exclude<ConnectionKind, 'loop'>): Probe {
  const wf = wfOf(doc, wfId);
  if (!wf) return { ok: false, reason: 'No workflow is open.' };
  if (w.source === w.target) return { ok: false, reason: 'A block cannot connect to itself.' };
  const src = wf.steps.find((s) => s.id === w.source);
  const dst = wf.steps.find((s) => s.id === w.target);
  if (!src || !dst) return { ok: false, reason: 'Connect two blocks of this workflow.' };

  const fromPort = portOf(w.sourceHandle, OUT);
  const toPort = portOf(w.targetHandle, IN);
  let kind: ConnectionKind = drawKind;
  let conn: Omit<Connection, 'id'>;
  if (kind === 'after') {
    conn = { kind, from: { step: src.id }, to: { step: dst.id } };
    if (wf.connections.some((c) => c.kind === 'after' && c.from.step === src.id && c.to.step === dst.id))
      return { ok: false, reason: `"${stepNameOf(doc, wfId, src.id)}" already runs before "${stepNameOf(doc, wfId, dst.id)}".` };
  } else {
    if (!fromPort || !toPort) return { ok: false, reason: `Drag from an output port to an input port. Pick "After" to order two blocks without an artifact.` };
    if (wf.connections.some((c) => c.from.step === src.id && c.from.port === fromPort && c.to.step === dst.id && c.to.port === toPort))
      return { ok: false, reason: 'These two ports are already connected.' };
    const decides = (src.kind === 'check' && fromPort === CHECK_FAIL) || (src.kind === 'gate' && decisionsOf(src).includes(fromPort));
    if (kind === 'handoff' && decides && reachable(buildGraph(wf), [dst.id], STARTING_KINDS).has(src.id)) kind = 'loop';
    conn = { kind, from: { step: src.id, port: fromPort }, to: { step: dst.id, port: toPort }, ...(kind === 'loop' ? { maxAttempts: 3 } : {}) };
  }

  // Ask core. Only a file that passes the schema can be checked semantically.
  const parsed = parseWorkflow(doc);
  if (!parsed.ok) return { ok: true, conn };
  if (baseFor !== doc) {
    baseFor = doc;
    baseCount = counts(validateWorkflow(parsed.value));
  }
  const cand = structuredClone(parsed.value);
  wfOf(cand, wfId)!.connections.push({ id: PROBE_ID, ...conn });
  const after = validateWorkflow(cand);
  const onProbe = after.find((d) => d.level === 'error' && d.at.connection === PROBE_ID && REFUSING.has(d.rule));
  if (onProbe) return { ok: false, reason: onProbe.message };
  const now = counts(after);
  for (const rule of ['F6', 'C22', 'C19', 'F10']) {
    if ((now.get(rule) ?? 0) > (baseCount.get(rule) ?? 0)) {
      const d = after.find((x) => x.rule === rule && x.level === 'error');
      if (d) return { ok: false, reason: d.message };
    }
  }
  return { ok: true, conn };
}

/** The kind a freshly drawn wire gets: After between the node-level handles, else a hand-off
 *  (a hand-off drawn back from a decision becomes a loop). Change it on the selected wire. */
export function kindFor(w: WireRequest): Exclude<ConnectionKind, 'loop'> {
  return w.sourceHandle === CTL_OUT || w.targetHandle === CTL_IN ? 'after' : 'handoff';
}

/** Whether an existing wire may become `kind`: the same check as drawing it anew. */
export function probeKind(doc: WorkflowFile, wfId: Slug, c: Connection, kind: Exclude<ConnectionKind, 'loop'>): Probe {
  if (kind !== 'after' && (!c.from.port || !c.to.port)) return { ok: false, reason: 'An After wire joins no ports. Draw a new wire from an output port to an input port instead.' };
  const d = structuredClone(doc);
  const wf = wfOf(d, wfId);
  if (!wf) return { ok: false, reason: 'No workflow is open.' };
  wf.connections = wf.connections.filter((x) => x.id !== c.id);
  const p = probeConnection(
    d,
    wfId,
    { source: c.from.step, target: c.to.step, sourceHandle: kind === 'after' ? CTL_OUT : OUT + c.from.port, targetHandle: kind === 'after' ? CTL_IN : IN + c.to.port },
    kind,
  );
  return p.ok && p.conn.kind === 'loop' && kind !== 'handoff' ? { ok: false, reason: 'This wire goes back from a decision, so it can only be a loop.' } : p;
}
