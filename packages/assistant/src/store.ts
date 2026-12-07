/**
 * The Assistant's own database (`assistant.db`, its data folder only, ADR-0008): each person's
 * conversations, every conversation's event log, and the answers kept under idempotency keys.
 * Nothing else reads it.
 *
 * Every event is proven by `AssistantEvent`, the contract its readers prove it with, before it is
 * written (R4), and its seq is the next one of its conversation, checked inside the write's own
 * transaction (gap-free, never two writers' seqs mixed). Every row read back is proven before use.
 *
 * Times are ms since the epoch, from the clock the composition root passes in (R7).
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { AssistantEvent, type ConversationState } from '@flowbench/contracts';
import Database from 'better-sqlite3';
import { z } from 'zod';

const SCHEMA_VERSION = '1';

/** An event as a caller hands it to `append`: everything but its seq, which the store gives. */
export type NewEvent = AssistantEvent extends infer E ? (E extends AssistantEvent ? Omit<E, 'seq'> : never) : never;

/** A conversation as the store keeps it. */
export interface ConversationRecord {
  id: string;
  person: string;
  profile: string;
  ref: string | undefined;
  title: string;
  /** Whether the title was given (else it follows the first message). */
  titled: boolean;
  state: ConversationState;
  /** The turn running now. */
  turn: string | undefined;
  /** The agent session its next turn continues. */
  session: string | undefined;
  last: number;
  turns: number;
  createdAt: number;
  updatedAt: number;
}

/** What a write changes in the conversation along with its events. */
export interface Patch {
  state?: ConversationState;
  /** `null` clears it. */
  turn?: string | null;
  session?: string | null;
  title?: string;
  turns?: number;
}

const Row = z.object({
  n: z.number().int(),
  id: z.string().min(1),
  person: z.string().min(1),
  profile: z.string().min(1),
  ref: z.string().nullable(),
  title: z.string().min(1),
  titled: z.union([z.literal(0), z.literal(1)]),
  state: z.enum(['idle', 'running']),
  turn: z.string().nullable(),
  session: z.string().nullable(),
  last: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});
const KeyRow = z.object({ fingerprint: z.string().min(1), answer: z.string().min(1) });
const BodyRow = z.object({ body: z.string().min(1) });

/** AA14: the folders one person may always allow. */
export const READ_GRANTS_MAX = 1000;

export class StoreFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreFault';
  }
}

function proven<T>(schema: z.ZodType<T>, row: unknown, what: string): T {
  const r = schema.safeParse(row);
  if (!r.success) throw new StoreFault(`The Assistant database holds ${what} it cannot read: ${r.error.message}`);
  return r.data;
}

