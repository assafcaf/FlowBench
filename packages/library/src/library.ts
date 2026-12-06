/**
 * The Library service (docs/library-spec.md): the shared agents, skills, plugins, rules, artifact
 * types and scripts every project can use, each with frozen versions, kept in the Library's own
 * store, and Find over them and over every project's workflows. Clients reach it only through the
 * `library/1.0` contract (ADR-0003), here as one call, `handle(request)`, that the Gateway mounts.
 *
 * Every request is proven before anything reads it (R4): the envelope, then the body by the schema
 * of its type. A command needs an idempotency key, and changes an entity only from the revision its
 * caller read (L12). Time and ids come from outside (`now`, `newId`), so tests decide them.
 */
import {
  CreateEntity,
  LIBRARY_CONTRACT,
  LIBRARY_LIMITS,
  LIBRARY_SERVICE,
  LIBRARY_STREAM,
  LibraryCommands,
  LibraryQueries,
  PublishEntity,
  RequestEnvelope,
  RetireEntity,
  fail,
  isLibraryCommand,
  isLibraryQuery,
  issuesText,
  ok,
  readiness,
  welcome,
  type Definition,
  type EntityKind,
  type EntitySummary,
  type EntityVersionSummary,
  type Hello,
  type HelloAnswer,
  type LibraryAnswer,
  type LibraryCommandType,
  type LibraryQueryType,
  type Probe,
  type Readiness,
  type Result,
} from '@flowbench/contracts';
import type { z } from 'zod';
import { REQUEST_BOUNDS, canonicalOf, hashText, type Canonical } from './canonical.js';
import { findEntities } from './find.js';
import { PortFault, judged, ranked, readCatalog, type Catalog, type Judge, type Ranker } from './ports.js';
import type { EntityRow, LibraryStore, VersionHead, VersionRow, Write } from './store.js';

export interface LibraryOptions {
  store: LibraryStore;
  judge: Judge;
  catalog: Catalog;
  ranker: Ranker;
  /** The time now, as ISO 8601 in UTC with milliseconds (`new Date().toISOString()`). */
  now: () => string;
  /** A new unique id for an event. */
  newId: () => string;
  /** Every failure that is not the caller's: a store that does not answer, a port that broke its contract. Required, so none is lost. */
  onError: (error: Error) => void;
  /** The Library's own version, for readiness (the package version). */
  version: string;
}

type Failure = { ok: false; error: ReturnType<typeof fail>['error'] };
type Body<S extends z.ZodType> = z.infer<S>;

/** Something the Library relies on did not hold (its own store's rows, a hash): loud and named (R6). */
/** L7: an idempotency key and its answer are kept this many days, as the engine's (P11); a client retries within minutes. */
export const KEY_DAYS = 7;
const KEY_MS = KEY_DAYS * 24 * 60 * 60 * 1000;

/** The oldest answer a command asked at `at` may still replay: `KEY_DAYS` before it. `at` comes from `now()`, which must be ISO 8601. */
export function keptSince(at: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) throw new LibraryFault(`now() gave "${at}", which is not an ISO 8601 time.`);
  return new Date(ms - KEY_MS).toISOString();
}

export class LibraryFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LibraryFault';
  }
}

/** A command's context: who acted and the key it is kept under. */
interface Act {
  type: LibraryCommandType;
  key: string;
  requestHash: string;
  by: string;
  at: string;
}

const KIND_WORD: Record<EntityKind, string> = { agent: 'agent', skill: 'skill', plugin: 'plugin', rule: 'rule', artifact: 'artifact type', script: 'script' };

/** What a list shows of a definition: its `description`, else its `text` (a rule), cut at L5. */
export function descriptionOf(d: Definition): string {
  const v = typeof d['description'] === 'string' ? d['description'] : typeof d['text'] === 'string' ? d['text'] : '';
  const t = v.trim().replace(/\s+/g, ' ');
  return t.length <= LIBRARY_LIMITS.descriptionChars ? t : `${t.slice(0, LIBRARY_LIMITS.descriptionChars - 1)}…`;
}

