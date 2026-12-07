/**
 * The engine's HTTP API (docs/engine-service-spec.md §3): `node:http`, no framework (ADR-0020).
 * Every request is proven at the door: its token, its contract, its size, its body, its query.
 * Nothing in here decides anything about a run: that is the host's and the engine's.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CONTRACT_HEADER,
  CommandRequest,
  ENGINE_API_CONTRACT,
  ENGINE_CONTRACT,
  ENGINE_API_LIMITS,
  ENGINE_API_SERVICE,
  EventPageQuery,
  type EngineAgent,
  HEALTH_PATHS,
  HTTP_STATUS,
  Hello,
  RunId,
  EngineImport, checkImportedLine, RunDeleteQuery, RunFilesQuery,
  RunLookup,
  RunPageQuery,
  RepoInstall,
  RepoRead,
  StartCheck,
  type StartCheckAnswer,
  ReadinessAsk,
  OAuthCallback,
  OAuthForget,
  OAuthStart,
  HarnessId,
  SecretName,
  SecretWrite,
  SetupHarness,
  CapacityWrite,
  StreamFrom,
  type RepoInstallAnswer,
  type RepoReadAnswer,
  type Result,
  check,
  checkEvent,
  fail,
  readiness,
  welcome,
  type Probe,
  REASONS, type Build } from '@flowbench/contracts';
import { ANSWERED, bearer, digest, error, header, pendingField, pendingRefusal, query, readBody, sameSecret, send, wrongMethod, type Answered } from '@flowbench/service-node';
import { SignInRefused } from '@flowbench/agent-acp';
import type { CommandResult, Idempotent } from './commands.js';
import { runFiles } from './files.js';
import type { RunHost } from './host.js';
import type { Machine } from './machine.js';
import type { StreamHub } from './stream.js';

export const ENGINE_VERSION = '0.1.0';
/** The commands that only stop work: still taken while an update waits (QA P16-1). */
export const STOPS_WORK: ReadonlySet<string> = new Set(['stop', 'abandon']);
/** What the engine speaks, named on /readyz (ADR-0055): its API and the log its events are read as. */
export const ENGINE_SPEAKS = [ENGINE_API_CONTRACT, ENGINE_CONTRACT] as const;

export interface ApiOptions {
  host: RunHost;
  hub: StreamHub;
  idempotent: Idempotent;
  /** The folder of a run's own files (ADR-0022). */
  filesOf: (runId: string) => Promise<string>;
  /** The service token the Gateway presents (ADR-0024). */
  token: string;
  /** ES28: what the engine's agent needs of a workflow (`GET /v1/agent`), from its setup. */
  agent: () => Promise<EngineAgent>;
  /** 1.11 (ADR-0056): fetch a repository into the engine's clone and read what a dress plan reads at a commit or branch. */
  read: (r: RepoRead) => Promise<Result<RepoReadAnswer>>;
  /** Part 2b: the installable harness as one commit on a flowbench/install- branch of the engine's clone, mirrored. */
  install: (r: RepoInstall) => Promise<Result<RepoInstallAnswer>>;
  /** 1.11 (ADR-0048 item 3): why this engine could not start a run of a plan on a repository with its bindings now; admission runs the same. */
  check: (c: StartCheck) => Promise<StartCheckAnswer>;
  /** ADR-0046: the machine's setup and readiness (`/v1/readiness`, `/v1/setup`). */
  machine: Machine;
  /** Readiness checks besides the host's own (the agent runner). */
  probes: () => Promise<Probe[]>;
  /** The commit this service's image was built from, named in `/readyz` (ADR-0055). */
  build?: () => Build;
  /** Set while an update waits to be applied (ADR-0055 item 5, QA P16-1): reads are answered, new work is refused. */
  pending?: () => string | undefined;
  report: (what: string, error: unknown) => void;
}

