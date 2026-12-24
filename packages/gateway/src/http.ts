/**
 * The Gateway's HTTP API (`gateway/1.6`, docs/engine-service-spec.md §6): `node:http`, no
 * framework (ADR-0020). Every request is proven at the door: its contract, its session, its key,
 * its size, its body, its query. What a request may do is the `Gateway`'s to decide.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CLIENT_HEADER,
  CONTRACT_HEADER,
  ClientKey,
  ClientName,
  EventPageQuery,
  GATEWAY_CONTRACT,
  LIBRARY_CONTRACT,
  REGISTRY_CONTRACT,
  GATEWAY_LIMITS,
  GATEWAY_SERVICE,
  HEALTH_PATHS,
  Hello,
  IDEMPOTENCY_HEADER,
  LAUNCH_PREFIX,
  LIVE_PATH,
  LiveChange,
  LiveStreamId,
  MyRunPageQuery,
  HarnessId,
  ReadinessAsk,
  OAUTH_CALLBACK_PATH,
  OAuthCallback,
  OAuthForget,
  OAuthStart,
  RegistryCall,
  SecretName,
  SecretWrite,
  CapacityWrite,
  SetupHarness,
  RunCommand,
  RunDeleteQuery,
  ImportPart,
  RunFilesQuery,
  RunId,
  SignIn,
  StartRequest,
  InstallRequest,
  PreflightRequest,
  StreamFrom,
  assistantTopic,
  runTopic,
  check,
  fail,
  ok,
  REASONS,
  refuse,
  readiness,
  welcome,
  type Probe,
  type Result, type Build } from '@flowbench/contracts';
import { ANSWERED, bearer, error, header, pendingField, query, readBody, send, wrongMethod, type Answered } from '@flowbench/service-node';
import { ASSISTANT_PREFIX, type AssistantLink } from './assistant.js';
import { GRANT_CALLS, asGrantCall, type Acting, type Gateway } from './gateway.js';
import type { LauncherLink } from './launcher.js';
import type { LiveHub } from './live.js';

export const GATEWAY_VERSION = '0.1.0';
/** What the Gateway speaks, named on /readyz (ADR-0055): its own API and the Registry's and Library's it carries. */
export const GATEWAY_SPEAKS = [GATEWAY_CONTRACT, REGISTRY_CONTRACT, LIBRARY_CONTRACT] as const;

/** A client that names none. */
export const DEFAULT_CLIENT = 'api';

export interface ApiOptions {
  gateway: Gateway;
  /** Readiness checks: the store, the engine, the Registry. */
  probes: () => Promise<Probe[]>;
  /** The commit this service's image was built from, named in `/readyz` (ADR-0055). */
  build?: () => Build;
  /** Set while an update waits to be applied (ADR-0055 item 5, QA P16-1): reads are answered, new work is refused. */
  pending?: () => string | undefined;
  report: (what: string, error: unknown) => void;
  /** The Assistant, when this Gateway has one (docs/assistant-spec.md §6). */
  assistant?: AssistantLink;
  /** The launcher, when this Gateway passes the Run dialog on (GW14, ADR-0033). */
  launcher?: LauncherLink;
  /** The live streams (GW17, ADR-0050), and every single-topic stream as a view of them. */
  live: LiveHub;
  /** The clock (ms) the sign-in callback's rate limit counts by. */
  now?: () => number;
}

/** ADR-0057 condition 2: at most this many sign-in returns a minute, from anywhere; a sign-in is a person's click, so this is far above use. */
export const SIGN_IN_RETURNS_PER_MINUTE = 30;

/** The one page a sign-in's return answers: it says how it ended and never shows what it was sent. */
export function signInPage(done: boolean): string {
  const say = done ? 'Signed in. You can close this tab and go back to FlowBench.' : 'The sign-in did not finish. Go back to FlowBench, Settings › Runs, and start it again.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>FlowBench sign-in</title></head><body><p>${say}</p></body></html>`;
}

/** A fixed window: at most `max` in each minute. */
function perMinute(max: number, now: () => number): () => boolean {
  let window = -1;
  let used = 0;
  return () => {
    const w = Math.floor(now() / 60_000);
    if (w !== window) {
      window = w;
      used = 0;
    }
    used += 1;
    return used <= max;
  };
}

