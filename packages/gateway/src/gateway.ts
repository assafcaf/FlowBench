/**
 * What the Gateway decides (docs/engine-service-spec.md §6): who a request is (GW2), that it acts
 * as that person and no one else (GW3), that a person reaches only their own runs (GW4), how a run
 * starts from a published version (GW5), that idempotency keys are the person's own (GW6), and
 * that a Registry request is the person's (GW9). Everything about a run itself is the engine's:
 * the Gateway passes its answers on.
 */
import {
  RUN_TALK_PROFILE,
  RunId,
  check,
  type Conversation,
  ENGINE_API_LIMITS,
  GATEWAY_LIMITS,
  fail,
  isLibraryCommand,
  isRegistryCommand,
  ok,
  type CommandAnswer,
  type EngineAgent,
  type MachineReadiness,
  type ReadinessAsk,
  type SecretWrite,
  type CapacityWrite,
  type SetupHarness,
  type SetupView,
  type OAuthCallback,
  type OAuthFinished,
  type OAuthForgotten,
  type OAuthStart,
  type OAuthStarted,
  type EventPage,
  type Me,
  type MyRun,
  type MyRunPage,
  type RegistryCall,
  type RunFilesAnswer,
  type RunFilesQuery,
  type Result,
  type RunCommand,
  type RunSummary,
  type RunDeleted,
  type ImportAnswer,
  type ImportPart,
  type SessionAnswer,
  type StartRequest,
  type StartAnswer,
  type Trial,
  REASONS,
  refuse,
  type InstallAnswer,
  type InstallRequest,
  type PreflightAnswer,
  type PreflightRequest,
  type StartDress,
  NoRunDetails,
  refusedFor,
  type StartCheckAnswer,
} from '@flowbench/contracts';
import { createHash } from 'node:crypto';
import { fingerprint } from '@flowbench/service-node';
import { planRunDress, type CompilerPort, type PlannedDress } from './dress.js';
import type { EngineClient } from './engine.js';
import type { Plans, RunnableVersion } from './plans.js';
import { askLibrary, type LibraryPort } from './library.js';
import { askRegistry, type RegistryPort } from './registry.js';
import type { GatewayStore, RunRecord } from './store.js';

export interface GatewayOptions {
  store: GatewayStore;
  engine: EngineClient;
  plans: Plans;
  registry: RegistryPort;
  /**
   * ADR-0056: the Compiler, which plans the harness a run lays down on its branch. Without one, a run
   * starts from its base as it is (the base must hold the harness already).
   */
  compiler?: CompilerPort;
  /** The Library (docs/library-spec.md §6); without one, `/v1/library` answers that there is none. */
  library?: LibraryPort;
  /** ms since the epoch. */
  now: () => number;
  /** A new secret: 256 random bits, URL-safe (a session id). */
  secret: () => string;
  /** A new run id. */
  runId: () => string;
  /** A new request id. */
  requestId: () => string;
  sessionMs: number;
}

/** P20: a grant lasts an hour, longer than any one Assistant turn; it is never renewed. */
export const GRANT_MS = 60 * 60 * 1000;

/** GW13: the only requests a grant may make: the Registry's draft of a project, read and saved, and its proposals opened, read and saved (ADR-0067). */
export const GRANT_CALLS: ReadonlySet<string> = new Set(['draft.get', 'draft.save', 'proposal.open', 'proposal.get', 'proposal.save']);

/**
 * ADR-0066: a call as a grant may make it. A save made with a grant must keep the project's
 * protected parts (`keep: "protected"`), whatever the body asked; a person's own save never is. Every
 * command in `GRANT_CALLS` must be narrowed here (tested), so a later grant call cannot reach past
 * the list unnoticed.
 */
export function asGrantCall<C extends { type: string; body: unknown }>(call: C): C {
  const narrowed = GRANT_NARROWS[call.type];
  if (narrowed === undefined || call.body === null || typeof call.body !== 'object' || Array.isArray(call.body)) return call;
  return { ...call, body: { ...call.body, ...narrowed } };
}

/**
 * What the Gateway sets on each command a grant may send (ADR-0066, ADR-0067): a save keeps the
 * protected parts, and a proposal opened or saved is marked as an agent's, so it counts against the
 * agents' bound and reaches only agents' proposals.
 */
export const GRANT_NARROWS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'draft.save': { keep: 'protected' },
  'proposal.open': { via: 'grant' },
  'proposal.save': { keep: 'protected', via: 'grant' },
};

/** Who a grant acts for (GW13), and the one run it may control when it is a run talk's (GW21). */
export interface Granted {
  person: string;
  run?: string;
}

/** Who acts: the signed-in person, and the client they act through. */
export interface Acting {
  person: string;
  client: string;
}

