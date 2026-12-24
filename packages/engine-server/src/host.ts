/**
 * The runs this engine process holds (docs/engine-service-spec.md §1, §4): one `Run` per run it
 * leases, opened from its log. It takes the leases of unfinished runs nobody else holds, renews
 * them, lets go of a run whose lease it lost, and opens again a run that closed after a failed
 * write. Every command reaches a run through here.
 *
 * The host keeps nothing a restart needs: the log and the leases are in the store (R11). Its maps
 * are only which `Run` objects are open now.
 */
import { ContractError, EngineCommands, REASONS, StartRun, checkEvent, check, fail, ok, refuse, type CommandRequest, type EngineStore, type RunFound, type EngineCommandType, type EngineEvent, type Probe, type ImportAnswer, type ImportPart, type Result, type RunDeleted, type RunLayout, type RunSummary, type StartDress, RunImported, checkImported } from '@flowbench/contracts';
import { EngineFault, Run, runStatus, statusOf, type Admission, type Workers } from '@flowbench/engine';
import { LeaseLost, type RunHead, type SqliteLogStore } from '@flowbench/engine-node';
import type { CommandResult } from './commands.js';
import type { z } from 'zod';


/** P9: a run that closes after a failed write is opened again at most 3 times in 10 minutes. */
export const REOPEN_LIMIT = { count: 3, windowMs: 10 * 60 * 1000 } as const;

export interface Clock {
  /** Milliseconds since the epoch (leases). */
  ms(): number;
  /** ISO 8601 (events). */
  iso(): string;
}

export interface HostOptions {
  /** The engine's store, opened with this process as lease owner. */
  store: SqliteLogStore;
  /** The workers of one run, made when its first effect is asked (each effect names the place the run is pinned to). */
  workers: (runId: string) => Workers;
  clock: Clock;
  leaseMs: number;
  /** Every error nobody asked about (a worker's write that failed, a renewal that failed): the process log. Required (R6). */
  report: (what: string, error: unknown) => void;
  /** ADR-0061: the machine's room every run shares for its turns and scripts. */
  admission?: Admission;
  /** Each batch a held run appends (the stream). */
  onEvents?: (runId: string, events: readonly EngineEvent[]) => void;
  /**
   * Whether this engine can run a start as asked (its repository is one it knows): a refusal names
   * why. An admitted start answers the run's repository as the engine reads it (ADR-0047 amendment 1).
   */
  admit: (start: z.infer<typeof StartBody>) => Promise<Result<{ repository?: string; push?: { secret: string; origin: string } }>>;
  /**
   * ADR-0048: make the run's checkout from the engine's clone and lay its harness over it, hidden
   * from git, before the run's log exists. Answers the dress laid (RunStarted records it), or why it
   * could not (nothing of the run is left behind then). Absent: the engine makes the checkout at the
   * first effect, from the base as it is.
   */
  layDown?: (runId: string, start: z.infer<typeof StartBody>) => Promise<Result<StartDress>>;
  /** Remove a run's own folder and, when named, its branches (ES26); throws a named error when it cannot. */
  clear: (runId: string, repo: string | undefined, branches: readonly string[]) => Promise<{ files: boolean; branches: string[] }>;
  /** A run was deleted: its streams end. */
  onDeleted?: (runId: string) => void;
  /** Where a run's own folder is on this engine's disk, by the layout its RunStarted records (ADR-0049): shown to an operator. */
  folderOf: (runId: string, layout: RunLayout | undefined) => string;
  /** What an operator should know that is not an error (a run taken up again, and where): the process log. */
  info?: (what: string) => void;
}

/** A run that could not be opened again: left closed, named on /readyz (ES15). */
interface Broken {
  why: string;
}

export class RunHost {
  private readonly runs = new Map<string, Run>();
  private readonly reopens = new Map<string, number[]>();
  private readonly broken = new Map<string, Broken>();
  private readonly opening = new Map<string, Promise<Run | undefined>>();
  /** Why the last try to open a run failed (cleared when one succeeds). */
  private readonly openFailed = new Map<string, string>();
  /** The last store failure of a renewal or sweep, until one succeeds. */
  private storeFault: string | undefined;
  private closed = false;

