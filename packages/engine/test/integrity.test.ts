/**
 * The log stays readable, and the fold places every event (findings F2, F10, F11, F12 of the
 * 2026-12-02 design review):
 * - what the engine writes is proven by the contract it is read back with;
 * - an event the fold cannot place is a fault, never skipped, except an answer to an effect given up;
 * - a write the store refuses lets go of the run; it opens again from its log;
 * - the person's words are recorded before an agent gets them.
 */
import type { EffectInput, EffectResult, EngineEvent, EngineEventBody, PlanWf, RunPlanContract, StartRunInput } from '@flowbench/contracts';
import { ENGINE_CONTRACT, RUN_LAYOUT } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { EngineFault, expand, fold, proveEvents, type Workers } from '../src/index.js';
import { agent, asking, planOf } from './plans.js';
import { MemLog, haltOf, plainResult, present, reported, runWith, PIN } from './support.js';

const at = '2026-01-01T00:00:00.000Z';
const plan: RunPlanContract = planOf([agent('a', { brief: { text: 'Do a.', outputs: [], checks: [], params: [] } })], [['a']]);
const started: EngineEventBody = { type: 'RunStarted', contract: 'engine/1.0', runId: 'r', plan, ...PIN, place: { ...PIN.place }, bindings: [], workflow: 'main', inputs: {}, params: {}, secrets: {} };
const ready: EngineEventBody = { type: 'InstanceReady', inst: 'main:a', attempt: 1 };
const turn: EffectInput = { kind: 'turn', inst: 'main:a', agent: 'a-a', step: 'a', fresh: true, prompt: 'Do a.', outputs: [] };
const asked = (fx = 'fx3'): EngineEventBody => ({ type: 'EffectRequested', id: fx, inst: 'main:a', input: turn });
const done = (fx = 'fx3'): EngineEventBody => ({ type: 'EffectDone', id: fx, result: { kind: 'turn', stopReason: 'end_turn', last: '', hashes: {} } });
const question = (item: string): EngineEventBody => ({ type: 'AskedPerson', item, inst: 'main:a', kind: 'question', question: 'Which?', answers: [], commentOn: [], show: [] });

/** A log of these bodies, in order, as a store holds it. */
const logOf = (...bodies: EngineEventBody[]): EngineEvent[] => bodies.map((b, i) => ({ ...b, seq: i + 1, at }));