const iso = (ms: number): string => new Date(ms).toISOString();

export class Gateway {
  constructor(private readonly d: GatewayOptions) {}

  /* ─────────── identity (GW2) ─────────── */

  signIn(token: string): Result<SessionAnswer> {
    const person = this.d.store.tokenOwner(token);
    if (person === undefined) return refuse(REASONS.token, 'refused', 'This access token was not issued by this Gateway, or it was revoked. Ask whoever runs the Gateway for a new one.');
    const session = this.d.secret();
    const expiresAt = this.d.now() + this.d.sessionMs;
    this.d.store.openSession(session, person, expiresAt);
    return ok({ session, person, expiresAt: iso(expiresAt) });
  }

  /** The person a session is, while it lasts. */
  who(session: string): Result<Me> {
    const s = session === '' ? undefined : this.d.store.session(session, this.d.now());
    if (s === undefined) return refuse(REASONS.session, 'refused', 'Sign in: this request has no session, or its session has ended.');
    return ok({ person: s.person, expiresAt: iso(s.expiresAt) });
  }

  signOut(session: string): void {
    this.d.store.closeSession(session);
  }

  /* ─────────── grants (GW13) ─────────── */

  /**
   * A grant for one Assistant turn, as `person`: a new 256-bit secret, kept only as its digest,
   * that lasts `GRANT_MS`. It reaches only the Registry's draft of a project (`GRANT_CALLS`).
   */
  mintGrant(person: string, conversation?: string): string {
    // GW21: a turn of a run's talk, which the person opened as one (recorded here, never asked of the Assistant), acts on that run's controls only
    const run = conversation !== undefined ? this.d.store.talkRun(conversation, person) : undefined;
    const grant = this.d.secret();
    this.d.store.issueGrant(grant, person, this.d.now() + GRANT_MS, run);
    return grant;
  }

  /** Who a grant acts for, while it lasts, and the run it is for when it is a run talk's (GW21). */
  grantee(grant: string): Result<Granted> {
    const p = grant === '' ? undefined : this.d.store.grantee(grant, this.d.now());
    return p === undefined ? refuse(REASONS.session, 'refused', 'Sign in: this request has no session, or its session has ended.') : ok(p);
  }

  /**
   * GW21: the person's session opened a conversation. When it is a run's talk (`RUN_TALK_PROFILE`,
   * its ref `<run>` or `<run>:<card>`) about a run of theirs, the Gateway keeps that, so the talk's
   * turns get a grant for that run's controls. A talk about a run that is not theirs is kept as no
   * run talk: its grants reach the draft only, as every other conversation's.
   */
  openedConversation(person: string, c: Conversation): void {
    if (c.profile !== RUN_TALK_PROFILE || c.ref === undefined) return;
    const id = c.ref.split(':')[0] ?? '';
    const run = check(RunId, id);
    if (!run.ok || !this.own(person, run.value).ok) return;
    this.d.store.recordTalk(c.id, person, run.value, this.d.now());
  }

  /** Forget sessions and grants that have ended (a timer calls it). */
  sweep(): number {
    return this.d.store.forgetSessions(this.d.now()) + this.d.store.forgetGrants(this.d.now());
  }

  /** GW15: what the engine's agent needs of a workflow (ES28), for any signed-in person. */
  engineAgent(): Promise<Result<EngineAgent>> {
    return this.d.engine.agent();
  }

  /** GW18 (ADR-0046): the machine's readiness, for any signed-in person. */
  engineReadiness(ask: ReadinessAsk): Promise<Result<MachineReadiness>> {
    return this.d.engine.readiness(ask);
  }

  /** GW18: what the machine is set up with; secret values never travel back. */
  engineSetup(): Promise<Result<SetupView>> {
    return this.d.engine.setup();
  }

  /** GW18: one harness's agent or one secret written or removed, as the person. */
  engineSetupWrite(kind: 'harnesses' | 'secrets', name: string, body: SetupHarness | SecretWrite | undefined): Promise<Result<SetupView>> {
    return this.d.engine.setupWrite(kind, name, body);
  }

  /** ADR-0061: the steps at once on the machine, as the person sets it (null: the derived number). */
  engineCapacity(w: CapacityWrite): Promise<Result<SetupView>> {
    return this.d.engine.setCapacity(w);
  }

  /** ADR-0057: a person starts a tool server's sign-in; the engine answers the address they open. */
  engineSignInStart(s: OAuthStart): Promise<Result<OAuthStarted>> {
    return this.d.engine.oauthStart(s);
  }

  /** ADR-0057: the browser's return from a sign-in, which carries no session: the engine refuses a `state` it did not make. */
  engineSignInFinish(c: OAuthCallback): Promise<Result<OAuthFinished>> {
    return this.d.engine.oauthCallback(c);
  }

