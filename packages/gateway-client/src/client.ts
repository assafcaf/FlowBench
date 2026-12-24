/**
 * A person's client of the Gateway (`gateway/1.0`, docs/engine-service-spec.md §6). One client for
 * the web app (through its same-origin door, which holds the session), the CLI and MCP (which
 * hold it themselves). Every answer is proven against the contract before it is used (R4); a
 * Gateway that answers outside it, or not at all, is `unavailable`, naming the Gateway.
 *
 * It decides nothing: who acts, which runs are yours and what a run does are the Gateway's and the
 * engine's. The client only carries the request and proves the answer.
 */
import type {
  RecordResult,
  WithdrawResult,
  PlanServer,
  ReadinessAsk} from '@flowbench/contracts';
import {
  asServiceError,
  CLIENT_HEADER,
  CONTRACT_HEADER,
  CommandAnswer,
  StartAnswer,
  EventPage,
  GATEWAY_CONTRACT,
  IDEMPOTENCY_HEADER,
  ImportAnswer,
  LibraryAnswers,
  RunDeleted,
  RunFilesAnswer,
  EngineAgent,
  MachineReadiness,
  OAuthForgotten,
  OAuthStarted,
  SetupView,
  Me,
  MyRun,
  MyRunPage,
  RegistryAnswers,
  ServiceErrorSchema,
  SessionAnswer,
  checkImportedLine,
  readAnswer,
  readEngineEvent,
  unreadable,
  type ImportedEvent,
  fail,
  ok,
  type RunLine,
  type ImportPart,
  type LibraryAnswer,
  type RegistryRequestType,
  type RegistryAnswer,
  type Result,
  type ServiceError,
  type RunCommandType,
  type StartRequestInput,
  InstallAnswer,
  PreflightAnswer,
  type InstallRequestInput,
  type PreflightRequestInput,
  type SetupHarness,
} from '@flowbench/contracts';
import type { z } from 'zod';
import { SseParser, runTopic } from '@flowbench/contracts';
import { liveFrames, type Subscribe } from './live.js';

/** The `fetch` the client uses: the platform's, or one a test or a door passes in. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Where the Gateway answers, without a trailing slash: `http://127.0.0.1:7432`, or a door such as `/__flowbench/gateway`. */
  url: string;
  /** This client's name (`web`, `cli`, `mcp`), recorded as who acts with the person. */
  client: string;
  /** The session to send as a bearer token; none when a door in front adds it. */
  session?: () => string | undefined;
  fetch?: Fetch;
  /**
   * The shared live stream (ADR-0050): when given, `stream` reads its topic there instead of
   * opening a connection of its own. The browser passes it; a tool that follows one run needs none.
   */
  live?: Subscribe;
  /**
   * How long a run command may wait for its answer (default 30 s). A command is one append to the
   * run's log; one that hangs (a server that went away mid-request) is said, never waited on forever:
   * the page that sent it would show it in flight until a reload (QA P15-3).
   */
  commandMs?: number;
}

/** The default deadline of a run command's answer. */
export const COMMAND_MS = 30_000;

export type RegistryType = RegistryRequestType;

export class GatewayClient {
  private readonly fetchFn: Fetch;
  /** The contract the Gateway last named on an answer (ADR-0055): why an answer could not be read, when it is another version. */
  private speaks: string | null = null;

  constructor(private readonly o: ClientOptions) {
    const base = o.fetch ?? ((url, init) => fetch(url, init));
    this.fetchFn = async (url, init) => {
      const res = await base(url, init);
      this.speaks = res.headers.get(CONTRACT_HEADER);
      return res;
    };
  }

  /** GW2: a session for an access token issued to the person. */
  signIn(token: string): Promise<Result<SessionAnswer>> {
    return this.call('POST', '/v1/sign-in', SessionAnswer, { token });
  }

  me(): Promise<Result<Me>> {
    return this.call('GET', '/v1/me', Me);
  }

