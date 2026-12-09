/** The SQLite store: durable, one writer at a time, proven on the way back (docs/failure-modes/library.md, "The store"). */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LibraryStoreError, SCHEMA_VERSION, SqliteLibraryStore } from '../src/index.js';
import { changed, clock, entity, rig } from './support.js';

const dirs: string[] = [];
function file(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-library-'));
  dirs.push(d);
  return join(d, 'data', 'library.sqlite');
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const raw = (path: string) => new Database(path);

describe('the database file', () => {
  it('keeps everything across a restart (LIB35)', async () => {
    const path = file();
    const a = rig({ store: new SqliteLibraryStore(path) });
    await a.must('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' });
    await a.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'x'), note: 'v2' });
    a.store.close();
    const b = rig({ store: new SqliteLibraryStore(path) });
    expect(await b.must('entity.get', { kind: 'agent', name: 'architect' })).toMatchObject({ revision: 2, latest: 2, description: 'x' });
    expect((await b.must('events.read', { after: 0 })).items.map((e) => e.seq)).toEqual([1, 2]);
    b.store.close();
  });

  it('two Libraries on one file never lose a change or a seq (LIB36, L12, L13)', async () => {
    const path = file();
    const a = rig({ store: new SqliteLibraryStore(path) });
    const b = rig({ store: new SqliteLibraryStore(path), ids: 'b' });
    await a.must('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' });
    await b.must('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'from b'), note: '' });
    const late = await a.send('entity.publish', { kind: 'agent', name: 'architect', expectedRevision: 1, definition: changed(entity('agent', 'architect'), 'from a'), note: '' });
    expect(late.ok ? '' : late.error.code).toBe('conflict');
    await b.must('entity.create', { kind: 'rule', definition: entity('rule', 'minimal-ui'), note: '' });
    expect((await a.must('events.read', { after: 0 })).items.map((e) => [e.seq, e.type])).toEqual([
      [1, 'EntityCreated'],
      [2, 'EntityPublished'],
      [3, 'EntityCreated'],
    ]);
    a.store.close();
    b.store.close();
  });

  // one claim each: every test here writes real database files with full fsync, so each stays small
  it('refuses a database of another schema (LIB37, L9)', () => {
    const path = file();
    // a file the schema 1 Library wrote: its requests table has no `at` column (G7 and L7 now keep keys 7 days)
    mkdirSync(dirname(path), { recursive: true });
    const db = raw(path);
    db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); INSERT INTO meta (k, v) VALUES ('schema', '1'), ('service', 'library');
      CREATE TABLE requests (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, answer TEXT NOT NULL) WITHOUT ROWID;`);
    db.close();
    expect(() => new SqliteLibraryStore(path)).toThrow(`has schema 1; this Library reads schema ${SCHEMA_VERSION}`);
  });


  /** A file as the schema 1 Library left it: the same tables, keys without the time they were given. */
  function asSchema1(path: string): void {
    const db = raw(path);
    db.exec(`DROP INDEX requests_at; ALTER TABLE requests DROP COLUMN at; UPDATE meta SET v = '1' WHERE k = 'schema';`);
    db.close();
  }

  it('upgrades a schema 1 file in place when it is given the clock, keeping a copy (LIB69, L9)', async () => {
    const path = file();
    const now = clock();
    const a = rig({ store: new SqliteLibraryStore(path), now });
    const made = await a.send('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }, { key: 'k-1' });
    a.store.close();
    asSchema1(path);

    const b = rig({ store: new SqliteLibraryStore(path, { now }), now });
    expect(existsSync(`${path}.schema-1.bak`)).toBe(true);
    await b.must('entity.get', { kind: 'agent', name: 'architect' });
    // the key kept from schema 1 is still replayed: the same request gets the same answer
    expect(await b.send('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' }, { key: 'k-1' })).toEqual(made);
    b.store.close();
    const db = raw(path);
    expect(db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get()).toEqual({ v: SCHEMA_VERSION });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE at = ''`).get()).toEqual({ n: 0 });
    db.close();

    // opened again: nothing to do, and an existing copy is never overwritten
    asSchema1(path);
    new SqliteLibraryStore(path, { now }).close();
    new SqliteLibraryStore(path, { now }).close();
  });

  it('makes a new file in one commit, its request index included (LIB69, L9)', () => {
    const path = file();
    const store = new SqliteLibraryStore(path);
    // read beside the open store, before its close folds the log into the file: one commit writes each page once
    const db = raw(path);
    const [log] = z.array(z.strictObject({ busy: z.number(), log: z.number(), checkpointed: z.number() })).parse(db.pragma('wal_checkpoint(PASSIVE)'));
    const pages = z.number().parse(db.pragma('page_count', { simple: true }));
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'requests_at'`).get()).toEqual({ name: 'requests_at' });
    db.close();
    store.close();
    expect(log?.log).toBe(pages);
  });

  it('still refuses a schema it does not know, even with the clock (LIB69, L9)', () => {
    const path = file();
    new SqliteLibraryStore(path).close();
    const db = raw(path);
    db.prepare(`UPDATE meta SET v = '9' WHERE k = 'schema'`).run();
    db.close();
    expect(() => new SqliteLibraryStore(path, { now: clock() })).toThrow(`has schema 9; this Library reads schema ${SCHEMA_VERSION}`);
  });
  it('refuses a database of another service (LIB37, L9)', () => {
    const other = file();
    new SqliteLibraryStore(other).close();
    const db2 = raw(other);
    db2.prepare(`UPDATE meta SET v = 'registry' WHERE k = 'service'`).run();
    db2.close();
    expect(() => new SqliteLibraryStore(other)).toThrow('belongs to the registry service, not the Library');
  });

  it('a closed store is not ready, and says why (LIB38)', async () => {
    const s = new SqliteLibraryStore(':memory:');
    expect(await s.check()).toEqual({ name: 'database', ok: true });
    s.close();
    const c = await s.check();
    expect(c.ok ? '' : c.reason).toContain('The Library database :memory: does not answer');
  });
});

describe('what the store gives back is proven (R4)', () => {
  async function seeded() {
    const path = file();
    const r = rig({ store: new SqliteLibraryStore(path) });
    await r.must('entity.create', { kind: 'agent', definition: entity('agent', 'architect'), note: '' });
    r.store.close();
    return path;
  }
  const tamper = (path: string, sql: string) => {
    const db = raw(path);
    db.pragma('foreign_keys = OFF');
    db.prepare(sql).run();
    db.close();
  };

  it('a row in a shape it does not write is a LibraryStoreError naming it (LIB39)', async () => {
    const path = await seeded();
    tamper(path, `UPDATE entities SET kind = 'model'`);
    const s = new SqliteLibraryStore(path);
    await expect(s.entities('agent', undefined, 10)).resolves.toEqual([]);
    await expect(s.live(undefined, 10)).rejects.toThrow(LibraryStoreError);
    await expect(s.entity('model' as 'agent', 'architect')).rejects.toThrow('The Library database gave back the model architect in a shape this Library does not write');
    s.close();
    const p2 = await seeded();
    tamper(p2, `UPDATE versions SET by_whom = x'41'`);
    const s2 = new SqliteLibraryStore(p2);
    await expect(s2.versions('agent', 'architect', undefined, 10)).rejects.toThrow('a version of the agent architect');
    s2.close();
  });

  it('text that is not JSON, or not a definition, or another name, is named (LIB40)', async () => {
    for (const [def, words] of [
      ['not json', 'holds the definition of v1 of the agent architect that is not JSON'],
      ['{"description":"no name"}', 'gave back the definition of v1 of the agent architect in a shape'],
      ['{"name":"reviewer"}', 'keeps a definition named reviewer as v1 of the agent architect'],
    ] as const) {
      const path = await seeded();
      tamper(path, `UPDATE versions SET definition = '${def}'`);
      const s = new SqliteLibraryStore(path);
      await expect(s.version('agent', 'architect', 1)).rejects.toThrow(words);
      s.close();
    }
  });

  it('events that skip or repeat are named, never passed on (LIB41)', async () => {
    const path = await seeded();
    tamper(path, `UPDATE events SET seq = 2`);
    const s = new SqliteLibraryStore(path);
    await expect(s.events(0, 10)).rejects.toThrow("The Library's events skip or repeat: seq 1 was expected");
    s.close();
    const p2 = await seeded();
    tamper(p2, `UPDATE events SET body = replace(body, '"seq":1', '"seq":7')`);
    const s2 = new SqliteLibraryStore(p2);
    await expect(s2.events(0, 10)).rejects.toThrow('(its body says 7)');
    s2.close();
  });

  it('a kept answer that is not JSON is named (LIB42)', async () => {
    const path = await seeded();
    tamper(path, `UPDATE requests SET answer = 'nope'`);
    const s = new SqliteLibraryStore(path);
    // Read the key with a connection that is closed again, so Windows can remove the folder afterwards.
    const db = raw(path);
    const key = (db.prepare('SELECT key FROM requests').get() as { key: string }).key;
    db.close();
    await expect(s.recall(key, '1970-01-01T00:00:00.000Z')).rejects.toThrow('a kept answer that is not JSON');
    const r = rig({ store: s });
    const e = await r.send('entity.create', { kind: 'rule', definition: entity('rule', 'minimal-ui'), note: '' }, { key });
    expect(e.ok ? '' : e.error.code).toBe('unavailable');
    s.close();
  });

  it('a change for an entity that is not there, or a new one without its version, is refused by the store (LIB43)', async () => {
    const s = new SqliteLibraryStore(':memory:');
    const entityRow = { kind: 'agent' as const, name: 'ghost', description: '', revision: 2, latest: 1, latestHash: 'h', createdAt: 't', updatedAt: 't', retiredAt: null };
    const event = { id: 'e', v: 1 as const, at: '2026-12-02T09:00:00.000Z', stream: 'library' as const, type: 'EntityRetired' as const, body: { kind: 'agent' as const, name: 'ghost', revision: 2 } };
    await expect(s.write({ key: 'a', requestHash: 'h', answer: null, at: event.at, since: '1970-01-01T00:00:00.000Z', expected: 1, entity: entityRow, event })).rejects.toThrow('The agent ghost is not in the database, so it cannot change from revision 1.');
    await expect(s.write({ key: 'b', requestHash: 'h', answer: null, at: event.at, since: '1970-01-01T00:00:00.000Z', expected: 'new', entity: entityRow, event })).rejects.toThrow('A new entity (agent ghost) must come with its first version.');
    s.close();
  });
});
