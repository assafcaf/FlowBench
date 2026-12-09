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
import { GRACE_SECONDS, HarnessId, SignInState, type NodeHandshake, type NodeHeartbeat, type Probe } from '@flowbench/contracts';
import Database from 'better-sqlite3';
import { z } from 'zod';

/** Each entry brings the schema from its index to the next version. Only ever appended to. */
const MIGRATIONS: readonly string[] = [
  // 1: the skeleton: the store opens and says which version it holds
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);',
  // 2: enrolment (FLOW-5, ADR-0065): codes kept only as their hash, and each machine's identity.
  // A machine's link and its settings are migration 3's.
  `CREATE TABLE enrol_codes (hash TEXT PRIMARY KEY, name TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE machines (id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL, enrolled_at TEXT NOT NULL);`,
  // 3: the node link (FLOW-6, ADR-0066): what the link last said (written only by the link), and
  // what the admin set (written only by the settings route). Status is derived on read, never kept.
  `CREATE TABLE machine_link (id TEXT PRIMARY KEY REFERENCES machines (id), slots_offered INTEGER NOT NULL, harnesses TEXT NOT NULL, last_seen INTEGER NOT NULL,
     slots_used INTEGER NOT NULL DEFAULT 0, cpu_free REAL, memory_free_mb REAL, disk_free_mb REAL);
   CREATE TABLE machine_settings (id TEXT PRIMARY KEY REFERENCES machines (id), slots_cap INTEGER, grace_seconds INTEGER NOT NULL DEFAULT ${String(GRACE_SECONDS.default)});`,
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
/** An enrolled machine: its id is the hash of its public key (ADR-0065). */
export const MachineRow = z.strictObject({ id: hex64, name: z.string().min(1).max(100), publicKey: z.string().min(1).max(2000), enrolledAt: z.iso.datetime() });
export type MachineRow = z.infer<typeof MachineRow>;

const count = z.number().int().nonnegative();
const free = z.number().nonnegative().optional();
/** What a machine's link last said: its hello's slots and harnesses, and its last heartbeat (times in ms). */
export const LinkRow = z.strictObject({
  id: hex64,
  slotsOffered: z.number().int().positive(),
  harnesses: z.array(z.strictObject({ id: HarnessId, installed: z.boolean(), signedIn: SignInState })),
  lastSeen: count,
  slotsUsed: count,
  cpuFree: free,
  memoryFreeMb: free,
  diskFreeMb: free,
});
export type LinkRow = z.infer<typeof LinkRow>;
/** What the admin set for a machine; a machine with no row has the defaults. */
export const SettingsRow = z.strictObject({ id: hex64, slotsCap: z.number().int().positive().optional(), graceSeconds: z.number().int().min(GRACE_SECONDS.min).max(GRACE_SECONDS.max) });
export type SettingsRow = z.infer<typeof SettingsRow>;
/** A machine with what its link last said (none before it first linked) and its settings. */
export interface MachineView {
  machine: MachineRow;
  link: LinkRow | undefined;
  settings: SettingsRow;
}

