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
  const m = /^([a-z][a-z0-9-]*)\/(\d+)(?:\.(\d+))?$/.exec(v);
  return m ? { service: m[1]!, major: Number(m[2]), minor: Number(m[3] ?? 0) } : undefined;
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
 * The answer to a hello: the same major is accepted (the service may be a newer minor: it only
 * adds), anything else is refused, naming what the service speaks.
 */
export function welcome(hello: Hello, speaks: string, capabilities: string[] = []): HelloAnswer {
  const want = parseVersion(hello.contract);
  const have = parseVersion(speaks);
  if (want && have && want.service === have.service && want.major === have.major && hello.service === have.service) return { ok: true, contract: speaks, capabilities };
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

/** One shape everywhere. `message` is plain words and says how to fix it. */
export interface ServiceError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: ErrorCode, message: string, details?: Record<string, unknown>): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { code, message, retryable: code === 'unavailable' || code === 'conflict', ...(details ? { details } : {}) },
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
    return { code: this.code, message: this.message, retryable: this.code === 'unavailable' || this.code === 'conflict', ...(this.details ? { details: this.details } : {}) };
  }
}

/** Check a request body against its schema at the boundary: a ServiceError (`invalid`) names the field. */
export function check<S extends z.ZodType>(schema: S, body: unknown): Result<z.infer<S>> {
  const r = schema.safeParse(body);
  if (r.success) return ok(r.data);
  const i = r.error.issues[0];
  const where = i?.path.length ? i.path.join('.') : 'the request';
  return fail('invalid', `${where}: ${i?.message ?? 'not valid'}.`, { issues: r.error.issues.map((x) => ({ path: x.path.map(String), message: x.message })) });
}
