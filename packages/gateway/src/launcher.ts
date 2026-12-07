/**
 * The launcher as the Gateway reaches it (gateway/1.2 GW14, ADR-0033): the server that lists,
 * dresses and preflights the repositories the engine runs in, and starts the run (today the studio
 * inside the web app's server). A signed-in person's `/v1/launch<route>` goes to the launcher's
 * `/runs<route>`, with a launch grant minted for that one request and that person. Only the Run
 * dialog's routes pass (`LAUNCH_ROUTES`); the launcher's answer comes back as it is (the studio's
 * own shapes, `@flowbench/schema`), bounded in size. Its launch progress is the live stream's
 * `launch` topic (`open`, GW17, ADR-0050).
 *
 * The launcher is not part of the Gateway's readiness: the web app that holds it starts after the
 * Gateway, and a Gateway without one still serves everything else.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GATEWAY_LIMITS, LAUNCH_GRANT_HEADER, LAUNCH_PREFIX, LAUNCH_ROUTES, ServiceErrorSchema, asServiceError, fail, ok, readAnswer, type Result, type ServiceError } from '@flowbench/contracts';

/** The launcher's route for its launch progress (the studio's `/runs/stream`). */
export const LAUNCH_STREAM = '/stream';
import { ANSWERED, error, readBody, send, wrongMethod, type Answered } from '@flowbench/service-node';

/** GW14: an answer of the launcher's is at most 4 MiB (a plan with many files fits in far less). */
export const LAUNCH_ANSWER_BYTES = 4 * 1024 * 1024;

export class LauncherLink {
  constructor(
    /** The launcher's base, without a trailing slash (`http://web:5173/__flowbench/claude`). */
    private readonly url: string,
    /** GW14: a grant for one request of the person's. */
    private readonly mint: (c: { person: string; method: string; path: string }) => string,
  ) {}

  /** Pass a person's Run dialog request on. */
  async forward(req: IncomingMessage, res: ServerResponse, person: string, url: URL): Promise<Answered> {
    const route = url.pathname.slice(LAUNCH_PREFIX.length);
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'POST') return this.unknown(res, method, url, route);
    if (!LAUNCH_ROUTES[method].includes(route)) return this.unknown(res, method, url, route);
    const path = `/runs${route}${url.search}`;
    const headers: Record<string, string> = { [LAUNCH_GRANT_HEADER]: this.mint({ person, method, path }) };
    let body: string | undefined;
    if (method === 'POST') {
      const b = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
      if (b === ANSWERED) return b;
      body = JSON.stringify(b.json);
      headers['content-type'] = 'application/json';
    } else headers['accept'] = 'application/json';
    const ctl = new AbortController();
    res.on('close', () => {
      ctl.abort();
    });
    let up: Response;
    try {
      up = await fetch(`${this.url}${path}`, { method, headers, signal: ctl.signal, redirect: 'error', ...(body !== undefined ? { body } : {}) });
    } catch (e) {
      return error(res, fail('unavailable', `The server that prepares repositories (${this.url}) does not answer: ${e instanceof Error ? e.message : String(e)}. Is the web app running?`).error);
    }
    const type = up.headers.get('content-type') ?? '';
    if (!type.startsWith('application/json')) {
      await up.body?.cancel();
      return error(res, fail('unavailable', `The server that prepares repositories answered ${method} ${route} with HTTP ${String(up.status)} and no JSON. Is ${this.url} the web app's /__flowbench/claude?`).error);
    }
    const text = await bounded(up, LAUNCH_ANSWER_BYTES);
    if (text === undefined) return error(res, fail('unavailable', `The server that prepares repositories answered with more than ${String(LAUNCH_ANSWER_BYTES)} bytes.`).error);
    res.writeHead(up.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(text);
    return ANSWERED;
  }

  /**
   * The launcher's launch progress for the live stream (GW17, the `launch` topic): opened with a
   * grant for that one request and the person. The launcher answers it only with a stream.
   */
  async open(person: string, signal: AbortSignal): Promise<Result<Response>> {
    const path = `/runs${LAUNCH_STREAM}`;
    let up: Response;
    try {
      up = await fetch(`${this.url}${path}`, { method: 'GET', headers: { [LAUNCH_GRANT_HEADER]: this.mint({ person, method: 'GET', path }), accept: 'text/event-stream' }, signal, redirect: 'error' });
    } catch (e) {
      return fail('unavailable', `The server that prepares repositories (${this.url}) does not answer: ${e instanceof Error ? e.message : String(e)}. Is the web app running?`);
    }
    if (up.ok && (up.headers.get('content-type') ?? '').startsWith('text/event-stream')) return ok(up);
    // its own refusal, when it gives one in the contract's shape, is passed on: the cause is in the body, never guessed from the status
    const text = (up.headers.get('content-type') ?? '').startsWith('application/json') ? await bounded(up, LAUNCH_ANSWER_BYTES) : (await up.body?.cancel(), undefined);
    const said = text === undefined ? undefined : refusalOf(text);
    if (said !== undefined) return { ok: false, error: said };
    return fail('unavailable', `The server that prepares repositories answered its launch progress with HTTP ${String(up.status)} and no stream. Is ${this.url} the web app's /__flowbench/claude?`);
  }

  private unknown(res: ServerResponse, method: string, url: URL, route: string): Answered {
    const allowed = (['GET', 'POST'] as const).filter((m) => LAUNCH_ROUTES[m].includes(route));
    if (allowed.length > 0) return wrongMethod(res, allowed.join(', '));
    return send(res, 404, fail('not_found', `There is nothing at ${method} ${url.pathname}. The Run dialog's routes are ${[...LAUNCH_ROUTES.GET.map((r) => `GET ${r}`), ...LAUNCH_ROUTES.POST.map((r) => `POST ${r}`)].join(', ')}.`).error);
  }
}

/** The body as text, or undefined when it passes `max` bytes. */
/** The launcher's own refusal in `text`: a ServiceError, or the `{ ok: false, error }` its routes answer with. */
function refusalOf(text: string): ServiceError | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const e = readAnswer(ServiceErrorSchema, json);
  if (e.ok) return asServiceError(e.value);
  const words = typeof json === 'object' && json !== null && 'error' in json && typeof json.error === 'string' && json.error !== '' ? json.error : undefined;
  return words === undefined ? undefined : fail('refused', words).error;
}

async function bounded(up: Response, max: number): Promise<string | undefined> {
  if (up.body === null) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = up.body.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    const bytes: unknown = r.value;
    if (!(bytes instanceof Uint8Array)) throw new Error('The launcher sent something that is not bytes.');
    size += bytes.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}