describe('the fold places every event, or faults (F10)', () => {
  const cases: Array<[string, EngineEventBody[], RegExp]> = [
    ['an event before the run started', [ready], /comes before the run started/],
    ['a second start', [started, started], /starts a run that has started/],
    ['a scope opened twice', [started, { type: 'ScopeOpened', scope: 'main', workflow: 'main' }], /opens main, which is open/],
    ['a scope opened by an unknown step', [started, { type: 'ScopeOpened', scope: 'main/x', workflow: 'main', parent: 'main:x' }], /names main:x, which is not in the run/],
    ['a step made ready in a scope that is not open', [started, { type: 'InstanceReady', inst: 'main/x:a', attempt: 1 }], /whose scope main\/x is not open/],
    ['a step skipped in a scope that is not open', [started, { type: 'StepSkipped', inst: 'main/x:a' }], /whose scope main\/x is not open/],
    ['a step made ready twice', [started, ready, ready], /makes main:a ready, which is in the run already/],
    ['a wait for a place by an unknown step', [started, { type: 'WaitingForSlot', inst: 'main:a', group: 'g', max: 1 }], /names main:a, which is not in the run/],
    ['a place taken by an unknown step', [started, { type: 'SlotTaken', inst: 'main:a', group: 'g' }], /not in the run/],
    ['a place given by an unknown step', [started, { type: 'SlotGiven', inst: 'main:a', group: 'g' }], /not in the run/],
    ['an effect asked twice', [started, ready, asked(), { type: 'EffectRequested', id: 'fx3', input: { kind: 'work' } }], /asks for the effect fx3 a second time/],
    ['an effect for an unknown step', [started, asked()], /names main:a, which is not in the run/],
    ['a second effect while one is in flight', [started, ready, asked(), asked('fx4')], /asks for a second effect for main:a while fx3 is in flight/],
    ['an answer to an effect never asked', [started, done()], /answers the effect fx3, which was never asked for/],
    ['an effect answered twice', [started, ready, asked(), done(), done()], /answers the effect fx3, which was answered already/],
    ['a failure of an effect answered already', [started, ready, asked(), done(), { type: 'EffectFailed', id: 'fx3', error: 'no' }], /answered already/],
    ['a report on an effect answered already', [started, ready, asked(), done(), { type: 'EffectProgress', id: 'fx3', progress: { kind: 'notice', text: 'x' } }], /answered already/],
    ['a permission asked inside an effect of no step', [started, { type: 'EffectRequested', id: 'fx2', input: { kind: 'work' } }, { type: 'EffectProgress', id: 'fx2', progress: { kind: 'permission', item: 'p', title: 'x', options: [{ id: 'y', label: 'Y' }] } }], /asks a permission inside fx2, which no step does/],
    [
      'a permission asked twice',
      [started, ready, asked(), ...[1, 2].map((): EngineEventBody => ({ type: 'EffectProgress', id: 'fx3', progress: { kind: 'permission', item: 'p', title: 'x', options: [{ id: 'y', label: 'Y' }] } }))],
      /asks p, which was asked already/,
    ],
    ['words for an unknown step', [started, { type: 'Messaged', inst: 'main:a', text: 'hi' }], /names main:a, which is not in the run/],
    ['words not taken by an unknown step', [started, { type: 'MessageNotTaken', inst: 'main:a', why: 'gone' }], /not in the run/],
    ['a question asked twice', [started, ready, question('q'), question('q')], /asks q, which was asked already/],
    ['a question of an unknown step', [started, question('q')], /names main:a, which is not in the run/],
    ['an answer to nothing asked', [started, { type: 'Answered', item: 'q', answer: 'x' }], /answers q, which nothing asked/],
    ['a question answered twice', [started, ready, question('q'), { type: 'Answered', item: 'q', answer: 'x' }, { type: 'Answered', item: 'q', answer: 'y' }], /answered already/],
    ['an answer to a question its step no longer waits on', [started, ready, question('q'), question('q2'), { type: 'Answered', item: 'q', answer: 'x' }], /answers q, which main:a no longer waits on/],
    ['a step done while its effect is in flight', [started, ready, asked(), { type: 'InstanceDone', inst: 'main:a' }], /ends main:a while its effect fx3 is in flight/],
    ['a step halted while its effect is in flight', [started, ready, asked(), { type: 'Halted', inst: 'main:a', why: 'x' }], /halts main:a while its effect fx3 is in flight/],
    ['a Retry on a step that is not halted', [started, ready, { type: 'RetryPressed', inst: 'main:a' }], /retries main:a, which is ready, not halted/],
    ['a halt resumed on a step that is not halted', [started, ready, { type: 'HaltResumed', halt: 'halt3', inst: 'main:a', action: 'retry' }], /resumes halt3 of main:a, which is ready/],
    ['a halt resumed by another id', [started, ready, { type: 'Halted', inst: 'main:a', kind: 'step', why: 'x' }, { type: 'HaltResumed', halt: 'halt9', inst: 'main:a', action: 'retry' }], /resumes halt9 of main:a, which waits on halt3/],
    ['a halt continued with no session to go on in', [started, ready, { type: 'Halted', inst: 'main:a', kind: 'step', why: 'x' }, { type: 'HaltResumed', halt: 'halt3', inst: 'main:a', action: 'continue', note: 'Go on.' }], /resumes halt3 by continue, which that halt does not allow/],
    ['a new worktree for a halt that names no worktree of its step', [started, ready, { type: 'Halted', inst: 'main:a', kind: 'step', why: 'x' }, { type: 'HaltResumed', halt: 'halt3', inst: 'main:a', action: 'newWorktree' }], /resumes halt3 by newWorktree, which that halt does not allow/],
    [
      'a new worktree for the run checkout off its branch',
      [started, ready, { type: 'Halted', inst: 'main:a', kind: 'worker', why: 'x', offBranch: { expected: 'run/1', on: 'x' } }, { type: 'HaltResumed', halt: 'halt3', inst: 'main:a', action: 'newWorktree' }],
      /resumes halt3 by newWorktree, which that halt does not allow/,
    ],
    ['an end of a scope that is not open', [started, { type: 'ScopeEnded', scope: 'main/x', result: 'done' }], /ends main\/x, which is not open/],
    ['a scope ended twice', [started, { type: 'ScopeEnded', scope: 'main', result: 'done' }, { type: 'ScopeEnded', scope: 'main', result: 'done' }], /ends main, which ended already/],
    ['a Stop of a stopped run', [started, { type: 'Stopped' }, { type: 'Stopped' }], /stops a run that is stopped/],
    ['a start of an effect never asked', [started, { type: 'EffectStarted', id: 'fx3' }], /never asked for/],
    ['a turn started twice', [started, ready, asked(), { type: 'EffectStarted', id: 'fx3' }, { type: 'EffectStarted', id: 'fx3' }], /starts fx3 a second time/],
    ['a start of an effect that is redone safely', [started, { type: 'EffectRequested', id: 'fx2', input: { kind: 'work' } }, { type: 'EffectStarted', id: 'fx2' }], /starts fx2, a work, which is redone safely/],
    ['a run ended twice', [started, { type: 'RunEnded', result: 'done', notice: 'x' }, { type: 'RunEnded', result: 'done', notice: 'x' }], /ends a run that has ended/],
  ];
  for (const [what, bodies, why] of cases)
    it(`faults on ${what}`, () => {
      expect(() => fold(logOf(...bodies))).toThrow(why);
      expect(() => fold(logOf(...bodies))).toThrow(EngineFault);
    });

  it('faults on a gap in the sequence', () => {
    const [a, b] = logOf(started, ready);
    expect(() => fold([present(a, 'line 1'), { ...present(b, 'line 2'), seq: 3 }])).toThrow(/at seq 3 follows seq 1/);
  });

  it('skips only the answer to an effect given up (Resumed, or its step reset)', () => {
    const s = fold(logOf(started, ready, asked(), { type: 'Resumed' }, done(), { type: 'EffectProgress', id: 'fx3', progress: { kind: 'notice', text: 'late' } }, { type: 'EffectFailed', id: 'fx3', error: 'late' }));
    expect(s.effects.get('fx3')).toMatchObject({ abandoned: true });
    expect(s.effects.get('fx3')?.result).toBeUndefined();
    const skipped = fold(logOf(started, ready, asked(), { type: 'StepSkipped', inst: 'main:a' }, done()));
    expect(skipped.effects.get('fx3')).toMatchObject({ abandoned: true });
    expect(skipped.insts.get('main:a')?.status).toBe('skipped');
  });
});

describe('what the engine writes is proven by the contract it is read with (F2)', () => {
  it('proveEvents refuses a body that breaks the event contract, before anything is written', () => {
    expect(() => proveEvents('r', [{ type: 'Halted', inst: 'main:a', why: '' }], 4, at)).toThrow(/made Halted at seq 5, which breaks the event contract/);
    expect(proveEvents('r', [{ type: 'Stopped' }], 4, at)).toEqual([{ type: 'Stopped', seq: 5, at }]);
  });

  it('a check whose pass route halts writes a reason, and the run opens again', async () => {
    const halting = planOf([{ id: 'c', key: 'main.c', name: 'Gatekeeper', kind: 'check', script: 'ok.sh', args: [], tries: [], pass: { halt: true }, fail: { halt: true } }], [['c']]);
    const log = new MemLog();
    const workers: Workers = { perform: (i) => Promise.resolve(plainResult(i)) };
    const run = runWith('f2', { log, workers });
    await run.open();
    await run.start({ plan: halting, ...PIN, workflow: 'main' });
    await run.settled();
    expect(run.state.insts.get('main:c')?.halt?.why).toBe('Gatekeeper passed, and the workflow stops here');
    const again = runWith('f2', { log, workers });
    await again.open();
    expect(again.state.insts.get('main:c')?.status).toBe('halted');
  });

  it("a check's report is read from the run's own folder, where the plan names it (W24)", async () => {
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Notes', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { halt: true }, failReport: 'reports/check-{attempt}.md' }], [['c']]);
    const asked: EffectInput[] = [];
    const workers: Workers = {
      perform: (i) => {
        asked.push(i);
        return Promise.resolve(plainResult(i));
      },
    };
    const run = runWith('w24', { log: new MemLog(), workers });
    await run.open();
    await run.start({ plan, ...PIN, workflow: 'main' });
    await run.settled();
    expect(asked.find((i) => i.kind === 'script')).toMatchObject({ report: '.work/runs/w24/reports/check-1.md' });
  });
});