export const summaryOf = (e: EntityRow): EntitySummary => ({ kind: e.kind, name: e.name, description: e.description, revision: e.revision, latest: e.latest, hash: e.latestHash, createdAt: e.createdAt, updatedAt: e.updatedAt });

const headOf = (v: VersionHead): EntityVersionSummary => ({ kind: v.kind, name: v.name, version: v.version, hash: v.hash, note: v.note, publishedAt: v.publishedAt, by: v.by, judge: v.judge });

export class Library {
  constructor(private readonly o: LibraryOptions) {}

  /** The hello every client sends first: the same major, at a minor no newer than the Library's, is accepted (ADR-0003). */
  hello(h: Hello): HelloAnswer {
    return welcome(h, LIBRARY_CONTRACT);
  }

  /** `/readyz`: ready when the store answers. */
  async ready(): Promise<Result<Readiness>> {
    let probe: Probe;
    try {
      probe = await this.o.store.check();
    } catch (e) {
      probe = { name: 'database', ok: false, reason: `The Library database does not answer: ${errorOf(e).message}` };
    }
    return readiness(LIBRARY_SERVICE, this.o.version, [probe], [LIBRARY_CONTRACT]);
  }

  /**
   * One request, command or query. The answer is the contract's answer for its type
   * (`LibraryAnswers`), or a ServiceError that says what is wrong and how to fix it.
   */
  async handle(raw: unknown): Promise<Result<unknown>> {
    try {
      return await this.dispatch(raw);
    } catch (e) {
      const error = errorOf(e);
      this.o.onError(error);
      if (e instanceof PortFault) return fail('unavailable', `${error.message} Nothing was changed.`);
      return fail('unavailable', 'The Library could not reach its database. Nothing was changed. Try again; if it keeps failing, the Library is not ready (see /readyz).');
    }
  }

  private async dispatch(raw: unknown): Promise<Result<unknown>> {
    const env = RequestEnvelope.safeParse(raw);
    if (!env.success) return fail('invalid', `The request is not a FlowBench request: ${issuesText(env.error.issues)}.`);
    const r = env.data;
    if (r.v !== 1) return fail('incompatible', `"${r.type}" is version 1 in ${LIBRARY_CONTRACT}; this request is version ${String(r.v)}. Update the older one.`);
    if (isLibraryQuery(r.type)) return this.query(r.type, r.body);
    if (!isLibraryCommand(r.type)) return fail('invalid', `The Library does not know the request "${r.type}". It knows ${[...Object.keys(LibraryCommands), ...Object.keys(LibraryQueries)].join(', ')}.`);
    switch (r.type) {
      case 'entity.create':
        return this.command(r, r.type, CreateEntity, (act, b) => this.create(act, b));
      case 'entity.publish':
        return this.command(r, r.type, PublishEntity, (act, b) => this.publish(act, b));
      case 'entity.retire':
        return this.command(r, r.type, RetireEntity, (act, b) => this.retire(act, b));
    }
  }

  /** Prove a command, then do it once: the body by its schema, the key present, and a key used before answered from what it answered then (L7). */
  private async command<S extends z.ZodType>(r: RequestEnvelope, type: LibraryCommandType, schema: S, then: (act: Act, body: z.infer<S>) => Promise<Result<unknown>>): Promise<Result<unknown>> {
    const body = schema.safeParse(r.body);
    if (!body.success) return fail('invalid', `${type}: ${issuesText(body.error.issues)}.`);
    if (r.idempotencyKey === undefined) return fail('invalid', `${type} changes state, so it needs an idempotencyKey: the same key twice does it once.`);
    const request = canonicalOf(body.data, '', REQUEST_BOUNDS);
    if (!request.ok) return fail('invalid', `${type}: ${request.where} ${request.problem}.`);
    const act: Act = { type, key: r.idempotencyKey, requestHash: hashText(`${type}\n${request.value.hash}`), by: r.by.person ?? r.by.client, at: this.o.now() };
    const kept = await this.o.store.recall(act.key, keptSince(act.at));
    if (kept !== undefined) return this.replayed(act, kept.requestHash, kept.answer);
    return then(act, body.data);
  }