  /** ADR-0057: a person forgets a server's sign-in. */
  engineSignInForget(url: string): Promise<Result<OAuthForgotten>> {
    return this.d.engine.oauthForget(url);
  }

  /* ─────────── runs (GW4, GW5, GW6) ─────────── */

  /** The person's runs, newest first, each with where the engine has it. */
  async runs(person: string, before: string | undefined, limit: number): Promise<Result<MyRunPage>> {
    const rows = this.d.store.runsOf(person, before, limit + 1);
    const page = rows.slice(0, limit);
    const found = await this.d.engine.lookup(page.map((r) => r.run));
    if (!found.ok) return found;
    const byId = new Map(found.value.map((s) => [s.runId, s]));
    const settled = await this.settle(page, byId);
    const runs: MyRun[] = page.filter((r) => !settled.refused.has(r.run)).map((r) => myRun(r, byId.get(r.run) ?? null, settled.elsewhere.has(r.run)));
    const last = page.at(-1);
    return ok(rows.length > limit && last !== undefined ? { runs, next: last.run } : { runs });
  }

  /**
   * The person's runs kept in another engine store (QA P6-4, Settings › Runs): every record of
   * theirs is checked against the engine first, so the count is of them all, never of a page.
   */
  async runsElsewhere(person: string, before: string | undefined, limit: number): Promise<Result<MyRunPage>> {
    let rows = this.d.store.runsOf(person, undefined, GATEWAY_LIMITS.page);
    while (rows.length > 0) {
      const found = await this.d.engine.lookup(rows.map((r) => r.run));
      if (!found.ok) return found;
      await this.settle(rows, new Map(found.value.map((s) => [s.runId, s])));
      const last = rows.at(-1);
      rows = rows.length < GATEWAY_LIMITS.page || last === undefined ? [] : this.d.store.runsOf(person, last.run, GATEWAY_LIMITS.page);
    }
    const kept = this.d.store.elsewhereOf(person, before, limit + 1);
    const page = kept.runs.slice(0, limit);
    const last = page.at(-1);
    const runs = page.map((r) => myRun(r, null, true));
    return ok(kept.runs.length > limit && last !== undefined ? { runs, next: last.run, count: kept.count } : { runs, count: kept.count });
  }

  /** One of the person's runs. */
  async run(person: string, runId: string): Promise<Result<MyRun>> {
    const r = this.own(person, runId);
    if (!r.ok) return r;
    const found = await this.d.engine.lookup([runId]);
    if (!found.ok) return found;
    const settled = await this.settle([r.value], new Map(found.value.map((s) => [s.runId, s])));
    if (settled.refused.has(runId)) return fail('not_found', `You have no run ${runId}.`);
    return ok(myRun(r.value, found.value[0] ?? null, settled.elsewhere.has(runId)));
  }

  /**
   * QA P6-4: each record is checked against the engine. One the engine has is proven (and no longer
   * elsewhere). Of one it lacks, the engine is asked once more, by its id: a definite "no such run"
   * (its reason, never the HTTP status) from a store made after the record, or from a store other
   * than the one the record was written to, means the run is kept in another store, and the record
   * says so; from the record's own store, an unproven record from before schema 4 is a refused start,
   * marked refused, and no list shows it. Any other answer (a timeout, a fault, another setup) leaves
   * the record as it is, asked again on a later read.
   */
  private async settle(records: readonly RunRecord[], found: ReadonlyMap<string, RunSummary>): Promise<{ refused: Set<string>; elsewhere: Set<string> }> {
    const refused = new Set<string>();
    const elsewhere = new Set<string>();
    for (const r of records) {
      if (found.has(r.run)) {
        if (r.unproven === true || r.elsewhere !== undefined) this.d.store.proved(r.run, undefined);
        continue;
      }
      const where = await this.whereIs(r);
      if (where === 'elsewhere') elsewhere.add(r.run);
      else if (where === 'none' && r.unproven === true && this.d.store.refuseUnproven(r.run, this.d.now())) refused.add(r.run);
    }
    return { refused, elsewhere };
  }

  /**
   * Where the engine has the run `r` names: `here` (proven), `elsewhere` (its definite "no such run"
   * from a store made after `r` or other than `r`'s own), `none` (the same from a store `r` was made
   * in) or `unknown` (any other answer). The record keeps the first two; `unknown` changes nothing.
   */
  private async whereIs(r: RunRecord): Promise<'here' | 'elsewhere' | 'none' | 'unknown'> {
    const a = await this.d.engine.find(r.run);
    if (a.ok) {
      this.d.store.proved(r.run, a.value.store.id);
      return 'here';
    }
    if (!refusedFor(a.error, REASONS.noRun)) return 'unknown';
    const d = NoRunDetails.safeParse(a.error.details);
    if (!d.success) return 'unknown';
    const store = d.data.store;
    const own = Date.parse(store.createdAt) <= r.createdAt && (r.store === undefined || r.store === store.id);
    // the record follows the store the engine answers from now: elsewhere from this one, or not
    this.d.store.elsewhere(r.run, own ? null : store.id);
    return own ? 'none' : 'elsewhere';
  }

