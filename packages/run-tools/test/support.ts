/** Real run logs for the run tools' tests: the engine runs a plan with a fan-out whose turns wait until released. */
import type { EffectInput, EffectResult, EngineEvent, PlanAgent, PlanStep, PlanWf, RunPlanContract } from '@flowbench/contracts';
import { Run, type LogStore } from '@flowbench/engine';

/** Errors the engine reported outside a command; a test expects none. */
export const errors: unknown[] = [];

class MemLog implements LogStore {
  readonly lines: EngineEvent[] = [];
  load(): Promise<EngineEvent[]> {
    return Promise.resolve(structuredClone(this.lines));
  }
  append(_id: string, evs: readonly EngineEvent[]): Promise<void> {
    this.lines.push(...structuredClone(evs));
    return Promise.resolve();
  }
}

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

export function planOf(steps: PlanStep[], stages: string[][], more: Record<string, PlanWf> = {}): RunPlanContract {
  const all: Record<string, PlanStep> = { start: { id: 'start', key: 'main.start', name: 'Start', kind: 'trigger' }, end: { id: 'end', key: 'main.end', name: 'End', kind: 'end', result: 'success' } };
  for (const s of steps) all[s.id] = s;
  return { format: 'flowbench.runplan/v1', workflows: { main: { id: 'main', name: 'Main', stages: [['start'], ...stages, ['end']], steps: all, isRoot: true }, ...more }, entries: [{ command: 'go', workflow: 'main', trigger: 'start' }] };
}

export const PIN = { project: 'p1', versionHash: 'h', harness: `sha256:${'0'.repeat(64)}`, place: { repo: 'repo', base: 'a'.repeat(40), branch: 'flowbench/run' } } as const;

/** Every other effect, done as asked: nothing written, everything passes. */
function plain(i: Exclude<EffectInput, { kind: 'list' | 'turn' }>): EffectResult {
  switch (i.kind) {
    case 'commit':
      return { kind: 'commit' };
    case 'worktree':
      return { kind: 'worktree', dir: `/wt/${i.inst}`, branch: `b/${i.inst}` };
    case 'snapshot':
      return { kind: 'snapshot', hashes: Object.fromEntries(i.paths.map((p) => [p, null])) };
    case 'check':
      return { kind: 'check', passed: true, output: '' };
    case 'script':
      return { kind: 'script', passed: true, output: '' };
    case 'files':
      return { kind: 'files' };
    case 'save':
      return { kind: 'save', branch: `b/${i.inst}` };
    case 'integrate':
      return { kind: 'integrate', ok: true };
    case 'gather':
      return { kind: 'gather', ok: true };
    case 'work':
      return { kind: 'work', dirty: 0 };
    case 'deliver':
      return { kind: 'deliver', delivered: true };
  }
}

/** A started run of `plan` whose list answers `lines` and whose turns wait; `release` lets them end. */
export async function heldRun(plan: RunPlanContract, lines: string[]): Promise<{ run: Run; release: () => void }> {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  let t = Date.UTC(2026, 11, 7);
  const run = new Run('run-1', {
    log: new MemLog(),
    now: () => new Date((t += 1000)).toISOString(),
    onError: (_r, e) => {
      errors.push(e);
    },
    workers: {
      perform: async (i: EffectInput): Promise<EffectResult> => {
        if (i.kind === 'list') return { kind: 'list', lines };
        if (i.kind === 'turn') {
          await gate;
          return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((p) => [p, 'h1'])) };
        }
        return plain(i);
      },
    },
  });
  await run.open();
  await run.start({ plan, ...PIN, workflow: 'main' });
  for (let i = 0; i < 1000 && ![...run.state.insts.values()].some((s) => s.status === 'working'); i++) await new Promise<void>((r) => setImmediate(r));
  return {
    run,
    release: () => {
      open();
    },
  };
}
