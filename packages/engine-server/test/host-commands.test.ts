import type { CommandRequest, EffectResult, EngineEvent } from '@flowbench/contracts';
import type { Workers } from '@flowbench/engine';
import { SqliteLogStore } from '@flowbench/engine-node';
import { describe, expect, it } from 'vitest';
import { RunHost, type HostOptions } from '../src/index.js';
import { TestClock, command, startBody, tmp, untilStopped } from './support.js';
import { join } from 'node:path';

const BASE = 'a'.repeat(40);

interface Opts {
  store: SqliteLogStore;
  clock?: TestClock;
  reports?: string[];
  workers?: Workers;
  admit?: boolean;
  clear?: HostOptions['clear'];
}

function host(o: Opts): RunHost {
  return new RunHost({
    folderOf: (runId) => `/data/places/${runId}`,
    store: o.store,
    workers: () => o.workers ?? untilStopped(),
    clear: o.clear ?? (() => Promise.resolve({ files: false, branches: [] })),
    clock: o.clock ?? new TestClock(),
    leaseMs: 30_000,
    report: (what) => o.reports?.push(what),
    admit: () => Promise.resolve(o.admit === false ? { ok: false, error: { code: 'refused', message: 'no clone', retryable: false } } : { ok: true, value: {} }),
  });
}

const mem = (owner = 'A'): SqliteLogStore => new SqliteLogStore(':memory:', { owner });