/** A store that refuses writes while `broken` is set. */
class FlakyLog extends MemLog {
  broken = false;
  override append(id: string, evs: EngineEvent[]): Promise<void> {
    return this.broken ? Promise.reject(new Error('the disk is full')) : super.append(id, evs);
  }
}

describe('a write the store refuses lets go of the run (F11)', () => {
  it('a command that cannot be written closes the run; it opens again from its log', async () => {
    const log = new FlakyLog();
    const workers: Workers = { perform: (i) => Promise.resolve(plainResult(i)) };
    const run = runWith('f11', { log, workers });
    await run.open();
    await run.start({ plan: planOf([asking('a')], [['a']]), ...PIN, workflow: 'main' });
    await run.settled();
    const item = present([...run.state.items.values()][0], 'a question');
    log.broken = true;
    await expect(run.answer({ item: item.id, answer: 'Go on.' })).rejects.toThrow(/disk is full/);
    expect(run.live).toBe(false);
    await expect(run.stop()).rejects.toThrow(/no longer runs/);
    log.broken = false;
    const again = runWith('f11', { log, workers });
    await again.open();
    // the answer was never written: it is still asked
    expect(again.state.items.get(item.id)?.answered).toBeUndefined();
  });

  it("a worker's answer that cannot be written closes the run and is reported", async () => {
    const log = new FlakyLog();
    let finish: (r: EffectResult) => void = () => undefined;
    const run = runWith('f11b', {
      log,
      workers: {
        perform: (i) =>
          i.kind === 'turn'
            ? new Promise<EffectResult>((r) => {
                finish = r;
              })
            : Promise.resolve(plainResult(i)),
      },
    });
    await run.open();
    await run.start({ plan: planOf([asking('a')], [['a']]), ...PIN, workflow: 'main' });
    log.broken = true;
    finish({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {} });
    await run.settled();
    expect(run.live).toBe(false);
    expect(reported.splice(0).map(String)).toEqual(['Error: the disk is full']);
  });
});

describe("the person's words are recorded before an agent gets them (F12)", () => {
  const working = async (take: (text: string, log: MemLog) => boolean) => {
    const log = new MemLog();
    let started: () => void = () => undefined;
    const atWork = new Promise<void>((r) => {
      started = r;
    });
    const run = runWith('f12', {
      log,
      workers: {
        perform: (i, ctx) => {
          if (i.kind !== 'turn') return Promise.resolve(plainResult(i));
          ctx.onMessage((text) => take(text, log));
          started();
          return new Promise<EffectResult>((_, reject) => {
            ctx.signal.addEventListener('abort', () => {
              reject(new Error('stopped'));
            });
          });
        },
      },
    });
    await run.open();
    await run.start({ plan: planOf([asking('a')], [['a']]), ...PIN, workflow: 'main' });
    await atWork;
    return { run, log };
  };
  const types = (log: MemLog) => log.of('f12').map((e) => e.type);

  it('the words are in the log when the worker takes them', async () => {
    const seenFirst: string[] = [];
    const { run } = await working((text, log) => {
      seenFirst.push(log.of('f12').at(-1)?.type === 'Messaged' ? text : 'not recorded');
      return true;
    });
    await run.message({ inst: 'main:a', text: 'Use the build folder.', by: 'assaf' });
    expect(seenFirst).toEqual(['Use the build folder.']);
    await run.stop();
  });

  it('words the agent could not take are recorded as not taken, and refused', async () => {
    const { run, log } = await working(() => false);
    await expect(run.message({ inst: 'main:a', text: 'Too late.' })).rejects.toThrow(/not working now/);
    expect(types(log).slice(-2)).toEqual(['Messaged', 'MessageNotTaken']);
    await run.stop();
  });

  it('a worker that throws on the words: recorded as not taken, and its error is the answer', async () => {
    const { run, log } = await working(() => {
      throw new Error('the pipe is closed');
    });
    await expect(run.message({ inst: 'main:a', text: 'Hello.' })).rejects.toThrow(/pipe is closed/);
    expect(log.of('f12').at(-1)).toMatchObject({ type: 'MessageNotTaken', why: "The agent's worker could not take them: the pipe is closed" });
    await run.stop();
  });
});

