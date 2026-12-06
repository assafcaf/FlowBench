/**
 * The Assistant as the Gateway reaches it (`assistant-api/1.0`, docs/assistant-spec.md §6). A
 * signed-in person's `/v1/assistant/...` request goes to the Assistant service as `/v1/...`, with
 * the service token, the contract, and the person the Gateway proved (GW-AS1). The person never
 * names themselves: the Gateway does. A new turn carries a grant minted for the person (GW13), which
 * its tool servers use to reach the project's draft as them. Every answer is proven against the contract before it is
 * passed on (R4); a stream is passed through as it comes.
 */
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ASSISTANT_CONTRACT,
  ASSISTANT_LIMITS,
  AgentCheck,
  AssistantSettings,
  AssistantEventPage,
  CONTRACT_HEADER,
  GRANT_HEADER,
  ClientKey,
  Conversation,
  ConversationPage,
  HEALTH_PATHS,
  IDEMPOTENCY_HEADER,
  PERSON_HEADER,
  ProfileList,
  ReadGrants,
  ServiceErrorSchema,
  TurnAnswer,
  check,
  fail,
  ok,
  type Probe,
  type Result,
  type ServiceError,
} from '@flowbench/contracts';
import { ANSWERED, error, header, readBody, send, wrongMethod, type Answered } from '@flowbench/service-node';
import { z } from 'zod';

/** The prefix a client reaches the Assistant under. */
export const ASSISTANT_PREFIX = '/v1/assistant';

const Removed = z.strictObject({ conversation: z.string().min(1) });

/** What each route answers when it succeeds, to prove it before it is passed on. */
function answerOf(method: string, rest: string): z.ZodType | undefined {
  if (rest === '/profiles') return method === 'GET' ? ProfileList : undefined;
  if (rest === '/read-grants') return method === 'GET' || method === 'DELETE' ? ReadGrants : undefined;
  // 1.3: the configured agent, checked; the person's settings
  if (rest === '/agent') return method === 'GET' ? AgentCheck : undefined;
  if (rest === '/settings') return method === 'GET' || method === 'PUT' ? AssistantSettings : undefined;
  if (rest === '/conversations') return method === 'GET' ? ConversationPage : method === 'POST' ? Conversation : undefined;
  const m = /^\/conversations\/[^/]+(?:\/(?<what>turns|stop|answers|events|stream))?$/.exec(rest);
  if (m === null) return undefined;
  const what = m.groups?.['what'];
  if (what === undefined) return method === 'GET' ? Conversation : method === 'DELETE' ? Removed : undefined;
  if (what === 'events') return method === 'GET' ? AssistantEventPage : undefined;
  if (what === 'stream') return method === 'GET' ? z.never() : undefined;
  return method === 'POST' ? TurnAnswer : undefined;
}

