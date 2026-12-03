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

/** Who sends: the client (web, cli, mcp, a service) and, when a person acted, who. */
export const Actor = z.object({ client: z.string().min(1), person: z.string().optional() });
export type Actor = z.infer<typeof Actor>;

/** The first message when two parts meet. */
export const Hello = z.object({
  service: z.string().min(1),
  contract: ContractVersion,
  client: z.string().min(1),
  capabilities: z.array(z.string()).default([]),
});
export type Hello = z.infer<typeof Hello>;

export type HelloAnswer =
  | { ok: true; contract: string; capabilities: string[] }
  | { ok: false; error: ServiceError & { code: 'incompatible' }; supported: string[] };

/**
 * The answer to a hello: the same service and major, at a minor at least the client's, is
 * accepted (a newer minor only adds, so it has all the client needs; an older one lacks what the
 * client may use: finding F18). Anything else is refused, naming what the service speaks.
 */
export function welcome(hello: Hello, speaks: string, capabilities: string[] = []): HelloAnswer {
  const want = parseVersion(hello.contract);
  const have = parseVersion(speaks);
  if (want && have && want.service === have.service && want.major === have.major && want.minor <= have.minor && hello.service === have.service) return { ok: true, contract: speaks, capabilities };
  return {
    ok: false,
    error: { code: 'incompatible', message: `${hello.client} speaks ${hello.contract}; ${have?.service ?? hello.service} speaks ${speaks}. Update the older one.`, retryable: false },
    supported: [speaks],
  };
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

/** One shape everywhere. `message` is plain words and says how to fix it. */
export interface ServiceError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

/** A `ServiceError` as it travels, for a client to prove what a service answered (R4). */
export const ServiceErrorSchema = z.strictObject({ code: z.enum(ERROR_CODES), message: z.string().min(1), retryable: z.boolean(), details: z.record(z.string(), z.unknown()).optional() });

export type Result<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: ErrorCode, message: string, details?: Record<string, unknown>): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { code, message, retryable: retryable(code), ...(details ? { details } : {}) },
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
export function issuesText(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): string {
  const shown = issues.slice(0, 3).map((x) => `${x.path.length ? x.path.map(String).join('.') : 'the request'}: ${x.message}`);
  return `${shown.join('; ')}${issues.length > 3 ? `; and ${String(issues.length - 3)} more` : ''}`;
}
