import { describe, expect, it } from 'vitest';
import { place, type Machine, type Step, type Subscription } from '../src/index.js';

const now = '2026-12-06T12:00:00.000Z';
const machine = (o: Partial<Machine> = {}): Machine => ({ id: 'm1', name: 'X', status: 'online', slots: 2, busy: 0, harnesses: { claude: { installed: true, signedIn: true } }, secrets: [], local: false, offlineSince: undefined, ...o });
const sub = (o: Partial<Subscription> = {}): Subscription => ({ id: 's1', name: 'A', harness: 'claude', kind: 'plan', state: 'available', ...o });
const step = (o: Partial<Step> = {}): Step => ({ id: 'st1', runId: 'r1', harness: 'claude', secrets: [], pinnedMachine: undefined, subscription: undefined, allowed: ['s1'], ...o });

describe('placement: capability, then credentials, then capacity, then locality', () => {
  it('places a step on a capable machine with a login and a free slot', () => {
    expect(place(step(), [machine()], [sub()], now)).toEqual({ kind: 'placed', machine: 'm1', login: 's1' });
  });

  it('refuses a step that can never run: a missing secret on a remote machine', () => {
    const r = place(step({ secrets: ['NAME'] }), [machine()], [sub()], now);
    expect(r).toMatchObject({ kind: 'refusal' });
    expect(r.kind === 'refusal' && r.reason).toContain('X has no secret NAME');
  });

  it('refuses a harness with no login anywhere', () => {
    const r = place(step({ harness: 'codex' }), [machine()], [], now);
    expect(r.kind === 'refusal' && r.reason).toContain('no login for codex');
  });

  it('refuses when the harness is not installed on any machine', () => {
    const r = place(step(), [machine({ harnesses: { claude: { installed: false, signedIn: false } } })], [sub()], now);
    expect(r.kind).toBe('refusal');
  });

  it('waits when every slot is busy, and says how many', () => {
    const r = place(step({ pinnedMachine: 'm1' }), [machine({ busy: 2 })], [sub()], now);
    expect(r).toMatchObject({ kind: 'wait' });
    expect(r.kind === 'wait' && r.reason).toContain('waiting for a slot on X (2/2 busy)');
  });

  it('waits when the pinned machine is offline, and says since when', () => {
    const r = place(step({ pinnedMachine: 'm1' }), [machine({ status: 'offline', offlineSince: '2026-12-06T14:02:00.000Z' })], [sub()], now);
    expect(r.kind === 'wait' && r.reason).toContain('X offline since 14:02');
  });

  it('waits when every subscription for the harness is at limit, naming the first reset', () => {
    const limited = [sub({ state: 'at limit', resetsAt: '2026-12-06T15:00:00.000Z' }), sub({ id: 's2', state: 'at limit', resetsAt: '2026-12-06T14:00:00.000Z' })];
    const r = place(step({ allowed: ['s1', 's2'] }), [machine()], limited, now);
    expect(r.kind === 'wait' && r.reason).toContain('all subscriptions for claude at limit; first resets ~');
    expect(r.kind === 'wait' && r.reason).toContain('14:00');
  });

  it('keeps a pinned run on its machine', () => {
    const r = place(step({ pinnedMachine: 'm2' }), [machine(), machine({ id: 'm2', name: 'Y' })], [sub()], now);
    expect(r).toMatchObject({ kind: 'placed', machine: 'm2' });
  });

  it('prefers the local machine when all else is equal (locality last)', () => {
    const r = place(step(), [machine(), machine({ id: 'loc', name: 'Local', local: true })], [sub()], now);
    expect(r).toMatchObject({ kind: 'placed', machine: 'loc' });
  });

  it('uses the bound subscription, and skips an at-limit one in the allowed order only when asked to switch', () => {
    const subs = [sub({ state: 'at limit', resetsAt: '2026-12-06T15:00:00.000Z' }), sub({ id: 's2' })];
    expect(place(step({ allowed: ['s1', 's2'], subscription: 's1' }), [machine()], subs, now).kind).toBe('wait');
    expect(place(step({ allowed: ['s1', 's2'] }), [machine()], subs, now)).toMatchObject({ kind: 'placed', login: 's2' });
  });
});
