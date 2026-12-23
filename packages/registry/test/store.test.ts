/** The SQLite store: durable, one writer at a time, proven on the way back (docs/failure-modes/registry.md, "The store"). */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SCHEMA_VERSION, SqliteRegistryStore, RegistryStoreError } from '../src/index.js';
import { changed, clock, doc, rig } from './support.js';

const dirs: string[] = [];
function file(): string {
  const d = mkdtempSync(join(tmpdir(), 'fb-registry-'));
  dirs.push(d);
  return join(d, 'data', 'registry.sqlite');
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const raw = (path: string) => new Database(path);

describe('the database file', () => {
  it('keeps everything across a restart (REG33)', async () => {
    const path = file();
    const a = rig({ store: new SqliteRegistryStore(path) });
    await a.must('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' });
    await a.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'x') });
    await a.must('version.publish', { project: 'mini', expectedRevision: 2, note: 'v2' });
    a.store.close();
    const b = rig({ store: new SqliteRegistryStore(path) });
    expect(await b.must('project.get', { project: 'mini' })).toMatchObject({ revision: 3, latest: 2 });
    expect((await b.must('events.read', { after: 0 })).items.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect((await b.must('version.plan', { project: 'mini', version: 2 })).version).toBe(2);
    b.store.close();
  });

  it('two Registries on one file never lose a change or a seq (REG34, G12, G13)', async () => {
    const path = file();
    const a = rig({ store: new SqliteRegistryStore(path) });
    const b = rig({ store: new SqliteRegistryStore(path), ids: 'b' });
    await a.must('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' });
    await b.must('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'from b') });
    const late = await a.send('draft.save', { project: 'mini', expectedRevision: 1, doc: changed(doc(), 'from a') });
    expect(late.ok ? '' : late.error.code).toBe('conflict');
    await b.must('project.create', { project: 'other', name: 'Other', doc: doc(), note: '' });
    const fromA = await a.must('events.read', { after: 0 });
    expect(fromA.items.map((e) => [e.seq, e.type])).toEqual([
      [1, 'ProjectCreated'],
      [2, 'DraftSaved'],
      [3, 'ProjectCreated'],
    ]);
    a.store.close();
    b.store.close();
  });

  // one claim each: every test here writes real database files with full fsync, so each stays small
  it('refuses a database of another schema (REG35, G9)', () => {
    const path = file();
    // a file the schema 1 Registry wrote: its requests table has no `at` column (G7 and L7 now keep keys 7 days)
    mkdirSync(dirname(path), { recursive: true });
    const db = raw(path);
    db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); INSERT INTO meta (k, v) VALUES ('schema', '1'), ('service', 'registry');
      CREATE TABLE requests (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, answer TEXT NOT NULL) WITHOUT ROWID;`);
    db.close();
    expect(() => new SqliteRegistryStore(path)).toThrow(`has schema 1; this Registry reads schema ${SCHEMA_VERSION}`);
  });


  /** A file as the schema 1 Registry left it: the same tables, keys without the time they were given. */
  function asSchema1(path: string): void {
    const db = raw(path);
    db.exec(`DROP INDEX requests_at; ALTER TABLE requests DROP COLUMN at; UPDATE meta SET v = '1' WHERE k = 'schema';`);
    db.close();
  }

  it('upgrades a schema 1 file in place when it is given the clock, keeping a copy (REG60, G9)', async () => {
    const path = file();
    const now = clock();
    const a = rig({ store: new SqliteRegistryStore(path), now });
    const made = await a.send('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' }, { key: 'k-1' });
    a.store.close();
    asSchema1(path);

    const b = rig({ store: new SqliteRegistryStore(path, { now }), now });
    expect(existsSync(`${path}.schema-1.bak`)).toBe(true);
    await b.must('project.get', { project: 'mini' });
    // the key kept from schema 1 is still replayed: the same request gets the same answer
    expect(await b.send('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' }, { key: 'k-1' })).toEqual(made);
    b.store.close();
    const db = raw(path);
    expect(db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get()).toEqual({ v: SCHEMA_VERSION });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE at = ''`).get()).toEqual({ n: 0 });
    db.close();

    // opened again: nothing to do, and an existing copy is never overwritten
    asSchema1(path);
    new SqliteRegistryStore(path, { now }).close();
    new SqliteRegistryStore(path, { now }).close();
  });

  it('makes a new file in one commit, its request index included (REG60, G9)', () => {
    const path = file();
    const store = new SqliteRegistryStore(path);
    // read beside the open store, before its close folds the log into the file: one commit writes each page once
    const db = raw(path);
    const [log] = z.array(z.strictObject({ busy: z.number(), log: z.number(), checkpointed: z.number() })).parse(db.pragma('wal_checkpoint(PASSIVE)'));
    const pages = z.number().parse(db.pragma('page_count', { simple: true }));
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'requests_at'`).get()).toEqual({ name: 'requests_at' });
    db.close();
    store.close();
    expect(log?.log).toBe(pages);
  });

  it('still refuses a schema it does not know, even with the clock (REG60, G9)', () => {
    const path = file();
    new SqliteRegistryStore(path).close();
    const db = raw(path);
    db.prepare(`UPDATE meta SET v = '9' WHERE k = 'schema'`).run();
    db.close();
    expect(() => new SqliteRegistryStore(path, { now: clock() })).toThrow(`has schema 9; this Registry reads schema ${SCHEMA_VERSION}`);
  });
  it('refuses a database of another service (REG35, G9)', () => {
    const other = file();
    new SqliteRegistryStore(other).close();
    const db4 = raw(other);
    db4.prepare(`UPDATE meta SET v = 'engine' WHERE k = 'service'`).run();
    db4.close();
    expect(() => new SqliteRegistryStore(other)).toThrow('belongs to the engine service, not the Registry');
  });
});

describe('what the store gives back is proven (R4)', () => {
  async function seeded() {
    const path = file();
    const r = rig({ store: new SqliteRegistryStore(path) });
    await r.must('project.create', { project: 'mini', name: 'Mini', doc: doc(), note: '' });
    r.store.close();
    return path;
  }

  it('a row in a shape it does not write is a RegistryStoreError naming it (REG36)', async () => {
    const path = await seeded();
    const db = raw(path);
    db.pragma('ignore_check_constraints = ON');
    db.prepare(`UPDATE projects SET revision = 0`).run();
    db.close();
    const s = new SqliteRegistryStore(path);
    await expect(s.project('mini')).rejects.toThrow(RegistryStoreError);
    await expect(s.projects(undefined, 10)).rejects.toThrow('gave back a project in a shape');
    s.close();
  });

  it('text that is not JSON, or not a document, is named (REG37)', async () => {
    const path = await seeded();
    const db = raw(path);
    db.prepare(`UPDATE projects SET draft_doc = '{not json'`).run();
    db.prepare(`UPDATE versions SET doc = '{"format":"other"}'`).run();
    db.close();
    const s = new SqliteRegistryStore(path);
    await expect(s.draft('mini')).rejects.toThrow('holds the draft of mini that is not JSON');
    await expect(s.version('mini', 1)).rejects.toThrow('the document of version 1 of mini in a shape');
    await expect(s.catalog(undefined, 10)).rejects.toThrow('the newest version of mini in a shape');
    s.close();
  });

  it('a version whose runnable flag and kept plan disagree is named (REG38)', async () => {
    const path = await seeded();
    const db = raw(path);
    db.prepare(`UPDATE versions SET runnable = 0`).run();
    db.close();
    const s = new SqliteRegistryStore(path);
    await expect(s.version('mini', 1)).rejects.toThrow('says version 1 of mini is not runnable, but keeps a plan');
    s.close();
    const db2 = raw(path);
    db2.prepare(`UPDATE versions SET runnable = 1, compiled = '{"runnable":false,"problems":[{"message":"x"}]}'`).run();
    db2.close();
    const s2 = new SqliteRegistryStore(path);
    await expect(s2.version('mini', 1)).rejects.toThrow('says version 1 of mini is runnable, but keeps problems');
    expect(await s2.draft('nope')).toBeUndefined();
    s2.close();
  });

  it('events that skip or repeat are named, never passed on (REG39)', async () => {
    const path = await seeded();
    const db = raw(path);
    const body = db.prepare('SELECT body FROM events WHERE seq = 1').get() as { body: string } | undefined;
    expect(body).toBeDefined();
    db.prepare('INSERT INTO events (seq, id, body) VALUES (3, ?, ?)').run('e-gap', body?.body);
    db.close();
    const s = new SqliteRegistryStore(path);
    await expect(s.events(0, 10)).rejects.toThrow('seq 2 was expected, the database holds 3');
    s.close();
  });

  it('a kept answer that is not JSON is named (REG40)', async () => {
    const path = await seeded();
    const db = raw(path);
    db.prepare(`UPDATE requests SET answer = 'nope'`).run();
    const key = (db.prepare('SELECT key FROM requests').get() as { key: string } | undefined)?.key ?? '';
    db.close();
    const s = new SqliteRegistryStore(path);
    await expect(s.recall(key, '1970-01-01T00:00:00.000Z')).rejects.toThrow('holds a kept answer that is not JSON');
    s.close();
  });

  it('a change for a project that is not there, or a new one with no draft, is a RegistryStoreError (REG41)', async () => {
    const s = new SqliteRegistryStore(':memory:');
    const project = { project: 'ghost', name: 'G', revision: 2, latest: 1, latestHash: 'h', basedOn: 1, branch: 'main', draftHash: 'h', savedAt: 'a', createdAt: 'a', updatedAt: 'a', deletedAt: null };
    const event = { id: 'e', v: 1 as const, at: '2026-12-02T09:00:00.000Z', stream: 'registry' as const, type: 'ProjectRenamed' as const, body: { project: 'ghost', revision: 2, name: 'G' } };
    await expect(s.write({ key: 'k1', requestHash: 'h', answer: {}, at: event.at, since: '1970-01-01T00:00:00.000Z', expected: 1, project, versions: [], event })).rejects.toThrow('ghost is not in the database');
    await expect(s.write({ key: 'k2', requestHash: 'h', answer: {}, at: event.at, since: '1970-01-01T00:00:00.000Z', expected: 'new', project, versions: [], event })).rejects.toThrow('must come with its draft');
    s.close();
  });

  it('a closed store is not ready, and says why (REG42)', async () => {
    const s = new SqliteRegistryStore(':memory:');
    expect(await s.check()).toEqual({ name: 'database', ok: true });
    s.close();
    const c = await s.check();
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.reason).toContain('The Registry database :memory: does not answer');
  });
});
