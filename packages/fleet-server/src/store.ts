/**
 * Fleet's own database (`fleet.db`, in its data folder only): nothing else reads it. Its schema is
 * an ordered list of migrations; the version stamped in `meta` is how many have run. Later slices
 * append their tables (machines, enrolment codes, slots, queue, subscriptions, usage) to the list.
 *
 * FL4: a database stamped with a newer version than this code knows is refused, naming the
 * version, so an older Fleet never writes over tables it does not understand.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Probe } from '@flowbench/contracts';
import Database from 'better-sqlite3';
import { z } from 'zod';

/** Each entry brings the schema from its index to the next version. Only ever appended to. */
const MIGRATIONS: readonly string[] = [
  // 1: the skeleton: the store opens and says which version it holds
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);',
  // 2: enrolment (FLOW-5, ADR-0058): codes kept only as their hash, and each machine's identity.
  // FLOW-6 adds a machine's liveness and slots in a later migration.
  `CREATE TABLE enrol_codes (hash TEXT PRIMARY KEY, name TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE machines (id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL, enrolled_at TEXT NOT NULL);`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export class StoreFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreFault';
  }
}

const VersionRow = z.object({ v: z.string().regex(/^\d+$/) });

const hex64 = z.string().regex(/^[0-9a-f]{64}$/u);
/** An enrolment code as stored: its hash, never the code (R4: proven when written and when read). */
export const CodeRow = z.strictObject({ hash: hex64, name: z.string().min(1).max(100), expiresAt: z.number().int().nonnegative(), used: z.boolean() });
export type CodeRow = z.infer<typeof CodeRow>;
/** An enrolled machine: its id is the hash of its public key (ADR-0058). */
export const MachineRow = z.strictObject({ id: hex64, name: z.string().min(1).max(100), publicKey: z.string().min(1).max(2000), enrolledAt: z.iso.datetime() });
export type MachineRow = z.infer<typeof MachineRow>;

const CodeColumns = z.object({ hash: z.string(), name: z.string(), expires_at: z.number(), used: z.union([z.literal(0), z.literal(1)]) });
const MachineColumns = z.object({ id: z.string(), name: z.string(), public_key: z.string(), enrolled_at: z.string() });

/** A row the store holds that its reader refuses: never served, always named. */
function proven<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new StoreFault(`The Fleet database holds ${what} it cannot read (${r.error.issues[0]?.message ?? 'unknown'}).`);
  return r.data;
}

export interface FleetStore {
  /** The schema version this database is at. */
  version(): number;
  /** The `/readyz` check `store`: the database answers. */
  probe(): Probe;
  /** Runs `fn` in one transaction: all of it is written, or none. */
  transaction<T>(fn: () => T): T;
  /** Keeps a new enrolment code (its hash). */
  addCode(row: CodeRow): void;
  /** The code whose hash is `hash`, or undefined. */
  code(hash: string): CodeRow | undefined;
  /** Marks the code used; false when it was already used or is not there (the single-use guard). */
  useCode(hash: string): boolean;
  /** Enrols a machine; the same key enrolled again keeps its id and first enrolment, and takes the new name. */
  enrol(row: MachineRow): MachineRow;
  /** The machine with this id, or undefined. */
  machine(id: string): MachineRow | undefined;
  close(): void;
}

/** Opens (and creates or brings up to date) `fleet.db` in `dataDir`. */
export function openStore(dataDir: string): FleetStore {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, 'fleet.db');
  const db = new Database(path);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  let open = true;
  return {
    version: () => readVersion(db),
    probe() {
      // a database that is open answers `SELECT 1`; one that cannot throws, and /readyz reports it
      if (!open) return { name: 'store', ok: false, reason: 'The Fleet database is closed.' };
      db.prepare('SELECT 1').get();
      return { name: 'store', ok: true };
    },
    transaction: (fn) => db.transaction(fn)(),
    addCode(row) {
      const r = proven(CodeRow, row, 'an enrolment code');
      db.prepare('INSERT INTO enrol_codes (hash, name, expires_at, used) VALUES (?, ?, ?, ?)').run(r.hash, r.name, r.expiresAt, r.used ? 1 : 0);
    },
    code(hash) {
      const row: unknown = db.prepare('SELECT hash, name, expires_at, used FROM enrol_codes WHERE hash = ?').get(hash);
      if (row === undefined) return undefined;
      const c = proven(CodeColumns, row, 'an enrolment code');
      return proven(CodeRow, { hash: c.hash, name: c.name, expiresAt: c.expires_at, used: c.used === 1 }, 'an enrolment code');
    },
    useCode: (hash) => db.prepare('UPDATE enrol_codes SET used = 1 WHERE hash = ? AND used = 0').run(hash).changes === 1,
    enrol(row) {
      const r = proven(MachineRow, row, 'a machine');
      db.prepare('INSERT INTO machines (id, name, public_key, enrolled_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name').run(r.id, r.name, r.publicKey, r.enrolledAt);
      const back = readMachine(db, r.id);
      if (back === undefined) throw new StoreFault(`The machine ${r.id} was enrolled but cannot be read back.`);
      return back;
    },
    machine: (id) => readMachine(db, id),
    close() {
      if (!open) return;
      open = false;
      db.close();
    },
  };
}

function readMachine(db: Database.Database, id: string): MachineRow | undefined {
  const row: unknown = db.prepare('SELECT id, name, public_key, enrolled_at FROM machines WHERE id = ?').get(id);
  if (row === undefined) return undefined;
  const m = proven(MachineColumns, row, 'a machine');
  return proven(MachineRow, { id: m.id, name: m.name, publicKey: m.public_key, enrolledAt: m.enrolled_at }, 'a machine');
}

function readVersion(db: Database.Database): number {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
  if (exists === undefined) return 0;
  const row: unknown = db.prepare("SELECT v FROM meta WHERE k = 'schema'").get();
  if (row === undefined) return 0;
  const r = VersionRow.safeParse(row);
  if (!r.success) throw new StoreFault('The Fleet database holds a schema version it cannot read. Move fleet.db aside and start Fleet again.');
  return Number(r.data.v);
}

function migrate(db: Database.Database): void {
  db.transaction(() => {
    const at = readVersion(db);
    if (at > SCHEMA_VERSION) throw new StoreFault(`The Fleet database is at schema version ${String(at)}, newer than this Fleet knows (${String(SCHEMA_VERSION)}). Run the FlowBench version that wrote it, or a later one.`);
    for (let v = at; v < SCHEMA_VERSION; v += 1) db.exec(MIGRATIONS[v] ?? '');
    db.prepare("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(String(SCHEMA_VERSION));
  })();
}