  /** What the engine's agent needs of a workflow (gateway/1.3, GW15): the harness target it reads. */
  engineAgent(): Promise<Result<EngineAgent>> {
    return this.call('GET', '/v1/engine/agent', EngineAgent);
  }

  /** GW18 (ADR-0046): the machine's readiness; `ask` names secrets and programs to answer for, or asks a fresh check. */
  engineReadiness(ask: z.input<typeof ReadinessAsk> = {}): Promise<Result<MachineReadiness>> {
    return this.call('POST', '/v1/engine/readiness', MachineReadiness, ask);
  }

  /** GW18: what the machine is set up with (secret names only, never values). */
  engineSetup(): Promise<Result<SetupView>> {
    return this.call('GET', '/v1/engine/setup', SetupView);
  }

  /** GW18: run this harness's agent with `def` on this machine. */
  putHarness(harness: string, def: SetupHarness): Promise<Result<SetupView>> {
    return this.call('PUT', `/v1/engine/setup/harnesses/${encodeURIComponent(harness)}`, SetupView, def);
  }

  /** GW18: back to what the environment says for this harness. */
  removeHarness(harness: string): Promise<Result<SetupView>> {
    return this.call('DELETE', `/v1/engine/setup/harnesses/${encodeURIComponent(harness)}`, SetupView);
  }

  /** ADR-0057: start a tool server's sign-in; the address to open in the person's browser. */
  signInStart(server: string, def: PlanServer, redirectUri: string): Promise<Result<OAuthStarted>> {
    return this.call('POST', '/v1/engine/oauth/start', OAuthStarted, { server, def, redirectUri });
  }

  /** ADR-0057: forget the sign-in kept for a server's address. */
  signInForget(url: string): Promise<Result<OAuthForgotten>> {
    return this.call('POST', '/v1/engine/oauth/forget', OAuthForgotten, { url });
  }

  /** GW18: a secret's value, written and never read back. */
  putSecret(name: string, value: string): Promise<Result<SetupView>> {
    return this.call('PUT', `/v1/engine/setup/secrets/${encodeURIComponent(name)}`, SetupView, { value });
  }

  /** ADR-0061: how many steps run at once on the machine; null goes back to the number derived from its cores and memory. */
  putCapacity(slots: number | null): Promise<Result<SetupView>> {
    return this.call('PUT', '/v1/engine/setup/capacity', SetupView, { slots });
  }

  removeSecret(name: string): Promise<Result<SetupView>> {
    return this.call('DELETE', `/v1/engine/setup/secrets/${encodeURIComponent(name)}`, SetupView);
  }

  /** The person's runs, newest first; `before` is the page before's `next`. */
  runs(before?: string, limit?: number): Promise<Result<MyRunPage>> {
    const q = new URLSearchParams();
    if (before !== undefined) q.set('before', before);
    if (limit !== undefined) q.set('limit', String(limit));
    const s = q.toString();
    return this.call('GET', `/v1/runs${s === '' ? '' : `?${s}`}`, MyRunPage);
  }

  /** gateway/1.14 (QA P6-4): the runs kept in another engine store, newest first, with how many there are in all. */
  runsElsewhere(before?: string, limit?: number): Promise<Result<MyRunPage>> {
    const q = new URLSearchParams({ only: 'elsewhere' });
    if (before !== undefined) q.set('before', before);
    if (limit !== undefined) q.set('limit', String(limit));
    return this.call('GET', `/v1/runs?${q.toString()}`, MyRunPage);
  }

  run(runId: string): Promise<Result<MyRun>> {
    return this.call('GET', `/v1/runs/${encodeURIComponent(runId)}`, MyRun);
  }

  /** GW5: start a run of a published version. `key`: the same for a retry of this start. */
  start(key: string, request: StartRequestInput): Promise<Result<StartAnswer>> {
    return this.call('POST', '/v1/runs', StartAnswer, request, key);
  }