  /**
   * Start a run of a published version (GW5). The same key and request answer the same run;
   * the same key for another request is a conflict (GW6).
   */
  async start(by: Acting, key: string, req: StartRequest): Promise<Result<StartAnswer>> {
    // a proven start request nests a few levels at most, well inside the fingerprint's bound
    const fp = fingerprint(req);
    // a run it builds on must be the person's own, like any run they act on
    for (const other of [req.restartOf, req.continues?.run]) {
      if (other === undefined) continue;
      const mine = this.own(by.person, other);
      if (!mine.ok) return mine;
    }
    const plan = await this.d.plans.plan(req.project, req.version);
    if (!plan.ok) return plan;
    // only a workflow the plan can start on its own: a nested one runs inside its parent, never alone
    const workflow = req.workflow ?? plan.value.root;
    if (plan.value.plan.workflows[workflow]?.isRoot !== true) {
      const startable = Object.values(plan.value.plan.workflows).filter((w) => w.isRoot).map((w) => w.id).join(', ');
      return fail('invalid', `${req.project} v${String(req.version)} cannot start "${workflow}" on its own. Start one of: ${startable}.`);
    }
    if (req.trials !== undefined) return this.startTrials(by, key, fp, workflow, plan.value, req, req.trials);
    const scoped = scope(by.person, key);
    const rec = this.d.store.claim(scoped, { run: this.d.runId(), person: by.person, fingerprint: fp, project: req.project, version: req.version, createdAt: this.d.now() });
    if (rec.fingerprint !== fp) return reused(key);
    // a key whose run was deleted never starts it again (ES26)
    if (rec.deletedAt !== undefined) return fail('conflict', `The idempotency key "${key}" started run ${rec.run}, which you deleted. Use a new key to start a new run.`);
    const answer = await this.launch(by, scoped, rec.run, workflow, plan.value, req);
    // a start that made no run leaves no record: a refusal answers the start, it is not a run (QA P6-4)
    if (!answer.ok) {
      if ((await this.whereIs(rec)) === 'none') this.d.store.refuse(scoped, rec.run, this.d.now());
      return answer;
    }
    // the engine took it (the same key again, too): the run shows, with the store it is written to
    this.d.store.started(scoped, rec.run, answer.value.store);
    return ok({ runId: answer.value.runId, seq: answer.value.seq });
  }

