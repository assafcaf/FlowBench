import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { GatewayStore, keep } from '../src/index.js';
import { tmp } from './support.js';

describe('the Gateway\'s database', () => {
  it('keeps tokens and sessions only as digests, and its runs across a restart', () => {
    const path = join(tmp(), 'g', 'gateway.db');
    const a = new GatewayStore(path);
    a.issue('assaf', 'tok', 1);
    a.openSession('sess', 'assaf', 100);
    a.claim('assaf:k', { run: 'run-1', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 5 });
    a.close();
    const raw = new Database(path, { readonly: true });
    const dump = JSON.stringify([raw.prepare('SELECT * FROM tokens').all(), raw.prepare('SELECT * FROM sessions').all()]);
    raw.close();
    expect(dump).not.toContain('"tok"');
    expect(dump).toContain(keep('tok'));
    const b = new GatewayStore(path);
    expect(b.tokenOwner('tok')).toBe('assaf');
    expect(b.session('sess', 99)).toEqual({ person: 'assaf', expiresAt: 100 });
    expect(b.session('sess', 100)).toBeUndefined();
    expect(b.run('run-1')).toEqual({ run: 'run-1', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 5 });
    expect(b.run('run-2')).toBeUndefined();
    // a key names one run, whatever a second claim brings
    expect(b.claim('assaf:k', { run: 'run-2', person: 'assaf', fingerprint: 'g', project: 'p1', version: 2, createdAt: 6 }).run).toBe('run-1');
    expect(b.revoke('nobody', 1)).toBe(0);
    b.close();
  });

  it('refuses a database of another schema, and one it cannot read', () => {
    const dir = tmp();
    const path = join(dir, 'gateway.db');
    new GatewayStore(path).close();
    const raw = new Database(path);
    raw.prepare("UPDATE meta SET v = '9' WHERE k = 'schema'").run();
    raw.close();
    expect(() => new GatewayStore(path)).toThrow('has schema 9; this Gateway reads schema 5');
    const mem = new GatewayStore(':memory:');
    mem.close();
    const bad = join(dir, 'bad.db');
    new GatewayStore(bad).close();
    const r = new Database(bad);
    r.prepare("INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES ('x', 'p', 'k', 'f', 'p1', 1, 'not a time')").run();
    r.close();
    const s = new GatewayStore(bad);
    expect(() => s.run('x')).toThrow('holds a run it cannot read');
    s.close();
  });

  it('reads a schema 4 database as schema 5: its grants still act for their person, as draft grants; a run talk is kept once (GW21)', () => {
    const path = join(tmp(), 'gateway.db');
    const raw = new Database(path);
    raw.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '4');
      CREATE TABLE grants (digest TEXT PRIMARY KEY, person TEXT NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID;
    `);
    raw.close();
    const s = new GatewayStore(path);
    s.issueGrant('g-old', 'assaf', 100);
    expect(s.grantee('g-old', 1)).toEqual({ person: 'assaf' });
    s.recordTalk('c1', 'assaf', 'run-1', 5);
    s.recordTalk('c1', 'assaf', 'run-2', 6);
    expect(s.talkRun('c1', 'assaf')).toBe('run-1');
    expect(s.talkRun('c1', 'dana')).toBeUndefined();
    s.issueGrant('g-run', 'assaf', 100, 'run-1');
    expect(s.grantee('g-run', 1)).toEqual({ person: 'assaf', run: 'run-1' });
    s.close();
    const again = new GatewayStore(path);
    expect(again.talkRun('c1', 'assaf')).toBe('run-1');
    again.close();
  });

  it('reads a schema 1 database as schema 5, keeping its runs, and keeps a deleted run out of the list (ES26)', () => {
    const path = join(tmp(), 'gateway.db');
    const raw = new Database(path);
    raw.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '1');
      CREATE TABLE runs (n INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL UNIQUE, person TEXT NOT NULL, key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, project TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES ('old', 'assaf', 'assaf:k0', 'f', 'p1', 1, 1);
    `);
    raw.close();
    const s = new GatewayStore(path);
    s.claim('assaf:k1', { run: 'new', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 2 });
    expect(s.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['new', 'old']);
    s.markDeleted('old', 7);
    s.markDeleted('old', 8);
    expect(s.run('old')).toMatchObject({ run: 'old', deletedAt: 7 });
    expect(s.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['new']);
    s.close();
    // opened again: already schema 5, nothing more to do
    const again = new GatewayStore(path);
    expect(again.run('old')?.deletedAt).toBe(7);
    again.close();
  });

  it('reads a schema 2 database as schema 5; a refused start keeps its key but names no run (QA P6-4)', () => {
    const path = join(tmp(), 'gateway.db');
    const raw = new Database(path);
    raw.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '2');
      CREATE TABLE runs (n INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL UNIQUE, person TEXT NOT NULL, key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, project TEXT, version INTEGER, created_at INTEGER NOT NULL, deleted_at INTEGER);
      INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES ('old', 'assaf', 'assaf:k0', 'f', 'p1', 1, 1);
    `);
    raw.close();
    const s = new GatewayStore(path);
    expect(s.run('old')).toMatchObject({ run: 'old' });
    s.claim('assaf:k1', { run: 'refused', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 2 });
    s.refuse('assaf:k1', 'refused', 3);
    // the key answers the same record, but no list or lookup shows a run
    expect(s.claim('assaf:k1', { run: 'other', person: 'assaf', fingerprint: 'f', createdAt: 4 }).run).toBe('refused');
    expect(s.run('refused')).toBeUndefined();
    expect(s.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['old']);
    s.close();
  });

  it('reads a schema 3 database as schema 5: each record from before is unproven once; the engine\'s answer proves it or marks it refused (QA P6-4)', () => {
    const path = join(tmp(), 'gateway.db');
    const raw = new Database(path);
    raw.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO meta (k, v) VALUES ('schema', '3');
      CREATE TABLE runs (n INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL UNIQUE, person TEXT NOT NULL, key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, project TEXT, version INTEGER, created_at INTEGER NOT NULL, deleted_at INTEGER, refused_at INTEGER);
      INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES ('ran', 'assaf', 'assaf:k0', 'f', 'p1', 1, 1);
      INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES ('old-refused', 'assaf', 'assaf:k1', 'f', 'p1', 1, 2);
      INSERT INTO runs (run, person, key, fingerprint, project, version, created_at, refused_at) VALUES ('refused', 'assaf', 'assaf:k2', 'f', 'p1', 1, 3, 4);
      INSERT INTO runs (run, person, key, fingerprint, project, version, created_at, deleted_at) VALUES ('deleted', 'assaf', 'assaf:k3', 'f', 'p1', 1, 5, 6);
    `);
    raw.close();
    const s = new GatewayStore(path);
    // only the live records from before are unproven; one made now never is
    expect(s.run('ran')).toMatchObject({ unproven: true });
    expect(s.run('old-refused')).toMatchObject({ unproven: true });
    expect(s.run('deleted')).not.toHaveProperty('unproven');
    s.claim('assaf:k4', { run: 'new', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 7 });
    expect(s.run('new')).not.toHaveProperty('unproven');
    // the engine has 'ran' in store s1, and definitely none of 'old-refused'
    s.proved('ran', 's1');
    expect(s.refuseUnproven('old-refused', 8)).toBe(true);
    expect(s.run('ran')).toEqual({ run: 'ran', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 1, store: 's1' });
    expect(s.run('old-refused')).toBeUndefined();
    expect(s.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['new', 'ran']);
    // settled once: neither changes again, whatever the engine says later
    expect(s.refuseUnproven('ran', 9)).toBe(false);
    s.proved('ran', 's2');
    expect(s.run('ran')).toMatchObject({ run: 'ran', store: 's1' });
    // its key started again, and the engine took it: the run shows again, in the store that took it
    s.started('assaf:k1', 'old-refused', 's2');
    expect(s.run('old-refused')).toMatchObject({ run: 'old-refused', store: 's2' });
    // an engine from before engine-api 1.17 names no store: the one known stays
    s.started('assaf:k1', 'old-refused', undefined);
    expect(s.run('old-refused')).toMatchObject({ store: 's2' });
    // a store made later has none of 'ran' or 'new': both are kept elsewhere, listed with their count, newest first
    s.elsewhere('ran', 's3');
    s.elsewhere('new', 's3');
    expect(s.run('ran')).toMatchObject({ elsewhere: 's3' });
    expect(s.elsewhereOf('assaf', undefined, 1)).toEqual({ runs: [expect.objectContaining({ run: 'new' })], count: 2 });
    expect(s.elsewhereOf('assaf', 'new', 10)).toEqual({ runs: [expect.objectContaining({ run: 'ran' })], count: 2 });
    // a cursor that is not one of them starts nowhere
    expect(s.elsewhereOf('assaf', 'old-refused', 10)).toEqual({ runs: [], count: 2 });
    expect(s.elsewhereOf('dana', undefined, 10)).toEqual({ runs: [], count: 0 });
    // the engine has 'ran' again, and the store answering for 'new' is its own: neither is elsewhere
    s.proved('ran', 's3');
    s.elsewhere('new', null);
    expect(s.run('ran')).toEqual({ run: 'ran', person: 'assaf', fingerprint: 'f', project: 'p1', version: 1, createdAt: 1, store: 's1' });
    expect(s.elsewhereOf('assaf', undefined, 10)).toEqual({ runs: [], count: 0 });
    s.close();
    const again = new GatewayStore(path);
    expect(again.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['new', 'old-refused', 'ran']);
    again.close();
  });
});