  constructor(private readonly o: HostOptions) {}

  /* ─────────── leases ─────────── */

  /** ES2, ES14: take every unfinished run whose lease is free or ran out, and open it. */
  async sweep(): Promise<void> {
    if (this.closed) return;
    let ids: string[];
    try {
      ids = await this.o.store.unfinished();
      this.storeFault = undefined;
    } catch (e) {
      this.storeFault = message(e);
      this.o.report('Could not list the unfinished runs', e);
      return;
    }
    for (const id of ids) {
      if (this.runs.has(id) || this.broken.has(id)) continue;
      if (this.openFailed.has(id) && !this.mayReopen(id)) continue;
      const run = await this.take(id);
      // an operator finds a run taken up again on its disk (ADR-0049: the folder's name does not say which run it is)
      if (run !== undefined) this.o.info?.(`Run ${id} goes on in ${this.o.folderOf(id, run.state.layout)}`);
    }
  }

  /** ES13: renew every lease this process holds; a run whose lease another process took is closed and dropped. */
  async renew(): Promise<void> {
    if (this.closed) return;
    for (const [id, run] of [...this.runs]) {
      try {
        const r = await this.o.store.renew(id, this.o.clock.ms(), this.o.leaseMs);
        this.storeFault = undefined;
        if (!r.held) {
          run.close();
          this.runs.delete(id);
          this.o.report(`Run ${id} was taken over by ${r.lease?.owner ?? 'nobody'}; this engine let go of it`, undefined);
        }
      } catch (e) {
        this.storeFault = message(e);
        this.o.report(`Could not renew the lease of run ${id}`, e);
      }
    }
  }

  /** Lease the run and open it; undefined when another process holds it. Two calls at once share one opening. */
  private take(id: string): Promise<Run | undefined> {
    const busy = this.opening.get(id);
    if (busy !== undefined) return busy;
    const p = this.takeNow(id).finally(() => this.opening.delete(id));
    this.opening.set(id, p);
    return p;
  }

  private async takeNow(id: string): Promise<Run | undefined> {
    const lease = await this.o.store.acquire(id, this.o.clock.ms(), this.o.leaseMs);
    if (!lease.held) return undefined;
    let cache: Workers | undefined;
    const run: Run = new Run(id, {
      log: this.o.store,
      workers: { perform: (e, ctx) => (cache ??= this.o.workers(id)).perform(e, ctx) },
      now: () => this.o.clock.iso(),
      ...(this.o.admission !== undefined ? { admission: this.o.admission } : {}),
      ...(this.o.onEvents !== undefined ? { onEvents: this.o.onEvents } : {}),
      onError: (runId, e) => {
        this.onRunError(runId, run, e);
      },
    });
    try {
      await run.open();
    } catch (e) {
      // a fault on open is recorded in the log by the core (RunFaulted) and the run is finished;
      // anything else (the store) leaves it to be tried again by the next sweep
      run.close();
      this.openFailed.set(id, message(e));
      this.o.report(`Could not open run ${id}`, e);
      if (!(e instanceof EngineFault)) {
        await this.o.store.release(id).catch((r: unknown) => {
          this.o.report(`Could not give back the lease of run ${id}`, r);
        });
      }
      return undefined;
    }
    if (this.closed) {
      run.close();
      return undefined;
    }
    this.openFailed.delete(id);
    this.runs.set(id, run);
    return run;
  }

  /** A run's error outside any command. A run that closed itself (a failed write) is opened again (ES15). */
  private onRunError(id: string, run: Run, e: unknown): void {
    if (e instanceof LeaseLost) {
      // another engine took the run over: this one lets go of it, and does not try to open it again (ES12)
      if (this.runs.get(id) === run) this.runs.delete(id);
      run.close();
      this.o.report(`Run ${id} was taken over by ${e.holder ?? 'nobody'}; this engine let go of it`, undefined);
      return;
    }
    this.o.report(`Run ${id}`, e);
    if (run.live || this.closed || this.runs.get(id) !== run) return;
    this.reopen(id, run).catch((r: unknown) => {
      this.o.report(`Could not open run ${id} again`, r);
    });
  }

