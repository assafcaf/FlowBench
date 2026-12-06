/**
 * Connect without a pointer (expert review 2026-11-29, accessibility F1): the keyboard path for
 * "connect two blocks". Given one end (a block, or one of its ports) and the block picked for the
 * other end, list every port pair with the reason a pair is refused, offer "a new input / output
 * of that type" when the other block has none, and list the connection kinds the pair allows.
 * Every candidate is checked by the canvas's own probe (core's validator), so the Outline, the
 * inspector, the canvas and the CLI can never disagree.
 */
import { nameOf as stepNameOf } from '../store/names';
import { workflowPorts, type EffectivePort } from '@flowbench/core';
import { CONNECTION_KINDS, PICKED_KINDS, type Connection, type ConnectionKind, type Slug, type Step, type WorkflowFile } from '@flowbench/schema';
import { CTL_IN, CTL_OUT, IN, OUT, probeConnection } from '../canvas/connect';
import { addConnection, portify, setConnectionKind, uniqueName, wfOf } from '../store/ops';

export type Dir = 'in' | 'out';

/** Where a connection starts from: a block (any port) or one port, sending (out) or taking (in). */
export interface Origin {
  step: Slug;
  port?: string;
  dir: Dir;
}

/** One way to join the origin and the other block. `newPort` adds a port before connecting. */
export interface PairOption {
  key: string;
  from: { step: Slug; port: string };
  to: { step: Slug; port: string };
  artifact?: Slug;
  newPort?: { side: 'from' | 'to'; name: string; artifact: Slug };
  ok: boolean;
  reason?: string;
}

export interface KindOption {
  kind: ConnectionKind;
  ok: boolean;
  reason?: string;
  /** The probe turned the wire into another kind (a hand-off back from a decision is a loop). */
  becomes?: ConnectionKind;
}

/** What each kind does, in one line, shown under the choice (not in a tooltip). */
export const KIND_LINE: Record<ConnectionKind, string> = {
  handoff: 'Passes the artifact on; the receiver starts when its inputs are in.',
  dispatch: 'Starts one or more new runs of the receiver and waits for them.',
  message: 'Sends a note to a block that is already running; it does not start it.',
  after: 'Order only: the receiver waits for this one, nothing is passed.',
  loop: 'Goes back to an earlier block to try again, up to a number of tries.',
};

export const KIND_WORD: Record<ConnectionKind, string> = { handoff: 'Hand-off', dispatch: 'Dispatch', message: 'Message', after: 'After', loop: 'Loop' };

/** Kinds offered when a connection is made (a loop is inferred, never picked up front). */
export const NEW_KINDS = PICKED_KINDS;

const a = (w: string) => (/^[aeiou]/i.test(w) ? `an ${w}` : `a ${w}`);

/** Kinds whose authored inputs / outputs can grow (fixed ports belong to the block kind). */
const GROWS_IN = new Set<Step['kind']>(['agent', 'script', 'gate', 'end']);
const GROWS_OUT = new Set<Step['kind']>(['agent', 'script', 'trigger']);

export function portsOf(doc: WorkflowFile, wfId: Slug, step: Slug): { inputs: EffectivePort[]; outputs: EffectivePort[] } {
  const w = wfOf(doc, wfId);
  const p = w ? workflowPorts(w, doc).get(step) : undefined;
  return { inputs: p?.inputs ?? [], outputs: p?.outputs ?? [] };
}

/** The doc with a new port added (for probing a "new input" option). */
function withPort(doc: WorkflowFile, wfId: Slug, step: Slug, side: 'inputs' | 'outputs', name: string, artifact: Slug): WorkflowFile {
  const d = structuredClone(doc);
  const s = wfOf(d, wfId)?.steps.find((x) => x.id === step);
  if (s) ((s as { inputs?: unknown[]; outputs?: unknown[] })[side] ??= []).push({ name, artifact });
  return d;
}

function probe(doc: WorkflowFile, wfId: Slug, from: { step: Slug; port?: string }, to: { step: Slug; port?: string }, kind: Exclude<ConnectionKind, 'loop'>) {
  return probeConnection(doc, wfId, { source: from.step, target: to.step, sourceHandle: from.port ? OUT + from.port : CTL_OUT, targetHandle: to.port ? IN + to.port : CTL_IN }, kind);
}

/** Blocks the origin may connect to at all (the Picker's list). */
export function otherBlocks(doc: WorkflowFile, wfId: Slug, o: Origin): Slug[] {
  const w = wfOf(doc, wfId);
  if (!w) return [];
  return w.steps.filter((s) => s.id !== o.step && (o.dir === 'out' ? s.kind !== 'trigger' : s.kind !== 'end')).map((s) => s.id);
}