const record = (r: z.infer<typeof Row>): ConversationRecord => ({
  id: r.id,
  person: r.person,
  profile: r.profile,
  ref: r.ref ?? undefined,
  title: r.title,
  titled: r.titled === 1,
  state: r.state,
  turn: r.turn ?? undefined,
  session: r.session ?? undefined,
  last: r.last,
  turns: r.turns,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class AssistantStore {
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
        CREATE TABLE IF NOT EXISTS conversations (
          n          INTEGER PRIMARY KEY AUTOINCREMENT,
          id         TEXT    NOT NULL UNIQUE,
          person     TEXT    NOT NULL,
          profile    TEXT    NOT NULL,
          ref        TEXT,
          title      TEXT    NOT NULL,
          titled     INTEGER NOT NULL,
          state      TEXT    NOT NULL,
          turn       TEXT,
          session    TEXT,
          last       INTEGER NOT NULL,
          turns      INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS conversations_person ON conversations (person, n);
        CREATE INDEX IF NOT EXISTS conversations_state ON conversations (state);
        CREATE TABLE IF NOT EXISTS events (
          conversation TEXT    NOT NULL,
          seq          INTEGER NOT NULL,
          body         TEXT    NOT NULL,
          PRIMARY KEY (conversation, seq)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS keys (
          person      TEXT NOT NULL,
          key         TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          answer      TEXT NOT NULL,
          PRIMARY KEY (person, key)
        ) WITHOUT ROWID;
        -- added with assistant-api/1.1; a table a schema-1 database lacks is made on open (additive)
        CREATE TABLE IF NOT EXISTS read_grants (
          person TEXT    NOT NULL,
          folder TEXT    NOT NULL,
          at     INTEGER NOT NULL,
          PRIMARY KEY (person, folder)
        ) WITHOUT ROWID;
        -- added with assistant-api/1.3 (additive, made on open like read_grants)
        CREATE TABLE IF NOT EXISTS settings (
          person TEXT    PRIMARY KEY,
          model  TEXT,
          at     INTEGER NOT NULL
        ) WITHOUT ROWID;
      `))();
      const v = proven(z.object({ v: z.string() }), this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get(), 'its schema version').v;
      if (v !== SCHEMA_VERSION) throw new StoreFault(`The Assistant database ${path} has schema ${v}; this Assistant reads schema ${SCHEMA_VERSION}.`);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  /* ─────────── conversations ─────────── */

  create(c: Omit<ConversationRecord, 'state' | 'turn' | 'session' | 'last' | 'turns' | 'updatedAt'>): ConversationRecord {
    this.db
      .prepare('INSERT INTO conversations (id, person, profile, ref, title, titled, state, last, turns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)')
      .run(c.id, c.person, c.profile, c.ref ?? null, c.title, c.titled ? 1 : 0, 'idle', c.createdAt, c.createdAt);
    return this.need(c.id);
  }

  conversation(id: string): ConversationRecord | undefined {
    const row: unknown = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    return row === undefined ? undefined : record(proven(Row, row, 'a conversation'));
  }

  /** The person's conversations, newest first, older than `before` (one of theirs), at most `limit`. */
  list(person: string, o: { profile?: string | undefined; ref?: string | undefined; before?: string | undefined; limit: number }): ConversationRecord[] {
    let below = Number.MAX_SAFE_INTEGER;
    if (o.before !== undefined) {
      const row: unknown = this.db.prepare('SELECT n FROM conversations WHERE id = ? AND person = ?').get(o.before, person);
      // a cursor that is not one of the person's conversations starts nowhere: the page is empty
      if (row === undefined) return [];
      below = proven(z.object({ n: z.number().int() }), row, 'a conversation number').n;
    }
    return this.db
      .prepare('SELECT * FROM conversations WHERE person = ? AND n < ? AND (? IS NULL OR profile = ?) AND (? IS NULL OR ref = ?) ORDER BY n DESC LIMIT ?')
      .all(person, below, o.profile ?? null, o.profile ?? null, o.ref ?? null, o.ref ?? null, o.limit)
      .map((r) => record(proven(Row, r, 'a conversation')));
  }

  /** The conversations a turn was running in when the service stopped. */
  running(): ConversationRecord[] {
    return this.db
      .prepare(`SELECT * FROM conversations WHERE state = 'running' ORDER BY n`)
      .all()
      .map((r) => record(proven(Row, r, 'a conversation')));
  }

  /** Forget a conversation and its log. */
  delete(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM events WHERE conversation = ?').run(id);
      this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    })();
  }

  /* ─────────── events ─────────── */

  /**
   * Append events to a conversation, each with the next seq, and apply `patch`, in one
   * transaction. Every event is proven before it is written. Answers the events as written.
   */
  append(id: string, events: readonly NewEvent[], at: number, patch: Patch = {}): AssistantEvent[] {
    return this.db.transaction(() => {
      const c = this.need(id);
      let seq = c.last;
      const written: AssistantEvent[] = [];
      const insert = this.db.prepare('INSERT INTO events (conversation, seq, body) VALUES (?, ?, ?)');
      for (const e of events) {
        if (e.conversation !== id) throw new StoreFault(`An event of conversation ${e.conversation} was appended to ${id}.`);
        seq += 1;
        const r = AssistantEvent.safeParse({ ...e, seq });
        if (!r.success) throw new StoreFault(`A ${e.type} event of conversation ${id} breaks the contract it is read with: ${r.error.message}`);
        insert.run(id, seq, JSON.stringify(r.data));
        written.push(r.data);
      }
      const next: ConversationRecord = {
        ...c,
        last: seq,
        updatedAt: at,
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.turn !== undefined ? { turn: patch.turn ?? undefined } : {}),
        ...(patch.session !== undefined ? { session: patch.session ?? undefined } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.turns !== undefined ? { turns: patch.turns } : {}),
      };
      this.db
        .prepare('UPDATE conversations SET last = ?, updated_at = ?, state = ?, turn = ?, session = ?, title = ?, turns = ? WHERE id = ?')
        .run(next.last, next.updatedAt, next.state, next.turn ?? null, next.session ?? null, next.title, next.turns, id);
      return written;
    })();
  }

  /** The events with seq above `after`, at most `limit`, each proven again (R4). */
  events(id: string, after: number, limit: number): AssistantEvent[] {
    return this.db
      .prepare('SELECT body FROM events WHERE conversation = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(id, after, limit)
      .map((r) => {
        const body = proven(BodyRow, r, 'an event').body;
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          throw new StoreFault(`The Assistant database holds an event of conversation ${id} that is not JSON.`);
        }
        return proven(AssistantEvent, json, `an event of conversation ${id}`);
      });
  }

  /* ─────────── idempotency keys ─────────── */

  /** What a (person, key) answered before: the request's fingerprint and the answer as JSON. */
  recall(person: string, key: string): { fingerprint: string; answer: string } | undefined {
    const row: unknown = this.db.prepare('SELECT fingerprint, answer FROM keys WHERE person = ? AND key = ?').get(person, key);
    return row === undefined ? undefined : proven(KeyRow, row, 'a kept answer');
  }

  remember(person: string, key: string, fingerprint: string, answer: string): void {
    this.db.prepare('INSERT INTO keys (person, key, fingerprint, answer) VALUES (?, ?, ?, ?)').run(person, key, fingerprint, answer);
  }

  /** The folders a person told the Assistant it may always read (AS16), in the order they were given. */
  readGrants(person: string): string[] {
    const rows: unknown = this.db.prepare('SELECT folder FROM read_grants WHERE person = ? ORDER BY at, folder LIMIT ?').all(person, READ_GRANTS_MAX);
    return proven(z.array(z.object({ folder: z.string().min(1) })), rows, 'the read grants').map((r) => r.folder);
  }

  /**
   * Remember a folder the person always allows; a second time changes nothing. At most
   * `READ_GRANTS_MAX` per person (AA14): past that it answers false and keeps nothing.
   */
  grantRead(person: string, folder: string, at: number): boolean {
    return this.atomically(() => {
      const n = proven(z.object({ n: z.number() }), this.db.prepare('SELECT COUNT(*) AS n FROM read_grants WHERE person = ? AND folder <> ?').get(person, folder), 'a count').n;
      if (n >= READ_GRANTS_MAX) return false;
      this.db.prepare('INSERT OR IGNORE INTO read_grants (person, folder, at) VALUES (?, ?, ?)').run(person, folder, at);
      return true;
    });
  }

  /** Forget a folder the person allowed; one they never allowed changes nothing. */
  forgetRead(person: string, folder: string): void {
    this.db.prepare('DELETE FROM read_grants WHERE person = ? AND folder = ?').run(person, folder);
  }

  /** What the person chose for their conversations (AS17); nothing chosen is a null model. */
  settings(person: string): { model: string | null } {
    const row: unknown = this.db.prepare('SELECT model FROM settings WHERE person = ?').get(person);
    if (row === undefined) return { model: null };
    return { model: proven(z.object({ model: z.string().min(1).nullable() }), row, 'the settings').model };
  }

  /** Keep the person's choice; a null model is the agent's own default. */
  saveSettings(person: string, model: string | null, at: number): void {
    this.db.prepare('INSERT INTO settings (person, model, at) VALUES (?, ?, ?) ON CONFLICT (person) DO UPDATE SET model = excluded.model, at = excluded.at').run(person, model, at);
  }

  /** Run `f` in one transaction (a decision and the writes it makes). */
  atomically<T>(f: () => T): T {
    return this.db.transaction(f)();
  }

  /** A cheap read that proves the database answers (readiness). */
  ping(): void {
    this.db.prepare('SELECT 1').get();
  }

  close(): void {
    this.db.close();
  }

  private need(id: string): ConversationRecord {
    const c = this.conversation(id);
    if (c === undefined) throw new StoreFault(`Conversation ${id} is not in the Assistant database.`);
    return c;
  }
}
