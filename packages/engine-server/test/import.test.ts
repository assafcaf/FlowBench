/** Importing a run the old engine made (ES27, `import/0`): part by part, kept as a record, never run. */
import { IMPORT_CONTRACT, type ImportPart } from '@flowbench/contracts';
import { SqliteLogStore } from '@flowbench/engine-node';
import { describe, expect, it } from 'vitest';
import { RunHost } from '../src/index.js';
import { TestClock, command, engine, startBody } from './support.js';

const BASE = 'a'.repeat(40);

function host(store: SqliteLogStore, clock = new TestClock()): RunHost {
  return new RunHost({
    folderOf: (runId) => `/data/places/${runId}`,
    store,
    workers: () => ({ perform: () => new Promise<never>(() => undefined) }),
    clock,
    leaseMs: 30_000,
    report: () => undefined,
    admit: () => Promise.resolve({ ok: true, value: undefined }),
    clear: () => Promise.resolve({ files: false, branches: [] }),
  });
}

const run = (runId: string, extra: Record<string, unknown> = {}) => ({
  type: 'RunImported' as const,
  contract: IMPORT_CONTRACT as typeof IMPORT_CONTRACT,
  runId,
  from: { kind: 'folder' as const, rid: 'a1-r1', runId: 'r1', folder: '/r' },
  workflow: 'deliver',
  workflowId: 'deliver',
  command: '/deliver',
  plan: { compiled: false as const, why: 'no definition.json' },
  startedAt: '2026-01-05T10:00:00Z',
  end: 'done' as const,
  steps: [],
  items: [],
  lines: 2,
  lost: [],
  ...extra,
});
const lines = (from: number, n: number) => ({ type: 'ImportedLines' as const, from, lines: Array.from({ length: n }, (_, i) => ({ at: '2026-01-05T10:00:00Z', kind: 'milestone' as const, text: `line ${String(from + i)}` })) });
const part = (runId: string, from: number, events: ImportPart['events'], last: boolean): ImportPart => ({ runId, from, events, last });

