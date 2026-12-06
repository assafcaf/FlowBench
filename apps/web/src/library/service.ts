/**
 * The shared Library (docs/library-spec.md §6, contract library/1.0), through the Gateway's
 * same-origin door, as the Registry is reached. A project keeps a copy of each entity it uses in
 * its own document (`doc.library`); the Library is where copies come from ("From the Library") and
 * go back to ("Save to the Library"). Every answer is proven with `LibraryAnswers[type]`.
 */
import { LibraryAnswers, isLibraryCommand, readAnswer, type Definition, type EntityKind, type EntityMatch, type LibraryAnswer, type LibraryCommands, type LibraryQueries, type LibraryRequestType } from '@flowbench/contracts';
import type { z } from 'zod';
import { fetchTransport, RegistryError } from '../registry/client';

/** The Gateway's door for the Library on the dev server. */
export const LIBRARY_DOOR = '/__flowbench/gateway/v1/library';

export type LibraryTransport = (request: { type: LibraryRequestType; v: 1; body: unknown }, idempotencyKey?: string) => Promise<unknown>;

type BodyOf<T extends LibraryRequestType> = T extends keyof typeof LibraryCommands
  ? z.input<(typeof LibraryCommands)[T]>
  : T extends keyof typeof LibraryQueries
    ? z.input<(typeof LibraryQueries)[T]>
    : never;

export type LibraryClient = ReturnType<typeof libraryClient>;
export type Shared = LibraryAnswer<'entity.list'>['items'][number];

/** A typed client; refusals and a door that does not answer are RegistryErrors (the same shape). */
export function libraryClient(transport: LibraryTransport = fetchTransport(LIBRARY_DOOR, undefined, 'Library'), newKey: () => string = () => crypto.randomUUID()) {
  async function ask<T extends LibraryRequestType>(type: T, body: BodyOf<T>): Promise<LibraryAnswer<T>> {
    const raw = await transport({ type, v: 1, body }, isLibraryCommand(type) ? newKey() : undefined);
    // ADR-0055: a field a newer Library added is dropped, never a reason to refuse its answer
    const proven = readAnswer(LibraryAnswers[type], raw);
    if (!proven.ok) throw new RegistryError({ code: 'unavailable', message: `The Library answered ${type} in a shape this app does not read: ${proven.error.message} Nothing here was changed.`, retryable: false });
    return proven.value as LibraryAnswer<T>;
  }
  return {
    /** Every live entity of a kind, in name order. */
    async list(kind: EntityKind): Promise<Shared[]> {
      const out: Shared[] = [];
      for (let after: string | undefined; ; ) {
        const p = await ask('entity.list', { kind, limit: 100, ...(after !== undefined ? { after } : {}) });
        out.push(...p.items);
        if (p.next === undefined) return out;
        after = p.next;
      }
    },
    get: (kind: EntityKind, name: string) => ask('entity.get', { kind, name }),
    match: (kind: EntityKind, definition: Definition) => ask('entity.match', { kind, definition }),
    create: (kind: EntityKind, definition: Definition, note: string) => ask('entity.create', { kind, definition, note }),
    publish: (kind: EntityKind, name: string, expectedRevision: number, definition: Definition, note: string) => ask('entity.publish', { kind, name, expectedRevision, definition, note }),
  };
}

/** How a project's copy stands against the Library, in words (state = glyph + word). */
export type Standing = { state: 'new' | 'current' | 'changed'; word: string } | { state: 'behind'; word: string; latest: number };

/** From `entity.match`: not in the Library, up to date, an older version, or changed in this project. */
export function standingOf(m: Pick<EntityMatch, 'latest' | 'version'>): Standing {
  if (m.latest === undefined) return { state: 'new', word: 'Not in the Library' };
  if (m.version === m.latest) return { state: 'current', word: 'Up to date' };
  if (m.version !== undefined) return { state: 'behind', word: `v${String(m.latest)} available`, latest: m.latest };
  return { state: 'changed', word: 'Changed here' };
}

/**
 * Save a project's copy to the Library: a new entity when no live one has its name, else its next
 * version (naming the revision read). Answers the version it now is; an unchanged copy is not sent.
 */
export async function saveToLibrary(c: Pick<LibraryClient, 'match' | 'get' | 'create' | 'publish'>, kind: EntityKind, definition: Definition, note: string): Promise<number> {
  const m = await c.match(kind, definition);
  if (m.latest === undefined) return (await c.create(kind, definition, note)).latest;
  if (m.version === m.latest) return m.latest;
  const live = await c.get(kind, definition.name);
  return (await c.publish(kind, definition.name, live.revision, definition, note)).version;
}

let shared: LibraryClient | undefined;
/** The app's one Library client. */
export const library = (): LibraryClient => (shared ??= libraryClient());