  /** Open a closed run again from its log, within REOPEN_LIMIT. */
  private async reopen(id: string, old: Run): Promise<Run | undefined> {
    if (this.runs.get(id) === old) this.runs.delete(id);
    return this.mayReopen(id) ? this.take(id) : undefined;
  }

  /** Whether one more opening fits REOPEN_LIMIT; past it the run is left closed and named on /readyz (ES15). */
  private mayReopen(id: string): boolean {
    const now = this.o.clock.ms();
    const recent = (this.reopens.get(id) ?? []).filter((t) => now - t < REOPEN_LIMIT.windowMs);
    if (recent.length >= REOPEN_LIMIT.count) {
      this.broken.set(id, { why: `it closed ${String(recent.length)} times in ${String(REOPEN_LIMIT.windowMs / 60_000)} minutes after failed writes; restart the engine once the store is fixed` });
      return false;
    }
    this.reopens.set(id, [...recent, now]);
    return true;
  }

  /* ─────────── commands ─────────── */

  /** Whether `close` has begun. A method, so it is read afresh after every await: it changes while a command waits. */
  private shuttingDown(): boolean {
    return this.closed;
  }

  /** ES5, ES8: a proven command for the run, done by its `Run`. */
  async command(req: CommandRequest): Promise<CommandResult> {
    if (this.shuttingDown()) return fail('unavailable', 'The engine is shutting down. Try again when it is back.');
    const type = req.type;
    const proven = prove(type, req);
    if (!proven.ok) return proven;
    const by = req.by.person ?? req.by.client;
    // an imported run is a record: nothing acts on it (ES27)
    if (await this.o.store.imported(req.runId)) return fail('conflict', `Run ${req.runId} was imported: it is a record of a run and takes no commands.`);
    if (proven.value.type === 'start') {
      const a = await this.o.admit(proven.value.body);
      if (!a.ok) return a;
      // ADR-0047 amendment 1: the run's repository is the engine's own reading, never what a client sent
      if (a.value.repository !== undefined) proven.value.body.repository = a.value.repository;
      else delete proven.value.body.repository;
      // ADR-0048 amendment 5: the origin a push grant is for is the engine's own reading too
      if (a.value.push !== undefined) proven.value.body.push = a.value.push;
      else delete proven.value.body.push;
    }
    // a run that closed itself between two commands (a failed write) is opened again once, here
    for (let attempt = 0; ; attempt++) {
      const held = await this.held(req.runId);
      if (!held.ok) return held;
      const run = held.value;
      try {
        // a start not yet in the log lays the harness down first: the run's first event names the commit it made
        if (proven.value.type === 'start' && run.state.runId === '' && this.o.layDown !== undefined) {
          const laid = await this.o.layDown(req.runId, proven.value.body);
          if (!laid.ok) {
            await this.letGo(req.runId, run);
            return laid;
          }
          proven.value.body.dress = laid.value;
        }
        await apply(run, proven.value, by, req.idempotencyKey);
        return ok({ runId: req.runId, seq: run.state.seq });
      } catch (e) {
        if (e instanceof ContractError && e.code === 'unavailable' && !run.live && attempt === 0 && !this.shuttingDown()) continue;
        return this.failed(req, type, run, proven.value.type === 'start', e);
      }
    }
  }