  /**
   * ADR-0069: N runs of one version from one request, proven once: the dress is planned once from
   * the shared base, and the engine admits the plan on the repository before any run starts. Each
   * run's key is the request's with ` t<i>` (a space no client key holds, so none collides), so the
   * same key and request answer the same set; the set's id comes from the first run's. A set some of
   * whose runs exist and some not was given up (or is starting now): it is never answered as whole.
   * A start the engine refuses after others of the set began abandons those, so none is left running.
   */
  private async startTrials(by: Acting, key: string, fp: string, workflow: string, p: RunnableVersion, req: StartRequest, n: number): Promise<Result<StartAnswer>> {
    const claimOf = (i: number) => {
      const scoped = scope(by.person, `${key} t${String(i)}`);
      return { scoped, rec: this.d.store.claim(scoped, { run: this.d.runId(), person: by.person, fingerprint: fp, project: req.project, version: req.version, createdAt: this.d.now() }) };
    };
    const first = claimOf(1);
    const claims = [first, ...Array.from({ length: n - 1 }, (_, i) => claimOf(i + 2))];
    const refuseAll = async (answer: Result<never>): Promise<Result<never>> => {
      for (const c of claims) if (c.rec.fingerprint === fp && (await this.whereIs(c.rec)) === 'none') this.d.store.refuse(c.scoped, c.rec.run, this.d.now());
      return answer;
    };
    if (claims.some((c) => c.rec.fingerprint !== fp)) return refuseAll(reused(key));
    if (claims.some((c) => c.rec.deletedAt !== undefined)) return fail('conflict', `The idempotency key "${key}" started a set of trials, and you deleted one of its runs. Use a new key to start a new set.`);
    const had = (await Promise.all(claims.map((c) => this.whereIs(c.rec)))).filter((w) => w === 'here' || w === 'elsewhere').length;
    if (had > 0 && had < n) return fail('conflict', `The idempotency key "${key}" started ${String(had)} of a set of ${String(n)} trials, and the set was given up. Use a new key to start a new set.`);
    const set = `set-${first.rec.run.replace(/^run-/, '')}`;
    const dress = await this.dressFor(p, req);
    if (!dress.ok) return refuseAll(dress);
    const admitted = await this.d.engine.check({ repo: req.place.repo, project: req.project, plan: p.plan, bindings: req.bindings, ...(dress.value.hooked !== undefined ? { hooked: dress.value.hooked } : {}), ...(req.continues !== undefined ? { continues: req.continues } : {}) });
    if (!admitted.ok) return refuseAll(admitted);
    if (admitted.value.problems.length) return refuseAll(fail('refused', `None of the ${String(n)} trials started: ${admitted.value.problems.join(' ')}`));
    const started: Array<{ scoped: string; run: string; seq: number }> = [];
    for (const [i, c] of claims.entries()) {
      const answer = await this.launch(by, c.scoped, c.rec.run, workflow, p, req, dress.value, { set, index: i + 1, of: n });
      if (!answer.ok) {
        const left: string[] = [];
        for (const s of started) {
          const gone = await this.d.engine.command({ id: this.d.requestId(), type: 'abandon', v: 1, at: iso(this.d.now()), by, idempotencyKey: `${s.scoped} abandon`, runId: s.run, body: { why: `Trial ${String(i + 1)} of its set could not start, so the set was given up: ${answer.error.message}` } });
          if (!gone.ok) left.push(s.run);
        }
        const still = left.length ? ` These runs of the set could not be given up and may still run: ${left.join(', ')}.` : '';
        return refuseAll(fail(answer.error.code, `Trial ${String(i + 1)} of ${String(n)} could not start, so the set was given up: ${answer.error.message}${still}`));
      }
      this.d.store.started(c.scoped, c.rec.run, answer.value.store);
      started.push({ scoped: c.scoped, run: answer.value.runId, seq: answer.value.seq });
    }
    return ok({ runId: first.rec.run, seq: Math.min(...started.map((s) => s.seq)), trials: { set, runs: started.map((s) => s.run) } });
  }

  /** ADR-0048: the harness laid over a start's checkout, planned from its base (none without a Compiler). */
  private async dressFor(p: RunnableVersion, req: StartRequest): Promise<Result<Laid>> {
    if (this.d.compiler === undefined) return ok({});
    const planned = await this.dressOf(req.project, req.version, p.harness, { repo: req.place.repo, at: req.place.base, ...(req.dress !== undefined ? { dress: req.dress } : {}) });
    if (!planned.ok) return planned;
    const stop = whyNot(planned.value);
    if (stop !== undefined) return fail('refused', stop, { conflicts: planned.value.conflicts.map((c) => c.path) });
    return ok({ ...(planned.value.dress !== undefined ? { dress: planned.value.dress } : {}), ...(planned.value.hooked !== undefined ? { hooked: planned.value.hooked } : {}) });
  }

  /** Plan the dress of a claimed start and send it to the engine. */
  private async launch(by: Acting, scoped: string, runId: string, workflow: string, p: RunnableVersion, req: StartRequest, laid?: Laid, trial?: Trial): Promise<Result<CommandAnswer>> {
    // ADR-0048: the harness is laid over the run's checkout, planned from its base, never written into the person's repository
    let planned = laid;
    if (planned === undefined) {
      const made = await this.dressFor(p, req);
      if (!made.ok) return made;
      planned = made.value;
    }
    const dress = planned.dress;
    return this.d.engine.command({
      id: this.d.requestId(),
      type: 'start',
      v: 1,
      at: iso(this.d.now()),
      by,
      idempotencyKey: scoped,
      runId,
      body: {
        plan: p.plan,
        project: p.project,
        version: p.version,
        versionHash: p.hash,
        harness: p.harness,
        workflow,
        // ADR-0069: each trial on its own branch, named after the one asked for
        place: trial !== undefined ? { ...req.place, branch: `${req.place.branch}-t${String(trial.index)}` } : req.place,
        bindings: req.bindings,
        inputs: req.inputs,
        params: req.params,
        secrets: req.secrets,
        ...(req.restartOf !== undefined ? { restartOf: req.restartOf } : {}),
        ...(req.continues !== undefined ? { continues: req.continues } : {}),
        ...(dress !== undefined ? { dress } : {}),
        // ADR-0048 amendment 5: the grant by its secret's name; the engine reads the origin itself
        ...(req.push !== undefined ? { push: { secret: req.push.secret } } : {}),
        ...(trial !== undefined ? { trial } : {}),
      },
    });
  }

