/**
 * The engine as the Gateway reaches it (`engine-api/1.11`, ADR-0024): every request with the service
 * token and the contract header, every answer proven before it is used (R4). A refusal the engine
 * gives travels on as it is; an engine that does not answer is `unavailable`, naming its URL.
 */
import {
  CONTRACT_HEADER,
  CommandAnswer,
  ENGINE_API_CONTRACT,
  ENGINE_CONTRACT,
  ENGINE_API_SERVICE,
  EngineAgent,
  EventPage,
  ImportAnswer,
  MachineReadiness,
  OAuthFinished,
  OAuthForgotten,
  OAuthStarted,
  type OAuthCallback,
  type OAuthStart,
  SetupView,
  RunDeleted,
  RunFilesAnswer,
  RunLookupAnswer,
  RunFound,
  RepoInstallAnswer,
  RepoReadAnswer,
  StartCheckAnswer,
  ServiceErrorSchema,
  readAnswer,
  unreadable,
  fail,
  ok,
  type CommandRequest,
  type Probe,
  type Result,
  type RunFilesQuery,
  type RepoInstallInput,
  type RepoReadInput,
  type StartCheckInput,
  type EngineImport,
  type RunSummary,
  type ReadinessAsk,
  type SecretWrite,
  type CapacityWrite,
  type SetupHarness,
  REASONS,
  refusedFor,
  asServiceError, type Build } from '@flowbench/contracts';
import { z } from 'zod';
import { probeService } from './probe.js';