describe('commands as the host proves and does them (ES5, ES8)', () => {
  it('proves each body against its own command, and names what is wrong', async () => {
    const h = host({ store: mem() });
    const bad: Array<[CommandRequest, string]> = [
      [command('start', 'r1', []), 'A start command body is an object.'],
      [command('start', 'r1', { ...startBody(BASE), runId: 'r2' }), 'The body names run r2, the command run r1.'],
      [command('start', 'r1', { plan: 1 }), ''],
      [command('answer', 'r1', {}), ''],
      [command('retry', 'r1', {}), ''],
      [command('resumeHalt', 'r1', {}), ''],
      [command('resumeHalt', 'r1', { halt: 'halt1', action: 'redo' }), ''],
      [command('message', 'r1', { inst: 'x' }), ''],
      [command('stop', 'r1', 7), ''],
      [command('resume', 'r1', 7), ''],
      [command('control', 'r1', {}), 'the request: a control command sets one change or undoes one, never both or neither.'],
      [command('control', 'r1', { change: { what: 'cap', at: 0 } }), ''],
    ];
    for (const [req, words] of bad) {
      const r = await h.command(req);
      expect(r).toMatchObject({ ok: false, error: { code: 'invalid' } });
      if (words !== '' && !r.ok) expect(r.error.message).toBe(words);
    }
    await h.close();
  });

  it('does every command on its run, and gives back what the run refuses', async () => {
    const h = host({ store: mem() });
    expect(await h.command(command('start', 'r1', { ...startBody(BASE), runId: 'r1' }))).toMatchObject({ ok: true, value: { runId: 'r1' } });
    expect(await h.command(command('answer', 'r1', { item: 'q9', answer: 'yes' }))).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Nothing asks q9.' } });
    expect(await h.command(command('retry', 'r1', { inst: 'main:nope' }))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await h.command(command('resumeHalt', 'r1', { halt: 'halt99', action: 'retry' }))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await h.command(command('message', 'r1', { inst: 'main:write', text: 'left' }))).toMatchObject({ ok: false });
    expect(await h.command(command('resume', 'r1', {}))).toMatchObject({ ok: false, error: { code: 'conflict', message: 'The run is not stopped.' } });
    expect(await h.command(command('stop', 'r1', {}))).toMatchObject({ ok: true });
    expect(await h.command(command('resume', 'r1', {}))).toMatchObject({ ok: true });
    // ADR-0060: a control is the run's to prove; one it cannot take comes back with its reason
    expect(await h.command(command('control', 'r1', { change: { what: 'pause', paused: true } }))).toMatchObject({ ok: true });
    expect(await h.command(command('control', 'r1', { change: { what: 'cap', at: 2 } }))).toMatchObject({ ok: false, error: { code: 'invalid', message: expect.stringContaining('no fan-out step') as unknown } });
    await h.close();
  });

  it('refuses a start the engine cannot place, and holds nothing for it', async () => {
    const store = mem();
    const h = host({ store, admit: false });
    expect(await h.command(command('start', 'r1', startBody(BASE)))).toMatchObject({ ok: false, error: { code: 'refused', message: 'no clone' } });
    expect(await store.holder('r1')).toBeUndefined();
    await h.close();
  });

  it('lists runs a page at a time with their status, and refuses a log whose first line is not a start', async () => {
    const store = mem();
    const h = host({ store });
    for (const id of ['r1', 'r2', 'r3']) await h.command(command('start', id, startBody(BASE)));
    await h.command(command('stop', 'r2', {}));
    const first = await h.list('', 2);
    expect(first.runs.map((r) => [r.runId, r.status])).toEqual([
      ['r1', 'running'],
      ['r2', 'stopped'],
    ]);
    expect(first.next).toBe('r2');
    const rest = await h.list('r2', 2);
    expect(rest).toEqual({ runs: [expect.objectContaining({ runId: 'r3', workflow: 'main', project: 'p1' }) as unknown] });
    await h.close();
    // a host that does not hold r2 reads its status from the log alone
    const h2 = host({ store, clock: new TestClock() });
    expect((await h2.list('', 10)).runs.find((r) => r.runId === 'r2')?.status).toBe('stopped');
    const bad = mem();
    await bad.acquire('rx', 0, 1e12);
    await bad.append('rx', [{ seq: 1, at: '2026-12-02T10:00:00.000Z', type: 'Stopped' } as unknown as EngineEvent]);
    await expect(host({ store: bad }).list('', 10)).rejects.toThrow(/not a valid RunStarted/);
    await h2.close();
  });

  it('a run whose last event is a halt reads halted from the log alone', async () => {
    const store = mem();
    const h = host({ store });
    await h.command(command('start', 'r1', startBody(BASE)));
    await h.close();
    const last = (await store.page('r1', 0, 1000)).length;
    await store.acquire('r1', 0, 1e12);
    await store.append('r1', [{ seq: last + 1, at: '2026-12-02T10:00:00.000Z', type: 'Halted', inst: 'main:write', why: 'No brief' } as unknown as EngineEvent]);
    const h2 = host({ store, clock: new TestClock() });
    expect((await h2.list('', 10)).runs.map((r) => [r.runId, r.status])).toEqual([['r1', 'halted']]);
    await h2.close();
  });

  it("a run whose last event is the run's own halt (ADR-0051 amendment 2) reads halted from the log alone", async () => {
    const store = mem();
    const h = host({ store });
    await h.command(command('start', 'r1', startBody(BASE)));
    await h.close();
    const last = (await store.page('r1', 0, 1000)).length;
    await store.acquire('r1', 0, 1e12);
    await store.append('r1', [{ seq: last + 1, at: '2026-12-02T10:00:00.000Z', type: 'RunHalted', effect: 'fx9', kind: 'worker', why: 'The end could not read the checkout.' } as unknown as EngineEvent]);
    const h2 = host({ store, clock: new TestClock() });
    expect((await h2.list('', 10)).runs.map((r) => [r.runId, r.status])).toEqual([['r1', 'halted']]);
    await h2.close();
  });

  it('two commands for a run it does not hold yet share one opening', async () => {
    const store = mem();
    const h = host({ store });
    await h.command(command('start', 'r1', startBody(BASE)));
    await h.close();
    const h2 = host({ store });
    const [a, b] = await Promise.all([h2.command(command('stop', 'r1', {})), h2.command(command('stop', 'r1', {}))]);
    // one opening served both: a second would have found the lease held by this same engine and the first Run left orphaned
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect(h2.get('r1')?.state.stopped).toBe(true);
    const lines = (await store.load('r1')) as Array<{ type: string }>;
    expect(lines.filter((e) => e.type === 'Resumed').length).toBeLessThanOrEqual(1);
    await h2.close();
  });

  it('a command after another engine took the run over lets go of it and names the holder', async () => {
    const path = join(tmp(), 'engine.db');
    const clock = new TestClock();
    const reports: string[] = [];
    const a = host({ store: new SqliteLogStore(path, { owner: 'A' }), clock, reports });
    await a.command(command('start', 'r1', startBody(BASE)));
    clock.t += 31_000;
    const bStore = new SqliteLogStore(path, { owner: 'B' });
    const b = host({ store: bStore, clock });
    await b.sweep();
    expect(b.holds('r1')).toBe(true);
    const r = await a.command(command('stop', 'r1', {}));
    expect(r).toMatchObject({ ok: false, error: { code: 'unavailable', details: { holder: 'B' } } });
    expect(a.holds('r1')).toBe(false);
    await b.close();
    await a.close();
    expect(reports).toEqual([]);
  });

  it('lets go of a run another engine took over when its renewal finds out', async () => {
    const path = join(tmp(), 'engine.db');
    const clock = new TestClock();
    const reports: string[] = [];
    const a = host({ store: new SqliteLogStore(path, { owner: 'A' }), clock, reports });
    await a.command(command('start', 'r1', startBody(BASE)));
    clock.t += 31_000;
    const b = host({ store: new SqliteLogStore(path, { owner: 'B' }), clock });
    await b.sweep();
    await a.renew();
    expect(a.holds('r1')).toBe(false);
    expect(reports).toEqual(['Run r1 was taken over by B; this engine let go of it']);
    await b.close();
    await a.close();
  });

  it('a write that fails after a worker answered closes the run; it is opened again from its log', async () => {
    const store = mem();
    const append = store.append.bind(store);
    let broken = false;
    store.append = (id: string, evs: readonly EngineEvent[]) => (broken ? Promise.reject(new Error('disk full')) : append(id, evs));
    let answer: (r: EffectResult) => void = () => undefined;
    let asked: () => void = () => undefined;
    const working = new Promise<void>((r) => (asked = r));
    const reports: string[] = [];
    const h = host({
      store,
      reports,
      workers: {
        perform: (_e, ctx) =>
          new Promise<EffectResult>((r, stop) => {
            answer = r;
            asked();
            ctx.signal.addEventListener('abort', () => {
              stop(new Error('Stopped.'));
            });
          }),
      },
    });
    await h.command(command('start', 'r1', startBody(BASE)));
    await working;
    const closed = h.get('r1');
    broken = true;
    answer({ kind: 'worktree', dir: '/x', branch: 'b' });
    // the run closes on the failed write, is reported, and the host tries at once to open it again,
    // which fails too while the disk is still full
    for (let i = 0; i < 100 && reports.length < 2; i++) await Promise.resolve();
    expect(closed?.live).toBe(false);
    expect(reports).toEqual(['Run r1', 'Could not open run r1']);
    broken = false;
    // the next command finds it closed and opens it again
    // a command that comes while that failed opening is still finishing shares it, and is told to
    // try again (retryable); the try after it opens the run from its log
    const first = await h.command(command('stop', 'r1', {}));
    if (!first.ok) {
      expect(first.error).toMatchObject({ code: 'unavailable', retryable: true });
      expect(await h.command(command('stop', 'r1', {}))).toMatchObject({ ok: true });
    }
    expect(h.get('r1')?.state.stopped).toBe(true);
    await h.close();
  });

  it('does not keep a run it opened while shutting down, and reports a lease it cannot give back', async () => {
    const store = mem();
    const h = host({ store });
    await h.command(command('start', 'r1', startBody(BASE)));
    await h.close();
    const load = store.load.bind(store);
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => (go = r));
    store.load = async (id: string) => {
      await gate;
      return load(id);
    };
    const reports: string[] = [];
    const h2 = host({ store, reports });
    const sweeping = h2.sweep();
    const closing = h2.close();
    go();
    await sweeping;
    await closing;
    expect(h2.holds('r1')).toBe(false);
    store.load = load;
    const h3 = host({ store, reports });
    await h3.sweep();
    store.release = () => Promise.reject(new Error('locked'));
    await h3.close();
    expect(reports).toEqual(['Could not give back the lease of run r1']);
  });
});