/** The request handler for `http.createServer`. */
export function engineApi(o: ApiOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const want = digest(o.token);
  return (req, res) => {
    // ADR-0055: every answer names the contract it is in, so a reader that cannot read it says why
    res.setHeader(CONTRACT_HEADER, ENGINE_API_CONTRACT);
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
    const r = readiness('engine', ENGINE_VERSION, [...o.host.probes(), ...(await o.probes())], ENGINE_SPEAKS, o.build?.());
    // two checks with one name is this process's own bug: a 500, reported, never an answer about the caller
    if (!r.ok) throw new Error(r.error.message);
    // which store this engine writes, so an operator can tell two engines' stores apart (QA P6-4);
    // and what a restart would cut off: docker:dev waits for 0 before it starts the stack again
    return send(res, r.value.ready ? 200 : 503, { ...r.value, store: o.host.store(), working: o.host.working(), ...pendingField(o.pending?.()) });
  }

  // the token: compared in constant time over its digest, so neither its value nor its length leaks
  if (!sameSecret(bearer(req), want)) return send(res, 401, { code: 'refused', message: 'Sign in: this engine answers only the Gateway.', retryable: false, reason: REASONS.token });

  // the contract: the same major, at the same or an older minor
  const contract = header(req, CONTRACT_HEADER);
  if (contract === undefined) return error(res, fail('incompatible', `Name your contract in the ${CONTRACT_HEADER} header; this engine speaks ${ENGINE_API_CONTRACT}.`).error);
  const hello = welcome({ service: ENGINE_API_SERVICE, contract, client: 'gateway' /* only the Gateway holds the token */, capabilities: [] }, ENGINE_API_CONTRACT);
  if (!hello.ok) return error(res, hello.error);

  if (path === '/v1/hello') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const h = check(Hello, body.json);
    if (!h.ok) return error(res, h.error);
    const a = welcome(h.value, ENGINE_API_CONTRACT);
    return a.ok ? send(res, 200, a) : send(res, HTTP_STATUS.incompatible, a);
  }

  if (path === '/v1/repos/read') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const r = check(RepoRead, body.json);
    if (!r.ok) return error(res, r.error);
    const a = await o.read(r.value);
    return a.ok ? send(res, 200, a.value) : error(res, a.error);
  }

  if (path === '/v1/repos/install') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.commandBytes);
    if (body === ANSWERED) return body;
    const r = check(RepoInstall, body.json);
    if (!r.ok) return error(res, r.error);
    const a = await o.install(r.value);
    return a.ok ? send(res, 200, a.value) : error(res, a.error);
  }

  if (path === '/v1/check') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const c = check(StartCheck, body.json);
    if (!c.ok) return error(res, c.error);
    return send(res, 200, await o.check(c.value));
  }

  if (path === '/v1/commands') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.commandBytes);
    if (body === ANSWERED) return body;
    const c = check(CommandRequest, body.json);
    if (!c.ok) return error(res, c.error);
    // QA P16-1: while an update waits, nothing new starts; stopping work stays possible
    if (o.pending?.() !== undefined && !STOPS_WORK.has(c.value.type)) return error(res, pendingRefusal());
    const answer: CommandResult = await o.idempotent.run(c.value, () => o.host.command(c.value));
    // 1.15: the store the run is written to, so a client knows which store's answers speak for it
    return answer.ok ? send(res, 200, { ...answer.value, store: o.host.store().id }) : error(res, answer.error);
  }

  if (path === '/v1/agent') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return send(res, 200, await o.agent());
  }

  if (path === '/v1/readiness') {
    // ADR-0046: one readiness answer; the body names secrets and programs to answer for besides the engine's own
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const a = check(ReadinessAsk, body.json);
    if (!a.ok) return error(res, a.error);
    return send(res, 200, await o.machine.readiness(a.value));
  }

  if (path === '/v1/setup') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    return send(res, 200, o.machine.view());
  }

  // ADR-0061: the steps at once on this machine, as the person sets it (null: the derived number)
  if (path === '/v1/setup/capacity') {
    if (method !== 'PUT') return wrongMethod(res, 'PUT');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const w = check(CapacityWrite, body.json);
    if (!w.ok) return error(res, w.error);
    o.machine.setSlots(w.value.slots);
    return send(res, 200, o.machine.view());
  }

  // ADR-0057: a remote tool server's OAuth sign-in; the engine is the client and keeps the token
  if (path === '/v1/oauth/start' || path === '/v1/oauth/callback' || path === '/v1/oauth/forget') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    try {
      if (path === '/v1/oauth/start') {
        const s = check(OAuthStart, body.json);
        if (!s.ok) return error(res, s.error);
        return send(res, 200, { authorizationUrl: await o.machine.startSignIn(s.value.server, s.value.def, s.value.redirectUri) });
      }
      if (path === '/v1/oauth/callback') {
        const c = check(OAuthCallback, body.json);
        if (!c.ok) return error(res, c.error);
        return send(res, 200, await o.machine.finishSignIn(c.value));
      }
      const f = check(OAuthForget, body.json);
      if (!f.ok) return error(res, f.error);
      o.machine.forgetSignIn(f.value.url);
      return send(res, 200, {});
    } catch (e) {
      if (e instanceof SignInRefused) return error(res, fail('refused', e.message).error);
      throw e;
    }
  }

  const setup = /^\/v1\/setup\/(?<kind>harnesses|secrets)\/(?<name>[^/]+)$/.exec(path)?.groups;
  if (setup?.['kind'] !== undefined && setup['name'] !== undefined) {
    if (method !== 'PUT' && method !== 'DELETE') return wrongMethod(res, 'PUT, DELETE');
    const harness = setup['kind'] === 'harnesses';
    const n = check(harness ? HarnessId : SecretName, decodeURIComponent(setup['name']));
    if (!n.ok) return error(res, n.error);
    if (method === 'DELETE') {
      if (harness) o.machine.removeHarness(n.value);
      else o.machine.removeSecret(n.value);
      return send(res, 200, o.machine.view());
    }
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    if (harness) {
      const def = check(SetupHarness, body.json);
      if (!def.ok) return error(res, def.error);
      o.machine.putHarness(n.value, def.value);
      return send(res, 200, o.machine.view());
    }
    const v = check(SecretWrite, body.json);
    if (!v.ok) return error(res, v.error);
    // written, never read back (ADR-0023): the answer is the setup, which names secrets only
    o.machine.putSecret(n.value, v.value.value);
    return send(res, 200, o.machine.view());
  }

  if (path === '/v1/runs') {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    const q = check(RunPageQuery, query(url));
    if (!q.ok) return error(res, q.error);
    return send(res, 200, await o.host.list(q.value.after ?? '', q.value.limit));
  }

  if (path === '/v1/runs/lookup') {
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const l = check(RunLookup, body.json);
    if (!l.ok) return error(res, l.error);
    return send(res, 200, { runs: await o.host.lookup(l.value.runs) });
  }

  if (path === '/v1/runs/import') {
    // ES27: one part of an imported run (import/0), kept as a record
    if (method !== 'POST') return wrongMethod(res, 'POST');
    const body = await readBody(req, res, ENGINE_API_LIMITS.bodyBytes);
    if (body === ANSWERED) return body;
    const b = check(EngineImport, body.json);
    if (!b.ok) return error(res, b.error);
    const r = await o.host.importPart(b.value.part, b.value.by.person ?? b.value.by.client);
    return r.ok ? send(res, 200, r.value) : error(res, r.error);
  }

  const one = /^\/v1\/runs\/(?<id>[^/]+)$/.exec(path)?.groups?.['id'];
  if (one !== undefined && one !== 'lookup' && one !== 'import') {
    // 1.15: one run, or a refusal that says why; ES26: delete an ended run, by its id; asked again, it removes nothing more
    if (method !== 'DELETE' && method !== 'GET') return wrongMethod(res, 'GET, DELETE');
    const run = check(RunId, decodeURIComponent(one));
    if (!run.ok) return error(res, run.error);
    if (method === 'GET') {
      const found = await o.host.find(run.value);
      return found.ok ? send(res, 200, found.value) : error(res, found.error);
    }
    const q = check(RunDeleteQuery, query(url));
    if (!q.ok) return error(res, q.error);
    const r = await o.host.remove(run.value, q.value.branches);
    return r.ok ? send(res, 200, r.value) : error(res, r.error);
  }

  const m = /^\/v1\/runs\/(?<id>[^/]+)\/(?<what>events|stream|files)$/.exec(path);
  const id = m?.groups?.['id'];
  const what = m?.groups?.['what'];
  if (id !== undefined && what !== undefined) {
    if (method !== 'GET') return wrongMethod(res, 'GET');
    const run = check(RunId, decodeURIComponent(id));
    if (!run.ok) return error(res, run.error);
    if (what === 'files') {
      // ES25: a run this engine has a log of, its own files only
      const q = check(RunFilesQuery, query(url));
      if (!q.ok) return error(res, q.error);
      const found = await o.host.find(run.value);
      if (!found.ok) return error(res, found.error);
      const r = await runFiles(await o.filesOf(run.value), q.value.path, q.value.after);
      return r.ok ? send(res, 200, r.value) : error(res, r.error);
    }
    if (what === 'events') {
      const q = check(EventPageQuery, query(url));
      if (!q.ok) return error(res, q.error);
      const lines = await o.host.page(run.value, q.value.after, q.value.limit);
      // what the store gives back is proven before it leaves the engine (R4): an imported run's lines by import/0
      const imported = await o.host.imported(run.value);
      const events = lines.map((line, i) => {
        const e = imported ? checkImportedLine(line) : checkEvent(line);
        if (!e.ok) throw new Error(`Run ${run.value}: stored line ${String(i + 1)} after seq ${String(q.value.after)} is not a valid event: ${e.error.message}`);
        return e.value;
      });
      // `last` is the log's last seq (as the Assistant's pages give theirs), so a reader knows whether
      // more pages follow; read after the page, it is never below the page's own last event
      const head = (await o.host.lookup([run.value]))[0]?.seq ?? 0;
      return send(res, 200, { runId: run.value, events, last: Math.max(head, events.at(-1)?.seq ?? q.value.after) });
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
