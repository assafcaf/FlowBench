/** ADR-0061: the machine's room for turns and scripts, shared by every run on the engine. */
import { describe, expect, it } from 'vitest';
import { MachineRoom, derivedSlots, type RunPolicy } from '../src/room.js';

function roomOf(o: { slots?: number; floor?: number; free?: number; runs?: RunPolicy } = {}) {
  const s = { slots: o.slots ?? 2, free: o.free ?? 8000, told: 0, polls: [] as Array<{ f: () => void; stopped: boolean }> };
  const room = new MachineRoom({
    slots: () => s.slots,
    floorMb: o.floor ?? 1024,
    available: () => s.free,
    ...(o.runs !== undefined ? { runs: o.runs } : {}),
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
    const a = held(room.take('r1/a'));
    held(room.take('r1/b'));
    expect(room.take('r2/c')).toEqual({ wait: 'Waiting for a slot on this machine (2 of 2 busy)' });
    expect(room.take('r2/d')).toEqual({ wait: 'Waiting for a slot on this machine (2 of 2 busy)' });
    expect(room.load()).toEqual({ busy: 2, waiting: 2 });
    listen();
    a.release();
    a.release(); // a slot goes back once
    expect(s.told).toBe(1);
    // d asked after c: it waits while c has not taken the free slot
    expect(room.take('r2/d')).toEqual({ wait: 'Waiting for a slot on this machine (1 of 2 busy)' });
    held(room.take('r2/c'));
    expect(room.load()).toEqual({ busy: 2, waiting: 1 });
  });

  it('takes a new number of steps at once at once, and a dropped ticket gives up its place', () => {
    const { room, listen, s } = roomOf({ slots: 1 });
    held(room.take('a'));
    expect('wait' in room.take('b')).toBe(true);
    expect('wait' in room.take('c')).toBe(true);
    listen();
    room.drop('b');
    expect(s.told).toBe(1);
    s.slots = 2;
    listen();
    room.changed();
    expect(s.told).toBe(2);
    held(room.take('c'));
    expect(room.load()).toEqual({ busy: 2, waiting: 0 });
  });

  it('holds a step while memory is under the floor, looks again now and then, and stops looking when nobody waits', () => {
    const { room, listen, s } = roomOf({ slots: 4, floor: 1024, free: 600 });
    expect(room.take('a')).toEqual({ wait: 'Waiting for memory on this machine (600 MB available; a step starts above 1024 MB)' });
    expect(s.polls).toHaveLength(1);
    listen();
    s.polls[0]!.f();
    expect(s.told).toBe(1);
    s.free = 4000;
    held(room.take('a'));
    // nobody waits any more: the next time room is told, the polling stops
    held(room.take('b')).release();
    expect(s.polls[0]!.stopped).toBe(true);
  });

  it("a run's own cap and priority plug in: effective = min(fan-out, the run's cap, free slots) (ADR-0060 seam)", () => {
    const caps: Record<string, number> = { r1: 1 };
    const prio: Record<string, number> = { r3: 1 };
    const { room } = roomOf({ slots: 2, runs: { capOf: (r) => caps[r], priorityOf: (r) => prio[r] ?? 0 } });
    const a = held(room.take('r1/a'));
    // r1 is at its cap: its next step waits for its own reason, and holds nobody else back
    expect(room.take('r1/b')).toEqual({ wait: 'Waiting: this run runs at most 1 at once' });
    const c = held(room.take('r2/c'));
    // full now; r2 asked before r3, but r3 has the higher priority and goes first
    expect(room.take('r2/d')).toEqual({ wait: 'Waiting for a slot on this machine (2 of 2 busy)' });
    expect(room.take('r3/e')).toEqual({ wait: 'Waiting for a slot on this machine (2 of 2 busy)' });
    c.release();
    expect(room.take('r2/d')).toEqual({ wait: 'Waiting for a slot on this machine (1 of 2 busy)' });
    held(room.take('r3/e'));
    a.release();
    held(room.take('r1/b'));
    expect(room.load()).toEqual({ busy: 2, waiting: 1 });
  });
});
