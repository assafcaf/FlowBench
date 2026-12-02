/**
 * Idempotency keys (docs/engine-service-spec.md ES7). A command's key and the fingerprint of its
 * request are kept with its answer in the engine process's own database (`commands.db`), so the
 * same key and request answer the same, whatever the link did.
 *
 * - Same key, same request, answered before: the stored answer, nothing done again.
 * - Same key, same request, still running: the same promise (one execution).
 * - Same key, another request: `conflict`.
 * - A crash after the run's log took the command but before its answer was stored: the key is in
 *   the run's log (the command event carries it), so doing it again answers ok and appends nothing.
 *
 * Keys are kept for `KEY_DAYS` (P11) and then forgotten.
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { fail, type CommandAnswer, type CommandRequest, type Result, type ServiceError } from '@flowbench/contracts';
import { z } from 'zod';

/** P11: a key is remembered for 7 days; a client retries within minutes, never days. */
export const KEY_DAYS = 7;
/** How deep a request body may nest before it is refused (R5): the fingerprint walks it. */
export const BODY_DEPTH = 64;

const SCHEMA_VERSION = '1';

const Stored = z.object({ fingerprint: z.string().min(1), answer: z.string().min(1) });
const Answer = z.union([
  z.strictObject({ ok: z.literal(true), value: z.strictObject({ runId: z.string().min(1), seq: z.number().int().nonnegative() }) }),
  z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({ code: z.enum(['conflict', 'not_found', 'refused', 'invalid', 'incompatible', 'unavailable']), message: z.string().min(1), retryable: z.boolean(), details: z.record(z.string(), z.unknown()).optional() }),
  }),
]);

export type CommandResult = Result<CommandAnswer>;

/**
 * The fingerprint of a request: what it asks, not who sent it when. Keys in objects are sorted,
 * so two equal bodies written in another key order are the same request.
 */
export function fingerprint(req: Pick<CommandRequest, 'type' | 'runId' | 'body'>): string {
  return `sha256:${createHash('sha256').update(canonical({ type: req.type, runId: req.runId, body: req.body }, 0)).digest('hex')}`;
}

function canonical(v: unknown, depth: number): string {
  if (depth > BODY_DEPTH) throw new RangeError(`A request body nests deeper than ${String(BODY_DEPTH)} levels.`);
  if (Array.isArray(v)) return `[${v.map((x: unknown) => canonical(x, depth + 1)).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    const keys = Object.keys(v).sort();
    const o = v as Record<string, unknown>;
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k], depth + 1)}`).join(',')}}`;
  }
  // a body left out is undefined, which JSON.stringify would answer with undefined: it fingerprints as null
  if (v === undefined) return 'null';
  return JSON.stringify(v);
}

/** The database of keys and answers. */
export class CommandStore {
  private readonly db: Database.Database;
  private readonly get: Database.Statement;
  private readonly put: Database.Statement;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = FULL');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
        INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '${SCHEMA_VERSION}');
        CREATE TABLE IF NOT EXISTS commands (
          key         TEXT    PRIMARY KEY,
          fingerprint TEXT    NOT NULL,
          run         TEXT    NOT NULL,
          type        TEXT    NOT NULL,
          answer      TEXT    NOT NULL,
          at          INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS commands_at ON commands (at);
      `);
      const row: unknown = this.db.prepare(`SELECT v FROM meta WHERE k = 'schema'`).get();
      const v = z.object({ v: z.string() }).parse(row).v;
      if (v !== SCHEMA_VERSION) throw new Error(`The commands database ${path} has schema ${v}; this engine reads schema ${SCHEMA_VERSION}.`);
    } catch (e) {
      this.db.close();
      throw e;
    }
    this.get = this.db.prepare('SELECT fingerprint, answer FROM commands WHERE key = ?');
    this.put = this.db.prepare('INSERT INTO commands (key, fingerprint, run, type, answer, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING');
  }

  /** The stored fingerprint and answer of `key`, proven; undefined when the key is new. */
  recall(key: string): { fingerprint: string; answer: CommandResult } | undefined {
    const row: unknown = this.get.get(key);
    if (row === undefined) return undefined;
    const s = Stored.parse(row);
    const a = Answer.parse(JSON.parse(s.answer));
    if (a.ok) return { fingerprint: s.fingerprint, answer: { ok: true, value: a.value } };
    const e = a.error;
    const error: ServiceError = { code: e.code, message: e.message, retryable: e.retryable, ...(e.details !== undefined ? { details: e.details } : {}) };
    return { fingerprint: s.fingerprint, answer: { ok: false, error } };
  }

  /** Keep the answer to `key`. A key already kept keeps its first answer. */
  remember(key: string, fp: string, req: Pick<CommandRequest, 'runId' | 'type'>, answer: CommandResult, at: number): void {
    this.put.run(key, fp, req.runId, req.type, JSON.stringify(answer), at);
  }

  /** Forget keys kept before `before` (ms since the epoch). Answers how many. */
  forget(before: number): number {
    return this.db.prepare('DELETE FROM commands WHERE at < ?').run(before).changes;
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Runs each command once per key. `execute` does the command; its answer (or refusal) is kept.
 * A failure that is not an answer (the process could not do it at all) is not kept: the client
 * may try again with the same key.
 */
export class Idempotent {
  private readonly running = new Map<string, { fp: string; answer: Promise<CommandResult> }>();

  constructor(
    private readonly store: CommandStore,
    private readonly now: () => number,
  ) {}

  run(req: CommandRequest, execute: () => Promise<CommandResult>): Promise<CommandResult> {
    let fp: string;
    try {
      fp = fingerprint(req);
    } catch (e) {
      return Promise.resolve(fail('invalid', e instanceof Error ? e.message : String(e)));
    }
    const key = req.idempotencyKey;
    const busy = this.running.get(key);
    if (busy !== undefined) return busy.fp === fp ? busy.answer : Promise.resolve(reused(key));
    const kept = this.store.recall(key);
    if (kept !== undefined) return Promise.resolve(kept.fingerprint === fp ? kept.answer : reused(key));
    const answer = execute().then((a) => {
      // `unavailable` is the process's state, not the command's answer: a retry may do it
      if (a.ok || a.error.code !== 'unavailable') this.store.remember(key, fp, req, a, this.now());
      return a;
    });
    this.running.set(key, { fp, answer });
    const done = (): void => {
      this.running.delete(key);
    };
    void answer.then(done, done);
    return answer;
  }
}

function reused(key: string): CommandResult {
  return fail('conflict', `The idempotency key "${key}" was used for another request. Use a new key for a new request.`);
}
