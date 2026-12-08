/** ADR-0061: room on the machine. A fan-out larger than the machine's slots waits, in order, and completes. */
import type { EffectInput, EffectResult, EngineEvent, PlanStep, PlanWf } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { Run, apply, emptyState, fold, inFlight, openCopies, type Admission, type RunState, type StepAsk, type WorkerCtx } from '../src/index.js';
import { MemLog, PIN, clock, plainResult, reported } from './support.js';
import { agent, planOf } from './plans.js';

/**
 * A room of `n` slots that applies the machine room's rules to the controls each ask carries
 * (engine-server `room.ts`, ADR-0061 and its amendment 1): held, paused, the run's cap, a step's
 * cap, each copies cap (open copies ∪ the copies of the run's busy asks), then priority and first
 * ask. The test turns its memory off and on, and counts `changed()`.
 */
function room(n: number) {
  const busy = new Map<string, StepAsk>();
  let queue: StepAsk[] = [];
  let listeners = new Set<() => void>();
  const o = { lowMemory: false, dropped: [] as string[], changed: 0 };
  const asks: StepAsk[] = [];
  const tell = () => {
    const ls = [...listeners];
    listeners = new Set();
    for (const f of ls) f();
  };
  const ctl = (ask: StepAsk): string | undefined => {
    const c = ask.controls;
    if (c.held === true) return 'Waiting: this copy is held';
    if (c.paused === true) return 'Waiting: the run is paused';
    const mine = [...busy.values()].filter((b) => b.run === ask.run);
    if (c.cap !== undefined && mine.length >= c.cap) return `Waiting: this run runs at most ${String(c.cap)} at once`;
    if (c.stepCap !== undefined && mine.filter((b) => b.step === ask.step).length >= c.stepCap) return `Waiting: this step runs at most ${String(c.stepCap)} at once`;
    for (const cc of c.copyCaps ?? []) {
      const counted = new Set([...cc.open, ...mine.flatMap((b) => (b.controls.copyCaps ?? []).filter((x) => x.key === cc.key).map((x) => x.copy))]);
      if (!counted.has(cc.copy) && counted.size >= cc.at) return `Waiting: ${cc.name} runs at most ${String(cc.at)} copies at once`;
    }
    return undefined;
  };
  const adm: Admission = {
    take(ask) {
      const t = ask.ticket;
      asks.push(ask);
      const at = queue.findIndex((q) => q.ticket === t);
      if (at < 0) queue.push(ask);
      else queue[at] = ask;
      const why = ctl(ask);
      if (why !== undefined) return { wait: why };
      const mine = ask.controls.priority ?? 0;
      const order = (q: StepAsk) => queue.findIndex((x) => x.ticket === q.ticket);
      const ahead = queue.filter((q) => q.ticket !== t && ctl(q) === undefined && ((q.controls.priority ?? 0) > mine || ((q.controls.priority ?? 0) === mine && order(q) < order(ask)))).length;
      if (ahead >= n - busy.size) return { wait: `Waiting for a slot on this machine (${String(busy.size)} of ${String(n)} busy)` };
      if (o.lowMemory) return { wait: 'Waiting for memory on this machine' };
      queue = queue.filter((x) => x.ticket !== t);
      busy.set(t, ask);
      return {
        release: () => {
          busy.delete(t);
          tell();
        },
      };
    },
    drop(t) {
      o.dropped.push(t);
      queue = queue.filter((x) => x.ticket !== t);
    },
    onRoom(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    changed: () => {
      o.changed++;
      tell();
    },
  };
  return Object.assign(o, { adm, asks, busy, tell, queue: () => queue.map((q) => q.ticket) });
}

/** One turn at work: its instance, and how the test ends it (`fail`: its worker throws). */
interface Turn {
  inst: string;
  end(fail?: boolean): void;
  signal: AbortSignal;
}

/**
 * A run whose turns each wait for the test to end them; at most how many worked at once. A list
 * answers from `lists` by its file; the one named `gate` answers only when the test opens it.
 */
function held(adm: Admission, o: { id?: string; lists?: Record<string, string[]>; gate?: string; checks?: boolean[] } = {}) {
  let atOnce = 0;
  let most = 0;
  const order: string[] = [];
  const turns: Turn[] = [];
  let open = (): void => undefined;
  const gate = new Promise<void>((r) => (open = r));
  const workers = {
    perform: async (i: EffectInput, ctx: WorkerCtx): Promise<EffectResult> => {
      if (i.kind === 'list') {
        if (i.list === o.gate) await gate;
        return { kind: 'list', lines: o.lists?.[i.list] ?? [] };
      }
      // a check's script answers from `checks` in turn (pass when none is left)
      if (i.kind === 'script') return { kind: 'script', passed: o.checks?.shift() ?? true, output: '' };
      if (i.kind !== 'turn') return plainResult(i);
      order.push(i.inst);
      most = Math.max(most, ++atOnce);
      const failed = await new Promise<boolean>((r) => {
        turns.push({
          inst: i.inst,
          end: (fail = false) => {
            r(fail);
          },
          signal: ctx.signal,
        });
      });
      atOnce--;
      if (failed) throw new Error('The agent could not go on.');
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: `s-${i.inst}`, hashes: Object.fromEntries(i.outputs.map((p) => [p, '1'])) };
    },
  };
  const log = new MemLog();
  const run = new Run(o.id ?? 'r1', { log, workers, admission: adm, now: clock(), onError: (_r, e) => reported.push(e) });
  const ended = new Set<Turn>();
  const stop = (x: Turn, fail = false) => {
    if (ended.has(x)) return;
    ended.add(x);
    x.end(fail);
  };
  /** Ends the `n`th turn that began (from 0), as the earlier tests count them. */
  const ends = {
    get length() {
      return turns.length;
    },
    at: (n: number) => () => {
      const x = turns[n];
      if (x) stop(x);
    },
  };
  /** The turns at work now. */
  const working = () => turns.filter((x) => !ended.has(x));
  /** Ends the turn at work of `inst`. */
  const finish = (inst: string, fail = false) => {
    const x = working().find((y) => y.inst === inst);
    if (!x) throw new Error(`no turn of ${inst} at work`);
    stop(x, fail);
  };
  return {
    run,
    log,
    order,
    ends,
    turns,
    working,
    finish,
    openList: () => {
      open();
    },
    most: () => most,
  };
}

