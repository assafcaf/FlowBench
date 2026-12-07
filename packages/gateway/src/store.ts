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

const SCHEMA_VERSION = '3';

/** The SHA-256 hex digest a secret is kept and looked up by. */
export const keep = (secret: string): string => createHash('sha256').update(secret).digest('hex');

const PersonRow = z.object({ person: z.string().min(1) });
const SessionRow = z.object({ person: z.string().min(1), expires_at: z.number().int() });
const RunRow = z.object({ n: z.number().int(), run: z.string().min(1), person: z.string().min(1), fingerprint: z.string().min(1), project: z.string().min(1).nullable(), version: z.number().int().nullable(), created_at: z.number().int(), deleted_at: z.number().int().nullable(), refused_at: z.number().int().nullable() });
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
          expires_at INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS grants_expiry ON grants (expires_at);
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
          refused_at  INTEGER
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

  /** Keep a grant for `person` until `expiresAt` (its digest only). */
  issueGrant(grant: string, person: string, expiresAt: number): void {
    this.db.prepare('INSERT INTO grants (digest, person, expires_at) VALUES (?, ?, ?)').run(keep(grant), person, expiresAt);
  }

  /** The person of a grant that has not expired at `now`. */
  grantee(grant: string, now: number): string | undefined {
    const row: unknown = this.db.prepare('SELECT person FROM grants WHERE digest = ? AND expires_at > ?').get(keep(grant), now);
    return row === undefined ? undefined : proven(PersonRow, row, 'a grant').person;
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

  close(): void {
    this.db.close();
  }
}
