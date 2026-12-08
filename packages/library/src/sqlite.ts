/**
 * The Library's own database on one machine: SQLite through better-sqlite3 (ADR-0010, pinned
 * exactly), one file that belongs to the Library alone (ADR-0008). A server uses the same
 * `LibraryStore` contract over Postgres; nothing else in the Library changes.
 *
 * Tables:
 * - `entities`: one row per entity, `(kind, name)` unique. A row is never removed (L8).
 * - `versions`: one row per version, `(kind, name, version)` unique, never changed once written.
 * - `events`: the one stream, `seq` 1, 2, 3 … with no gaps.
 * - `requests`: each command's answer under its idempotency key (L7).
 *
 * A write is one IMMEDIATE transaction: it takes the write lock first, then checks the key, the
 * name, the room and the revision, then writes everything or nothing. A second process on the same
 * file waits for the lock (L9) and then sees the first one's write.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { Definition, EntityKind, LIBRARY_LIMITS, LibraryEvent, type Probe } from '@flowbench/contracts';
import { z } from 'zod';
import type { EntityRow, LibraryStore, Recalled, VersionHead, VersionRow, Write, WriteOutcome } from './store.js';

/** The schema this code writes; a database of another version is refused, never guessed at (L9). */
export const SCHEMA_VERSION = '2';

/** How long a write waits for another process's write lock before it fails (L9). */
export const BUSY_TIMEOUT_MS = 5_000;

/** The store holds what it cannot read, or the file is not the Library's: the reason, said plainly. */
export class LibraryStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LibraryStoreError';
  }
}

// What SQLite gives back is outside input: each row is proven before it is used (R4).
const MetaRow = z.strictObject({ v: z.string() });
/** The index that lets old request keys be forgotten; it names `requests.at`, which schema 1 lacks. */
const REQUESTS_AT_INDEX = 'CREATE INDEX IF NOT EXISTS requests_at ON requests (at)';
const EntitySql = z.strictObject({
  kind: EntityKind,
  name: z.string(),
  description: z.string(),
  revision: z.number().int().min(1),
  latest: z.number().int().min(1),
  latest_hash: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  retired_at: z.string().nullable(),
});
const HeadSql = z.strictObject({
  kind: EntityKind,
  name: z.string(),
  version: z.number().int().min(1),
  hash: z.string(),
  note: z.string(),
  published_at: z.string(),
  by_whom: z.string(),
  judge: z.string(),
});
const VersionSql = z.strictObject({ ...HeadSql.shape, definition: z.string() });
const RecallSql = z.strictObject({ request_hash: z.string(), answer: z.string() });
const SeqSql = z.strictObject({ seq: z.number().int().min(0) });
const CountSql = z.strictObject({ n: z.number().int().min(0) });
const RevisionSql = z.strictObject({ revision: z.number().int().min(1) });
const VersionNumberSql = z.strictObject({ version: z.number().int().min(1) });
const EventSql = z.strictObject({ seq: z.number().int().min(1), body: z.string() });

function proven<T>(schema: z.ZodType<T>, row: unknown, what: string): T {
  const r = schema.safeParse(row);
  if (!r.success) throw new LibraryStoreError(`The Library database gave back ${what} in a shape this Library does not write: ${r.error.message}`);
  return r.data;
}

function json<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new LibraryStoreError(`The Library database holds ${what} that is not JSON: ${String(e)}`);
  }
  return proven(schema, v, what);
}

const entityOf = (r: z.infer<typeof EntitySql>): EntityRow => ({
  kind: r.kind,
  name: r.name,
  description: r.description,
  revision: r.revision,
  latest: r.latest,
  latestHash: r.latest_hash,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  retiredAt: r.retired_at,
});

const headOf = (r: z.infer<typeof HeadSql>): VersionHead => ({ kind: r.kind, name: r.name, version: r.version, hash: r.hash, note: r.note, publishedAt: r.published_at, by: r.by_whom, judge: r.judge });

const ENTITY_COLUMNS = 'kind, name, description, revision, latest, latest_hash, created_at, updated_at, retired_at';
const HEAD_COLUMNS = 'kind, name, version, hash, note, published_at, by_whom, judge';
const KIND_ORDER = `CASE kind ${EntityKind.options.map((k, i) => `WHEN '${k}' THEN ${String(i)}`).join(' ')} END`;

