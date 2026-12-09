/** The fold's boundary and bounds: what it takes, what it refuses, by name (docs/run-view-spec.md RV1–RV4). */
import { describe, expect, it } from 'vitest';
import type { EngineEvent } from '@flowbench/contracts';
import { RunFold, RunViewFault, SHOWN, VIEW_LIMITS } from '../src/index.js';
import { agent, askingAgent, askOnce, drive, golden, logOf, planOf, started } from './support.js';

const plan = planOf([agent('design')], [['design']]);

function refused(f: () => unknown): RunViewFault {
  try {
    f();
  } catch (e) {
    if (e instanceof RunViewFault) return e;
    throw e;
  }
  throw new Error('expected a RunViewFault');
}

describe('RV1 every line is proven by the event contract before it is folded', () => {
  it('RV1: a line that breaks the contract is refused as invalid, and the view goes on', () => {
    const f = new RunFold();
    const [first, second] = logOf([started(plan), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }]);
    f.apply(first);
    const at = second?.at;
    expect(refused(() => { f.apply({ ...second, inst: 7 }); }).code).toBe('invalid');
    expect(refused(() => { f.apply({ seq: 2, at }); }).code).toBe('invalid');
    expect(refused(() => { f.apply(null); }).code).toBe('invalid');
    expect(refused(() => { f.apply({ ...second, at: 'yesterday' }); }).code).toBe('invalid');
    f.apply(second);
    expect(f.seq).toBe(2);
  });

  it('RV1, ADR-0055: a line of a type a newer engine added keeps its place and changes nothing; a field it added is dropped', () => {
    const f = new RunFold();
    const [first, second, third] = logOf([started(plan), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'InstanceReady', inst: 'main:design', attempt: 1 }]);
    f.apply(first);
    const at = second?.at;
    const before = f.view();
    f.apply({ seq: 2, at, type: 'SomethingNewer', anything: { x: 1 } });
    expect(f.seq).toBe(2);
    // only when the run last heard from the engine moves
    expect(f.view()).toEqual({ ...before, run: { ...before.run, lastEventAt: at } });
    f.apply({ ...third, seq: 3, fromTheFuture: true });
    expect(f.seq).toBe(3);
    expect(refused(() => { f.apply({ seq: 5, at, type: 'SomethingNewer' }); }).code).toBe('gap');
  });

  it('RV1: a RunStarted whose plan breaks the plan contract is refused as invalid', () => {
    const bad = { ...plan, entries: [{ command: 'x', workflow: 'nowhere', trigger: 'start' }], workflows: { main: { ...plan.workflows['main'], stages: [['start'], ['ghost']] } } };
    const [e] = logOf([started(plan)]);
    expect(refused(() => { new RunFold().apply({ ...e, plan: bad }); }).code).toBe('invalid');
  });
});

describe('RV2 events come in seq order with no gap', () => {
  const log = logOf([started(plan), { type: 'InstanceReady', inst: 'main:design', attempt: 1 }, { type: 'Stopped' }]);
  const [a, b, c] = log;

  it('RV2: a gap is refused as a gap, naming the missing seq', () => {
    const f = new RunFold();
    f.apply(a);
    const x = refused(() => { f.apply(c); });
    expect(x.code).toBe('gap');
    expect(x.message).toContain('seq 2 is missing');
    expect(x.name).toBe('RunViewFault');
  });

  it('RV2: a repeat is refused as a repeat, and the view is as it was', () => {
    const f = new RunFold();
    f.apply(a);
    f.apply(b);
    expect(refused(() => { f.apply(b); }).code).toBe('repeat');
    expect(refused(() => { f.apply(a); }).code).toBe('repeat');
    f.apply(c);
    expect(f.view().run.state).toBe('stopped');
  });
});

describe('RV3 an event the engine fold cannot place is a fault, and the view refuses everything after it', () => {
  it('RV3: an answer to nothing asked is unplaceable; later events and views are refused as broken', () => {
    const f = new RunFold();
    const log = logOf([started(plan), { type: 'Answered', item: 'ask9', answer: 'yes' }, { type: 'Stopped' }]);
    f.apply(log[0]);
    const x = refused(() => { f.apply(log[1]); });
    expect(x.code).toBe('unplaceable');
    expect(refused(() => { f.apply(log[2]); }).code).toBe('broken');
    expect(refused(() => f.view()).code).toBe('broken');
    expect(refused(() => f.summary()).code).toBe('broken');
  });

  it('RV3: a log that does not start with RunStarted is unplaceable, and nothing is drawn before it', () => {
    expect(refused(() => new RunFold().view()).code).toBe('unplaceable');
    const [e] = logOf([{ type: 'Stopped' }]);
    expect(refused(() => { new RunFold().apply(e); }).code).toBe('unplaceable');
  });

  it('RV3: a fault outside the engine fold (a step the plan lacks) is unplaceable too', () => {
    const log = logOf([started(plan), { type: 'InstanceReady', inst: 'main:ghost', attempt: 1 }]);
    const f = new RunFold();
    f.apply(log[0]);
    expect(refused(() => { f.apply(log[1]); }).code).toBe('unplaceable');
  });
});

