/**
 * splitWorkflow: the fix of C26 "more than one Trigger". Pure: returns a new file, never
 * changes the one passed in.
 *
 * The chosen Trigger and the steps reachable only from it (over starting connections and
 * loops) move into a new workflow, with the connections among them. The Trigger keeps its id,
 * `on` and `command`, so its slash command stays the same. The new workflow's id and name come
 * from the Trigger ("Setup" → id "setup", made unique).
 *
 * Shared steps (reachable from this Trigger and from another one) stay in the original:
 *   - a shared End is copied into the new workflow (an End only finishes a run), keeping just
 *     the inputs the moved part feeds, and the moved connections into it point at the copy;
 *   - any other shared step stays only in the original. The connections from the moved part
 *     into it are cut and listed in `cut`, and the step in `shared`, so the caller can tell
 *     the person (the moved part then has to reach that work another way, e.g. a block).
 * Connections between the moved part and the rest that are not starting ones (messages) are
 * cut and listed too. End inputs of the original that only the moved part fed are removed.
 */
import type { Connection, EndStep, Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import { STARTING_KINDS, buildGraph, reachable, stepName } from '../graph/index.js';
import { uniqueName } from './names.js';
import { must } from '../fault.js';

export interface SplitResult {
  file: WorkflowFile;
  /** Id of the new workflow. */
  workflow: Slug;
  /** Steps that moved (the Trigger first). */
  moved: Slug[];
  /** Non-End steps both Triggers reach that the moved part leads into; they stay in the original. */
  shared: Slug[];
  /** Ends both Triggers reach, copied into the new workflow (same id). */
  copiedEnds: Slug[];
  /** Connections dropped because they crossed between the two workflows. */
  cut: Connection[];
}

const MOVING = [...STARTING_KINDS, 'loop'] as const;

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 44)
    .replace(/-+$/, '');

export function splitWorkflow(file: WorkflowFile, workflowId: Slug, triggerId: Slug): SplitResult {
  const f = structuredClone(file);
  const wf = f.workflows.find((w) => w.id === workflowId);
  if (!wf) throw new Error(`There is no workflow "${workflowId}".`);
  const trigger = wf.steps.find((s) => s.id === triggerId);
  if (!trigger || trigger.kind !== 'trigger') throw new Error(`"${triggerId}" is not a Trigger of "${wf.name}".`);
  const others = wf.steps.filter((s) => s.kind === 'trigger' && s.id !== triggerId).map((s) => s.id);
  if (!others.length) throw new Error(`"${wf.name}" has one Trigger; there is nothing to split.`);

  const g = buildGraph(wf);
  const mine = reachable(g, [triggerId], MOVING);
  const theirs = reachable(g, others, MOVING);
  const byId = new Map(wf.steps.map((s) => [s.id, s] as const));
  const movedSet = new Set([...mine].filter((id) => !theirs.has(id)));
  const sharedReached = [...mine].filter((id) => theirs.has(id));
  const copiedEnds = sharedReached.filter((id) => must(byId.get(id), 'byId.get(id)').kind === 'end');
  const endCopy = new Set(copiedEnds);
  const inNew = (id: Slug) => movedSet.has(id) || endCopy.has(id);

  const moved = wf.steps.filter((s) => movedSet.has(s.id)).map((s) => s.id);
  moved.sort((x, y) => (x === triggerId ? -1 : y === triggerId ? 1 : 0));

  const newConns: Connection[] = [];
  const keptConns: Connection[] = [];
  const cut: Connection[] = [];
  const shared = new Set<Slug>();
  for (const c of wf.connections) {
    const fromMoved = movedSet.has(c.from.step);
    const toMoved = movedSet.has(c.to.step);
    if (fromMoved && inNew(c.to.step)) newConns.push(c);
    else if (!fromMoved && !toMoved) keptConns.push(c);
    else {
      cut.push(c);
      if (fromMoved && (MOVING as readonly string[]).includes(c.kind) && byId.has(c.to.step)) shared.add(c.to.step);
    }
  }

  // Copies of shared Ends keep only the inputs the moved part feeds.
  const copySteps: Step[] = copiedEnds.map((id) => {
    const e = structuredClone(byId.get(id)) as EndStep;
    const fed = new Set(newConns.filter((c) => c.to.step === id).map((c) => c.to.port));
    if (e.inputs) e.inputs = e.inputs.filter((p) => fed.has(p.name));
    if (e.inputs && !e.inputs.length) delete e.inputs;
    return e;
  });

  // Ends of the original lose inputs only the moved part fed.
  const keptSteps = wf.steps
    .filter((s) => !movedSet.has(s.id))
    .map((s) => {
      if (s.kind !== 'end' || !s.inputs) return s;
      const fedBefore = new Set(wf.connections.filter((c) => c.to.step === s.id && movedSet.has(c.from.step)).map((c) => c.to.port));
      const fedNow = new Set(keptConns.filter((c) => c.to.step === s.id).map((c) => c.to.port));
      const inputs = s.inputs.filter((p) => !fedBefore.has(p.name) || fedNow.has(p.name));
      if (inputs.length === s.inputs.length) return s;
      const e = { ...s, inputs } as EndStep;
      if (!inputs.length) delete e.inputs;
      return e;
    });

  const taken = new Set(f.workflows.map((w) => w.id));
  // The new workflow is named after its Trigger, as the canvas shows it (ADR-0052).
  const triggerName = stepName(f, wf.id, trigger.id);
  const id = uniqueName(slugOf(triggerName) || slugOf(trigger.id) || 'workflow', taken);
  const next: Workflow = {
    id,
    name: triggerName,
    description: '',
    steps: [...wf.steps.filter((s) => movedSet.has(s.id)), ...copySteps].sort((x, y) => wf.steps.findIndex((s) => s.id === x.id) - wf.steps.findIndex((s) => s.id === y.id)),
    connections: newConns,
  };
  if (wf.layout) {
    const positions = Object.fromEntries(Object.entries(wf.layout.positions).filter(([k]) => inNew(k)));
    next.layout = { positions };
    const collapsed = wf.layout.collapsed?.filter((k) => inNew(k));
    if (collapsed?.length) next.layout.collapsed = collapsed;
    wf.layout = {
      ...wf.layout,
      positions: Object.fromEntries(Object.entries(wf.layout.positions).filter(([k]) => !movedSet.has(k))),
      ...(wf.layout.collapsed ? { collapsed: wf.layout.collapsed.filter((k) => !movedSet.has(k)) } : {}),
    };
  }
  wf.steps = keptSteps;
  wf.connections = keptConns;
  f.workflows.splice(f.workflows.indexOf(wf) + 1, 0, next);

  return { file: f, workflow: id, moved, shared: wf.steps.filter((s) => shared.has(s.id)).map((s) => s.id), copiedEnds, cut };
}