/** Lets the engine's promises run until `done` holds (a bounded number of turns of the loop). */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await new Promise<void>((r) => setImmediate(r));
  expect(done()).toBe(true);
}

const waits = (evs: readonly EngineEvent[]) => evs.flatMap((e) => (e.type === 'EffectWaiting' ? [e.why] : []));

describe('room on the machine (ADR-0061)', () => {
  it('a fan-out larger than the slots waits, in order, says why once, and then completes', async () => {
    const r = room(1);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a'), agent('b'), agent('c')], [['a', 'b', 'c']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.ends.length === 1);
    // one at work, two waiting: recorded as waiting, never started
    expect(h.order).toEqual(['main:a']);
    expect(waits(h.run.events)).toEqual(['Waiting for a slot on this machine (1 of 1 busy)', 'Waiting for a slot on this machine (1 of 1 busy)']);
    const waiting = [...h.run.state.effects.values()].filter((e) => e.waiting !== undefined);
    expect(waiting.map((e) => e.started)).toEqual([undefined, undefined]);
    for (let n = 1; n <= 3; n++) {
      await until(() => h.ends.length >= n);
      h.ends.at(n - 1)();
    }
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
    // nothing dropped or reordered; one at a time; each wait said once
    expect(h.order).toEqual(['main:a', 'main:b', 'main:c']);
    expect(h.most()).toBe(1);
    expect(waits(h.run.events)).toHaveLength(2);
    expect([...h.run.state.effects.values()].every((e) => e.waiting === undefined)).toBe(true);
    expect(r.busy.size).toBe(0);
    // each ask names its run and its step as a step cap names it (`<workflow>.<step>`), and carries the run's own controls: none set, none sent
    expect(r.asks[0]).toEqual({ ticket: expect.stringMatching(/^r1\//u) as unknown, run: 'r1', step: 'main.a', controls: {} });
    expect(new Set(r.asks.map((x) => x.step))).toEqual(new Set(['main.a', 'main.b', 'main.c']));
  });

  it('a step waits while memory is low, with a new reason, and starts when memory comes back', async () => {
    const r = room(4);
    r.lowMemory = true;
    const h = held(r.adm);
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a')], [['a']]), ...PIN, workflow: 'main', params: {} });
    await until(() => waits(h.run.events).length === 1);
    expect(h.order).toEqual([]);
    expect(waits(h.run.events)).toEqual(['Waiting for memory on this machine']);
    r.lowMemory = false;
    r.tell();
    await until(() => h.ends.length === 1);
    h.ends.at(0)();
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
  });

  it('a run let go of gives up its place in the queue and any slot it never used', async () => {
    const r = room(1);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a'), agent('b')], [['a', 'b']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.ends.length === 1 && waits(h.run.events).length === 1);
    h.run.close();
    expect(r.dropped).toEqual([`r1/${[...h.run.state.effects.values()].find((e) => e.waiting !== undefined)?.id ?? ''}`]);
    expect(r.queue()).toEqual([]);
    h.ends.at(0)();
    await until(() => r.busy.size === 0);
  });
});

describe('an engine that shuts down waits for its workers (FLOW-135, ES3)', () => {
  it('shutdown settles only once the worker told to stop has let go, and its slot is back by then', async () => {
    const r = room(2);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a')], [['a']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.ends.length === 1);
    const logged = h.run.events.length;
    let down = false;
    const shut = h.run.shutdown().then(() => {
      down = true;
    });
    // told to stop at once, as close does; this worker goes on regardless, and shutdown waits for it
    expect(h.turns[0]?.signal.aborted).toBe(true);
    expect(h.run.live).toBe(false);
    for (let i = 0; i < 20; i++) await new Promise<void>((res) => setImmediate(res));
    expect(down).toBe(false);
    expect(r.busy.size).toBe(1);
    h.ends.at(0)();
    await shut;
    expect(r.busy.size).toBe(0);
    // an answer after the engine let go is not recorded
    expect(h.run.events).toHaveLength(logged);
  });

  it('shutdown with no worker at work settles at once', async () => {
    const h = held(room(1).adm);
    await h.run.open();
    await h.run.shutdown();
    expect(h.run.live).toBe(false);
  });
});

describe('a stopped run counts no work it will never do (FLOW-128)', () => {
  it('Stop gives up the steps that asked for room and never began, gives their tickets back, and counts the begun one only until its worker lets go', async () => {
    const r = room(1);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a'), agent('b'), agent('c')], [['a', 'b', 'c']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.ends.length === 1 && waits(h.run.events).length === 2);
    expect(h.run.working()).toBe(1);
    const waitingTickets = [...h.run.state.effects.values()].filter((e) => e.waiting !== undefined).map((e) => `r1/${e.id}`);
    await h.run.stop();
    // b and c asked for room and never began: given up with the Stop, their tickets back in the room
    expect(inFlight(h.run.state).map((ef) => [ef.inst, ef.started])).toEqual([['main:a', true]]);
    expect(r.dropped).toEqual(waitingTickets);
    expect(r.queue()).toEqual([]);
    // a began: its worker was told to stop, and it counts until it lets go; its late answer is not recorded
    expect(h.run.working()).toBe(1);
    const seq = h.run.state.seq;
    h.ends.at(0)();
    await until(() => h.run.working() === 0);
    expect(h.run.state.seq).toBe(seq);
    expect(h.run.state.stopped).toBe(true);
    // nothing starts while the run is stopped, room or not
    r.tell();
    await until(() => r.busy.size === 0);
    expect(h.order).toEqual(['main:a']);
    // Resume asks for each again, and the run ends as it would have
    await h.run.resume();
    for (let n = 2; n <= 4; n++) {
      await until(() => h.ends.length >= n);
      h.ends.at(n - 1)();
    }
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
    expect(h.order).toEqual(['main:a', 'main:a', 'main:b', 'main:c']);
    expect(h.run.working()).toBe(0);
  });

  it('a log that stopped with steps waiting for room opens with nothing working, as written, and resumes', async () => {
    const r = room(1);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a'), agent('b')], [['a', 'b']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.ends.length === 1 && waits(h.run.events).length === 1);
    await h.run.stop();
    h.ends.at(0)();
    await until(() => h.run.working() === 0);
    h.run.close();
    expect(h.run.working()).toBe(0);
    // the log as an engine before this fix wrote it: Stopped after an EffectWaiting with no EffectStarted
    const lines = h.log.of('r1');
    expect(lines.map((e) => e.type).slice(-2)).toEqual(['EffectWaiting', 'Stopped']);
    expect(lines.filter((e) => e.type === 'EffectStarted')).toHaveLength(1);
    expect(inFlight(fold(lines)).filter((ef) => ef.started !== true)).toEqual([]);
    // a new engine opens it: no migration, no line written, nothing counted
    const again = held(room(1).adm);
    again.log.runs.set('r1', structuredClone(lines));
    await again.run.open();
    expect(again.run.events).toHaveLength(lines.length);
    expect(again.run.working()).toBe(0);
    await again.run.resume();
    for (let n = 1; n <= 2; n++) {
      await until(() => again.ends.length >= n);
      again.ends.at(n - 1)();
    }
    await until(() => again.run.state.ended !== undefined);
    expect(again.run.state.ended?.result).toBe('success');
  });
});

describe("a step's next turn waits for its own last worker to let go (FLOW-129)", () => {
  const STILL = 'Waiting: its last turn is still stopping';
  const one = { plan: planOf([agent('a')], [['a']]), ...PIN, workflow: 'main', params: {} };
  /** The effect of `inst` in flight now, as its fold holds it. */
  const now = (run: Run, inst: string) => inFlight(run.state).find((ef) => ef.inst === inst);
  /** A check in the same stage as `a`, whose fail goes round `loop` (it starts again with `a` unless the loop says otherwise). */
  const withCheck = (fail: { key: string; max: number; resets: string[]; to: string; exhausted: string }) =>
    planOf([agent('a'), { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: fail } }], [['a', 'c']]);

  it('Resume right after Stop: the new turn waits, said once however often the run pumps, counts once, and starts once when the old worker lets go', async () => {
    const r = room(2);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start(one);
    await until(() => h.ends.length === 1);
    expect(h.run.working()).toBe(1);
    await h.run.stop();
    expect(h.run.working()).toBe(1);
    await h.run.resume();
    // a's worker was told to stop and has not let go: the new turn is in flight, not handed out, not in the room
    const next = now(h.run, 'main:a');
    expect(next?.started).toBeUndefined();
    expect(next?.waiting).toBe(STILL);
    expect(h.order).toEqual(['main:a']);
    expect(h.run.working()).toBe(1);
    expect(r.asks.filter((q) => q.ticket === `r1/${next?.id ?? ''}`)).toEqual([]);
    for (let i = 0; i < 3; i++) await h.run.pump();
    expect(waits(h.run.events)).toEqual([STILL]);
    expect(h.order).toEqual(['main:a']);
    // the old worker lets go: its own answer wakes the new turn, which starts exactly once
    h.ends.at(0)();
    await until(() => h.ends.length === 2);
    await h.run.pump();
    expect(h.order).toEqual(['main:a', 'main:a']);
    expect(h.run.state.effects.get(next?.id ?? '')?.started).toBe(true);
    expect(h.run.working()).toBe(1);
    h.ends.at(1)();
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
    expect(h.order).toHaveLength(2);
    expect(waits(h.run.events)).toEqual([STILL]);
    expect(h.run.working()).toBe(0);
    h.run.close();
    expect(h.run.working()).toBe(0);
  });

  it('Stop, then the old worker lets go: nothing counts, and Resume starts the turn at once with no wait', async () => {
    const h = held(room(2).adm);
    await h.run.open();
    await h.run.start(one);
    await until(() => h.ends.length === 1);
    await h.run.stop();
    h.ends.at(0)();
    await until(() => h.run.working() === 0);
    await h.run.resume();
    await until(() => h.ends.length === 2);
    expect(waits(h.run.events)).toEqual([]);
    expect(h.run.working()).toBe(1);
  });

  it('a room of 1: the new turn takes the slot its old worker gave back, with no wait for room', async () => {
    const r = room(1);
    const h = held(r.adm);
    await h.run.open();
    await h.run.start(one);
    await until(() => h.ends.length === 1);
    await h.run.stop();
    await h.run.resume();
    expect(r.busy.size).toBe(1);
    h.ends.at(0)();
    await until(() => h.ends.length === 2);
    expect(waits(h.run.events)).toEqual([STILL]);
    expect(r.busy.size).toBe(1);
    h.ends.at(1)();
    await until(() => h.run.state.ended !== undefined);
    expect(r.busy.size).toBe(0);
  });

  it('a loop reset of a step at work: its next turn waits for the turn the check sent back', async () => {
    const h = held(room(4).adm, { checks: [false] });
    await h.run.open();
    await h.run.start({ ...one, plan: withCheck({ key: 'main.back', max: 1, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' }) });
    await until(() => h.run.state.loops.get('main|main.back') === 1 && h.run.state.insts.get('main:c')?.status === 'done');
    for (let i = 0; i < 3; i++) await h.run.pump();
    // a starts again with a read of its outputs, which is not a turn: it stays in flight, unsaid, until the old turn lets go
    expect(h.turns[0]?.signal.aborted).toBe(true);
    expect(now(h.run, 'main:a')?.input.kind).toBe('snapshot');
    expect(h.order).toEqual(['main:a']);
    expect(h.run.working()).toBe(1);
    h.ends.at(0)();
    await until(() => h.ends.length === 2);
    expect(h.order).toEqual(['main:a', 'main:a']);
    expect(h.run.working()).toBe(1);
    h.ends.at(1)();
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
    expect(waits(h.run.events)).toEqual([]);
  });

  it('a loop reset of a step that keeps its session, while its last turn is still stopping: the kept try waits for it, then goes on in the same session (ADR-0063)', async () => {
    type Turn = Extract<EffectInput, { kind: 'turn' }>;
    const turns: Array<{ i: Turn; end: () => void }> = [];
    let goC = (): void => undefined;
    const cHeld = new Promise<void>((r) => (goC = r));
    let cTries = 0;
    let aChecks = 0;
    const workers = {
      perform: async (i: EffectInput): Promise<EffectResult> => {
        if (i.kind === 'turn') {
          await new Promise<void>((r) => turns.push({ i, end: r }));
          return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: i.session ?? `s-${i.inst}`, hashes: Object.fromEntries(i.outputs.map((p) => [p, '1'])) };
        }
        // c fails once, when the test lets it; a's own check fails its first turn once
        if (i.kind === 'script') {
          if ((cTries += 1) === 1) await cHeld;
          return { kind: 'script', passed: cTries > 1, output: 'c failed' };
        }
        if (i.kind === 'check') return { kind: 'check', passed: (aChecks += 1) > 1, output: 'fix it' };
        return plainResult(i);
      },
    };
    const run = new Run('r1', { log: new MemLog(), workers, admission: room(4).adm, now: clock(), onError: (_r, e) => reported.push(e) });
    await run.open();
    const a = agent('a', { session: 'keep', brief: { text: 'Do a.', outputs: ['out/a.md'], checks: [{ name: 'lint', script: 'lint', args: [] }], params: [] } });
    const c: PlanStep = { id: 'c', key: 'main.c', name: 'Check', kind: 'check', script: 'c.sh', args: [], tries: [], pass: { go: { skip: [] } }, fail: { loop: { key: 'main.back', max: 1, resets: ['main.a', 'main.c'], to: 'a', exhausted: 'halt' } } };
    await run.start({ ...one, plan: planOf([a, c], [['a', 'c']]) });
    // a's first turn ends with its session; its check fails, so its second turn goes on in that session
    await until(() => turns.length === 1);
    turns[0]?.end();
    await until(() => turns.length === 2);
    expect([turns[1]?.i.fresh, turns[1]?.i.session, turns[1]?.i.keep]).toEqual([false, 's-main:a', undefined]);
    // c fails while that turn works: the loop resets a, whose worker is told to stop and has not let go
    goC();
    await until(() => run.state.loops.get('main|main.back') === 1 && now(run, 'main:a')?.input.kind === 'snapshot');
    for (let i = 0; i < 3; i++) await run.pump();
    // the kept try starts with a read of its outputs, which waits, unsaid, for the old turn to let go; it holds the session it goes on in
    expect(run.state.insts.get('main:a')?.session).toBe('s-main:a');
    expect(now(run, 'main:a')?.started).toBeUndefined();
    expect(turns).toHaveLength(2);
    // the old worker lets go: the kept try starts once, in the same session
    turns[1]?.end();
    await until(() => turns.length === 3);
    expect([turns[2]?.i.fresh, turns[2]?.i.session, turns[2]?.i.keep]).toEqual([false, 's-main:a', true]);
    turns[2]?.end();
    await until(() => run.state.ended !== undefined);
    expect(run.state.ended?.result).toBe('success');
    expect(turns).toHaveLength(3);
  });

  it('a jump that skips a step at work and enters it again: its new turn waits for the old one', async () => {
    const h = held(room(4).adm, { checks: [false, false] });
    await h.run.open();
    // the check sends itself back once; out of tries, it jumps to a, which is at work
    await h.run.start({ ...one, plan: withCheck({ key: 'main.self', max: 1, resets: ['main.c'], to: 'c', exhausted: 'a' }) });
    await until(() => h.run.events.some((e) => e.type === 'Jumped') && now(h.run, 'main:a') !== undefined);
    for (let i = 0; i < 3; i++) await h.run.pump();
    expect(h.run.state.insts.get('main:c')?.status).toBe('skipped');
    expect(h.turns[0]?.signal.aborted).toBe(true);
    expect(now(h.run, 'main:a')?.input.kind).toBe('snapshot');
    expect(h.order).toEqual(['main:a']);
    expect(h.run.working()).toBe(1);
    h.ends.at(0)();
    await until(() => h.ends.length === 2);
    expect(h.order).toEqual(['main:a', 'main:a']);
    h.ends.at(1)();
    await until(() => h.run.state.ended !== undefined);
    expect(waits(h.run.events)).toEqual([]);
  });

  it('a step cap of 1: the waiting copy neither asks the room nor takes a place there, so its sibling goes first', async () => {
    const r = room(1);
    const h = held(r.adm, { lists: { 'l.md': ['- one', '- two'] }, gate: 'l.md' });
    await h.run.open();
    await h.run.start({ ...one, plan: planOf([agent('a', { items: { list: 'l.md', max: 2, first: false } })], [['a']]) });
    await h.run.control({ change: { what: 'cap', step: 'main.a', at: 1 } });
    h.openList();
    await until(() => h.ends.length === 1 && waits(h.run.events).length === 1);
    expect(h.order).toEqual(['main:a#1']);
    await h.run.stop();
    await h.run.resume();
    const next = now(h.run, 'main:a#1');
    expect(next?.waiting).toBe(STILL);
    expect(r.queue()).not.toContain(`r1/${next?.id ?? ''}`);
    expect(r.queue()).toEqual([`r1/${now(h.run, 'main:a#2')?.id ?? ''}`]);
    // the old worker lets go: the sibling, first in the room, goes; the copy that waited asks after it
    h.ends.at(0)();
    await until(() => h.ends.length === 2);
    expect(h.order).toEqual(['main:a#1', 'main:a#2']);
    h.finish('main:a#2');
    await until(() => h.ends.length === 3);
    expect(h.order).toEqual(['main:a#1', 'main:a#2', 'main:a#1']);
    h.finish('main:a#1');
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
  });
});

/** One slice: a nested workflow of two turns (`plan`, then `build`), so a copy has a time between turns. */
const sliceWf = (inner?: 'items'): PlanWf => {
  const out = (f: string) => ({ checks: [], params: [], outputs: [`.work/runs/{run}/copies/{copy}/${f}`] });
  const steps: Record<string, PlanStep> =
    inner === 'items'
      ? { part: { ...agent('part', { items: { list: 'parts.md', max: 2, first: false } }), key: 'slice.part', brief: { text: 'Do {line}.', ...out('part-{item}.md') } } }
      : { plan: { ...agent('plan'), key: 'slice.plan', brief: { text: 'Plan.', ...out('plan.md') } }, build: { ...agent('build'), key: 'slice.build', brief: { text: 'Build.', ...out('build.md') } } };
  return {
    id: 'slice',
    name: 'Slice',
    stages: [['in'], ...Object.keys(steps).map((k) => [k]), ['fin']],
    steps: { in: { id: 'in', key: 'slice.in', name: 'In', kind: 'trigger' }, ...steps, fin: { id: 'fin', key: 'slice.fin', name: 'Fin', kind: 'end', result: 'success' } },
    isRoot: false,
  };
};
/** Five slices, as many at once as the workflow allows (5): the QA grill run's shape (2026-12-07). */
const slices = (inner?: 'items') =>
  planOf(
    [{ id: 'each', key: 'main.each', name: 'Slice', kind: 'workflow', workflow: 'slice', copyIn: [], copies: { runner: 'r', me: 'each-<n>', skill: 'slice', items: { list: 'slices.md', max: 5, first: false }, own: '.work/runs/{run}/copies/{copy}/slice.md', max: 5, first: false, gather: [] } }],
    [['each']],
    { slice: sliceWf(inner) },
  );
const FIVE = ['- one', '- two', '- three', '- four', '- five'];
const copyOfTurn = (inst: string) => inst.slice(0, inst.indexOf(':'));
/** The most copies of `main.each` the run's fold ever showed open, event by event. */
function mostOpen(lines: readonly EngineEvent[]): number {
  let s: RunState = emptyState();
  let most = 0;
  for (const e of lines) {
    s = apply(s, e);
    most = Math.max(most, openCopies(s).get('main.each')?.length ?? 0);
  }
  return most;
}
/** Copies whose turns have begun, in the order they began. */
const copiesBegun = (order: readonly string[]) => [...new Set(order.map(copyOfTurn))];

/** A run of five slices, its list held until the test has set its controls; `cap` caps the copies step before any copy opens. */
async function slicesRun(o: { slots?: number; cap?: number; inner?: 'items'; more?: (run: Run) => Promise<void> } = {}) {
  const r = room(o.slots ?? 10);
  const h = held(r.adm, { lists: { 'slices.md': FIVE, 'parts.md': ['- p1', '- p2'] }, gate: 'slices.md' });
  await h.run.open();
  await h.run.start({ plan: slices(o.inner), ...PIN, workflow: 'main', params: {} });
  if (o.cap !== undefined) await h.run.control({ change: { what: 'cap', step: 'main.each', at: o.cap } });
  await o.more?.(h.run);
  h.openList();
  return { r, h };
}

describe("a run's controls reach the machine's room (ADR-0060, ADR-0061 amendment 1)", () => {
  it('a cap of 2 on 5 copies: one pass of five first asks lets 2 copies in, at most 2 are ever open, and the third begins only after a copy ends', async () => {
    const { r, h } = await slicesRun({ cap: 2 });
    // the race: the five copies ask for their first turn in one pump, before any EffectStarted is folded
    await until(() => h.turns.length === 2 && waits(h.run.events).length === 3);
    expect(waits(h.run.events)).toEqual(Array.from({ length: 3 }, () => 'Waiting: Slice runs at most 2 copies at once'));
    const firstTwo = copiesBegun(h.order);
    expect(firstTwo).toHaveLength(2);
    // every ask names the copy it lies in, and the cap of the copies step above it
    expect(r.asks[0]?.controls.copyCaps).toEqual([{ key: 'main.each', name: 'Slice', at: 2, copy: copyOfTurn(h.order[0] ?? ''), open: [] }]);
    const over = () => h.run.state.ended !== undefined;
    for (let i = 0; i < 40 && !over(); i++) {
      await until(() => h.working().length > 0 || over());
      const x = h.working()[0];
      if (x) h.finish(x.inst);
      await until(() => h.working().length > 0 || over());
    }
    expect(h.run.state.ended?.result).toBe('success');
    expect(copiesBegun(h.order)).toHaveLength(5);
    expect(mostOpen(h.run.events)).toBe(2);
    // the third copy's first turn starts only after one of the first two ended
    const third = copiesBegun(h.order)[2] ?? '';
    const effOf = new Map(h.run.events.flatMap((e) => (e.type === 'EffectRequested' && e.inst !== undefined ? [[e.id, e.inst] as const] : [])));
    const began = h.run.events.findIndex((e) => e.type === 'EffectStarted' && copyOfTurn(effOf.get(e.id) ?? '') === third);
    const firstEnd = h.run.events.findIndex((e) => e.type === 'ScopeEnded' && firstTwo.includes(e.scope));
    expect(firstEnd).toBeGreaterThan(0);
    expect(began).toBeGreaterThan(firstEnd);
  });

  it('a copy between its turns keeps its place: no third copy slips in while it goes from plan to build', async () => {
    const { h } = await slicesRun({ cap: 2 });
    await until(() => h.turns.length === 2);
    const [a = '', b = ''] = copiesBegun(h.order);
    h.finish(`${a}:plan`);
    // its build begins; between the two turns the copy held no worker, and still its place
    await until(() => h.working().some((x) => x.inst === `${a}:build`));
    expect(copiesBegun(h.order)).toEqual([a, b]);
    expect(h.working().map((x) => x.inst).sort()).toEqual([`${a}:build`, `${b}:plan`]);
    expect(mostOpen(h.run.events)).toBe(2);
  });

  it('raising the cap mid-run lets the next copy begin, and other runs on the machine are told (changed)', async () => {
    const { r, h } = await slicesRun({ cap: 2 });
    await until(() => h.turns.length === 2);
    const told = r.changed;
    await h.run.control({ change: { what: 'cap', step: 'main.each', at: 3 } });
    expect(r.changed).toBe(told + 1);
    await until(() => copiesBegun(h.order).length === 3);
    expect(waits(h.run.events).at(-1)).toBe('Waiting: Slice runs at most 3 copies at once');
  });

  it('a halted copy frees its place: the next copy begins, and the halted one waits like a new one after its Retry', async () => {
    const { h } = await slicesRun({ cap: 2 });
    await until(() => h.turns.length === 2);
    const [a = '', b = ''] = copiesBegun(h.order);
    h.finish(`${a}:plan`, true);
    await until(() => copiesBegun(h.order).length === 3);
    expect(h.run.state.insts.get(`${a}:plan`)?.status).toBe('halted');
    expect(openCopies(h.run.state).get('main.each')?.sort()).toEqual([b, copiesBegun(h.order)[2]].sort());
    // Retry: two copies are open, so its next start waits, with its reason
    const halt = h.run.state.insts.get(`${a}:plan`)?.halt?.id ?? '';
    await h.run.resumeHalt({ halt, action: 'retry' });
    await until(() => waits(h.run.events).filter((w) => w === 'Waiting: Slice runs at most 2 copies at once').length >= 4);
    expect(h.working().map((x) => copyOfTurn(x.inst))).not.toContain(a);
  });

  it('every cap on the chain binds: an item cap of 1 inside copies capped at 2', async () => {
    const { r, h } = await slicesRun({ cap: 2, inner: 'items', more: (run) => run.control({ change: { what: 'cap', step: 'slice.part', at: 1 } }) });
    const over = () => h.run.state.ended !== undefined;
    for (let i = 0; i < 40 && !over(); i++) {
      await until(() => h.working().length > 0 || over());
      if (over()) break;
      expect(h.working()).toHaveLength(1);
      const x = h.working()[0];
      if (x) h.finish(x.inst);
    }
    await until(over);
    expect(h.run.state.ended?.result).toBe('success');
    expect(h.most()).toBe(1);
    expect(mostOpen(h.run.events)).toBeLessThanOrEqual(2);
    expect(waits(h.run.events)).toContain('Waiting: this step runs at most 1 at once');
    // each ask of an item carries both caps, its own step's and its copies step's: the room applies every one
    expect(r.asks.filter((q) => q.step === 'slice.part').every((q) => q.controls.stepCap === 1 && q.controls.copyCaps?.[0]?.at === 2)).toBe(true);
  });

  it('pause: nothing new starts, what works goes on; resume: the waiting step starts', async () => {
    const r = room(10);
    const h = held(r.adm, { lists: { 'l.md': ['- one', '- two', '- three', '- four'] } });
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a', { items: { list: 'l.md', max: 3, first: false } })], [['a']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.turns.length === 3);
    await h.run.control({ change: { what: 'pause', paused: true } });
    h.finish('main:a#1');
    await until(() => waits(h.run.events).includes('Waiting: the run is paused'));
    expect(h.turns).toHaveLength(3);
    expect(h.working().every((x) => !x.signal.aborted)).toBe(true);
    const started = h.run.events.filter((e) => e.type === 'EffectStarted').length;
    await h.run.control({ change: { what: 'pause', paused: false } });
    await until(() => h.turns.length === 4);
    expect(h.run.events.filter((e) => e.type === 'EffectStarted')).toHaveLength(started + 1);
  });

  it('Undo of a pause restores the run: the waiting step starts', async () => {
    const r = room(10);
    const h = held(r.adm, { lists: { 'l.md': ['- one', '- two'] } });
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a', { items: { list: 'l.md', max: 1, first: false } })], [['a']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.turns.length === 1);
    await h.run.control({ change: { what: 'pause', paused: true } });
    const seq = h.run.state.seq;
    h.finish('main:a#1');
    await until(() => waits(h.run.events).includes('Waiting: the run is paused'));
    await h.run.control({ undo: seq });
    await until(() => h.turns.length === 2);
    expect(h.turns[1]?.inst).toBe('main:a#2');
  });

  it('a held item waits while its siblings go; Undo of the hold lets it go', async () => {
    const r = room(10);
    const h = held(r.adm, { lists: { 'l.md': ['- one', '- two', '- three', '- four'] } });
    await h.run.open();
    await h.run.start({ plan: planOf([agent('a', { items: { list: 'l.md', max: 2, first: false } })], [['a']]), ...PIN, workflow: 'main', params: {} });
    await until(() => h.turns.length === 2);
    await h.run.control({ change: { what: 'hold', copy: 'main:a#3', held: true } });
    const seq = h.run.state.seq;
    h.finish('main:a#1');
    // item 3 takes the free place and waits there, held; item 4 goes once item 2 ends
    await until(() => waits(h.run.events).includes('Waiting: this copy is held'));
    h.finish('main:a#2');
    await until(() => h.turns.length === 3);
    expect(h.turns[2]?.inst).toBe('main:a#4');
    await h.run.control({ undo: seq });
    await until(() => h.turns.length === 4);
    expect(h.turns[3]?.inst).toBe('main:a#3');
  });

  it("a hold on a copy's scope holds the steps inside it; its siblings go on; release lets it go", async () => {
    const { h } = await slicesRun();
    await until(() => h.turns.length === 5);
    await h.run.control({ change: { what: 'hold', copy: 'main/each#2', held: true } });
    h.finish('main/each#2:plan');
    h.finish('main/each#1:plan');
    await until(() => h.working().some((x) => x.inst === 'main/each#1:build') && waits(h.run.events).includes('Waiting: this copy is held'));
    expect(h.working().map((x) => x.inst)).not.toContain('main/each#2:build');
    await h.run.control({ change: { what: 'hold', copy: 'main/each#2', held: false } });
    await until(() => h.working().some((x) => x.inst === 'main/each#2:build'));
  });

  it("priority: two runs share one room, and the high run's waiting step starts first once a slot frees", async () => {
    const r = room(1);
    const x = held(r.adm, { id: 'rx' });
    const a = held(r.adm, { id: 'ra' });
    const b = held(r.adm, { id: 'rb' });
    const one = (id: string) => ({ plan: planOf([agent(id)], [[id]]), ...PIN, workflow: 'main', params: {} });
    for (const [h, id] of [[x, 'x'], [a, 'a'], [b, 'b']] as const) {
      await h.run.open();
      await h.run.start(one(id));
    }
    await until(() => x.turns.length === 1 && waits(a.run.events).length === 1 && waits(b.run.events).length === 1);
    // b asked after a; it is made high: the room orders it first, and every waiting run looks again
    await b.run.control({ change: { what: 'priority', priority: 'high' } });
    expect(r.changed).toBe(1);
    expect(r.asks.filter((q) => q.run === 'rb').at(-1)?.controls).toEqual({ priority: 1 });
    x.finish('main:x');
    await until(() => b.turns.length === 1);
    expect(a.turns).toHaveLength(0);
    b.finish('main:b');
    await until(() => a.turns.length === 1);
    await a.run.control({ change: { what: 'priority', priority: 'low' } });
    expect(r.asks.filter((q) => q.run === 'ra').at(-1)?.controls).toEqual({});
  });
});
