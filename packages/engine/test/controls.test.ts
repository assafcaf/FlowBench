/**
 * Run controls (ADR-0060): each is proven against the run, refused with its reason, recorded as a
 * `RunControlled` fact, folded into `controls`, and undone by a fact of its own. A run whose log
 * holds no control (one started before controls existed) folds to none and takes them.
 */
import type { EffectInput, EffectResult, PlanWf } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { Run, apply, controlOf, copyOf, emptyState, fanOuts, heldAt, undoOf, type RunState } from '../src/index.js';
import { agent, planOf } from './plans.js';
import { MemLog, PIN, clock, plainResult, present, reported, runWith } from './support.js';

/** Workers whose turns wait until `release`: the run stays at work while the test controls it. */
function gated(lines: string[]) {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let started = 0;
  const workers = {
    perform: async (i: EffectInput): Promise<EffectResult> => {
      if (i.kind === 'list') return { kind: 'list', lines };
      if (i.kind === 'turn') {
        started++;
        await gate;
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: Object.fromEntries(i.outputs.map((p) => [p, 'h1'])) };
      }
      return plainResult(i);
    },
  };
  return {
    workers,
    release: () => {
      open();
    },
    started: () => started,
  };
}

async function until(test: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !test(); i++) await new Promise<void>((r) => setImmediate(r));
  expect(test()).toBe(true);
}

const items = planOf([agent('a', { items: { list: 'l.md', max: 3, first: false } }), agent('b')], [['a'], ['b']]);

const sub: PlanWf = {
  id: 'sub',
  name: 'Sub',
  stages: [['start'], ['w'], ['end']],
  steps: { start: { id: 'start', key: 'sub.start', name: 'Start', kind: 'trigger' }, w: { ...agent('w'), key: 'sub.w' }, end: { id: 'end', key: 'sub.end', name: 'End', kind: 'end', result: 'success' } },
  isRoot: false,
};
const copies = planOf([{ id: 'c', key: 'main.c', name: 'Slices', kind: 'workflow', workflow: 'sub', copyIn: [], copies: { runner: 'r', me: 'c', skill: 'sub', max: 2, first: false, gather: [], items: { list: 'l.md', max: 2, first: false }, own: '.work/runs/{run}/copies/{copy}/l.md' } }], [['c']], { sub });

async function started(plan = items, lines = ['- one', '- two', '- three', '- four']) {
  const log = new MemLog();
  const g = gated(lines);
  const run = runWith('k1', { log, workers: g.workers });
  await run.open();
  await run.start({ plan, ...PIN, workflow: 'main' });
  await until(() => g.started() >= 2);
  return { run, log, ...g };
}

const fold = (log: MemLog): RunState => log.of('k1').reduce((s, e) => apply(s, e), emptyState());

