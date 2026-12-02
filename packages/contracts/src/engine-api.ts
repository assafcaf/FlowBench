/**
 * The engine service's API, `engine-api/1` (docs/engine-service-spec.md §3): how a client (the
 * Gateway) reaches the engine process over HTTP. The engine core's own contract (`engine/1`,
 * engine.ts) says what a command and an event are; this file says how they travel: a command in
 * an envelope with a required idempotency key, an answer, bounded pages, and stream frames.
 *
 * The command types are the engine's own (`EngineCommands`), never a second list: a command the
 * engine adds joins the API without an edit here.
 */
import { z } from 'zod';
import { Actor, type ErrorCode } from './envelope.js';
import { EngineCommands } from './engine.js';

export const ENGINE_API_CONTRACT = 'engine-api/1.0';
export const ENGINE_API_SERVICE = 'engine-api';

/** The header every request names its contract in, and the one that carries the service token. */
export const CONTRACT_HEADER = 'flowbench-contract';

/**
 * Bounds of the API (rule R5). Reaching one is a refusal that names it, never a silent cut. Each
 * is an assumption in docs/assumptions.md (P4, P8, ES9).
 */
export const ENGINE_API_LIMITS = {
  /** P4: a request body, as JSON text in UTF-8. */
  bodyBytes: 1024 * 1024,
  /** ES9: items in one page. */
  page: 1000,
  /** ES9: the page size when a request names none. */
  defaultPage: 100,
  /** An idempotency key, a run id, a request id. */
  idChars: 200,
  /** P8: live streams of one run at once. */
  streamsPerRun: 64,
  /** P8: events a stream may hold unsent before the engine cuts it off (the client resumes). */
  streamBacklog: 1000,
} as const;

/** A run's id: letters, digits, `-` and `_`, 1 to 200 long. It is a path segment and a database key, so nothing else. */
export const RunId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'a run id is 1 to 200 letters, digits, "-" or "_"');

export type EngineCommandType = keyof typeof EngineCommands;
const COMMAND_TYPES = Object.keys(EngineCommands);

export const isEngineCommand = (type: string): type is EngineCommandType => Object.hasOwn(EngineCommands, type);

const key = z.string().min(1).max(ENGINE_API_LIMITS.idChars);

/**
 * A command as it travels. `body` is proven against `EngineCommands[type]` by the engine, after
 * this envelope (an unknown type is refused here, naming the known ones). The key is required:
 * the same key and request answer the same, whatever the link did (ES7).
 */
export const CommandRequest = z.strictObject({
  id: key,
  type: z.string().refine(isEngineCommand, { error: `a command type is one of ${COMMAND_TYPES.join(', ')}` }),
  v: z.literal(1),
  at: z.iso.datetime({ offset: true }),
  by: Actor,
  idempotencyKey: key,
  runId: RunId,
  body: z.unknown(),
});
export type CommandRequest = z.infer<typeof CommandRequest>;

/** What a command answers when it is done: the run, and the last seq of its log once the command was recorded. */
export const CommandAnswer = z.strictObject({ runId: RunId, seq: z.number().int().nonnegative() });
export type CommandAnswer = z.infer<typeof CommandAnswer>;

/** Where a run is, as a list shows it: the fold's own words (engine core), never a second guess. */
export const RunStatus = z.enum(['running', 'stopped', 'ended', 'faulted']);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunSummary = z.strictObject({
  runId: RunId,
  status: RunStatus,
  seq: z.number().int().nonnegative(),
  workflow: z.string().min(1),
  project: z.string().min(1),
  startedAt: z.iso.datetime({ offset: true }),
});
export type RunSummary = z.infer<typeof RunSummary>;

const limit = z.coerce.number().int().min(1).max(ENGINE_API_LIMITS.page).default(ENGINE_API_LIMITS.defaultPage);

/** `GET /v1/runs`: runs by id after `after`, at most `limit`. Query values come as text and are proven as numbers. */
export const RunPageQuery = z.strictObject({ after: RunId.optional(), limit });
export const RunPage = z.strictObject({ runs: z.array(RunSummary).max(ENGINE_API_LIMITS.page), next: RunId.optional() });
export type RunPage = z.infer<typeof RunPage>;

/** `POST /v1/runs/lookup`: the summaries of the runs named (the Gateway's view of a person's own runs). A run with no log is left out. */
export const RunLookup = z.strictObject({ runs: z.array(RunId).min(1).max(ENGINE_API_LIMITS.page) });
export type RunLookup = z.infer<typeof RunLookup>;
export const RunLookupAnswer = z.strictObject({ runs: z.array(RunSummary).max(ENGINE_API_LIMITS.page) });
export type RunLookupAnswer = z.infer<typeof RunLookupAnswer>;

/** `GET /v1/runs/<id>/events`: events with seq above `after`, at most `limit`. */
export const EventPageQuery = z.strictObject({ after: z.coerce.number().int().nonnegative().default(0), limit });
export type EventPageQuery = z.infer<typeof EventPageQuery>;

/** One event of a run as it travels: the stored line, whole. Proven by the reader with `checkEvent`. */
export const EventPage = z.strictObject({ runId: RunId, events: z.array(z.unknown()).max(ENGINE_API_LIMITS.page), last: z.number().int().nonnegative() });
export type EventPage = z.infer<typeof EventPage>;

/** A stream's resume point: `Last-Event-ID` (the last seq the client has) or `?after=`. */
export const StreamFrom = z.coerce.number().int().nonnegative();

/** The HTTP status of each error code (ES6). */
export const HTTP_STATUS = { invalid: 400, incompatible: 400, not_found: 404, conflict: 409, refused: 422, unavailable: 503 } as const satisfies Record<ErrorCode, number>;