describe('an effect given up because its step was reset is stopped (F10)', () => {
  it('a loop that resets a working step tells its worker to stop, and its late answer is not recorded', async () => {
    let aborted = false;
    const steps = [
      agent('x', { brief: { text: 'Do x.', outputs: [], checks: [], params: [] } }),
      agent('a', { brief: { text: 'Do a.', outputs: [], checks: [], params: [] } }),
      { id: 'c', key: 'main.c', name: 'Check', kind: 'check' as const, script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.l', max: 1, resets: ['main.a'], to: 'x', exhausted: 'halt' as const } } },
    ];
    let turnsOfA = 0;
    const run = runWith('g1', {
      log: new MemLog(),
      workers: {
        perform: (i, ctx) => {
          if (i.kind === 'turn' && i.inst === 'main:a' && ++turnsOfA === 1)
            return new Promise<EffectResult>((_, reject) => {
              ctx.signal.addEventListener('abort', () => {
                aborted = true;
                reject(new Error('stopped'));
              });
            });
          if (i.kind === 'script') return Promise.resolve({ kind: 'script', passed: turnsOfA > 1, output: 'it failed' });
          return Promise.resolve(plainResult(i));
        },
      },
    });
    await run.open();
    await run.start({ plan: planOf(steps, [['x'], ['a', 'c']]), ...PIN, workflow: 'main' });
    await run.settled();
    expect(aborted).toBe(true);
    const first = present([...run.state.effects.values()].find((e) => e.input.kind === 'turn' && e.inst === 'main:a'), "a's first turn");
    expect(first.abandoned).toBe(true);
    expect(run.events.some((e) => e.type === 'EffectFailed' && e.id === first.id)).toBe(false);
  });
});

describe('the engine adds no words of its own to a prompt (F1, F13)', () => {
  it('an item reaches its agent only where the brief names it', async () => {
    const seen: EffectInput[] = [];
    const run = runWith('w1', {
      log: new MemLog(),
      workers: {
        perform: (i) => {
          seen.push(i);
          if (i.kind === 'list') return Promise.resolve({ kind: 'list', lines: ['- Red', '- Blue'] });
          return Promise.resolve(plainResult(i));
        },
      },
    });
    await run.open();
    await run.start({ plan: planOf([agent('a', { brief: { text: 'Paint {line} (item {item}, try {attempt}) with {param:brush}{param:extra}.', outputs: [], checks: [], params: [{ name: 'brush' }, { name: 'extra', optional: true }] }, items: { list: 'l.md', max: 2, first: false } })], [['a']]), ...PIN, workflow: 'main', params: { brush: 'a wide brush' } });
    await run.settled();
    const prompts = seen.flatMap((i) => (i.kind === 'turn' ? [i.prompt] : []));
    expect(prompts.sort()).toEqual(['Paint - Blue (item 2, try 1) with a wide brush.', 'Paint - Red (item 1, try 1) with a wide brush.']);
  });

  it("a copy's agents read their item in the copy's own file, named by the brief", async () => {
    const seen: EffectInput[] = [];
    const sub: PlanWf = {
      id: 'sub',
      name: 'Sub',
      stages: [['start'], ['w'], ['end']],
      steps: {
        start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' },
        w: { ...agent('w', { brief: { text: 'Write about the topic in `.work/runs/{run}/copies/{copy}/t.md`.', outputs: [], checks: [], params: [] } }), key: 'sub.w' },
        end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result: 'success' },
      },
      isRoot: false,
    };
    const plan = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 1, first: false, gather: [], items: { list: '.work/runs/{run}/t.md', max: 1, first: false }, own: '.work/runs/{run}/copies/{copy}/t.md' } }], [['c']], { sub });
    const run = runWith('w2', {
      log: new MemLog(),
      workers: {
        perform: (i) => {
          seen.push(i);
          return Promise.resolve(i.kind === 'list' ? { kind: 'list', lines: ['- Owls'] } : plainResult(i));
        },
      },
    });
    await run.open();
    await run.start({ plan, ...PIN, workflow: 'main' });
    await run.settled();
    expect(seen.find((i) => i.kind === 'files')).toMatchObject({ write: [{ to: '.work/runs/w2/copies/1/t.md', text: '- Owls\n' }] });
    expect(seen.flatMap((i) => (i.kind === 'turn' ? [i.prompt] : []))).toEqual(['Write about the topic in `.work/runs/w2/copies/1/t.md`.']);
  });

  it('expand fills each placeholder, leaves {n} to the gather worker, and faults on one with no value here', () => {
    expect(expand('{run}/{copy}/{item}-{attempt}: {line} {n} {param:x}{param:y}', { run: 'r', copy: '2-1', item: 3, attempt: 2, line: '- a', params: { x: 'X' } })).toBe('r/2-1/3-2: - a {n} X');
    expect(() => expand('out/{item}.md', { run: 'r' })).toThrow(/\{item\} has no value where it is filled/);
  });
});