describe('RV4 every list the view keeps is bounded, and reaching a bound is a named fault', () => {
  it('RV4: the bounds are whole numbers no higher than VIEW_LIMITS', () => {
    expect(refused(() => new RunFold({ limits: { lines: 0 } })).code).toBe('bound');
    expect(refused(() => new RunFold({ limits: { lanes: VIEW_LIMITS.lanes + 1 } })).code).toBe('bound');
    expect(refused(() => new RunFold({ limits: { items: 1.5 } })).code).toBe('bound');
  });

  const reach = (log: readonly EngineEvent[], limits: ConstructorParameters<typeof RunFold>[0]): RunViewFault => {
    const f = new RunFold(limits);
    return refused(() => {
      for (const e of log) f.apply(e);
    });
  };

  it('RV4: events, transcript lines and remembered places each have a bound', async () => {
    const d = await drive(planOf([agent('design'), agent('build')], [['design'], ['build']]));
    for (const [name, words] of [
      ['events', 'The events of the run'],
      ['lines', 'The transcript of the run'],
      ['places', 'The instances of the run'],
      ['lanes', 'The lanes of the run'],
    ] as const) {
      const x = reach(d.log, { limits: { [name]: 1 } });
      expect(x.code, name).toBe('bound');
      expect(x.message, name).toContain(words);
    }
  });

  it('RV4: items, turns and passes each have a bound', async () => {
    const { plan: copies, workflow } = golden('examples/dogfood/copies.runplan.json');
    const d = await drive(copies, { workflow });
    const ask = d.log.find((e) => e.type === 'AskedPerson');
    if (ask?.type !== 'AskedPerson') throw new Error('the gate asked nothing');
    await d.run.answer({ item: ask.item, answer: 'reject', comment: 'Shorter' });
    await d.settle();
    expect(reach(d.log, { limits: { passes: 1 } }).message).toContain('The passes of copies blocks');
    expect(reach(d.log, { limits: { items: 1 } }).message).toContain('The items of the run');
    const two = await drive(planOf([askingAgent('design')], [['design']]), { answer: askOnce() });
    const q = two.log.find((e) => e.type === 'AskedPerson');
    if (q?.type !== 'AskedPerson') throw new Error('nothing asked');
    await two.run.answer({ item: q.item, answer: 'Go on' });
    await two.settle();
    expect(reach(two.log, { limits: { turns: 1 } }).message).toContain('The turns of lane');
  });
});

describe('RV40 one table of states (ADR-0051, runs (r))', () => {
  it('RV40: every engine status is shown one way; a halt needs you and is never failed', () => {
    const statuses = ['pending', 'ready', 'waiting-slot', 'working', 'stopped', 'waiting-person', 'halted', 'done', 'skipped', 'cancelled'] as const;
    expect(Object.keys(SHOWN).sort()).toEqual([...statuses].sort());
    expect(SHOWN.halted).toEqual({ step: 'blocked', lane: 'waiting', needsYou: true });
    for (const st of statuses) expect(SHOWN[st].lane === 'failed' || SHOWN[st].step === 'failed').toBe(false);
    expect(statuses.filter((st) => SHOWN[st].needsYou)).toEqual(['waiting-person', 'halted']);
  });
});

describe('ADR-0061: a step waiting for room on the machine', () => {
  it('says why on its lane and in the transcript until it starts', async () => {
    const d = await drive(planOf([agent('design')], [['design']]));
    const i = d.log.findIndex((e) => e.type === 'EffectRequested' && e.input.kind === 'turn');
    const req = d.log[i];
    if (req?.type !== 'EffectRequested') throw new Error('no turn asked for');
    const why = 'Waiting for a slot on this machine (2 of 2 busy)';
    const waiting: EngineEvent = { type: 'EffectWaiting', id: req.id, why, seq: 0, at: req.at };
    const evs = [...d.log.slice(0, i + 1), waiting, ...d.log.slice(i + 1)].map((e, k) => ({ ...e, seq: k + 1 }));
    const f = new RunFold();
    let then: ReturnType<RunFold['view']> | undefined;
    for (const e of evs) {
      f.apply(e);
      if (e.type === 'EffectWaiting') then = f.view();
    }
    const lane = then?.run.lanes.find((l) => l.key === 'main.design');
    expect(lane?.now).toBe(why);
    expect(then?.lines.at(-1)).toMatchObject({ kind: 'notice', text: `${why}.`, lane: lane?.id });
    // started: the reason is gone from the lane, the transcript keeps it
    expect(f.view().run.lanes.find((l) => l.key === 'main.design')?.now).not.toBe(why);
    expect(f.view().lines.some((l) => l.text === `${why}.`)).toBe(true);
  });
});