export class SqliteLibraryStore implements LibraryStore {
  private readonly db: Database.Database;
  private readonly writeAll: (change: Write) => WriteOutcome;

  /**
   * `path`: the Library's database file, or `:memory:` (tests). `opts.now`, the service's clock, lets a
   * schema 1 file be upgraded in place (L9); without it such a file is refused by name.
   */
  constructor(
    private readonly path: string,
    opts: { now?: () => string } = {},
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { timeout: BUSY_TIMEOUT_MS });
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      this.db.pragma('foreign_keys = ON');
      // one transaction: one sync to disk, not one per statement (each would wait on the disk, slow on Windows)
      this.db.transaction(() => {
        this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '${SCHEMA_VERSION}');
        INSERT OR IGNORE INTO meta (k, v) VALUES ('service', 'library');
        CREATE TABLE IF NOT EXISTS entities (
          kind        TEXT    NOT NULL,
          name        TEXT    NOT NULL,
          description TEXT    NOT NULL,
          revision    INTEGER NOT NULL CHECK (revision > 0),
          latest      INTEGER NOT NULL CHECK (latest > 0),
          latest_hash TEXT    NOT NULL,
          created_at  TEXT    NOT NULL,
          updated_at  TEXT    NOT NULL,
          retired_at  TEXT,
          PRIMARY KEY (kind, name)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS versions (
          kind         TEXT    NOT NULL,
          name         TEXT    NOT NULL,
          version      INTEGER NOT NULL CHECK (version > 0),
          hash         TEXT    NOT NULL,
          note         TEXT    NOT NULL,
          published_at TEXT    NOT NULL,
          by_whom      TEXT    NOT NULL,
          judge        TEXT    NOT NULL,
          definition   TEXT    NOT NULL,
          PRIMARY KEY (kind, name, version),
          FOREIGN KEY (kind, name) REFERENCES entities (kind, name)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS versions_by_hash ON versions (kind, name, hash);
        CREATE TABLE IF NOT EXISTS events (
          seq  INTEGER PRIMARY KEY CHECK (seq > 0),
          id   TEXT    NOT NULL UNIQUE,
          body TEXT    NOT NULL
        );
        CREATE TABLE IF NOT EXISTS requests (
          key          TEXT PRIMARY KEY,
          request_hash TEXT NOT NULL,
          answer       TEXT NOT NULL,
          at           TEXT NOT NULL
        ) WITHOUT ROWID;
      `);
        // a new file gets its index in the same commit (FLOW-117); an older file's tables lack the column it names, so it gets it below, once its schema is proven
        if (proven(MetaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v === SCHEMA_VERSION) this.db.exec(REQUESTS_AT_INDEX);
      })();
      let schema = proven(MetaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
      const service = proven(MetaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'service'`).get(), 'the service it belongs to').v;
      if (service !== 'library') throw new LibraryStoreError(`The database ${path} belongs to the ${service} service, not the Library. Each service keeps its own database.`);
      if (schema === '1' && opts.now !== undefined) schema = this.upgradeFrom1(path, opts.now());
      if (schema !== SCHEMA_VERSION) throw new LibraryStoreError(`The Library database ${path} has schema ${schema}; this Library reads schema ${SCHEMA_VERSION}.`);
      // After the schema is proven: an older file's tables lack the columns this index names (a new file has it already, and this writes nothing).
      this.db.exec(REQUESTS_AT_INDEX);
    } catch (e) {
      this.db.close();
      throw e;
    }

    const recall = this.db.prepare('SELECT request_hash, answer FROM requests WHERE key = ? AND at >= ?');
    const forget = this.db.prepare('DELETE FROM requests WHERE at < ?');
    const revision = this.db.prepare('SELECT revision FROM entities WHERE kind = ? AND name = ?');
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM entities');
    const lastSeq = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events');
    const insertEntity = this.db.prepare(
      `INSERT INTO entities (${ENTITY_COLUMNS}) VALUES (@kind, @name, @description, @revision, @latest, @latestHash, @createdAt, @updatedAt, @retiredAt)`,
    );
    const updateEntity = this.db.prepare(
      `UPDATE entities SET description = @description, revision = @revision, latest = @latest, latest_hash = @latestHash, updated_at = @updatedAt, retired_at = @retiredAt WHERE kind = @kind AND name = @name AND revision = @expected`,
    );
    const insertVersion = this.db.prepare(`INSERT INTO versions (${HEAD_COLUMNS}, definition) VALUES (@kind, @name, @version, @hash, @note, @publishedAt, @by, @judge, @definition)`);
    const insertEvent = this.db.prepare('INSERT INTO events (seq, id, body) VALUES (?, ?, ?)');
    const insertRequest = this.db.prepare('INSERT INTO requests (key, request_hash, answer, at) VALUES (?, ?, ?, ?)');

