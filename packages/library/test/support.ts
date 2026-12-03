/**
 * What the Library's tests share: real Library entities from examples/dogfood, a Judge that refuses
 * a definition whose description starts with "broken", a catalog and a ranker the test decides, a
 * clock and ids the test decides, and request envelopes.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LibraryAnswers, LibraryQueries, WorkflowDocument, type CatalogEntry, type Definition, type EntityKind, type LibraryRequestType, type Result } from '@flowbench/contracts';
import { expect } from 'vitest';
import type { z } from 'zod';
import { Library, SqliteLibraryStore, canonicalOf, type Candidate, type Catalog, type Judge, type LibraryStore, type Ranker } from '../src/index.js';

const example = (name: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../examples/dogfood/${name}.workflow.json`, import.meta.url)), 'utf8'));

/** A real workflow document, freshly read. */
export function doc(name: 'mini' | 'feature' | 'copies' | 'stress' = 'feature'): WorkflowDocument {
  return WorkflowDocument.parse(example(name));
}

const COLLECTION: Record<EntityKind, string> = { agent: 'agents', skill: 'skills', plugin: 'plugins', rule: 'rules', artifact: 'artifacts', script: 'scripts' };

/** A real Library entity of `kind` from the feature example, freshly read (a test may change its copy). */
export function entity(kind: EntityKind, name: string): Definition {
  const list = doc('feature').library[COLLECTION[kind]];
  if (!Array.isArray(list)) throw new Error(`The feature example has no ${kind}s.`);
  const found: unknown = list.find((e: unknown) => typeof e === 'object' && e !== null && 'name' in e && e.name === name);
  if (found === undefined) throw new Error(`The feature example has no ${kind} ${name}.`);
  return found as Definition;
}

