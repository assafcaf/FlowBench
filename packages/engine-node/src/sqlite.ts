/**
 * The engine's own database on one machine: SQLite (Node's built-in `node:sqlite`), one file for
 * the engine alone. A server uses the same `LogStore` contract over Postgres; nothing else in the
 * engine changes.
 *
 * Table `events(run, seq, type, at, body)`: one row per event, `(run, seq)` unique, so two
 * engines that both think they own a run cannot write the same place twice: the second append
 * fails and that engine lets go of the run.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import type { EngineEvent } from '@flowbench/contracts';
import type { LogStore } from '@flowbench/engine';

interface Stmt {
  run(...a: unknown[]): unknown;
  all(...a: unknown[]): unknown[];
  get(...a: unknown[]): unknown;
}
interface Db {
  exec(sql: string): void;
  prepare(sql: string): Stmt;
  close(): void;
}

/** Whether this Node has `node:sqlite` (22.13 and later). */
export function sqliteAvailable(): boolean {
  try {
    createRequire(import.meta.url)('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

export class SqliteLogStore implements LogStore {
  private db: Db;
  private insert: Stmt;
  private select: Stmt;

  /** `path`: the engine's database file (`:memory:` in tests). */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (p: string) => Db };
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS events (
        run  TEXT    NOT NULL,
        seq  INTEGER NOT NULL,
        type TEXT    NOT NULL,
        at   TEXT    NOT NULL,
        body TEXT    NOT NULL,
        PRIMARY KEY (run, seq)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '1');
    `);
    this.insert = this.db.prepare('INSERT INTO events (run, seq, type, at, body) VALUES (?, ?, ?, ?, ?)');
    this.select = this.db.prepare('SELECT body FROM events WHERE run = ? ORDER BY seq');
  }

  async load(runId: string): Promise<EngineEvent[]> {
    return (this.select.all(runId) as Array<{ body: string }>).map((r) => JSON.parse(r.body) as EngineEvent);
  }

  async append(runId: string, events: EngineEvent[]): Promise<void> {
    if (!events.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const e of events) this.insert.run(runId, e.seq, e.type, e.at, JSON.stringify(e));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** The runs it holds, by id. */
  runs(): string[] {
    return (this.db.prepare('SELECT DISTINCT run FROM events ORDER BY run').all() as Array<{ run: string }>).map((r) => r.run);
  }

  close(): void {
    this.db.close();
  }
}
