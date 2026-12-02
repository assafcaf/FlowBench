/** Graph facts across the workflows of one file: nesting and absolute dispatch depth. */
import type { Slug, Workflow, WorkflowFile } from '@flowbench/schema';
import { buildGraph, localDepths, type WorkflowGraph } from './graph.js';
import { must } from '../fault.js';

export interface FileGraph {
  workflows: Map<Slug, Workflow>;
  graphs: Map<Slug, WorkflowGraph>;
  /** Absolute dispatch depth of each step from the main session, per workflow id. A nested
   *  workflow reached by dispatch runs in a generated runner agent, which counts one level;
   *  one reached by handoff runs inline (same depth). The deepest use wins. */
  depth: Map<Slug, Map<Slug, number>>;
}

export function fileGraph(file: WorkflowFile): FileGraph {
  const workflows = new Map<Slug, Workflow>();
  for (const w of file.workflows) if (!workflows.has(w.id)) workflows.set(w.id, w);
  const graphs = new Map<Slug, WorkflowGraph>([...workflows].map(([id, w]) => [id, buildGraph(w)]));
  const local = new Map<Slug, Map<Slug, number>>([...graphs].map(([id, g]) => [id, localDepths(g)]));
  const offset = new Map<Slug, number>();

  const visit = (id: Slug, off: number, path: Set<Slug>) => {
    if (path.has(id)) return; // C29: a workflow that contains itself
    if ((offset.get(id) ?? -1) >= off) return;
    offset.set(id, off);
    const g = graphs.get(id);
    if (!g) return;
    path.add(id);
    for (const s of g.steps) {
      if (s.kind !== 'workflow') continue;
      const d = must(local.get(id), 'local.get(id)').get(s.id) ?? 0;
      visit(s.workflow, off + d, path);
    }
    path.delete(id);
  };
  if (workflows.has(file.root)) visit(file.root, 0, new Set());
  for (const id of workflows.keys()) if (!offset.has(id)) visit(id, 0, new Set());

  const depth = new Map<Slug, Map<Slug, number>>();
  for (const [id, m] of local) {
    const off = offset.get(id) ?? 0;
    depth.set(id, new Map([...m].map(([s, d]) => [s, d + off])));
  }
  return { workflows, graphs, depth };
}

/** Workflow-containment cycles (C29): each is the list of [workflow id, block id] hops, the
 *  last block pointing back to the first workflow. One per distinct cycle, in file order. */
export function nestingCycles(file: WorkflowFile): Array<Array<{ workflow: Slug; block: Slug }>> {
  const workflows = new Map<Slug, Workflow>();
  for (const w of file.workflows) if (!workflows.has(w.id)) workflows.set(w.id, w);
  const seenKeys = new Set<string>();
  const cycles: Array<Array<{ workflow: Slug; block: Slug }>> = [];
  for (const start of workflows.keys()) {
    const stack: Array<{ workflow: Slug; block: Slug }> = [];
    const onPath = new Set<Slug>();
    const dfs = (id: Slug): boolean => {
      const w = workflows.get(id);
      if (!w) return false;
      onPath.add(id);
      for (const s of w.steps) {
        if (s.kind !== 'workflow') continue;
        stack.push({ workflow: id, block: s.id });
        if (s.workflow === start) {
          const key = [...new Set(stack.map((h) => h.workflow))].sort().join(',');
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            cycles.push([...stack]);
          }
          stack.pop();
          continue;
        }
        if (!onPath.has(s.workflow) && dfs(s.workflow)) return true;
        stack.pop();
      }
      onPath.delete(id);
      return false;
    };
    dfs(start);
  }
  return cycles;
}
