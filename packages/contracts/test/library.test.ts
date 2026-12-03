/** The Library contract, library/1.0 (docs/library-spec.md §2): what it accepts and what it answers. */
import { describe, expect, it } from 'vitest';
import {
  CreateEntity,
  Definition,
  ENTITY_KINDS,
  EntityName,
  LIBRARY_LIMITS,
  LibraryAnswers,
  LibraryCommands,
  LibraryEvent,
  LibraryQueries,
  isLibraryCommand,
  isLibraryQuery,
} from '../src/index.js';

const hash = `sha256:${'a'.repeat(64)}`;

describe('library/1.0', () => {
  it('every request type is a command or a query, never both, and each has an answer (LIB62)', () => {
    const commands = Object.keys(LibraryCommands);
    const queries = Object.keys(LibraryQueries);
    expect(commands.filter((c) => queries.includes(c))).toEqual([]);
    expect(Object.keys(LibraryAnswers).sort()).toEqual([...commands, ...queries].sort());
    for (const c of commands) expect([isLibraryCommand(c), isLibraryQuery(c)]).toEqual([true, false]);
    for (const q of queries) expect([isLibraryCommand(q), isLibraryQuery(q)]).toEqual([false, true]);
    expect(isLibraryCommand('toString')).toBe(false);
    expect(isLibraryQuery('constructor')).toBe(false);
  });

  it('a definition keeps every field it is sent; only its name is proven (LIB63)', () => {
    const d = { name: 'planner', description: 'Plans', model: 'opus', anything: { nested: [1] } };
    expect(Definition.parse(d)).toEqual(d);
    expect(Definition.safeParse({ description: 'no name' }).success).toBe(false);
    expect(Definition.safeParse([]).success).toBe(false);
    expect(CreateEntity.safeParse({ kind: 'agent', definition: d, note: '', more: 1 }).success).toBe(false);
  });

  it('kinds are the six collections of a document library; names keep the library form (LIB64)', () => {
    expect(ENTITY_KINDS).toEqual(['agent', 'skill', 'plugin', 'rule', 'artifact', 'script']);
    for (const ok of ['a', 'plan-2', `a${'b'.repeat(47)}`]) expect(EntityName.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['', '2a', '-a', 'A', 'a_b', 'a b', `a${'b'.repeat(48)}`]) expect(EntityName.safeParse(bad).success, bad).toBe(false);
  });

  it('searches are bounded: words, hits and a default (LIB65, L14)', () => {
    const q = LibraryQueries['find.workflows'];
    expect(q.parse({ query: '  fix a flaky test ' })).toEqual({ query: 'fix a flaky test', limit: 20 });
    expect(q.safeParse({ query: 'x'.repeat(LIBRARY_LIMITS.queryChars + 1) }).success).toBe(false);
    expect(q.safeParse({ query: 'x', limit: LIBRARY_LIMITS.hits + 1 }).success).toBe(false);
    const a = LibraryAnswers['find.workflows'];
    expect(a.safeParse({ items: [], searched: 0, complete: true }).success).toBe(true);
    expect(a.safeParse({ items: [], searched: LIBRARY_LIMITS.catalogProjects + 1, complete: false }).success).toBe(false);
  });

  it('events are past tense facts of one stream (LIB66)', () => {
    const e = { id: 'e1', v: 1, at: '2026-12-02T09:00:00.000Z', stream: 'library', seq: 1, type: 'EntityPublished', body: { kind: 'agent', name: 'planner', revision: 2, version: 2, hash } };
    expect(LibraryEvent.parse(e)).toEqual(e);
    expect(LibraryEvent.safeParse({ ...e, stream: 'registry' }).success).toBe(false);
    expect(LibraryEvent.safeParse({ ...e, seq: 0 }).success).toBe(false);
    expect(LibraryEvent.safeParse({ ...e, type: 'EntityDeleted' }).success).toBe(false);
    expect(LibraryEvent.safeParse({ ...e, body: { ...e.body, kind: 'model' } }).success).toBe(false);
  });
});