/** A plugin definition (the dogfood examples carry none). */
export function plugin(name = 'jira', description = 'Find, create and move Jira issues'): Definition {
  return { name, description, servers: [{ name, transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp' }], provides: ['tracker'] };
}

/** The definition with one visible change. */
export function changed(d: Definition, description: string): Definition {
  return { ...d, description };
}

/** A judge for tests: a definition whose description starts with "broken" is refused, with as many problems as `problems` says. */
export function testJudge(problems = 1): Judge & { calls: number } {
  const j = {
    judge: 'test judge 1.0',
    calls: 0,
    check(_kind: EntityKind, d: Definition): Promise<unknown> {
      j.calls++;
      const description = d['description'];
      if (typeof description === 'string' && description.startsWith('broken'))
        return Promise.resolve({ ok: false, problems: Array.from({ length: problems }, (_, i) => ({ message: `Problem ${String(i + 1)}.`, ...(i === 0 ? { where: 'model' } : {}) })) });
      return Promise.resolve({ ok: true });
    },
  };
  return j;
}

/** A catalog of `entries`, paged as the Registry pages it; it counts the pages read. */
export function catalogOf(entries: CatalogEntry[]): Catalog & { pages: number } {
  const sorted = [...entries].sort((a, b) => (a.project < b.project ? -1 : 1));
  const c = {
    pages: 0,
    page(after: string | undefined, limit: number): Promise<unknown> {
      c.pages++;
      const rest = sorted.filter((e) => after === undefined || e.project > after);
      const items = rest.slice(0, limit);
      const last = items.at(-1);
      return Promise.resolve(rest.length > limit && last !== undefined ? { items, next: last.project } : { items });
    },
  };
  return c;
}

export function catalogEntry(project: string, name = project, d: WorkflowDocument = doc('feature'), version = 1): CatalogEntry {
  return { project, name, version, hash: `sha256:${'a'.repeat(64)}`, runnable: true, doc: d };
}

/** A ranker for tests: every workflow whose name or project holds the query, score 1, in candidate order. */
export function testRanker(): Ranker & { asked: Array<{ query: string; projects: string[]; limit: number }> } {
  const r = {
    ranker: 'test ranker 1.0',
    asked: [] as Array<{ query: string; projects: string[]; limit: number }>,
    rank(query: string, candidates: readonly Candidate[], limit: number): Promise<unknown> {
      r.asked.push({ query, projects: candidates.map((c) => c.project), limit });
      const q = query.toLowerCase();
      const hits = [];
      for (const c of candidates)
        for (const w of c.doc.workflows) {
          if (typeof w !== 'object' || w === null || !('id' in w) || !('name' in w) || typeof w.id !== 'string' || typeof w.name !== 'string') continue;
          if (w.name.toLowerCase().includes(q) || c.project.includes(q)) hits.push({ project: c.project, workflow: w.id, name: w.name, score: 1, coverage: 1, reasons: [{ label: 'Name', marks: [w.name] }] });
        }
      return Promise.resolve(hits.slice(0, limit));
    },
  };
  return r;
}

/** A clock that moves one second per reading, from 2026-12-02 09:00 UTC. */
export function clock(): () => string {
  let t = Date.UTC(2026, 11, 2, 9, 0, 0);
  return () => {
    const at = new Date(t).toISOString();
    t += 1000;
    return at;
  };
}

export function ids(prefix = 'e'): () => string {
  let n = 0;
  return () => `${prefix}${String(++n)}`;
}

export interface Rig {
  library: Library;
  store: LibraryStore;
  judge: ReturnType<typeof testJudge>;
  ranker: ReturnType<typeof testRanker>;
  catalog: Catalog;
  errors: Error[];
  /** Send a request; its answer is proven against the contract when it succeeds. */
  send: <T extends LibraryRequestType>(type: T, body: unknown, more?: { key?: string; person?: string }) => Promise<Result<z.infer<(typeof LibraryAnswers)[T]>>>;
  /** Send and expect success: the proven answer. */
  must: <T extends LibraryRequestType>(type: T, body: unknown, more?: { key?: string; person?: string }) => Promise<z.infer<(typeof LibraryAnswers)[T]>>;
}

let keys = 0;

export function rig(o: { store?: LibraryStore; judge?: ReturnType<typeof testJudge>; catalog?: Catalog; ranker?: ReturnType<typeof testRanker>; ids?: string; now?: () => string } = {}): Rig {
  const store = o.store ?? new SqliteLibraryStore(':memory:');
  const judge = o.judge ?? testJudge();
  const catalog = o.catalog ?? catalogOf([]);
  const ranker = o.ranker ?? testRanker();
  const errors: Error[] = [];
  const library = new Library({ store, judge, catalog, ranker, now: o.now ?? clock(), newId: ids(o.ids), onError: (e) => errors.push(e), version: '0.1.0' });
  const send: Rig['send'] = async (type, body, more = {}) => {
    const r = await library.handle(envelope(type, body, more));
    if (!r.ok) return r;
    const answer = LibraryAnswers[type].safeParse(r.value);
    expect(answer.success, answer.success ? '' : `${type} answered outside its contract: ${answer.error.message}`).toBe(true);
    if (!answer.success) throw answer.error;
    return { ok: true, value: answer.data as z.infer<(typeof LibraryAnswers)[typeof type]> };
  };
  const must: Rig['must'] = async (type, body, more) => {
    const r = await send(type, body, more);
    if (!r.ok) throw new Error(`${type} was refused: ${r.error.code}: ${r.error.message}`);
    return r.value;
  };
  return { library, store, judge, ranker, catalog, errors, send, must };
}

/** A request envelope. Commands get a fresh idempotency key unless one is given. */
export function envelope(type: string, body: unknown, more: { key?: string; person?: string } = {}): Record<string, unknown> {
  const command = !Object.hasOwn(LibraryQueries, type);
  return {
    id: `r${String(++keys)}`,
    type,
    v: 1,
    at: '2026-12-02T09:00:00.000Z',
    by: { client: 'test', ...(more.person === undefined ? {} : { person: more.person }) },
    ...(command ? { idempotencyKey: more.key ?? `k${String(keys)}` } : {}),
    body,
  };
}

/** The hash the Library gives a definition. */
export function hashOf(d: unknown): string {
  const c = canonicalOf(d);
  if (!c.ok) throw new Error(`${c.where} ${c.problem}`);
  return c.value.hash;
}

/** A refusal's error, or a thrown failure when it was answered. */
export async function refused(p: Promise<{ ok: true } | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } }>): Promise<{ code: string; message: string; details?: Record<string, unknown> }> {
  const r = await p;
  if (r.ok) throw new Error('expected a refusal, got an answer');
  return r.error;
}