/** Every port pair between the origin and `other`, allowed ones first. */
export function pairOptions(doc: WorkflowFile, wfId: Slug, o: Origin, other: Slug): PairOption[] {
  const w = wfOf(doc, wfId);
  if (!w) return [];
  const srcId = o.dir === 'out' ? o.step : other;
  const dstId = o.dir === 'out' ? other : o.step;
  const src = w.steps.find((s) => s.id === srcId);
  const dst = w.steps.find((s) => s.id === dstId);
  if (!src || !dst) return [];
  const outs = portsOf(doc, wfId, srcId).outputs.filter((p) => !(o.dir === 'out' && o.port) || p.name === o.port);
  const ins = portsOf(doc, wfId, dstId).inputs.filter((p) => !(o.dir === 'in' && o.port) || p.name === o.port);
  const res: PairOption[] = [];
  for (const out of outs)
    for (const inp of ins) {
      const r = probe(doc, wfId, { step: srcId, port: out.name }, { step: dstId, port: inp.name }, 'handoff');
      res.push({ key: `${out.name}>${inp.name}`, from: { step: srcId, port: out.name }, to: { step: dstId, port: inp.name }, ...(out.artifact ? { artifact: out.artifact } : {}), ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) });
    }
  // A port of the right type on the other block, made on the way (a new block has none yet).
  if (GROWS_IN.has(dst.kind) && !(o.dir === 'in' && o.port)) {
    for (const out of outs) {
      if (!out.artifact || ins.some((p) => p.artifact === out.artifact)) continue;
      const name = uniqueName(portify(out.artifact), ins.map((p) => p.name), '_');
      const d = withPort(doc, wfId, dstId, 'inputs', name, out.artifact);
      const r = probe(d, wfId, { step: srcId, port: out.name }, { step: dstId, port: name }, 'handoff');
      res.push({ key: `${out.name}>+${name}`, from: { step: srcId, port: out.name }, to: { step: dstId, port: name }, artifact: out.artifact, newPort: { side: 'to', name, artifact: out.artifact }, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) });
    }
  }
  if (GROWS_OUT.has(src.kind) && !(o.dir === 'out' && o.port)) {
    for (const inp of ins) {
      if (!inp.artifact || outs.some((p) => p.artifact === inp.artifact)) continue;
      const name = uniqueName(portify(inp.artifact), outs.map((p) => p.name), '_');
      const d = withPort(doc, wfId, srcId, 'outputs', name, inp.artifact);
      const r = probe(d, wfId, { step: srcId, port: name }, { step: dstId, port: inp.name }, 'handoff');
      res.push({ key: `+${name}>${inp.name}`, from: { step: srcId, port: name }, to: { step: dstId, port: inp.name }, artifact: inp.artifact, newPort: { side: 'from', name, artifact: inp.artifact }, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) });
    }
  }
  return res.sort((x, y) => Number(y.ok) - Number(x.ok));
}

function docFor(doc: WorkflowFile, wfId: Slug, pair: PairOption | undefined): WorkflowFile {
  if (!pair?.newPort) return doc;
  const n = pair.newPort;
  return withPort(doc, wfId, n.side === 'to' ? pair.to.step : pair.from.step, n.side === 'to' ? 'inputs' : 'outputs', n.name, n.artifact);
}

/** The kinds a new connection between the origin and `other` may take, for a chosen pair. */
export function kindOptions(doc: WorkflowFile, wfId: Slug, o: Origin, other: Slug, pair: PairOption | undefined): KindOption[] {
  const srcId = o.dir === 'out' ? o.step : other;
  const dstId = o.dir === 'out' ? other : o.step;
  return NEW_KINDS.map((kind) => {
    if (kind === 'after') {
      const r = probe(doc, wfId, { step: srcId }, { step: dstId }, 'after');
      return { kind, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) };
    }
    if (!pair) return { kind, ok: false, reason: 'Pick which ports to join first.' };
    if (!pair.ok) return { kind, ok: false, ...(pair.reason ? { reason: pair.reason } : {}) };
    const r = probe(docFor(doc, wfId, pair), wfId, pair.from, pair.to, kind);
    if (!r.ok) return { kind, ok: false, reason: r.reason };
    return { kind, ok: true, ...(r.conn.kind !== kind ? { becomes: r.conn.kind } : {}) };
  });
}

/** Adds the connection (and the new port, if any) to `d`. Returns the new connection id, or a
 *  reason when core refuses it after all. */
export function applyConnect(d: WorkflowFile, wfId: Slug, o: Origin, other: Slug, pair: PairOption | undefined, kind: Exclude<ConnectionKind, 'loop'>): { id: Slug; conn: Omit<Connection, 'id'> } | { reason: string } {
  const w = wfOf(d, wfId);
  if (!w) return { reason: 'No workflow is open.' };
  const srcId = o.dir === 'out' ? o.step : other;
  const dstId = o.dir === 'out' ? other : o.step;
  if (kind !== 'after' && pair?.newPort) {
    const n = pair.newPort;
    const s = w.steps.find((x) => x.id === (n.side === 'to' ? dstId : srcId)) as { inputs?: unknown[]; outputs?: unknown[] } | undefined;
    if (s) (s[n.side === 'to' ? 'inputs' : 'outputs'] ??= []).push({ name: n.name, artifact: n.artifact });
  }
  const r = kind === 'after' ? probe(d, wfId, { step: srcId }, { step: dstId }, 'after') : pair ? probe(d, wfId, pair.from, pair.to, kind) : { ok: false as const, reason: 'Pick which ports to join first.' };
  if (!r.ok) return { reason: r.reason };
  return { id: addConnection(w, r.conn), conn: r.conn };
}

