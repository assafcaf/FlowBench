/**
 * Pure edits on a WorkflowFile. Every function mutates the draft it is given (the store hands
 * it a fresh clone), so they compose inside one `edit()` and one undo step.
 */
import type {
  AgentDef,
  ArtifactType,
  Connection,
  PluginDef,
  Port,
  PortName,
  RuleDef,
  ScriptDef,
  SkillDef,
  Slug,
  Step,
  StepKind,
  TriggerStep,
  Workflow,
  WorkflowFile,
} from '@flowbench/schema';
import { workflowPorts } from '@flowbench/core';
import { COLLECTION, type EntityKind } from '../ui/types';

/* ───────── names ───────── */

/** Turn any text into a slug (lower-case letters, digits, dashes; starts with a letter). */
export function slugify(text: string, fallback = 'item'): string {
  let s = text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z]/.test(s)) s = s ? `${fallback}-${s}` : fallback;
  return s.slice(0, 48).replace(/-+$/, '');
}

/** Turn any text into a port name (lower-case letters, digits, underscores). */
export function portify(text: string, fallback = 'port'): string {
  let s = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(s)) s = s ? `${fallback}_${s}` : fallback;
  return s.slice(0, 32);
}

export function uniqueName(base: string, taken: Iterable<string>, sep = '-'): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) {
    const cand = `${base}${sep}${i}`;
    if (!set.has(cand)) return cand;
  }
}

/* ───────── lookups ───────── */

export function wfOf(doc: WorkflowFile, id: Slug): Workflow | undefined {
  return doc.workflows.find((w) => w.id === id);
}

export function stepOf(doc: WorkflowFile, wf: Slug, id: Slug): Step | undefined {
  return wfOf(doc, wf)?.steps.find((s) => s.id === id);
}

export type AnyEntity = AgentDef | SkillDef | RuleDef | ArtifactType | ScriptDef | PluginDef;

export function entitiesOf(doc: WorkflowFile, kind: EntityKind): AnyEntity[] {
  // `plugins` is optional in the file (absent = none), the other collections are always there.
  return (doc.library[COLLECTION[kind]] ?? []) as AnyEntity[];
}

export function entityOf(doc: WorkflowFile, kind: EntityKind, name: Slug): AnyEntity | undefined {
  return entitiesOf(doc, kind).find((e) => e.name === name);
}

/** Text shown as an entity's one-line description. */
export function entityBlurb(e: AnyEntity): string {
  return 'description' in e ? e.description : (e as RuleDef).text;
}

/** Workflow ids from the root down to `target`, following Workflow blocks (breadcrumb). */
export function trailTo(doc: WorkflowFile, target: Slug): Slug[] {
  const root = doc.root;
  if (target === root) return [root];
  const prev = new Map<Slug, Slug>();
  const queue = [root];
  const seen = new Set([root]);
  while (queue.length) {
    const id = queue.shift()!;
    for (const s of wfOf(doc, id)?.steps ?? []) {
      if (s.kind !== 'workflow' || seen.has(s.workflow)) continue;
      seen.add(s.workflow);
      prev.set(s.workflow, id);
      if (s.workflow === target) {
        const trail = [target];
        for (let v = id; v !== undefined; v = prev.get(v)!) {
          trail.unshift(v);
          if (v === root) break;
        }
        return trail;
      }
      queue.push(s.workflow);
    }
  }
  return wfOf(doc, target) ? [root, target] : [root];
}

/* ───────── steps ───────── */

export interface NewStepOpts {
  agent?: Slug;
  script?: Slug;
  workflow?: Slug;
  position?: { x: number; y: number };
  name?: string;
}

const DEFAULT_NAME: Record<StepKind, string> = {
  trigger: 'Start',
  agent: 'Agent step',
  script: 'Script',
  check: 'Check',
  gate: 'Approve',
  workflow: 'Workflow',
  end: 'Done',
};

/** Ports a new block starts with, so it can be wired on the canvas at once (untyped until a
 *  wire or the inspector types them). Script · pass/fail and Gate decisions are fixed by kind. */
