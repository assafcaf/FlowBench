/**
 * Graph of one workflow (shared by validate and compile). Edges only join steps that exist.
 * Starting connections = handoff, dispatch, after: they decide when a step can start and
 * define the stages. Loop connections are kept aside; message connections never start a step.
 */
import type { Connection, ConnectionKind, Slug, Step, Workflow } from '@flowbench/schema';
import { must } from '../fault.js';

export const STARTING_KINDS: readonly ConnectionKind[] = ['handoff', 'dispatch', 'after'];
/** Kinds that put their sender before their receiver: the starting kinds and messages (a note
 *  in the receiver's inbox is sent before it reads it). Loops point back, so they are left out. */
export const ORDERING_KINDS: readonly ConnectionKind[] = [...STARTING_KINDS, 'message'];
export const isStarting = (c: Connection): boolean => STARTING_KINDS.includes(c.kind);

export interface WorkflowGraph {
  wf: Workflow;
  /** First step with each id, in file order. */
  steps: Step[];
  byId: Map<Slug, Step>;
  /** File order index of each step id. */
  order: Map<Slug, number>;
  /** Starting connections by source / target step. */
  succ: Map<Slug, Connection[]>;
  pred: Map<Slug, Connection[]>;
  loops: Connection[];
  messages: Connection[];
}

export function buildGraph(wf: Workflow): WorkflowGraph {
  const byId = new Map<Slug, Step>();
  const order = new Map<Slug, number>();
  const steps: Step[] = [];
  wf.steps.forEach((s) => {
    if (byId.has(s.id)) return;
    byId.set(s.id, s);
    order.set(s.id, steps.length);
    steps.push(s);
  });
  const succ = new Map<Slug, Connection[]>(steps.map((s) => [s.id, []]));
  const pred = new Map<Slug, Connection[]>(steps.map((s) => [s.id, []]));
  const loops: Connection[] = [];
  const messages: Connection[] = [];
  for (const c of wf.connections) {
    if (!byId.has(c.from.step) || !byId.has(c.to.step)) continue;
    if (c.kind === 'loop') loops.push(c);
    else if (c.kind === 'message') messages.push(c);
    else {
      must(succ.get(c.from.step), 'succ.get(c.from.step)').push(c);
      must(pred.get(c.to.step), 'pred.get(c.to.step)').push(c);
    }
  }
  return { wf, steps, byId, order, succ, pred, loops, messages };
}

export interface Stages {
  /** Steps per stage, each stage in file order. */
  stages: Slug[][];
  stageOf: Map<Slug, number>;
  /** Topological order (Kahn, ties broken by file order). */
  topo: Slug[];
  /** Steps on or behind a cycle of starting connections: not placed. */
  cyclic: Slug[];
}

/**
 * Kahn's topological sort over starting connections, ties broken by step order.
 * stage(trigger) = 0; stage(s) = 1 + max(stage(pred)); a non-trigger without predecessors is 0.
 */
export function stagesOf(g: WorkflowGraph): Stages {
  const indeg = new Map<Slug, number>(g.steps.map((s) => [s.id, must(g.pred.get(s.id), 'g.pred.get(s.id)').length]));
  const ready: Slug[] = g.steps.filter((s) => indeg.get(s.id) === 0).map((s) => s.id);
  const byOrder = (a: Slug, b: Slug) => must(g.order.get(a), 'g.order.get(a)') - must(g.order.get(b), 'g.order.get(b)');
  const stageOf = new Map<Slug, number>();
  const topo: Slug[] = [];
  while (ready.length) {
    ready.sort(byOrder);
    const id = must(ready.shift(), 'ready.shift()');
    topo.push(id);
    const step = must(g.byId.get(id), 'g.byId.get(id)');
    const preds = must(g.pred.get(id), 'g.pred.get(id)');
    const stage = step.kind === 'trigger' || preds.length === 0 ? 0 : 1 + Math.max(...preds.map((c) => stageOf.get(c.from.step) ?? 0));
    stageOf.set(id, stage);
    for (const c of must(g.succ.get(id), 'g.succ.get(id)')) {
      const n = must(indeg.get(c.to.step), 'indeg.get(c.to.step)') - 1;
      indeg.set(c.to.step, n);
      if (n === 0) ready.push(c.to.step);
    }
  }
  const stages: Slug[][] = [];
  for (const id of topo) (stages[must(stageOf.get(id), 'stageOf.get(id)')] ??= []).push(id);
  for (let i = 0; i < stages.length; i++) stages[i] = (stages[i] ?? []).sort(byOrder);
  const cyclic = g.steps.filter((s) => !stageOf.has(s.id)).map((s) => s.id);
  return { stages: stages.filter((s) => s.length), stageOf, topo, cyclic };
}

export interface Cycle {
  /** Steps along the cycle, starting at the earliest in file order (not repeated at the end). */
  path: Slug[];
  /** The connection that closes the cycle (last step → first step). */
  closing: Connection;
}

