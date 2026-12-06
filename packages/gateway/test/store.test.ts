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
    expect(() => new GatewayStore(path)).toThrow('has schema 9; this Gateway reads schema 4');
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

  it('reads a schema 1 database as schema 4, keeping its runs, and keeps a deleted run out of the list (ES26)', () => {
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
    // opened again: already schema 4, nothing more to do
    const again = new GatewayStore(path);
    expect(again.run('old')?.deletedAt).toBe(7);
    again.close();
  });

  it('reads a schema 2 database as schema 4; a refused start keeps its key but names no run (QA P6-4)', () => {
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

  it('reads a schema 3 database as schema 4: each record from before is unproven once; the engine\'s answer proves it or marks it refused (QA P6-4)', () => {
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
    // the engine has a log of 'ran', none of 'old-refused'
    expect([...s.settle(['ran', 'old-refused'], new Set(['ran']), 8)]).toEqual(['old-refused']);
    expect(s.run('ran')).not.toHaveProperty('unproven');
    expect(s.run('old-refused')).toBeUndefined();
    expect(s.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['new', 'ran']);
    // settled once: asking again changes nothing, even for a run the engine no longer has
    expect([...s.settle(['ran'], new Set(), 9)]).toEqual([]);
    expect(s.run('ran')).toMatchObject({ run: 'ran' });
    // its key started again, and the engine took it: the run shows again
    s.unrefuse('assaf:k1', 'old-refused');
    expect(s.run('old-refused')).toMatchObject({ run: 'old-refused' });
    s.close();
    const again = new GatewayStore(path);
    expect(again.runsOf('assaf', undefined, 10).map((r) => r.run)).toEqual(['new', 'old-refused', 'ran']);
    again.close();
  });
});
