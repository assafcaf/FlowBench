/**
 * The Assistant's HTTP API (`assistant-api/1.3`, docs/assistant-spec.md §3): `node:http`, no
 * framework (ADR-0020). Every request is proven at the door: the service token (only the Gateway
 * calls it), the contract, the person the Gateway names, the key, the size, the body and the query.
 * What a request may do is the `Assistant`'s to decide.
 *
 *   GET    /v1/profiles
 *   GET    /v1/conversations                     ?profile&ref&before&limit
 *   POST   /v1/conversations                     NewConversation
 *   GET    /v1/conversations/<id>
 *   DELETE /v1/conversations/<id>
 *   POST   /v1/conversations/<id>/turns          SendMessage (+ flowbench-grant)
 *   POST   /v1/conversations/<id>/stop
 *   POST   /v1/conversations/<id>/answers        QuestionAnswer
 *   GET    /v1/conversations/<id>/events         ?after&limit
 *   GET    /v1/conversations/<id>/stream         Last-Event-ID | ?after
 *   GET    /v1/read-grants                       the folders the person always allows (1.1)
 *   DELETE /v1/read-grants                       ?folder= forgets one (1.1)
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ASSISTANT_CONTRACT,
  ASSISTANT_LIMITS,
  ASSISTANT_SERVICE,
  ForgetReadGrant,
  AssistantEventPageQuery,
  AssistantSettings,
  ClientKey,
  CONTRACT_HEADER,
  ConversationId,
  ConversationPageQuery,
  GRANT_HEADER,
  HEALTH_PATHS,
  Hello,
  IDEMPOTENCY_HEADER,
  NewConversation,
  PERSON_HEADER,
  Person,
  QuestionAnswer,
  SendMessage,
  StreamFrom,
  check,
  fail,
  readiness,
  welcome,
  type Probe,
  type Result,
  REASONS, type Build } from '@flowbench/contracts';
import { ANSWERED, bearer, digest, error, header, pendingField, pendingRefusal, query, readBody, sameSecret, send, wrongMethod, type Answered } from '@flowbench/service-node';
import type { Assistant } from './assistant.js';
import type { StreamHub } from './stream.js';

export const ASSISTANT_VERSION = '0.1.0';
/** AA9: a grant the Gateway passes is at most 4 KiB of printable characters. */
const GRANT = /^[\x21-\x7e]{1,4096}$/;

export interface ApiOptions {
  assistant: Assistant;
  hub: StreamHub;
  token: string;
  probes: () => Promise<Probe[]>;
  /** The commit this service's image was built from, named in `/readyz` (ADR-0055). */
  build?: () => Build;
  /** Set while an update waits to be applied (ADR-0055 item 5, QA P16-1): reads are answered, new work is refused. */
  pending?: () => string | undefined;
  report: (what: string, error: unknown) => void;
}

export function assistantApi(o: ApiOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const want = digest(o.token);
  return (req, res) => {
    // ADR-0055: every answer names the contract it is in, so a reader that cannot read it says why
    res.setHeader(CONTRACT_HEADER, ASSISTANT_CONTRACT);
    handle(o, want, req, res).catch((e: unknown) => {
      o.report(`${req.method ?? '?'} ${req.url ?? '?'}`, e);
      if (!res.headersSent) send(res, 500, { code: 'unavailable', message: 'The Assistant failed while answering. It is in the Assistant log; try again.', retryable: true });
      else res.destroy();
    });
  };
}

