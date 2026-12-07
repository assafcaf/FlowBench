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
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { EngineEvent, EngineStore } from '@flowbench/contracts';
import type { LogStore } from '@flowbench/engine';
import { z } from 'zod';
import { settle } from './fail.js';

/**
 * The schema this code writes; a database of another version is refused, never guessed at (W20).
 * Version 2 adds the `leases` table (ES11); a version-1 database is brought to 2 when it opens, by
 * adding that table and nothing else (ADR-0012: stored data evolves only by adding). Version 3 adds
 * the `imports` table (ES27), the same way.
 */
export const SCHEMA_VERSION = '3';

/** A run's lease: who may write it, until when (ms since the epoch, by the holder's clock), and how many times it changed hands. */
export interface Lease {
  run: string;
  owner: string;
  until: number;
  fence: number;
}

/** The answer to taking or renewing a lease: held by this store's owner, or not (with the lease as it stands, if there is one). */
export type LeaseAnswer = { held: true; lease: Lease } | { held: false; lease: Lease | undefined };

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
const TypeRow = z.object({ type: z.string().min(1) });
const LeaseRow = z.object({ run: z.string().min(1), owner: z.string().min(1), until: z.number().int(), fence: z.number().int().positive() });

const HeadRow = z.object({ run: z.string().min(1), first: z.string(), lastType: z.string().min(1), final: z.string().min(1).nullable(), seq: z.number().int().positive(), imported: z.number().int().nullable() });
const ImportRow = z.object({ complete: z.number().int() });
const MetaRow = z.object({ k: z.string(), v: z.string() });
const AtRow = z.object({ at: z.string() });

/** A run as a list shows it, from the store alone. */
export interface RunHead {
  run: string;
  first: unknown;
  lastType: string;
  /**
   * The line that finished the run (RunEnded or RunFaulted), wherever it is: a person's commit of an
   * ended run's work (WorkCommitted) may come after it, and the run stays finished (QA P11-1).
   */
  final?: string;
  seq: number;
  /** An imported run (ES27, `import/0`): a record, never run. */
  imported: boolean;
}

/** The event types after which a run does nothing more: it is no one's to hold (engine core). */
const FINAL = ['RunEnded', 'RunFaulted'] as const;

export interface SqliteLogStoreOptions {
  /**
   * This process's name in leases. With it, every append proves, in its own transaction, that
   * this owner holds the run's lease (ES12), so a process that lost a run can never write to it.
   * Without it there is no fencing: only for a store one process uses alone (tests, tools).
   */
  owner?: string;
  /** The clock the store's identity is dated by when it is made (engine-api 1.17); the machine's by default. */
  now?: () => Date;
}

function proven<T>(schema: z.ZodType<T>, row: unknown, what: string): T {
  const r = schema.safeParse(row);
  if (!r.success) throw new StoreError(`The engine database gave back ${what} in a shape this engine does not write: ${r.error.message}`);
  return r.data;
}

/** An append by a process that does not hold the run's lease (ES12): it must let go of the run. */
export class LeaseLost extends StoreError {
  constructor(
    readonly runId: string,
    readonly holder: string | undefined,
  ) {
    super(holder === undefined ? `Run ${runId} has no lease, so this engine may not write it.` : `Run ${runId} is held by ${holder}, so this engine may not write it.`);
    this.name = 'LeaseLost';
  }
}

export class SqliteLogStore implements LogStore {
  private readonly db: Database.Database;
  private readonly insert: Database.Statement;
  private readonly select: Database.Statement;
  private readonly last: Database.Statement;
  private readonly appendAll: (runId: string, events: readonly EngineEvent[]) => void;

  private readonly owner: string | undefined;
  private readonly leaseOf: Database.Statement;
  /** Which store this is (engine-api 1.17): made once, kept in `meta`. */
  readonly identity: EngineStore;