describe('a run is pinned to what runs it (F3, F7, F22)', () => {
  const needing = (optional: boolean, secret = false) =>
    planOf([agent('a', { brief: { text: 'Use {param:token} on the tracker.', outputs: [], checks: [], params: [{ name: 'token', secret }] }, needs: [{ capability: 'tracker', optional }] })], [['a']]);
  const tracker = [{ capability: 'tracker', servers: ['mock-tracker'] }];

  it('RunStarted freezes the project, the harness, the place, the bindings and the contract; workers get the pins', async () => {
    const log = new MemLog();
    const seen: Array<{ input: EffectInput; pinned: unknown }> = [];
    const workers: Workers = {
      perform: (i, ctx) => {
        seen.push({ input: i, pinned: ctx.pinned });
        return Promise.resolve(i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: {}, tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 20 }, model: 'model-x' } : plainResult(i));
      },
    };
    const run = runWith('pin1', { log, workers });
    await run.open();
    await run.start({ plan: needing(false), ...PIN, bindings: tracker, workflow: 'main', params: { token: 't' } });
    await run.settled();
    // a new run records the run folder's layout (ADR-0049), and its workers get it with the pins
    expect(log.of('pin1')[0]).toMatchObject({ type: 'RunStarted', contract: ENGINE_CONTRACT, project: 'p1', harness: PIN.harness, place: PIN.place, layout: RUN_LAYOUT, bindings: tracker });
    expect(seen[0]?.pinned).toEqual({ harness: PIN.harness, place: PIN.place, layout: RUN_LAYOUT });
    // a run started at engine/1.0 names no layout: its log still reads, and it keeps its old folder
    expect(started).toMatchObject({ contract: 'engine/1.0' });
    expect(fold(logOf(started)).layout).toBeUndefined();
    const turn = present(seen.find((x) => x.input.kind === 'turn'), 'a turn').input;
    expect(turn).toMatchObject({ bindings: tracker, prompt: 'Use t on the tracker.' });
    expect(run.events.find((e) => e.type === 'EffectDone' && e.result.kind === 'turn')).toMatchObject({ result: { tokens: { cacheRead: 100, cacheWrite: 20 }, model: 'model-x' } });
    const again = runWith('pin1', { log, workers });
    await again.open();
    expect(again.state).toMatchObject({ project: 'p1', harness: PIN.harness, place: PIN.place, bindings: tracker });
  });

  it("RunStarted records the run's repository, and a turn given tool servers carries it; one given none does not (ADR-0047 amendment 1)", async () => {
    const log = new MemLog();
    const turns: EffectInput[] = [];
    const workers: Workers = {
      perform: (i) => {
        if (i.kind === 'turn') turns.push(i);
        return Promise.resolve(plainResult(i));
      },
    };
    const run = runWith('repo1', { log, workers });
    await run.open();
    await run.start({ plan: needing(false), ...PIN, bindings: tracker, workflow: 'main', params: { token: 't' }, repository: 'acme/shop' });
    await run.settled();
    expect(log.of('repo1')[0]).toMatchObject({ type: 'RunStarted', repository: 'acme/shop' });
    expect(turns[0]).toMatchObject({ kind: 'turn', servers: [{ as: 'tracker', server: 'mock-tracker' }], repository: 'acme/shop' });
    expect(fold(log.of('repo1')).repository).toBe('acme/shop');
    const plain = runWith('repo2', { log, workers });
    await plain.open();
    await plain.start({ plan: planOf([agent('a')], [['a']]), ...PIN, workflow: 'main', repository: 'acme/shop' });
    await plain.settled();
    expect(turns[1]).not.toHaveProperty('repository');
  });

  const refusedStart = async (cmd: Partial<StartRunInput>, plan = needing(true)) => {
    const run = runWith('pin2', { log: new MemLog(), workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await run.open();
    return run.start({ plan, ...PIN, workflow: 'main', ...cmd }).then(
      () => '',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
  };
  it('refuses a start whose pins do not hold', async () => {
    expect(await refusedStart({ harness: 'abc' })).toMatch(/a hash is "sha256:"/);
    expect(await refusedStart({ place: { ...PIN.place, base: 'main' } })).toMatch(/a base is a full commit id/);
    expect(await refusedStart({ bindings: [...tracker, ...tracker] })).toBe('The capability tracker is bound twice.');
    expect(await refusedStart({ bindings: [{ capability: 'wiki', servers: ['w'] }] })).toBe('The capability wiki is bound, but no step needs it.');
    expect(await refusedStart({}, needing(false))).toBe('A step needs tracker, and nothing provides it for this run.');
    expect(await refusedStart({ params: { token: 't' }, secrets: { token: 'vault/t' } }, needing(true, true))).toBe('token is given both as a plain value and as a secret.');
    expect(await refusedStart({ secrets: { token: 'vault/t' } })).toBe('token is a secret, and the workflow lets no secret reach a brief as token.');
  });

  it('a secret reaches the log by name only: the prompt keeps its placeholder and the worker is told which secret fills it', async () => {
    const log = new MemLog();
    const seen: EffectInput[] = [];
    const run = runWith('pin3', {
      log,
      workers: {
        perform: (i) => {
          seen.push(i);
          return Promise.resolve(plainResult(i));
        },
      },
    });
    await run.open();
    await run.start({ plan: needing(true, true), ...PIN, workflow: 'main', secrets: { token: 'vault/tracker-token' } });
    await run.settled();
    expect(seen.find((i) => i.kind === 'turn')).toMatchObject({ prompt: 'Use {param:token} on the tracker.', secrets: [{ param: 'token', secret: 'vault/tracker-token' }] });
    expect(log.of('pin3')[0]).toMatchObject({ secrets: { token: 'vault/tracker-token' }, params: {} });
  });
});

describe('Stop is a status, not a flag beside one (G8)', () => {
  it('a working step is stopped while the run is stopped, and works again on Resume', async () => {
    let turns = 0;
    const run = runWith('g8', {
      log: new MemLog(),
      workers: {
        perform: (i, ctx) =>
          i.kind === 'turn' && ++turns === 1
            ? new Promise<EffectResult>((_, reject) => {
                ctx.signal.addEventListener('abort', () => {
                  reject(new Error('stopped'));
                });
              })
            : Promise.resolve(plainResult(i)),
      },
    });
    await run.open();
    await run.start({ plan, ...PIN, workflow: 'main' });
    expect(run.state.insts.get('main:a')?.status).toBe('working');
    await run.stop();
    await run.settled();
    expect(run.state.insts.get('main:a')?.status).toBe('stopped');
    await expect(run.message({ inst: 'main:a', text: 'Hello.' })).rejects.toThrow(/not working now/);
    await run.resume();
    await run.settled();
    expect(turns).toBe(2);
    expect(run.state.ended).toBeDefined();
  });
});

describe('a turn or a script that may have half-run is never redone on its own (D6)', () => {
  /** Workers that never answer an effect of these kinds: the engine "goes down" while they work. `reached` resolves when one is with its worker. */
  const crashed = async (p: RunPlanContract, id: string, kinds: ReadonlyArray<EffectInput['kind']> = ['turn', 'script']) => {
    const log = new MemLog();
    let reached: () => void = () => undefined;
    const atWork = new Promise<void>((r) => {
      reached = r;
    });
    const hang: Workers = {
      perform: (i) => {
        if (!kinds.includes(i.kind)) return Promise.resolve(plainResult(i));
        reached();
        return new Promise<EffectResult>(() => undefined);
      },
    };
    const first = runWith(id, { log, workers: hang });
    await first.open();
    await first.start({ plan: p, ...PIN, workflow: 'main' });
    await atWork;
    // the engine went down: a new one opens the same log
    const seen: EffectInput[] = [];
    const again = runWith(id, {
      log,
      workers: {
        perform: (i) => {
          seen.push(i);
          return Promise.resolve(plainResult(i));
        },
      },
    });
    await again.open();
    await again.settled();
    return { first, again, seen };
  };

  it('a turn is recorded as started before its worker gets it', async () => {
    const { first } = await crashed(plan, 'd6a');
    expect(first.events.slice(-2).map((e) => e.type)).toEqual(['EffectRequested', 'EffectStarted']);
  });

  it('a turn started when the engine went down halts its step, saying so; Retry runs it again', async () => {
    const { again, seen } = await crashed(plan, 'd6b');
    expect(again.events.find((e) => e.type === 'Resumed')).toMatchObject({ crash: true });
    expect(again.state.insts.get('main:a')?.halt).toMatchObject({ kind: 'crash', why: 'a was working when the engine stopped, so its turn may have done part of its work. Look at what it left, then retry it from its brief or continue it in its session.' });
    expect(seen.filter((i) => i.kind === 'turn')).toEqual([]);
    await again.resumeHalt({ halt: haltOf(again.state, 'main:a'), action: 'retry' });
    await again.settled();
    expect(seen.filter((i) => i.kind === 'turn')).toHaveLength(1);
  });

  it('a script or check step started when the engine went down halts too', async () => {
    for (const kind of ['script', 'check'] as const) {
      const p = planOf([{ id: 's', key: 'main.s', name: 'Build', kind, script: 'build.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { halt: true } }], [['s']]);
      const { again, seen } = await crashed(p, `d6-${kind}`);
      expect(again.state.insts.get('main:s')?.halt?.why).toBe('The script build.sh was running when the engine stopped, so it may have done part of its work. Look at what it left, then retry it.');
      expect(seen).toEqual([]);
    }
  });

  it("a check of an agent's outputs only reads them: it is never marked started, and it runs again by itself", async () => {
    const checked = planOf([agent('a', { brief: { text: 'Do a.', outputs: [], checks: [{ name: 'lint', script: 'lint.sh', args: [] }], params: [] } })], [['a']]);
    const { first, again, seen } = await crashed(checked, 'd6e', ['check']);
    expect(first.events.filter((e) => e.type === 'EffectStarted').length).toBe(1); // the turn's
    expect(again.state.insts.get('main:a')?.halt).toBeUndefined();
    expect(seen.map((i) => i.kind)).toContain('check');
  });

  it('a turn asked for and not yet started is asked for again: nothing of it ran', () => {
    const s = fold(logOf(started, ready, asked(), { type: 'Resumed', crash: true }));
    expect(s.insts.get('main:a')).toMatchObject({ phase: 'resumed' });
    expect(s.insts.get('main:a')?.error).toBeUndefined();
  });

  it("a person's Resume after Stop runs a started turn again: they stopped it themselves", () => {
    const s = fold(logOf(started, ready, asked(), { type: 'EffectStarted', id: 'fx3' }, { type: 'Stopped' }, { type: 'Resumed' }));
    expect(s.insts.get('main:a')).toMatchObject({ phase: 'resumed', status: 'working' });
  });
});

describe('join: first stops what began at once (assaf, 2026-12-02)', () => {
  it('an item at work is cancelled and its worker told to stop; what it answers then is not recorded', async () => {
    const aborted: string[] = [];
    const workers: Workers = {
      perform: (i, ctx) => {
        if (i.kind === 'list') return Promise.resolve({ kind: 'list', lines: ['- a', '- b'] });
        if (i.kind === 'turn' && i.item === '- b')
          return new Promise<EffectResult>((_r, reject) => {
            ctx.signal.addEventListener('abort', () => {
              aborted.push(i.inst);
              reject(new Error('Stopped.'));
            });
          });
        if (i.kind === 'turn') return Promise.resolve({ kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, 'h'])) });
        return Promise.resolve(plainResult(i));
      },
    };
    const run = runWith('j1', { log: new MemLog(), workers });
    await run.open();
    await run.start({ plan: planOf([agent('a', { items: { list: 'l.md', max: 2, first: true } })], [['a']]), ...PIN, workflow: 'main' });
    await run.settled();
    expect(run.state.insts.get('main:a#2')?.status).toBe('cancelled');
    expect(aborted).toEqual(['main:a#2']);
    expect(run.events.filter((e) => e.type === 'EffectFailed')).toEqual([]);
    expect(run.state.ended?.result).toBe('success');
  });

  it('cancelling a copy cancels everything inside it; a cancel of what has ended faults', () => {
    const sub: PlanWf = { id: 'sub', name: 'Sub', isRoot: false, stages: [['start'], ['w'], ['end']], steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, w: agent('w', { key: 'sub.w' }), end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result: 'success' } } };
    const p = planOf([{ id: 'c', key: 'main.c', name: 'Copies', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 2, first: true, gather: [] } }], [['c']], { sub });
    const head: EngineEventBody[] = [
      { ...started, plan: p },
      { type: 'InstanceReady', inst: 'main:c', attempt: 1 },
      { type: 'InstanceReady', inst: 'main:c#1', attempt: 1 },
      { type: 'ScopeOpened', scope: 'main/c#1', workflow: 'sub', parent: 'main:c#1', copy: { id: '1', n: 1 } },
      { type: 'InstanceReady', inst: 'main/c#1:w', attempt: 1 },
      { type: 'EffectRequested', id: 'fx7', inst: 'main/c#1:w', input: { ...turn, inst: 'main/c#1:w' } },
      { type: 'Cancelled', inst: 'main:c#1', why: 'Copies · 2 finished first, and the step needs only one.' },
    ];
    const s = fold(logOf(...head));
    expect(s.insts.get('main:c#1')?.status).toBe('cancelled');
    expect(s.insts.get('main/c#1:w')?.status).toBe('cancelled');
    expect(s.effects.get('fx7')).toMatchObject({ abandoned: true });
    expect(() => fold(logOf(...head, { type: 'Cancelled', inst: 'main:c#1', why: 'again' }))).toThrow(/cancels main:c#1, which is cancelled/);
  });
});

