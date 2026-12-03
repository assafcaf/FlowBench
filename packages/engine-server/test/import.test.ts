/** Importing a finished run's whole log (ES27): proven, folded, kept as a record, never run. */
import type { EngineEvent } from '@flowbench/contracts';
import { SqliteLogStore } from '@flowbench/engine-node';
import { describe, expect, it } from 'vitest';
import { RunHost } from '../src/index.js';
import { TestClock, command, engine, startBody } from './support.js';

const BASE = 'a'.repeat(40);

function host(store: SqliteLogStore): RunHost {
  return new RunHost({
    store,
    workers: () => ({ perform: () => new Promise<never>(() => undefined) }),
    clock: new TestClock(),
    leaseMs: 30_000,
    report: () => undefined,
    admit: () => ({ ok: true, value: undefined }),
    clear: () => Promise.resolve({ files: false, branches: [] }),
  });
}

/** A finished run's log, as an engine wrote it: started, then given up. */
async function finished(runId: string): Promise<EngineEvent[]> {
  const store = new SqliteLogStore(':memory:', { owner: 'old' });
  const h = host(store);
  await h.command(command('start', runId, startBody(BASE)));
  await h.command(command('abandon', runId, { why: 'old run' }));
  await h.close();
  return (await store.load(runId)) as EngineEvent[];
}

describe('importing a finished run (ES27)', () => {
  it('keeps the log whole as a record: listed as imported, never leased, taking no commands', async () => {
    const log = await finished('r1');
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const h = host(store);
    expect(await h.importRun('r1', log, 'assaf')).toEqual({ ok: true, value: { runId: 'r1', lines: log.length } });
    expect(await store.load('r1')).toEqual(log);
    expect(await h.lookup(['r1'])).toEqual([expect.objectContaining({ runId: 'r1', status: 'ended', imported: true })]);
    expect(await store.holder('r1')).toBeUndefined();
    await h.sweep();
    expect(h.holds('r1')).toBe(false);
    expect(await h.command(command('abandon', 'r1', { why: 'x' }))).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Run r1 was imported: it is a record of a run and takes no commands.' } });
    expect(await store.holder('r1')).toBeUndefined();
    // the same log again answers the same; another log under the same id is refused
    expect(await h.importRun('r1', log, 'assaf')).toEqual({ ok: true, value: { runId: 'r1', lines: log.length } });
    const other = await finished('r1');
    const changed = other.map((e) => (e.type === 'RunEnded' ? { ...e, notice: 'another' } : e));
    expect(await h.importRun('r1', changed, 'assaf')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    // a run that ran here is never overwritten by an import
    await h.command(command('start', 'r2', startBody(BASE)));
    expect(await h.importRun('r2', await finished('r2'), 'assaf')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    // deleted, it is gone with its import record
    expect(await h.remove('r1', false)).toMatchObject({ ok: true, value: { removed: { lines: log.length } } });
    expect(await store.imported('r1')).toBe(false);
    await h.close();
  });

  it('refuses a log the engine could not have written, naming the line', async () => {
    const log = await finished('r1');
    const h = host(new SqliteLogStore(':memory:', { owner: 'A' }));
    const cases: Array<[unknown[], RegExp]> = [
      [[log[0], { seq: 2, type: 'Nonsense' }], /Line 2 is not a valid event/],
      [[log[0], ...log.slice(2)], /Line 2 has seq 3/],
      [log.slice(0, -1), /Only a finished run is imported: its last line is/],
      [[{ ...log[0], runId: 'r9' }, ...log.slice(1)], /must be the RunStarted of run r1/],
      [[log[0], { ...(log.at(-1) as EngineEvent), seq: 2 }, { ...(log.at(-1) as EngineEvent), seq: 3 }], /could not have written this log/],
    ];
    for (const [lines, why] of cases) expect(await h.importRun('r1', lines, 'assaf')).toMatchObject({ ok: false, error: { code: 'invalid', message: expect.stringMatching(why) as string } });
    expect(await h.lookup(['r1'])).toEqual([]);
    await h.close();
    expect(await h.importRun('r1', log, 'assaf')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('over HTTP: imports with who imports it, and refuses a body that is not an import', async () => {
    const log = await finished('old1');
    const e = await engine();
    try {
      const r = await e.post('/v1/runs/old1/import', { by: { client: 'gateway', person: 'assaf' }, events: log });
      expect(r).toEqual({ status: 200, body: { runId: 'old1', lines: log.length } });
      expect(await e.get('/v1/runs/old1/events')).toMatchObject({ status: 200, body: { runId: 'old1', last: log.length } });
      expect((await e.post('/v1/runs/old1/import', { events: log })).status).toBe(400);
      expect((await e.get('/v1/runs/old1/import')).status).toBe(405);
      expect((await e.post('/v1/runs/bad%20id/import', { by: { client: 'g' }, events: log })).status).toBe(400);
    } finally {
      await e.close();
    }
  });
});
