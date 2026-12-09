/**
 * The Library contract, `library/1.0` (docs/library-spec.md): what every client and service may ask
 * the Library, and what it answers. The Library keeps the shared building blocks every project can
 * use: agents, skills, plugins, rules, artifact types and scripts. Each one is an entity, named
 * once per kind, with frozen versions v1, v2, … . It also answers Find: the Library's own entities,
 * and the workflows of every project, which it reads from the Registry's catalog.
 *
 * A project does not point at the Library while it runs: it carries a copy of each entity it uses
 * in its own document (`library`), so a published version is whole and frozen on its own (ADR-0015).
 * The Library is where those copies come from and go back to.
 *
 * Every body here is proven at the boundary (R4) by the Library, and every answer can be proven by
 * the client with the schema in `LibraryAnswers`.
 */
import { z } from 'zod';
import { DocHash, Instant, ProjectId, Revision } from './registry.js';
import { VERSIONS } from './versions.gen.js';

/** The contract this file defines (ADR-0003: a minor only adds, a major breaks). */
// The version is worked out from changes/library/ (one file per change, ADR-0055 item 7); that folder is its history.
export const LIBRARY_CONTRACT = VERSIONS.library;
/** The service name in a hello. */
export const LIBRARY_SERVICE = 'library';
/** The one event stream the Library writes: every change of every entity, in one order (L13). */
export const LIBRARY_STREAM = 'library';

/**
 * The bounds the Library is proven against (rule R5; each is an assumption in docs/assumptions.md).
 * Reaching one is a refusal that names it, never a silent cut.
 */
export const LIBRARY_LIMITS = {
  /** L1: one entity's definition, as JSON text in UTF-8 (an agent or skill with its files). */
  definitionBytes: 1024 * 1024,
  /** L1: how deep a definition's JSON may nest. */
  definitionDepth: 32,
  /** L2: items in one page of a list. */
  page: 100,
  /** L3: entities the Library may hold, live and retired, over every kind. */
  entities: 10_000,
  /** L3: versions one entity may hold. */
  versions: 10_000,
  /** L5: a version's note. */
  noteChars: 2_000,
  /** L5: the description an entity shows in a list, cut from its definition. */
  descriptionChars: 500,
  /** L6: problems named when a definition is refused, and the length of each. */
  problems: 50,
  problemChars: 2_000,
  /** L7: an idempotency key. */
  keyChars: 200,
  /** L14: the words of a search. */
  queryChars: 500,
  /** L14: hits one search answers. */
  hits: 50,
  /** L15: projects one workflow search reads from the Registry's catalog. */
  catalogProjects: 1_000,
} as const;

/** The page size when a list names none (L2). */
export const DEFAULT_LIBRARY_PAGE = 50;
/** The hits a search answers when it names no limit (L14). */
export const DEFAULT_HITS = 20;

/** The kinds of entity the Library keeps: the six collections of a workflow document's `library`. */
export const ENTITY_KINDS = ['agent', 'skill', 'plugin', 'rule', 'artifact', 'script'] as const;
export const EntityKind = z.enum(ENTITY_KINDS);
export type EntityKind = z.infer<typeof EntityKind>;

/**
 * An entity's name: what a workflow's blocks and other entities call it by. The same form as a
 * library name in a workflow document (`SLUG_RE` in @flowbench/schema): a lower-case letter, then
 * up to 47 lower-case letters, digits or dashes. One name per kind, never reused (L8).
 */
export const EntityName = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/, 'a name is a lower-case letter, then up to 47 lower-case letters, digits or dashes');
export type EntityName = z.infer<typeof EntityName>;

/** An entity version number: v1, v2, … with no gaps, never reused. */
export const EntityVersionNumber = z.number().int().min(1).max(LIBRARY_LIMITS.versions);

const Note = z.string().max(LIBRARY_LIMITS.noteChars);
const Limit = z.number().int().min(1).max(LIBRARY_LIMITS.page).default(DEFAULT_LIBRARY_PAGE);
const Hits = z.number().int().min(1).max(LIBRARY_LIMITS.hits).default(DEFAULT_HITS);
const Query = z.string().trim().min(1).max(LIBRARY_LIMITS.queryChars);

/**
 * An entity's definition as the Library proves it: an object with its `name`. The full shape of each
 * kind (an agent's model and tools, a plugin's servers …) and the rules every definition keeps (a
 * plugin holds no secret) are the Judge's (a port the composition root passes in), so the Library
 * keeps every field exactly as sent.
 */
export const Definition = z.looseObject({ name: EntityName });
export type Definition = z.infer<typeof Definition>;

