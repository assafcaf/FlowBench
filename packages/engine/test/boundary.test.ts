/**
 * The engine's edges (engineering standard R4, R5, R6): every input from outside is proven before
 * it is used, every bound is a fault when reached, and nothing is shared with a caller.
 */
import { checkEvent, type EffectInput, type EffectResult, type EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { EngineFault, type Workers } from '../src/index.js';
import { agent, planOf } from './plans.js';
import { MemLog, plainResult, reported, runWith } from './support.js';

/** Workers that answer every effect at once with `answer`, else a plain valid result. */
function workers(answer: (i: EffectInput) => unknown = () => undefined, seen: EffectInput[] = []): Workers {
  return {
    perform: (i) => {
      seen.push(i);
      const own = answer(i);
      return Promise.resolve((own ?? plainResult(i)) as EffectResult);
    },
  };
}

describe('the run plan is proven at the start', () => {
  it('refuses a plan of the wrong shape, naming where', async () => {
    const run = runWith('b1', { log: new MemLog(), workers: workers() });
    await run.open();
    const plan = planOf([agent('a')], [['a']]);
    const bad = structuredClone(plan) as unknown as { workflows: { main: { steps: { a: { canAsk: unknown } } } } };
    bad.workflows.main.steps.a.canAsk = 'yes';
    // what a client could send over the wire: the type says a plan, the bytes say otherwise
    await expect(run.start({ plan: bad as unknown as typeof plan, versionHash: 'h', workflow: 'main' })).rejects.toThrow(/workflows\.main\.steps\.a\.canAsk/);
    expect(run.events).toEqual([]);
  });

  it('refuses a plan whose references point nowhere', async () => {
    const plan = planOf([agent('a')], [['a'], ['ghost']]);
    const run = runWith('b2', { log: new MemLog(), workers: workers() });
    await run.open();
    await expect(run.start({ plan, versionHash: 'h', workflow: 'main' })).rejects.toThrow(/stages name ghost/);
  });

  it('refuses a group of at most 0 at once instead of treating it as 1 (bound B2)', async () => {
    const plan = planOf([agent('a', { items: { list: 'items.md', max: 0, first: false } })], [['a']]);
    const run = runWith('b3', { log: new MemLog(), workers: workers() });
    await run.open();
    await expect(run.start({ plan, versionHash: 'h', workflow: 'main' })).rejects.toThrow(/max/);
  });

  it('refuses to start a workflow the plan does not have', async () => {
    const run = runWith('b4', { log: new MemLog(), workers: workers() });
    await run.open();
    await expect(run.start({ plan: planOf([], []), versionHash: 'h', workflow: 'other' })).rejects.toThrow(/other is not in the plan/);
  });

  it('keeps its own copy of the plan: changing the caller\'s object later changes nothing (E12)', async () => {
    const plan = planOf([agent('a', { brief: { text: 'Do a.', outputs: [], checks: [], params: [] } })], [['a']]);
    const seen: EffectInput[] = [];
    const log = new MemLog();
    const run = runWith('b5', { log, workers: workers(() => undefined, seen) });
    await run.open();
    await run.start({ plan, versionHash: 'h', workflow: 'main' });
    const a = plan.workflows['main']?.steps['a'];
    if (a?.kind !== 'agent') throw new Error('the test plan has no agent a');
    a.brief.text = 'Something else.';
    await run.settled();
    const turn = seen.find((i) => i.kind === 'turn');
    expect(turn?.kind === 'turn' ? turn.prompt : undefined).toBe('Do a.');
  });
});

describe('the log is proven when it is read back', () => {
  async function started(): Promise<MemLog> {
    const log = new MemLog();
    const run = runWith('l1', { log, workers: workers() });
    await run.open();
    await run.start({ plan: planOf([], []), versionHash: 'h', workflow: 'main' });
    await run.settled();
    return log;
  }

  it('a line that is not an event is a fault, never folded', async () => {
    const log = await started();
    const lines = log.of('l1');
    (lines[1] as unknown as Record<string, unknown>)['type'] = 'Nonsense';
    await expect(runWith('l1', { log, workers: workers() }).open()).rejects.toThrow(EngineFault);
  });

  it('a gap in seq is a fault', async () => {
    const log = await started();
    log.runs.set('l1', log.of('l1').filter((e) => e.seq !== 2));
    await expect(runWith('l1', { log, workers: workers() }).open()).rejects.toThrow(/has seq 3/);
  });

  it('a log that does not start with RunStarted is a fault', async () => {
    const log = await started();
    log.runs.set(
      'l1',
      log
        .of('l1')
        .slice(1)
        .map((e: EngineEvent, i) => ({ ...e, seq: i + 1 })),
    );
    await expect(runWith('l1', { log, workers: workers() }).open()).rejects.toThrow(/not RunStarted/);
  });
});

describe('a worker\'s answers are proven', () => {
  it('a result of the wrong kind is recorded as the effect failing, and the step halts', async () => {
    const plan = planOf([agent('a')], [['a']]);
    const run = runWith('w1', { log: new MemLog(), workers: workers((i) => (i.kind === 'snapshot' ? { kind: 'commit' } : undefined)) });
    await run.open();
    await run.start({ plan, versionHash: 'h', workflow: 'main' });
    await run.settled();
    const failed = run.events.find((e) => e.type === 'EffectFailed');
    expect(failed?.type === 'EffectFailed' ? failed.error : '').toMatch(/snapshot effect was answered with a commit result/);
    expect(run.state.insts.get('main:a')?.status).toBe('halted');
  });

  it('a result missing a field is recorded as the effect failing', async () => {
    const plan = planOf([agent('a', { worktree: true })], [['a']]);
    const run = runWith('w2', { log: new MemLog(), workers: workers((i) => (i.kind === 'worktree' ? { kind: 'worktree', dir: '/wt' } : undefined)) });
    await run.open();
    await run.start({ plan, versionHash: 'h', workflow: 'main' });
    await run.settled();
    expect(run.events.some((e) => e.type === 'EffectFailed' && /broke its contract/.test(e.error))).toBe(true);
  });

  it('a report that breaks the contract is refused to the worker, and nothing is recorded', async () => {
    const plan = planOf([agent('a', { brief: { text: 'Do a.', outputs: [], checks: [], params: [] } })], [['a']]);
    let refused = '';
    const run = runWith('w3', {
      log: new MemLog(),
      workers: {
        perform: (i, ctx) => {
          if (i.kind === 'turn') {
            try {
              ctx.progress({ kind: 'usage', used: -1 });
            } catch (e) {
              refused = e instanceof Error ? e.message : String(e);
            }
          }
          return Promise.resolve(plainResult(i));
        },
      },
    });
    await run.open();
    await run.start({ plan, versionHash: 'h', workflow: 'main' });
    await run.settled();
    expect(refused).not.toBe('');
    expect(run.events.some((e) => e.type === 'EffectProgress')).toBe(false);
  });

  it('a turn is told what each capability it needs is, and whether it is optional', async () => {
    const plan = planOf([agent('a', { needs: [{ capability: 'tracker', optional: true }], brief: { text: 'Do a.', outputs: [], checks: [], params: [] } })], [['a']]);
    const seen: EffectInput[] = [];
    const run = runWith('w4', { log: new MemLog(), workers: workers(() => undefined, seen) });
    await run.open();
    await run.start({ plan, versionHash: 'h', workflow: 'main' });
    await run.settled();
    const turn = seen.find((i) => i.kind === 'turn');
    expect(turn?.kind === 'turn' ? turn.needs : undefined).toEqual([{ capability: 'tracker', optional: true }]);
  });
});

describe('bounds are faults, never silent stops (R5)', () => {
  it('a pump that reaches its bound records RunFaulted and reports it', async () => {
    const plan = planOf([agent('a')], [['a']]);
    const log = new MemLog();
    const run = runWith('f1', { log, workers: workers(), actionBound: { base: 1, perUnit: 0 } });
    await run.open();
    await expect(run.start({ plan, versionHash: 'h', workflow: 'main' })).rejects.toThrow(EngineFault);
    expect(run.state.faulted).toMatch(/1 actions without coming to rest/);
    expect(run.events.at(-1)?.type).toBe('RunFaulted');
    // the log ends with the fault, and the run opens again as faulted: nothing moves it on
    expect(checkEvent(log.of('f1').at(-1)).ok).toBe(true);
    await expect(run.stop()).rejects.toThrow(/engine fault/);
    expect(run.live).toBe(false);
    const again = runWith('f1', { log, workers: workers() });
    await again.open();
    expect(again.state.faulted).toMatch(/without coming to rest/);
    await expect(again.answer({ item: 'x', answer: 'y' })).rejects.toThrow(/engine fault/);
    expect(reported).toEqual([]);
  });
});