  /** gateway/1.8 (ADR-0048 item 3): everything a start would check, with nothing written. */
  preflight(request: PreflightRequestInput): Promise<Result<PreflightAnswer>> {
    return this.call('POST', '/v1/runs/preflight', PreflightAnswer, request);
  }

  /** part 2b: install a published version's installable harness on its own branch. */
  install(request: InstallRequestInput): Promise<Result<InstallAnswer>> {
    return this.call('POST', '/v1/installs', InstallAnswer, request);
  }

  /** One command to a run (answer, retry, message, stop, resume, abandon, commitWork). */
  command(runId: string, key: string, type: RunCommandType, body: Record<string, unknown>): Promise<Result<CommandAnswer>> {
    return this.call('POST', `/v1/runs/${encodeURIComponent(runId)}/commands`, CommandAnswer, { type, body }, key, this.o.commandMs ?? COMMAND_MS);
  }

  /**
   * PROPOSED (docs/cutover-spec.md §6, CONV7): one part of an old run's imported log. The Gateway
   * has no such route yet; until it does, it answers `not_found` and the caller says the import is
   * not served. The key is the part's own (`import:<runId>:<from>`), so a part sent again is one.
   */
  importRun(part: ImportPart): Promise<Result<ImportAnswer>> {
    return this.call('POST', '/v1/runs/import', ImportAnswer, part, `import:${part.runId}:${String(part.from)}`);
  }

  /**
   * The run's lines after `after`, each proven as a log line (R4). A line of an event type a newer
   * engine added is passed on as skipped, keeping its place (ADR-0055), so a fold stays gap-free.
   */
  async events(runId: string, after = 0, limit?: number): Promise<Result<{ events: RunLine[]; last: number }>> {
    const q = new URLSearchParams({ after: String(after) });
    if (limit !== undefined) q.set('limit', String(limit));
    const r = await this.call('GET', `/v1/runs/${encodeURIComponent(runId)}/events?${q.toString()}`, EventPage);
    if (!r.ok) return r;
    const events: RunLine[] = [];
    for (const line of r.value.events) {
      const e = readEngineEvent(line);
      if (!e.ok) return this.broken(`an event of ${runId}: ${e.error.message}`);
      events.push(e.value);
    }
    return ok({ events, last: r.value.last });
  }

  /** An imported run's lines after `after` (GW12, `import/0`), each proven as a stored line: they are not engine events. */
  async importedEvents(runId: string, after = 0, limit?: number): Promise<Result<{ events: ImportedEvent[]; last: number }>> {
    const q = new URLSearchParams({ after: String(after) });
    if (limit !== undefined) q.set('limit', String(limit));
    const r = await this.call('GET', `/v1/runs/${encodeURIComponent(runId)}/events?${q.toString()}`, EventPage);
    if (!r.ok) return r;
    const events: ImportedEvent[] = [];
    for (const line of r.value.events) {
      const e = checkImportedLine(line);
      if (!e.ok) return this.broken(`a line of the imported run ${runId}: ${e.error.message}`);
      events.push(e.value);
    }
    return ok({ events, last: r.value.last });
  }

