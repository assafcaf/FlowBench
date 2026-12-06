import Database from 'better-sqlite3';
import { join } from 'node:path';
import { checkEvent, type EngineEvent } from '@flowbench/contracts';
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, SqliteLogStore, StoreError } from '../src/index.js';
import { tmp } from './support.js';

const ev = (seq: number): EngineEvent => ({ type: 'Stopped', seq, at: '2026-12-02T00:00:00.000Z' });
const seqs = async (s: SqliteLogStore, run: string) =>
  (await s.load(run)).map((line) => {
    const r = checkEvent(line);
    if (!r.ok) throw new Error(r.error.message);
    return r.value.seq;
  });

describe('engine database (SQLite)', () => {
  it('keeps each run in order and survives a reopen, in a folder it makes', async () => {
    const path = join(tmp('fb-db-'), 'deep', 'engine.db');
    const a = new SqliteLogStore(path);
    await a.append('r1', [ev(1), ev(2)]);
    await a.append('r2', [ev(1)]);
    await a.append('r1', []);
    a.close();
    const b = new SqliteLogStore(path);
    expect(await seqs(b, 'r1')).toEqual([1, 2]);
    expect(await b.load('r9')).toEqual([]);
    expect(b.runs()).toEqual(['r1', 'r2']);
    b.close();
  });

  it('names itself once, dated when it was made; a store that already held runs is dated by its own earliest first line, never by an imported one (engine-api 1.13)', async () => {
    const now = () => new Date('2026-12-06T12:00:00.000Z');
    const path = join(tmp('fb-db-'), 'engine.db');
    const a = new SqliteLogStore(path, { now });
    expect(a.identity).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string, createdAt: '2026-12-06T12:00:00.000Z' });
    a.close();
    // reopened, later: the same store
    const b = new SqliteLogStore(path, { now: () => new Date('2026-12-07T00:00:00.000Z') });
    expect(b.identity).toEqual(a.identity);
    b.close();
    // a store from before it named itself: its earliest first line it wrote, as a time (an offset is read as one)
    const old = join(tmp('fb-db-'), 'engine.db');
    const c = new SqliteLogStore(old);
    await c.append('r1', [{ ...ev(1), at: '2026-12-01T10:00:00+02:00' }, { ...ev(2), at: '2026-11-01T00:00:00.000Z' }]);
    await c.append('r2', [{ ...ev(1), at: '2026-12-01T09:00:00.000Z' }]);
    const same = (x: unknown, y: unknown): boolean => JSON.stringify(x) === JSON.stringify(y);
    expect(await c.importPart('r3', 1, [{ ...ev(1), at: '2020-01-01T00:00:00.000Z' }], { by: 'assaf', at: '2026-12-01T00:00:00.000Z', last: true, same, prove: () => undefined })).toEqual({ seq: 1 });
    c.close();
    const raw = new Database(old);
    raw.exec(`DELETE FROM meta WHERE k IN ('store', 'created')`);
    raw.close();
    const d = new SqliteLogStore(old, { now });
    expect(d.identity.createdAt).toBe('2026-12-01T08:00:00.000Z');
    d.close();
    const bad = new Database(old);
    bad.exec(`DELETE FROM meta WHERE k IN ('store', 'created'); UPDATE events SET at = 'whenever' WHERE run = 'r2'`);
    bad.close();
    expect(() => new SqliteLogStore(old, { now })).toThrow(new StoreError('The engine database holds a first line whose time is not a time.'));
  });

  it('knows a run it holds any trace of: a line, or a part of an import not yet whole', async () => {
    const s = new SqliteLogStore(':memory:');
    await s.append('r1', [ev(1)]);
    const same = (x: unknown, y: unknown): boolean => JSON.stringify(x) === JSON.stringify(y);
    expect(await s.importPart('r2', 1, [ev(1)], { by: 'assaf', at: ev(1).at, last: false, same, prove: () => undefined })).toEqual({ seq: 1 });
    expect(await s.headsOf(['r2'])).toEqual([]);
    expect([await s.traces('r1'), await s.traces('r2'), await s.traces('r9')]).toEqual([true, true, false]);
    s.close();
  });

  it('takes only the next seq of the run, all or nothing', async () => {
    const s = new SqliteLogStore(':memory:');
    await s.append('r1', [ev(1)]);
    await expect(s.append('r1', [ev(2), ev(1)])).rejects.toThrow(StoreError);
    await expect(s.append('r1', [ev(3)])).rejects.toThrow(/the next line is seq 2, not 3/);
    await expect(s.append('r2', [ev(2)])).rejects.toThrow(/the next line is seq 1, not 2/);
    expect(await seqs(s, 'r1')).toEqual([1]);
    await s.append('r1', [ev(2)]);
    expect(await seqs(s, 'r1')).toEqual([1, 2]);
    s.close();
  });

  it('refuses a database of another schema, never guessing at it', () => {
    const path = join(tmp('fb-db-'), 'engine.db');
    new SqliteLogStore(path).close();
    const raw = new Database(path);
    raw.exec(`UPDATE meta SET v = '99' WHERE k = 'schema'`);
    raw.close();
    expect(() => new SqliteLogStore(path)).toThrow(new StoreError(`The engine database ${path} has schema 99; this engine reads schema ${SCHEMA_VERSION}.`));
  });

  it('reports a line that is not JSON as a failed load (the engine proves the rest)', async () => {
    const path = join(tmp('fb-db-'), 'engine.db');
    const s = new SqliteLogStore(path);
    await s.append('r1', [ev(1)]);
    const raw = new Database(path);
    raw.exec(`UPDATE events SET body = 'not json' WHERE run = 'r1'`);
    raw.close();
    await expect(s.load('r1')).rejects.toThrow(SyntaxError);
    s.close();
  });

  it('refuses a row in a shape it does not write', async () => {
    const path = join(tmp('fb-db-'), 'engine.db');
    new SqliteLogStore(path).close();
    const raw = new Database(path);
    // a BLOB keeps its type in a TEXT column (SQLite converts only numbers): the one shape a foreign writer can leave
    raw.exec(`INSERT INTO events (run, seq, type, at, body) VALUES ('r1', 1, 'Stopped', 'x', X'3432')`);
    raw.exec(`UPDATE meta SET v = X'37' WHERE k = 'schema'`);
    raw.close();
    expect(() => new SqliteLogStore(path)).toThrow(/gave back its schema version in a shape this engine does not write/);
    const fixed = new Database(path);
    fixed.exec(`UPDATE meta SET v = '1' WHERE k = 'schema'`);
    fixed.close();
    const s = new SqliteLogStore(path);
    await expect(s.load('r1')).rejects.toThrow(/gave back a line of run r1 in a shape/);
    s.close();
  });

  it('fails an append on a closed database instead of losing it', async () => {
    const s = new SqliteLogStore(':memory:');
    s.close();
    await expect(s.append('r1', [ev(1)])).rejects.toThrow();
    await expect(s.load('r1')).rejects.toThrow();
  });

  it('removes a finished run whole, and refuses one that has not finished (ES26)', async () => {
    const s = new SqliteLogStore(':memory:', { owner: 'A' });
    await s.acquire('r1', 0, 1e12);
    await s.append('r1', [ev(1), { ...ev(2), type: 'RunFaulted', why: 'x' } as unknown as EngineEvent]);
    await s.acquire('r2', 0, 1e12);
    await s.append('r2', [ev(1)]);
    expect(await s.remove('r2')).toEqual({ open: 'Stopped' });
    expect(await seqs(s, 'r2')).toEqual([1]);
    expect(await s.remove('r1')).toEqual({ removed: 2 });
    expect(await s.load('r1')).toEqual([]);
    expect(await s.holder('r1')).toBeUndefined();
    // the engine that held it finds no lease: it lets go on its next renewal
    expect(await s.renew('r1', 1, 1000)).toEqual({ held: false, lease: undefined });
    expect(await s.remove('r1')).toEqual({ removed: 0 });
    s.close();
  });
});