/** The kinds an existing connection may switch to, each checked without the connection itself. */
export function switchOptions(doc: WorkflowFile, wfId: Slug, conn: Connection): KindOption[] {
  const d = structuredClone(doc);
  const w = wfOf(d, wfId);
  if (!w) return [];
  w.connections = w.connections.filter((c) => c.id !== conn.id);
  const hasPorts = !!conn.from.port && !!conn.to.port;
  return CONNECTION_KINDS.map((kind) => {
    if (kind === conn.kind) return { kind, ok: true };
    if (kind === 'after') {
      const r = probe(d, wfId, { step: conn.from.step }, { step: conn.to.step }, 'after');
      return { kind, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) };
    }
    if (!hasPorts) return { kind, ok: false, reason: 'This connection joins no ports, so it cannot carry anything. Connect a port instead.' };
    const r = probe(d, wfId, conn.from, conn.to, kind === 'loop' ? 'handoff' : kind);
    if (kind === 'loop') return r.ok && r.conn.kind === 'loop' ? { kind, ok: true } : { kind, ok: false, reason: r.ok ? 'Only a Gate decision or the fail of a pass/fail script can loop back to an earlier block.' : r.reason };
    if (!r.ok) return { kind, ok: false, reason: r.reason };
    if (r.conn.kind !== kind) return { kind, ok: false, reason: 'This goes back to an earlier block, so it is a loop.' };
    return { kind, ok: true };
  });
}

/** Switches a connection's kind in `d` (drops fields the kind does not allow). */
export function applyKind(d: WorkflowFile, wfId: Slug, id: Slug, kind: ConnectionKind): void {
  const c = wfOf(d, wfId)?.connections.find((x) => x.id === id);
  if (c) setConnectionKind(c, kind);
}

/** For a loop: the hand-off type check, in the same sentence core uses for hand-offs (C13). A
 *  loop is allowed to carry feedback of another type, but it must never be silent. */
export function loopTypeNote(doc: WorkflowFile, wfId: Slug, conn: Connection): string | undefined {
  if (conn.kind !== 'loop' || !conn.from.port || !conn.to.port) return undefined;
  const w = wfOf(doc, wfId);
  const from = w?.steps.find((s) => s.id === conn.from.step);
  const to = w?.steps.find((s) => s.id === conn.to.step);
  if (!from || !to) return undefined;
  const out = portsOf(doc, wfId, from.id).outputs.find((p) => p.name === conn.from.port);
  const inp = portsOf(doc, wfId, to.id).inputs.find((p) => p.name === conn.to.port);
  if (!out?.artifact || !inp?.artifact || out.artifact === inp.artifact) return undefined;
  return `"${stepNameOf(doc, wfId, from.id)}" sends ${a(out.artifact)} into "${inp.name}" of "${stepNameOf(doc, wfId, to.id)}", which takes ${a(inp.artifact)}.`;
}

/** Sets the artifact type a connection carries: both ends' authored ports take it. Returns false
 *  when neither end can change (ports set by the block kind). */
export function canRetype(doc: WorkflowFile, wfId: Slug, conn: Connection): boolean {
  if (!conn.from.port || !conn.to.port) return false;
  const out = portsOf(doc, wfId, conn.from.step).outputs.find((p) => p.name === conn.from.port);
  const inp = portsOf(doc, wfId, conn.to.step).inputs.find((p) => p.name === conn.to.port);
  return !!out && !!inp && !out.fixed && !inp.fixed && authored(doc, wfId, conn.from.step) && authored(doc, wfId, conn.to.step);
}

function authored(doc: WorkflowFile, wfId: Slug, step: Slug): boolean {
  const k = wfOf(doc, wfId)?.steps.find((s) => s.id === step)?.kind;
  return !!k && k !== 'check' && k !== 'workflow';
}

export function applyRetype(d: WorkflowFile, wfId: Slug, conn: Connection, artifact: Slug): void {
  const w = wfOf(d, wfId);
  if (!w) return;
  const from = w.steps.find((s) => s.id === conn.from.step) as { outputs?: Array<{ name: string; artifact?: Slug }> } | undefined;
  const to = w.steps.find((s) => s.id === conn.to.step) as { inputs?: Array<{ name: string; artifact?: Slug }> } | undefined;
  const o = from?.outputs?.find((p) => p.name === conn.from.port);
  const i = to?.inputs?.find((p) => p.name === conn.to.port);
  if (o) o.artifact = artifact;
  if (i) i.artifact = artifact;
}