  /**
   * ADR-0048 item 3: everything a start checks, writing nothing: the published version, the
   * engine's admission of its plan on the repository with these bindings, and the dress of the base.
   */
  async preflight(req: PreflightRequest): Promise<Result<PreflightAnswer>> {
    const plan = await this.d.plans.plan(req.project, req.version);
    if (!plan.ok) return plan;
    const workflow = req.workflow ?? plan.value.root;
    if (plan.value.plan.workflows[workflow]?.isRoot !== true) return fail('invalid', `${req.project} v${String(req.version)} cannot start "${workflow}" on its own.`);
    const check = (hooked?: string[]) => this.d.engine.check({ repo: req.repo, project: req.project, plan: plan.value.plan, bindings: req.bindings, ...(hooked !== undefined ? { hooked } : {}), ...(req.continues !== undefined ? { continues: req.continues } : {}) });
    // ADR-0047 amendment 1: what the person consents to by starting, as the engine reads it; P17-1: the picks and setting values kept for this project and repository
    const consent = (a: StartCheckAnswer) => ({ ...(a.credentials !== undefined ? { credentials: a.credentials } : {}), ...(a.repository !== undefined ? { repository: a.repository } : {}), ...(a.push !== undefined ? { push: a.push } : {}), ...(a.picks !== undefined ? { picks: a.picks } : {}), ...(a.values !== undefined ? { values: a.values } : {}) });
    if (this.d.compiler === undefined) {
      const checked = await check();
      return checked.ok ? ok({ ok: checked.value.problems.length === 0, problems: checked.value.problems, ...consent(checked.value) }) : checked;
    }
    // the dress first: it names whose hooks the harness declares, which the engine's admission checks (ADR-0058)
    const planned = await this.dressOf(req.project, req.version, plan.value.harness, { repo: req.repo, at: req.at, ...(req.dress !== undefined ? { dress: req.dress } : {}) });
    if (!planned.ok && planned.error.code === 'unavailable') return planned;
    const checked = await check(planned.ok ? planned.value.hooked : undefined);
    if (!checked.ok) return checked;
    const { problems } = checked.value;
    if (!planned.ok) {
      // a branch the engine does not have, a version with no build: one more reason, in the same list
      return ok({ ok: false, problems: [...problems, planned.error.message], ...consent(checked.value) });
    }
    const d = planned.value;
    const stop = whyNot(d);
    return ok({
      ok: problems.length === 0 && stop === undefined,
      commit: d.commit,
      problems,
      ...consent(checked.value),
      dress: { harness: d.harness, ...(d.replaced !== undefined ? { replaced: d.replaced } : {}), files: d.files, conflicts: d.conflicts, blockers: d.blockers },
    });
  }

  /**
   * Part 2b, Install harness: the installable harness of a published version as one commit of the
   * person's on its own branch, keyed by ids (bug n), made in the engine's clone and mirrored. The
   * branch starts at `at`; once it exists, the install plans from its head, so the same version again
   * makes no commit and a newer one is a forward commit.
   */
  async install(req: InstallRequest): Promise<Result<InstallAnswer>> {
    const compiler = this.d.compiler;
    if (compiler === undefined) return fail('unavailable', 'This Gateway has no Compiler, so it cannot make an installable harness.');
    const plan = await this.d.plans.plan(req.project, req.version);
    if (!plan.ok) return plan;
    const doc = await this.d.plans.doc(req.project, req.version);
    if (!doc.ok) return doc;
    const build = await this.d.plans.build(req.project, req.version);
    if (!build.ok) return build;
    const workflow = plan.value.root;
    const branch = installBranch(req.project, workflow, req.version);
    const there = await this.d.engine.read({ repo: req.repo, at: branch, paths: [] });
    if (!there.ok && there.error.code !== 'not_found') return there;
    const at = there.ok ? there.value.commit : req.at;
    const planned = await planRunDress(
      { engine: this.d.engine, compiler, requestId: this.d.requestId, now: this.d.now },
      { repo: req.repo, at, doc: doc.value, harness: plan.value.harness, build: build.value, install: { project: req.project, workflow, version: req.version }, ...(req.wayOfWorking === undefined ? {} : { wayOfWorking: req.wayOfWorking }) },
    );
    if (!planned.ok) return planned;
    const p = planned.value;
    const out = { branch, harness: p.harness, files: p.files, conflicts: p.conflicts, blockers: p.blockers };
    if (p.dress === undefined) return ok({ ok: false, ...out });
    const made = await this.d.engine.install({
      repo: req.repo,
      branch,
      at: p.commit,
      dress: p.dress,
      message: `Install the ${p.harness.name} harness, v${String(req.version)}`,
      ...(req.author !== undefined ? { author: req.author } : {}),
    });
    if (!made.ok) return made;
    return ok({ ok: true, ...out, commit: made.value.commit, made: made.value.made });
  }

