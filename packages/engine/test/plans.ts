/** Small run plans for engine tests, built the way the compiler builds them. */
import type { PlanAgent, PlanStep, PlanWf, RunPlanContract as RunPlan } from '@flowbench/contracts';

/** An agent step; run per item, its default brief names its item (`{line}`) and each item writes its own output. */
export const agent = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => ({
  id,
  key: `main.${id}`,
  name: id,
  kind: 'agent',
  agent: `a-${id}`,
  me: id,
  canAsk: false,
  worktree: false,
  commit: false,
  brief: extra.items ? { text: `Do ${id}: {line}.`, outputs: [`out/${id}-{item}.md`], checks: [], params: [] } : { text: `Do ${id}.`, outputs: [`out/${id}.md`], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

/** An agent step that may ask the person: it asks only by writing its question file, `out/<id>.q.md` (decision E3). */
export const asking = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => agent(id, { canAsk: true, brief: { text: `Do ${id}.`, outputs: [`out/${id}.md`], checks: [], params: [], question: `out/${id}.q.md` }, ...extra });

export function planOf(steps: PlanStep[], stages: string[][], more: Record<string, PlanWf> = {}): RunPlan {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true }, ...more }, entries: [{ command: 'go', workflow: 'main', trigger: 'start' }] };
}