describe('Abandon, Restart and Continue are engine commands (F6)', () => {
  const twoSteps = planOf([agent('a'), agent('b')], [['a'], ['b']]);
  const seenBy = (seen: EffectInput[]): Workers => ({
    perform: (i) => {
      seen.push(i);
      return Promise.resolve(i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, 'h'])) } : plainResult(i));
    },
  });

  it('Abandon ends the run abandoned, says who and why, and tells the work in flight to stop', async () => {
    const aborted: string[] = [];
    const run = runWith('ab1', {
      log: new MemLog(),
      workers: {
        perform: (i, ctx) =>
          i.kind === 'turn'
            ? new Promise<EffectResult>((_r, reject) => {
                ctx.signal.addEventListener('abort', () => {
                  aborted.push(i.inst);
                  reject(new Error('Stopped.'));
                });
              })
            : Promise.resolve(plainResult(i)),
      },
    });
    await expect(run.abandon({ why: 'Wrong ticket.' })).rejects.toThrow(/has not started/);
    await run.open();
    await run.start({ plan, ...PIN, workflow: 'main' });
    await run.abandon({ why: 'Wrong ticket.', by: 'assaf' });
    await run.settled();
    expect(run.state.ended).toEqual({ result: 'abandoned', notice: 'The run was given up: Wrong ticket.', why: 'Wrong ticket.', by: 'assaf' });
    expect(aborted).toEqual(['main:a']);
    expect(run.events.filter((e) => e.type === 'EffectFailed' || (e.type === 'EffectDone' && e.result.kind === 'turn'))).toEqual([]);
    await expect(run.abandon({ why: 'Again.' })).rejects.toThrow(/has ended/);
  });

  it('Restart records the run it restarts; Continue carries the steps it names and runs the rest', async () => {
    const seen: EffectInput[] = [];
    const commit = 'c'.repeat(40);
    const run = runWith('ct1', { log: new MemLog(), workers: seenBy(seen) });
    await run.open();
    await run.start({ plan: twoSteps, ...PIN, workflow: 'main', continues: { run: 'ct0', commit, carry: ['main:a'] } });
    await run.settled();
    expect(run.events.find((e) => e.type === 'InstanceCarried')).toMatchObject({ inst: 'main:a', run: 'ct0', commit });
    expect(run.state.insts.get('main:a')).toMatchObject({ status: 'done', carried: { run: 'ct0', commit } });
    expect(seen.filter((i) => i.kind === 'turn').map((i) => i.inst)).toEqual(['main:b']);
    expect(run.state.ended?.result).toBe('success');
    const again = runWith('rs1', { log: new MemLog(), workers: seenBy([]) });
    await again.open();
    await again.start({ plan: twoSteps, ...PIN, workflow: 'main', restartOf: 'ct1' });
    expect(again.events[0]).toMatchObject({ restartOf: 'ct1' });
  });

  it('a carried step a loop sends back is not told a try of this run wrote its output: that line is left out (engine/1.11)', async () => {
    const seen: EffectInput[] = [];
    const plan = planOf(
      [
        agent('a', { brief: { text: 'Do a.', outputs: ['out/a.md'], checks: [], params: [], again: { 'main.back': 'Sent back by c (try {back}).\n- a: `out/a.md`, written by try {wrote:0}' } } }),
        { id: 'c', key: 'main.c', name: 'c', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' } }, failReport: 'reports/c-{attempt}.md' },
      ],
      [['a'], ['c']],
    );
    let n = 0;
    const run = runWith('ct2', {
      log: new MemLog(),
      workers: {
        perform: (i) => {
          seen.push(i);
          if (i.kind === 'script') return Promise.resolve({ kind: 'script', passed: (n += 1) > 1, output: 'c failed', report: 'Not yet.' });
          return Promise.resolve(i.kind === 'turn' ? { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, 'h'])) } : plainResult(i));
        },
      },
    });
    await run.open();
    await run.start({ plan, ...PIN, workflow: 'main', continues: { run: 'ct0', commit: 'c'.repeat(40), carry: ['main:a'] } });
    await run.settled();
    expect(run.state.ended?.result).toBe('success');
    expect(seen.flatMap((i) => (i.kind === 'turn' ? [i.prompt] : []))).toEqual(['Do a.\n\nSent back by c (try 1).']);
  });

  it('refuses a start that links itself, links twice, or carries a step the plan lacks', async () => {
    const commit = 'c'.repeat(40);
    const cases: Array<[Partial<StartRunInput>, RegExp]> = [
      [{ restartOf: 'x', continues: { run: 'y', commit, carry: ['main:a'] } }, /either restarts another or continues one, not both/],
      [{ restartOf: 'l1' }, /cannot restart or continue itself/],
      [{ continues: { run: 'y', commit, carry: ['main:ghost'] } }, /main:ghost is not a step of this run's plan/],
      [{ continues: { run: 'y', commit, carry: ['other:a'] } }, /other:a is not a step/],
      [{ continues: { run: 'y', commit, carry: ['main/a:x'] } }, /main\/a:x is not a step/],
      [{ continues: { run: 'y', commit, carry: ['nonsense'] } }, /nonsense is not a step/],
    ];
    for (const [extra, why] of cases) {
      const run = runWith('l1', { log: new MemLog(), workers: seenBy([]) });
      await run.open();
      await expect(run.start({ plan: twoSteps, ...PIN, workflow: 'main', ...extra })).rejects.toThrow(why);
    }
  });

  it('the fold faults on a carry the start did not name, and on one carried twice', () => {
    const commit = 'c'.repeat(40);
    const go: EngineEventBody = { ...started, continues: { run: 'r0', commit, carry: ['main:a'] } };
    expect(() => fold(logOf(started, { type: 'InstanceCarried', inst: 'main:a', run: 'r0', commit }))).toThrow(/carries main:a, which the run was not started to carry/);
    expect(() => fold(logOf(go, { type: 'InstanceCarried', inst: 'main:a', run: 'r9', commit }))).toThrow(/not started to carry from r9/);
    expect(() => fold(logOf(go, { type: 'InstanceCarried', inst: 'main:a', run: 'r0', commit }, { type: 'InstanceCarried', inst: 'main:a', run: 'r0', commit }))).toThrow(/carries main:a a second time/);
    expect(() => fold(logOf(go, ready, { type: 'InstanceCarried', inst: 'main:a', run: 'r0', commit }))).toThrow(/carries main:a, which is in the run already/);
  });
});