/** The request handler for `http.createServer`. */
export function gatewayApi(o: ApiOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const returns = perMinute(SIGN_IN_RETURNS_PER_MINUTE, o.now ?? (() => Date.now()));
  return (req, res) => {
    // ADR-0055: every answer names the contract it is in, so a reader that cannot read it says why
    res.setHeader(CONTRACT_HEADER, GATEWAY_CONTRACT);
    handle(o, req, res, returns).catch((e: unknown) => {
      o.report(`${req.method ?? '?'} ${req.url ?? '?'}`, e);
      if (!res.headersSent) send(res, 500, { code: 'unavailable', message: 'The Gateway failed while answering. It is in the Gateway log; try again.', retryable: true });
      else res.destroy();
    });
  };
}

async function handle(o: ApiOptions, req: IncomingMessage, res: ServerResponse, returns: () => boolean): Promise<Answered> {
  const url = new URL(req.url ?? '/', 'http://gateway');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  // GW1: the probes need no session and no contract
  if (path === HEALTH_PATHS.live && method === 'GET') return send(res, 200, { live: true });
  if (path === HEALTH_PATHS.ready && method === 'GET') {
    const r = readiness(GATEWAY_SERVICE, GATEWAY_VERSION, await o.probes(), GATEWAY_SPEAKS, o.build?.());
    if (!r.ok) throw new Error(r.error.message);
    // QA P16-1: the web app's banner reads `pending` here
    return send(res, r.value.ready ? 200 : 503, { ...r.value, ...pendingField(o.pending?.()) });
  }

  // the contract: the same major, at the same or an older minor
  const contract = header(req, CONTRACT_HEADER);
  if (contract === undefined) return error(res, fail('incompatible', `Name your contract in the ${CONTRACT_HEADER} header; this Gateway speaks ${GATEWAY_CONTRACT}.`).error);
  // ADR-0055: a mismatch names the client by the name it gives, in plain words
  const calling = header(req, CLIENT_HEADER);
  const hello = welcome({ service: GATEWAY_SERVICE, contract, client: calling !== undefined && ClientName.safeParse(calling).success ? calling : DEFAULT_CLIENT, capabilities: [] }, GATEWAY_CONTRACT);
  if (!hello.ok) return error(res, hello.error);

  if (path === '/v1/hello') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const h = check(Hello, body.json);
    if (!h.ok) return error(res, h.error);
    const a = welcome(h.value, GATEWAY_CONTRACT);
    return send(res, a.ok ? 200 : 400, a);
  }

  // ADR-0057 condition 2: the browser's return from a tool server's sign-in, the one route with no
  // session. It reads only code, state, iss and error, is rate limited, and answers one fixed page;
  // the engine refuses a state it did not make, one that expired, or one already used
  if (path === OAUTH_CALLBACK_PATH) {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    const page = (done: boolean, status: number): Answered => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'" });
      res.end(signInPage(done));
      return ANSWERED;
    };
    if (!returns()) return page(false, 429);
    const pick = (k: string): Record<string, string> => {
      const v = url.searchParams.get(k);
      return v === null ? {} : { [k]: v };
    };
    const c = check(OAuthCallback, { ...pick('state'), ...pick('code'), ...pick('iss'), ...pick('error') });
    if (!c.ok) return page(false, 400);
    const done = await o.gateway.engineSignInFinish(c.value);
    return done.ok ? page(true, 200) : page(false, 400);
  }

  if (path === '/v1/sign-in') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const s = check(SignIn, body.json);
    if (!s.ok) return error(res, s.error);
    return reply(res, o.gateway.signIn(s.value.token), 401);
  }

  // GW2: everything else is a signed-in person's
  const session = bearer(req);
  const named = header(req, CLIENT_HEADER);
  const client = named === undefined ? ok(DEFAULT_CLIENT) : check(ClientName, named);
  const me = o.gateway.who(session);
  if (!me.ok) {
    // GW13: a turn's grant acts for its person on the project's draft, and on nothing else
    const granted = o.gateway.grantee(session);
    if (!granted.ok) return send(res, 401, me.error);
    if (!client.ok) return error(res, client.error);
    const acting = { person: granted.value.person, client: client.value };
    // GW21: a run talk's grant reaches that one run's controls and reads, and nothing else
    if (granted.value.run !== undefined) return asRunGranted(o, req, res, url, path, method, acting, granted.value.run);
    return asGranted(o, req, res, path, method, acting);
  }
  const person = me.value.person;
  if (!client.ok) return error(res, client.error);
  const by: Acting = { person, client: client.value };

  if (path === '/v1/me') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return send(res, 200, me.value);
  }

  if (path === '/v1/engine/agent') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return reply(res, await o.gateway.engineAgent());
  }

  // GW18 (ADR-0046, gateway/1.6): the machine's readiness and setup, as the engine answers them
  if (path === '/v1/engine/readiness') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const a = check(ReadinessAsk, body.json);
    if (!a.ok) return error(res, a.error);
    return reply(res, await o.gateway.engineReadiness(a.value));
  }

  if (path === '/v1/engine/setup') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return reply(res, await o.gateway.engineSetup());
  }

  // ADR-0061: how many steps run at once on the machine, as the person sets it
  if (path === '/v1/engine/setup/capacity') {
    if (method !== 'PUT') return wrongMethod(res, 'PUT');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const w = check(CapacityWrite, body.json);
    if (!w.ok) return error(res, w.error);
    return reply(res, await o.gateway.engineCapacity(w.value));
  }

  const setup = /^\/v1\/engine\/setup\/(?<kind>harnesses|secrets)\/(?<name>[^/]+)$/.exec(path)?.groups;
  if (setup?.['kind'] !== undefined && setup['name'] !== undefined) {
    if (method !== 'PUT' && method !== 'DELETE') return wrongMethod(res, 'PUT, DELETE');
    const kind = setup['kind'] === 'harnesses' ? 'harnesses' : 'secrets';
    const name = check(kind === 'harnesses' ? HarnessId : SecretName, decodeURIComponent(setup['name']));
    if (!name.ok) return error(res, name.error);
    if (method === 'DELETE') return reply(res, await o.gateway.engineSetupWrite(kind, name.value, undefined));
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const w = kind === 'harnesses' ? check(SetupHarness, body.json) : check(SecretWrite, body.json);
    if (!w.ok) return error(res, w.error);
    return reply(res, await o.gateway.engineSetupWrite(kind, name.value, w.value));
  }

  // ADR-0057: a tool server's sign-in, started and forgotten by a signed-in person
  if (path === '/v1/engine/oauth/start' || path === '/v1/engine/oauth/forget') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    if (path === '/v1/engine/oauth/start') {
      const s = check(OAuthStart, body.json);
      if (!s.ok) return error(res, s.error);
      return reply(res, await o.gateway.engineSignInStart(s.value));
    }
    const f = check(OAuthForget, body.json);
    if (!f.ok) return error(res, f.error);
    return reply(res, await o.gateway.engineSignInForget(f.value.url));
  }

  if (path === '/v1/sign-out') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    o.gateway.signOut(session);
    return send(res, 200, { signedOut: true });
  }

  // GW9: the Registry, as the person
  if (path === '/v1/registry') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const key = optionalKey(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const call = check(RegistryCall, body.json);
    if (!call.ok) return error(res, call.error);
    // ADR-0067 (as GW21): `via` says an agent sent it, so only the Gateway sets it, on a grant's request
    if (isGrantMarked(call.value.body)) return error(res, { code: 'invalid', message: 'A request of your own may not name via: the Gateway sets it on what an agent sends.', retryable: false });
    return reply(res, await o.gateway.registry(by, key.value, call.value));
  }

  // the Library, as the person (docs/library-spec.md §6)
  if (path === '/v1/library') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const named = header(req, IDEMPOTENCY_HEADER);
    const key = named === undefined ? ok(undefined) : check(ClientKey, named);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const call = check(RegistryCall, body.json);
    if (!call.ok) return error(res, call.error);
    return reply(res, await o.gateway.library(by, key.value, call.value));
  }

  if (path === ASSISTANT_PREFIX || path.startsWith(`${ASSISTANT_PREFIX}/`)) {
    if (o.assistant === undefined) return error(res, fail('not_found', 'This Gateway has no Assistant.').error);
    // a conversation's stream is a view of its live topic (ADR-0050): one way to read the Assistant's stream
    const conv = /^\/conversations\/(?<id>[^/]+)\/stream$/.exec(path.slice(ASSISTANT_PREFIX.length));
    const convId = conv?.groups?.['id'];
    if (convId !== undefined) {
      if (method !== 'GET') return wrongMethod(res, 'GET');
      return view(o, req, res, url, person, assistantTopic(decodeURIComponent(convId)));
    }
    return o.assistant.forward(req, res, person, url);
  }

  // GW14: the Run dialog's repository work, as the person, through a grant for that one request
  if (path === LAUNCH_PREFIX || path.startsWith(`${LAUNCH_PREFIX}/`)) {
    if (o.launcher === undefined) return error(res, fail('not_found', 'This Gateway has no launcher: set FLOWBENCH_GATEWAY_LAUNCHER_URL and FLOWBENCH_GATEWAY_LAUNCHER_KEY_FILE to the web app\'s server and its launch key.').error);
    return o.launcher.forward(req, res, person, url);
  }

  // GW17: the live stream, one per client, split by topic (ADR-0050)
  if (path === LIVE_PATH) {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    const opened = o.live.open(person, res);
    return opened.ok ? ANSWERED : send(res, 429, opened.error);
  }
  if (path.startsWith(`${LIVE_PATH}/`)) {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const id = check(LiveStreamId, decodeURIComponent(path.slice(LIVE_PATH.length + 1)));
    if (!id.ok) return error(res, id.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const change = check(LiveChange, body.json);
    if (!change.ok) return error(res, change.error);
    return reply(res, o.live.change(person, id.value, change.value));
  }

  if (path === '/v1/runs') {
    if (method === 'GET') {
      const q = check(MyRunPageQuery, query(url));
      if (!q.ok) return error(res, q.error);
      return reply(res, q.value.only === 'elsewhere' ? await o.gateway.runsElsewhere(person, q.value.before, q.value.limit) : await o.gateway.runs(person, q.value.before, q.value.limit));
    }
    if (method !== 'POST') return wrongMethod(res, 'GET, POST');
    const key = idempotencyKey(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const start = check(StartRequest, body.json);
    if (!start.ok) return error(res, start.error);
    return reply(res, await o.gateway.start(by, key.value, start.value));
  }

  if (path === '/v1/runs/preflight') {
    // gateway/1.8 (ADR-0048 item 3): what a start would check, with nothing written
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const q = check(PreflightRequest, body.json);
    if (!q.ok) return error(res, q.error);
    return reply(res, await o.gateway.preflight(q.value));
  }

  if (path === '/v1/installs') {
    // part 2b: a version's installable harness, one commit on its own branch, through the engine's clone and mirror
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const q = check(InstallRequest, body.json);
    if (!q.ok) return error(res, q.error);
    return reply(res, await o.gateway.install(q.value));
  }

  if (path === '/v1/runs/import') {
    // GW12: one part of an imported run (import/0), as the person's
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const key = idempotencyKey(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const part = check(ImportPart, body.json);
    if (!part.ok) return error(res, part.error);
    return reply(res, await o.gateway.importPart(by, part.value));
  }

  const m = /^\/v1\/runs\/(?<id>[^/]+)(?:\/(?<what>events|stream|commands|files))?$/.exec(path);
  const id = m?.groups?.['id'];
  if (id === undefined) return error(res, fail('not_found', `There is nothing at ${method} ${path}.`).error);
  const run = check(RunId, decodeURIComponent(id));
  if (!run.ok) return error(res, run.error);
  const what = m?.groups?.['what'];

  if (what === 'commands') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const key = idempotencyKey(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const c = check(RunCommand, body.json);
    if (!c.ok) return error(res, c.error);
    return reply(res, await o.gateway.command(by, key.value, run.value, c.value));
  }

  if (what === undefined && method === 'DELETE') {
    // GW11: delete an ended run of the person's own
    const q = check(RunDeleteQuery, query(url));
    if (!q.ok) return error(res, q.error);
    return reply(res, await o.gateway.remove(person, run.value, q.value.branches));
  }
  if (method !== 'GET') return wrongMethod(res, what === undefined ? 'GET, DELETE' : 'GET');
  if (what === undefined) return reply(res, await o.gateway.run(person, run.value));
  if (what === 'files') {
    const q = check(RunFilesQuery, query(url));
    if (!q.ok) return error(res, q.error);
    return reply(res, await o.gateway.files(person, run.value, q.value));
  }
  if (what === 'events') {
    const q = check(EventPageQuery, query(url));
    if (!q.ok) return error(res, q.error);
    return reply(res, await o.gateway.events(person, run.value, q.value.after, q.value.limit));
  }
  // GW7: the run's stream from where the client left off, a view of its live topic (ADR-0050)
  return view(o, req, res, url, person, runTopic(run.value));
}

/** One topic of the live hub as a plain stream, from `Last-Event-ID` (or `?after`). */
function view(o: ApiOptions, req: IncomingMessage, res: ServerResponse, url: URL, person: string, topic: string): Answered {
  const from = check(StreamFrom, header(req, 'last-event-id') ?? url.searchParams.get('after') ?? '0');
  if (!from.ok) return error(res, from.error);
  o.live.view(person, topic, from.value, res, (e) => {
    error(res, e);
  });
  return ANSWERED;
}

/** An idempotency key, when the request names one (a Registry query needs none). */
function optionalKey(req: IncomingMessage): Result<string | undefined> {
  const named = header(req, IDEMPOTENCY_HEADER);
  return named === undefined ? ok(undefined) : check(ClientKey, named);
}

/** A request made with a grant (GW13): only `POST /v1/registry` for a call in `GRANT_CALLS`. */
async function asGranted(o: ApiOptions, req: IncomingMessage, res: ServerResponse, path: string, method: string, by: Acting): Promise<Answered> {
  const calls = [...GRANT_CALLS];
  const only = `A grant reaches only the project's draft and proposals: POST /v1/registry with ${calls.slice(0, -1).join(', ')} or ${calls.at(-1) ?? ''}.`;
  if (path !== '/v1/registry' || method !== 'POST') return send(res, 403, refuse(REASONS.grantScope, 'refused', only).error);
  const key = optionalKey(req);
  if (!key.ok) return error(res, key.error);
  const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
  if (body === ANSWERED) return body;
  const call = check(RegistryCall, body.json);
  if (!call.ok) return error(res, call.error);
  if (!GRANT_CALLS.has(call.value.type)) return send(res, 403, refuse(REASONS.grantScope, 'refused', only).error);
  return reply(res, await o.gateway.registry(by, key.value, asGrantCall(call.value)));
}

/**
 * A request made with a run talk's grant (GW21, ADR-0060): `POST /v1/runs/<run>/commands` of type
 * `control` only, sent as the person through the orchestrator, and `GET /v1/runs/<run>` and its
 * events. The grant reaches no draft, no other run and no other command.
 */
async function asRunGranted(o: ApiOptions, req: IncomingMessage, res: ServerResponse, url: URL, path: string, method: string, by: Acting, run: string): Promise<Answered> {
  const at = `/v1/runs/${encodeURIComponent(run)}`;
  const only = `The run talk's grant reaches only run ${run}: POST ${at}/commands with type control, GET ${at} and GET ${at}/events.`;
  if (path === `${at}/commands`) {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const key = idempotencyKey(req);
    if (!key.ok) return error(res, key.error);
    const body = await readBody(req, res, GATEWAY_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const c = check(RunCommand, body.json);
    if (!c.ok) return error(res, c.error);
    if (c.value.type !== 'control') return send(res, 403, refuse(REASONS.grantScope, 'refused', only).error);
    return reply(res, await o.gateway.command(by, key.value, run, c.value, 'orchestrator'));
  }
  if (method === 'GET' && path === at) return reply(res, await o.gateway.run(by.person, run));
  if (method === 'GET' && path === `${at}/events`) {
    const q = check(EventPageQuery, query(url));
    if (!q.ok) return error(res, q.error);
    return reply(res, await o.gateway.events(by.person, run, q.value.after, q.value.limit));
  }
  return send(res, 403, refuse(REASONS.grantScope, 'refused', only).error);
}

function idempotencyKey(req: IncomingMessage): Result<string> {
  const k = header(req, IDEMPOTENCY_HEADER);
  if (k === undefined) return fail('invalid', `Send an ${IDEMPOTENCY_HEADER} header: a new one for each new request, the same one when you retry.`);
  return check(ClientKey, k);
}

function reply<T>(res: ServerResponse, r: Result<T>, refusedStatus?: number): Answered {
  if (r.ok) return send(res, 200, r.value);
  return refusedStatus !== undefined && r.error.code === 'refused' ? send(res, refusedStatus, r.error) : error(res, r.error);
}

/** Whether a Registry call's body names `via`, which only the Gateway sets (ADR-0067). */
function isGrantMarked(body: unknown): boolean {
  return body !== null && typeof body === 'object' && !Array.isArray(body) && 'via' in body;
}
