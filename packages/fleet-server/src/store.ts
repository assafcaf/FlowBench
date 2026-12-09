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
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export class StoreFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreFault';
  }
}

const VersionRow = z.object({ v: z.string().regex(/^\d+$/) });

export interface FleetStore {
  /** The schema version this database is at. */
  version(): number;
  /** The `/readyz` check `store`: the database answers. */
  probe(): Probe;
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
    close() {
      if (!open) return;
      open = false;
      db.close();
    },
  };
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