async function handle(o: ApiOptions, want: Buffer, req: IncomingMessage, res: ServerResponse): Promise<Answered> {
  const url = new URL(req.url ?? '/', 'http://assistant');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  // the probes need no token and no contract
  if (path === HEALTH_PATHS.live && method === 'GET') return send(res, 200, { live: true });
  if (path === HEALTH_PATHS.ready && method === 'GET') {
    const r = readiness('assistant', ASSISTANT_VERSION, await o.probes(), [ASSISTANT_CONTRACT], o.build?.());
    if (!r.ok) throw new Error(r.error.message);
    return send(res, r.value.ready ? 200 : 503, { ...r.value, ...pendingField(o.pending?.()) });
  }

  if (!sameSecret(bearer(req), want)) return send(res, 401, { code: 'refused', message: 'Sign in: this Assistant answers only the Gateway.', retryable: false, reason: REASONS.token });

  const contract = header(req, CONTRACT_HEADER);
  if (contract === undefined) return error(res, fail('incompatible', `Name your contract in the ${CONTRACT_HEADER} header; this Assistant speaks ${ASSISTANT_CONTRACT}.`).error);
  const hello = welcome({ service: ASSISTANT_SERVICE, contract, client: 'gateway' /* only the Gateway holds the token */, capabilities: [] }, ASSISTANT_CONTRACT);
  if (!hello.ok) return error(res, hello.error);

  if (path === '/v1/hello') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, 64 * 1024);
    if (body === ANSWERED) return body;
    const h = check(Hello, body.json);
    if (!h.ok) return error(res, h.error);
    const a = welcome(h.value, ASSISTANT_CONTRACT);
    return send(res, a.ok ? 200 : 400, a);
  }

  if (path === '/v1/profiles') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return send(res, 200, { profiles: o.assistant.profiles() });
  }

  // AS2: everything else acts for the person the Gateway proved
  const who = check(Person, header(req, PERSON_HEADER) ?? '');
  if (!who.ok) return error(res, fail('invalid', `Name the acting person in the ${PERSON_HEADER} header: ${who.error.message}`).error);
  const person = who.value;
  const a = o.assistant;

  // 1.3: the configured agent, checked now (AS18); the same for everyone
  if (path === '/v1/agent') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return reply(res, await a.agent());
  }

  // 1.3: what the person chose for their own conversations (AS17)
  if (path === '/v1/settings') {
    if (method === 'GET') return reply(res, a.settings(person));
    if (method !== 'PUT') return wrongMethod(res, 'GET, PUT');
    const key = keyOf(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, 64 * 1024);
    if (body === ANSWERED) return body;
    const st = check(AssistantSettings, body.json);
    if (!st.ok) return error(res, st.error);
    return reply(res, a.saveSettings(person, key.value, st.value));
  }

  if (path === '/v1/read-grants') {
    if (method === 'GET') return reply(res, a.readGrants(person));
    if (method !== 'DELETE') return wrongMethod(res, 'GET, DELETE');
    const f = check(ForgetReadGrant, query(url));
    if (!f.ok) return error(res, f.error);
    return reply(res, a.forgetRead(person, f.value.folder));
  }

  if (path === '/v1/conversations') {
    if (method === 'GET') {
      const q = check(ConversationPageQuery, query(url));
      if (!q.ok) return error(res, q.error);
      return reply(res, a.list(person, q.value));
    }
    if (method !== 'POST') return wrongMethod(res, 'GET, POST');
    const key = keyOf(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, 64 * 1024);
    if (body === ANSWERED) return body;
    const c = check(NewConversation, body.json);
    if (!c.ok) return error(res, c.error);
    return reply(res, a.create(person, key.value, c.value));
  }

  const m = /^\/v1\/conversations\/(?<id>[^/]+)(?:\/(?<what>turns|stop|answers|events|stream))?$/.exec(path);
  const raw = m?.groups?.['id'];
  if (raw === undefined) return error(res, fail('not_found', `There is nothing at ${method} ${path}.`).error);
  const idr = check(ConversationId, decodeURIComponent(raw));
  if (!idr.ok) return error(res, idr.error);
  const id = idr.value;
  const what = m?.groups?.['what'];

  if (what === undefined) {
    if (method === 'GET') return reply(res, a.get(person, id));
    if (method !== 'DELETE') return wrongMethod(res, 'GET, DELETE');
    const key = keyOf(req);
    if (!key.ok) return error(res, key.error);
    return reply(res, a.remove(person, key.value, id));
  }

  if (what === 'events' || what === 'stream') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    if (what === 'events') {
      const q = check(AssistantEventPageQuery, query(url));
      if (!q.ok) return error(res, q.error);
      return reply(res, a.events(person, id, q.value.after, q.value.limit));
    }
    const from = check(StreamFrom, header(req, 'last-event-id') ?? url.searchParams.get('after') ?? '0');
    if (!from.ok) return error(res, from.error);
    const own = a.own(person, id);
    if (!own.ok) return error(res, own.error);
    if (!o.hub.room(id)) return error(res, fail('unavailable', `Conversation ${id} has ${String(ASSISTANT_LIMITS.streamsPerConversation)} streams open, its most. Close one, or try again.`).error);
    o.hub.follow(id, from.value, res);
    return ANSWERED;
  }

  if (method !== 'POST') return wrongMethod(res, 'POST');
  const key = keyOf(req);
  if (!key.ok) return error(res, key.error);
  if (what === 'stop') return reply(res, a.stop(person, key.value, id));
  // QA P16-1: while an update waits, no new turn starts (a message, an answer); stopping stays possible
  if (o.pending?.() !== undefined) {
    req.resume();
    return error(res, pendingRefusal());
  }
  const body = await readBody(req, res, what === 'turns' ? ASSISTANT_LIMITS.bodyBytes : 64 * 1024);
  if (body === ANSWERED) return body;
  if (what === 'answers') {
    const q = check(QuestionAnswer, body.json);
    if (!q.ok) return error(res, q.error);
    return reply(res, a.answer(person, key.value, id, q.value));
  }
  const msg = check(SendMessage, body.json);
  if (!msg.ok) return error(res, msg.error);
  const g = header(req, GRANT_HEADER);
  if (g !== undefined && !GRANT.test(g)) return error(res, fail('invalid', `The ${GRANT_HEADER} header is 1 to 4096 printable characters.`).error);
  return reply(res, a.send(person, key.value, id, msg.value, g));
}

function keyOf(req: IncomingMessage): Result<string> {
  const k = header(req, IDEMPOTENCY_HEADER);
  if (k === undefined) return fail('invalid', `Send an ${IDEMPOTENCY_HEADER} header: a new one for each new request, the same one when you retry.`);
  return check(ClientKey, k);
}

function reply<T>(res: ServerResponse, r: Result<T>): Answered {
  return r.ok ? send(res, 200, r.value) : error(res, r.error);
}
