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

  describe('enrolment rows (R4: proven when written and when read back)', () => {
    const hash = 'a'.repeat(64);
    const id = 'b'.repeat(64);

    it('keeps a code by its hash, marks it used once, and reads it back', () => {
      const s = openStore(tmp());
      s.addCode({ hash, name: 'build-01', expiresAt: 1000, used: false });
      expect(s.code(hash)).toEqual({ hash, name: 'build-01', expiresAt: 1000, used: false });
      expect(s.code('c'.repeat(64))).toBeUndefined();
      expect(s.useCode(hash)).toBe(true);
      expect(s.useCode(hash)).toBe(false);
      expect(s.useCode('c'.repeat(64))).toBe(false);
      expect(s.code(hash)?.used).toBe(true);
      s.close();
    });

    it('refuses to write a row its reader would refuse', () => {
      const s = openStore(tmp());
      expect(() => { s.addCode({ hash: 'not-a-hash', name: 'x', expiresAt: 1, used: false }); }).toThrow(StoreFault);
      expect(() => s.enrol({ id, name: '', publicKey: 'k', enrolledAt: '2026-12-06T12:00:00.000Z' })).toThrow(/cannot read/);
      s.close();
    });

    it('enrols a machine, and the same id again keeps its first enrolment and takes the new name', () => {
      const s = openStore(tmp());
      expect(s.enrol({ id, name: 'one', publicKey: 'k1', enrolledAt: '2026-12-06T12:00:00.000Z' })).toEqual({ id, name: 'one', publicKey: 'k1', enrolledAt: '2026-12-06T12:00:00.000Z' });
      expect(s.enrol({ id, name: 'two', publicKey: 'k1', enrolledAt: '2026-12-07T12:00:00.000Z' })).toEqual({ id, name: 'two', publicKey: 'k1', enrolledAt: '2026-12-06T12:00:00.000Z' });
      expect(s.machine(id)?.name).toBe('two');
      expect(s.machine('c'.repeat(64))).toBeUndefined();
      s.close();
    });

    it('writes all of a transaction or none of it', () => {
      const s = openStore(tmp());
      s.addCode({ hash, name: 'x', expiresAt: 1, used: false });
      expect(() => s.transaction(() => { s.useCode(hash); throw new Error('midway'); })).toThrow('midway');
      expect(s.code(hash)?.used).toBe(false);
      s.close();
    });

    it('names a row it holds but cannot read, never serving it', () => {
      const dir = tmp();
      openStore(dir).close();
      const db = new Database(join(dir, 'fleet.db'));
      db.prepare("INSERT INTO machines (id, name, public_key, enrolled_at) VALUES (?, 'm', 'k', 'yesterday')").run(id);
      db.prepare("INSERT INTO enrol_codes (hash, name, expires_at, used) VALUES (?, 'x', 1, 7)").run(hash);
      db.close();
      const s = openStore(dir);
      expect(() => s.machine(id)).toThrow('The Fleet database holds a machine it cannot read');
      expect(() => s.code(hash)).toThrow('The Fleet database holds an enrolment code it cannot read');
      s.close();
    });
  });

  describe('link and settings rows (migration 3, R4)', () => {
    const id = 'b'.repeat(64);
    const enrolled = { id, name: 'build-01', publicKey: 'k1', enrolledAt: '2026-12-06T12:00:00.000Z' };
    const hello = { slots: 3, harnesses: [{ id: 'claude', installed: true, signedIn: 'signed-in' as const }] };

    it('migrates a version 2 database to the current version and keeps its machines', () => {
      const dir = tmp();
      openStore(dir).close();
      const db = new Database(join(dir, 'fleet.db'));
      db.exec("DROP TABLE machine_link; DROP TABLE machine_settings; UPDATE meta SET v = '2' WHERE k = 'schema';");
      db.prepare('INSERT INTO machines (id, name, public_key, enrolled_at) VALUES (?, ?, ?, ?)').run(id, 'old', 'k', '2026-12-01T00:00:00.000Z');
      db.close();
      const s = openStore(dir);
      expect(SCHEMA_VERSION).toBe(3);
      expect(s.version()).toBe(3);
      expect(s.machines()).toEqual([{ machine: { id, name: 'old', publicKey: 'k', enrolledAt: '2026-12-01T00:00:00.000Z' }, link: undefined, settings: { id, graceSeconds: 120 } }]);
      s.close();
    });

    it('keeps what the link said and what the admin set, and reads them back', () => {
      const s = openStore(tmp());
      s.enrol(enrolled);
      expect(s.heartbeat(id, { type: 'heartbeat', slotsUsed: 1 }, 5)).toBe(false);
      s.linked(id, hello, 1000);
      expect(s.machineView(id)?.link).toEqual({ id, slotsOffered: 3, harnesses: hello.harnesses, lastSeen: 1000, slotsUsed: 0 });
      expect(s.heartbeat(id, { type: 'heartbeat', slotsUsed: 2, cpuFree: 0.25, memoryFreeMb: 512, diskFreeMb: 4096 }, 2000)).toBe(true);
      expect(s.machineView(id)?.link).toEqual({ id, slotsOffered: 3, harnesses: hello.harnesses, lastSeen: 2000, slotsUsed: 2, cpuFree: 0.25, memoryFreeMb: 512, diskFreeMb: 4096 });
      // a new link starts again with no slot in use and no stats
      s.linked(id, { slots: 2, harnesses: [] }, 3000);
      expect(s.machineView(id)?.link).toEqual({ id, slotsOffered: 2, harnesses: [], lastSeen: 3000, slotsUsed: 0 });
      expect(s.setSettings(id, { slotsCap: 1 })).toEqual({ id, slotsCap: 1, graceSeconds: 120 });
      expect(s.setSettings(id, { graceSeconds: 0 })).toEqual({ id, slotsCap: 1, graceSeconds: 0 });
      expect(s.machineView(id)?.settings).toEqual({ id, slotsCap: 1, graceSeconds: 0 });
      expect(s.machineView('c'.repeat(64))).toBeUndefined();
      s.close();
    });

    it('lists machines oldest enrolment first', () => {
      const s = openStore(tmp());
      s.enrol({ ...enrolled, id: 'c'.repeat(64), enrolledAt: '2026-12-07T12:00:00.000Z' });
      s.enrol(enrolled);
      expect(s.machines().map((v) => v.machine.id)).toEqual([id, 'c'.repeat(64)]);
      s.close();
    });

    it('refuses to write a row its reader would refuse, and settings for a machine not enrolled', () => {
      const s = openStore(tmp());
      s.enrol(enrolled);
      expect(() => { s.linked(id, { slots: 0, harnesses: [] }, 1); }).toThrow(StoreFault);
      s.linked(id, hello, 1);
      expect(() => s.heartbeat(id, { type: 'heartbeat', slotsUsed: -1 }, 2)).toThrow(/cannot read/);
      expect(() => s.setSettings(id, { graceSeconds: 3601 })).toThrow(StoreFault);
      expect(() => s.setSettings(id, { slotsCap: 0 })).toThrow(StoreFault);
      expect(() => s.setSettings('c'.repeat(64), { slotsCap: 1 })).toThrow('The machine cccc');
      s.close();
    });

    it('names a link or settings row it cannot read, never serving it', () => {
      for (const sql of ["UPDATE machine_link SET harnesses = 'not json'", "UPDATE machine_link SET harnesses = '[{\"id\":\"Bad\"}]'", 'UPDATE machine_link SET slots_used = -3', "INSERT INTO machine_settings (id, grace_seconds) VALUES ('" + id + "', 9999)"]) {
        const dir = tmp();
        const s = openStore(dir);
        s.enrol(enrolled);
        s.linked(id, hello, 1);
        s.close();
        const db = new Database(join(dir, 'fleet.db'));
        db.exec(sql);
        db.close();
        const again = openStore(dir);
        expect(() => again.machines(), sql).toThrow(StoreFault);
        again.close();
      }
    });
  });
});
