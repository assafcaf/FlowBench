/** Small hand-written engine logs, as the engine writes them, for the runs client's tests. */
import type { EngineEvent, EngineEventBody, PlanAgent, PlanStep, RunPlanContract } from '@flowbench/contracts';

export const agent = (id: string, extra: Partial<PlanAgent> = {}): PlanAgent => ({
  id,
  key: `main.${id}`,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  kind: 'agent',
  agent: `a-${id}`,
  me: id,
  canAsk: false,
  worktree: false,
  commit: false,
  brief: { text: `Do ${id}.`, outputs: [`.work/runs/{run}/${id}.md`], checks: [], params: [] },
  talksTo: [],
  ...extra,
});

export function planOf(steps: PlanStep[], stages: string[][]): RunPlanContract {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Feature', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true } }, entries: [{ command: 'feature', workflow: 'main', trigger: 'start' }] };
}

const AT0 = Date.UTC(2026, 0, 1, 9);

/** Events with seq 1, 2, … a minute apart. */
export function logOf(bodies: EngineEventBody[]): EngineEvent[] {
  return bodies.map((b, i) => ({ ...b, seq: i + 1, at: new Date(AT0 + i * 60_000).toISOString() }));
}

export function started(plan: RunPlanContract, inputs: Record<string, string> = {}): EngineEventBody {
  return { type: 'RunStarted', contract: 'engine/1.0', runId: 'r1', plan, project: 'p1', versionHash: 'h1', harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'shop', base: 'a'.repeat(40), branch: 'flowbench/r1' }, bindings: [], workflow: 'main', inputs, params: {}, secrets: {} };
}
