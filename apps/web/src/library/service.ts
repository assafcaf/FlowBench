/**
 * The shared Library (docs/library-spec.md §6, contract library/1.0), through the Gateway's
 * same-origin door, as the Registry is reached. A project keeps a copy of each entity it uses in
 * its own document (`doc.library`); the Library is where copies come from ("From the Library") and
 * go back to ("Save to the Library"). Every answer is proven with `LibraryAnswers[type]`.
 */
import { LibraryAnswers, isLibraryCommand, readAnswer, type Definition, type EntityKind, type EntityMatch, type LibraryAnswer, type LibraryCommands, type LibraryQueries, type LibraryRequestType } from '@flowbench/contracts';
import type { z } from 'zod';
import type { LibraryBase } from '@flowbench/schema';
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
    /** Every version of one entity, newest first (paged by the Library; at most its version limit). */
    async versions(kind: EntityKind, name: string): Promise<Array<LibraryAnswer<'entity.versions'>['items'][number]>> {
      const out: Array<LibraryAnswer<'entity.versions'>['items'][number]> = [];
      for (let before: number | undefined; ; ) {
        const p = await ask('entity.versions', { kind, name, limit: 100, ...(before !== undefined ? { before } : {}) });
        out.push(...p.items);
        if (p.next === undefined) return out;
        before = p.next;
      }
    },
    match: (kind: EntityKind, definition: Definition) => ask('entity.match', { kind, definition }),
    create: (kind: EntityKind, definition: Definition, note: string) => ask('entity.create', { kind, definition, note }),
    publish: (kind: EntityKind, name: string, expectedRevision: number, definition: Definition, note: string) => ask('entity.publish', { kind, name, expectedRevision, definition, note }),
  };
}

/**
 * How a project's copy stands against the Library, in words (state = glyph + word). A changed copy
 * names the Library version it came from when that Library holds the recorded content (`base`).
 */
export type Standing =
  | { state: 'new' | 'current'; word: string }
  | { state: 'behind'; word: string; latest: number }
  | { state: 'changed'; word: string; latest: number; base?: number };

/**
 * From `entity.match`: not in the Library, up to date, an older version, or changed in this project.
 * `base` is the Library version this copy came from, when it is known and recognised there.
 */
export function standingOf(m: Pick<EntityMatch, 'latest' | 'version'>, base?: number): Standing {
  if (m.latest === undefined) return { state: 'new', word: 'Not in the Library' };
  if (m.version === m.latest) return { state: 'current', word: 'Up to date' };
  if (m.version !== undefined) return { state: 'behind', word: `v${String(m.latest)} available`, latest: m.latest };
  return base === undefined ? { state: 'changed', word: 'Changed here', latest: m.latest } : { state: 'changed', word: `Copy of Library v${String(base)} · changed here`, latest: m.latest, base };
}

/**
 * How a copy stands, asking the Library: its match, and for a changed copy with a recorded base,
 * which of the entity's versions holds that content. A base whose content the Library does not
 * hold (a file from another machine) is not named: the copy is "Changed here".
 */
export async function standingFor(c: Pick<LibraryClient, 'match' | 'versions'>, kind: EntityKind, definition: Definition, base: LibraryBase | undefined): Promise<Standing> {
  const m = await c.match(kind, definition);
  if (m.latest === undefined || m.version !== undefined || base === undefined) return standingOf(m);
  const held = (await c.versions(kind, definition.name)).find((v) => v.hash === base.hash);
  return standingOf(m, held?.version);
}

/**
 * Save a project's copy to the Library: a new entity when no live one has its name, else its next
 * version (naming the revision read). Answers the version it now is and that version's content
 * hash, which the project records as where the copy came from; an unchanged copy is not sent.
 */
export async function saveToLibrary(c: Pick<LibraryClient, 'match' | 'get' | 'create' | 'publish'>, kind: EntityKind, definition: Definition, note: string): Promise<LibraryBase> {
  const m = await c.match(kind, definition);
  if (m.latest === undefined) {
    const made = await c.create(kind, definition, note);
    return { version: made.latest, hash: made.hash };
  }
  if (m.version === m.latest) return { version: m.latest, hash: m.hash };
  const live = await c.get(kind, definition.name);
  const v = await c.publish(kind, definition.name, live.revision, definition, note);
  return { version: v.version, hash: v.hash };
}

let shared: LibraryClient | undefined;
/** The app's one Library client. */
export const library = (): LibraryClient => (shared ??= libraryClient());