    const tx = this.db.transaction((change: Write): WriteOutcome => {
      forget.run(change.since);
      const kept = recall.get(change.key, change.since);
      if (kept !== undefined) {
        const r = proven(RecallSql, kept, 'the answer kept for a request key');
        return { kind: 'replay', recalled: { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') } };
      }
      const e = change.entity;
      const now = revision.get(e.kind, e.name);
      if (change.expected === 'new') {
        if (now !== undefined) return { kind: 'taken' };
        if (proven(CountSql, count.get(), 'the number of entities').n >= LIBRARY_LIMITS.entities) return { kind: 'full' };
        if (change.version === undefined) throw new LibraryStoreError(`A new entity (${e.kind} ${e.name}) must come with its first version.`);
        insertEntity.run(e);
      } else {
        if (now === undefined) throw new LibraryStoreError(`The ${e.kind} ${e.name} is not in the database, so it cannot change from revision ${String(change.expected)}.`);
        const at = proven(RevisionSql, now, `the revision of the ${e.kind} ${e.name}`).revision;
        if (at !== change.expected) return { kind: 'stale', revision: at };
        const changed = updateEntity.run({ ...e, expected: change.expected }).changes;
        if (changed !== 1) throw new LibraryStoreError(`The ${e.kind} ${e.name} changed ${String(changed)} rows where one was expected.`);
      }
      if (change.version !== undefined) {
        const { row, text } = change.version;
        insertVersion.run({ kind: row.kind, name: row.name, version: row.version, hash: row.hash, note: row.note, publishedAt: row.publishedAt, by: row.by, judge: row.judge, definition: text });
      }
      const seq = proven(SeqSql, lastSeq.get(), 'the last event seq').seq + 1;
      insertEvent.run(seq, change.event.id, JSON.stringify({ ...change.event, seq }));
      insertRequest.run(change.key, change.requestHash, JSON.stringify(change.answer), change.at);
      return { kind: 'written', seq };
    });
    this.writeAll = (change) => tx.immediate(change);
  }

  /**
   * Schema 1 to 2 (L9): request keys gain the time they were given. A key kept from schema 1 counts
   * from the upgrade, so it is replayed for KEY_DAYS more and then forgotten, as every key is. A copy of
   * the schema 1 file is kept beside it first (`<file>.schema-1.bak`). Another process that upgraded
   * first is seen inside the write lock, and nothing is done twice.
   */
  private upgradeFrom1(path: string, at: string): string {
    const copy = `${path}.schema-1.bak`;
    if (path !== ':memory:' && !existsSync(copy)) this.db.prepare('VACUUM INTO ?').run(copy);
    const upgrade = this.db.transaction((): void => {
      if (proven(MetaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v !== '1') return;
      this.db.exec(`ALTER TABLE requests ADD COLUMN at TEXT NOT NULL DEFAULT ''`);
      this.db.prepare('UPDATE requests SET at = ?').run(at);
      this.db.prepare(`UPDATE meta SET v = ? WHERE k = 'schema'`).run(SCHEMA_VERSION);
    });
    upgrade.immediate();
    return proven(MetaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
  }

  recall(key: string, since: string): Promise<Recalled | undefined> {
    return settle(() => {
      const row = this.db.prepare('SELECT request_hash, answer FROM requests WHERE key = ? AND at >= ?').get(key, since);
      if (row === undefined) return undefined;
      const r = proven(RecallSql, row, 'the answer kept for a request key');
      return { requestHash: r.request_hash, answer: json(z.unknown(), r.answer, 'a kept answer') };
    });
  }

  entity(kind: EntityKind, name: string): Promise<EntityRow | undefined> {
    return settle(() => {
      const row = this.db.prepare(`SELECT ${ENTITY_COLUMNS} FROM entities WHERE kind = ? AND name = ?`).get(kind, name);
      return row === undefined ? undefined : entityOf(proven(EntitySql, row, `the ${kind} ${name}`));
    });
  }

  entities(kind: EntityKind, after: string | undefined, limit: number): Promise<EntityRow[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${ENTITY_COLUMNS} FROM entities WHERE kind = ? AND retired_at IS NULL AND name > ? ORDER BY name LIMIT ?`)
        .all(kind, after ?? '', limit)
        .map((row) => entityOf(proven(EntitySql, row, `an entity`))),
    );
  }

  live(kind: EntityKind | undefined, limit: number): Promise<EntityRow[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${ENTITY_COLUMNS} FROM entities WHERE retired_at IS NULL AND (? IS NULL OR kind = ?) ORDER BY ${KIND_ORDER}, name LIMIT ?`)
        .all(kind ?? null, kind ?? null, limit)
        .map((row) => entityOf(proven(EntitySql, row, `an entity`))),
    );
  }

  version(kind: EntityKind, name: string, version: number): Promise<VersionRow | undefined> {
    return settle(() => {
      const row = this.db.prepare(`SELECT ${HEAD_COLUMNS}, definition FROM versions WHERE kind = ? AND name = ? AND version = ?`).get(kind, name, version);
      if (row === undefined) return undefined;
      const what = `v${String(version)} of the ${kind} ${name}`;
      const r = proven(VersionSql, row, what);
      const definition = json(Definition, r.definition, `the definition of ${what}`);
      if (definition.name !== r.name) throw new LibraryStoreError(`The Library database keeps a definition named ${definition.name} as ${what}.`);
      return { ...headOf(r), definition };
    });
  }

  versionWithHash(kind: EntityKind, name: string, hash: string): Promise<number | undefined> {
    return settle(() => {
      const row = this.db.prepare('SELECT version FROM versions WHERE kind = ? AND name = ? AND hash = ? ORDER BY version DESC LIMIT 1').get(kind, name, hash);
      return row === undefined ? undefined : proven(VersionNumberSql, row, `a version of the ${kind} ${name}`).version;
    });
  }

  versions(kind: EntityKind, name: string, before: number | undefined, limit: number): Promise<VersionHead[]> {
    return settle(() =>
      this.db
        .prepare(`SELECT ${HEAD_COLUMNS} FROM versions WHERE kind = ? AND name = ? AND version < ? ORDER BY version DESC LIMIT ?`)
        .all(kind, name, before ?? Number.MAX_SAFE_INTEGER, limit)
        .map((row) => headOf(proven(HeadSql, row, `a version of the ${kind} ${name}`))),
    );
  }

  events(after: number, limit: number): Promise<LibraryEvent[]> {
    return settle(() => {
      const rows = this.db.prepare('SELECT seq, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit);
      const out: LibraryEvent[] = [];
      for (const row of rows) {
        const r = proven(EventSql, row, 'an event');
        const e = json(LibraryEvent, r.body, `event ${String(r.seq)}`);
        const expected = after + out.length + 1;
        if (e.seq !== r.seq || r.seq !== expected) throw new LibraryStoreError(`The Library's events skip or repeat: seq ${String(expected)} was expected, the database holds ${String(r.seq)} (its body says ${String(e.seq)}).`);
        out.push(e);
      }
      return out;
    });
  }

  write(change: Write): Promise<WriteOutcome> {
    return settle(() => this.writeAll(change));
  }

  check(): Promise<Probe> {
    try {
      proven(MetaRow, this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version');
      return Promise.resolve({ name: 'database', ok: true });
    } catch (e) {
      return Promise.resolve({ name: 'database', ok: false, reason: `The Library database ${this.path} does not answer: ${String(e)}` });
    }
  }

  close(): void {
    this.db.close();
  }
}

/** A step that may throw, as a promise: its value, or its failure as an `Error`. */
function settle<T>(f: () => T): Promise<T> {
  try {
    return Promise.resolve(f());
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new LibraryStoreError(`A value that is not an Error was thrown: ${String(e)}`));
  }
}