export class AssistantLink {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly report: (what: string, error: unknown) => void,
    /** GW13: a fresh grant for the person, for one turn's tools. */
    private readonly mint: (person: string) => string,
  ) {}

  /** `/readyz` of the Assistant, as one of the Gateway's readiness checks. */
  async ready(): Promise<Probe> {
    try {
      const res = await fetch(`${this.url}${HEALTH_PATHS.ready}`);
      await res.body?.cancel();
      return res.ok ? { name: 'assistant', ok: true } : { name: 'assistant', ok: false, reason: `The Assistant at ${this.url} is not ready (HTTP ${String(res.status)}).` };
    } catch (e) {
      return { name: 'assistant', ok: false, reason: `The Assistant at ${this.url} does not answer: ${message(e)}` };
    }
  }

  /** Pass a person's request on (`rest` is the path after the prefix, with its query). */
  async forward(req: IncomingMessage, res: ServerResponse, person: string, url: URL, streams: Set<AbortController>): Promise<Answered> {
    const rest = url.pathname.slice(ASSISTANT_PREFIX.length);
    const method = req.method ?? 'GET';
    const schema = answerOf(method, rest);
    if (schema === undefined) {
      const allowed = ['GET', 'POST', 'PUT', 'DELETE'].filter((m) => answerOf(m, rest) !== undefined);
      if (allowed.length > 0) return wrongMethod(res, allowed.join(', '));
      return error(res, fail('not_found', `There is nothing at ${method} ${url.pathname}.`).error);
    }
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, [CONTRACT_HEADER]: ASSISTANT_CONTRACT, [PERSON_HEADER]: person };
    const key = header(req, IDEMPOTENCY_HEADER);
    if (key !== undefined) {
      const k = check(ClientKey, key);
      if (!k.ok) return error(res, k.error);
      headers[IDEMPOTENCY_HEADER] = k.value;
    }
    const last = header(req, 'last-event-id');
    if (last !== undefined) headers['last-event-id'] = last;
    // GW-AS2: a turn's tools act as the person through a grant of their own, minted here and never by the client
    if (method === 'POST' && rest.endsWith('/turns')) headers[GRANT_HEADER] = this.mint(person);
    let body: string | undefined;
    if ((method === 'POST' && !rest.endsWith('/stop')) || method === 'PUT') {
      const b = await readBody(req, res, ASSISTANT_LIMITS.bodyBytes);
      if (b === ANSWERED) return b;
      body = JSON.stringify(b.json);
      headers['content-type'] = 'application/json';
    }
    const ctl = new AbortController();
    let up: Response;
    try {
      up = await fetch(`${this.url}/v1${rest}${url.search}`, { method, headers, signal: ctl.signal, ...(body !== undefined ? { body } : {}) });
    } catch (e) {
      return error(res, fail('unavailable', `The Assistant at ${this.url} does not answer: ${message(e)}. Try again.`).error);
    }
    if (up.ok && rest.endsWith('/stream')) return this.stream(res, up, ctl, streams);
    let json: unknown;
    try {
      json = await up.json();
    } catch {
      return error(res, this.broken(`HTTP ${String(up.status)}`, 'its answer is not JSON'));
    }
    if (!up.ok) {
      const e = check(ServiceErrorSchema, json);
      if (!e.ok) return error(res, this.broken(`HTTP ${String(up.status)}`, e.error.message));
      // the Assistant refuses the Gateway's token only when the two were given different ones: the Gateway's fault, not the person's
      if (up.status === 401) return error(res, fail('unavailable', 'The Assistant refused the Gateway\'s service token. The two must read the same token file; restart both after changing it.').error);
      return send(res, up.status, e.value);
    }
    const a = check(schema, json);
    if (!a.ok) return error(res, this.broken(`${method} ${rest}`, a.error.message));
    return send(res, 200, a.value);
  }

  /**
   * A conversation's stream for the live stream (GW17): opened as the person from `after`, as the
   * Assistant answers it. A refusal comes back as the Assistant's error; the stream itself is read
   * and proven by the live hub.
   */
  async open(person: string, conversation: string, after: number, signal: AbortSignal): Promise<Result<Response>> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, [CONTRACT_HEADER]: ASSISTANT_CONTRACT, [PERSON_HEADER]: person, 'last-event-id': String(after), accept: 'text/event-stream' };
    let up: Response;
    try {
      up = await fetch(`${this.url}/v1/conversations/${encodeURIComponent(conversation)}/stream`, { method: 'GET', headers, signal });
    } catch (e) {
      return fail('unavailable', `The Assistant at ${this.url} does not answer: ${message(e)}.`);
    }
    if (up.ok) return ok(up);
    let json: unknown;
    try {
      json = await up.json();
    } catch {
      return { ok: false, error: this.broken(`HTTP ${String(up.status)}`, 'its answer is not JSON') };
    }
    const e = check(ServiceErrorSchema, json);
    if (!e.ok) return { ok: false, error: this.broken(`HTTP ${String(up.status)}`, e.error.message) };
    if (up.status === 401) return fail('unavailable', 'The Assistant refused the Gateway\'s service token. The two must read the same token file; restart both after changing it.');
    return { ok: false, error: { code: e.value.code, message: e.value.message, retryable: e.value.retryable, ...(e.value.details !== undefined ? { details: e.value.details } : {}) } };
  }

  private async stream(res: ServerResponse, up: Response, ctl: AbortController, streams: Set<AbortController>): Promise<Answered> {
    const body = up.body;
    if (body === null) return error(res, fail('unavailable', 'The Assistant opened the stream with no body. Try again.').error);
    streams.add(ctl);
    res.on('close', () => {
      ctl.abort();
    });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    try {
      for await (const chunk of body) {
        // the client's pace sets the Assistant's: nothing piles up here
        if (!res.write(chunk)) await once(res, 'drain', { signal: ctl.signal });
      }
      res.end();
    } catch (e) {
      if (!ctl.signal.aborted) this.report('A stream from the Assistant broke', e);
      res.destroy();
    } finally {
      streams.delete(ctl);
    }
    return ANSWERED;
  }

  private broken(what: string, why: string): ServiceError {
    return fail('unavailable', `The Assistant at ${this.url} answered ${what} with something assistant-api/1.0 does not allow: ${why}.`).error;
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
