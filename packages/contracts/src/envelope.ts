/**
 * The handshake every FlowBench service speaks (docs/services.md). One envelope for commands,
 * queries and events, one shape for errors, and a version check when two parts meet. The
 * transport does not matter: in one process a call is a function call through these same
 * shapes; between processes it is HTTP for commands and queries and a stream for events.
 */
import { z } from 'zod';

/** `<service>/<major>.<minor>`: a major changes only by breaking the contract, a minor only adds. */
export const ContractVersion = z.string().regex(/^[a-z][a-z0-9-]*\/\d+(\.\d+)?$/);
export type ContractVersion = z.infer<typeof ContractVersion>;

export interface Version {
  service: string;
  major: number;
  minor: number;
}

export function parseVersion(v: string): Version | undefined {
  const g = /^(?<service>[a-z][a-z0-9-]*)\/(?<major>\d+)(?:\.(?<minor>\d+))?$/.exec(v)?.groups;
  const service = g?.['service'];
  const major = g?.['major'];
  if (service === undefined || major === undefined) return undefined;
  return { service, major: Number(major), minor: Number(g?.['minor'] ?? 0) };
}

/**
 * A version of the same service and major as `version`, at any minor (ADR-0055): what a record
 * names as the contract that wrote it, so a newer minor reads an older one's records and back.
 */
export function sameMajor(version: string): z.ZodString {
  const want = parseVersion(version);
  if (want === undefined) throw new Error(`sameMajor(): "${version}" is not <service>/<major>.<minor>`);
  const label = `${want.service}/${String(want.major)}`;
  return z.string().regex(new RegExp(`^${want.service}/${String(want.major)}(\\.\\d+)?$`), `a ${label} version (${label}.<minor>)`);
}

/** Who sends: the client (web, cli, mcp, a service) and, when a person acted, who. */
export const Actor = z.strictObject({ client: z.string().min(1), person: z.string().optional() });
export type Actor = z.infer<typeof Actor>;

/** The first message when two parts meet. */
export const Hello = z.strictObject({
  service: z.string().min(1),
  contract: ContractVersion,
  client: z.string().min(1),
  capabilities: z.array(z.string()).default([]),
}).meta({ direction: 'command' });
export type Hello = z.infer<typeof Hello>;

export type HelloAnswer =
  | { ok: true; contract: string; capabilities: string[] }
  | { ok: false; error: ServiceError & { code: 'incompatible' }; supported: string[] };

/** How each FlowBench part is named to a person, by the name it gives in a hello or a client header. */
const PART_NAMES: Readonly<Record<string, string>> = {
  web: 'the web app',
  gateway: 'the Gateway',
  engine: 'the engine',
  'engine-api': 'the engine',
  assistant: 'the Assistant',
  'assistant-api': 'the Assistant',
  // a name, not "the …": "restart Fleet", "Fleet speaks 1"
  fleet: 'Fleet',
  'fleet-api': 'Fleet',
  // Fleet serves the node link; the node agent is its client
  'node-link': 'Fleet',
  node: 'the node agent',
  registry: 'the Registry',
  library: 'the Library',
  compiler: 'the Compiler',
  cli: 'the command line',
  mcp: 'the MCP server',
  worker: 'the engine\'s worker',
  api: 'the client',
};
/** A part's plain name ("the engine"); a name FlowBench does not know is quoted as given. */
export const partName = (id: string): string => PART_NAMES[id] ?? `"${id}"`;
const upper = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
/** A part's plain name to start a sentence with ("The engine"). */
export const partTitle = (id: string): string => upper(partName(id));

/**
 * Whether `client`, which speaks `wants`, can use `service`, which speaks `speaks` (ADR-0055): the
 * same contract and major, at a minor at least the client's (a newer minor only adds, so it has
 * all the client needs; an older one lacks what the client may use: finding F18). A mismatch is
 * said in plain words, naming both sides and the fix: restart the older one, so both run the same
 * FlowBench version. Used by every hello, every contract header and every readiness check.
 */