  /*
   * The Registry through the Gateway's door, `POST /v1/registry` with `{type, v: 1, body}`: the
   * Gateway fills who, when and the envelope. Commands carry `key` (the same on a retry); reads
   * carry none. One method per request type, each proving its own answer.
   */
  projectList(body: { after?: string; limit?: number } = {}): Promise<Result<RegistryAnswer<'project.list'>>> {
    return this.reg('project.list', RegistryAnswers['project.list'], body);
  }
  projectGet(project: string): Promise<Result<RegistryAnswer<'project.get'>>> {
    return this.reg('project.get', RegistryAnswers['project.get'], { project });
  }
  draftGet(project: string): Promise<Result<RegistryAnswer<'draft.get'>>> {
    return this.reg('draft.get', RegistryAnswers['draft.get'], { project });
  }
  versionList(body: { project: string; before?: number; limit?: number }): Promise<Result<RegistryAnswer<'version.list'>>> {
    return this.reg('version.list', RegistryAnswers['version.list'], body);
  }
  versionGet(project: string, version: number): Promise<Result<RegistryAnswer<'version.get'>>> {
    return this.reg('version.get', RegistryAnswers['version.get'], { project, version });
  }
  catalogList(body: { after?: string; limit?: number } = {}): Promise<Result<RegistryAnswer<'catalog.list'>>> {
    return this.reg('catalog.list', RegistryAnswers['catalog.list'], body);
  }
  projectCreate(key: string, body: { project?: string; name: string; doc: unknown; note: string }): Promise<Result<RegistryAnswer<'project.create'>>> {
    return this.reg('project.create', RegistryAnswers['project.create'], body, key);
  }
  draftSave(key: string, body: { project: string; expectedRevision: number; doc: unknown }): Promise<Result<RegistryAnswer<'draft.save'>>> {
    return this.reg('draft.save', RegistryAnswers['draft.save'], body, key);
  }
  versionPublish(key: string, body: { project: string; expectedRevision: number; note: string }): Promise<Result<RegistryAnswer<'version.publish'>>> {
    return this.reg('version.publish', RegistryAnswers['version.publish'], body, key);
  }
  draftReset(key: string, body: { project: string; expectedRevision: number; version: number; branch?: string }): Promise<Result<RegistryAnswer<'draft.reset'>>> {
    return this.reg('draft.reset', RegistryAnswers['draft.reset'], body, key);
  }
  projectRename(key: string, body: { project: string; expectedRevision: number; name: string }): Promise<Result<RegistryAnswer<'project.rename'>>> {
    return this.reg('project.rename', RegistryAnswers['project.rename'], body, key);
  }
  projectDelete(key: string, body: { project: string; expectedRevision: number }): Promise<Result<RegistryAnswer<'project.delete'>>> {
    return this.reg('project.delete', RegistryAnswers['project.delete'], body, key);
  }
  /** ADR-0064: record a result against a version's harness; the same key again records it once. */
  resultRecord(key: string, body: z.input<typeof RecordResult>): Promise<Result<RegistryAnswer<'result.record'>>> {
    return this.reg('result.record', RegistryAnswers['result.record'], body, key);
  }
  /** ADR-0064: withdraw a result recorded by mistake; no summary counts it again. */
  resultWithdraw(key: string, body: z.input<typeof WithdrawResult>): Promise<Result<RegistryAnswer<'result.withdraw'>>> {
    return this.reg('result.withdraw', RegistryAnswers['result.withdraw'], body, key);
  }
  /** ADR-0064: a version's results rolled up per task (split by context key `by`, when given), with each rate's 95% interval. */
  resultSummary(project: string, version: number, by?: string): Promise<Result<RegistryAnswer<'result.summary'>>> {
    return this.reg('result.summary', RegistryAnswers['result.summary'], { project, version, ...(by === undefined ? {} : { by }) });
  }
  /** ADR-0064: a version's results, newest first, a page at a time. */
  resultList(body: { project: string; version: number; before?: number; limit?: number }): Promise<Result<RegistryAnswer<'result.list'>>> {
    return this.reg('result.list', RegistryAnswers['result.list'], body);
  }
  /** The body is the contract's `project.import` (proven by the Registry). */
  projectImport(key: string, body: unknown): Promise<Result<RegistryAnswer<'project.import'>>> {
    return this.reg('project.import', RegistryAnswers['project.import'], body, key);
  }

  /**
   * A file of the run's own, or a folder's entries a page at a time (engine-api/1.1). `path` is
   * relative to the run's files; a file over the bound or not UTF-8 is refused with its size.
   */
  files(runId: string, path = '', after?: string): Promise<Result<RunFilesAnswer>> {
    const q = new URLSearchParams({ path, ...(after !== undefined ? { after } : {}) });
    return this.call('GET', `/v1/runs/${encodeURIComponent(runId)}/files?${q.toString()}`, RunFilesAnswer);
  }