  /** The dress of a version's harness on `at` of a repository (ADR-0056). */
  private async dressOf(project: string, version: number, harness: string, q: { repo: string; at: string; dress?: StartRequest['dress'] }): Promise<Result<PlannedDress>> {
    const compiler = this.d.compiler;
    if (compiler === undefined) return fail('unavailable', 'This Gateway has no Compiler, so it cannot lay a harness down.');
    const doc = await this.d.plans.doc(project, version);
    if (!doc.ok) return doc;
    const build = await this.d.plans.build(project, version);
    if (!build.ok) return build;
    return planRunDress(
      { engine: this.d.engine, compiler, requestId: this.d.requestId, now: this.d.now },
      { repo: q.repo, at: q.at, doc: doc.value, harness, build: build.value, ...(q.dress?.set !== undefined ? { set: q.dress.set } : {}), ...(q.dress?.replace !== undefined ? { replace: q.dress.replace } : {}) },
    );
  }

  /**
   * A command to one of the person's runs, as them (GW3). `through`: the run talk's grant sent it
   * (GW21): a control, recorded as the person through the orchestrator. Only the Gateway says so:
   * a person's own control naming `via` is refused.
   */
  async command(by: Acting, key: string, runId: string, c: RunCommand, through?: 'orchestrator'): Promise<Result<CommandAnswer>> {
    const r = this.own(by.person, runId);
    if (!r.ok) return r;
    let body = c.body;
    if (c.type === 'control') {
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('invalid', 'A control command body is an object.');
      if ('via' in body && through === undefined) return fail('invalid', 'A control names "via" only when the run\'s orchestrator sends it; send the control without it.');
      if (through !== undefined) body = { ...body, via: through };
    } else if (through !== undefined) return fail('refused', 'The run talk\'s grant sends only run controls.');
    return this.d.engine.command({ id: this.d.requestId(), type: c.type, v: 1, at: iso(this.d.now()), by, idempotencyKey: scope(by.person, key), runId, body });
  }

  async events(person: string, runId: string, after: number, limit: number): Promise<Result<EventPage>> {
    const r = this.own(person, runId);
    if (!r.ok) return r;
    return this.d.engine.events(runId, after, Math.min(limit, ENGINE_API_LIMITS.page));
  }

  /** A file or folder of the run's own files, for its owner (GW10). */
  async files(person: string, runId: string, q: RunFilesQuery): Promise<Result<RunFilesAnswer>> {
    const r = this.own(person, runId);
    if (!r.ok) return r;
    return this.d.engine.files(runId, q);
  }

  /**
   * One part of an imported run (GW12, `import/0`), as the person: the first part (`from` 1, its
   * RunImported) makes the run theirs, under the id it names; every later part must be a run of
   * theirs. The engine proves and keeps the parts (ES27). A run the engine refused whole, or one
   * whose first part it refused, leaves no record here, so it can be sent again.
   */
  async importPart(by: Acting, part: ImportPart): Promise<Result<ImportAnswer>> {
    const run = part.runId;
    const first = part.events[0];
    if (part.from === 1) {
      if (first?.type !== 'RunImported' || first.runId !== run) return fail('invalid', `The part from 1 starts with the RunImported of run ${run}.`);
      const fp = createHash('sha256').update(JSON.stringify(first)).digest('hex');
      const fresh: RunRecord = { run, person: by.person, fingerprint: fp, ...(first.project !== undefined ? { project: first.project } : {}), ...(first.version !== undefined ? { version: first.version } : {}), createdAt: this.d.now() };
      const rec = this.d.store.claimRun(scope(by.person, `import:${run}`), fresh);
      if (rec === undefined) return fail('conflict', `There is already a run ${run}. Import it under another id.`);
      // an imported run its owner deleted may be imported again: it is a record, its id is its own
      if (rec.deletedAt !== undefined) this.d.store.revive(run);
    } else {
      const mine = this.own(by.person, run);
      if (!mine.ok) return fail('not_found', `You have no imported run ${run}. Send its part from 1 first.`);
    }
    const done = await this.d.engine.importPart({ by, part });
    if (!done.ok && done.error.code !== 'unavailable') {
      // a run the engine keeps nothing of is not the person's either
      const held = await this.d.engine.events(run, 0, 1);
      if (held.ok && held.value.events.length === 0) this.d.store.unclaim(scope(by.person, `import:${run}`), run);
    }
    return done;
  }

  /**
   * Delete one of the person's runs once it has ended (GW11, ES26): the engine removes its folder,
   * its branches when `branches`, then its log; the Gateway then keeps only that it was deleted.
   * A run the engine has no log of (a start that never landed) is deleted here alone. Asked again,
   * it is a run the person no longer has.
   */
  async remove(person: string, runId: string, branches: boolean): Promise<Result<RunDeleted>> {
    const r = this.own(person, runId);
    if (!r.ok) return r;
    const gone = await this.d.engine.remove(runId, branches);
    if (!gone.ok) return gone;
    this.d.store.markDeleted(runId, this.d.now());
    return gone;
  }

