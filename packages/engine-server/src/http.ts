/**
 * The engine's HTTP API (docs/engine-service-spec.md §3): `node:http`, no framework (ADR-0017).
 * Every request is proven at the door: its token, its contract, its size, its body, its query.
 * Nothing in here decides anything about a run: that is the host's and the engine's.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CONTRACT_HEADER,
  CommandRequest,
  ENGINE_API_CONTRACT,
  ENGINE_API_LIMITS,
  ENGINE_API_SERVICE,
  EventPageQuery,
  HEALTH_PATHS,
  HTTP_STATUS,
  Hello,
  RunId,
  RunPageQuery,
  StreamFrom,
  check,
  checkEvent,
  fail,
  readiness,
  welcome,
  type Probe,
  type ServiceError,
} from '@flowbench/contracts';
import type { CommandResult, Idempotent } from './commands.js';
import type { RunHost } from './host.js';
import type { StreamHub } from './stream.js';

export const ENGINE_VERSION = '0.1.0';

export interface ApiOptions {
  host: RunHost;
  hub: StreamHub;
  idempotent: Idempotent;
  /** The service token the Gateway presents (ADR-0021). */
  token: string;
  /** Readiness checks besides the host's own (the agent runner). */
  probes: () => Promise<Probe[]>;
  report: (what: string, error: unknown) => void;
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** What every path of `handle` gives back: proof that it answered, so no request is left hanging (the type checks every branch). */
const ANSWERED = Symbol('answered');
type Answered = typeof ANSWERED;

/** The request handler for `http.createServer`. */
export function engineApi(o: ApiOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const want = digest(o.token);
  return (req, res) => {
    handle(o, want, req, res).catch((e: unknown) => {
      o.report(`${req.method ?? '?'} ${req.url ?? '?'}`, e);
      if (!res.headersSent) void send(res, 500, { code: 'unavailable', message: 'The engine failed while answering. It is in the engine log; try again.', retryable: true });
      else res.destroy();
    });
  };
}

async function handle(o: ApiOptions, want: Buffer, req: IncomingMessage, res: ServerResponse): Promise<Answered> {
  const url = new URL(req.url ?? '/', 'http://engine');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  // ES4: the probes need no token and no contract
  if (path === HEALTH_PATHS.live && method === 'GET') return send(res, 200, { live: true });
  if (path === HEALTH_PATHS.ready && method === 'GET') {
    const r = readiness('engine', ENGINE_VERSION, [...o.host.probes(), ...(await o.probes())]);
    // two checks with one name is this process's own bug: a 500, reported, never an answer about the caller
    if (!r.ok) throw new Error(r.error.message);
    return send(res, r.value.ready ? 200 : 503, r.value);
  }

  // the token: compared in constant time over its digest, so neither its value nor its length leaks
  const auth = req.headers.authorization ?? '';
  const given = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  if (!timingSafeEqual(digest(given), want)) return send(res, 401, { code: 'refused', message: 'Sign in: this engine answers only the Gateway.', retryable: false });

  // the contract: the same major, at the same or an older minor
  const contract = header(req, CONTRACT_HEADER);
  if (contract === undefined) return error(res, fail('incompatible', `Name your contract in the ${CONTRACT_HEADER} header; this engine speaks ${ENGINE_API_CONTRACT}.`).error);
  const hello = welcome({ service: ENGINE_API_SERVICE, contract, client: 'a client', capabilities: [] }, ENGINE_API_CONTRACT);
  if (!hello.ok) return error(res, hello.error);

  if (path === '/v1/hello') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res);
    if (body === ANSWERED) return body;
    const h = check(Hello, body.json);
    if (!h.ok) return error(res, h.error);
    const a = welcome(h.value, ENGINE_API_CONTRACT);
    return a.ok ? send(res, 200, a) : send(res, HTTP_STATUS.incompatible, a);
  }

  if (path === '/v1/commands') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res);
    if (body === ANSWERED) return body;
    const c = check(CommandRequest, body.json);
    if (!c.ok) return error(res, c.error);
    const answer: CommandResult = await o.idempotent.run(c.value, () => o.host.command(c.value));
    return answer.ok ? send(res, 200, answer.value) : error(res, answer.error);
  }

  if (path === '/v1/runs') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    const q = check(RunPageQuery, query(url));
    if (!q.ok) return error(res, q.error);
    return send(res, 200, await o.host.list(q.value.after ?? '', q.value.limit));
  }

  const m = /^\/v1\/runs\/(?<id>[^/]+)\/(?<what>events|stream)$/.exec(path);
  const id = m?.groups?.['id'];
  const what = m?.groups?.['what'];
  if (id !== undefined && what !== undefined) {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    const run = check(RunId, decodeURIComponent(id));
    if (!run.ok) return error(res, run.error);
    if (what === 'events') {
      const q = check(EventPageQuery, query(url));
      if (!q.ok) return error(res, q.error);
      const lines = await o.host.page(run.value, q.value.after, q.value.limit);
      // what the store gives back is proven before it leaves the engine (R4)
      const events = lines.map((line, i) => {
        const e = checkEvent(line);
        if (!e.ok) throw new Error(`Run ${run.value}: stored line ${String(i + 1)} after seq ${String(q.value.after)} is not a valid event: ${e.error.message}`);
        return e.value;
      });
      return send(res, 200, { runId: run.value, events, last: events.at(-1)?.seq ?? q.value.after });
    }
    // ES10: the stream, served only by the engine that holds the run
    const from = check(StreamFrom, header(req, 'last-event-id') ?? url.searchParams.get('after') ?? '0');
    if (!from.ok) return error(res, from.error);
    if (!o.host.holds(run.value)) return error(res, fail('unavailable', `This engine does not hold run ${run.value} now. Try again.`).error);
    if (!o.hub.room(run.value)) return error(res, fail('unavailable', `Run ${run.value} already has ${String(ENGINE_API_LIMITS.streamsPerRun)} streams open. Close one, then try again.`).error);
    await o.hub.follow(run.value, from.value, res);
    return ANSWERED;
  }

  return error(res, fail('not_found', `There is nothing at ${method} ${path}.`).error);
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
}

function query(url: URL): Record<string, string> {
  return Object.fromEntries(url.searchParams);
}

/** The JSON body, at most `bodyBytes` (P4); or the proof that a bad one was answered. */
async function readBody(req: IncomingMessage, res: ServerResponse): Promise<{ json: unknown } | Answered> {
  const declared = Number(req.headers['content-length'] ?? '0');
  if (declared > ENGINE_API_LIMITS.bodyBytes) {
    req.resume();
    return tooLarge(res);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += b.length;
    if (size > ENGINE_API_LIMITS.bodyBytes) return tooLarge(res);
    chunks.push(b);
  }
  try {
    return { json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown };
  } catch {
    return error(res, fail('invalid', 'The body is not JSON.').error);
  }
}

function tooLarge(res: ServerResponse): Answered {
  return send(res, 413, { code: 'invalid', message: `The body is larger than ${String(ENGINE_API_LIMITS.bodyBytes)} bytes.`, retryable: false });
}

function wrongMethod(res: ServerResponse, allow: string): Answered {
  res.setHeader('allow', allow);
  return send(res, 405, { code: 'invalid', message: `Use ${allow} here.`, retryable: false });
}

function error(res: ServerResponse, e: ServiceError): Answered {
  return send(res, HTTP_STATUS[e.code], e);
}

function send(res: ServerResponse, status: number, body: unknown): Answered {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
  res.end(text);
  return ANSWERED;
}

