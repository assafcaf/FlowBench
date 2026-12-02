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
    expect(() => new GatewayStore(path)).toThrow('has schema 9; this Gateway reads schema 1');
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
});
