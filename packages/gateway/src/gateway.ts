/**
 * What the Gateway decides (docs/engine-service-spec.md §6): who a request is (GW2), that it acts
 * as that person and no one else (GW3), that a person reaches only their own runs (GW4), how a run
 * starts from a published version (GW5), that idempotency keys are the person's own (GW6), and
 * that a Registry request is the person's (GW9). Everything about a run itself is the engine's:
 * the Gateway passes its answers on.
 */
import {
  ENGINE_API_LIMITS,
  fail,
  isLibraryCommand,
  isRegistryCommand,
  ok,
  type CommandAnswer,
  type EngineAgent,
  type MachineReadiness,
  type ReadinessAsk,
  type SecretWrite,
  type SetupHarness,
  type SetupView,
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
  REASONS,
  refuse,
} from '@flowbench/contracts';
import { createHash } from 'node:crypto';
import { fingerprint } from '@flowbench/service-node';
import type { EngineClient } from './engine.js';
import type { Plans } from './plans.js';
import { askLibrary, type LibraryPort } from './library.js';
import { askRegistry, type RegistryPort } from './registry.js';
import type { GatewayStore, RunRecord } from './store.js';

export interface GatewayOptions {
  store: GatewayStore;
  engine: EngineClient;
  plans: Plans;
  registry: RegistryPort;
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

/** GW13: the only requests a grant may make: the Registry's draft of a project, read and saved. */
export const GRANT_CALLS: ReadonlySet<string> = new Set(['draft.get', 'draft.save']);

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
  mintGrant(person: string): string {
    const grant = this.d.secret();
    this.d.store.issueGrant(grant, person, this.d.now() + GRANT_MS);
    return grant;
  }

  /** Who a grant acts for, while it lasts. */
  grantee(grant: string): Result<string> {
    const p = grant === '' ? undefined : this.d.store.grantee(grant, this.d.now());
    return p === undefined ? refuse(REASONS.session, 'refused', 'Sign in: this request has no session, or its session has ended.') : ok(p);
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

  /* ─────────── runs (GW4, GW5, GW6) ─────────── */

  /** The person's runs, newest first, each with where the engine has it. */
  async runs(person: string, before: string | undefined, limit: number): Promise<Result<MyRunPage>> {
    const rows = this.d.store.runsOf(person, before, limit + 1);
    const page = rows.slice(0, limit);
    const found = await this.d.engine.lookup(page.map((r) => r.run));
    if (!found.ok) return found;
    const byId = new Map(found.value.map((s) => [s.runId, s]));
    const runs: MyRun[] = page.map((r) => myRun(r, byId.get(r.run) ?? null));
    const last = page.at(-1);
    return ok(rows.length > limit && last !== undefined ? { runs, next: last.run } : { runs });
  }

  /** One of the person's runs. */
  async run(person: string, runId: string): Promise<Result<MyRun>> {
    const r = this.own(person, runId);
    if (!r.ok) return r;
    const found = await this.d.engine.lookup([runId]);
    if (!found.ok) return found;
    return ok(myRun(r.value, found.value[0] ?? null));
  }

  /**
   * Start a run of a published version (GW5). The same key and request answer the same run;
   * the same key for another request is a conflict (GW6).
   */
  async start(by: Acting, key: string, req: StartRequest): Promise<Result<CommandAnswer>> {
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
    const scoped = scope(by.person, key);
    const rec = this.d.store.claim(scoped, { run: this.d.runId(), person: by.person, fingerprint: fp, project: req.project, version: req.version, createdAt: this.d.now() });
    if (rec.fingerprint !== fp) return reused(key);
    // a key whose run was deleted never starts it again (ES26)
    if (rec.deletedAt !== undefined) return fail('conflict', `The idempotency key "${key}" started run ${rec.run}, which you deleted. Use a new key to start a new run.`);
    const p = plan.value;
    return this.d.engine.command({
      id: this.d.requestId(),
      type: 'start',
      v: 1,
      at: iso(this.d.now()),
      by,
      idempotencyKey: scoped,
      runId: rec.run,
      body: {
        plan: p.plan,
        project: p.project,
        version: p.version,
        versionHash: p.hash,
        harness: p.harness,
        workflow,
        place: req.place,
        bindings: req.bindings,
        inputs: req.inputs,
        params: req.params,
        secrets: req.secrets,
        ...(req.restartOf !== undefined ? { restartOf: req.restartOf } : {}),
        ...(req.continues !== undefined ? { continues: req.continues } : {}),
      },
    });
  }

  /** A command to one of the person's runs, as them (GW3). */
  async command(by: Acting, key: string, runId: string, c: RunCommand): Promise<Result<CommandAnswer>> {
    const r = this.own(by.person, runId);
    if (!r.ok) return r;
    return this.d.engine.command({ id: this.d.requestId(), type: c.type, v: 1, at: iso(this.d.now()), by, idempotencyKey: scope(by.person, key), runId, body: c.body });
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
function myRun(r: RunRecord, engine: RunSummary | null): MyRun {
  return {
    runId: r.run,
    ...(r.project !== undefined ? { project: r.project } : {}),
    ...(r.version !== undefined ? { version: r.version } : {}),
    createdAt: iso(r.createdAt),
    ...(engine?.imported === true ? { imported: true as const } : {}),
    engine,
  };
}

/** A client's key as the engine keeps it: the person's own (GW6). */
const scope = (person: string, key: string): string => `${person}:${key}`;

function reused(key: string): Result<never> {
  return fail('conflict', `The idempotency key "${key}" was used for another request. Use a new key for a new request.`);
}