  /** The run's `Run` here: open, opened again, or leased and opened now; else why not. */
  private async held(id: string): Promise<Result<Run>> {
    const run = this.runs.get(id);
    if (run?.live === true) return ok(run);
    if (run !== undefined) this.runs.delete(id);
    // opening again what closed or failed to open counts toward REOPEN_LIMIT
    const again = run !== undefined || this.openFailed.has(id);
    const opened = this.broken.has(id) || (again && !this.mayReopen(id)) ? undefined : await this.take(id);
    if (opened !== undefined) return ok(opened);
    const broken = this.broken.get(id);
    if (broken !== undefined) return fail('unavailable', `Run ${id} could not be opened again: ${broken.why}`);
    const why = this.openFailed.get(id);
    if (why !== undefined) return fail('unavailable', `Run ${id} could not be opened: ${why}. Try again.`);
    const h = await this.o.store.holder(id);
    return fail('unavailable', `Run ${id} is held by another engine (${h?.owner ?? 'unknown'}). Try again; it moves here if that engine stops.`, { holder: h?.owner ?? null });
  }

  /** A command the run could not take: its refusal, or why the engine could not record it. */
  private async failed(req: CommandRequest, type: string, run: Run, start: boolean, e: unknown): Promise<CommandResult> {
    // a start that did not start leaves nothing held: the lease of an empty run is given back
    if (start && run.state.runId === '') await this.letGo(req.runId, run);
    if (e instanceof ContractError) return { ok: false, error: e.toJSON() };
    if (e instanceof EngineFault) return fail('refused', `The run stopped on an engine fault: ${e.message}`);
    if (e instanceof LeaseLost) {
      await this.letGo(req.runId, run).catch((r: unknown) => {
        this.o.report(`Could not let go of run ${req.runId}`, r);
      });
      return fail('unavailable', `Run ${req.runId} is held by another engine (${e.holder ?? 'unknown'}). Try again.`, { holder: e.holder ?? null });
    }
    // the store refused the write: the run closed itself; it is opened again for the next try
    this.o.report(`Run ${req.runId}: a ${type} command could not be written`, e);
    return fail('unavailable', `The engine could not record this: ${message(e)}. Try again with the same key.`);
  }

  /** Close the run here and give back its lease. */
  private async letGo(id: string, run: Run): Promise<void> {
    run.close();
    if (this.runs.get(id) === run) this.runs.delete(id);
    await this.o.store.release(id);
  }

  /* ─────────── import (ES27) ─────────── */

  /**
   * Keep one part of an imported run (`import/0`, ES27): a record of a run the old engine made,
   * never leased or run here. Each line gets its seq (from `from` on) and the time it was taken.
   * Sending a part again changes nothing; a part past the next seq names where to go on. With the
   * last part the whole log must pass `checkImported` and name this run, or none of it is kept.
   */
  async importPart(part: ImportPart, by: string): Promise<Result<ImportAnswer>> {
    if (this.shuttingDown()) return fail('unavailable', 'The engine is shutting down. Try again when it is back.');
    const at = this.o.clock.iso();
    const lines = part.events.map((body, i) => ({ ...body, seq: part.from + i, at }));
    const r = await this.o.store.importPart(part.runId, part.from, lines, {
      by,
      at,
      last: part.last,
      same: (stored, sent) => JSON.stringify(withoutAt(stored)) === JSON.stringify(withoutAt(sent)),
      prove: (log) => {
        const c = checkImported(log);
        if (!c.ok) return c.error.message;
        return c.value.run.runId === part.runId ? undefined : `its RunImported names run ${c.value.run.runId}, not ${part.runId}.`;
      },
    });
    const id = part.runId;
    if ('seq' in r) return ok({ runId: id, seq: r.seq });
    if ('gap' in r) return fail('invalid', `Run ${id} holds ${String(r.gap - 1)} imported lines; send the part from ${String(r.gap)}.`, { next: r.gap });
    if ('invalid' in r) return fail('invalid', `Run ${id} is not a whole imported run: ${r.invalid} Nothing of it is kept; send it again from the first part.`);
    if (r.refused === 'taken') return fail('conflict', `Run ${id} ran here; an import never replaces a run. Import it under another id.`);
    if (r.refused === 'complete') return fail('conflict', `Run ${id} is imported whole; it takes no more lines. Delete it to import it again.`);
    return fail('conflict', `The part of run ${id} from ${String(part.from)} differs from what the engine holds. Send the same parts each time, or delete the run to import it again.`);
  }