/** Why a definition is refused: one finding of the Judge, in its words (L6). */
export const DefinitionProblem = z.strictObject({
  message: z.string().min(1).max(LIBRARY_LIMITS.problemChars),
  where: z.string().max(LIBRARY_LIMITS.problemChars).optional(),
});
export type DefinitionProblem = z.infer<typeof DefinitionProblem>;

/* ─────────── commands: they change state; each carries an idempotency key ─────────── */

/** Add an entity: `definition` becomes its v1. Its name is the definition's `name`. */
export const CreateEntity = z.strictObject({ kind: EntityKind, definition: Definition, note: Note });
/**
 * Freeze `definition` as the entity's next version, if nobody changed the entity since
 * `expectedRevision`. Its `name` must stay the entity's name. Refused when it equals the newest (L11).
 */
export const PublishEntity = z.strictObject({ kind: EntityKind, name: EntityName, expectedRevision: Revision, definition: Definition, note: Note });
/** Retire an entity (L8): it leaves every list and search, its name is never reused, and its versions are kept. */
export const RetireEntity = z.strictObject({ kind: EntityKind, name: EntityName, expectedRevision: Revision });

export const LibraryCommands = {
  'entity.create': CreateEntity,
  'entity.publish': PublishEntity,
  'entity.retire': RetireEntity,
} as const;
export type LibraryCommandType = keyof typeof LibraryCommands;

/* ─────────── queries: they change nothing ─────────── */

const OfEntity = z.strictObject({ kind: EntityKind, name: EntityName });

export const LibraryQueries = {
  /** Live entities of one kind in name order, a page at a time: `after` is the last name of the page before. */
  'entity.list': z.strictObject({ kind: EntityKind, after: EntityName.optional(), limit: Limit }),
  /** A live entity with its newest definition. */
  'entity.get': OfEntity,
  /** An entity's versions newest first: `before` is the last number of the page before. */
  'entity.versions': z.strictObject({ kind: EntityKind, name: EntityName, before: EntityVersionNumber.optional(), limit: Limit }),
  /** One version of an entity, with its definition. A retired entity's versions are still read (L8). */
  'entity.version': z.strictObject({ kind: EntityKind, name: EntityName, version: EntityVersionNumber }),
  /**
   * Where a definition stands against the Library: whether an entity of its name is live, and which
   * version (if any) holds exactly this definition. How a project's copy says "up to date" or "changed here".
   */
  'entity.match': z.strictObject({ kind: EntityKind, definition: Definition }),
  /** Live entities whose name or description holds the words, best first (L14). */
  'find.entities': z.strictObject({ query: Query, kind: EntityKind.optional(), limit: Hits }),
  /** Workflows of every live project, or of one, at its newest version, that fit the words, best first (L14, L15). */
  'find.workflows': z.strictObject({ query: Query, project: ProjectId.optional(), limit: Hits }),
  /** The Library's events after `after` (0 = from the start), in order. */
  'events.read': z.strictObject({ after: z.number().int().min(0), limit: Limit }),
} as const;
export type LibraryQueryType = keyof typeof LibraryQueries;

/* ─────────── answers ─────────── */

export const EntitySummary = z.strictObject({
  kind: EntityKind,
  name: EntityName,
  /** The newest definition's `description` (a rule's `text`), cut at L5; empty when it has none. */
  description: z.string().max(LIBRARY_LIMITS.descriptionChars),
  revision: Revision,
  latest: EntityVersionNumber,
  /** The newest definition's identity: SHA-256 over its canonical JSON (L10). */
  hash: DocHash,
  createdAt: Instant,
  updatedAt: Instant,
});
export type EntitySummary = z.infer<typeof EntitySummary>;

export const EntityDetail = z.strictObject({ ...EntitySummary.shape, definition: Definition });
export type EntityDetail = z.infer<typeof EntityDetail>;

export const EntityVersionSummary = z.strictObject({
  kind: EntityKind,
  name: EntityName,
  version: EntityVersionNumber,
  hash: DocHash,
  note: Note,
  publishedAt: Instant,
  /** Who published it: the person when one acted, else the client. */
  by: z.string().min(1),
  /** The Judge that passed it, as the port names itself. */
  judge: z.string().min(1),
});
export type EntityVersionSummary = z.infer<typeof EntityVersionSummary>;

export const EntityVersion = z.strictObject({ ...EntityVersionSummary.shape, definition: Definition });
export type EntityVersion = z.infer<typeof EntityVersion>;

