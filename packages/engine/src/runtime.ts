/**
 * The engine at run time: one run's log, its state, its workers.
 *
 * - A command (start, answer, retry, stop, resume) is checked against the state and becomes events.
 * - The pump folds what is appended, asks `decide` for the next action, appends it, and goes on
 *   until there is nothing to do; then it hands each new effect to a worker.
 * - A worker's answer is appended as `EffectDone` / `EffectFailed`, and the pump runs again.
 *
 * Nothing is kept beside the log: after a crash, `open` folds it again and appends `Resumed`,
 * which gives up what was in flight; the scheduler asks for it again.
 */
import { ContractError, type EffectInput, type EffectResult, type EngineEvent, type EngineEventBody, type InstanceId, type ServiceError } from '@flowbench/contracts';
import type { PlanRoute, PlanStep } from '@flowbench/core';
import { decide, wentBack } from './decide.js';
import { parseInst } from './ids.js';
import { apply, emptyState, inFlight, type RunState } from './state.js';

/** Where a run's events are kept: append-only, in order. */
export interface LogStore {
  load(runId: string): Promise<EngineEvent[]>;
  append(runId: string, events: EngineEvent[]): Promise<void>;
}

/** Who does an effect: an agent turn, a script, git. The signal ends it on Stop. */
export interface Workers {
  perform(effect: EffectInput, ctx: { runId: string; id: string; signal: AbortSignal }): Promise<EffectResult>;
}

export interface EngineOptions {
  log: LogStore;
  workers: Workers;
  now?: () => string;
  /** Called after each append (the gateway streams these). */
  onEvents?: (runId: string, events: EngineEvent[]) => void;
  /** The log could not be written: the run stays as it was logged, and the next open goes on from there. */
  onError?: (runId: string, error: unknown) => void;
  /** At most this many actions in one pump (a safety net, never a policy): the next event pumps again. */
  maxSteps?: number;
}

const refuse = (code: ServiceError['code'], message: string): never => {
  throw new ContractError(code, message);
};

