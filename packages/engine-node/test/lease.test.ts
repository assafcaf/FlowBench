import Database from 'better-sqlite3';
import { join } from 'node:path';
import type { EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { LeaseLost, SCHEMA_VERSION, SqliteLogStore, StoreError } from '../src/index.js';
import { tmp } from './support.js';

const AT = '2026-12-02T00:00:00.000Z';
const ev = (seq: number, type: 'Stopped' | 'RunFaulted' | 'RunEnded' | 'WorkCommitted' = 'Stopped'): EngineEvent =>
  type === 'Stopped'
    ? { type, seq, at: AT }
    : type === 'RunFaulted'
      ? { type, why: 'a test', seq, at: AT }
      : type === 'RunEnded'
        ? { type, result: 'success', notice: 'Done.', seq, at: AT }
        : { type, message: 'Keep it', work: { kind: 'work', dirty: 0 }, seq, at: AT };

/** Two processes on one database file: each its own connection, its own owner. */
function two(): { a: SqliteLogStore; b: SqliteLogStore; path: string } {
  const path = join(tmp('fb-lease-'), 'engine.db');
  return { a: new SqliteLogStore(path, { owner: 'A' }), b: new SqliteLogStore(path, { owner: 'B' }), path };
}

describe('run leases (ES11, ES12)', () => {
  it('gives a free run to the first that asks, and not to a second while it lasts', async () => {
    const { a, b } = two();
    expect(await a.acquire('r1', 1000, 500)).toEqual({ held: true, lease: { run: 'r1', owner: 'A', until: 1500, fence: 1 } });
    expect(await b.acquire('r1', 1200, 500)).toEqual({ held: false, lease: { run: 'r1', owner: 'A', until: 1500, fence: 1 } });
    expect(await a.acquire('r1', 1300, 500)).toEqual({ held: true, lease: { run: 'r1', owner: 'A', until: 1800, fence: 1 } });
    expect(await b.holder('r1')).toEqual({ run: 'r1', owner: 'A', until: 1800, fence: 1 });
    expect(await b.holder('r9')).toBeUndefined();
    a.close();
    b.close();
  });

  it('lets another take a lease that ran out, raising the fence, and the old holder can no longer renew', async () => {
    const { a, b } = two();
    await a.acquire('r1', 1000, 500);
    expect(await b.acquire('r1', 1500, 500)).toEqual({ held: true, lease: { run: 'r1', owner: 'B', until: 2000, fence: 2 } });
    expect(await a.renew('r1', 1600, 500)).toEqual({ held: false, lease: { run: 'r1', owner: 'B', until: 2000, fence: 2 } });
    expect(await b.renew('r1', 1700, 500)).toEqual({ held: true, lease: { run: 'r1', owner: 'B', until: 2200, fence: 2 } });
    a.close();
    b.close();
  });

  it('renews only a lease it holds; a run nobody leased is not renewed', async () => {
    const { a } = two();
    expect(await a.renew('r1', 1000, 500)).toEqual({ held: false, lease: undefined });
    a.close();
  });

  it('gives a lease back so another may take it at once; only the holder can', async () => {
    const { a, b } = two();
    await a.acquire('r1', 1000, 500);
    expect(await b.release('r1')).toBe(false);
    expect(await a.release('r1')).toBe(true);
    expect((await b.acquire('r1', 1001, 500)).held).toBe(true);
    a.close();
    b.close();
  });

  it('refuses an append without the lease, and after losing it, even once', async () => {
    const { a, b } = two();
    await expect(a.append('r1', [ev(1)])).rejects.toThrow(new LeaseLost('r1', undefined));
    await a.acquire('r1', 1000, 500);
    await a.append('r1', [ev(1)]);
    await b.acquire('r1', 1500, 500);
    const lost = a.append('r1', [ev(2)]);
    await expect(lost).rejects.toThrow(LeaseLost);
    await expect(lost).rejects.toThrow('Run r1 is held by B, so this engine may not write it.');
    await b.append('r1', [ev(2)]);
    expect((await b.load('r1')).length).toBe(2);
    a.close();
    b.close();
  });

  it('lists the runs that have not ended or faulted', async () => {
    const { a } = two();
    for (const r of ['r1', 'r2', 'r3']) await a.acquire(r, 0, 10);
    await a.append('r1', [ev(1)]);
    await a.append('r2', [ev(1), ev(2, 'RunFaulted')]);
    await a.append('r3', [ev(1)]);
    expect(await a.unfinished()).toEqual(['r1', 'r3']);
    // a person's commit after the end is a fact about the branch: the run stays finished (QA P11-1)
    await a.acquire('r4', 0, 10);
    await a.append('r4', [ev(1), ev(2, 'RunEnded'), ev(3, 'WorkCommitted')]);
    expect(await a.unfinished()).toEqual(['r1', 'r3']);
    expect((await a.headsOf(['r4', 'r1'])).map((h) => [h.run, h.lastType, h.final])).toEqual([
      ['r1', 'Stopped', undefined],
      ['r4', 'WorkCommitted', 'RunEnded'],
    ]);
    expect(await a.remove('r4')).toEqual({ removed: 3 });
    a.close();
  });

  it('reads a page of a run, and one head per run, in order and bounded', async () => {
    const { a } = two();
    for (const r of ['r1', 'r2', 'r3']) await a.acquire(r, 0, 10);
    await a.append('r1', [ev(1), ev(2), ev(3)]);
    await a.append('r2', [ev(1), ev(2, 'RunFaulted')]);
    await a.append('r3', [ev(1)]);
    expect((await a.page('r1', 1, 1)).map((l) => (l as EngineEvent).seq)).toEqual([2]);
    expect((await a.page('r1', 0, 10)).length).toBe(3);
    expect(await a.page('r9', 0, 10)).toEqual([]);
    const heads = await a.heads('', 2);
    expect(heads.map((h) => [h.run, h.lastType, h.seq])).toEqual([
      ['r1', 'Stopped', 3],
      ['r2', 'RunFaulted', 2],
    ]);
    expect(heads[0]?.first).toEqual(ev(1));
    expect((await a.heads('r2', 10)).map((h) => h.run)).toEqual(['r3']);
    // the heads of named runs: those with a log, by id; none named, none read
    expect((await a.headsOf(['r3', 'r9', 'r1'])).map((h) => [h.run, h.seq])).toEqual([
      ['r1', 3],
      ['r3', 1],
    ]);
    expect(await a.headsOf([])).toEqual([]);
    a.close();
  });

  it('holds no lease without an owner, and refuses a bad time or length', async () => {
    const s = new SqliteLogStore(':memory:');
    await expect(s.acquire('r1', 0, 10)).rejects.toThrow(/no lease owner/);
    await expect(s.release('r1')).rejects.toThrow(/no lease owner/);
    s.close();
    expect(() => new SqliteLogStore(':memory:', { owner: '' })).toThrow(StoreError);
    const o = new SqliteLogStore(':memory:', { owner: 'A' });
    await expect(o.acquire('r1', 0, 0)).rejects.toThrow(/positive length/);
    await expect(o.acquire('r1', 0.5, 10)).rejects.toThrow(/whole time/);
    o.close();
  });

  it('brings a schema-2 database to schema 3 by adding the import table, keeping its runs and leases; imports a run part by part (ES27)', async () => {
    const path = join(tmp('fb-lease-'), 'engine.db');
    const raw = new Database(path);
    raw.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '2');
      CREATE TABLE events (run TEXT NOT NULL, seq INTEGER NOT NULL CHECK (seq > 0), type TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (run, seq)) WITHOUT ROWID;
      CREATE TABLE leases (run TEXT PRIMARY KEY, owner TEXT NOT NULL, until INTEGER NOT NULL, fence INTEGER NOT NULL CHECK (fence > 0)) WITHOUT ROWID;
      INSERT INTO leases (run, owner, until, fence) VALUES ('r1', 'A', 99, 3);
    `);
    raw.prepare('INSERT INTO events (run, seq, type, at, body) VALUES (?, ?, ?, ?, ?)').run('r1', 1, 'Stopped', ev(1).at, JSON.stringify(ev(1)));
    raw.close();
    const s = new SqliteLogStore(path, { owner: 'A' });
    expect((await s.load('r1')).length).toBe(1);
    expect(await s.holder('r1')).toEqual({ run: 'r1', owner: 'A', until: 99, fence: 3 });
    expect(await s.imported('r1')).toBe(false);
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    const o = (last: boolean, prove: (log: readonly unknown[]) => string | undefined = () => undefined) => ({ by: 'assaf', at: ev(1).at, last, same, prove });
    expect(await s.importPart('r2', 1, [ev(1)], o(false))).toEqual({ seq: 1 });
    // not listed until its last part is in
    expect(await s.headsOf(['r2'])).toEqual([]);
    expect(await s.importPart('r2', 3, [ev(3)], o(true))).toEqual({ gap: 2 });
    expect(await s.importPart('r2', 1, [ev(1), ev(2)], o(true))).toEqual({ seq: 2 });
    expect(await s.importPart('r2', 1, [ev(1), ev(2)], o(true))).toEqual({ seq: 2 });
    expect(await s.importPart('r2', 2, [{ ...ev(2), at: 'later' }], o(true))).toEqual({ refused: 'differs' });
    expect(await s.importPart('r2', 3, [ev(3)], o(true))).toEqual({ refused: 'complete' });
    expect(await s.importPart('r1', 2, [ev(2)], o(true))).toEqual({ refused: 'taken' });
    expect(await s.imported('r2')).toBe(true);
    expect(await s.unfinished()).toEqual(['r1']);
    // a log the proof refuses is dropped whole
    expect(await s.importPart('r3', 1, [ev(1)], o(true, (log) => `${String(log.length)} line is not enough`))).toEqual({ invalid: '1 line is not enough' });
    expect(await s.load('r3')).toEqual([]);
    expect(await s.imported('r3')).toBe(false);
    // an imported run is removed whatever its last line
    expect(await s.importPart('r4', 1, [ev(1)], o(false))).toEqual({ seq: 1 });
    expect(await s.remove('r4')).toEqual({ removed: 1 });
    expect(await s.imported('r4')).toBe(false);
    expect((await s.headsOf(['r1', 'r2'])).map((h) => [h.run, h.imported])).toEqual([['r1', false], ['r2', true]]);
    s.close();
  });

  it('brings a schema-1 database to schema 3 by adding the lease and import tables, keeping its events', async () => {
    const path = join(tmp('fb-lease-'), 'engine.db');
    const raw = new Database(path);
    raw.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '1');
      CREATE TABLE events (run TEXT NOT NULL, seq INTEGER NOT NULL CHECK (seq > 0), type TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (run, seq)) WITHOUT ROWID;
    `);
    raw.prepare('INSERT INTO events (run, seq, type, at, body) VALUES (?, ?, ?, ?, ?)').run('r1', 1, 'Stopped', ev(1).at, JSON.stringify(ev(1)));
    raw.close();
    const s = new SqliteLogStore(path, { owner: 'A' });
    expect((await s.load('r1')).length).toBe(1);
    expect((await s.acquire('r1', 0, 10)).held).toBe(true);
    s.close();
    const check = new Database(path);
    expect(check.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get()).toEqual({ v: SCHEMA_VERSION });
    check.close();
  });

  it('refuses a lease row it did not write', async () => {
    const path = join(tmp('fb-lease-'), 'engine.db');
    new SqliteLogStore(path).close();
    const raw = new Database(path);
    raw.exec(`INSERT INTO leases (run, owner, until, fence) VALUES ('r1', '', 0, 1)`);
    raw.close();
    const s = new SqliteLogStore(path, { owner: 'A' });
    await expect(s.holder('r1')).rejects.toThrow(/the lease of run r1 in a shape this engine does not write/);
    s.close();
  });
});