  /** The run's event stream from `after` (GW7), for its owner. */
  async stream(person: string, runId: string, after: number, signal: AbortSignal): Promise<Result<Response>> {
    const r = this.own(person, runId);
    if (!r.ok) return r;
    return this.d.engine.stream(runId, after, signal);
  }

  /* ─────────── the Registry (GW9) ─────────── */

  /**
   * A Registry request as the person: the Gateway fills who acts and the envelope's id and time.
   * A command must carry a key, kept as the person's own (GW6); a query needs none, and one sent is
   * left out. The answer is proven by the Registry's contract before it is passed on.
   */
  async registry(by: Acting, key: string | undefined, call: RegistryCall): Promise<Result<unknown>> {
    const command = isRegistryCommand(call.type);
    if (command && key === undefined) return fail('invalid', `"${call.type}" changes the Registry: send an idempotency-key header, a new one for each new request and the same one when you retry.`);
    return askRegistry(this.d.registry, {
      id: this.d.requestId(),
      type: call.type,
      v: call.v,
      at: iso(this.d.now()),
      by,
      // a query only reads, so a key sent with one guards nothing and is not passed on
      ...(command && key !== undefined ? { idempotencyKey: scope(by.person, key) } : {}),
      body: call.body,
    });
  }

  /* ─────────── the Library (docs/library-spec.md §6) ─────────── */

  /** A Library request as the person, the same way as a Registry request (GW6, GW9). */
  async library(by: Acting, key: string | undefined, call: RegistryCall): Promise<Result<unknown>> {
    if (this.d.library === undefined) return fail('unavailable', 'This Gateway has no Library. Start it with one (startApp does).');
    const command = isLibraryCommand(call.type);
    if (command && key === undefined) return fail('invalid', `"${call.type}" changes the Library: send an idempotency-key header, a new one for each new request and the same one when you retry.`);
    return askLibrary(this.d.library, {
      id: this.d.requestId(),
      type: call.type,
      v: call.v,
      at: iso(this.d.now()),
      by,
      ...(command && key !== undefined ? { idempotencyKey: scope(by.person, key) } : {}),
      body: call.body,
    });
  }

  /** The run, when it is the person's; another's run and no run answer alike (GW4: nothing to learn by asking). */
  private own(person: string, runId: string): Result<RunRecord> {
    const r = this.d.store.run(runId);
    return r?.person === person && r.deletedAt === undefined ? ok(r) : fail('not_found', `You have no run ${runId}.`);
  }
}

/** A run as the person sees it: what the Gateway recorded, and where the engine has it. */
function myRun(r: RunRecord, engine: RunSummary | null, elsewhere: boolean): MyRun {
  return {
    runId: r.run,
    ...(r.project !== undefined ? { project: r.project } : {}),
    ...(r.version !== undefined ? { version: r.version } : {}),
    createdAt: iso(r.createdAt),
    ...(engine?.imported === true ? { imported: true as const } : {}),
    ...(elsewhere ? { elsewhere: true as const } : {}),
    engine,
  };
}

/** A client's key as the engine keeps it: the person's own (GW6). */
const scope = (person: string, key: string): string => `${person}:${key}`;

function reused(key: string): Result<never> {
  return fail('conflict', `The idempotency key "${key}" was used for another request. Use a new key for a new request.`);
}

/** Why a planned dress cannot be laid down, in the person's words; undefined when it can. */
/** The branch a version's installed harness goes on (part 2b): by the project's and workflow's ids, never their names (bug n). */
export function installBranch(project: string, workflow: string, version: number): string {
  const seg = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '-');
  return `flowbench/install-${seg(project)}-${seg(workflow)}-v${String(version)}`;
}

/** A start's dress as planned (none without a Compiler), with whose hooks it declares. */
interface Laid {
  dress?: StartDress;
  hooked?: string[];
}

function whyNot(d: PlannedDress): string | undefined {
  if (d.blockers.length > 0) return `The harness cannot be laid down on this base: ${d.blockers.join(' ')}`;
  if (d.conflicts.length > 0) {
    const n = d.conflicts.length;
    const shown = d.conflicts.slice(0, 3).map((c) => c.path).join(', ') + (n > 3 ? ` and ${String(n - 3)} more` : '');
    return `${String(n)} file${n === 1 ? '' : 's'} of yours ${n === 1 ? 'is' : 'are'} where the workflow puts its own: ${shown}. Run on the workflow's version for this run (yours stay on your branch), or rename yours.`;
  }
  return undefined;
}