/** One run, driven. */
export class Run {
  readonly state: RunState = emptyState();
  private log: EngineEvent[] = [];
  private running = new Map<string, AbortController>();
  private busy: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    readonly runId: string,
    private o: EngineOptions,
  ) {}

  /** Read the log and fold it; a run that was working when the engine went down gives up what was in flight. */
  open(): Promise<void> {
    return this.serial(() => this.openNow());
  }

  private async openNow(): Promise<void> {
    this.log = await this.o.log.load(this.runId);
    for (const e of this.log) apply(this.state, e);
    if (this.state.runId && !this.state.ended && !this.state.stopped && inFlight(this.state).length) await this.commit([{ type: 'Resumed' }]);
    await this.pumpNow();
  }

  get events(): readonly EngineEvent[] {
    return this.log;
  }

  /* ─────────── commands ─────────── */

  start(cmd: { plan: unknown; versionHash: string; version?: number; workflow: string; inputs?: Record<string, string>; params?: Record<string, string> }): Promise<void> {
    return this.serial(() => this.startNow(cmd));
  }

  private async startNow(cmd: { plan: unknown; versionHash: string; version?: number; workflow: string; inputs?: Record<string, string>; params?: Record<string, string> }): Promise<void> {
    if (this.state.runId) refuse('conflict', `Run ${this.runId} has already started.`);
    const plan = cmd.plan as { workflows?: Record<string, unknown> };
    if (!plan?.workflows?.[cmd.workflow]) refuse('invalid', `The workflow ${cmd.workflow} is not in the plan.`);
    await this.commit([{ type: 'RunStarted', runId: this.runId, plan: cmd.plan, versionHash: cmd.versionHash, ...(cmd.version !== undefined ? { version: cmd.version } : {}), workflow: cmd.workflow, inputs: cmd.inputs ?? {}, params: cmd.params ?? {} }]);
    await this.pumpNow();
  }

  answer(cmd: { item: string; answer: string; comment?: string; by?: string }): Promise<void> {
    return this.serial(() => this.answerNow(cmd));
  }

  private async answerNow(cmd: { item: string; answer: string; comment?: string; by?: string }): Promise<void> {
    const it = this.state.items.get(cmd.item);
    if (!it) refuse('not_found', `Nothing asks ${cmd.item}.`);
    if (it!.answered) refuse('conflict', 'This was answered already.');
    if (it!.kind === 'gate' && !it!.answers.includes(cmd.answer)) refuse('invalid', `"${cmd.answer}" is not an answer here: ${it!.answers.join(', ')}.`);
    if (it!.commentOn.includes(cmd.answer) && !cmd.comment?.trim()) refuse('invalid', `"${cmd.answer}" needs a comment.`);
    await this.commit([{ type: 'Answered', item: cmd.item, answer: cmd.answer, ...(cmd.comment !== undefined ? { comment: cmd.comment } : {}), ...(cmd.by ? { by: cmd.by } : {}) }]);
    await this.pumpNow();
  }

  /** The person's Retry on a halted instance: it works again; a loop out of tries gets one more. */
  retry(cmd: { inst: InstanceId; note?: string }): Promise<void> {
    return this.serial(() => this.retryNow(cmd));
  }

  private async retryNow(cmd: { inst: InstanceId; note?: string }): Promise<void> {
    const st = this.state.insts.get(cmd.inst);
    if (!st) refuse('not_found', `No step ${cmd.inst} in this run.`);
    if (st!.status !== 'halted') refuse('conflict', 'Only a halted step can be retried.');
    const evs: EngineEventBody[] = [{ type: 'RetryPressed', inst: cmd.inst, ...(cmd.note !== undefined ? { note: cmd.note } : {}) }];
    const lk = st!.halt?.loop;
    if (lk) {
      const p = parseInst(cmd.inst);
      const sc = this.state.scopes.get(p.scope);
      const step = sc ? this.state.plan.workflows[sc.workflow]?.steps[p.step] : undefined;
      const l = step ? loopsOf(step).find((x) => `${p.scope}|${x.key}` === lk) : undefined;
      if (sc && l) evs.push(wentBack(sc, l, lk, 1, cmd.inst, cmd.note));
    }
    await this.commit(evs);
    await this.pumpNow();
  }

  stop(): Promise<void> {
    return this.serial(() => this.stopNow());
  }

  private async stopNow(): Promise<void> {
    if (!this.state.runId || this.state.ended) refuse('conflict', 'The run is not running.');
    if (this.state.stopped) return;
    await this.commit([{ type: 'Stopped' }]);
    for (const c of this.running.values()) c.abort();
  }

  resume(): Promise<void> {
    return this.serial(() => this.resumeNow());
  }

  private async resumeNow(): Promise<void> {
    if (!this.state.stopped) refuse('conflict', 'The run is not stopped.');
    await this.commit([{ type: 'Resumed' }]);
    await this.pumpNow();
  }

  /* ─────────── the pump ─────────── */

  private async commit(bodies: EngineEventBody[]): Promise<EngineEvent[]> {
    const at = this.o.now?.() ?? new Date().toISOString();
    const evs = bodies.map((b, i) => ({ ...b, seq: this.state.seq + i + 1, at }) as EngineEvent);
    await this.o.log.append(this.runId, evs);
    for (const e of evs) {
      apply(this.state, e);
      this.log.push(e);
    }
    this.o.onEvents?.(this.runId, evs);
    return evs;
  }

  /** This engine lets go of the run (shutdown, or another engine takes it): it writes nothing more and its workers are told to stop. */
  close(): void {
    this.closed = true;
    for (const c of this.running.values()) c.abort();
  }

  /** Every change to the run goes through here, one at a time, in order. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.busy.then(() => (this.closed ? refuse('unavailable', 'This engine no longer runs the run.') : fn()));
    this.busy = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Decide and append until there is nothing to do, then start the new effects. */
  pump(): Promise<void> {
    return this.serial(() => this.pumpNow());
  }

  private async pumpNow(): Promise<void> {
    const max = this.o.maxSteps ?? 10_000;
    for (let i = 0; i < max; i++) {
      const evs = decide(this.state);
      if (!evs.length) break;
      await this.commit(evs);
    }
    if (this.state.stopped) return;
    for (const ef of inFlight(this.state)) if (!this.running.has(ef.id)) this.dispatch(ef.id, ef.input);
  }

  private dispatch(id: string, input: EffectInput): void {
    const ctl = new AbortController();
    this.running.set(id, ctl);
    void this.o.workers
      .perform(input, { runId: this.runId, id, signal: ctl.signal })
      .then(
        (result) => ({ type: 'EffectDone', id, result }) as EngineEventBody,
        (e: unknown) => ({ type: 'EffectFailed', id, error: e instanceof Error ? e.message : String(e) }) as EngineEventBody,
      )
      .then((ev) =>
        this.serial(async () => {
          this.running.delete(id);
          if (this.closed) return;
          // an answer that comes after Stop or a restart is for an effect given up: it is not recorded
          const ef = this.state.effects.get(id);
          if (!ctl.signal.aborted && ef && !ef.abandoned && !ef.result && !ef.error) await this.commit([ev]);
          await this.pumpNow();
        }),
      )
      .catch((e: unknown) => {
        if (!this.closed) this.o.onError?.(this.runId, e);
      });
  }

  /** Resolves when no worker is busy and the scheduler has nothing to do (tests, the simulator). */
  async settled(): Promise<void> {
    for (;;) {
      await this.busy;
      if (!this.running.size) return;
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

function loopsOf(step: PlanStep): Array<Extract<PlanRoute, { loop: unknown }>['loop']> {
  const rs: PlanRoute[] = step.kind === 'gate' ? Object.values(step.routes) : step.kind === 'script' || step.kind === 'check' ? [step.pass, step.fail] : [];
  return rs.flatMap((r) => ('loop' in r ? [r.loop] : []));
}
