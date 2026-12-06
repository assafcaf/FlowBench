import type { EngineEvent } from '@flowbench/contracts';
import { SqliteLogStore } from '@flowbench/engine-node';
import { describe, expect, it } from 'vitest';
import { REOPEN_LIMIT, RunHost } from '../src/index.js';
import { TestClock, command, startBody } from './support.js';

/** A store whose appends fail while `broken` is set, as a full or unwritable disk would. */
function flaky(): { store: SqliteLogStore; breaks: { on: boolean } } {
  const store = new SqliteLogStore(':memory:', { owner: 'A' });
  const breaks = { on: false };
  const append = store.append.bind(store);
  store.append = (runId: string, events: readonly EngineEvent[]) => (breaks.on ? Promise.reject(new Error('disk full')) : append(runId, events));
  return { store, breaks };
}

function host(store: SqliteLogStore, clock: TestClock, reports: string[]): RunHost {
  return new RunHost({
    folderOf: (runId) => `/data/places/${runId}`,
    store,
    // workers that never answer: every write in these tests is one the test made
    workers: () => ({ perform: () => new Promise<never>(() => undefined) }),
    clear: () => Promise.resolve({ files: false, branches: [] }),
    clock,
    leaseMs: 30_000,
    report: (what) => reports.push(what),
    admit: () => Promise.resolve({ ok: true, value: undefined }),
  });
}

describe('a run that closed after a failed write (ES15)', () => {
  it('is opened again from its log on the next command, which then succeeds', async () => {
    const { store, breaks } = flaky();
    const reports: string[] = [];
    const h = host(store, new TestClock(), reports);
    expect(await h.command(command('start', 'run1', startBody('a'.repeat(40))))).toMatchObject({ ok: true });
    breaks.on = true;
    const r = await h.command(command('stop', 'run1', {}));
    expect(r).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('disk full') as string } });
    breaks.on = false;
    expect(reports).toEqual(['Run run1: a stop command could not be written']);
    // the next try opens it again from its log (giving up what was in flight) and records the stop
    expect(await h.command(command('stop', 'run1', {}))).toMatchObject({ ok: true });
    expect(h.get('run1')?.state.stopped).toBe(true);
    expect(h.probes()).toEqual([{ name: 'store', ok: true }, { name: 'runs', ok: true }]);
    await h.close();
  });

  it(`gives up after ${String(REOPEN_LIMIT.count)} times in ${String(REOPEN_LIMIT.windowMs / 60_000)} minutes, and names the run on /readyz`, async () => {
    const { store, breaks } = flaky();
    const reports: string[] = [];
    const clock = new TestClock();
    const h = host(store, clock, reports);
    // a run that is still going: a turn waits for a worker that never answers
    await h.command(command('start', 'run1', startBody('a'.repeat(40))));
    breaks.on = true;
    // each try opens it again, and the opening's own write (Resumed) fails too
    // the first fails as it writes; then each of the 3 openings fails as it writes Resumed
    for (let i = 0; i < REOPEN_LIMIT.count + 1; i++) expect(await h.command(command('stop', 'run1', {}))).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const last = await h.command(command('stop', 'run1', {}));
    expect(last).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('could not be opened again') as string } });
    expect(h.probes()[1]).toMatchObject({ name: 'runs', ok: false });
    reports.splice(0);
    await h.close();
  });

  it('reports a store that fails while listing or renewing, on /readyz, until it works again', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const reports: string[] = [];
    const h = host(store, new TestClock(), reports);
    await h.command(command('start', 'run1', startBody('a'.repeat(40))));
    const unfinished = store.unfinished.bind(store);
    store.unfinished = () => Promise.reject(new Error('locked'));
    await h.sweep();
    expect(h.probes()[0]).toEqual({ name: 'store', ok: false, reason: 'The engine store failed: locked' });
    store.unfinished = unfinished;
    await h.sweep();
    expect(h.probes()[0]).toEqual({ name: 'store', ok: true });
    const renew = store.renew.bind(store);
    store.renew = () => Promise.reject(new Error('busy'));
    await h.renew();
    expect(h.probes()[0]).toMatchObject({ ok: false });
    store.renew = renew;
    await h.renew();
    expect(h.probes()[0]).toEqual({ name: 'store', ok: true });
    expect(reports).toEqual(['Could not list the unfinished runs', 'Could not renew the lease of run run1']);
    await h.close();
  });

  it('a log it cannot open is left for the next sweep; a closed host opens nothing', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const reports: string[] = [];
    const h = host(store, new TestClock(), reports);
    await h.command(command('start', 'run1', startBody('a'.repeat(40))));
    await h.close();
    const load = store.load.bind(store);
    store.load = () => Promise.reject(new Error('cannot read'));
    const h2 = host(store, new TestClock(), reports);
    await h2.sweep();
    expect(h2.holds('run1')).toBe(false);
    expect(reports).toEqual(['Could not open run run1']);
    store.load = load;
    await h2.sweep();
    expect(h2.holds('run1')).toBe(true);
    await h2.close();
    await h2.sweep();
    await h2.renew();
  });
});
