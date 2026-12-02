/** Small run plans for engine tests, built the way the compiler builds them. */
import type { PlanAgent, PlanStep, PlanWf, RunPlanContract as RunPlan } from '@flowbench/contracts';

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
  brief: { text: `Do ${id}.`, outputs: [`out/${id}-{item}.md`], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

export function planOf(steps: PlanStep[], stages: string[][], more: Record<string, PlanWf> = {}): RunPlan {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true }, ...more }, entries: [{ command: 'go', workflow: 'main', trigger: 'start' }] };
}

