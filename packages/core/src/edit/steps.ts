/**
 * Blocks in a workflow: a new block's starting fields, removing a block and every reference to
 * it, and the ports of a Workflow block (derived from the nested workflow). Pure; the functions that
 * change the file mutate the draft they are given.
 */
import type { Port, Slug, Step, StepKind, Workflow, WorkflowFile } from '@flowbench/schema';
import { callPorts, type EffectivePort } from '../graph/index.js';

/** The fields a new block of `kind` starts with, in types.ts key order. A Trigger of the root
 *  workflow starts "manual" (a slash command), any other "called" (runs as a block). */
export function blankStep(kind: StepKind, id: Slug, name: string | undefined, o: { root?: boolean; agent?: Slug; script?: Slug; workflow?: Slug } = {}): Step {
  const step = blank(kind, id, o);
  // ADR-0052: a block stores a name only when the person chose one; otherwise it shows a derived one.
  if (name !== undefined) step.name = name;
  return step;
}

function blank(kind: StepKind, id: Slug, o: { root?: boolean; agent?: Slug; script?: Slug; workflow?: Slug }): Step {
  switch (kind) {
    case 'trigger':
      return { id, kind, on: o.root ? 'manual' : 'called', outputs: [] };
    case 'agent':
      return { id, kind, agent: o.agent ?? '', task: '', inputs: [], outputs: [] };
    case 'script':
      return { id, kind, script: o.script ?? '', inputs: [], outputs: [] };
    case 'check':
      return { id, kind, script: o.script ?? '' };
    case 'gate':
      return { id, kind, question: 'Go ahead?', inputs: [] };
    case 'workflow':
      return { id, kind, workflow: o.workflow ?? '' };
    case 'end':
      return { id, kind, inputs: [] };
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

const portOf = (p: EffectivePort): Port => ({ name: p.name, ...(p.artifact !== undefined ? { artifact: p.artifact } : {}) });

/** The ports a Workflow block running `nestedId` has (its Trigger's outputs in, its Ends' inputs
 *  out), as `callPorts` derives them; undefined when there is no such workflow. Nothing stores
 *  them on the block (ADR-0052). */
export function nestedPorts(doc: WorkflowFile, nestedId: Slug): { inputs: Port[]; outputs: Port[] } | undefined {
  const ports = callPorts(doc, nestedId);
  return ports ? { inputs: ports.inputs.map(portOf), outputs: ports.outputs.map(portOf) } : undefined;
}