/** One cycle per strongly connected component of starting connections (Tarjan). */
export function cyclesOf(g: WorkflowGraph): Cycle[] {
  let index = 0;
  const idx = new Map<Slug, number>();
  const low = new Map<Slug, number>();
  const onStack = new Set<Slug>();
  const stack: Slug[] = [];
  const sccs: Slug[][] = [];
  const strong = (v: Slug) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const c of must(g.succ.get(v), 'g.succ.get(v)')) {
      const w = c.to.step;
      if (!idx.has(w)) {
        strong(w);
        low.set(v, Math.min(must(low.get(v), 'low.get(v)'), must(low.get(w), 'low.get(w)')));
      } else if (onStack.has(w)) low.set(v, Math.min(must(low.get(v), 'low.get(v)'), must(idx.get(w), 'idx.get(w)')));
    }
    if (low.get(v) === idx.get(v)) {
      const scc: Slug[] = [];
      let w: Slug;
      do {
        w = must(stack.pop(), 'stack.pop()');
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      sccs.push(scc);
    }
  };
  for (const s of g.steps) if (!idx.has(s.id)) strong(s.id);

  const cycles: Cycle[] = [];
  for (const scc of sccs) {
    const members = new Set(scc);
    const self = scc.length === 1 ? must(g.succ.get(must(scc[0], 'scc[0]')), 'g.succ.get(scc[0])').find((c) => c.to.step === scc[0]) : undefined;
    if (scc.length === 1 && !self) continue;
    const start = must([...scc].sort((a, b) => must(g.order.get(a), 'g.order.get(a)') - must(g.order.get(b), 'g.order.get(b)'))[0], '[...scc].sort((a, b) => g.order.get(a) - g.order.get(b))[0]');
    if (self) {
      cycles.push({ path: [start], closing: self });
      continue;
    }
    // BFS inside the component from start back to start: shortest cycle through start.
    const prev = new Map<Slug, Connection>();
    const queue: Slug[] = [start];
    let closing: Connection | undefined;
    while (queue.length && !closing) {
      const v = must(queue.shift(), 'queue.shift()');
      const outs = [...must(g.succ.get(v), 'g.succ.get(v)')].sort((a, b) => must(g.order.get(a.to.step), 'g.order.get(a.to.step)') - must(g.order.get(b.to.step), 'g.order.get(b.to.step)'));
      for (const c of outs) {
        if (!members.has(c.to.step)) continue;
        if (c.to.step === start) {
          closing = c;
          break;
        }
        if (!prev.has(c.to.step)) {
          prev.set(c.to.step, c);
          queue.push(c.to.step);
        }
      }
    }
    if (!closing) continue;
    const path: Slug[] = [];
    for (let v: Slug | undefined = closing.from.step; v !== undefined && v !== start; v = prev.get(v)?.from.step) path.unshift(v);
    path.unshift(start);
    cycles.push({ path, closing });
  }
  return cycles.sort((a, b) => must(g.order.get(must(a.path[0], 'a.path[0]')), 'g.order.get(a.path[0])') - must(g.order.get(must(b.path[0], 'b.path[0]')), 'g.order.get(b.path[0])'));
}

/** The step-to-step moves that connections of the given kinds make. A loop moves twice: back to its
 *  target while tries remain, and from its source to `onExhausted` when they run out. */
function movesOf(g: WorkflowGraph, kinds: readonly ConnectionKind[]): { from: Slug; to: Slug }[] {
  const moves: { from: Slug; to: Slug }[] = [];
  for (const c of g.wf.connections) {
    if (!kinds.includes(c.kind) || !g.byId.has(c.from.step)) continue;
    if (g.byId.has(c.to.step)) moves.push({ from: c.from.step, to: c.to.step });
    if (c.kind === 'loop' && c.onExhausted !== undefined && g.byId.has(c.onExhausted)) moves.push({ from: c.from.step, to: c.onExhausted });
  }
  return moves;
}

/** Steps reachable from `from` (inclusive) over connections of the given kinds (a loop includes its `onExhausted`). */
export function reachable(g: WorkflowGraph, from: Slug[], kinds: readonly ConnectionKind[]): Set<Slug> {
  const seen = new Set<Slug>(from.filter((id) => g.byId.has(id)));
  const queue = [...seen];
  const moves = movesOf(g, kinds);
  while (queue.length) {
    const v = must(queue.shift(), 'queue.shift()');
    for (const m of moves) {
      if (m.from === v && !seen.has(m.to)) {
        seen.add(m.to);
        queue.push(m.to);
      }
    }
  }
  return seen;
}

/** Steps that can reach any of `to` (inclusive) over connections of the given kinds (a loop includes its `onExhausted`). */
export function reaching(g: WorkflowGraph, to: Slug[], kinds: readonly ConnectionKind[]): Set<Slug> {
  const seen = new Set<Slug>(to.filter((id) => g.byId.has(id)));
  const queue = [...seen];
  const moves = movesOf(g, kinds);
  while (queue.length) {
    const v = must(queue.shift(), 'queue.shift()');
    for (const m of moves) {
      if (m.to === v && !seen.has(m.from)) {
        seen.add(m.from);
        queue.push(m.from);
      }
    }
  }
  return seen;
}

/** Steps strictly after `id` over starting connections. */
export function downstreamOf(g: WorkflowGraph, id: Slug): Set<Slug> {
  const after = new Set<Slug>();
  const queue = (g.succ.get(id) ?? []).map((c) => c.to.step);
  while (queue.length) {
    const v = must(queue.shift(), 'queue.shift()');
    if (after.has(v)) continue;
    after.add(v);
    for (const c of must(g.succ.get(v), 'g.succ.get(v)')) queue.push(c.to.step);
  }
  return after;
}

/**
 * Local dispatch depth: 0 for steps run by the orchestrator (triggers, scripts, checks, gates,
 * workflow blocks reached by handoff, agent steps reached by handoff/after); a dispatch target
 * is 1 + the depth of its deepest dispatch source. Steps on a cycle count as 0.
 */
export function localDepths(g: WorkflowGraph, st: Stages = stagesOf(g)): Map<Slug, number> {
  const depth = new Map<Slug, number>();
  for (const id of [...st.topo, ...st.cyclic]) {
    let d = 0;
    for (const c of must(g.pred.get(id), 'g.pred.get(id)')) if (c.kind === 'dispatch') d = Math.max(d, (depth.get(c.from.step) ?? 0) + 1);
    depth.set(id, d);
  }
  return depth;
}
