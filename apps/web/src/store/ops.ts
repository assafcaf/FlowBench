/**
 * Pure edits on a WorkflowFile. Every function mutates the draft it is given (the store hands
 * it a fresh clone), so they compose inside one `edit()` and one undo step.
 */
import type {
  AgentDef,
  ArtifactType,
  Connection,
  Port,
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

export type AnyEntity = AgentDef | SkillDef | RuleDef | ArtifactType | ScriptDef;

export function entitiesOf(doc: WorkflowFile, kind: EntityKind): AnyEntity[] {
  return doc.library[COLLECTION[kind]] as AnyEntity[];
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

/** Adds a block; returns its id. Nested workflows start with a `called` trigger. */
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
  }
  return name;
}

export function removeEntity(doc: WorkflowFile, kind: EntityKind, name: Slug): void {
  const key = COLLECTION[kind];
  (doc.library as unknown as Record<string, AnyEntity[]>)[key] = entitiesOf(doc, kind).filter((e) => e.name !== name);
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