  /* ─────────── delete (ES26) ─────────── */

  /**
   * Delete a run that has ended or faulted: its folder, its branches when `withBranches` (the run
   * branch and each attempt's, read from its own log, never guessed from names), then its log.
   * The folder goes first, so a delete cut short is asked again and finishes. A run not ended is
   * refused; a run with no log removes what is left of its folder and nothing else.
   */
  async remove(runId: string, withBranches: boolean): Promise<Result<RunDeleted>> {
    if (this.shuttingDown()) return fail('unavailable', 'The engine is shutting down. Try again when it is back.');
    // an imported run is a record (ES27): its log goes, and nothing of a repository is touched
    if (await this.o.store.imported(runId)) {
      this.o.onDeleted?.(runId);
      const gone = await this.o.store.remove(runId);
      return ok({ runId, removed: { lines: 'removed' in gone ? gone.removed : 0, files: false, branches: [] } });
    }
    const events: EngineEvent[] = [];
    for (const [i, line] of (await this.o.store.load(runId)).entries()) {
      const e = checkEvent(line);
      if (!e.ok) return fail('refused', `Run ${runId} was not deleted: line ${String(i + 1)} of its log is not a valid event (${e.error.message}).`);
      events.push(e.value);
    }
    const last = events.at(-1);
    if (last !== undefined && last.type !== 'RunEnded' && last.type !== 'RunFaulted') return fail('conflict', `Run ${runId} has not ended. Abandon it first, then delete it.`);
    const first = events[0];
    const place = first?.type === 'RunStarted' ? first.place : undefined;
    const branches = new Set<string>();
    if (withBranches && place !== undefined) {
      branches.add(place.branch);
      for (const e of events) {
        if (e.type !== 'EffectDone') continue;
        if (e.result.kind === 'worktree') branches.add(e.result.branch);
        if (e.result.kind === 'save' && e.result.branch !== null) branches.add(e.result.branch);
      }
    }
    const held = this.runs.get(runId);
    if (held !== undefined) {
      held.close();
      this.runs.delete(runId);
    }
    this.broken.delete(runId);
    this.openFailed.delete(runId);
    this.reopens.delete(runId);
    this.o.onDeleted?.(runId);
    let cleared: { files: boolean; branches: string[] };
    try {
      cleared = await this.o.clear(runId, place?.repo, [...branches]);
    } catch (e) {
      return fail('refused', `Run ${runId} was not deleted: ${message(e)}`);
    }
    const gone = await this.o.store.remove(runId);
    // a finished run takes no more lines, so it cannot have become open again
    if ('open' in gone) throw new EngineFault(runId, `its log went on after ${last?.type ?? 'nothing'} with ${gone.open}`);
    return ok({ runId, removed: { lines: gone.removed, files: cleared.files, branches: cleared.branches } });
  }

  /* ─────────── reads ─────────── */

  /** Runs by id after `after`, from the store (whoever holds them), with their status. */
  async list(after: string, limit: number): Promise<{ runs: RunSummary[]; next?: string }> {
    const heads = await this.o.store.heads(after, limit + 1);
    const runs = heads.slice(0, limit).map((h) => this.summary(h));
    const last = runs.at(-1);
    return heads.length > limit && last !== undefined ? { runs, next: last.runId } : { runs };
  }

  /** The runs named that have a log, by id (a run never started is left out). */
  async lookup(runIds: readonly string[]): Promise<RunSummary[]> {
    return (await this.o.store.headsOf(runIds)).map((h) => this.summary(h));
  }

  /** Which store this engine writes (engine-api 1.17). */
  store(): EngineStore {
    return this.o.store.identity;
  }