  /* ─────────── commands ─────────── */

  private async create(act: Act, b: Body<typeof CreateEntity>): Promise<Result<unknown>> {
    const checked = await this.definitionOf(act.type, b.kind, b.definition);
    if (!checked.ok) return checked;
    const name = b.definition.name;
    if ((await this.o.store.entity(b.kind, name)) !== undefined) return taken(b.kind, name);
    const entity: EntityRow = { kind: b.kind, name, description: descriptionOf(b.definition), revision: 1, latest: 1, latestHash: checked.value.hash, createdAt: act.at, updatedAt: act.at, retiredAt: null };
    const version = this.versionRow(entity, b.definition, checked.value, b.note, act);
    return this.write(act, summaryOf(entity), {
      expected: 'new',
      entity,
      version: { row: version, text: checked.value.text },
      event: { ...this.eventBase(), at: act.at, type: 'EntityCreated', body: { kind: b.kind, name, revision: 1, version: 1, hash: checked.value.hash } },
    });
  }

  private async publish(act: Act, b: Body<typeof PublishEntity>): Promise<Result<unknown>> {
    if (b.definition.name !== b.name) return fail('invalid', `entity.publish: definition.name is "${b.definition.name}", but this publishes the ${KIND_WORD[b.kind]} "${b.name}". A name never changes: create a new ${KIND_WORD[b.kind]} for a new name.`);
    const checked = await this.definitionOf(act.type, b.kind, b.definition);
    if (!checked.ok) return checked;
    const e = await this.live(b.kind, b.name, b.expectedRevision);
    if (!e.ok) return e;
    const was = e.value;
    if (checked.value.hash === was.latestHash) return fail('refused', `v${String(was.latest)} of the ${KIND_WORD[b.kind]} ${b.name} already holds this definition. Change something first.`);
    const n = was.latest + 1;
    if (n > LIBRARY_LIMITS.versions) return fail('refused', `The ${KIND_WORD[b.kind]} ${b.name} holds ${String(LIBRARY_LIMITS.versions)} versions, the most one entity may hold. Create a new ${KIND_WORD[b.kind]} from this definition.`);
    const entity: EntityRow = { ...was, description: descriptionOf(b.definition), revision: was.revision + 1, latest: n, latestHash: checked.value.hash, updatedAt: act.at };
    const version = this.versionRow(entity, b.definition, checked.value, b.note, act);
    return this.write(act, headOf(version), {
      expected: was.revision,
      entity,
      version: { row: version, text: checked.value.text },
      event: { ...this.eventBase(), at: act.at, type: 'EntityPublished', body: { kind: b.kind, name: b.name, revision: entity.revision, version: n, hash: checked.value.hash } },
    });
  }

  private async retire(act: Act, b: Body<typeof RetireEntity>): Promise<Result<unknown>> {
    const e = await this.live(b.kind, b.name, b.expectedRevision);
    if (!e.ok) return e;
    const entity: EntityRow = { ...e.value, revision: e.value.revision + 1, updatedAt: act.at, retiredAt: act.at };
    const answer: LibraryAnswer<'entity.retire'> = { kind: b.kind, name: b.name, revision: entity.revision };
    return this.write(act, answer, { expected: e.value.revision, entity, event: { ...this.eventBase(), at: act.at, type: 'EntityRetired', body: { kind: b.kind, name: b.name, revision: entity.revision } } });
  }

  /* ─────────── queries ─────────── */

