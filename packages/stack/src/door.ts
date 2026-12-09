/**
 * The web app's door to the Gateway (docs/cutover-spec.md §2). The browser keeps nothing that must
 * persist and holds no credential: it asks `<prefix>/v1/…` on its own origin, and the door signs
 * the person in with their access token (read from its file on use, ADR-0020), keeps the session
 * in memory only, and passes each request on with it. A session the Gateway no longer knows is
 * replaced once, by signing in again.
 *
 * What it passes: the method, the path under the prefix, the query, the body (bounded) and the
 * headers the Gateway's contract names; and back, the status, the content type and the body as it
 * streams (run streams too), at the browser's pace. It never reads or changes what it carries.
 *
 * Only the page's own scripts may use it (DOOR3): a request must name its client in the
 * `flowbench-client` header, which a cross-site page cannot send without a preflight the door never
 * allows, and a request whose Origin is another site is refused.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { CLIENT_HEADER, CONTRACT_HEADER, GATEWAY_CONTRACT, GATEWAY_LIMITS, IDEMPOTENCY_HEADER, OAUTH_CALLBACK_PATH, REASONS, ServiceErrorSchema, SessionAnswer, asServiceError, readAnswer, refusedFor, type ServiceError } from '@flowbench/contracts';

/** The request headers the Gateway's contract names, passed on as sent. */
const PASSED = ['content-type', 'accept', 'last-event-id', IDEMPOTENCY_HEADER, CLIENT_HEADER] as const;

export interface DoorOptions {
  /** Where the browser asks: `/__flowbench/gateway`. */
  prefix: string;
  /** The Gateway, without a trailing slash. */
  gateway: string;
  /** The person's access token, read when the door signs in (never kept). */
  token: () => Promise<string>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  report: (what: string, error: unknown) => void;
}

type Next = (e?: unknown) => void;

/** The refusal a Gateway answer carries in its body, when it carries one (ADR-0055: the cause is read from it, never from the status). */
export function refusalIn(body: string): ServiceError | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  const e = readAnswer(ServiceErrorSchema, json);
  return e.ok ? asServiceError(e.value) : undefined;
}

/** What the door says when the Gateway would not sign the person in: the Gateway's own words, with the fix for a refused token. */
export function signInRefused(status: number, body: string): string {
  const e = refusalIn(body);
  if (e === undefined) return `The Gateway answered sign-in with HTTP ${String(status)} and no reason in ${GATEWAY_CONTRACT}'s shape.`;
  if (refusedFor(e, REASONS.token)) return `${e.message} Issue a new one: npm run token -w @flowbench/gateway -- create <person>.`;
  return e.message;
}

function refuse(res: ServerResponse, status: number, code: string, message: string): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ code, message, retryable: code === 'unavailable' }));
}