  /** `path`: the engine's database file, or `:memory:` (tests). */
  constructor(path: string, o: SqliteLogStoreOptions = {}) {
    this.owner = o.owner;
    if (this.owner?.length === 0) throw new StoreError('A lease owner is a non-empty name.');
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      // one transaction: one sync to disk, not one per statement (each would wait on the disk, slow on Windows)
      this.db.transaction(() => this.db.exec(`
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
      `))();
      this.db.transaction(() => {
        const { v } = proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version');
        if (v !== '1' && v !== '2' && v !== SCHEMA_VERSION) return;
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS leases (
            run   TEXT    PRIMARY KEY,
            owner TEXT    NOT NULL,
            until INTEGER NOT NULL,
            fence INTEGER NOT NULL CHECK (fence > 0)
          ) WITHOUT ROWID;
          CREATE TABLE IF NOT EXISTS imports (
            run      TEXT    PRIMARY KEY,
            by       TEXT    NOT NULL,
            at       TEXT    NOT NULL,
            complete INTEGER NOT NULL CHECK (complete IN (0, 1))
          ) WITHOUT ROWID;
          UPDATE meta SET v = '${SCHEMA_VERSION}' WHERE k = 'schema';
        `);
      }).immediate();
      const { v } = proven(SchemaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version');
      if (v !== SCHEMA_VERSION) throw new StoreError(`The engine database ${path} has schema ${v}; this engine reads schema ${SCHEMA_VERSION}.`);
      this.identity = this.named(o.now ?? (() => new Date()));
    } catch (e) {
      this.db.close();
      throw e;
    }
    this.insert = this.db.prepare('INSERT INTO events (run, seq, type, at, body) VALUES (?, ?, ?, ?, ?)');
    this.select = this.db.prepare('SELECT body FROM events WHERE run = ? ORDER BY seq');
    this.last = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE run = ?');
    this.leaseOf = this.db.prepare('SELECT run, owner, until, fence FROM leases WHERE run = ?');
    // IMMEDIATE takes the write lock before reading the last seq, so no other writer slips in between
    const tx = this.db.transaction((runId: string, events: readonly EngineEvent[]) => {
      if (this.owner !== undefined) {
        const held = this.leaseRow(runId);
        if (held?.owner !== this.owner) throw new LeaseLost(runId, held?.owner);
      }
      const { seq: last } = proven(SeqRow, this.last.get(runId), `the last seq of run ${runId}`);
      for (const [i, e] of events.entries())
        if (e.seq !== last + i + 1) throw new StoreError(`Run ${runId}: the next line is seq ${String(last + i + 1)}, not ${String(e.seq)}. Another engine may be writing this run.`);
      for (const e of events) this.insert.run(runId, e.seq, e.type, e.at, JSON.stringify(e));
    });
    this.appendAll = (runId, events) => {
      tx.immediate(runId, events);
    };
  }

  /**
   * The store's identity, made once (engine-api 1.17). Two rows of `meta`, added like any data
   * (ADR-0012), so the schema stays. A store that already holds lines it wrote itself (not imported)
   * is dated by its earliest such line: it existed then, perhaps earlier, never later, so the date is
   * never before the store was made. A store with none is dated now.
   */
  private named(now: () => Date): EngineStore {
    return this.db.transaction((): EngineStore => {
      const rows = this.db.prepare(`SELECT k, v FROM meta WHERE k IN ('store', 'created')`).all().map((r) => proven(MetaRow, r, 'its identity'));
      const id = rows.find((r) => r.k === 'store')?.v;
      const created = rows.find((r) => r.k === 'created')?.v;
      if (id !== undefined && created !== undefined) return { id, createdAt: created };
      // a run's earliest line is its first; times may carry an offset, so they are compared as times, not as text
      const firsts = this.db.prepare('SELECT at FROM events WHERE seq = 1 AND run NOT IN (SELECT run FROM imports)').all().map((r) => Date.parse(proven(AtRow, r, 'the time of a first line').at));
      if (firsts.some((t) => Number.isNaN(t))) throw new StoreError('The engine database holds a first line whose time is not a time.');
      const made = { id: randomUUID(), createdAt: new Date(firsts.reduce((a, t) => Math.min(a, t), now().getTime())).toISOString() };
      this.db.prepare(`INSERT OR REPLACE INTO meta (k, v) VALUES ('store', ?), ('created', ?)`).run(made.id, made.createdAt);
      return made;
    }).immediate();
  }

  /** Whether the store holds any line of the run, or any part of an import of it (a run imported part by part, not yet whole). */
  traces(runId: string): Promise<boolean> {
    return settle(() => this.db.prepare('SELECT 1 FROM events WHERE run = ? UNION ALL SELECT 1 FROM imports WHERE run = ? LIMIT 1').get(runId, runId) !== undefined);
  }

  /**
   * (P17-1) Every run's first line (its `RunStarted`), oldest first, as stored: parsed JSON, not yet
   * proven. Imported runs are left out: they never ran here.
   */
  starts(): Promise<unknown[]> {
    return settle(() =>
      this.db
        .prepare("SELECT body FROM events WHERE seq = 1 AND type = 'RunStarted' AND run NOT IN (SELECT run FROM imports) ORDER BY at, run")
        .all()
        .map((row): unknown => JSON.parse(proven(BodyRow, row, 'a run\'s first line').body)),
    );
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

  /**
   * Take the run's lease for `ms` from `now`: when no one holds it, this owner does, or it ran out.
   * Taking it from another owner raises its fence. One IMMEDIATE transaction, so two processes
   * that ask at once never both get it.
   */
  acquire(runId: string, now: number, ms: number): Promise<LeaseAnswer> {
    return settle(() => this.leaseTx(runId, now, ms, true));
  }

  /** Keep the lease for `ms` more, only while this owner still holds it. */
  renew(runId: string, now: number, ms: number): Promise<LeaseAnswer> {
    return settle(() => this.leaseTx(runId, now, ms, false));
  }

  /** Give the lease back (shutdown): it runs out at once, so another process may take it. Only the holder can. */
  release(runId: string): Promise<boolean> {
    return settle(() => this.db.prepare('UPDATE leases SET until = 0 WHERE run = ? AND owner = ?').run(runId, this.mustOwn()).changes === 1);
  }

  /** Who holds the run's lease, if anyone ever did. */
  holder(runId: string): Promise<Lease | undefined> {
    return settle(() => this.leaseRow(runId));
  }

  /** At most `limit` of the run's lines with seq above `after`, in order. Each is parsed JSON, not yet proven. */
  page(runId: string, after: number, limit: number): Promise<unknown[]> {
    return settle(() =>
      this.db
        .prepare('SELECT body FROM events WHERE run = ? AND seq > ? ORDER BY seq LIMIT ?')
        .all(runId, after, limit)
        .map((row): unknown => JSON.parse(proven(BodyRow, row, `a line of run ${runId}`).body)),
    );
  }

  /**
   * One line per run, by id after `after`, at most `limit`: its first line (parsed JSON, not yet
   * proven: the reader proves it), the type of its last line and its last seq.
   */
  heads(after: string, limit: number): Promise<RunHead[]> {
    return settle(() =>
      this.db
        .prepare(
          `SELECT f.run AS run, f.body AS first, l.type AS lastType, (SELECT x.type FROM events x WHERE x.run = f.run AND x.type IN ('RunEnded', 'RunFaulted') ORDER BY x.seq LIMIT 1) AS final, l.seq AS seq, (SELECT 1 FROM imports i WHERE i.run = f.run) AS imported
             FROM events f JOIN events l ON l.run = f.run AND l.seq = (SELECT MAX(seq) FROM events WHERE run = f.run)
            WHERE f.seq = 1 AND f.run > ? AND f.run NOT IN (SELECT run FROM imports WHERE complete = 0) ORDER BY f.run LIMIT ?`,
        )
        .all(after, limit)
        .map((row) => {
          const h = proven(HeadRow, row, 'a run head');
          return { run: h.run, first: JSON.parse(h.first) as unknown, lastType: h.lastType, ...(h.final !== null ? { final: h.final } : {}), seq: h.seq, imported: h.imported !== null };
        }),
    );
  }

  /** The head of each of `runIds` that has a log, by id; a run with no log is left out. */
  headsOf(runIds: readonly string[]): Promise<RunHead[]> {
    return settle(() =>
      runIds.length === 0
        ? []
        : this.db
            .prepare(
              `SELECT f.run AS run, f.body AS first, l.type AS lastType, (SELECT x.type FROM events x WHERE x.run = f.run AND x.type IN ('RunEnded', 'RunFaulted') ORDER BY x.seq LIMIT 1) AS final, l.seq AS seq, (SELECT 1 FROM imports i WHERE i.run = f.run) AS imported
                 FROM events f JOIN events l ON l.run = f.run AND l.seq = (SELECT MAX(seq) FROM events WHERE run = f.run)
                WHERE f.seq = 1 AND f.run IN (${runIds.map(() => '?').join(', ')}) AND f.run NOT IN (SELECT run FROM imports WHERE complete = 0) ORDER BY f.run`,
            )
            .all(...runIds)
            .map((row) => {
              const h = proven(HeadRow, row, 'a run head');
              return { run: h.run, first: JSON.parse(h.first) as unknown, lastType: h.lastType, ...(h.final !== null ? { final: h.final } : {}), seq: h.seq, imported: h.imported !== null };
            }),
    );
  }

  /** Runs that have not ended or faulted: the ones some engine must hold. */
  unfinished(): Promise<string[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT e.run AS run FROM events e WHERE e.seq = 1 AND NOT EXISTS (SELECT 1 FROM events x WHERE x.run = e.run AND x.type IN (${FINAL.map(() => '?').join(', ')})) AND e.run NOT IN (SELECT run FROM imports) ORDER BY e.run`)
        .all(...FINAL)
        .map((r) => proven(RunRow, r, 'a run id').run),
    );
  }