  private async query(type: LibraryQueryType, raw: unknown): Promise<Result<unknown>> {
    const s = this.o.store;
    switch (type) {
      case 'entity.list': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const rows = await s.entities(b.data.kind, b.data.after, b.data.limit + 1);
        return ok(page(rows.map(summaryOf), b.data.limit, (x) => x.name));
      }
      case 'entity.get': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const e = await this.live(b.data.kind, b.data.name);
        if (!e.ok) return e;
        const v = await this.mustVersion(e.value, e.value.latest);
        if (v.hash !== e.value.latestHash) throw new LibraryFault(`The ${e.value.kind} ${e.value.name} says its newest version hashes to ${e.value.latestHash}, but v${String(v.version)} hashes to ${v.hash}.`);
        const answer: LibraryAnswer<'entity.get'> = { ...summaryOf(e.value), definition: v.definition };
        return ok(answer);
      }
      case 'entity.versions': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const e = await this.known(b.data.kind, b.data.name);
        if (!e.ok) return e;
        const rows = await s.versions(b.data.kind, b.data.name, b.data.before, b.data.limit + 1);
        return ok(page(rows.map(headOf), b.data.limit, (x) => x.version));
      }
      case 'entity.version': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const e = await this.known(b.data.kind, b.data.name);
        if (!e.ok) return e;
        const v = await s.version(b.data.kind, b.data.name, b.data.version);
        if (v === undefined) return fail('not_found', `The ${KIND_WORD[b.data.kind]} ${b.data.name} has no v${String(b.data.version)}; its newest is v${String(e.value.latest)}.`);
        const answer: LibraryAnswer<'entity.version'> = { ...headOf(v), definition: v.definition };
        return ok(answer);
      }
      case 'entity.match': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const c = canonicalOf(b.data.definition, 'definition');
        if (!c.ok) return fail('invalid', `entity.match: ${c.where} ${c.problem}.`);
        const { kind } = b.data;
        const { name } = b.data.definition;
        const e = await s.entity(kind, name);
        const answer: LibraryAnswer<'entity.match'> = { kind, name, hash: c.value.hash };
        if (e === undefined || e.retiredAt !== null) return ok(answer);
        const version = await s.versionWithHash(kind, name, c.value.hash);
        return ok({ ...answer, latest: e.latest, ...(version === undefined ? {} : { version }) });
      }
      case 'find.entities': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const rows = await s.live(b.data.kind, LIBRARY_LIMITS.entities);
        const answer: LibraryAnswer<'find.entities'> = { items: findEntities(b.data.query, rows.map(summaryOf), b.data.limit) };
        return ok(answer);
      }
      case 'find.workflows': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const { candidates, complete } = await readCatalog(this.o.catalog, b.data.project);
        const hits = candidates.length === 0 ? [] : await ranked(this.o.ranker, b.data.query, candidates, b.data.limit);
        const byProject = new Map(candidates.map((c) => [c.project, c]));
        const items = hits.map((h) => {
          const c = byProject.get(h.project);
          if (c === undefined) throw new LibraryFault(`A ranked hit names ${h.project}, which ranked() proved was searched.`);
          return { project: h.project, projectName: c.projectName, version: c.version, workflow: h.workflow, name: h.name, score: h.score, coverage: h.coverage, reasons: h.reasons };
        });
        const answer: LibraryAnswer<'find.workflows'> = { items, searched: candidates.length, complete };
        return ok(answer);
      }
      case 'events.read': {
        const b = LibraryQueries[type].safeParse(raw);
        if (!b.success) return badQuery(type, b.error);
        const items = await s.events(b.data.after, b.data.limit);
        const answer: LibraryAnswer<'events.read'> = { items, last: items.at(-1)?.seq ?? b.data.after };
        return ok(answer);
      }
    }
  }

  /* ─────────── parts ─────────── */

  /** A definition a command carries: JSON within its bounds (L1), and a valid entity of its kind by the Judge. */
  private async definitionOf(type: LibraryCommandType, kind: EntityKind, d: Definition): Promise<Result<Canonical>> {
    const c = canonicalOf(d, 'definition');
    if (!c.ok) return fail('invalid', `${type}: ${c.where} ${c.problem}.`);
    const verdict = await judged(this.o.judge, kind, d);
    if (!verdict.ok) {
      const [first] = verdict.problems;
      return fail('invalid', `${type}: the ${KIND_WORD[kind]} ${d.name} is not valid. ${first.where === undefined ? '' : `${first.where}: `}${first.message}${verdict.problems.length > 1 ? ` (and ${String(verdict.problems.length - 1)} more)` : ''}`, { problems: verdict.problems });
    }
    return ok(c.value);
  }

  /** An entity, live or retired: its versions stay readable (L8). */
  private async known(kind: EntityKind, name: string): Promise<Result<EntityRow>> {
    const e = await this.o.store.entity(kind, name);
    return e === undefined ? missing(kind, name) : ok(e);
  }

  /** A live entity; with `expected`, also at that revision. */
  private async live(kind: EntityKind, name: string, expected?: number): Promise<Result<EntityRow>> {
    const e = await this.o.store.entity(kind, name);
    if (e === undefined) return missing(kind, name);
    if (e.retiredAt !== null) return fail('not_found', `The ${KIND_WORD[kind]} ${name} was retired on ${e.retiredAt}.`);
    if (expected !== undefined && expected !== e.revision) return stale(kind, name, expected, e.revision);
    return ok(e);
  }

  private async mustVersion(e: EntityRow, version: number): Promise<VersionRow> {
    const v = await this.o.store.version(e.kind, e.name, version);
    if (v === undefined) throw new LibraryFault(`The ${e.kind} ${e.name} says its newest is v${String(version)}, which the store does not hold.`);
    return v;
  }

  private versionRow(e: EntityRow, definition: Definition, c: Canonical, note: string, act: Act): VersionRow {
    return { kind: e.kind, name: e.name, version: e.latest, hash: c.hash, note, publishedAt: act.at, by: act.by, judge: this.o.judge.judge, definition };
  }

  /** What every event starts with. */
  private eventBase(): { id: string; v: 1; stream: typeof LIBRARY_STREAM } {
    return { id: this.o.newId(), v: 1, stream: LIBRARY_STREAM };
  }

  private async write(act: Act, answer: unknown, change: Omit<Write, 'key' | 'requestHash' | 'answer' | 'at' | 'since'>): Promise<Result<unknown>> {
    const out = await this.o.store.write({ ...change, key: act.key, requestHash: act.requestHash, answer, at: act.at, since: keptSince(act.at) });
    switch (out.kind) {
      case 'written':
        return ok(answer);
      case 'replay':
        return this.replayed(act, out.recalled.requestHash, out.recalled.answer);
      case 'taken':
        return taken(change.entity.kind, change.entity.name);
      case 'full':
        return fail('refused', `The Library holds ${String(LIBRARY_LIMITS.entities)} entities, the most it may hold. Retired ones count, since their names are never reused.`);
      case 'stale':
        return stale(change.entity.kind, change.entity.name, change.expected === 'new' ? 0 : change.expected, out.revision);
    }
  }

  /** The same key again: the first answer when it is the same request, else a refusal (L7). */
  private replayed(act: Act, requestHash: string, answer: unknown): Result<unknown> {
    if (requestHash !== act.requestHash) return fail('refused', `The idempotency key "${act.key}" was used for a different request. Use a new key for a new request.`);
    return ok(answer);
  }
}

