/**
 * The Assistant as the Gateway reaches it (`assistant-api/1.0`, docs/assistant-spec.md §6). A
 * signed-in person's `/v1/assistant/...` request goes to the Assistant service as `/v1/...`, with
 * the service token, the contract, and the person the Gateway proved (GW-AS1). The person never
 * names themselves: the Gateway does. A new turn carries a grant minted for the person (GW13), which
 * its tool servers use to reach the project's draft as them. Every answer is proven against the contract before it is
 * passed on (R4). A conversation's stream is read by the live hub (`open`), never passed through.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ASSISTANT_CONTRACT,
  ASSISTANT_LIMITS,
  AgentCheck,
  AssistantSettings,
  CONTRACT_HEADER,
  GRANT_HEADER,
  ClientKey,
  Conversation,
  ConversationPage,
  IDEMPOTENCY_HEADER,
  PERSON_HEADER,
  ProfileList,
  ReadGrants,
  ServiceErrorSchema,
  TurnAnswer,
  check,
  readAnswer,
  unreadable,
  readAssistantEventPage,
  fail,
  ok,
  type Probe,
  type Result,
  type ServiceError,
  REASONS,
  refusedFor,
  asServiceError, type Build } from '@flowbench/contracts';
import { ANSWERED, error, header, readBody, send, wrongMethod, type Answered } from '@flowbench/service-node';
import { z } from 'zod';
import { probeService } from './probe.js';

/** The prefix a client reaches the Assistant under. */
export const ASSISTANT_PREFIX = '/v1/assistant';

const Removed = z.strictObject({ conversation: z.string().min(1) });

/** What each route answers when it succeeds, to prove it before it is passed on. */
function answerOf(method: string, rest: string): z.ZodType | ((json: unknown) => Result<unknown>) | undefined {
  if (rest === '/profiles') return method === 'GET' ? ProfileList : undefined;
  if (rest === '/read-grants') return method === 'GET' || method === 'DELETE' ? ReadGrants : undefined;
  // 1.3: the configured agent, checked; the person's settings
  if (rest === '/agent') return method === 'GET' ? AgentCheck : undefined;
  if (rest === '/settings') return method === 'GET' || method === 'PUT' ? AssistantSettings : undefined;
  if (rest === '/conversations') return method === 'GET' ? ConversationPage : method === 'POST' ? Conversation : undefined;
  // a conversation's stream is not forwarded: the Gateway serves it as a view of the live hub (ADR-0050)
  const m = /^\/conversations\/[^/]+(?:\/(?<what>turns|stop|answers|events))?$/.exec(rest);
  if (m === null) return undefined;
  const what = m.groups?.['what'];
  if (what === undefined) return method === 'GET' ? Conversation : method === 'DELETE' ? Removed : undefined;
  // ADR-0055: an event of a type a newer Assistant added is left out, never a reason to refuse the page
  if (what === 'events') return method === 'GET' ? readAssistantEventPage : undefined;
  return method === 'POST' ? TurnAnswer : undefined;
}

export class AssistantLink {
  constructor(
    private readonly url: string,
    private readonly token: string,
    /** GW13: a fresh grant for the person, for one turn's tools of the conversation named (GW21: a run talk's is for its run). */
    private readonly mint: (person: string, conversation: string) => string,
    /** GW21: the person opened this conversation (a run talk is recorded by the Gateway, never learned from the Assistant later). */
    private readonly opened: (person: string, c: Conversation) => void = () => undefined,
  ) {}

  /** The Assistant's readiness, whether it speaks the Gateway's major of its contract, and whether its image is the Gateway's build (ADR-0055). */
  async ready(build?: Build): Promise<Probe> {
    return probeService('assistant', this.url, [ASSISTANT_CONTRACT], build);
  }

  /** Pass a person's request on (`rest` is the path after the prefix, with its query). */
  async forward(req: IncomingMessage, res: ServerResponse, person: string, url: URL): Promise<Answered> {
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
    const turnOf = method === 'POST' ? /^\/conversations\/(?<id>[^/]+)\/turns$/.exec(rest)?.groups?.['id'] : undefined;
    if (turnOf !== undefined) headers[GRANT_HEADER] = this.mint(person, decodeURIComponent(turnOf));
    let body: string | undefined;
    if ((method === 'POST' && !rest.endsWith('/stop')) || method === 'PUT') {
      const b = await readBody(req, res, ASSISTANT_LIMITS.bodyBytes);
      if (b === ANSWERED) return b;
      body = JSON.stringify(b.json);
      headers['content-type'] = 'application/json';
    }
    let up: Response;
    try {
      up = await fetch(`${this.url}/v1${rest}${url.search}`, { method, headers, ...(body !== undefined ? { body } : {}) });
    } catch (e) {
      return error(res, fail('unavailable', `The Assistant at ${this.url} does not answer: ${message(e)}. Try again.`).error);
    }
    let json: unknown;
    try {
      json = await up.json();
    } catch {
      return error(res, this.broken(`HTTP ${String(up.status)}`, 'its answer is not JSON'));
    }
    if (!up.ok) {
      const e = readAnswer(ServiceErrorSchema, json);
      if (!e.ok) return error(res, this.broken(`HTTP ${String(up.status)}`, e.error.message));
      // the Assistant refuses the Gateway's token only when the two were given different ones: the Gateway's fault, not the person's
      if (refusedFor(e.value, REASONS.token)) return error(res, fail('unavailable', 'The Assistant refused the Gateway\'s service token. The two must read the same token file; restart both after changing it.').error);
      return send(res, up.status, e.value);
    }
    const a = typeof schema === 'function' ? schema(json) : readAnswer(schema, json);
    // ADR-0055: an Assistant of another version is said in plain words, never as a parse error
    if (!a.ok) return error(res, unreadable('gateway', ASSISTANT_CONTRACT, 'assistant', up.headers.get(CONTRACT_HEADER), { ok: false, error: this.broken(`${method} ${rest}`, a.error.message) }).error);
    if (method === 'POST' && rest === '/conversations') {
      // the answer was proven a Conversation above (answerOf): the person's session opened it
      const c = readAnswer(Conversation, a.value);
      if (c.ok) this.opened(person, c.value);
    }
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
    const e = readAnswer(ServiceErrorSchema, json);
    if (!e.ok) return { ok: false, error: this.broken(`HTTP ${String(up.status)}`, e.error.message) };
    if (refusedFor(e.value, REASONS.token)) return fail('unavailable', 'The Assistant refused the Gateway\'s service token. The two must read the same token file; restart both after changing it.');
    return { ok: false, error: asServiceError(e.value) };
  }

  private broken(what: string, why: string): ServiceError {
    return fail('unavailable', `The Assistant at ${this.url} answered ${what} with something ${ASSISTANT_CONTRACT} does not allow: ${why}.`).error;
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
