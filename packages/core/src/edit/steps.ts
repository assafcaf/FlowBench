/**
 * Blocks in a workflow: a new block's starting fields, removing a block and every reference to
 * it, and the ports of a Workflow block (from the nested workflow). Pure; the functions that
 * change the file mutate the draft they are given.
 */
import type { Port, Slug, Step, StepKind, Workflow, WorkflowFile } from '@flowbench/schema';

/** The fields a new block of `kind` starts with, in types.ts key order. A Trigger of the root
 *  workflow starts "manual" (a slash command), any other "called" (runs as a block). */
export function blankStep(kind: StepKind, id: Slug, name: string, o: { root?: boolean; agent?: Slug; script?: Slug; workflow?: Slug } = {}): Step {
  switch (kind) {
    case 'trigger':
      return { id, kind, name, on: o.root ? 'manual' : 'called', outputs: [] };
    case 'agent':
      return { id, kind, name, agent: o.agent ?? '', task: '', inputs: [], outputs: [] };
    case 'script':
      return { id, kind, name, script: o.script ?? '', inputs: [], outputs: [] };
    case 'check':
      return { id, kind, name, script: o.script ?? '' };
    case 'gate':
      return { id, kind, name, question: 'Go ahead?', inputs: [] };
    case 'workflow':
      return { id, kind, name, workflow: o.workflow ?? '' };
    case 'end':
      return { id, kind, name, inputs: [] };
  }
}

/** Removes a block, every connection touching it and every reference to it in its workflow
 *  (loop onExhausted, peers, doneWhen judges, its position). Returns the removed connection ids. */
export function removeStep(wf: Workflow, id: Slug): Slug[] {
  wf.steps = wf.steps.filter((s) => s.id !== id);
  const gone = wf.connections.filter((c) => c.from.step === id || c.to.step === id).map((c) => c.id);
  const set = new Set(gone);
  wf.connections = wf.connections.filter((c) => !set.has(c.id));
  for (const c of wf.connections) if (c.onExhausted === id) delete c.onExhausted;
  for (const s of wf.steps) {
    if (s.kind !== 'agent') continue;
    if (s.peers) s.peers = s.peers.filter((p) => p !== id);
    for (const d of s.doneWhen ?? []) if (d.judgedBy === id) delete d.judgedBy;
  }
  if (wf.layout) Reflect.deleteProperty(wf.layout.positions, id);
  return gone;
}

const strip = (p: Port): Port => ({ name: p.name, ...(p.artifact ? { artifact: p.artifact } : {}) });

/** Ports a Workflow block must have: the nested Trigger's outputs and its Ends' inputs (each
 *  name once). Undefined when there is no such workflow. */
export function nestedPorts(doc: WorkflowFile, nestedId: Slug): { inputs: Port[]; outputs: Port[] } | undefined {
  const nested = doc.workflows.find((w) => w.id === nestedId);
  if (!nested) return undefined;
  const trigger = nested.steps.find((s) => s.kind === 'trigger');
  const outputs: Port[] = [];
  for (const s of nested.steps) if (s.kind === 'end') for (const p of s.inputs ?? []) if (!outputs.some((o) => o.name === p.name)) outputs.push(strip(p));
  return { inputs: (trigger?.outputs ?? []).map(strip), outputs };
}

/** Sets a Workflow block's ports from its nested workflow (nothing for other kinds, or when the
 *  nested workflow is missing). */
export function syncWorkflowPorts(doc: WorkflowFile, s: Step | undefined): void {
  if (!s || s.kind !== 'workflow') return;
  const ports = nestedPorts(doc, s.workflow);
  if (!ports) return;
  s.inputs = ports.inputs;
  s.outputs = ports.outputs;
}

/** Re-syncs every Workflow block that runs `nestedId` (after its Trigger or Ends changed). */
export function resyncCallers(doc: WorkflowFile, nestedId: Slug): void {
  for (const w of doc.workflows) for (const s of w.steps) if (s.kind === 'workflow' && s.workflow === nestedId) syncWorkflowPorts(doc, s);
}

/** True when a Workflow block's ports differ from what its nested workflow defines. */
export function workflowPortsStale(doc: WorkflowFile, s: Step): boolean {
  if (s.kind !== 'workflow') return false;
  const want = nestedPorts(doc, s.workflow);
  if (!want) return false;
  const key = (ps: Port[] | undefined) => JSON.stringify((ps ?? []).map((p) => [p.name, p.artifact ?? '']));
  return key(want.inputs) !== key(s.inputs) || key(want.outputs) !== key(s.outputs);
}
