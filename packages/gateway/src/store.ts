/**
 * The Gateway's own database (`gateway.db`, its data folder only): who may sign in, who is signed
 * in, and which runs each person started. Secrets are kept only as SHA-256 digests (GW2): an access
 * token and a session id are 256 random bits each, so a digest of one cannot be guessed back.
 *
 * Times are ms since the epoch, by the clock the composition root passes in (R7).
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';

const SCHEMA_VERSION = '5';

/** The SHA-256 hex digest a secret is kept and looked up by. */
export const keep = (secret: string): string => createHash('sha256').update(secret).digest('hex');

const PersonRow = z.object({ person: z.string().min(1) });
const GrantRow = z.object({ person: z.string().min(1), run: z.string().min(1).nullable() });
const SessionRow = z.object({ person: z.string().min(1), expires_at: z.number().int() });
const RunRow = z.object({ n: z.number().int(), run: z.string().min(1), person: z.string().min(1), fingerprint: z.string().min(1), project: z.string().min(1).nullable(), version: z.number().int().nullable(), created_at: z.number().int(), deleted_at: z.number().int().nullable(), refused_at: z.number().int().nullable(), unproven: z.number().int().nullable(), engine_store: z.string().min(1).nullable(), elsewhere: z.string().min(1).nullable() });
const NRow = z.object({ n: z.number().int() });

/** A run as the Gateway recorded its start. */
export interface RunRecord {
  run: string;
  person: string;
  fingerprint: string;
  /** Absent only for an imported run whose old files named none (GW12). */
  project?: string;
  version?: number;
  createdAt: number;
  /** When its owner deleted it (ES26); the record stays, so its start key never starts it again. */
  deletedAt?: number;
  /**
   * Recorded before schema 4, when a refused start still left a record that named a run (QA P6-4):
   * not yet checked against the engine. The engine having its log proves it; the engine answering
   * it has none marks it refused, but only a store that already existed when this record was made.
   */
  unproven?: true;
  /** The engine store the run was written to (engine-api 1.17), as the engine named it at the start or when it proved the record. */
  store?: string;
  /**
   * The engine store that answered it has no such run while the run belongs to another store
   * (one made after this record, or not the store it was written to): the run is kept elsewhere,
   * never refused (QA P6-4, Settings › Runs). Cleared when the engine has the run again.
   */
  elsewhere?: string;
}

function proven<T>(schema: z.ZodType<T>, row: unknown, what: string): T {
  const r = schema.safeParse(row);
  if (!r.success) throw new Error(`The Gateway database holds ${what} it cannot read: ${r.error.message}`);
  return r.data;
}

const record = (r: z.infer<typeof RunRow>): RunRecord => ({
  run: r.run,
  person: r.person,
  fingerprint: r.fingerprint,
  ...(r.project !== null ? { project: r.project } : {}),
  ...(r.version !== null ? { version: r.version } : {}),
  createdAt: r.created_at,
  ...(r.deleted_at !== null ? { deletedAt: r.deleted_at } : {}),
  ...(r.unproven !== null ? { unproven: true as const } : {}),
  ...(r.engine_store !== null ? { store: r.engine_store } : {}),
  ...(r.elsewhere !== null ? { elsewhere: r.elsewhere } : {}),
});