export const EntityMatch = z.strictObject({
  kind: EntityKind,
  name: EntityName,
  /** The definition's identity, as the Library hashes it. */
  hash: DocHash,
  /** The live entity's newest version; absent when no live entity has this name. */
  latest: EntityVersionNumber.optional(),
  /** The version of the live entity that holds exactly this definition; absent when none does. */
  version: EntityVersionNumber.optional(),
});
export type EntityMatch = z.infer<typeof EntityMatch>;

/** Where a search's words were found: a field, the words found there, and a short piece of its text. */
export const FindReason = z.strictObject({
  /** Where, in words: "Name", "Description", "Gate: Approve design". */
  label: z.string().min(1).max(200),
  /** A short window of the text around the match, when the label does not say it all. */
  snippet: z.string().max(400).optional(),
  /** The words that matched, as written there (for highlighting). */
  marks: z.array(z.string().min(1).max(100)).max(20),
});
export type FindReason = z.infer<typeof FindReason>;

export const EntityHit = z.strictObject({ ...EntitySummary.shape, score: z.number().positive(), reasons: z.array(FindReason).min(1).max(3) });
export type EntityHit = z.infer<typeof EntityHit>;

export const WorkflowHit = z.strictObject({
  project: ProjectId,
  /** The project's display name, as the Registry gave it. */
  projectName: z.string().min(1).max(200),
  /** The project version searched: its newest. */
  version: z.number().int().min(1),
  /** The workflow's id in that version's document. */
  workflow: z.string().min(1).max(200),
  /** The workflow's display name. */
  name: z.string().max(200),
  score: z.number().positive(),
  /** Share of the search's words found, from 0 to 1. */
  coverage: z.number().min(0).max(1),
  reasons: z.array(FindReason).max(3),
});
export type WorkflowHit = z.infer<typeof WorkflowHit>;

/** A page of a list. `next` is the cursor of the page after it (pass it as `after` or `before`); no `next`, no more. */
const pageOf = <T extends z.ZodType, C extends z.ZodType>(item: T, cursor: C) => z.strictObject({ items: z.array(item).max(LIBRARY_LIMITS.page), next: cursor.optional() });

/* ─────────── events: past tense, one stream, seq with no gaps ─────────── */

const EventBase = { id: z.string().min(1), v: z.literal(1), at: Instant, stream: z.literal(LIBRARY_STREAM), seq: z.number().int().min(1), causation: z.string().optional() };
const ev = <T extends string, B extends z.ZodRawShape>(type: T, body: B) => z.strictObject({ ...EventBase, type: z.literal(type), body: z.strictObject({ kind: EntityKind, name: EntityName, revision: Revision, ...body }) });

export const LibraryEvent = z.discriminatedUnion('type', [
  ev('EntityCreated', { version: EntityVersionNumber, hash: DocHash }),
  ev('EntityPublished', { version: EntityVersionNumber, hash: DocHash }),
  ev('EntityRetired', {}),
]);
export type LibraryEvent = z.infer<typeof LibraryEvent>;
export type LibraryEventType = LibraryEvent['type'];

/** What each request answers when it succeeds; a client proves the answer with it (R4). */
export const LibraryAnswers = {
  'entity.create': EntitySummary,
  'entity.publish': EntityVersionSummary,
  'entity.retire': z.strictObject({ kind: EntityKind, name: EntityName, revision: Revision }),
  'entity.list': pageOf(EntitySummary, EntityName),
  'entity.get': EntityDetail,
  'entity.versions': pageOf(EntityVersionSummary, EntityVersionNumber),
  'entity.version': EntityVersion,
  'entity.match': EntityMatch,
  'find.entities': z.strictObject({ items: z.array(EntityHit).max(LIBRARY_LIMITS.hits) }),
  'find.workflows': z.strictObject({
    items: z.array(WorkflowHit).max(LIBRARY_LIMITS.hits),
    /** Projects whose newest version was searched. */
    searched: z.number().int().min(0).max(LIBRARY_LIMITS.catalogProjects),
    /** False when the catalog holds more projects than one search reads (L15): the answer says so, never cuts silently. */
    complete: z.boolean(),
  }),
  'events.read': z.strictObject({ items: z.array(LibraryEvent).max(LIBRARY_LIMITS.page), last: z.number().int().min(0) }),
} as const satisfies Record<LibraryCommandType | LibraryQueryType, z.ZodType>;

export type LibraryRequestType = LibraryCommandType | LibraryQueryType;
export type LibraryAnswer<T extends LibraryRequestType> = z.infer<(typeof LibraryAnswers)[T]>;

export const isLibraryCommand = (type: string): type is LibraryCommandType => Object.hasOwn(LibraryCommands, type);
export const isLibraryQuery = (type: string): type is LibraryQueryType => Object.hasOwn(LibraryQueries, type);