describe('a command with a key is written once (idempotency, P4)', () => {
  it('the same command again is answered ok and writes nothing; a key another command used is refused', async () => {
    const run = runWith('k1', { log: new MemLog(), workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await run.open();
    const go = { plan: planOf([asking('a')], [['a']]), ...PIN, workflow: 'main', key: 'k-start' };
    await run.start(go);
    await run.settled();
    await run.start(go);
    expect(run.events.filter((e) => e.type === 'RunStarted')).toHaveLength(1);
    const item = present([...run.state.items.values()][0], 'a question');
    await run.answer({ item: item.id, answer: 'Go on.', key: 'k-1' });
    await run.answer({ item: item.id, answer: 'Go on.', key: 'k-1' });
    expect(run.events.filter((e) => e.type === 'Answered')).toHaveLength(1);
    await expect(run.resumeHalt({ halt: 'halt1', action: 'retry', key: 'k-1' })).rejects.toThrow('The key k-1 was used for Answered, not HaltResumed.');
    await run.settled();
    const halt = haltOf(run.state, 'main:a');
    await run.resumeHalt({ halt, action: 'retry', note: 'Again.', key: 'k-2' });
    await run.resumeHalt({ halt, action: 'retry', note: 'Again.', key: 'k-2' });
    expect(run.events.filter((e) => e.type === 'HaltResumed')).toHaveLength(1);
    await run.settled();
    await run.stop({ key: 'k-3' });
    await run.stop({ key: 'k-3' });
    await run.resume({ key: 'k-4' });
    await run.resume({ key: 'k-4' });
    expect(run.events.filter((e) => e.type === 'Stopped' || e.type === 'Resumed')).toHaveLength(2);
    await run.settled();
    await run.abandon({ why: 'Done with it.', key: 'k-5' });
    await run.abandon({ why: 'Done with it.', key: 'k-5' });
    expect(run.events.filter((e) => e.type === 'RunEnded')).toHaveLength(1);
    expect(() => fold(logOf(started, { type: 'Stopped', key: 'x' }, { type: 'Resumed', key: 'x' }))).toThrow(/uses the key x, which was used already/);
  });
});

describe('messages between agents go through the engine (ADR-0019)', () => {
  const note = '.work/runs/{run}/a-to-b.md';
  const filledNote = '.work/runs/m1/a-to-b.md';
  const pair = (stages: string[][]) => planOf([agent('a', { sends: [{ to: 'b', file: note }] }), agent('b')], stages);
  /** a writes its work and its note; b works until a's note reaches it (or forever when it never comes). */
  const workers = (delivered: EffectResult = { kind: 'deliver', delivered: true }) => {
    const seen: EffectInput[] = [];
    let release: () => void = () => undefined;
    const bWorks = new Promise<void>((r) => {
      release = r;
    });
    const w: Workers = {
      perform: async (i) => {
        seen.push(i);
        if (i.kind === 'turn' && i.inst === 'main:b') await bWorks;
        if (i.kind === 'turn') return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((o) => [o, 'n1'])) };
        if (i.kind === 'deliver') {
          release();
          return delivered;
        }
        return plainResult(i);
      },
    };
    return {
      w,
      seen,
      release: () => {
        release();
      },
    };
  };

  it('a note written while its receiver works is delivered into its session, once', async () => {
    const { w, seen } = workers();
    const run = runWith('m1', { log: new MemLog(), workers: w });
    await run.open();
    await run.start({ plan: pair([['a', 'b']]), ...PIN, workflow: 'main' });
    await run.settled();
    expect(seen.filter((i) => i.kind === 'deliver')).toEqual([{ kind: 'deliver', inst: 'main:a', to: 'main:b', file: filledNote }]);
    expect(run.events.find((e) => e.type === 'MessageDelivered')).toMatchObject({ inst: 'main:a', to: 'main:b', file: filledNote, hash: 'n1' });
    expect(run.state.ended?.result).toBe('success');
  });

  it('a note whose receiver is not working is dropped, saying so: a message never starts a step', async () => {
    const { w, seen, release } = workers();
    release();
    const run = runWith('m1', { log: new MemLog(), workers: w });
    await run.open();
    await run.start({ plan: pair([['a'], ['b']]), ...PIN, workflow: 'main' });
    await run.settled();
    expect(seen.some((i) => i.kind === 'deliver')).toBe(false);
    expect(run.events.find((e) => e.type === 'MessageDropped')).toMatchObject({ to: 'main:b', why: 'b was not working when the message was written; a message never starts a step.' });
    expect(run.state.ended?.result).toBe('success');
  });

  it("a note its receiver's session could not take is dropped with the worker's reason", async () => {
    const { w } = workers({ kind: 'deliver', delivered: false, why: 'Its session had ended.' });
    const run = runWith('m1', { log: new MemLog(), workers: w });
    await run.open();
    await run.start({ plan: pair([['a', 'b']]), ...PIN, workflow: 'main' });
    await run.settled();
    expect(run.events.find((e) => e.type === 'MessageDropped')).toMatchObject({ why: 'Its session had ended.' });
  });

  it('the fold faults on a note sent twice, and on a delivery of what the turn did not write', () => {
    const sentOnce: EngineEventBody = { type: 'MessageDelivered', inst: 'main:a', to: 'main:b', file: 'n.md', hash: 'h' };
    expect(() => fold(logOf(started, ready, sentOnce, sentOnce))).toThrow(/sends n\.md to main:b a second time/);
    expect(() => fold(logOf(started, ready, { type: 'EffectRequested', id: 'fx3', inst: 'main:a', input: { kind: 'deliver', inst: 'main:a', to: 'main:b', file: 'n.md' } }))).toThrow(/delivers n\.md, which the turn of main:a did not write/);
  });
});