  private mustOwn(): string {
    if (this.owner === undefined) throw new StoreError('This store has no lease owner, so it cannot hold leases. Open it with an owner.');
    return this.owner;
  }

  private leaseRow(runId: string): Lease | undefined {
    const row: unknown = this.leaseOf.get(runId);
    return row === undefined ? undefined : proven(LeaseRow, row, `the lease of run ${runId}`);
  }

  private leaseTx(runId: string, now: number, ms: number, take: boolean): LeaseAnswer {
    const owner = this.mustOwn();
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ms) || ms <= 0) throw new StoreError(`A lease needs a whole time and a positive length; got ${String(now)} and ${String(ms)}.`);
    return this.db
      .transaction((): LeaseAnswer => {
        const cur = this.leaseRow(runId);
        const mine = cur?.owner === owner;
        const free = cur === undefined || cur.until <= now;
        if (!mine && !(take && free)) return { held: false, lease: cur };
        const lease: Lease = { run: runId, owner, until: now + ms, fence: cur === undefined ? 1 : mine ? cur.fence : cur.fence + 1 };
        this.db.prepare('INSERT INTO leases (run, owner, until, fence) VALUES (?, ?, ?, ?) ON CONFLICT (run) DO UPDATE SET owner = excluded.owner, until = excluded.until, fence = excluded.fence').run(lease.run, lease.owner, lease.until, lease.fence);
        return { held: true, lease };
      })
      .immediate();
  }

  /**
   * Remove an ended or faulted run's log and lease (ES26), in one IMMEDIATE transaction: answers
   * how many lines went (0 when it had none), or the type of its last line when the run has not
   * finished, which removes nothing. A finished run takes no more lines, so an engine that still
   * holds it loses nothing: its next renewal finds no lease and lets go.
   */
  remove(runId: string): Promise<{ removed: number } | { open: string }> {
    return settle(() =>
      this.db
        .transaction((): { removed: number } | { open: string } => {
          const row: unknown = this.db.prepare('SELECT type FROM events WHERE run = ? ORDER BY seq DESC LIMIT 1').get(runId);
          const imported = this.db.prepare('SELECT 1 FROM imports WHERE run = ?').get(runId) !== undefined;
          // finished: a RunEnded or RunFaulted anywhere in its log (a person's commit may follow the end)
          const finished = this.db.prepare(`SELECT 1 FROM events WHERE run = ? AND type IN (${FINAL.map(() => '?').join(', ')}) LIMIT 1`).get(runId, ...FINAL) !== undefined;
          if (row !== undefined && !imported && !finished) {
            const { type } = proven(TypeRow, row, `the last line of run ${runId}`);
            return { open: type };
          }
          const removed = this.db.prepare('DELETE FROM events WHERE run = ?').run(runId).changes;
          this.db.prepare('DELETE FROM leases WHERE run = ?').run(runId);
          this.db.prepare('DELETE FROM imports WHERE run = ?').run(runId);
          return { removed };
        })
        .immediate(),
    );
  }

  /**
   * Keep one part of an imported run's log (ES27, `import/0`), in one IMMEDIATE transaction, with
   * no lease and no owner: an imported run is never run. `lines` are whole lines (seq, at, body)
   * from seq `from` on. A part the store already holds, line for line (`same` compares a stored
   * line with a sent one), changes nothing; a part past the next seq, a line that differs, or a
   * run that ran here is refused, keeping what was there. With `last`, `prove` reads the whole log:
   * a log it refuses is dropped whole, so the import starts again; one it takes is complete, and
   * only then listed.
   */
  importPart(
    runId: string,
    from: number,
    lines: ReadonlyArray<{ seq: number; type: string; at: string }>,
    o: { by: string; at: string; last: boolean; same: (stored: unknown, sent: unknown) => boolean; prove: (log: readonly unknown[]) => string | undefined },
  ): Promise<{ seq: number } | { refused: 'taken' | 'differs' | 'complete' } | { gap: number } | { invalid: string }> {
    type Answer = { seq: number } | { refused: 'taken' | 'differs' | 'complete' } | { gap: number } | { invalid: string };
    return settle(() =>
      this.db
        .transaction((): Answer => {
          const row: unknown = this.db.prepare('SELECT complete FROM imports WHERE run = ?').get(runId);
          const { seq: last } = proven(SeqRow, this.last.get(runId), `the last seq of run ${runId}`);
          if (row === undefined && last !== 0) return { refused: 'taken' };
          if (from > last + 1) return { gap: last + 1 };
          const held = this.db.prepare('SELECT body FROM events WHERE run = ? AND seq >= ? ORDER BY seq').all(runId, from).map((r): unknown => JSON.parse(proven(BodyRow, r, `a line of run ${runId}`).body));
          for (const [i, line] of lines.entries()) {
            if (i < held.length && !o.same(held[i], line)) return { refused: 'differs' };
          }
          const fresh = lines.slice(held.length);
          const complete = row !== undefined && proven(ImportRow, row, `the import of run ${runId}`).complete === 1;
          if (complete && fresh.length > 0) return { refused: 'complete' };
          if (row === undefined) this.db.prepare('INSERT INTO imports (run, by, at, complete) VALUES (?, ?, ?, 0)').run(runId, o.by, o.at);
          for (const e of fresh) this.insert.run(runId, e.seq, e.type, e.at, JSON.stringify(e));
          if (o.last && !complete) {
            const why = o.prove(this.select.all(runId).map((r): unknown => JSON.parse(proven(BodyRow, r, `a line of run ${runId}`).body)));
            if (why !== undefined) {
              this.db.prepare('DELETE FROM events WHERE run = ?').run(runId);
              this.db.prepare('DELETE FROM imports WHERE run = ?').run(runId);
              return { invalid: why };
            }
            this.db.prepare('UPDATE imports SET complete = 1 WHERE run = ?').run(runId);
          }
          return { seq: Math.max(last, from + lines.length - 1) };
        })
        .immediate(),
    );
  }

  /** Whether the run was imported (ES27). */
  imported(runId: string): Promise<boolean> {
    return settle(() => this.db.prepare('SELECT 1 FROM imports WHERE run = ?').get(runId) !== undefined);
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