/* ─────────── refusals, said plainly ─────────── */

function badQuery(type: string, e: z.ZodError): Failure {
  return fail('invalid', `${type}: ${issuesText(e.issues)}.`);
}

function missing(kind: EntityKind, name: string): Failure {
  return fail('not_found', `There is no ${KIND_WORD[kind]} ${name} in the Library.`);
}

function taken(kind: EntityKind, name: string): Failure {
  return fail('refused', `The Library has a ${KIND_WORD[kind]} named ${name} already (names are never reused, even after one is retired). Publish a new version of it, or pick another name.`);
}

function stale(kind: EntityKind, name: string, expected: number, now: number): Failure {
  return fail('conflict', `The ${KIND_WORD[kind]} ${name} changed since you read it: you read revision ${String(expected)}, it is now at ${String(now)}. Read it again, then make your change.`, { revision: now });
}

/** A page: at most `limit` items, and `next` when the store gave one more (it is asked for limit + 1). */
function page<T, C>(rows: T[], limit: number, cursor: (x: T) => C): { items: T[]; next?: C } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return rows.length > limit && last !== undefined ? { items, next: cursor(last) } : { items };
}

function errorOf(e: unknown): Error {
  return e instanceof Error ? e : new Error(`A value that is not an Error was thrown: ${String(e)}`);
}