describe('run controls', () => {
  it('lists the fan-out steps a cap may narrow, with the limit each workflow sets', () => {
    expect(fanOuts(items)).toEqual([{ key: 'main.a', name: 'a', kind: 'items', max: 3 }]);
    expect(fanOuts(copies)).toEqual([{ key: 'main.c', name: 'Slices', kind: 'copies', max: 2 }]);
  });

  it('caps the run and one step, at most the workflow fan-out; refuses more with the way that exists', async () => {
    const { run, log, release } = await started();
    await run.control({ change: { what: 'cap', at: 2 }, by: 'assaf', via: 'orchestrator' });
    await run.control({ change: { what: 'cap', step: 'main.a', at: 1 } });
    expect(run.state.controls.cap).toBe(2);
    expect(run.state.controls.stepCaps.get('main.a')).toBe(1);
    expect([...run.state.controlled.values()][0]).toMatchObject({ by: 'assaf', via: 'orchestrator' });
    expect(run.events.filter((e) => e.type === 'RunControlled')).toMatchObject([{ change: { what: 'cap', at: 2 }, prior: { what: 'cap', at: null }, by: 'assaf', via: 'orchestrator' }, { prior: { what: 'cap', step: 'main.a', at: null } }]);
    await expect(run.control({ change: { what: 'cap', at: 4 } })).rejects.toThrow(/at most 3 at once.*new version.*Continue/);
    await expect(run.control({ change: { what: 'cap', step: 'main.a', at: 4 } })).rejects.toThrow(/a runs at most 3 at once/);
    await expect(run.control({ change: { what: 'cap', step: 'main.b', at: 1 } })).rejects.toThrow(/b runs once.*only a fan-out step/);
    await expect(run.control({ change: { what: 'cap', step: 'main.zz', at: 1 } })).rejects.toThrow(/no step main\.zz.*a \(main\.a\)/);
    await expect(run.control({ change: { what: 'cap', at: 2 } })).rejects.toThrow(/Nothing to change: at most 2 at once/);
    await expect(run.control({ change: { what: 'cap', at: 0 } })).rejects.toThrow();
    expect(fold(log).controls).toEqual(run.state.controls);
    release();
    await run.settled();
  });

  it('refuses a cap on a run with no fan-out, and any control on a run that has ended', async () => {
    const log = new MemLog();
    const run = runWith('k2', { log, workers: { perform: (i) => Promise.resolve(plainResult(i)) } });
    await run.open();
    await expect(run.control({ change: { what: 'pause', paused: true } })).rejects.toThrow(/has not started/);
    await run.start({ plan: planOf([agent('b', { brief: { text: 'Do b.', outputs: [], checks: [], params: [] } })], [['b']]), ...PIN, workflow: 'main' });
    await run.settled();
    expect(run.state.ended).toBeDefined();
    await expect(run.control({ change: { what: 'pause', paused: true } })).rejects.toThrow(/has ended.*Continue/);
    const s = emptyState();
    Object.assign(s, run.state, { ended: undefined });
    expect(controlOf(s, { what: 'cap', at: 1 })).toMatchObject({ ok: false, why: expect.stringMatching(/no fan-out step/) as unknown });
  });

  it('pauses and resumes new starts, sets the priority, and refuses what stands already', async () => {
    const { run, release } = await started();
    await run.control({ change: { what: 'pause', paused: true } });
    expect(run.state.controls.paused).toBe(true);
    await expect(run.control({ change: { what: 'pause', paused: true } })).rejects.toThrow(/new starts paused is what stands/);
    await run.control({ change: { what: 'priority', priority: 'high' } });
    expect(run.state.controls.priority).toBe('high');
    await run.control({ change: { what: 'pause', paused: false } });
    expect(run.state.controls.paused).toBe(false);
    release();
    await run.settled();
  });

  it('holds an item, and a copy by its instance or its scope; refuses what is not a copy', async () => {
    const { run, release } = await started();
    const item = present([...run.state.insts.keys()].find((k) => k.startsWith('main:a#')), 'an item of a');
    await run.control({ change: { what: 'hold', copy: item, held: true } });
    expect(heldAt(run.state, item)).toBe(true);
    expect(heldAt(run.state, 'main:b')).toBe(false);
    await expect(run.control({ change: { what: 'hold', copy: 'main:b', held: true } })).rejects.toThrow(/no copy main:b/);
    await expect(run.control({ change: { what: 'hold', copy: 'main:a', held: true } })).rejects.toThrow(/not a copy of a fan-out/);
    await expect(run.control({ change: { what: 'hold', copy: 'nonsense', held: true } })).rejects.toThrow(/no copy nonsense/);
    await run.control({ change: { what: 'hold', copy: item, held: false } });
    expect(heldAt(run.state, item)).toBe(false);
    release();
    await run.settled();

    const c = await started(copies, ['- x', '- y', '- z']);
    expect(copyOf(c.run.state, 'main:c#1')).toEqual({ ok: true, copy: 'main/c#1', done: false });
    expect(copyOf(c.run.state, 'main/c#1')).toEqual({ ok: true, copy: 'main/c#1', done: false });
    await c.run.control({ change: { what: 'hold', copy: 'main:c#1', held: true } });
    expect(c.run.state.controls.held).toEqual(new Set(['main/c#1']));
    expect(heldAt(c.run.state, 'main/c#1:w')).toBe(true);
    expect(heldAt(c.run.state, 'main/c#10:w')).toBe(false);
    c.release();
    await c.run.settled();
  });

  it('undoes a control with a fact that puts back what it replaced; refuses an undo that no longer applies', async () => {
    const { run, log, release } = await started();
    await run.control({ change: { what: 'cap', at: 2 } });
    const first = present(run.events.find((e) => e.type === 'RunControlled'), 'the cap').seq;
    await run.control({ undo: first, by: 'assaf' });
    expect(run.state.controls.cap).toBeUndefined();
    const undo = present(run.events.findLast((e) => e.type === 'RunControlled'), 'the undo');
    expect(undo).toMatchObject({ change: { what: 'cap', at: null }, prior: { what: 'cap', at: 2 }, undoes: first, by: 'assaf' });
    expect(run.state.controlled.get(first)?.undoneBy).toBe(undo.seq);
    await expect(run.control({ undo: first })).rejects.toThrow(/undone already/);
    await expect(run.control({ undo: undo.seq })).rejects.toThrow(/was an undo/);
    await expect(run.control({ undo: 999 })).rejects.toThrow(/No control was set at 999/);

    await run.control({ change: { what: 'cap', at: 2 } });
    const two = present(run.events.findLast((e) => e.type === 'RunControlled'), 'cap 2').seq;
    await run.control({ change: { what: 'cap', at: 1 } });
    await expect(run.control({ undo: two })).rejects.toThrow(/no longer stands.*at most 1 at once stands now/);
    const one = present(run.events.findLast((e) => e.type === 'RunControlled'), 'cap 1').seq;
    await run.control({ undo: one });
    expect(run.state.controls.cap).toBe(2);
    await expect(run.control({ change: { what: 'pause', paused: true }, undo: one })).rejects.toThrow(/never both or neither/);
    await expect(run.control({})).rejects.toThrow(/never both or neither/);
    expect(fold(log).controlled).toEqual(run.state.controlled);
    release();
    await run.settled();
  });

  it('answers a repeated key once, and refuses a key another command used', async () => {
    const { run, release } = await started();
    await run.control({ change: { what: 'cap', at: 2 }, key: 'k-cap' });
    await run.control({ change: { what: 'cap', at: 2 }, key: 'k-cap' });
    expect(run.events.filter((e) => e.type === 'RunControlled')).toHaveLength(1);
    await run.stop({ key: 'k-stop' });
    await expect(run.control({ change: { what: 'pause', paused: true }, key: 'k-stop' })).rejects.toThrow(/was used for Stopped/);
    await run.resume({});
    release();
    await run.settled();
  });

  it('takes controls on a run started before they existed, and keeps them when the run is opened again', async () => {
    const { run, log } = await started();
    expect(run.state.controlled.size).toBe(0);
    run.close();
    // the same log, opened by an engine that knows controls (as after an update): none stand, all may be set
    const again = new Run('k1', { log, workers: { perform: () => new Promise<EffectResult>(() => undefined) }, now: clock(), onError: (_r, e) => reported.push(e) });
    await again.open();
    await again.control({ change: { what: 'cap', at: 2 } });
    again.close();
    const third = new Run('k1', { log, workers: { perform: () => new Promise<EffectResult>(() => undefined) }, now: clock(), onError: (_r, e) => reported.push(e) });
    await third.open();
    expect(third.state.controls.cap).toBe(2);
    expect(undoOf(third.state, present(third.events.find((e) => e.type === 'RunControlled'), 'the cap').seq)).toMatchObject({ ok: true, change: { what: 'cap', at: null } });
    third.close();
  });

  it('a log whose control replaces what does not stand is broken, never folded', () => {
    const at = '2026-01-01T00:00:00.000Z';
    const fresh = (): RunState => Object.assign(emptyState(), { runId: 'k9' });
    expect(() => apply(fresh(), { type: 'RunControlled', change: { what: 'pause', paused: true }, prior: { what: 'pause', paused: true }, seq: 1, at })).toThrow(/not what stands/);
    expect(() => apply(fresh(), { type: 'RunControlled', change: { what: 'pause', paused: true }, prior: { what: 'priority', priority: 'normal' }, seq: 1, at })).toThrow(/another setting/);
    expect(() => apply(fresh(), { type: 'RunControlled', change: { what: 'pause', paused: false }, prior: { what: 'pause', paused: false }, undoes: 3, seq: 1, at })).toThrow(/not one that stands/);
  });
});
