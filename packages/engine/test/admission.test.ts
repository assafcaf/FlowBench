/** ADR-0061: room on the machine. A fan-out larger than the machine's slots waits, in order, and completes. */
import type { EffectInput, EffectResult, EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { Run, type Admission, type StepAsk } from '../src/index.js';
import { MemLog, PIN, clock, plainResult, reported } from './support.js';
import { agent, planOf } from './plans.js';

/** A room of `n` slots, first come first served, whose memory the test turns off and on. */
function room(n: number) {
  const busy = new Set<string>();
  let queue: string[] = [];
  let listeners = new Set<() => void>();
  const o = { lowMemory: false, dropped: [] as string[] };
  const asks: StepAsk[] = [];
  const tell = () => {
    const ls = [...listeners];
    listeners = new Set();
    for (const f of ls) f();
  };
  const adm: Admission = {
    take(ask) {
      const t = ask.ticket;
      asks.push(ask);
      if (!queue.includes(t)) queue.push(t);
      if (queue.indexOf(t) >= n - busy.size) return { wait: `Waiting for a slot on this machine (${String(busy.size)} of ${String(n)} busy)` };
      if (o.lowMemory) return { wait: 'Waiting for memory on this machine' };
      queue = queue.filter((x) => x !== t);
      busy.add(t);
      return {
        release: () => {
          busy.delete(t);
          tell();
        },
      };
    },
    drop(t) {
      o.dropped.push(t);
      queue = queue.filter((x) => x !== t);
    },
    onRoom(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    changed: () => {
      tell();
    },
  };
  return Object.assign(o, { adm, asks, busy, tell, queue: () => queue });
}

/** A run whose turns each wait for the test to let them end; at most how many worked at once. */
function held(adm: Admission) {
  let atOnce = 0;
  let most = 0;
  const order: string[] = [];
  const ends: Array<() => void> = [];
  const workers = {
    perform: async (i: EffectInput): Promise<EffectResult> => {
      if (i.kind !== 'turn') return plainResult(i);
      order.push(i.inst);
      most = Math.max(most, ++atOnce);
      await new Promise<void>((r) => ends.push(r));
      atOnce--;
      return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: `s-${i.inst}`, hashes: Object.fromEntries(i.outputs.map((p) => [p, '1'])) };
    },
  };
  const log = new MemLog();
  const run = new Run('r1', { log, workers, admission: adm, now: clock(), onError: (_r, e) => reported.push(e) });
  return { run, log, order, ends, most: () => most };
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
      h.ends[n - 1]?.();
    }
    await until(() => h.run.state.ended !== undefined);
    expect(h.run.state.ended?.result).toBe('success');
    // nothing dropped or reordered; one at a time; each wait said once
    expect(h.order).toEqual(['main:a', 'main:b', 'main:c']);
    expect(h.most()).toBe(1);
    expect(waits(h.run.events)).toHaveLength(2);
    expect([...h.run.state.effects.values()].every((e) => e.waiting === undefined)).toBe(true);
    expect(r.busy.size).toBe(0);
    // each ask names its run and step, and carries the run's own controls (ADR-0060: none yet)
    expect(r.asks[0]).toEqual({ ticket: expect.stringMatching(/^r1\//u) as unknown, run: 'r1', step: 'a', controls: {} });
    expect(new Set(r.asks.map((x) => x.step))).toEqual(new Set(['a', 'b', 'c']));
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
    h.ends[0]?.();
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
    h.ends[0]?.();
    await until(() => r.busy.size === 0);
  });
});