  /** Deletes a run that ended; its branches go too only when `branches` (a run still going is refused: abandon it first). */
  deleteRun(runId: string, branches: boolean): Promise<Result<RunDeleted>> {
    return this.call('DELETE', `/v1/runs/${encodeURIComponent(runId)}?branches=${String(branches)}`, RunDeleted);
  }

  /**
   * The Library's Find through the Gateway's door, `POST /v1/library` (docs/library-spec.md §6):
   * the workflows of every live project, or of one, at its newest version, that fit the words.
   */
  findWorkflows(body: { query: string; project?: string; limit?: number }): Promise<Result<LibraryAnswer<'find.workflows'>>> {
    return this.call('POST', '/v1/library', LibraryAnswers['find.workflows'], { type: 'find.workflows', v: 1, body });
  }

  private reg<S extends z.ZodType>(type: RegistryType, schema: S, body: unknown, key?: string): Promise<Result<z.infer<S>>> {
    return this.call('POST', '/v1/registry', schema, { type, v: 1, body }, key);
  }

  /**
   * GW7: the run's events from `after` on, as they are appended, until `signal` ends it. A dropped
   * link is opened again from the last event received (`Last-Event-ID`), so no event is missed or
   * repeated; `onLink` hears each change of the link. A refusal (not the owner, no such run) ends it.
   */
  async *stream(runId: string, after: number, signal: AbortSignal, onLink: (state: 'open' | 'lost') => void = () => undefined, retryMs: (attempt: number) => Promise<void> = () => Promise.resolve()): AsyncGenerator<RunLine, Result<null>> {
    if (this.o.live !== undefined) return yield* this.liveStream(this.o.live, runId, after, signal, onLink);
    let last = after;
    let attempt = 0;
    const stopped = (): boolean => signal.aborted;
    while (!stopped()) {
      let res: Response;
      try {
        res = await this.fetchFn(`${this.o.url}/v1/runs/${encodeURIComponent(runId)}/stream`, { method: 'GET', headers: { ...this.headers(), 'last-event-id': String(last), accept: 'text/event-stream' }, signal });
      } catch {
        if (stopped()) break;
        onLink('lost');
        await retryMs(++attempt);
        continue;
      }
      if (!res.ok) {
        const refused = await this.refusal(res);
        if (refused.error.retryable) {
          onLink('lost');
          await retryMs(++attempt);
          continue;
        }
        return refused;
      }
      if (res.body === null) return this.broken('the stream has no body');
      onLink('open');
      attempt = 0;
      const parser = new SseParser(String(last));
      const text = new TextDecoder();
      const reader = res.body.getReader();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const bytes: unknown = chunk.value;
          if (!(bytes instanceof Uint8Array)) return this.broken(`the stream of ${runId} sent something that is not bytes`);
          for (const ev of parser.push(text.decode(bytes, { stream: true }))) {
            if (ev.type !== 'engine') continue;
            let json: unknown;
            try {
              json = JSON.parse(ev.data);
            } catch {
              return this.broken(`an event of ${runId} is not JSON`);
            }
            const e = readEngineEvent(json);
            if (!e.ok) return this.broken(`an event of ${runId}: ${e.error.message}`);
            // the stream is gap-free from where it started: a gap or a repeat is a broken link
            if (e.value.seq !== last + 1) return this.broken(`the stream of ${runId} sent event ${String(e.value.seq)} after ${String(last)}`);
            last = e.value.seq;
            yield e.value;
          }
        }
      } catch {
        if (stopped()) break;
      }
      if (stopped()) break;
      onLink('lost');
      await retryMs(++attempt);
    }
    return ok(null);
  }

  /** GW17: the run's topic on the shared live stream, proven as the run stream is. */
  private async *liveStream(live: Subscribe, runId: string, after: number, signal: AbortSignal, onLink: (state: 'open' | 'lost') => void): AsyncGenerator<RunLine, Result<null>> {
    const it = liveFrames(live, runTopic(runId), after, signal);
    let last = after;
    for (;;) {
      const n = await it.next();
      if (n.done === true) return n.value === undefined ? ok(null) : { ok: false, error: n.value };
      const f = n.value;
      if (f.kind === 'link') {
        onLink(f.state);
        continue;
      }
      if (f.kind !== 'event') continue;
      // ADR-0055: an event of a type a newer engine added keeps its place, as a skipped line
      const e = readEngineEvent(f.event);
      if (!e.ok) return this.broken(`an event of ${runId}: ${e.error.message}`);
      if (e.value.seq !== last + 1 || f.seq !== e.value.seq) return this.broken(`the stream of ${runId} sent event ${String(e.value.seq)} after ${String(last)}`);
      last = e.value.seq;
      yield e.value;
    }
  }

  private headers(key?: string): Record<string, string> {
    const h: Record<string, string> = { [CONTRACT_HEADER]: GATEWAY_CONTRACT, [CLIENT_HEADER]: this.o.client };
    const s = this.o.session?.();
    if (s !== undefined) h['authorization'] = `Bearer ${s}`;
    if (key !== undefined) h[IDEMPOTENCY_HEADER] = key;
    return h;
  }

  /** `ms`: how long the whole answer may take; past it the request is ended and said (none: no deadline). */
  private async call<S extends z.ZodType>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, schema: S, body?: unknown, key?: string, ms?: number): Promise<Result<z.infer<S>>> {
    const headers = this.headers(key);
    if (body !== undefined) headers['content-type'] = 'application/json';
    const stop = ms !== undefined ? new AbortController() : undefined;
    const timer = stop !== undefined ? setTimeout(() => {
      stop.abort();
    }, ms) : undefined;
    const late = (): Result<never> => fail('unavailable', `The Gateway at ${this.o.url} did not answer within ${String((ms ?? 0) / 1000)} s. It may have restarted: send it again, and it is done once.`);
    try {
      let res: Response;
      try {
        res = await this.fetchFn(`${this.o.url}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(stop !== undefined ? { signal: stop.signal } : {}) });
      } catch (e) {
        if (stop?.signal.aborted === true) return late();
        return fail('unavailable', `The Gateway at ${this.o.url} does not answer (${e instanceof Error ? e.message : String(e)}). Is FlowBench running?`);
      }
      if (!res.ok) return await this.refusal(res);
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        if (stop?.signal.aborted === true) return late();
        return this.broken(`its answer to ${method} ${path} is not JSON`);
      }
      // ADR-0055: a field a newer Gateway added is dropped, never a reason to refuse its answer
      const r = readAnswer(schema, json);
      return r.ok ? r : this.broken(`its answer to ${method} ${path} breaks ${GATEWAY_CONTRACT}: ${r.error.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A non-2xx answer: the Gateway's ServiceError, or one naming what it sent instead. */
  private async refusal(res: Response): Promise<{ ok: false; error: ServiceError }> {
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return fail(res.status >= 500 ? 'unavailable' : 'invalid', `The Gateway answered ${String(res.status)} with no error in ${GATEWAY_CONTRACT}'s shape.`);
    }
    const e = readAnswer(ServiceErrorSchema, json);
    if (e.ok) return { ok: false, error: asServiceError(e.value) };
    return fail(res.status >= 500 ? 'unavailable' : 'invalid', `The Gateway answered ${String(res.status)} with no error in ${GATEWAY_CONTRACT}'s shape.`);
  }

  /** An answer this client cannot read: another version of the Gateway, said in plain words, or the Gateway's fault. */
  private broken(what: string): { ok: false; error: ServiceError } {
    return unreadable(this.o.client, GATEWAY_CONTRACT, 'gateway', this.speaks, fail('unavailable', `The Gateway at ${this.o.url} broke ${GATEWAY_CONTRACT}: ${what}.`));
  }
}
