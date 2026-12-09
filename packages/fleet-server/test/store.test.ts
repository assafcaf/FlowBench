import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, StoreFault, openStore } from '../src/store.js';
import { tmp } from './support.js';

describe("Fleet's store", () => {
  it('creates fleet.db in a fresh folder at the current schema version', () => {
    const dir = join(tmp(), 'data');
    const s = openStore(dir);
    expect(existsSync(join(dir, 'fleet.db'))).toBe(true);
    expect(s.version()).toBe(SCHEMA_VERSION);
    expect(s.probe()).toEqual({ name: 'store', ok: true });
    s.close();
  });

  it('keeps its data when reopened and does not migrate twice', () => {
    const dir = tmp();
    openStore(dir).close();
    const db = new Database(join(dir, 'fleet.db'));
    db.prepare("INSERT INTO meta (k, v) VALUES ('kept', 'yes')").run();
    db.close();
    const s = openStore(dir);
    expect(s.version()).toBe(SCHEMA_VERSION);
    s.close();
    const again = new Database(join(dir, 'fleet.db'));
    expect(again.prepare("SELECT v FROM meta WHERE k = 'kept'").get()).toEqual({ v: 'yes' });
    expect(again.prepare('SELECT count(*) AS n FROM meta').get()).toEqual({ n: 2 });
    again.close();
  });

  it('refuses a database stamped with a newer schema, naming the version (FL4)', () => {
    const dir = tmp();
    openStore(dir).close();
    const db = new Database(join(dir, 'fleet.db'));
    db.prepare("UPDATE meta SET v = ? WHERE k = 'schema'").run(String(SCHEMA_VERSION + 6));
    db.close();
    expect(() => openStore(dir)).toThrow(StoreFault);
    expect(() => openStore(dir)).toThrow(`schema version ${String(SCHEMA_VERSION + 6)}, newer than this Fleet knows (${String(SCHEMA_VERSION)})`);
  });

  it('refuses a schema version it cannot read', () => {
    const dir = tmp();
    openStore(dir).close();
    const db = new Database(join(dir, 'fleet.db'));
    db.prepare("UPDATE meta SET v = 'many' WHERE k = 'schema'").run();
    db.close();
    expect(() => openStore(dir)).toThrow('holds a schema version it cannot read');
  });

  it('stamps a meta table that has no version yet', () => {
    const dir = tmp();
    const db = new Database(join(dir, 'fleet.db'));
    db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);');
    db.close();
    const s = openStore(dir);
    expect(s.version()).toBe(SCHEMA_VERSION);
    s.close();
  });

  it('fails its readiness check once closed, and closes once', () => {
    const s = openStore(tmp());
    s.close();
    s.close();
    expect(s.probe()).toEqual({ name: 'store', ok: false, reason: 'The Fleet database is closed.' });
  });
});
