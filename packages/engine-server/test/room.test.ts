/** ADR-0061: the machine's room for turns and scripts, shared by every run on the engine. */
import { describe, expect, it } from 'vitest';
import type { StepAsk, StepControls } from '@flowbench/engine';
import { MachineRoom, derivedSlots } from '../src/room.js';

/** An ask for `ticket` (`<run>/<effect>`; the step defaults to the effect), with the run's controls. */
const ask = (ticket: string, controls: StepControls = {}, step?: string): StepAsk => {
  const [run = ticket, effect = ticket] = ticket.includes('/') ? ticket.split('/') : [ticket, ticket];
  return { ticket, run, step: step ?? effect, controls };
};

function roomOf(o: { slots?: number; floor?: number; free?: number } = {}) {
  const s = { slots: o.slots ?? 2, free: o.free ?? 8000, told: 0, polls: [] as Array<{ f: () => void; stopped: boolean }> };
  const room = new MachineRoom({
    slots: () => s.slots,
    floorMb: o.floor ?? 1024,
    available: () => s.free,
    every: (f) => {
      const p = { f, stopped: false };
      s.polls.push(p);
      return () => {
        p.stopped = true;
      };
    },
  });
  const listen = () => room.onRoom(() => s.told++);
  return { s, room, listen };
}

const held = (r: ReturnType<MachineRoom['take']>) => {
  if ('wait' in r) throw new Error(`waits: ${r.wait}`);
  return r;
};