  /**
   * One run (engine-api 1.17), or why not. Only a store with no line of the run and no part of an
   * import of it answers "no such run", by its reason and naming itself: what a client makes of that
   * depends on whether this store existed when the client recorded the run.
   */
  async find(runId: string): Promise<Result<RunFound>> {
    const [run] = await this.lookup([runId]);
    if (run !== undefined) return ok({ run, store: this.store() });
    if (await this.o.store.traces(runId)) return fail('not_found', `Run ${runId} is still being imported; it shows once whole.`);
    return refuse(REASONS.noRun, 'not_found', `There is no run ${runId}.`, { store: this.store() });
  }

  private summary(h: RunHead): RunSummary {
    if (h.imported) {
      const r = check(RunImported, withoutAt(h.first, 'seq'));
      if (!r.ok) throw new EngineFault(h.run, `the first line of its imported log is not a valid RunImported: ${r.error.message}`);
      const run = r.value;
      return { runId: h.run, status: run.end === 'unfinished' ? 'stopped' : 'ended', seq: h.seq, workflow: run.workflow, ...(run.project !== undefined ? { project: run.project } : {}), startedAt: run.startedAt, imported: true };
    }
    const first = checkEvent(h.first);
    if (!first.ok || first.value.type !== 'RunStarted') throw new EngineFault(h.run, `the first line of its log is not a valid RunStarted: ${first.ok ? first.value.type : first.error.message}`);
    const held = this.runs.get(h.run);
    // one derivation of a run's status (QA P11-1), the run view's too: the held state when this
    // engine holds the run, else the store's facts (the line that finished it, wherever it is; a run
    // held elsewhere is halted or stopped by its last line)
    const status = held !== undefined && held.state.runId !== ''
      ? runStatus(held.state)
      : statusOf({ faulted: h.final === 'RunFaulted', ended: h.final === 'RunEnded', stopped: h.lastType === 'Stopped', halted: h.lastType === 'Halted' || h.lastType === 'RunHalted' });
    return { runId: h.run, status, seq: h.seq, workflow: first.value.workflow, project: first.value.project, startedAt: first.value.at, folder: this.o.folderOf(h.run, first.value.layout), ...(first.value.trial !== undefined ? { trial: first.value.trial } : {}) };
  }

  /** The run's events after `after`, at most `limit`, as stored. */
  page(runId: string, after: number, limit: number): Promise<unknown[]> {
    return this.o.store.page(runId, after, limit);
  }

  /** Whether the run is an imported one (ES27): its lines are `import/0`, not engine events. */
  imported(runId: string): Promise<boolean> {
    return this.o.store.imported(runId);
  }

  /** Whether this process holds the run now (the stream is served only by its holder). */
  holds(runId: string): boolean {
    return this.runs.get(runId)?.live === true;
  }

  /** The `Run` itself, for tests and the stream's last seq. */
  get(runId: string): Run | undefined {
    return this.runs.get(runId);
  }

  /** The steps a worker is doing a turn or a script for, in the runs this process holds (`Run.working`): a restart would halt them. */
  working(): number {
    let n = 0;
    for (const run of this.runs.values()) n += run.working();
    return n;
  }

  /** ES4: the `store` and `runs` readiness checks. */
  probes(): Probe[] {
    const store: Probe = this.storeFault === undefined ? { name: 'store', ok: true } : { name: 'store', ok: false, reason: `The engine store failed: ${this.storeFault}` };
    const broken = [...this.broken].map(([id, b]) => `run ${id}: ${b.why}`);
    const runs: Probe = broken.length === 0 ? { name: 'runs', ok: true } : { name: 'runs', ok: false, reason: broken.join('; ') };
    return [store, runs];
  }

  /**
   * ES3: close every run (its workers are told to stop), wait until each worker has let go, then give
   * back each lease. The lease goes back only after: one given back while a worker still writes would
   * let another engine dispatch into the same checkout. If P5 ends the process first, the lease runs out (ES14).
   */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.opening.values());
    await Promise.allSettled([...this.runs.values()].map((run) => run.shutdown()));
    for (const id of this.runs.keys()) {
      try {
        await this.o.store.release(id);
      } catch (e) {
        this.o.report(`Could not give back the lease of run ${id}`, e);
      }
    }
    this.runs.clear();
  }
}