export function compatibility(client: string, wants: string, service: string, speaks: readonly string[]): Result<string> {
  const want = parseVersion(wants);
  const who = upper(partName(client));
  const them = partName(service);
  if (want === undefined) return fail('incompatible', `${who} names its contract "${wants}", which is not <service>/<major>.<minor>; ${them} speaks ${speaks.join(', ')}. Restart ${partName(client)} so both run the same FlowBench version.`);
  const same = speaks.map(parseVersion).filter((v): v is Version => v !== undefined && v.service === want.service);
  const at = same.find((v) => v.major === want.major);
  if (at !== undefined && at.minor >= want.minor) return ok(`${at.service}/${String(at.major)}.${String(at.minor)}`);
  const have = at ?? same[0];
  if (have === undefined) return fail('incompatible', `${who} speaks ${wants}, and ${them} does not speak ${want.service} at all (it speaks ${speaks.join(', ') || 'nothing'}). Check that ${partName(client)} is pointed at ${partName(want.service)}.`);
  const older = have.major !== want.major ? (have.major < want.major ? service : client) : service;
  const says = have.major !== want.major ? `${who} speaks ${want.service} ${String(want.major)}, ${them} speaks ${String(have.major)}` : `${who} needs ${want.service} ${String(want.major)}.${String(want.minor)}, ${them} speaks ${String(have.major)}.${String(have.minor)}`;
  return fail('incompatible', `${says}: restart ${partName(older)} so both run the same FlowBench version.`, { wants, speaks: [...speaks] });
}

/** The answer to a hello: welcome when `compatibility` holds, else refused with its words, naming what the service speaks. */
export function welcome(hello: Hello, speaks: string, capabilities: string[] = []): HelloAnswer {
  const here = parseVersion(speaks)?.service ?? hello.service;
  const c = hello.service === here ? compatibility(hello.client, hello.contract, here, [speaks]) : fail('incompatible', `${upper(partName(hello.client))} asked for ${partName(hello.service)}, and this is ${partName(here)}. Check where ${partName(hello.client)} is pointed.`);
  if (c.ok) return { ok: true, contract: speaks, capabilities };
  return { ok: false, error: { code: 'incompatible', message: c.error.message, retryable: false }, supported: [speaks] };
}

/** A command (changes state, idempotent by its key) or a query (changes nothing). */
export interface Request<T extends string = string, B = unknown> {
  id: string;
  type: T;
  v: number;
  at: string;
  by: Actor;
  /** The same key twice does it once: a double click, a retry over a flaky link. */
  idempotencyKey?: string;
  /** What this request follows from (another request or an event). */
  causation?: string;
  body: B;
}

/**
 * A request as it arrives at a service, proven before anything reads it (R4). The body is proven
 * next, by the schema of its `type`.
 */
export const RequestEnvelope = z.strictObject({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  v: z.number().int().min(1),
  at: z.iso.datetime({ offset: false }),
  by: Actor,
  idempotencyKey: z.string().min(1).max(200).optional(),
  causation: z.string().min(1).max(200).optional(),
  body: z.unknown(),
});
export type RequestEnvelope = z.infer<typeof RequestEnvelope>;

/** A published fact: past tense, never changed once written. `seq` is gap-free per stream. */
export interface Event<T extends string = string, B = unknown> {
  id: string;
  type: T;
  v: number;
  at: string;
  stream: string;
  seq: number;
  causation?: string;
  body: B;
}