describe('the machine room (ADR-0061)', () => {
  it('derives steps at once from half the cores, no more than memory holds, at least one', () => {
    expect(derivedSlots({ cores: 8, memoryMb: 16 * 1024 })).toBe(4);
    expect(derivedSlots({ cores: 16, memoryMb: 4 * 1024 })).toBe(2);
    expect(derivedSlots({ cores: 1, memoryMb: 512 })).toBe(1);
  });

  it('gives at most its slots, serves the waiting in the order they asked, and tells them when one frees', () => {
    const { room, listen, s } = roomOf({ slots: 2 });
    const a = held(room.take(ask('r1/a')));
    held(room.take(ask('r1/b')));
    expect(room.take(ask('r2/c'))).toEqual({ wait: 'Waiting for a slot on this machine (2 of 2 busy)' });
    expect(room.take(ask('r2/d'))).toEqual({ wait: 'Waiting for a slot on this machine (2 of 2 busy)' });
    expect(room.load()).toEqual({ busy: 2, waiting: 2 });
    listen();
    a.release();
    a.release(); // a slot goes back once
    expect(s.told).toBe(1);
    // d asked after c: it waits while c has not taken the free slot
    expect(room.take(ask('r2/d'))).toEqual({ wait: 'Waiting for a slot on this machine (1 of 2 busy)' });
    held(room.take(ask('r2/c')));
    expect(room.load()).toEqual({ busy: 2, waiting: 1 });
  });

  it('takes a new number of steps at once at once, and a dropped ticket gives up its place', () => {
    const { room, listen, s } = roomOf({ slots: 1 });
    held(room.take(ask('a')));
    expect('wait' in room.take(ask('b'))).toBe(true);
    expect('wait' in room.take(ask('c'))).toBe(true);
    listen();
    room.drop('b');
    expect(s.told).toBe(1);
    s.slots = 2;
    listen();
    room.changed();
    expect(s.told).toBe(2);
    held(room.take(ask('c')));
    expect(room.load()).toEqual({ busy: 2, waiting: 0 });
  });

  it('holds a step while memory is under the floor, looks again now and then, and stops looking when nobody waits', () => {
    const { room, listen, s } = roomOf({ slots: 4, floor: 1024, free: 600 });
    expect(room.take(ask('a'))).toEqual({ wait: 'Waiting for memory on this machine (600 MB available; a step starts above 1024 MB)' });
    expect(s.polls).toHaveLength(1);
    listen();
    s.polls[0]?.f();
    expect(s.told).toBe(1);
    s.free = 4000;
    held(room.take(ask('a')));
    // nobody waits any more: the next time room is told, the polling stops
    held(room.take(ask('b'))).release();
    expect(s.polls[0]?.stopped).toBe(true);
  });

  it("a run's own controls (ADR-0060): effective = min(fan-out, cap, step cap, free slots); held and paused wait and hold nobody back; priority goes first", () => {
    const { room } = roomOf({ slots: 3 });
    const a = held(room.take(ask('r1/a', { cap: 2 }, 'build')));
    // r1's step "build" runs at most 1 at once; the run itself at most 2
    expect(room.take(ask('r1/b', { cap: 2, stepCap: 1 }, 'build'))).toEqual({ wait: 'Waiting: this step runs at most 1 at once' });
    held(room.take(ask('r1/c', { cap: 2 }, 'test')));
    expect(room.take(ask('r1/d', { cap: 2 }, 'lint'))).toEqual({ wait: 'Waiting: this run runs at most 2 at once' });
    // a held copy and a paused run wait whatever is free, and hold nobody else back
    expect(room.take(ask('r2/e', { held: true }))).toEqual({ wait: 'Waiting: this copy is held' });
    expect(room.take(ask('r3/f', { paused: true }))).toEqual({ wait: 'Waiting: the run is paused' });
    const g = held(room.take(ask('r4/g')));
    // full: r4 asks before r5, but r5 has the higher priority and goes first when a slot frees
    expect(room.take(ask('r4/h'))).toEqual({ wait: 'Waiting for a slot on this machine (3 of 3 busy)' });
    expect(room.take(ask('r5/i', { priority: 1 }))).toEqual({ wait: 'Waiting for a slot on this machine (3 of 3 busy)' });
    g.release();
    expect(room.take(ask('r4/h'))).toEqual({ wait: 'Waiting for a slot on this machine (2 of 3 busy)' });
    held(room.take(ask('r5/i', { priority: 1 })));
    // controls come with every ask: released, the copy waits its turn behind those that asked first
    a.release();
    expect(room.take(ask('r2/e'))).toEqual({ wait: 'Waiting for a slot on this machine (2 of 3 busy)' });
    held(room.take(ask('r1/b', { cap: 2, stepCap: 1 }, 'build')));
    expect(room.load()).toEqual({ busy: 3, waiting: 4 });
  });

  it('a cap on a copies step counts copies (ADR-0061 amendment 1): open in the fold ∪ given a slot here; a copy counted goes on; every cap binds', () => {
    const { room } = roomOf({ slots: 10 });
    const cc = (copy: string, open: string[] = [], at = 2, key = 'main.each', name = 'Slice') => ({ key, name, at, copy, open });
    // one pass of first asks, none started in the fold yet: the room's own count lets 2 copies in
    const a = held(room.take(ask('r1/a', { copyCaps: [cc('main/each#1')] }, 'slice.plan')));
    held(room.take(ask('r1/b', { copyCaps: [cc('main/each#2')] }, 'slice.plan')));
    expect(room.take(ask('r1/c', { copyCaps: [cc('main/each#3')] }, 'slice.plan'))).toEqual({ wait: 'Waiting: Slice runs at most 2 copies at once' });
    // a copy already counted takes another turn; another run's copies are its own
    held(room.take(ask('r1/d', { copyCaps: [cc('main/each#1')] }, 'slice.test')));
    held(room.take(ask('r2/e', { copyCaps: [cc('main/each#1')] }, 'slice.plan')));
    // copy 1 is between turns: the fold shows it open, so copy 3 still waits (busy ∪ open)
    a.release();
    expect(room.take(ask('r1/c', { copyCaps: [cc('main/each#3', ['main/each#1', 'main/each#2'])] }, 'slice.plan'))).toEqual({ wait: 'Waiting: Slice runs at most 2 copies at once' });
    // copy 1 ended in the fold, but its turn d still holds a slot here: it still counts. With copy 2 counted only, copy 3 goes
    expect(room.take(ask('r1/c', { copyCaps: [cc('main/each#3', ['main/each#2'])] }, 'slice.plan'))).toEqual({ wait: 'Waiting: Slice runs at most 2 copies at once' });
    room.drop('r1/c');
    const { room: r2 } = roomOf({ slots: 10 });
    held(r2.take(ask('r1/x', { copyCaps: [cc('main/each#2', ['main/each#2'])] }, 'slice.plan')));
    held(r2.take(ask('r1/c', { copyCaps: [cc('main/each#3', ['main/each#2'])] }, 'slice.plan')));
    // a cap of 1 names one copy
    expect(r2.take(ask('r1/y', { copyCaps: [cc('main/each#4', ['main/each#2'], 1)] }, 'slice.plan'))).toEqual({ wait: 'Waiting: Slice runs at most 1 copy at once' });
    // nested: copies of an inner step inside capped copies; both caps bind, and an item cap too
    const { room: r3 } = roomOf({ slots: 10 });
    const outer = (copy: string) => cc(copy, ['main/each#1'], 1);
    const inner = (copy: string) => cc(copy, ['main/each#1/part#1'], 1, 'slice.part', 'Part');
    held(r3.take(ask('r1/p', { copyCaps: [outer('main/each#1'), inner('main/each#1/part#1')], stepCap: 2 }, 'part.go')));
    expect(r3.take(ask('r1/q', { copyCaps: [outer('main/each#1'), inner('main/each#1/part#2')], stepCap: 2 }, 'part.go'))).toEqual({ wait: 'Waiting: Part runs at most 1 copy at once' });
    expect(r3.take(ask('r1/s', { copyCaps: [outer('main/each#2'), inner('main/each#2/part#1')], stepCap: 2 }, 'part.go'))).toEqual({ wait: 'Waiting: Slice runs at most 1 copy at once' });
    held(r3.take(ask('r1/t', { copyCaps: [outer('main/each#1'), inner('main/each#1/part#1')], stepCap: 2 }, 'part.go')));
    expect(r3.take(ask('r1/u', { copyCaps: [outer('main/each#1'), inner('main/each#1/part#1')], stepCap: 2 }, 'part.go'))).toEqual({ wait: 'Waiting: this step runs at most 2 at once' });
  });
});
