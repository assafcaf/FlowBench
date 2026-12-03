/**
 * The Library's store contract (ADR-0015). The Library decides; the store keeps. Every write is one
 * change, done whole or not at all, with its preconditions checked inside the same transaction: the
 * idempotency key is new, the entity is still at the revision the change was worked out from, and a
 * new entity's name is free and the Library has room for it (L3). That is what makes two Library
 * processes on one store safe (docs/failure-modes/library.md).
 *
 * The contract is asynchronous so that a server store (Postgres) fits behind it unchanged; the local
 * store (SQLite through better-sqlite3, ADR-0010) answers at once.
 */
import type { Definition, EntityKind, LibraryEvent, Probe } from '@flowbench/contracts';

/** An entity as the store keeps it: its summary and its newest version. */
export interface EntityRow {
  kind: EntityKind;
  name: string;
  description: string;
  revision: number;
  latest: number;
  latestHash: string;
  createdAt: string;
  updatedAt: string;
  /** When it was retired (L8), or null while it is live. */
  retiredAt: string | null;
}

/** A version without its definition: what a list shows. */
export interface VersionHead {
  kind: EntityKind;
  name: string;
  version: number;
  hash: string;
  note: string;
  publishedAt: string;
  by: string;
  judge: string;
}

export interface VersionRow extends VersionHead {
  definition: Definition;
}

/** An event before the store gives it its place in the stream. */
export type EventToWrite = LibraryEvent extends infer E ? (E extends LibraryEvent ? Omit<E, 'seq'> : never) : never;

/** The answer a command gave, kept under its idempotency key with the hash of the request that made it. */
export interface Recalled {
  requestHash: string;
  answer: unknown;
}

/** One change, done whole. */
export interface Write {
  key: string;
  requestHash: string;
  /** What the command answers; kept under `key`, so the same request again gets the same answer. */
  answer: unknown;
  /** When the command was asked (ISO 8601, UTC): the time its key and answer are kept from. */
  at: string;
  /** Keys answered before this time are forgotten in the same transaction, and never replayed (L7). */
  since: string;
  /** The revision the change was worked out from, or 'new' when the entity must not exist yet. */
  expected: number | 'new';
  /** The entity as it is after the change. */
  entity: EntityRow;
  /** The version the change adds, with its definition's text as sent. */
  version?: { row: VersionRow; text: string };
  event: EventToWrite;
}

export type WriteOutcome =
  | { kind: 'written'; seq: number }
  /** The key was used already: what it answered, and the hash of the request that used it. */
  | { kind: 'replay'; recalled: Recalled }
  /** `expected` was 'new' and an entity of that kind and name exists, or existed (L8). */
  | { kind: 'taken' }
  /** `expected` was 'new' and the Library holds its most entities (L3). */
  | { kind: 'full' }
  /** The entity is no longer at `expected`. */
  | { kind: 'stale'; revision: number };

export interface LibraryStore {
  /** The answer kept under `key`, when it was given at or after `since` (ISO 8601, UTC); an older one is forgotten (L7). */
  recall(key: string, since: string): Promise<Recalled | undefined>;
  /** An entity, live or retired. */
  entity(kind: EntityKind, name: string): Promise<EntityRow | undefined>;
  /** Live entities of one kind in name order, after `after`, at most `limit`. */
  entities(kind: EntityKind, after: string | undefined, limit: number): Promise<EntityRow[]>;
  /** Every live entity, of one kind or of all, in kind then name order, at most `limit` (L3 bounds it). */
  live(kind: EntityKind | undefined, limit: number): Promise<EntityRow[]>;
  version(kind: EntityKind, name: string, version: number): Promise<VersionRow | undefined>;
  /** The version of an entity whose definition hashes to `hash`, if one does. */
  versionWithHash(kind: EntityKind, name: string, hash: string): Promise<number | undefined>;
  /** Versions newest first, below `before`, at most `limit`. */
  versions(kind: EntityKind, name: string, before: number | undefined, limit: number): Promise<VersionHead[]>;
  /** Events after seq `after`, in order, at most `limit`. */
  events(after: number, limit: number): Promise<LibraryEvent[]>;
  write(change: Write): Promise<WriteOutcome>;
  /** Whether the store can do its work now (readiness). */
  check(): Promise<Probe>;
  close(): void;
}