/** What the client sends: a method, maybe a body, headers and a stop signal. */
interface Req {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

const Welcome = z.object({ ok: z.literal(true), contract: z.string() });
const Unwelcome = z.object({ ok: z.literal(false), error: ServiceErrorSchema });

export class EngineClient {
  /** The contract the engine last named on an answer (ADR-0055). */
  private speaks: string | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  /** The contract handshake: the engine speaks our major at our minor or later. */
  async hello(): Promise<Result<string>> {
    const r = await this.fetch('/v1/hello', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: ENGINE_API_SERVICE, contract: ENGINE_API_CONTRACT, client: 'gateway', capabilities: [] }) });
    if (!r.ok) return r;
    let body: unknown;
    try {
      body = await r.value.json();
    } catch {
      return this.broken('hello', 'its answer is not JSON');
    }
    // a hello is answered with a welcome, or with why not (both in the hello's own shape)
    const w = readAnswer(z.union([Welcome, Unwelcome]), body);
    if (!w.ok) return this.broken('hello', w.error.message);
    return w.value.ok ? ok(w.value.contract) : fail(w.value.error.code, w.value.error.message);
  }

  async command(req: CommandRequest): Promise<Result<z.infer<typeof CommandAnswer>>> {
    const r = await this.call('/v1/commands', { method: 'POST', body: JSON.stringify(req) });
    if (!r.ok) return r;
    const a = readAnswer(CommandAnswer, r.value);
    return a.ok ? a : this.broken('a command', a.error.message);
  }

  /** 1.11 (ADR-0056): the engine fetches the repository into its clone and answers what a dress reads at `at`. */
  async read(q: RepoReadInput): Promise<Result<RepoReadAnswer>> {
    const r = await this.call('/v1/repos/read', { method: 'POST', body: JSON.stringify(q) });
    if (!r.ok) return r;
    const a = readAnswer(RepoReadAnswer, r.value);
    return a.ok ? a : this.broken('a repository read', a.error.message);
  }

  /** Part 2b: the installable harness as one commit on its flowbench/install- branch of the engine's clone, mirrored. */
  async install(q: RepoInstallInput): Promise<Result<RepoInstallAnswer>> {
    const r = await this.call('/v1/repos/install', { method: 'POST', body: JSON.stringify(q) });
    if (!r.ok) return r;
    const a = readAnswer(RepoInstallAnswer, r.value);
    return a.ok ? a : this.broken('an install', a.error.message);
  }

  /** 1.11 (ADR-0048 item 3): why the engine could not start this plan on this repository now (admission's own reasons); it also names the credentials the run would hold and its repository (ADR-0047 amendment 1). */
  async check(q: StartCheckInput): Promise<Result<StartCheckAnswer>> {
    const r = await this.call('/v1/check', { method: 'POST', body: JSON.stringify(q) });
    if (!r.ok) return r;
    const a = readAnswer(StartCheckAnswer, r.value);
    return a.ok ? a : this.broken('a start check', a.error.message);
  }

  /** What the engine's agent needs of a workflow (ES28): the harness target it reads. */
  async agent(): Promise<Result<EngineAgent>> {
    const r = await this.call('/v1/agent', { method: 'GET' });
    if (!r.ok) return r;
    const a = readAnswer(EngineAgent, r.value);
    return a.ok ? a : this.broken('its agent', a.error.message);
  }

  /** ADR-0046: the machine's readiness, with the secrets and programs asked answered too. */
  async readiness(ask: ReadinessAsk): Promise<Result<MachineReadiness>> {
    const r = await this.call('/v1/readiness', { method: 'POST', body: JSON.stringify(ask) });
    if (!r.ok) return r;
    const a = readAnswer(MachineReadiness, r.value);
    return a.ok ? a : this.broken('its readiness', a.error.message);
  }

  /** ADR-0046: what the machine is set up with (never a secret's value). */
  async setup(): Promise<Result<SetupView>> {
    return this.setupAnswer(await this.call('/v1/setup', { method: 'GET' }));
  }

  /** ADR-0046: one harness's agent or one secret written (`body`) or removed (no body); the setup after it. */
  async setupWrite(kind: 'harnesses' | 'secrets', name: string, body: SetupHarness | SecretWrite | undefined): Promise<Result<SetupView>> {
    const path = `/v1/setup/${kind}/${encodeURIComponent(name)}`;
    return this.setupAnswer(await this.call(path, body === undefined ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify(body) }));
  }

  /** ADR-0061: the steps at once on the machine set (or back to derived with null); the setup after it. */
  async setCapacity(w: CapacityWrite): Promise<Result<SetupView>> {
    return this.setupAnswer(await this.call('/v1/setup/capacity', { method: 'PUT', body: JSON.stringify(w) }));
  }

  /** ADR-0057: a tool server's sign-in started; the address the person opens. */
  async oauthStart(s: OAuthStart): Promise<Result<OAuthStarted>> {
    const r = await this.call('/v1/oauth/start', { method: 'POST', body: JSON.stringify(s) });
    if (!r.ok) return r;
    const a = readAnswer(OAuthStarted, r.value);
    return a.ok ? a : this.broken('a sign-in start', a.error.message);
  }

  /** ADR-0057: the browser's return, handed to the engine as it came (only its four fields). */
  async oauthCallback(c: OAuthCallback): Promise<Result<OAuthFinished>> {
    const r = await this.call('/v1/oauth/callback', { method: 'POST', body: JSON.stringify(c) });
    if (!r.ok) return r;
    const a = readAnswer(OAuthFinished, r.value);
    return a.ok ? a : this.broken('a sign-in', a.error.message);
  }

  /** ADR-0057: forget the sign-in kept for a server's address. */
  async oauthForget(url: string): Promise<Result<OAuthForgotten>> {
    const r = await this.call('/v1/oauth/forget', { method: 'POST', body: JSON.stringify({ url }) });
    if (!r.ok) return r;
    const a = readAnswer(OAuthForgotten, r.value);
    return a.ok ? a : this.broken('a sign-in forget', a.error.message);
  }

  private setupAnswer(r: Result<unknown>): Result<SetupView> {
    if (!r.ok) return r;
    const a = readAnswer(SetupView, r.value);
    return a.ok ? a : this.broken('its setup', a.error.message);
  }

  /** The summaries of the runs named that the engine has a log of. */
  async lookup(runs: readonly string[]): Promise<Result<RunSummary[]>> {
    if (runs.length === 0) return ok([]);
    const r = await this.call('/v1/runs/lookup', { method: 'POST', body: JSON.stringify({ runs }) });
    if (!r.ok) return r;
    const a = readAnswer(RunLookupAnswer, r.value);
    return a.ok ? ok(a.value.runs) : this.broken('a lookup', a.error.message);
  }

  /** One run and the store it is in (engine-api 1.17), or the engine's refusal as it gave it (its reason kept). */
  async find(run: string): Promise<Result<RunFound>> {
    const r = await this.call(`/v1/runs/${encodeURIComponent(run)}`, { method: 'GET' });
    if (!r.ok) return r;
    const a = readAnswer(RunFound, r.value);
    return a.ok ? a : this.broken('a run', a.error.message);
  }

  async events(run: string, after: number, limit: number): Promise<Result<EventPage>> {
    const r = await this.call(`/v1/runs/${encodeURIComponent(run)}/events?after=${String(after)}&limit=${String(limit)}`, { method: 'GET' });
    if (!r.ok) return r;
    const a = readAnswer(EventPage, r.value);
    return a.ok ? a : this.broken('an event page', a.error.message);
  }

  /** A file or folder of the run's own files (ES25). */
  async files(run: string, q: RunFilesQuery): Promise<Result<RunFilesAnswer>> {
    const query = new URLSearchParams({ path: q.path, ...(q.after !== undefined ? { after: q.after } : {}) });
    const r = await this.call(`/v1/runs/${encodeURIComponent(run)}/files?${query.toString()}`, { method: 'GET' });
    if (!r.ok) return r;
    const a = readAnswer(RunFilesAnswer, r.value);
    return a.ok ? a : this.broken('a run file', a.error.message);
  }

  /** One part of an imported run (ES27, `import/0`). */
  async importPart(body: EngineImport): Promise<Result<ImportAnswer>> {
    const r = await this.call('/v1/runs/import', { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) return r;
    const a = readAnswer(ImportAnswer, r.value);
    return a.ok ? a : this.broken('an imported part', a.error.message);
  }

  /** Delete an ended run (ES26): its folder, its branches when `branches`, then its log. */
  async remove(run: string, branches: boolean): Promise<Result<RunDeleted>> {
    const r = await this.call(`/v1/runs/${encodeURIComponent(run)}?branches=${String(branches)}`, { method: 'DELETE' });
    if (!r.ok) return r;
    const a = readAnswer(RunDeleted, r.value);
    return a.ok ? a : this.broken('a deleted run', a.error.message);
  }

  /** The run's event stream from seq `after`: the open response, whose body the caller passes on. */
  async stream(run: string, after: number, signal: AbortSignal): Promise<Result<Response>> {
    const r = await this.fetch(`/v1/runs/${encodeURIComponent(run)}/stream`, { method: 'GET', headers: { 'last-event-id': String(after) }, signal });
    if (!r.ok) return r;
    return r.value.ok ? r : this.refusal(r.value);
  }

  /** `/readyz` of the engine, as one of the Gateway's readiness checks. */
  /**
   * The engine's readiness as one of the Gateway's checks. It also compares the contracts the engine
   * names on /readyz with the ones the Gateway speaks (ADR-0055), on every check, so an engine
   * updated to another major is named in plain words, with what to restart. `build`: the Gateway's
   * own image commit, which the engine's must equal.
   */
  async ready(build?: Build): Promise<Probe> {
    return probeService('engine', this.url, [ENGINE_API_CONTRACT, ENGINE_CONTRACT], build);
  }

  private async call(path: string, init: Req): Promise<Result<unknown>> {
    const r = await this.fetch(path, { ...init, headers: { 'content-type': 'application/json' } });
    if (!r.ok) return r;
    if (!r.value.ok) return this.refusal(r.value);
    try {
      const json: unknown = await r.value.json();
      return ok(json);
    } catch {
      return this.broken(path, 'its answer is not JSON');
    }
  }

  private async fetch(path: string, init: Req): Promise<Result<Response>> {
    try {
      const res = await fetch(`${this.url}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${this.token}`, [CONTRACT_HEADER]: ENGINE_API_CONTRACT } });
      this.speaks = res.headers.get(CONTRACT_HEADER);
      return ok(res);
    } catch (e) {
      return fail('unavailable', `The engine at ${this.url} does not answer: ${message(e)}. Try again.`);
    }
  }

  /** The engine's own refusal, proven; anything else it answers with is its fault, named. */
  private async refusal(res: Response): Promise<Result<never>> {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return this.broken(`HTTP ${String(res.status)}`, 'its answer is not JSON');
    }
    const e = readAnswer(ServiceErrorSchema, body);
    if (!e.ok) return this.broken(`HTTP ${String(res.status)}`, e.error.message);
    // the engine refuses the Gateway's token only when the two were given different ones: the Gateway's fault, not the person's
    if (refusedFor(e.value, REASONS.token)) return fail('unavailable', 'The engine refused the Gateway\'s service token. The two must read the same token file; restart both after changing it.');
    return { ok: false, error: asServiceError(e.value) };
  }

  /** An answer the Gateway cannot read: another version of the engine, said in plain words (ADR-0055), or the engine's fault. */
  private broken(what: string, why: string): Result<never> {
    return unreadable('gateway', ENGINE_API_CONTRACT, 'engine', this.speaks, fail('unavailable', `The engine at ${this.url} answered ${what} with something ${ENGINE_API_CONTRACT} does not allow: ${why}.`));
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
