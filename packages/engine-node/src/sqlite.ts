/**
 * The engine's own database on one machine: SQLite through `better-sqlite3` (pinned exactly; the
 * choice and its alternatives are in the decision record). One file belongs to the engine alone. A
 * server uses the same `LogStore` contract over Postgres; nothing else in the engine changes.
 *
 * Table `events(run, seq, type, at, body)`: one row per event, `(run, seq)` unique. An append is
 * one transaction that writes only the next seq numbers of its run, so two engines that both think
 * they own a run can never write the same place twice or leave a gap: the second append fails,
 * and that engine lets go of the run (W14).
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { EngineEvent } from '@flowbench/contracts';
import type { LogStore } from '@flowbench/engine';
import { z } from 'zod';
import { settle } from './fail.js';

/** The schema this code writes; a database of another version is refused, never guessed at (W20). */
export const SCHEMA_VERSION = '1';

/** A store refused an append, or holds what it cannot read: the reason, said plainly. */
export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreError';
  }
}

// What SQLite gives back is outside input: each row is proven before it is used (R4).
const SchemaRow = z.object({ v: z.string() });
const BodyRow = z.object({ body: z.string() });
const SeqRow = z.object({ seq: z.number().int().nonnegative() });
const RunRow = z.object({ run: z.string() });

function proven<T>(schema: z.ZodType<T>, row: unknown, what: string): T {
  const r = schema.safeParse(row);
  if (!r.success) throw new StoreError(`The engine database gave back ${what} in a shape this engine does not write: ${r.error.message}`);
  return r.data;
}

export class SqliteLogStore implements LogStore {
  private readonly db: Database.Database;
  private readonly insert: Database.Statement;
  private readonly select: Database.Statement;
  private readonly last: Database.Statement;
  private readonly appendAll: (runId: string, events: readonly EngineEvent[]) => void;

  /** `path`: the engine's database file, or `:memory:` (tests). */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      this.db.exec(`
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
      const { v } = proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version');
      if (v !== SCHEMA_VERSION) throw new StoreError(`The engine database ${path} has schema ${v}; this engine reads schema ${SCHEMA_VERSION}.`);
    } catch (e) {
      this.db.close();
      throw e;
    }
    this.insert = this.db.prepare('INSERT INTO events (run, seq, type, at, body) VALUES (?, ?, ?, ?, ?)');
    this.select = this.db.prepare('SELECT body FROM events WHERE run = ? ORDER BY seq');
    this.last = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE run = ?');
    // IMMEDIATE takes the write lock before reading the last seq, so no other writer slips in between
    const tx = this.db.transaction((runId: string, events: readonly EngineEvent[]) => {
      const { seq: last } = proven(SeqRow, this.last.get(runId), `the last seq of run ${runId}`);
      for (const [i, e] of events.entries())
        if (e.seq !== last + i + 1) throw new StoreError(`Run ${runId}: the next line is seq ${String(last + i + 1)}, not ${String(e.seq)}. Another engine may be writing this run.`);
      for (const e of events) this.insert.run(runId, e.seq, e.type, e.at, JSON.stringify(e));
    });
    this.appendAll = (runId, events) => {
      tx.immediate(runId, events);
    };
  }

  /** The run's lines as stored. Each is parsed JSON, not yet proven: the engine proves it. */
  load(runId: string): Promise<readonly unknown[]> {
    return settle(() => this.select.all(runId).map((row): unknown => JSON.parse(proven(BodyRow, row, `a line of run ${runId}`).body)));
  }

  /** Write the run's next lines, all or none. */
  append(runId: string, events: readonly EngineEvent[]): Promise<void> {
    return settle(() => {
      if (events.length) this.appendAll(runId, events);
    });
  }

  /** The runs it holds, by id. */
  runs(): string[] {
    return this.db
      .prepare('SELECT DISTINCT run FROM events ORDER BY run')
      .all()
      .map((r) => proven(RunRow, r, 'a run id').run);
  }

  close(): void {
    this.db.close();
  }
}