export class GatewayStore {
  private readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      // one transaction: one sync to disk, not one per statement (each would wait on the disk, slow on Windows)
      this.db.transaction(() => this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '${SCHEMA_VERSION}');
        CREATE TABLE IF NOT EXISTS tokens (
          digest     TEXT    PRIMARY KEY,
          person     TEXT    NOT NULL,
          created_at INTEGER NOT NULL,
          revoked_at INTEGER
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS tokens_person ON tokens (person);
        CREATE TABLE IF NOT EXISTS sessions (
          digest     TEXT    PRIMARY KEY,
          person     TEXT    NOT NULL,
          expires_at INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);
        CREATE TABLE IF NOT EXISTS grants (
          digest     TEXT    PRIMARY KEY,
          person     TEXT    NOT NULL,
          expires_at INTEGER NOT NULL,
          run        TEXT
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS grants_expiry ON grants (expires_at);
        CREATE TABLE IF NOT EXISTS talks (
          conversation TEXT    PRIMARY KEY,
          person       TEXT    NOT NULL,
          run          TEXT    NOT NULL,
          created_at   INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS runs (
          n           INTEGER PRIMARY KEY AUTOINCREMENT,
          run         TEXT    NOT NULL UNIQUE,
          person      TEXT    NOT NULL,
          key         TEXT    NOT NULL UNIQUE,
          fingerprint TEXT    NOT NULL,
          project     TEXT,
          version     INTEGER,
          created_at  INTEGER NOT NULL,
          deleted_at  INTEGER,
          refused_at  INTEGER,
          unproven    INTEGER,
          engine_store TEXT,
          elsewhere   TEXT
        );
        CREATE INDEX IF NOT EXISTS runs_person ON runs (person, n);
      `))();
      // schema 1 → 2: a run can be deleted (GW11), and an imported one may name no project or
      // version (GW12). SQLite cannot drop NOT NULL in place, so the table is copied whole, in one
      // transaction: done once or not at all, keeping every run and its number.
      this.db.transaction(() => {
        const v1 = proven(z.object({ v: z.string() }), this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
        if (v1 !== '1') return;
        this.db.exec(`
          CREATE TABLE runs_2 (
            n           INTEGER PRIMARY KEY AUTOINCREMENT,
            run         TEXT    NOT NULL UNIQUE,
            person      TEXT    NOT NULL,
            key         TEXT    NOT NULL UNIQUE,
            fingerprint TEXT    NOT NULL,
            project     TEXT,
            version     INTEGER,
            created_at  INTEGER NOT NULL,
            deleted_at  INTEGER
          );
          INSERT INTO runs_2 (n, run, person, key, fingerprint, project, version, created_at) SELECT n, run, person, key, fingerprint, project, version, created_at FROM runs;
          DROP TABLE runs;
          ALTER TABLE runs_2 RENAME TO runs;
          CREATE INDEX IF NOT EXISTS runs_person ON runs (person, n);
          UPDATE meta SET v = '2' WHERE k = 'schema';
        `);
      }).immediate();
      // schema 2 → 3: a start the engine refused keeps its key's record, marked, and names no run (QA P6-4)
      this.db.transaction(() => {
        const v2 = proven(z.object({ v: z.string() }), this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
        if (v2 !== '2') return;
        this.db.exec(`ALTER TABLE runs ADD COLUMN refused_at INTEGER; UPDATE meta SET v = '3' WHERE k = 'schema';`);
      }).immediate();
      // schema 3 → 4 (QA P6-4): a start refused before schema 3 left a record that names a run the
      // engine never had. The store alone cannot tell it from one the engine has, so every live
      // record from before is marked unproven, once; the engine's answer settles each (Gateway.settle).
      // Each record also gets the engine store it was written to, unknown for these (engine-api 1.17),
      // and the store that said it has the run elsewhere, none yet.
      this.db.transaction(() => {
        const v3 = proven(z.object({ v: z.string() }), this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
        if (v3 !== '3') return;
        this.db.exec(`ALTER TABLE runs ADD COLUMN unproven INTEGER; ALTER TABLE runs ADD COLUMN engine_store TEXT; ALTER TABLE runs ADD COLUMN elsewhere TEXT; UPDATE runs SET unproven = 1 WHERE refused_at IS NULL AND deleted_at IS NULL; UPDATE meta SET v = '4' WHERE k = 'schema';`);
      }).immediate();
      // schema 4 → 5 (GW21, ADR-0060): a grant may be for one run's controls, and the Gateway keeps
      // which conversation is a run's talk, recorded when the person opened it (the talks table is
      // made above, with every other table, on any schema)
      this.db.transaction(() => {
        const v4 = proven(z.object({ v: z.string() }), this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
        if (v4 !== '4') return;
        // a database from before grants (made above, whole) has the column already
        const cols = proven(z.array(z.object({ name: z.string() })), this.db.prepare('PRAGMA table_info(grants)').all(), 'the columns of grants');
        if (!cols.some((c) => c.name === 'run')) this.db.exec('ALTER TABLE grants ADD COLUMN run TEXT');
        this.db.exec(`UPDATE meta SET v = '5' WHERE k = 'schema';`);
      }).immediate();
      const v = proven(z.object({ v: z.string() }), this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
      if (v !== SCHEMA_VERSION) throw new Error(`The Gateway database ${path} has schema ${v}; this Gateway reads schema ${SCHEMA_VERSION}.`);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  /* ─────────── access tokens ─────────── */

  /** Keep a new access token for `person` (its digest only). */
  issue(person: string, token: string, at: number): void {
    this.db.prepare('INSERT INTO tokens (digest, person, created_at) VALUES (?, ?, ?)').run(keep(token), person, at);
  }

  /** Revoke every token of `person`, and end their sessions. Answers how many tokens. */
  revoke(person: string, at: number): number {
    return this.db.transaction(() => {
      const n = this.db.prepare('UPDATE tokens SET revoked_at = ? WHERE person = ? AND revoked_at IS NULL').run(at, person).changes;
      this.db.prepare('DELETE FROM sessions WHERE person = ?').run(person);
      this.db.prepare('DELETE FROM grants WHERE person = ?').run(person);
      return n;
    })();
  }

  /** Whose live token this is, if anyone's. */
  tokenOwner(token: string): string | undefined {
    const row: unknown = this.db.prepare('SELECT person FROM tokens WHERE digest = ? AND revoked_at IS NULL').get(keep(token));
    return row === undefined ? undefined : proven(PersonRow, row, 'a token').person;
  }

  /* ─────────── sessions ─────────── */

  openSession(session: string, person: string, expiresAt: number): void {
    this.db.prepare('INSERT INTO sessions (digest, person, expires_at) VALUES (?, ?, ?)').run(keep(session), person, expiresAt);
  }

  /** The person of a session that has not expired at `now`. */
  session(session: string, now: number): { person: string; expiresAt: number } | undefined {
    const row: unknown = this.db.prepare('SELECT person, expires_at FROM sessions WHERE digest = ? AND expires_at > ?').get(keep(session), now);
    if (row === undefined) return undefined;
    const s = proven(SessionRow, row, 'a session');
    return { person: s.person, expiresAt: s.expires_at };
  }

  closeSession(session: string): void {
    this.db.prepare('DELETE FROM sessions WHERE digest = ?').run(keep(session));
  }

  /** Forget sessions that expired by `now`. Answers how many. */
  forgetSessions(now: number): number {
    return this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
  }

  /* ─────────── grants (GW13) ─────────── */

  /** Keep a grant for `person` until `expiresAt` (its digest only); `run`: a grant for that one run's controls (GW21). */
  issueGrant(grant: string, person: string, expiresAt: number, run?: string): void {
    this.db.prepare('INSERT INTO grants (digest, person, expires_at, run) VALUES (?, ?, ?, ?)').run(keep(grant), person, expiresAt, run ?? null);
  }

  /** The person of a grant that has not expired at `now`, and the run it is for when it is a run's. */
  grantee(grant: string, now: number): { person: string; run?: string } | undefined {
    const row: unknown = this.db.prepare('SELECT person, run FROM grants WHERE digest = ? AND expires_at > ?').get(keep(grant), now);
    if (row === undefined) return undefined;
    const g = proven(GrantRow, row, 'a grant');
    return { person: g.person, ...(g.run !== null ? { run: g.run } : {}) };
  }

  /* ─────────── run talks (GW21) ─────────── */

  /** The person opened `conversation` as the talk of their `run`: kept, once (the first record stands). */
  recordTalk(conversation: string, person: string, run: string, at: number): void {
    this.db.prepare('INSERT OR IGNORE INTO talks (conversation, person, run, created_at) VALUES (?, ?, ?, ?)').run(conversation, person, run, at);
  }

  /** The run `conversation` is the talk of, when `person` opened it as one. */
  talkRun(conversation: string, person: string): string | undefined {
    const row: unknown = this.db.prepare('SELECT run FROM talks WHERE conversation = ? AND person = ?').get(conversation, person);
    return row === undefined ? undefined : proven(z.object({ run: z.string().min(1) }), row, 'a run talk').run;
  }

  /** Forget grants that expired by `now`. Answers how many. */
  forgetGrants(now: number): number {
    return this.db.prepare('DELETE FROM grants WHERE expires_at <= ?').run(now).changes;
  }

  /* ─────────── runs ─────────── */

  /**
   * The run a start with this (person-scoped) key names: the one recorded before, or `fresh`,
   * recorded now. Two starts with one key at once get the same run.
   */
  claim(key: string, fresh: RunRecord): RunRecord {
    return this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING')
        .run(fresh.run, fresh.person, key, fresh.fingerprint, fresh.project ?? null, fresh.version ?? null, fresh.createdAt);
      return record(proven(RunRow, this.db.prepare('SELECT * FROM runs WHERE key = ?').get(key), 'a run'));
    })();
  }

  /**
   * Record an imported run (ES27) under the person's key: the record made before for this key, the
   * new one, or undefined when the run id is already another record's.
   */
  claimRun(key: string, fresh: RunRecord): RunRecord | undefined {
    return this.db.transaction(() => {
      // DO NOTHING on either uniqueness: the key, or the run id
      this.db
        .prepare('INSERT INTO runs (run, person, key, fingerprint, project, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
        .run(fresh.run, fresh.person, key, fresh.fingerprint, fresh.project ?? null, fresh.version ?? null, fresh.createdAt);
      const row: unknown = this.db.prepare('SELECT * FROM runs WHERE key = ?').get(key);
      return row === undefined ? undefined : record(proven(RunRow, row, 'a run'));
    })();
  }

  /** An imported run deleted and now imported again by its owner (GW12): it is theirs again. */
  revive(run: string): void {
    this.db.prepare('UPDATE runs SET deleted_at = NULL WHERE run = ?').run(run);
  }

  /** Forget the record `claimRun` made for this key and run, when the engine refused the log. */
  unclaim(key: string, run: string): void {
    this.db.prepare('DELETE FROM runs WHERE key = ? AND run = ?').run(key, run);
  }

  /**
   * A start the engine refused, with no run there (QA P6-4): the key keeps its record, so asking
   * again answers the same refusal, but it names no run: no list shows it and no command reaches it.
   */
  refuse(key: string, run: string, at: number): void {
    this.db.prepare('UPDATE runs SET refused_at = ? WHERE key = ? AND run = ? AND refused_at IS NULL').run(at, key, run);
  }

  /** A start the engine took (the same key again, too): its run is one, written to `store` (engine-api 1.17; an older engine names none). */
  started(key: string, run: string, store: string | undefined): void {
    this.db.prepare('UPDATE runs SET refused_at = NULL, unproven = NULL, elsewhere = NULL, engine_store = COALESCE(?, engine_store) WHERE key = ? AND run = ?').run(store ?? null, key, run);
  }

  /**
   * A record whose run the engine has: proven, and no longer elsewhere. The store it was written to
   * is kept; one not known yet becomes `store` (when the engine named it).
   */
  proved(run: string, store: string | undefined): void {
    this.db.prepare('UPDATE runs SET unproven = NULL, elsewhere = NULL, engine_store = COALESCE(engine_store, ?) WHERE run = ? AND refused_at IS NULL').run(store ?? null, run);
  }

  /**
   * A record whose run engine store `store` has none of, while it belongs to another store: kept,
   * marked elsewhere (QA P6-4); `null`: the store answering now is the record's own, so it is not.
   */
  elsewhere(run: string, store: string | null): void {
    this.db.prepare('UPDATE runs SET elsewhere = ? WHERE run = ? AND refused_at IS NULL').run(store, run);
  }

  /**
   * An unproven record (schema 4, QA P6-4) the engine definitely has no run of, from a store that
   * existed when the record was made: it was a refused start, marked refused at `at`. Answers
   * whether this marked it (a record proven or refused meanwhile is left as it is).
   */
  refuseUnproven(run: string, at: number): boolean {
    return this.db.prepare('UPDATE runs SET refused_at = ?, unproven = NULL WHERE run = ? AND unproven IS NOT NULL AND refused_at IS NULL').run(at, run).changes > 0;
  }

  /** The run, if the Gateway started it (a refused start is none). */
  run(run: string): RunRecord | undefined {
    const row: unknown = this.db.prepare('SELECT * FROM runs WHERE run = ? AND refused_at IS NULL').get(run);
    return row === undefined ? undefined : record(proven(RunRow, row, 'a run'));
  }

  /** Mark the run deleted at `at` (ES26); a run already marked keeps its first time. */
  markDeleted(run: string, at: number): void {
    this.db.prepare('UPDATE runs SET deleted_at = ? WHERE run = ? AND deleted_at IS NULL').run(at, run);
  }

  /** The person's runs, newest first, older than `before` (a run of theirs), at most `limit`. */
  runsOf(person: string, before: string | undefined, limit: number): RunRecord[] {
    let below = Number.MAX_SAFE_INTEGER;
    if (before !== undefined) {
      const row: unknown = this.db.prepare('SELECT n FROM runs WHERE run = ? AND person = ?').get(before, person);
      // a cursor that is not one of the person's runs starts nowhere: the page is empty
      if (row === undefined) return [];
      below = proven(NRow, row, 'a run number').n;
    }
    return this.db
      .prepare('SELECT * FROM runs WHERE person = ? AND n < ? AND deleted_at IS NULL AND refused_at IS NULL ORDER BY n DESC LIMIT ?')
      .all(person, below, limit)
      .map((r) => record(proven(RunRow, r, 'a run')));
  }

  /**
   * The person's runs kept in another engine store (QA P6-4), newest first, older than `before`
   * (one of them), at most `limit`, and how many there are in all.
   */
  elsewhereOf(person: string, before: string | undefined, limit: number): { runs: RunRecord[]; count: number } {
    const where = 'person = ? AND deleted_at IS NULL AND refused_at IS NULL AND elsewhere IS NOT NULL';
    const count = proven(z.object({ c: z.number().int() }), this.db.prepare(`SELECT COUNT(*) AS c FROM runs WHERE ${where}`).get(person), 'a count').c;
    let below = Number.MAX_SAFE_INTEGER;
    if (before !== undefined) {
      const row: unknown = this.db.prepare(`SELECT n FROM runs WHERE run = ? AND ${where}`).get(before, person);
      // a cursor that is not one of them starts nowhere: the page is empty
      if (row === undefined) return { runs: [], count };
      below = proven(NRow, row, 'a run number').n;
    }
    const runs = this.db.prepare(`SELECT * FROM runs WHERE ${where} AND n < ? ORDER BY n DESC LIMIT ?`).all(person, below, limit).map((r) => record(proven(RunRow, r, 'a run')));
    return { runs, count };
  }

  close(): void {
    this.db.close();
  }
}