export function defaultPorts(kind: StepKind): { inputs?: Port[]; outputs?: Port[] } {
  switch (kind) {
    case 'trigger':
      return { outputs: [{ name: 'request' }] };
    case 'agent':
    case 'script':
      return { inputs: [{ name: 'in' }], outputs: [{ name: 'out' }] };
    case 'gate':
    case 'end':
      return { inputs: [{ name: 'in' }] };
    default:
      return {};
  }
}

/** The ports another block that runs the same agent or script already has (its usual
 *  contract), so a second use starts typed. */
export function portsFromUse(doc: WorkflowFile, kind: StepKind, ref: Slug | undefined): { inputs: Port[]; outputs: Port[] } | undefined {
  if (!ref || (kind !== 'agent' && kind !== 'script')) return undefined;
  for (const w of doc.workflows)
    for (const s of w.steps) {
      const same = s.kind === kind && ((s.kind === 'agent' && s.agent === ref) || (s.kind === 'script' && s.script === ref));
      if (same && ((s.inputs?.length ?? 0) || (s.outputs?.length ?? 0))) return structuredClone({ inputs: s.inputs ?? [], outputs: s.outputs ?? [] });
    }
  return undefined;
}

/** Adds a block; returns its id. Nested workflows start with a `called` trigger. New blocks get
 *  default ports (see defaultPorts), or the ports of another use of the same agent or script. */
export function addStep(doc: WorkflowFile, wfId: Slug, kind: StepKind, opts: NewStepOpts = {}): Slug {
  const wf = wfOf(doc, wfId);
  if (!wf) throw new Error(`no workflow ${wfId}`);
  const name =
    opts.name ??
    (kind === 'agent' && opts.agent ? titleCase(opts.agent) : kind === 'workflow' && opts.workflow ? wfOf(doc, opts.workflow)?.name : undefined) ??
    DEFAULT_NAME[kind];
  const id = uniqueName(slugify(name, kind), wf.steps.map((s) => s.id));
  let step: Step;
  switch (kind) {
    case 'trigger':
      step = { id, kind, name, on: wfId === doc.root ? 'manual' : 'called', outputs: [] };
      break;
    case 'agent':
      step = { id, kind, name, agent: opts.agent ?? '', task: '', inputs: [], outputs: [] };
      break;
    case 'script':
      step = { id, kind, name, script: opts.script ?? '', inputs: [], outputs: [] };
      break;
    case 'check':
      step = { id, kind, name, script: opts.script ?? '' };
      break;
    case 'gate':
      step = { id, kind, name, question: 'Go ahead?', inputs: [] };
      break;
    case 'workflow':
      step = { id, kind, name, workflow: opts.workflow ?? '' };
      break;
    case 'end':
      step = { id, kind, name, inputs: [] };
      break;
  }
  if (kind !== 'workflow' && kind !== 'check') {
    const ports = portsFromUse(doc, kind, opts.agent ?? opts.script) ?? defaultPorts(kind);
    if (ports.inputs && 'inputs' in step) step.inputs = ports.inputs;
    if (ports.outputs && 'outputs' in step) step.outputs = ports.outputs;
  }
  wf.steps.push(step);
  if (opts.position) setPosition(wf, id, opts.position);
  if (kind === 'workflow' && opts.workflow) syncWorkflowPorts(doc, wfId, id);
  return id;
}

