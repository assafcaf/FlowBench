/**
 * The engine's own database on one machine: SQLite through Node's built-in `node:sqlite` (Node
 * 22.13 and later, the package's `engines`). One file belongs to the engine alone. A server uses
 * the same `LogStore` contract over Postgres; nothing else in the engine changes.
 *
 * Table `events(run, seq, type, at, body)`: one row per event, `(run, seq)` unique. An append is
 * one transaction that writes only the next seq numbers of its run, so two engines that both think
 * they own a run can never write the same place twice or leave a gap: the second append fails,
 * and that engine lets go of the run.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { EngineEvent } from '@flowbench/contracts';
import type { LogStore } from '@flowbench/engine';

/** The schema this code writes; a database of another version is refused, never guessed at. */
export const SCHEMA_VERSION = '1';

/** A store refused an append: the reason, said plainly. */
export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreError';
  }
}

export class SqliteLogStore implements LogStore {
  private readonly db: DatabaseSync;
  private readonly insert: StatementSync;
  private readonly select: StatementSync;
  private readonly last: StatementSync;

  /** `path`: the engine's database file, or `:memory:` (tests). */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '${SCHEMA_VERSION}');
      CREATE TABLE IF NOT EXISTS events (
        run  TEXT    NOT NULL,
        seq  INTEGER NOT NULL CHECK (seq > 0),
        type TEXT    NOT NULL,
        at   TEXT    NOT NULL,
        body TEXT    NOT NULL,
        PRIMARY KEY (run, seq)
      ) WITHOUT ROWID;
    `);
    const v = this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get();
    if (v?.['v'] !== SCHEMA_VERSION) {
      this.db.close();
      throw new StoreError(`The engine database ${path} has schema ${String(v?.['v'])}; this engine reads schema ${SCHEMA_VERSION}.`);
    }
    this.insert = this.db.prepare('INSERT INTO events (run, seq, type, at, body) VALUES (?, ?, ?, ?, ?)');
    this.select = this.db.prepare('SELECT body FROM events WHERE run = ? ORDER BY seq');
    this.last = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE run = ?');
  }

  /** The run's lines as stored. Each is parsed JSON, not yet proven: the engine proves it. */
  load(runId: string): Promise<readonly unknown[]> {
    try {
      return Promise.resolve(this.select.all(runId).map((row) => JSON.parse(String(row['body'])) as unknown));
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new StoreError(String(e)));
    }
  }

  append(runId: string, events: readonly EngineEvent[]): Promise<void> {
    if (!events.length) return Promise.resolve();
    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const last = Number(this.last.get(runId)?.['seq']);
        for (const [i, e] of events.entries())
          if (e.seq !== last + i + 1) throw new StoreError(`Run ${runId}: the next line is seq ${String(last + i + 1)}, not ${String(e.seq)}. Another engine may be writing this run.`);
        for (const e of events) this.insert.run(runId, e.seq, e.type, e.at, JSON.stringify(e));
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new StoreError(String(e)));
    }
  }

  /** The runs it holds, by id. */
  runs(): string[] {
    return this.db
      .prepare('SELECT DISTINCT run FROM events ORDER BY run')
      .all()
      .map((r) => String(r['run']));
  }

  close(): void {
    this.db.close();
  }
}
