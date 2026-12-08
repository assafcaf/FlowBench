/**
 * FLOW-126: after a restart, a copy whose start fails is asked again at once, forever (QA grill
 * run, 2026-12-07: 341 failures in 10 s). A failing effect halts its step once, with its one way
 * on (ADR-0051); the engine never asks for it again on its own (ADR-0018).
 */
import type { EffectInput, EffectResult, EngineEvent, PlanWf } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { haltActions } from '../src/state.js';
import { MemLog, PIN, haltOf, plainResult, present, runWith } from './support.js';
import { agent, planOf } from './plans.js';

const SLICES = 11;
const AT_ONCE = 6;

/** One slice: a nested workflow whose agent works in its own worktree. */
const slice: PlanWf = {
  id: 'slice',
  name: 'Slice',
  stages: [['in'], ['build'], ['fin']],
  steps: {
    in: { id: 'in', key: 'slice.in', name: 'In', kind: 'trigger' },
    build: { ...agent('build', { worktree: true }), key: 'slice.build', brief: { text: 'Build your slice.', outputs: ['.work/runs/{run}/copies/{copy}/done.md'], checks: [], params: [] } },
    fin: { id: 'fin', key: 'slice.fin', name: 'Fin', kind: 'end', result: 'success' },
  },
  isRoot: false,
};

/** A run of `SLICES` copies, `AT_ONCE` at a time, each with its own item file (the copy's start, a `files` effect). */
const PLAN = planOf(
  [
    {
      id: 'each',
      key: 'main.each',
      name: 'Each slice',
      kind: 'workflow',
      workflow: 'slice',
      copyIn: [],
      copies: { runner: 'r', me: 'each-<n>', skill: 'slice', items: { list: '.work/runs/{run}/slices.md', max: AT_ONCE, first: false }, own: '.work/runs/{run}/copies/{copy}/slice.md', max: AT_ONCE, first: false, gather: [] },
    },
  ],
  [['each']],
  { slice },
);

/** Lets the engine's promises run until `done` holds (a bounded number of turns of the loop, never a wait on time). */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !done(); i++) await new Promise<void>((r) => setImmediate(r));
  expect(done()).toBe(true);
}

const count = (evs: readonly EngineEvent[], type: EngineEvent['type']) => evs.filter((e) => e.type === type).length;

/** The QA run's shape: six slices at work when the machine went down; after it, every effect fails (the checkout is off the run branch). */
async function crashedThenFailing(): Promise<{ log: MemLog; asked: () => number; run: ReturnType<typeof runWith> }> {
  const log = new MemLog();
  const turns: string[] = [];
  const first = runWith('r1', {
    log,
    workers: {
      perform: (i: EffectInput): Promise<EffectResult> => {
        if (i.kind === 'list') return Promise.resolve({ kind: 'list', lines: Array.from({ length: SLICES }, (_, n) => `- slice ${String(n + 1)}`) });
        if (i.kind === 'turn') {
          turns.push(i.inst);
          // at work when the machine goes down
          return new Promise<EffectResult>(() => undefined);
        }
        return Promise.resolve(plainResult(i));
      },
    },
  });
  await first.start({ plan: PLAN, ...PIN, workflow: 'main' });
  await until(() => turns.length === AT_ONCE);
  first.close();
  // after the restart, the run's place cannot be made: every effect fails, at once, the same way
  let asked = 0;
  const run = runWith('r1', {
    log,
    workers: {
      perform: (): Promise<EffectResult> => {
        asked++;
        // a guard for this test only: past this, the engine is looping (the bug), so the worker goes quiet
        if (asked > 200) return new Promise<EffectResult>(() => undefined);
        return Promise.reject(new Error('The run checkout is there but is on topic-x, not the run branch flowbench/run.'));
      },
    },
  });
  await run.open();
  return { log, asked: () => asked, run };
}

describe('a failing effect halts its step once (FLOW-126)', () => {
  it('after a restart, each new copy whose start fails halts once, and nothing is asked for again', async () => {
    const { log, asked, run } = await crashedThenFailing();
    const evs = () => log.of('r1');
    await until(() => run.state.insts.size > 0 && [...run.state.insts.values()].filter((st) => st.status === 'halted').length === SLICES);
    // the six slices at work halt as the crash left them; the five that start after it fail once each
    expect(asked()).toBe(SLICES - AT_ONCE);
    expect(count(evs(), 'EffectFailed')).toBe(SLICES - AT_ONCE);
    const halts = evs().flatMap((e) => (e.type === 'Halted' ? [{ inst: e.inst, kind: e.kind }] : []));
    expect(halts.filter((h) => h.kind === 'crash')).toHaveLength(AT_ONCE);
    const failed = halts.filter((h) => h.kind === 'worker');
    expect(failed.map((h) => h.inst).sort()).toEqual(Array.from({ length: SLICES - AT_ONCE }, (_, n) => `main:each#${String(AT_ONCE + n + 1)}`).sort());
    // each says what failed, in the worker's words, with its one way on
    const st = run.state.insts.get('main:each#7');
    expect(st?.halt?.why).toContain('not the run branch');
    expect(haltActions(run.state, present(st, 'slice 7'))).toEqual([{ action: 'retry', note: 'none' }]);
    run.close();
  });

  it('Retry asks for the failed start once more, and a second failure halts it again', async () => {
    const { log, asked, run } = await crashedThenFailing();
    await until(() => [...run.state.insts.values()].filter((st) => st.status === 'halted').length === SLICES);
    const before = asked();
    await run.resumeHalt({ halt: haltOf(run.state, 'main:each#7'), action: 'retry' });
    await until(() => run.state.insts.get('main:each#7')?.status === 'halted');
    expect(asked()).toBe(before + 1);
    expect(count(log.of('r1'), 'EffectFailed')).toBe(SLICES - AT_ONCE + 1);
    run.close();
  });
});