/** DOOR2: the body, at most the Gateway's own bound; undefined when it is larger. */
async function body(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += b.length;
    if (size > GATEWAY_LIMITS.bodyBytes) return undefined;
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

const sameSite = (req: IncomingMessage): boolean => {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
};

/**
 * The person's session, signed in on first use and kept in memory only (DOOR1). One per dev
 * server: the door and the studio's run start share it.
 */
export interface SessionKeeper {
  /** The session; `fresh` signs in again (the Gateway no longer knew the old one). */
  session(fresh: boolean): Promise<string>;
}

export function sessionKeeper(o: Pick<DoorOptions, 'gateway' | 'token' | 'fetch'>): SessionKeeper {
  const fetchFn = o.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let session: Promise<string> | undefined;
  const signIn = async (): Promise<string> => {
    const r = await fetchFn(`${o.gateway}/v1/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json', [CONTRACT_HEADER]: GATEWAY_CONTRACT }, body: JSON.stringify({ token: await o.token() }) });
    if (!r.ok) throw new Error(signInRefused(r.status, await r.text()));
    const s = readAnswer(SessionAnswer, await r.json());
    if (!s.ok) throw new Error(`The Gateway answered sign-in outside ${GATEWAY_CONTRACT}: ${s.error.message}`);
    return s.value.session;
  };
  return {
    session(fresh) {
      if (fresh || session === undefined) {
        const s = signIn();
        session = s;
        // a failed sign-in is not kept: the next request tries again
        s.catch(() => {
          if (session === s) session = undefined;
        });
      }
      return session;
    },
  };
}

/** The door as Connect-style middleware (Vite's dev server, or any `node:http` server). */
export function gatewayDoor(o: DoorOptions & { keeper?: SessionKeeper }): (req: IncomingMessage, res: ServerResponse, next: Next) => void {
  const fetchFn = o.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const keeper = o.keeper ?? sessionKeeper(o);
  const sessionOf = (fresh: boolean): Promise<string> => keeper.session(fresh);

  return (req, res, next) => {
    const url = req.url ?? '';
    if (url !== o.prefix && !url.startsWith(`${o.prefix}/`)) {
      next();
      return;
    }
    pass(req, res, url.slice(o.prefix.length)).catch((e: unknown) => {
      o.report(`door ${req.method ?? '?'} ${url}`, e);
      if (!res.headersSent) refuse(res, 503, 'unavailable', `FlowBench's Gateway cannot be reached: ${e instanceof Error ? e.message : String(e)}`);
      else res.destroy();
    });
  };

  /**
   * ADR-0057: the person's browser returning from a tool server's sign-in, the one request a page's
   * script does not make. Only `code`, `state`, `iss` and `error` are passed on, without the
   * person's session; the Gateway answers one fixed page and the engine refuses a state it did not make.
   */
  async function signInReturn(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    req.resume();
    const given = new URL(path, 'http://door').searchParams;
    const q = new URLSearchParams();
    for (const k of ['code', 'state', 'iss', 'error']) {
      const v = given.get(k);
      if (v !== null) q.set(k, v);
    }
    const up = await fetchFn(`${o.gateway}${OAUTH_CALLBACK_PATH}?${q.toString()}`, { method: 'GET', headers: { [CONTRACT_HEADER]: GATEWAY_CONTRACT } });
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'" });
    res.end(await up.text());
  }

  async function pass(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if ((req.method ?? 'GET') === 'GET' && new URL(path, 'http://door').pathname === OAUTH_CALLBACK_PATH) return signInReturn(req, res, path);
    // DOOR3: only the page's own scripts
    if (req.headers[CLIENT_HEADER] === undefined || !sameSite(req)) {
      req.resume();
      refuse(res, 403, 'invalid', `Only FlowBench's own pages may use this door (name the client in ${CLIENT_HEADER}).`);
      return;
    }
    const method = req.method ?? 'GET';
    const sent = method === 'GET' || method === 'HEAD' ? undefined : await body(req);
    if (method !== 'GET' && method !== 'HEAD' && sent === undefined) {
      refuse(res, 413, 'invalid', `The body is larger than ${String(GATEWAY_LIMITS.bodyBytes)} bytes.`);
      return;
    }
    const ctl = new AbortController();
    res.on('close', () => {
      ctl.abort();
    });
    const headers = (s: string): Record<string, string> => {
      const h: Record<string, string> = { [CONTRACT_HEADER]: GATEWAY_CONTRACT, authorization: `Bearer ${s}` };
      for (const name of PASSED) {
        const v = req.headers[name];
        if (typeof v === 'string') h[name] = v;
      }
      return h;
    };
    const ask = async (fresh: boolean): Promise<Response> =>
      fetchFn(`${o.gateway}${path}`, { method, headers: headers(await sessionOf(fresh)), ...(sent !== undefined ? { body: new Uint8Array(sent) } : {}), signal: ctl.signal });
    let up = await ask(false);
    // DOOR1: a session the Gateway no longer knows (it ended, the Gateway restarted) is replaced once.
    // The cause is the answer's reason, never its status: a refusal for any other cause (the setup,
    // the contract) is passed on as the Gateway said it.
    let held: string | undefined;
    if (!up.ok && (up.headers.get('content-type') ?? '').includes('json')) {
      held = await up.text();
      if (refusedFor(refusalIn(held), REASONS.session)) {
        held = undefined;
        up = await ask(true);
      }
    }
    const speaks = up.headers.get(CONTRACT_HEADER);
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(speaks !== null ? { [CONTRACT_HEADER]: speaks } : {}), ...(up.headers.get('content-type')?.startsWith('text/event-stream') === true ? { 'x-accel-buffering': 'no' } : {}) });
    if (held !== undefined) {
      res.end(held);
      return;
    }
    if (up.body === null) {
      res.end();
      return;
    }
    const reader = up.body.getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const bytes: unknown = chunk.value;
        if (!(bytes instanceof Uint8Array)) throw new Error('The Gateway sent something that is not bytes.');
        // the browser's pace sets the Gateway's
        if (!res.write(bytes)) await once(res, 'drain', { signal: ctl.signal });
      }
      res.end();
    } catch (e) {
      if (ctl.signal.aborted) {
        res.destroy();
        return;
      }
      throw e;
    }
  }
}