describe('every halt goes on through one command (ADR-0051)', () => {
  const sessioned: EngineEventBody[] = [started, ready, asked(), { type: 'EffectDone', id: 'fx3', result: { kind: 'turn', stopReason: 'end_turn', last: '', session: 's1', hashes: {} } }, { type: 'Halted', inst: 'main:a', kind: 'step', why: 'x' }];

  it('a halt is named by the seq of its Halted; a 1.0 log names no kind, so its kind is read from what it carries', () => {
    const s = fold(logOf(started, ready, { type: 'Halted', inst: 'main:a', why: 'x', redo: 'main:a#1' }));
    expect(s.insts.get('main:a')?.halt).toEqual({ id: 'halt3', kind: 'conflict', why: 'x', redo: 'main:a#1' });
    expect(fold(logOf(started, ready, { type: 'Halted', inst: 'main:a', why: 'x' })).insts.get('main:a')?.halt?.kind).toBe('step');
  });

  it('continue needs a note, and a note goes nowhere no step takes it', () => {
    expect(() => fold(logOf(...sessioned, { type: 'HaltResumed', halt: 'halt5', inst: 'main:a', action: 'continue' }))).toThrow(/continues halt5 with no note/);
    const s = fold(logOf(...sessioned, { type: 'HaltResumed', halt: 'halt5', inst: 'main:a', action: 'continue', note: 'Go on.' }));
    expect(s.insts.get('main:a')).toMatchObject({ status: 'ready', say: 'Go on.', session: 's1' });
    expect(s.notes.size).toBe(0);
    const r = fold(logOf(...sessioned, { type: 'HaltResumed', halt: 'halt5', inst: 'main:a', action: 'retry', note: 'Afresh.' }));
    expect(r.insts.get('main:a')?.session).toBeUndefined();
    expect(r.notes.get('main:a')).toBe('Afresh.');
  });

  it("a 1.0 log's Retry folds as it did: in the session with a note, afresh without", () => {
    const s = fold(logOf(...sessioned, { type: 'RetryPressed', inst: 'main:a', note: 'Go on.' }));
    expect(s.insts.get('main:a')).toMatchObject({ status: 'ready', say: 'Go on.', session: 's1' });
    const r = fold(logOf(...sessioned, { type: 'RetryPressed', inst: 'main:a' }));
    expect(r.insts.get('main:a')?.session).toBeUndefined();
    expect(r.notes.size).toBe(0);
  });
});