describe('importing an old run (ES27)', () => {
  it('takes a run part by part, lists it only when whole, and keeps it as a record that takes no commands', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const clock = new TestClock();
    const h = host(store, clock);
    expect(await h.importPart(part('imported-1', 1, [run('imported-1', { project: 'p1', version: 3 }), lines(0, 1)], false), 'assaf')).toEqual({ ok: true, value: { runId: 'imported-1', seq: 2 } });
    expect(await h.lookup(['imported-1'])).toEqual([]);
    // a run still being imported is not "no such run" (engine-api 1.13): no reason a client acts on
    expect(await h.find('imported-1')).toEqual({ ok: false, error: { code: 'not_found', message: 'Run imported-1 is still being imported; it shows once whole.', retryable: false } });
    // the same part again, later: nothing changes
    clock.t += 60_000;
    expect(await h.importPart(part('imported-1', 1, [run('imported-1', { project: 'p1', version: 3 }), lines(0, 1)], false), 'assaf')).toEqual({ ok: true, value: { runId: 'imported-1', seq: 2 } });
    expect(await h.importPart(part('imported-1', 4, [lines(2, 1)], true), 'assaf')).toMatchObject({ ok: false, error: { code: 'invalid', message: 'Run imported-1 holds 2 imported lines; send the part from 3.', details: { next: 3 } } });
    expect(await h.importPart(part('imported-1', 3, [lines(1, 1)], true), 'assaf')).toEqual({ ok: true, value: { runId: 'imported-1', seq: 3 } });
    expect(await h.lookup(['imported-1'])).toEqual([{ runId: 'imported-1', status: 'ended', seq: 3, workflow: 'deliver', project: 'p1', startedAt: '2026-01-05T10:00:00Z', imported: true }]);
    const log = (await store.load('imported-1')) as Array<Record<string, unknown>>;
    expect(log.map((l) => [l['seq'], l['type']])).toEqual([[1, 'RunImported'], [2, 'ImportedLines'], [3, 'ImportedLines']]);
    expect(await h.importPart(part('imported-1', 3, [lines(1, 1)], true), 'assaf')).toMatchObject({ ok: true });
    expect(await h.importPart(part('imported-1', 4, [lines(2, 1)], true), 'assaf')).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('imported whole') as string } });
    expect(await h.importPart(part('imported-1', 2, [lines(0, 2)], true), 'assaf')).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('differs') as string } });
    // never leased or run, and nothing acts on it
    await h.sweep();
    expect(h.holds('imported-1')).toBe(false);
    expect(await store.holder('imported-1')).toBeUndefined();
    expect(await h.command(command('stop', 'imported-1', {}))).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Run imported-1 was imported: it is a record of a run and takes no commands.' } });
    // deleted like any finished run, touching no repository
    expect(await h.remove('imported-1', true)).toEqual({ ok: true, value: { runId: 'imported-1', removed: { lines: 3, files: false, branches: [] } } });
    expect(await h.lookup(['imported-1'])).toEqual([]);
    await h.close();
  });

  it('a run with no project, and one left unfinished, list as they are', async () => {
    const h = host(new SqliteLogStore(':memory:', { owner: 'A' }));
    expect(await h.importPart(part('imported-2', 1, [run('imported-2', { end: 'unfinished', lines: 0 })], true), 'assaf')).toMatchObject({ ok: true });
    expect(await h.lookup(['imported-2'])).toEqual([{ runId: 'imported-2', status: 'stopped', seq: 1, workflow: 'deliver', startedAt: '2026-01-05T10:00:00Z', imported: true }]);
    await h.close();
  });

  it('refuses a log that is not a whole import, keeping none of it, and never replaces a run', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const h = host(store);
    expect(await h.importPart(part('imported-3', 1, [run('imported-3'), lines(0, 1)], true), 'assaf')).toMatchObject({ ok: false, error: { code: 'invalid', message: expect.stringMatching(/^Run imported-3 is not a whole imported run: The run said 2 transcript lines; 1 came\. Nothing of it is kept/) as string } });
    expect(await store.load('imported-3')).toEqual([]);
    expect(await h.importPart(part('imported-3', 1, [run('other'), lines(0, 2)], true), 'assaf')).toMatchObject({ ok: false, error: { message: expect.stringContaining('names run other, not imported-3') as string } });
    await h.command(command('start', 'r1', startBody(BASE)));
    expect(await h.importPart(part('r1', 1, [run('r1'), lines(0, 2)], true), 'assaf')).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining('ran here') as string } });
    await h.close();
    expect(await h.importPart(part('imported-3', 1, [run('imported-3'), lines(0, 2)], true), 'assaf')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('a stored first line that is not a RunImported is the engine\'s fault, named', async () => {
    const store = new SqliteLogStore(':memory:', { owner: 'A' });
    const h = host(store);
    await h.importPart(part('imported-4', 1, [run('imported-4', { lines: 0 })], true), 'assaf');
    const raw = (store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): void } } }).db;
    raw.prepare("UPDATE events SET body = '{\"type\":\"RunImported\"}' WHERE run = ?").run('imported-4');
    await expect(h.lookup(['imported-4'])).rejects.toThrow(/not a valid RunImported/);
    await h.close();
  });

  it('over HTTP: takes a part with who imports it, and refuses a body that is not one', async () => {
    const e = await engine();
    try {
      const p = part('imported-5', 1, [run('imported-5'), lines(0, 2)], true);
      expect(await e.post('/v1/runs/import', { by: { client: 'gateway', person: 'assaf' }, part: p })).toEqual({ status: 200, body: { runId: 'imported-5', seq: 2 } });
      expect(await e.get('/v1/runs/imported-5/events')).toMatchObject({ status: 200, body: { runId: 'imported-5', last: 2 } });
      expect(await e.get('/v1/runs?limit=10')).toMatchObject({ status: 200, body: { runs: [expect.objectContaining({ runId: 'imported-5', imported: true })] } });
      expect((await e.post('/v1/runs/import', { part: p })).status).toBe(400);
      expect((await e.get('/v1/runs/import')).status).toBe(405);
    } finally {
      await e.close();
    }
  });
});
