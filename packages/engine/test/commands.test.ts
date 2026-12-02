/** Every command, refused where its rule says so (docs/engine-spec.md §6), and the small pure helpers. */
import { describe, expect, it } from 'vitest';
import { EngineFault, asksSomething, childScope, endsWithQuestion, instId, must, parseInst, type Run } from '../src/index.js';
import { agent, planOf } from './plans.js';
import { MemLog, plainResult, present, runWith } from './support.js';

const noOutputs = { text: 'Do it.', outputs: [], checks: [], params: [] };

/** A run with one agent step that waits on the person (its output is never written). */
async function waiting(): Promise<Run> {
  const run = runWith('c1', { log: new MemLog(), workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
  await run.open();
  await run.start({ plan: planOf([agent('a')], [['a']]), versionHash: 'h', workflow: 'main' });
  await run.settled();
  return run;
}

describe('commands', () => {
  it('refuse work on a run that has not started', async () => {
    const run = runWith('c0', { log: new MemLog(), workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await run.open();
    await expect(run.answer({ item: 'ask1', answer: 'yes' })).rejects.toThrow(/has not started/);
    await expect(run.stop()).rejects.toThrow(/not running/);
    await expect(run.resume()).rejects.toThrow(/not stopped/);
  });

  it('refuse a second start, and a second open', async () => {
    const run = await waiting();
    await expect(run.start({ plan: planOf([], []), versionHash: 'h', workflow: 'main' })).rejects.toThrow(/already started/);
    await expect(run.open()).rejects.toThrow(EngineFault);
  });

  it('refuse a body that breaks the contract', async () => {
    const run = await waiting();
    await expect(run.answer({ item: '', answer: 'x' })).rejects.toThrow(/item/);
    await expect(run.retry({ inst: '' })).rejects.toThrow(/inst/);
    await expect(run.message({ inst: 'main:a', text: '' })).rejects.toThrow(/text/);
  });

  it('answer: refuses what nothing asks and what was answered; records who answered', async () => {
    const run = await waiting();
    await expect(run.answer({ item: 'nothing', answer: 'x' })).rejects.toThrow(/Nothing asks nothing/);
    const item = present([...run.state.items.values()][0], 'a question');
    await run.answer({ item: item.id, answer: 'Go on.', by: 'assaf' });
    expect(run.events.find((e) => e.type === 'Answered')).toMatchObject({ by: 'assaf' });
    await expect(run.answer({ item: item.id, answer: 'Again.' })).rejects.toThrow(/answered already/);
  });

  it('retry: refuses an unknown step and one that is not halted', async () => {
    const run = await waiting();
    await expect(run.retry({ inst: 'main:ghost' })).rejects.toThrow(/No step main:ghost/);
    await expect(run.retry({ inst: 'main:a' })).rejects.toThrow(/Only a halted step/);
  });

  it('message: refuses an agent that is not at work', async () => {
    const run = await waiting();
    await expect(run.message({ inst: 'main:a', text: 'Hello.' })).rejects.toThrow(/not working now/);
  });

  it('stop twice is one stop; resume only a stopped run; commands on an ended run are refused', async () => {
    const run = await waiting();
    await run.stop();
    await run.stop();
    expect(run.events.filter((e) => e.type === 'Stopped')).toHaveLength(1);
    await run.resume();
    await expect(run.resume()).rejects.toThrow(/not stopped/);
    const done = runWith('c2', { log: new MemLog(), workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await done.open();
    await done.start({ plan: planOf([agent('a', { brief: noOutputs })], [['a']]), versionHash: 'h', workflow: 'main' });
    await done.settled();
    expect(done.state.ended).toBeDefined();
    await expect(done.retry({ inst: 'main:a' })).rejects.toThrow(/has ended/);
    await expect(done.stop()).rejects.toThrow(/not running/);
  });

  it('a closed run refuses every command, and its workers are told to stop', async () => {
    let aborted = false;
    let turnStarted: () => void = () => undefined;
    const atWork = new Promise<void>((r) => {
      turnStarted = r;
    });
    const run = runWith('c3', {
      log: new MemLog(),
      workers: {
        perform: (i, ctx) =>
          i.kind === 'turn'
            ? new Promise((_, reject) => {
                turnStarted();
                ctx.signal.addEventListener('abort', () => {
                  aborted = true;
                  reject(new Error('stopped'));
                });
              })
            : Promise.resolve(plainResult(i)),
      },
    });
    await run.open();
    await run.start({ plan: planOf([agent('a', { brief: noOutputs })], [['a']]), versionHash: 'h', workflow: 'main' });
    await atWork;
    run.close();
    await run.settled();
    expect(aborted).toBe(true);
    await expect(run.stop()).rejects.toThrow(/no longer runs/);
  });

  it('a worker that fails with no message is named as failing', async () => {
    const run = runWith('c4', {
      log: new MemLog(),
      workers: {
        perform: (i) => (i.kind === 'turn' ? Promise.reject(new Error('')) : Promise.resolve(plainResult(i))),
      },
    });
    await run.open();
    await run.start({ plan: planOf([agent('a', { brief: noOutputs })], [['a']]), versionHash: 'h', workflow: 'main' });
    await run.settled();
    expect(run.state.insts.get('main:a')?.halt?.why).toBe('The worker failed: Error');
  });

  it('a log whose plan no longer holds is a fault on open', async () => {
    const log = new MemLog();
    const run = runWith('c5', { log, workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await run.open();
    await run.start({ plan: planOf([], []), versionHash: 'h', workflow: 'main' });
    await run.settled();
    const first = present(log.of('c5')[0], 'the first line');
    if (first.type === 'RunStarted') first.plan.workflows['main']?.stages.push(['ghost']);
    await expect(runWith('c5', { log, workers: { perform: (i) => Promise.resolve(plainResult(i)) } }).open()).rejects.toThrow(/plan in its log does not hold/);
  });

  it('a log that starts the run twice is a fault on open', async () => {
    const log = new MemLog();
    const run = runWith('c6', { log, workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await run.open();
    await run.start({ plan: planOf([], []), versionHash: 'h', workflow: 'main' });
    await run.settled();
    const lines = log.of('c6');
    const first = present(lines[0], 'the first line');
    log.runs.set('c6', [first, { ...first, seq: 2 }]);
    await expect(runWith('c6', { log, workers: { perform: (i) => Promise.resolve(plainResult(i)) } }).open()).rejects.toThrow(/starts the run a second time/);
  });
});

describe('helpers', () => {
  it('ids: round trip, and refuse what is not an id', () => {
    expect(parseInst(instId('main/b#2', 'x', 3))).toEqual({ scope: 'main/b#2', step: 'x', n: 3 });
    expect(childScope('main:b', 2)).toBe('main/b#2');
    expect(() => instId('main', 'a b')).toThrow(/Not a step id/);
    expect(() => parseInst('main')).toThrow(/Not an instance id/);
    expect(() => parseInst('main:a b')).toThrow(/Not an instance id/);
  });
  it('must: the value, or a fault naming what is missing', () => {
    expect(must(0, 'r', 'zero')).toBe(0);
    expect(() => must<string>(undefined, '', 'the thing')).toThrow('Engine fault in run (not started): the thing is missing.');
  });
  it('reads a question at the end, after a list of choices, or among the last paragraphs (E3)', () => {
    expect(endsWithQuestion(undefined)).toBe(false);
    expect(endsWithQuestion('Done.')).toBe(false);
    expect(endsWithQuestion('Which one do you want?')).toBe(true);
    expect(endsWithQuestion('Which one?\n\n- A\n- B')).toBe(true);
    expect(endsWithQuestion('Done.\n\n- A\n- B')).toBe(false);
    expect(endsWithQuestion('Pick one?\n1. A\n2. B\n   more about B')).toBe(true);
    expect(asksSomething('Is this right? I went on anyway.\n\nAll done.')).toBe(true);
    expect(asksSomething(undefined)).toBe(false);
  });
});