export function titleCase(slug: string): string {
  const s = slug.replace(/[-_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function setPosition(wf: Workflow, id: Slug, p: { x: number; y: number }): void {
  wf.layout ??= { positions: {} };
  wf.layout.positions[id] = { x: Math.round(p.x), y: Math.round(p.y) };
}

/** Removes a block, every connection touching it and every reference to it in this workflow. */
export function removeStep(doc: WorkflowFile, wfId: Slug, id: Slug): void {
  const wf = wfOf(doc, wfId);
  if (!wf) return;
  wf.steps = wf.steps.filter((s) => s.id !== id);
  const gone = new Set(wf.connections.filter((c) => c.from.step === id || c.to.step === id).map((c) => c.id));
  wf.connections = wf.connections.filter((c) => !gone.has(c.id));
  for (const c of wf.connections) if (c.onExhausted === id) delete c.onExhausted;
  for (const s of wf.steps) {
    if (s.kind !== 'agent') continue;
    if (s.peers) s.peers = s.peers.filter((p) => p !== id);
    for (const d of s.doneWhen ?? []) if (d.judgedBy === id) delete d.judgedBy;
  }
  if (wf.layout) delete wf.layout.positions[id];
}

/** Ports a Workflow block must have: the nested `called` trigger's outputs and End inputs. */
export function nestedPorts(doc: WorkflowFile, nestedId: Slug): { inputs: Port[]; outputs: Port[] } | undefined {
  const nested = wfOf(doc, nestedId);
  if (!nested) return undefined;
  const trigger = nested.steps.find((s) => s.kind === 'trigger');
  const inputs = (trigger?.outputs ?? []).map((p) => ({ name: p.name, ...(p.artifact ? { artifact: p.artifact } : {}) }));
  const outputs: Port[] = [];
  for (const s of nested.steps) {
    if (s.kind !== 'end') continue;
    for (const p of s.inputs ?? []) if (!outputs.some((o) => o.name === p.name)) outputs.push({ name: p.name, ...(p.artifact ? { artifact: p.artifact } : {}) });
  }
  return { inputs, outputs };
}

export function syncWorkflowPorts(doc: WorkflowFile, wfId: Slug, id: Slug): void {
  const s = stepOf(doc, wfId, id);
  if (!s || s.kind !== 'workflow') return;
  const ports = nestedPorts(doc, s.workflow);
  if (!ports) return;
  s.inputs = ports.inputs;
  s.outputs = ports.outputs;
}

/** True when a Workflow block's ports differ from what its nested workflow defines. */
export function workflowPortsStale(doc: WorkflowFile, s: Step): boolean {
  if (s.kind !== 'workflow') return false;
  const want = nestedPorts(doc, s.workflow);
  if (!want) return false;
  const key = (ps: Port[] | undefined) => JSON.stringify((ps ?? []).map((p) => [p.name, p.artifact ?? '']));
  return key(want.inputs) !== key(s.inputs) || key(want.outputs) !== key(s.outputs);
}

/** Creates a workflow with a Trigger and an End; returns its id. A sub-workflow (the default)
 *  starts at a "called" Trigger and runs as a block; a started one gets a slash command. */
export function addWorkflow(doc: WorkflowFile, name: string, started = false): Slug {
  const id = uniqueName(slugify(name, 'flow'), doc.workflows.map((w) => w.id));
  const taken = doc.workflows.flatMap((w) => w.steps.flatMap((s) => (s.kind === 'trigger' && s.on !== 'called' ? [s.command ?? s.id] : [])));
  doc.workflows.push({
    id,
    name,
    description: '',
    steps: [
      started ? { id: 'start', kind: 'trigger', name: 'Start', on: 'manual', command: uniqueName(id, taken), outputs: [] } : { id: 'start', kind: 'trigger', name: 'Start', on: 'called', outputs: [] },
      { id: 'done', kind: 'end', name: 'Done', inputs: [] },
    ],
    connections: [{ id: 'start-done', kind: 'after', from: { step: 'start' }, to: { step: 'done' } }],
    layout: { positions: { start: { x: 0, y: 0 }, done: { x: 320, y: 0 } } },
  });
  return id;
}

/* ───────── connections ───────── */

export function addConnection(wf: Workflow, c: Omit<Connection, 'id'>): Slug {
  const n = wf.connections.length + 1;
  const id = uniqueName(`c${n}`, wf.connections.map((x) => x.id));
  wf.connections.push({ id, ...c });
  return id;
}

export function removeConnection(wf: Workflow, id: Slug): void {
  wf.connections = wf.connections.filter((c) => c.id !== id);
}

/** Changes a connection's kind and drops fields the new kind does not allow (C21). */
export function setConnectionKind(c: Connection, kind: Connection['kind']): void {
  c.kind = kind;
  if (kind !== 'loop') {
    delete c.maxAttempts;
    delete c.onExhausted;
  } else c.maxAttempts ??= 3;
  if (kind !== 'dispatch') {
    delete c.forEach;
    delete c.fanOut;
    delete c.join;
  }
  if (kind === 'after') {
    delete c.from.port;
    delete c.to.port;
  }
}

/** The artifact type a connection carries (derived from the source port). */
export function connectionArtifact(doc: WorkflowFile, wf: Workflow, c: Connection): Slug | undefined {
  if (!c.from.port) return undefined;
  const ports = workflowPorts(wf, doc.library);
  return ports.get(c.from.step)?.outputs.find((p) => p.name === c.from.port)?.artifact ?? ports.get(c.to.step)?.inputs.find((p) => p.name === c.to.port)?.artifact;
}

/* ───────── building on the canvas ───────── */

/** One end of a wire: a block's port and what it carries. */
export interface WireEnd {
  step: Slug;
  port: PortName;
  artifact?: Slug;
}

/** Steps that can take an input / give an output. */
const TAKES = (k: StepKind) => k !== 'trigger';
const GIVES = (k: StepKind) => k !== 'end';
export const canTake = TAKES;
export const canGive = GIVES;

/** The input of `s` that should take `from` (a matching type first; a block's one untyped
 *  default port is named and typed after it; else a new port). Undefined when it has none. */
export function inputFor(wf: Workflow, s: Step, from: WireEnd): PortName | undefined {
  if (s.kind === 'check') return 'in';
  if (s.kind === 'trigger') return undefined;
  const ins = s.kind === 'workflow' ? (s.inputs ?? []) : (s.inputs ??= []);
  const fed = (p: Port) => wf.connections.some((c) => c.to.step === s.id && c.to.port === p.name);
  const typed = ins.find((p) => from.artifact && p.artifact === from.artifact && !fed(p));
  if (typed) return typed.name;
  if (s.kind === 'workflow') return ins.find((p) => !fed(p))?.name;
  const blank = ins.length === 1 && !ins[0]!.artifact && !fed(ins[0]!) ? ins[0]! : undefined;
  if (blank) {
    blank.name = portify(from.port);
    if (from.artifact) blank.artifact = from.artifact;
    else delete blank.artifact;
    return blank.name;
  }
  const name = uniqueName(portify(from.port), ins.map((p) => p.name), '_');
  ins.push({ name, ...(from.artifact ? { artifact: from.artifact } : {}) });
  return name;
}

/** The output of `s` that should feed `to` (same rules as inputFor, mirrored). */
export function outputFor(doc: WorkflowFile, wf: Workflow, s: Step, to: WireEnd): PortName | undefined {
  if (s.kind === 'end') return undefined;
  if (s.kind === 'check') return 'pass';
  const effective = workflowPorts(wf, doc.library).get(s.id)?.outputs ?? [];
  if (s.kind === 'gate') return effective[0]?.name;
  const used = (n: PortName) => wf.connections.some((c) => c.from.step === s.id && c.from.port === n);
  if (s.kind === 'workflow') return (effective.find((p) => to.artifact && p.artifact === to.artifact) ?? effective[0])?.name;
  const outs = (s.outputs ??= []);
  const typed = outs.find((p) => to.artifact && p.artifact === to.artifact);
  if (typed) return typed.name;
  const blank = outs.length === 1 && !outs[0]!.artifact && !used(outs[0]!.name) ? outs[0]! : undefined;
  if (blank) {
    blank.name = portify(to.port);
    if (to.artifact) blank.artifact = to.artifact;
    return blank.name;
  }
  const name = uniqueName(portify(to.port), outs.map((p) => p.name), '_');
  outs.push({ name, ...(to.artifact ? { artifact: to.artifact } : {}) });
  return name;
}

/**
 * Adds a block wired to an existing port: `from` (the new block takes what that output gives)
 * and/or `to` (the new block feeds that input). The new block's ports are named and typed after
 * the wire, so it arrives connected and typed. `kind` of the wire into it defaults to hand-off.
 */
export function addConnectedStep(
  doc: WorkflowFile,
  wfId: Slug,
  kind: StepKind,
  opts: NewStepOpts & { from?: WireEnd; to?: WireEnd; fromKind?: Connection['kind'] } = {},
): { id: Slug; connections: Slug[] } {
  const id = addStep(doc, wfId, kind, opts);
  const wf = wfOf(doc, wfId)!;
  const s = wf.steps.find((x) => x.id === id)!;
  const made: Slug[] = [];
  if (opts.from && TAKES(kind)) {
    const port = inputFor(wf, s, opts.from);
    if (port) made.push(addConnection(wf, { kind: opts.fromKind ?? 'handoff', from: { step: opts.from.step, port: opts.from.port }, to: { step: id, port } }));
  }
  if (opts.to && GIVES(kind)) {
    // A block put between two others passes the type on: its blank output takes the input's.
    const port = outputFor(doc, wf, s, opts.to);
    if (port) made.push(addConnection(wf, { kind: 'handoff', from: { step: id, port }, to: { step: opts.to.step, port: opts.to.port } }));
  }
  return { id, connections: made };
}

/**
 * Puts a new block on a connection: from → new → to, same artifact on both sides. A Gate or a
 * Script · pass/fail put in this way also sends reject / fail back to the block before it, as a
 * loop of at most 3 tries (so it actually gates). Returns the new id and where the loop goes.
 */
export function spliceStep(doc: WorkflowFile, wfId: Slug, connId: Slug, kind: StepKind, opts: NewStepOpts = {}): { id: Slug; loopTo?: Slug } | undefined {
  const wf = wfOf(doc, wfId);
  const c = wf?.connections.find((x) => x.id === connId);
  if (!wf || !c || c.kind === 'loop' || !TAKES(kind) || !GIVES(kind)) return undefined;
  const art = connectionArtifact(doc, wf, c);
  removeConnection(wf, connId);
  let id: Slug;
  if (c.kind === 'after' || !c.from.port || !c.to.port) {
    id = addStep(doc, wfId, kind, opts);
    addConnection(wf, { kind: 'after', from: { step: c.from.step }, to: { step: id } });
    addConnection(wf, { kind: 'after', from: { step: id }, to: { step: c.to.step } });
    return { id };
  }
  const from: WireEnd = { step: c.from.step, port: c.from.port, ...(art ? { artifact: art } : {}) };
  const to: WireEnd = { step: c.to.step, port: c.to.port, ...(art ? { artifact: art } : {}) };
  ({ id } = addConnectedStep(doc, wfId, kind, { ...opts, from, to, fromKind: c.kind === 'message' ? 'message' : c.kind }));
  if (kind !== 'gate' && kind !== 'check') return { id };
  const before = wf.steps.find((x) => x.id === c.from.step);
  const back = before && before.kind !== 'trigger' ? workflowPorts(wf, doc.library).get(before.id)?.inputs[0] : undefined;
  if (!before || !back) return { id };
  addConnection(wf, { kind: 'loop', from: { step: id, port: kind === 'gate' ? 'reject' : 'fail' }, to: { step: before.id, port: back.name }, maxAttempts: 3 });
  return { id, loopTo: before.id };
}

/** Shifts every block at or right of `x`, in the rows that `y`..`y + h` touches, by `dx`
 *  (making room for a block put on a wire). */
export function makeRoom(wf: Workflow, at: { x: number; y: number }, h: number, dx: number, except: Slug[] = []): void {
  const pos = wf.layout?.positions ?? {};
  for (const [id, p] of Object.entries(pos)) {
    if (except.includes(id)) continue;
    if (p.x >= at.x - 1 && p.y < at.y + h && p.y + 160 > at.y) pos[id] = { x: p.x + dx, y: p.y };
  }
}

/** Writes every block's shown position into the saved layout (so a new block placed among them
 *  keeps its place). */
export function keepPositions(wf: Workflow, shown: Record<Slug, { x: number; y: number }>): void {
  for (const s of wf.steps) if (shown[s.id]) setPosition(wf, s.id, shown[s.id]!);
}

/** What Copy keeps: blocks, the connections among them, their positions. */
export interface Clip {
  steps: Step[];
  connections: Connection[];
  positions: Record<Slug, { x: number; y: number }>;
}

export function copySteps(wf: Workflow, ids: Slug[], shown: Record<Slug, { x: number; y: number }>): Clip {
  const set = new Set(ids);
  return structuredClone({
    steps: wf.steps.filter((s) => set.has(s.id)),
    connections: wf.connections.filter((c) => set.has(c.from.step) && set.has(c.to.step)),
    positions: Object.fromEntries(ids.filter((id) => shown[id]).map((id) => [id, shown[id]!])),
  });
}

/**
 * Pastes a clip into a workflow with its top-left block at `at`: new ids, names made unique
 * ("Plan 2"), the connections among the pasted blocks kept, references to blocks that are not
 * here dropped. A Trigger is left out when the workflow has one; a Workflow block that would run
 * the workflow it lands in is left out too. Returns the new ids (in clip order) and what was
 * left out.
 */
export function pasteSteps(doc: WorkflowFile, wfId: Slug, clip: Clip, at: { x: number; y: number }): { ids: Slug[]; skipped: string[] } {
  const wf = wfOf(doc, wfId);
  if (!wf) return { ids: [], skipped: [] };
  const map = new Map<Slug, Slug>();
  const skipped: string[] = [];
  const xs = Object.values(clip.positions);
  const origin = xs.length ? { x: Math.min(...xs.map((p) => p.x)), y: Math.min(...xs.map((p) => p.y)) } : { x: 0, y: 0 };
  let hasTrigger = wf.steps.some((s) => s.kind === 'trigger');
  for (const src of clip.steps) {
    if ((src.kind === 'trigger' && hasTrigger) || (src.kind === 'workflow' && (src.workflow === wfId || !wfOf(doc, src.workflow)))) {
      skipped.push(src.name);
      continue;
    }
    hasTrigger ||= src.kind === 'trigger';
    const s = structuredClone(src);
    s.name = uniqueName(src.name, wf.steps.map((x) => x.name), ' ');
    s.id = uniqueName(slugify(s.name, s.kind), wf.steps.map((x) => x.id));
    if (s.kind === 'trigger' && s.on !== 'called') {
      const taken = doc.workflows.flatMap((w) => w.steps.flatMap((x) => (x.kind === 'trigger' && x.on !== 'called' ? [x.command ?? x.id] : [])));
      s.command = uniqueName(s.command ?? s.id, taken);
    }
    map.set(src.id, s.id);
    wf.steps.push(s);
    const p = clip.positions[src.id];
    if (p) setPosition(wf, s.id, { x: at.x + p.x - origin.x, y: at.y + p.y - origin.y });
  }
  const here = (id: Slug) => map.get(id) ?? (wf.steps.some((x) => x.id === id) && !clip.steps.some((x) => x.id === id) ? id : undefined);
  for (const src of clip.steps) {
    const id = map.get(src.id);
    const s = id && wf.steps.find((x) => x.id === id);
    if (!s || s.kind !== 'agent') continue;
    if (s.peers) s.peers = s.peers.map(here).filter((x): x is Slug => !!x);
    for (const d of s.doneWhen ?? []) {
      const j = d.judgedBy && here(d.judgedBy);
      if (j) d.judgedBy = j;
      else delete d.judgedBy;
    }
  }
  for (const c of clip.connections) {
    const a = map.get(c.from.step);
    const b = map.get(c.to.step);
    if (!a || !b) continue;
    const { id: _old, ...rest } = structuredClone(c);
    void _old;
    const n = { ...rest, from: { ...rest.from, step: a }, to: { ...rest.to, step: b } };
    if (n.onExhausted) {
      const e = map.get(n.onExhausted);
      if (e) n.onExhausted = e;
      else delete n.onExhausted;
    }
    addConnection(wf, n);
  }
  return { ids: clip.steps.map((s) => map.get(s.id)).filter((x): x is Slug => !!x), skipped };
}

/* ───────── Library ───────── */

export function newEntity(doc: WorkflowFile, kind: EntityKind): Slug {
  const name = uniqueName(`new-${kind}`, entitiesOf(doc, kind).map((e) => e.name));
  switch (kind) {
    case 'agent':
      doc.library.agents.push({ name, description: '', system: '', model: 'sonnet' });
      break;
    case 'skill':
      doc.library.skills.push({ name, description: '', instructions: '' });
      break;
    case 'rule':
      doc.library.rules.push({ name, text: '', appliesTo: '*' });
      break;
    case 'artifact':
      doc.library.artifacts.push({ name, description: '', format: 'markdown' });
      break;
    case 'script':
      doc.library.scripts.push({ name, description: '', runtime: 'bash', body: '' });
      break;
    case 'plugin':
      (doc.library.plugins ??= []).push({ name, description: '', servers: [{ name, transport: 'http', url: '' }] });
      break;
  }
  return name;
}

export function removeEntity(doc: WorkflowFile, kind: EntityKind, name: Slug): void {
  const key = COLLECTION[kind];
  const rest = entitiesOf(doc, kind).filter((e) => e.name !== name);
  // No plugins left: drop the key, so the file is what it was before plugins.
  if (kind === 'plugin' && !rest.length) delete doc.library.plugins;
  else (doc.library as unknown as Record<string, AnyEntity[]>)[key] = rest;
}

const swap = (list: Slug[] | undefined, from: Slug, to: Slug): Slug[] | undefined => list?.map((x) => (x === from ? to : x));

/** Renames a Library entity and every reference to it, so a rename never breaks the file. */
export function renameEntity(doc: WorkflowFile, kind: EntityKind, from: Slug, to: Slug): void {
  if (from === to) return;
  const e = entityOf(doc, kind, from);
  if (!e) return;
  e.name = to;
  const L = doc.library;
  const steps = doc.workflows.flatMap((w) => w.steps);
  switch (kind) {
    case 'agent':
      for (const s of steps) if (s.kind === 'agent' && s.agent === from) s.agent = to;
      for (const r of L.rules) if (Array.isArray(r.appliesTo)) r.appliesTo = r.appliesTo.map((x) => (x === from ? to : x));
      break;
    case 'skill':
      for (const a of L.agents) if (a.skills) a.skills = swap(a.skills, from, to);
      for (const s of steps) if (s.kind === 'agent' && s.skills) s.skills = swap(s.skills, from, to);
      break;
    case 'rule':
      for (const a of L.agents) if (a.rules) a.rules = swap(a.rules, from, to);
      for (const s of steps) if (s.kind === 'agent' && s.rules) s.rules = swap(s.rules, from, to);
      break;
    case 'artifact':
      for (const s of steps) {
        for (const p of [...(s.inputs ?? []), ...(s.outputs ?? [])]) if (p.artifact === from) p.artifact = to;
        if (s.reads) s.reads = swap(s.reads, from, to);
      }
      break;
    case 'script':
      for (const s of steps) if ((s.kind === 'script' || s.kind === 'check') && s.script === from) s.script = to;
      for (const a of L.agents) for (const h of a.hooks ?? []) if (h.script === from) h.script = to;
      for (const r of L.rules) if (r.check === from) r.check = to;
      for (const a of L.artifacts) if (a.validator === from) a.validator = to;
      break;
    case 'plugin':
      for (const a of L.agents) if (a.plugins) a.plugins = swap(a.plugins, from, to);
      break;
  }
}

/* ───────── usage ───────── */

export interface Usage {
  workflow: Slug;
  workflowName: string;
  step: Slug;
  stepName: string;
  kind: StepKind;
  /** How the block uses it: "agent", "skill", "via agent planner", "input plan"… */
  via: string;
}

/** Blocks that use an entity, directly or through their agent. */
export function usagesOf(doc: WorkflowFile, kind: EntityKind, name: Slug): Usage[] {
  const out: Usage[] = [];
  const agent = (n: Slug) => doc.library.agents.find((a) => a.name === n);
  for (const w of doc.workflows) {
    for (const s of w.steps) {
      const push = (via: string) => out.push({ workflow: w.id, workflowName: w.name, step: s.id, stepName: s.name, kind: s.kind, via });
      switch (kind) {
        case 'agent':
          if (s.kind === 'agent' && s.agent === name) push('runs it');
          break;
        case 'skill':
        case 'rule': {
          if (s.kind !== 'agent') break;
          const own = kind === 'skill' ? s.skills : s.rules;
          const a = agent(s.agent);
          const viaAgent = kind === 'skill' ? a?.skills : a?.rules;
          const star = kind === 'rule' && doc.library.rules.find((r) => r.name === name)?.appliesTo;
          if (own?.includes(name)) push('added here');
          else if (viaAgent?.includes(name)) push(`through ${s.agent}`);
          else if (star === '*' || (Array.isArray(star) && star.includes(s.agent))) push('applies to every agent');
          break;
        }
        case 'artifact': {
          const ins = (s.inputs ?? []).filter((p) => p.artifact === name).map((p) => p.name);
          const outs = (s.outputs ?? []).filter((p) => p.artifact === name).map((p) => p.name);
          if (outs.length) push(`writes ${outs.join(', ')}`);
          else if (ins.length) push(`reads ${ins.join(', ')}`);
          else if (s.reads?.includes(name)) push('context');
          break;
        }
        case 'script':
          if ((s.kind === 'script' || s.kind === 'check') && s.script === name) push('runs it');
          break;
        case 'plugin':
          if (s.kind === 'agent' && agent(s.agent)?.plugins?.includes(name)) push(`through ${s.agent}`);
          break;
      }
    }
  }
  return out;
}

/* ───────── workflows in a project ───────── */

/** Blocks (in other workflows) that use workflow `id` as a nested block. */
export function workflowUsers(doc: WorkflowFile, id: Slug): Array<{ workflow: Slug; step: Slug; name: string }> {
  const out: Array<{ workflow: Slug; step: Slug; name: string }> = [];
  for (const w of doc.workflows) for (const s of w.steps) if (s.kind === 'workflow' && s.workflow === id) out.push({ workflow: w.id, step: s.id, name: s.name });
  return out;
}

const startedTriggers = (w: Workflow) => w.steps.filter((s): s is TriggerStep => s.kind === 'trigger' && s.on !== 'called');

/** The main workflow (`root`) must be one people start: point it at the first one there is. */
export function fixRoot(doc: WorkflowFile): void {
  const root = wfOf(doc, doc.root);
  if (root && startedTriggers(root).length) return;
  const first = doc.workflows.find((w) => startedTriggers(w).length);
  if (first) doc.root = first.id;
}

/** Why a workflow cannot be deleted, or undefined when it can. */
export function cannotDeleteWorkflow(doc: WorkflowFile, id: Slug): string | undefined {
  const users = workflowUsers(doc, id);
  if (users.length) return `It runs as a block in ${users.map((u) => `"${wfOf(doc, u.workflow)?.name ?? u.workflow}"`).join(', ')}: remove that block first.`;
  const w = wfOf(doc, id);
  if (w && startedTriggers(w).length && !doc.workflows.some((x) => x.id !== id && startedTriggers(x).length)) return 'It is the only workflow people can start: a project needs at least one.';
  return undefined;
}

export function removeWorkflow(doc: WorkflowFile, id: Slug): void {
  if (cannotDeleteWorkflow(doc, id)) return;
  doc.workflows = doc.workflows.filter((w) => w.id !== id);
  fixRoot(doc);
}

/** Why a workflow's start setting cannot be switched, or undefined when it can. */
export function cannotSwitchStart(doc: WorkflowFile, id: Slug): string | undefined {
  const w = wfOf(doc, id);
  if (!w) return 'No such workflow.';
  const triggers = w.steps.filter((s) => s.kind === 'trigger');
  if (triggers.length !== 1) return `It has ${triggers.length} Triggers; this switch works on a workflow with one. Change them in the canvas.`;
  const started = triggers[0]!.on !== 'called';
  if (started && !doc.workflows.some((x) => x.id !== id && startedTriggers(x).length)) return 'It is the only workflow people can start: a project needs at least one.';
  return undefined;
}

/** Switch whether people can start a workflow on its own. Its one Trigger becomes manual (a
 *  slash command) or "called" (only as a block); used as a block, nothing else changes. */
export function setStartable(doc: WorkflowFile, id: Slug, on: boolean): void {
  if (cannotSwitchStart(doc, id)) return;
  const w = wfOf(doc, id)!;
  const t = w.steps.find((s): s is TriggerStep => s.kind === 'trigger')!;
  if (on === (t.on !== 'called')) return;
  if (on) {
    const taken = doc.workflows.flatMap((x) => startedTriggers(x).map((s) => s.command ?? s.id));
    t.on = 'manual';
    t.command = uniqueName(w.id, taken);
  } else {
    t.on = 'called';
    delete t.command;
    delete t.argumentHint;
    delete t.schedule;
    delete t.event;
  }
  fixRoot(doc);
}

/** Move a workflow up or down in the project's list. */
export function moveWorkflow(doc: WorkflowFile, id: Slug, by: -1 | 1): void {
  const i = doc.workflows.findIndex((w) => w.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= doc.workflows.length) return;
  const [w] = doc.workflows.splice(i, 1);
  doc.workflows.splice(j, 0, w!);
}
