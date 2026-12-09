/**
 * Liveness (FLOW-6, US-4, US-7): derived on read from the last heartbeat and the clock, in the
 * shape placement reads, so an offline machine makes a step wait "X offline since 14:02".
 */
import { describe, expect, it } from 'vitest';
import { NODE_OFFLINE_SECONDS, livenessOf, place, type LinkFacts, type Machine, type Step, type Subscription } from '../src/index.js';

const seenAt = Date.parse('2026-12-09T14:01:30.000Z');
const facts = (o: Partial<LinkFacts> = {}): LinkFacts => ({ lastSeenAt: seenAt, slotsOffered: 2, slotsCap: undefined, slotsUsed: 0, ...o });
const window = NODE_OFFLINE_SECONDS * 1000;

const step: Step = { id: 'st1', runId: 'r1', harness: 'claude', secrets: [], pinnedMachine: 'm1', subscription: undefined, allowed: ['s1'] };
const sub: Subscription = { id: 's1', name: 'A', harness: 'claude', kind: 'plan', state: 'available' };
const asMachine = (l: ReturnType<typeof livenessOf>): Machine => ({ id: 'm1', name: 'X', harnesses: { claude: { installed: true, signedIn: true } }, secrets: [], local: false, status: l.status, slots: l.slots, busy: l.busy, offlineSince: l.offlineSince });

describe('livenessOf', () => {
  it('is offline with no offlineSince for a machine never seen', () => {
    expect(livenessOf(facts({ lastSeenAt: undefined, slotsOffered: undefined, slotsUsed: undefined }), seenAt)).toEqual({ status: 'offline', slots: 0, busy: 0, lastSeen: undefined, offlineSince: undefined });
  });

  it('is online at exactly 30 s, and offline 1 ms later, since the end of the window, in ISO', () => {
    expect(livenessOf(facts(), seenAt + window)).toEqual({ status: 'online', slots: 2, busy: 0, lastSeen: '2026-12-09T14:01:30.000Z', offlineSince: undefined });
    expect(livenessOf(facts(), seenAt + window + 1)).toEqual({ status: 'offline', slots: 2, busy: 0, lastSeen: '2026-12-09T14:01:30.000Z', offlineSince: '2026-12-09T14:02:00.000Z' });
  });

  it('honours an injected window', () => {
    expect(livenessOf(facts(), seenAt + 5000, 5000).status).toBe('online');
    expect(livenessOf(facts(), seenAt + 5001, 5000)).toMatchObject({ status: 'offline', offlineSince: '2026-12-09T14:01:35.000Z' });
  });

  it('is busy when every slot is in use', () => {
    expect(livenessOf(facts({ slotsUsed: 1 }), seenAt)).toMatchObject({ status: 'online', busy: 1 });
    expect(livenessOf(facts({ slotsUsed: 2 }), seenAt)).toMatchObject({ status: 'busy', slots: 2, busy: 2 });
  });

  it('takes a cap below the offered slots, so the machine is busy sooner, and ignores one above', () => {
    expect(livenessOf(facts({ slotsCap: 1, slotsUsed: 1 }), seenAt)).toMatchObject({ status: 'busy', slots: 1 });
    expect(livenessOf(facts({ slotsCap: 5, slotsUsed: 1 }), seenAt)).toMatchObject({ status: 'online', slots: 2 });
  });

  it('feeds place() unchanged: a step waits "X offline since 14:02", or "X offline" when never seen', () => {
    const gone = place(step, [asMachine(livenessOf(facts(), seenAt + window + 1))], [sub], '2026-12-09T14:05:00.000Z');
    expect(gone).toEqual({ kind: 'wait', reason: 'X offline since 14:02' });
    const never = place(step, [asMachine(livenessOf(facts({ lastSeenAt: undefined }), seenAt))], [sub], '2026-12-09T14:05:00.000Z');
    expect(never).toEqual({ kind: 'wait', reason: 'X offline' });
    expect(place(step, [asMachine(livenessOf(facts(), seenAt))], [sub], '2026-12-09T14:05:00.000Z')).toMatchObject({ kind: 'placed' });
  });
});