export const ERROR_CODES = ['conflict', 'not_found', 'refused', 'invalid', 'incompatible', 'unavailable'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Whether the same request may succeed when sent again unchanged. Only `unavailable` (the service
 * or a store it needs is down for now) may. A `conflict` is about the state ("answered already",
 * "has already started"): the same request meets the same state again, so a client that retried
 * it would loop (finding F19). It reads the state again and decides anew.
 */
export const retryable = (code: ErrorCode): boolean => code === 'unavailable';

/**
 * Why a service refused, for a client that acts on the cause or words it in its own place
 * (ADR-0055): a client explains a failure from this, or shows `message`, and never guesses the cause
 * from the HTTP status. Open: a client that meets a reason it does not know shows `message`.
 */
export const REASONS = {
  /** The service runs under another deployment setup than its code's and cannot start: the stack needs a restart. */
  deployment: 'deployment',
  /**
   * The code was updated past the setup it runs under (ADR-0055 item 5, QA P16-1): the service
   * answers every read and lets work in flight finish, but starts no new work until the update is
   * applied (`npm run update`). Its message is `UPDATE_PENDING`.
   */
  deploymentPending: 'deployment-pending',
  /** A token was not accepted: the person's access token, or the service token between services. */
  token: 'token',
  /** The credential a request carried (a person's session, or a conversation's grant) is unknown or has ended. */
  session: 'session',
  /**
   * engine-api 1.17 (QA P6-4): the engine's store holds no line of the run, nor an import of it. It
   * says nothing about a client's own record of the run unless the store already existed when that
   * record was made: the refusal names the store (`details.store`, `EngineStore`).
   */
  noRun: 'no-such-run',
  /**
   * gateway/1 (GW21): a conversation's grant does not reach this request. A draft grant reaches only
   * the project draft; a run talk's grant only that run's controls and reads.
   */
  grantScope: 'grant-scope',
} as const;
export type Reason = (typeof REASONS)[keyof typeof REASONS];

/** The one line FlowBench shows while an update waits to be applied (REASONS.deploymentPending). */
export const UPDATE_PENDING = 'An update is waiting: run npm run update in FlowBench\'s folder. Until then FlowBench shows everything but starts no new work.';

/** One shape everywhere. `message` is plain words and says how to fix it; `reason` names the cause. */
export interface ServiceError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  reason?: string;
  details?: Record<string, unknown>;
}

/** A `ServiceError` as it travels, for a client to prove what a service answered (R4). */
export const ServiceErrorSchema = z.strictObject({ code: z.enum(ERROR_CODES), message: z.string().min(1), retryable: z.boolean(), reason: z.string().min(1).max(40).optional(), details: z.record(z.string(), z.unknown()).optional() });

export type Result<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: ErrorCode, message: string, details?: Record<string, unknown>): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { code, message, retryable: retryable(code), ...(details ? { details } : {}) },
});

/** A refusal whose cause a client acts on: `fail` with its `reason`. */
export const refuse = (reason: Reason, code: ErrorCode, message: string, details?: Record<string, unknown>): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { ...fail(code, message, details).error, reason },
});

/** Whether `e` was refused for `reason` (read from the answer's body, never from its HTTP status). */
export const refusedFor = (e: { readonly reason?: string | undefined } | undefined, reason: Reason): boolean => e?.reason === reason;

/** A refusal as `ServiceErrorSchema` reads it, as the one `ServiceError` shape (no optional field left `undefined`). */
export const asServiceError = (e: z.infer<typeof ServiceErrorSchema>): ServiceError => ({
  code: e.code,
  message: e.message,
  retryable: e.retryable,
  ...(e.reason !== undefined ? { reason: e.reason } : {}),
  ...(e.details !== undefined ? { details: e.details } : {}),
});

/** An error a service throws inside its own code, carried out as a ServiceError. */
export class ContractError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
  toJSON(): ServiceError {
    return { code: this.code, message: this.message, retryable: retryable(this.code), ...(this.details ? { details: this.details } : {}) };
  }
}

/** Check a request body against its schema at the boundary: a ServiceError (`invalid`) names the field. */
export function check<S extends z.ZodType>(schema: S, body: unknown): Result<z.infer<S>> {
  const r = schema.safeParse(body);
  if (r.success) return ok(r.data);
  return fail('invalid', `${issuesText(r.error.issues)}.`, { issues: r.error.issues.map((x) => ({ path: x.path.map(String), message: x.message })) });
}

/** What is wrong, field by field: the first three issues, each as `<where>: <what>` (a schema failure has at least one). */
export function issuesText(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>, whole = 'the request'): string {
  const shown = issues.slice(0, 3).map((x) => `${x.path.length ? x.path.map(String).join('.') : whole}: ${x.message}`);
  return `${shown.join('; ')}${issues.length > 3 ? `; and ${String(issues.length - 3)} more` : ''}`;
}