const CodeColumns = z.object({ hash: z.string(), name: z.string(), expires_at: z.number(), used: z.union([z.literal(0), z.literal(1)]) });
const MachineColumns = z.object({ id: z.string(), name: z.string(), public_key: z.string(), enrolled_at: z.string() });
const number = z.number().nullable();
const LinkColumns = z.object({ l_slots_offered: z.number(), l_harnesses: z.string(), l_last_seen: z.number(), l_slots_used: z.number(), l_cpu_free: number, l_memory_free_mb: number, l_disk_free_mb: number });
const SettingsColumns = z.object({ s_slots_cap: number, s_grace_seconds: number });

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
  /** A link welcomed: keeps its hello's slots and harnesses, seen at `at`, with no slot in use yet. */
  linked(id: string, hello: Pick<NodeHandshake, 'slots' | 'harnesses'>, at: number): void;
  /** A heartbeat on a linked link, at `at`; false when the machine never linked. */
  heartbeat(id: string, hb: NodeHeartbeat, at: number): boolean;
  /** Every enrolled machine, oldest enrolment first, with its link and settings. */
  machines(): MachineView[];
  /** One machine with its link and settings, or undefined. */
  machineView(id: string): MachineView | undefined;
  /** Sets what is given of a machine's settings, keeping the rest; the settings after. */
  setSettings(id: string, s: { slotsCap?: number; graceSeconds?: number }): SettingsRow;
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
    linked(id, hello, at) {
      const r = proven(LinkRow, { id, slotsOffered: hello.slots, harnesses: hello.harnesses, lastSeen: at, slotsUsed: 0 }, 'a machine link');
      db.prepare(`INSERT INTO machine_link (id, slots_offered, harnesses, last_seen, slots_used, cpu_free, memory_free_mb, disk_free_mb) VALUES (?, ?, ?, ?, 0, NULL, NULL, NULL)
        ON CONFLICT (id) DO UPDATE SET slots_offered = excluded.slots_offered, harnesses = excluded.harnesses, last_seen = excluded.last_seen, slots_used = 0, cpu_free = NULL, memory_free_mb = NULL, disk_free_mb = NULL`)
        .run(r.id, r.slotsOffered, JSON.stringify(r.harnesses), r.lastSeen);
    },
    heartbeat(id, hb, at) {
      const r = proven(LinkRow.pick({ id: true, lastSeen: true, slotsUsed: true, cpuFree: true, memoryFreeMb: true, diskFreeMb: true }), { id, lastSeen: at, slotsUsed: hb.slotsUsed, cpuFree: hb.cpuFree, memoryFreeMb: hb.memoryFreeMb, diskFreeMb: hb.diskFreeMb }, 'a heartbeat');
      return db.prepare('UPDATE machine_link SET last_seen = ?, slots_used = ?, cpu_free = ?, memory_free_mb = ?, disk_free_mb = ? WHERE id = ?')
        .run(r.lastSeen, r.slotsUsed, r.cpuFree ?? null, r.memoryFreeMb ?? null, r.diskFreeMb ?? null, r.id).changes === 1;
    },
    machines: () => db.prepare(`${VIEW} ORDER BY m.enrolled_at, m.id`).all().map(readView),
    machineView(id) {
      const row: unknown = db.prepare(`${VIEW} WHERE m.id = ?`).get(id);
      return row === undefined ? undefined : readView(row);
    },
    setSettings(id, given) {
      return db.transaction((): SettingsRow => {
        const was = readView(db.prepare(`${VIEW} WHERE m.id = ?`).get(id) ?? fault(`The machine ${id} is not enrolled.`)).settings;
        const r = proven(SettingsRow, { ...was, ...given }, 'machine settings');
        db.prepare('INSERT INTO machine_settings (id, slots_cap, grace_seconds) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET slots_cap = excluded.slots_cap, grace_seconds = excluded.grace_seconds')
          .run(r.id, r.slotsCap ?? null, r.graceSeconds);
        return r;
      })();
    },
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

const VIEW = `SELECT m.id, m.name, m.public_key, m.enrolled_at,
  l.slots_offered AS l_slots_offered, l.harnesses AS l_harnesses, l.last_seen AS l_last_seen, l.slots_used AS l_slots_used, l.cpu_free AS l_cpu_free, l.memory_free_mb AS l_memory_free_mb, l.disk_free_mb AS l_disk_free_mb,
  s.slots_cap AS s_slots_cap, s.grace_seconds AS s_grace_seconds
  FROM machines m LEFT JOIN machine_link l ON l.id = m.id LEFT JOIN machine_settings s ON s.id = m.id`;

const fault = (message: string): never => {
  throw new StoreFault(message);
};
const optional = (n: number | null): number | undefined => n ?? undefined;

function parsed(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fault(`The Fleet database holds ${what} it cannot read (not JSON).`);
  }
}

/** A machine with its link and settings, from one row of `VIEW`. */
function readView(row: unknown): MachineView {
  const m = proven(MachineColumns, row, 'a machine');
  const machine = proven(MachineRow, { id: m.id, name: m.name, publicKey: m.public_key, enrolledAt: m.enrolled_at }, 'a machine');
  const s = proven(SettingsColumns, row, 'machine settings');
  const cap = optional(s.s_slots_cap);
  const settings = proven(SettingsRow, { id: m.id, ...(cap !== undefined ? { slotsCap: cap } : {}), graceSeconds: s.s_grace_seconds ?? GRACE_SECONDS.default }, 'machine settings');
  if ((row as { l_last_seen?: unknown }).l_last_seen === null) return { machine, link: undefined, settings };
  const l = proven(LinkColumns, row, 'a machine link');
  const stats = { cpuFree: optional(l.l_cpu_free), memoryFreeMb: optional(l.l_memory_free_mb), diskFreeMb: optional(l.l_disk_free_mb) };
  const link = proven(LinkRow, { id: m.id, slotsOffered: l.l_slots_offered, harnesses: parsed(l.l_harnesses, 'a machine link'), lastSeen: l.l_last_seen, slotsUsed: l.l_slots_used, ...Object.fromEntries(Object.entries(stats).filter(([, v]) => v !== undefined)) }, 'a machine link');
  return { machine, link, settings };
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