/** A command body proven against the engine's own contract for its type. */
type Proven =
  | { type: 'start'; body: z.infer<typeof StartBody> }
  | { type: 'answer'; body: z.infer<typeof EngineCommands.answer> }
  | { type: 'resumeHalt'; body: z.infer<typeof EngineCommands.resumeHalt> }
  | { type: 'retry'; body: z.infer<typeof EngineCommands.retry> }
  | { type: 'message'; body: z.infer<typeof EngineCommands.message> }
  | { type: 'abandon'; body: z.infer<typeof EngineCommands.abandon> }
  | { type: 'commitWork'; body: z.infer<typeof EngineCommands.commitWork> }
  | { type: 'control'; body: z.infer<typeof EngineCommands.control> }
  | { type: 'stop' }
  | { type: 'resume' };

/** A start body: the run is the command's own (`CommandRequest.runId`). */
/** A start's body: the run it names is the command's (checked before), so it may name it or leave it out. */
const StartBody = StartRun.extend({ runId: StartRun.shape.runId.optional() });

function prove(type: EngineCommandType, req: CommandRequest): Result<Proven> {
  const body: unknown = req.body;
  // the key travels once, in the envelope; the run records it on the command's event (ES7)
  if (typeof body === 'object' && body !== null && 'key' in body && body.key !== req.idempotencyKey) return fail('invalid', 'A command carries its key in idempotencyKey; the body names another.');
  switch (type) {
    case 'start': {
      const body = req.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('invalid', 'A start command body is an object.');
      if ('runId' in body && body.runId !== req.runId) return fail('invalid', `The body names run ${String(body.runId)}, the command run ${req.runId}.`);
      const r = check(StartBody, body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'answer': {
      const r = check(EngineCommands.answer, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'resumeHalt': {
      const r = check(EngineCommands.resumeHalt, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'retry': {
      // deprecated (engine-api/1.9): the run takes it as resumeHalt on the step's open halt
      const r = check(EngineCommands.retry, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'message': {
      const r = check(EngineCommands.message, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'abandon': {
      const r = check(EngineCommands.abandon, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'commitWork': {
      const r = check(EngineCommands.commitWork, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'control': {
      const r = check(EngineCommands.control, req.body);
      return r.ok ? ok({ type, body: r.value }) : r;
    }
    case 'stop': {
      const r = check(EngineCommands.stop, req.body);
      return r.ok ? ok({ type }) : r;
    }
    case 'resume': {
      const r = check(EngineCommands.resume, req.body);
      return r.ok ? ok({ type }) : r;
    }
  }
}

/** The command done by its run, with the envelope's key, so a retry after a crash finds it in the log. */
function apply(run: Run, c: Proven, by: string, key: string): Promise<void> {
  switch (c.type) {
    case 'start':
      return run.start({ ...c.body, key });
    case 'answer':
      return run.answer({ ...c.body, by, key });
    case 'resumeHalt':
      return run.resumeHalt({ ...c.body, by, key });
    case 'retry':
      return run.retry({ ...c.body, by, key });
    case 'message':
      return run.message({ ...c.body, by, key });
    case 'abandon':
      return run.abandon({ ...c.body, by, key });
    case 'commitWork':
      return run.commitWork({ ...c.body, by, key });
    case 'control':
      return run.control({ ...c.body, by, key });
    case 'stop':
      return run.stop({ key });
    case 'resume':
      return run.resume({ key });
  }
}

/** A stored line without the fields the engine gave it (`at`, and `seq` when named): what was sent. */
function withoutAt(line: unknown, ...also: string[]): unknown {
  if (typeof line !== 'object' || line === null) return line;
  const drop = new Set(['at', ...also]);
  return Object.fromEntries(Object.entries(line).filter(([k]) => !drop.has(k)));
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
