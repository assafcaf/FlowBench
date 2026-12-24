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
import { Abandon, Answer, CommitWork, ContractError, Control, RUN_LAYOUT, Resume, ResumeHalt, Retry, Stop, ENGINE_CONTRACT, Message, Progress, StartRun, check, checkResult, checkRunPlan, checkEvent, type RunLayout, type StartRunInput, type RunPlace, type RunPlanContract, type EffectInput, type EffectResult, type PlanStep, type EngineEvent, type EngineEventBody, type InstanceId, type ServiceError, type Author } from '@flowbench/contracts';
import { decide, wentBack } from './decide.js';
import { CheckoutOffBranch, EngineFault, RunFilesOnBranch, must } from './fault.js';
import { capKeyOf, controlOf, copyCapsOf, heldAt, openCopies, priorityRank, undoOf, type CopyCap } from './controls.js';
import { parseInst } from './ids.js';
import { STARTED_KINDS, apply, emptyState, haltActions, inFlight, loopOf, runHaltActions, standing, type RunState } from './state.js';

/** Where a run's events are kept: append-only, in order. */
export interface LogStore {
  /** The run's lines as stored, in order. They are data from storage: the engine proves each one (`checkEvent`) before it folds it. */
  load(runId: string): Promise<readonly unknown[]>;
  /** Append the next lines, all or none. A store refuses a line that is not the next seq of its run. */
  append(runId: string, events: readonly EngineEvent[]): Promise<void>;
}

/** What a worker gets with an effect. */
export interface WorkerCtx {
  runId: string;
  id: string;
  /** What the run is pinned to: the worker proves it holds this harness and works in this place before it acts (finding F3). */
  pinned: { harness: string; place: RunPlace; layout?: RunLayout };
  /** Stop, or the engine letting go of the run: end the work. */
  signal: AbortSignal;
  /** Report what happens while it works (recorded in the log, in order). */
  progress(p: Exclude<Progress, { kind: 'permission' }>): void;
  /** Ask the person for a permission inside the work: resolves with the option they chose, or undefined when it can no longer be answered. */
  permission(p: Omit<Extract<Progress, { kind: 'permission' }>, 'kind' | 'item'>): Promise<string | undefined>;
  /** Words the person sends while it works (steering); return false when they cannot be taken now. */
  onMessage(take: (text: string) => boolean): void;
}

/** Who does an effect: an agent turn, a script, git. */
export interface Workers {
  perform(effect: EffectInput, ctx: WorkerCtx): Promise<EffectResult>;
}

/**
 * ADR-0061: room on this machine for a turn or a script. A workflow's fan-out is its intent; how
 * many steps run at once on the machine is the platform's. The engine asks before it starts one and
 * records why it waits (`EffectWaiting`); nothing is dropped or reordered.
 */
/**
 * A run's own controls on a step (ADR-0060, read from the run's fold by `Run.controlsOf`; only what
 * is set). The machine's room is the one place that decides starts: effective = min(fan-out, cap,
 * stepCap, copy caps, free slots), a held copy and a paused run wait, and priority (higher first)
 * orders the waiting.
 */
export interface StepControls {
  /** At most this many of the run's turns and scripts at once. */
  cap?: number;
  /** At most this many of this step's items (`StepAsk.step`) at once. */
  stepCap?: number;
  /** ADR-0061 amendment 1: each capped copies step the ask lies inside; every one binds. */
  copyCaps?: CopyCap[];
  /** The run starts nothing new. */
  paused?: boolean;
  /** This copy starts nothing new. */
  held?: boolean;
  /** Higher goes first among waiting steps on the machine; equal ones keep their first-ask order. */
  priority?: number;
}

/** One turn or script asking for room: its ticket (`<run>/<effect>`), its run and step (`<workflow>.<step>`, as a step cap names it; a run-level effect's own id), the run's controls on it. */
export interface StepAsk {
  ticket: string;
  run: string;
  step: string;
  controls: StepControls;
}

export interface Admission {
  /** A slot for the ask, or why it waits. Waiting asks are served by priority, then in the order they first asked. */
  take(ask: StepAsk): { release(): void } | { wait: string };
  /** A ticket still waiting whose effect is gone (given up, or the run let go): it asks no more. */
  drop(ticket: string): void;
  /** `f` is called once when room may have come back; returns how to stop listening. */
  onRoom(f: () => void): () => void;
  /** Something every waiting ask depends on changed (a run's priority): each looks again. */
  changed(): void;
}

export interface EngineOptions {
  log: LogStore;
  /** ADR-0061: the machine's room for turns and scripts; none: every one starts at once. */
  admission?: Admission;
  workers: Workers;
  /** The clock (ISO 8601). The engine reads no clock of its own (engineering standard R7). */
  now: () => string;
  /** Called after each append (the gateway streams these). */
  onEvents?: (runId: string, events: readonly EngineEvent[]) => void;
  /**
   * Something went wrong outside any command: the log could not be written after a worker
   * answered, or the engine found a fault. Required: no error is ever dropped (R6).
   */
  onError: (runId: string, error: unknown) => void;
  /** Bound B1: the most actions one pump may take, as a base plus so many per instance and scope; defaults to MAX_ACTIONS and ACTIONS_PER_UNIT. Tests lower it to prove the bound. */
  actionBound?: { base: number; perUnit: number };
}

function refuse(code: ServiceError['code'], message: string): never {
  throw new ContractError(code, message);
}

/** A command's body, proven against its contract, or refused as invalid. */
function proven<T>(r: { ok: true; value: T } | { ok: false; error: ServiceError }): T {
  if (!r.ok) throw new ContractError(r.error.code, r.error.message, r.error.details);
  return r.value;
}

/**
 * Bound B1 (docs/assumptions.md): one pump takes at most MAX_ACTIONS actions, plus ACTIONS_PER_UNIT
 * for every instance and scope the run holds. The bound grows with the run, which the plan's limits
 * keep finite (PLAN_LIMITS), so it measures the scheduler, not the size of the input: a scheduler
 * that acts without moving anything forward reaches it. Reaching it is a fault, never a silent stop.
 */
export const MAX_ACTIONS = 10_000;
export const ACTIONS_PER_UNIT = 16;

/** The events a batch will be, each proven by the contract it is read back with (R4: what is written is proven too). */
export function proveEvents(runId: string, bodies: readonly EngineEventBody[], seq: number, at: string): EngineEvent[] {
  return bodies.map((b, i) => {
    const e = { ...b, seq: seq + i + 1, at };
    const r = checkEvent(e);
    if (!r.ok) throw new EngineFault(runId, `it made ${b.type} at seq ${String(e.seq)}, which breaks the event contract: ${r.error.message}`);
    return r.value;
  });
}

/** One run, driven. */
export class Run {
  readonly state: RunState = emptyState();
  private log: EngineEvent[] = [];
  /** Every worker at work, by effect: how to tell it to stop, and its instance and kind (FLOW-129: a step's next effect waits while one of its own is still at work). */
  private running = new Map<string, { ctl: AbortController; inst: InstanceId | undefined; kind: EffectInput['kind'] }>();
  /** Permission items waiting for the person, by item: the worker's resolver. */
  private asks = new Map<string, (v: string | undefined) => void>();
  /** A working effect's steering hook, by instance. */
  private steer = new Map<InstanceId, (text: string) => boolean>();
  private busy: Promise<void> = Promise.resolve();
  private closed = false;
  /** Effects whose worker waits for the person's answer to a permission (it cannot go on by itself). */
  private blocked = new Set<string>();
  /** Who waits for the workers to be done (`settled`): told each time one finishes or blocks. */
  private waiters: Array<() => void> = [];
  /** ADR-0061: the machine slot each working effect holds, by effect. */
  private slots = new Map<string, () => void>();
  /** ADR-0061: effects waiting for room on the machine, and how to stop listening for it. */
  private queued = new Set<string>();
  private unRoom: (() => void) | undefined;
  /** Every worker handed an effect and not let go yet (`shutdown` waits for them): a dispatch's whole chain, its slot given back included, or a person's direct one. */
  private handed = new Set<Promise<void>>();

  constructor(
    readonly runId: string,
    private readonly o: EngineOptions,
  ) {}

  /** Read the log, prove every line of it, and fold it; a run that was working when the engine went down gives up what was in flight. */
  open(): Promise<void> {
    return this.serial(() => this.openNow());
  }

  private async openNow(): Promise<void> {
    const lines = await this.o.log.load(this.runId);
    if (this.log.length || this.state.seq) throw new EngineFault(this.runId, 'open was called on a run that is already open.');
    for (const [i, line] of lines.entries()) {
      const r = checkEvent(line);
      if (!r.ok) throw new EngineFault(this.runId, `line ${String(i + 1)} of the log is not a valid event: ${r.error.message}`);
      const ev = r.value;
      if (ev.seq !== i + 1) throw new EngineFault(this.runId, `line ${String(i + 1)} of the log has seq ${String(ev.seq)}.`);
      if (i === 0 && ev.type !== 'RunStarted') throw new EngineFault(this.runId, `the log starts with ${ev.type}, not RunStarted.`);
      if (ev.type === 'RunStarted') {
        if (i !== 0) throw new EngineFault(this.runId, `line ${String(i + 1)} starts the run a second time.`);
        const plan = checkRunPlan(ev.plan, ev.workflow);
        if (!plan.ok) throw new EngineFault(this.runId, `the plan in its log does not hold: ${plan.error.message}`);
      }
      apply(this.state, ev);
      this.log.push(ev);
    }
    if (this.state.runId && !this.state.ended && !this.state.stopped && !this.state.faulted && inFlight(this.state).length) await this.commit([{ type: 'Resumed', crash: true }]);
    await this.pumpNow();
  }

  get events(): readonly EngineEvent[] {
    return this.log;
  }

  /* ─────────── commands: each proven against its contract, then against the state ─────────── */

  start(cmd: Omit<StartRunInput, 'runId'>): Promise<void> {
    return this.serial(() => this.startNow(cmd));
  }

  private async startNow(cmd: Omit<StartRunInput, 'runId'>): Promise<void> {
    if (this.state.runId) {
      if (this.repeat(cmd.key, 'RunStarted')) return;
      refuse('conflict', `Run ${this.runId} has already started.`);
    }
    const c = proven(check(StartRun, { ...cmd, runId: this.runId }));
    // the parsed plan is the run's own copy: a caller that changes its object later changes nothing here
    const plan = proven(checkRunPlan(c.plan, c.workflow));
    pinsHold(plan, c);
    linksHold(plan, c, this.runId);
    await this.commit([
      {
        type: 'RunStarted',
        contract: ENGINE_CONTRACT,
        runId: this.runId,
        plan,
        project: c.project,
        versionHash: c.versionHash,
        ...(c.version !== undefined ? { version: c.version } : {}),
        harness: c.harness,
        place: c.place,
        layout: RUN_LAYOUT,
        bindings: c.bindings,
        workflow: c.workflow,
        inputs: c.inputs,
        params: c.params,
        secrets: c.secrets,
        ...(c.restartOf !== undefined ? { restartOf: c.restartOf } : {}),
        ...(c.repository !== undefined ? { repository: c.repository } : {}),
        ...(c.push?.origin !== undefined ? { push: { secret: c.push.secret, origin: c.push.origin } } : {}),
        ...(c.continues ? { continues: { run: c.continues.run, commit: c.continues.commit, carry: [...c.continues.carry] } } : {}),
        ...(c.key !== undefined ? { key: c.key } : {}),
        ...(c.dress !== undefined ? { dress: { hash: c.dress.hash, effects: c.dress.effects.length } } : {}),
        ...(c.trial !== undefined ? { trial: { ...c.trial } } : {}),
      },
    ]);
    await this.pumpNow();
  }

  answer(cmd: Answer & { by?: string }): Promise<void> {
    return this.serial(() => this.answerNow(cmd));
  }

  private async answerNow(cmd: Answer & { by?: string }): Promise<void> {
    const c = proven(check(Answer, { item: cmd.item, answer: cmd.answer, ...(cmd.comment !== undefined ? { comment: cmd.comment } : {}), ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
    if (this.repeat(c.key, 'Answered')) return;
    this.running_();
    const it = this.state.items.get(c.item);
    if (!it) return refuse('not_found', `Nothing asks ${c.item}.`);
    if (it.answered) refuse('conflict', 'This was answered already.');
    if (it.kind !== 'question' && !it.answers.includes(c.answer)) refuse('invalid', `"${c.answer}" is not an answer here: ${it.answers.join(', ')}.`);
    if (it.commentOn.includes(c.answer) && !c.comment?.trim()) refuse('invalid', `"${c.answer}" needs a comment.`);
    await this.commit([{ type: 'Answered', item: c.item, answer: c.answer, ...(c.comment !== undefined ? { comment: c.comment } : {}), ...(cmd.by ? { by: cmd.by } : {}), ...(c.key !== undefined ? { key: c.key } : {}) }]);
    const back = this.asks.get(c.item);
    this.asks.delete(c.item);
    back?.(c.answer);
    await this.pumpNow();
  }

  /**
   * The one way on from a halt (ADR-0051): the halt by its id, how (`retry` or `continue`, as
   * `haltActions` allows it), and the person's note for the next turn. A loop out of tries goes back
   * once more; a conflict's item is done again; every kind takes its note the same way.
   */
  resumeHalt(cmd: ResumeHalt & { by?: string }): Promise<void> {
    return this.serial(() => this.resumeHaltNow(cmd));
  }

  /**
   * Deprecated (engine-api/1.9, ADR-0051): `resumeHalt {action: 'retry'}` on the instance's open
   * halt, on the same path; nothing of its own.
   */
  retry(cmd: Retry & { by?: string }): Promise<void> {
    return this.serial(() => {
      const c = proven(check(Retry, { inst: cmd.inst, ...(cmd.note !== undefined ? { note: cmd.note } : {}), ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
      // a key it was sent with already: answered as the first time, as resumeHalt answers it
      if (this.repeat(c.key, 'HaltResumed')) return Promise.resolve();
      // refused in the order it was before 1.8: a run that is not running, then the step
      this.running_();
      const st = this.state.insts.get(c.inst);
      if (!st) return refuse('not_found', `No step ${c.inst} in this run.`);
      if (!st.halt) return refuse('conflict', 'Only a halted step can be retried.');
      return this.resumeHaltNow({ halt: st.halt.id, action: 'retry', ...(c.note !== undefined ? { note: c.note } : {}), ...(cmd.by ? { by: cmd.by } : {}), ...(c.key !== undefined ? { key: c.key } : {}) });
    });
  }

  private async resumeHaltNow(cmd: ResumeHalt & { by?: string }): Promise<void> {
    const c = proven(check(ResumeHalt, { halt: cmd.halt, action: cmd.action, ...(cmd.note !== undefined ? { note: cmd.note } : {}), ...(cmd.author !== undefined ? { author: cmd.author } : {}), ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
    if (this.repeat(c.key, 'HaltResumed', 'RunHaltResumed')) return;
    this.running_();
    // ADR-0051 amendment 2: the halt id names the run's own halt as it names a step's
    if (this.state.runHalt?.id === c.halt) return this.resumeRunHaltNow(c, cmd.by);
    const st = [...this.state.insts.values()].find((x) => x.halt?.id === c.halt);
    if (!st?.halt) return refuse('not_found', `Nothing in this run waits on ${c.halt}: it went on already, or it never halted.`);
    const way = haltActions(this.state, st).find((a) => a.action === c.action);
    if (!way) refuse('invalid', `This halt goes on by ${haltActions(this.state, st).map((a) => a.action).join(' or ')}, not ${c.action}.`);
    const note = c.note?.trim() ? c.note : undefined;
    if (way.note === 'none' && note !== undefined) refuse('invalid', 'No agent works next here, so a note would reach nobody. Retry without one.');
    if (way.note === 'required' && note === undefined) refuse('invalid', 'Continue tells the agent your note in its session: write what it should do.');
    // ADR-0049 amendment 2: the run files come off the branch in a commit of the person's first; only then does the step go on
    const tracked = st.halt.tracked;
    const untrack = c.action === 'untrack' && tracked !== undefined ? await this.untrack(tracked.branch, c.author) : undefined;
    // ADR-0049 amendment 3: the checkout goes back on its branch first; only then is the step's work done again
    const off = st.halt.offBranch;
    if (c.action === 'rebranch' && off !== undefined) await this.rebranch(off.expected);
    const evs: EngineEventBody[] = [{ type: 'HaltResumed', halt: c.halt, inst: st.id, action: c.action, ...(note !== undefined ? { note } : {}), ...(cmd.by ? { by: cmd.by } : {}), ...(untrack !== undefined ? { commit: untrack } : {}), ...(c.author !== undefined && untrack !== undefined ? { author: c.author } : {}), ...(c.key !== undefined ? { key: c.key } : {}) }];
    const lk = st.halt.loop;
    if (lk !== undefined) {
      const p = parseInst(st.id);
      const sc = this.state.scopes.get(p.scope);
      if (!sc) throw new EngineFault(this.runId, `${st.id} halted on a loop, but its scope ${p.scope} is not open.`);
      const l = loopOf(this.state, st.id, lk);
      if (!l) throw new EngineFault(this.runId, `${st.id} halted on the loop ${lk}, which its step does not have.`);
      // one more try; the note goes to the step it goes back to as every halt's does, not as the loop's feedback
      evs.push(wentBack(sc, l, lk, 1, st.id, undefined));
    }
    await this.commit(evs);
    await this.pumpNow();
  }

  /**
   * ADR-0051 amendment 2: the run's own halt goes on (its end's reading failed): the checkout is put
   * back on its branch first when the person asks (`rebranch`, through `direct`, so a shutdown waits
   * for it), then `RunHaltResumed`, and the scheduler asks for the reading again.
   */
  private async resumeRunHaltNow(c: ResumeHalt, by: string | undefined): Promise<void> {
    const h = must(this.state.runHalt, this.runId, `the run halt ${c.halt}`);
    const ways = runHaltActions(this.state);
    if (!ways.some((a) => a.action === c.action)) refuse('invalid', `This halt goes on by ${ways.map((a) => a.action).join(' or ')}, not ${c.action}.`);
    if (c.note?.trim()) refuse('invalid', 'No agent works next here, so a note would reach nobody. Retry without one.');
    if (c.action === 'rebranch' && h.offBranch !== undefined) await this.rebranch(h.offBranch.expected);
    await this.commit([{ type: 'RunHaltResumed', halt: c.halt, action: c.action, ...(by ? { by } : {}), ...(c.key !== undefined ? { key: c.key } : {}) }]);
    await this.pumpNow();
  }

  /**
   * ADR-0049 amendment 2: a worker commits the removal of FlowBench's run files from `branch` now
   * (`git rm --cached`; the files stay on disk), authored by the person, outside the run's effects.
   * Answers the commit; a failure is refused with git's reason and writes nothing.
   */
  private async untrack(branch: string, author: Author | undefined): Promise<string> {
    let done: EffectResult;
    try {
      done = await this.direct({ kind: 'work', untrack: { branch, ...(author !== undefined ? { author } : {}) } }, `untrack${String(this.state.seq + 1)}`);
    } catch (e) {
      refuse('refused', `The run files were not taken off ${branch}: ${e instanceof Error && e.message ? e.message : String(e)}`);
    }
    const r = checkResult({ kind: 'work' }, done);
    if (!r.ok || r.value.kind !== 'work' || r.value.commit === undefined) refuse('refused', `The run files were not taken off ${branch}: the worker's answer broke its contract${r.ok ? ' (it named no commit)' : `: ${r.error.message}`}.`);
    if (this.closed) refuse('unavailable', 'The engine let go of this run while it took the run files off the branch. Look at the run again.');
    return r.value.commit;
  }

  /**
   * ADR-0049 amendment 3: a worker switches the checkout of the run meant to be on `branch` back to
   * it now (never forced; refused while it has uncommitted changes; nothing when it is there
   * already), outside the run's effects. A failure is refused with git's reason and writes nothing.
   */
  private async rebranch(branch: string): Promise<void> {
    let done: EffectResult;
    try {
      done = await this.direct({ kind: 'work', rebranch: { branch } }, `rebranch${String(this.state.seq + 1)}`);
    } catch (e) {
      refuse('refused', `The checkout was not put back on ${branch}: ${e instanceof Error && e.message ? e.message : String(e)}`);
    }
    const r = checkResult({ kind: 'work' }, done);
    if (!r.ok) refuse('refused', `The checkout was not put back on ${branch}: the worker's answer broke its contract: ${r.error.message}.`);
    if (this.closed) refuse('unavailable', 'The engine let go of this run while it put the checkout back on its branch. Look at the run again.');
  }

  /** What a worker gets for work the engine asks of it outside the run's effects (a person's commit). */
  /** A worker's effect done for a person's command, outside the scheduler; `shutdown` waits for it too. */
  private direct(input: EffectInput, id: string): Promise<EffectResult> {
    const done = this.o.workers.perform(input, this.directCtx(id));
    const work = done.then(
      () => undefined,
      () => undefined,
    );
    this.handed.add(work);
    void work.finally(() => this.handed.delete(work));
    return done;
  }

  private directCtx(id: string): WorkerCtx {
    const ctl = new AbortController();
    return {
      runId: this.runId,
      id,
      pinned: { harness: this.state.harness, place: must(this.state.place, this.runId, 'the place of a started run'), ...(this.state.layout !== undefined ? { layout: this.state.layout } : {}) },
      signal: ctl.signal,
      progress: () => undefined,
      permission: () => Promise.resolve(undefined),
      onMessage: () => undefined,
    };
  }

  /** The person's words to an agent while it works. */
  message(cmd: Message & { by?: string }): Promise<void> {
    return this.serial(async () => {
      const c = proven(check(Message, { inst: cmd.inst, text: cmd.text, ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
      if (this.repeat(c.key, 'Messaged')) return;
      this.running_();
      const take = this.steer.get(c.inst);
      const notNow = 'It is not working now; your words can go with an answer, or as the note when its halt goes on.';
      if (!take || this.state.insts.get(c.inst)?.status !== 'working') return refuse('conflict', notNow);
      // recorded first, then handed over (finding F12): the agent never acts on words the log lacks
      await this.commit([{ type: 'Messaged', inst: c.inst, text: c.text, ...(cmd.by ? { by: cmd.by } : {}), ...(c.key !== undefined ? { key: c.key } : {}) }]);
      let taken: boolean;
      try {
        taken = take(c.text);
      } catch (e) {
        await this.commit([{ type: 'MessageNotTaken', inst: c.inst, why: `The agent's worker could not take them: ${e instanceof Error && e.message ? e.message : String(e)}` }]);
        throw e;
      }
      if (!taken) {
        await this.commit([{ type: 'MessageNotTaken', inst: c.inst, why: 'Its turn ended as they arrived.' }]);
        refuse('conflict', notNow);
      }
    });
  }

  /**
   * A run control (ADR-0060): when the run's steps start, never what runs. The change is proven
   * against the run (`controlOf`, `undoOf`) and recorded as `RunControlled` with what it replaces,
   * so an Undo is a fact of its own. The scheduler reads the controls on its next start.
   */
  control(cmd: Control & { by?: string }): Promise<void> {
    return this.serial(async () => {
      const c = proven(check(Control, { ...(cmd.change !== undefined ? { change: cmd.change } : {}), ...(cmd.undo !== undefined ? { undo: cmd.undo } : {}), ...(cmd.via !== undefined ? { via: cmd.via } : {}), ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
      if (this.repeat(c.key, 'RunControlled')) return;
      const v = c.undo !== undefined ? undoOf(this.state, c.undo) : controlOf(this.state, must(c.change, this.runId, 'the change of a control that undoes nothing'));
      if (!v.ok) return refuse(v.code, v.why);
      await this.commit([{ type: 'RunControlled', change: v.change, prior: standing(this.state.controls, v.change), ...(cmd.by ? { by: cmd.by } : {}), ...(c.via !== undefined ? { via: c.via } : {}), ...(v.undoes !== undefined ? { undoes: v.undoes } : {}), ...(c.key !== undefined ? { key: c.key } : {}) }]);
      await this.pumpNow();
      // this run's waiting asks were asked again with the new controls; other runs' look again too (a priority, a freed place)
      this.o.admission?.changed();
    });
  }

  stop(cmd: Stop = {}): Promise<void> {
    return this.serial(() => this.stopNow(cmd));
  }

  private async stopNow(cmd: Stop): Promise<void> {
    const c = proven(check(Stop, cmd));
    if (this.repeat(c.key, 'Stopped')) return;
    if (!this.state.runId || this.state.ended || this.state.faulted) refuse('conflict', 'The run is not running.');
    if (this.state.stopped) return;
    await this.commit([{ type: 'Stopped', ...(c.key !== undefined ? { key: c.key } : {}) }]);
    for (const w of this.running.values()) w.ctl.abort();
    this.dropAsks();
    // what waited for room was given up with the Stop: its tickets go back, so it holds no place in the machine's queue (FLOW-128)
    this.letGoOfRoom(new Set());
  }

  resume(cmd: Resume = {}): Promise<void> {
    return this.serial(() => this.resumeNow(cmd));
  }

  private async resumeNow(cmd: Resume): Promise<void> {
    const c = proven(check(Resume, cmd));
    if (this.repeat(c.key, 'Resumed')) return;
    if (!this.state.stopped) refuse('conflict', 'The run is not stopped.');
    await this.commit([{ type: 'Resumed', ...(c.key !== undefined ? { key: c.key } : {}) }]);
    await this.pumpNow();
  }

  /** The person gives the run up (F6): it ends `abandoned`, saying why and who; what is in flight is told to stop. */
  abandon(cmd: Abandon & { by?: string }): Promise<void> {
    return this.serial(async () => {
      const c = proven(check(Abandon, { why: cmd.why, ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
      if (this.repeat(c.key, 'RunEnded')) return;
      if (!this.state.runId) refuse('conflict', 'The run has not started.');
      if (this.state.ended) refuse('conflict', 'The run has ended.');
      await this.commit([{ type: 'RunEnded', result: 'abandoned', notice: `The run was given up: ${c.why}`, why: c.why, ...(cmd.by ? { by: cmd.by } : {}), ...(c.key !== undefined ? { key: c.key } : {}) }]);
      for (const w of this.running.values()) w.ctl.abort();
      this.dropAsks();
    });
  }

  /**
   * The person commits what the run left uncommitted (ADR-0048 item 6): only after the run ended,
   * and only when the engine's last reading of the checkout found something uncommitted. It is a
   * fact about the run's branch, never an effect of the run (QA P11-1): a worker commits and reads
   * the checkout again now, and the log gets one `WorkCommitted` with that reading, so the run stays
   * as it ended. A commit that fails writes nothing and answers git's reason.
   */
  commitWork(cmd: CommitWork & { by?: string }): Promise<void> {
    return this.serial(async () => {
      const c = proven(check(CommitWork, { message: cmd.message, ...(cmd.author !== undefined ? { author: cmd.author } : {}), ...(cmd.key !== undefined ? { key: cmd.key } : {}) }));
      if (this.repeat(c.key, 'WorkCommitted')) return;
      if (!this.state.runId) refuse('conflict', 'The run has not started.');
      if (!this.state.ended) refuse('conflict', 'The run has not ended. While it works, what it commits is up to its workflow.');
      if (inFlight(this.state).length) refuse('conflict', 'The engine is still reading what the run left. Try again in a moment.');
      const last = this.state.work;
      if (!last || last.dirty === 0) refuse('conflict', "Nothing is left uncommitted in the run's checkout.");
      // the author is the person: as they give it, else as their repository's own git settings hold it; never made up
      if (c.author === undefined && last.author === undefined) refuse('invalid', "Your repository's git settings name no author. Give your name and email address for the commit.");
      const commit = { message: c.message, ...(cmd.by !== undefined ? { by: cmd.by } : {}), ...(c.author !== undefined ? { author: c.author } : {}) };
      let done: EffectResult;
      try {
        done = await this.direct({ kind: 'work', commit }, `commit${String(this.state.seq + 1)}`);
      } catch (e) {
        refuse('refused', `The commit was not made: ${e instanceof Error && e.message ? e.message : String(e)}`);
      }
      const r = checkResult({ kind: 'work' }, done);
      if (!r.ok || r.value.kind !== 'work') refuse('refused', `The commit was not made: the worker's answer broke its contract${r.ok ? '' : `: ${r.error.message}`}.`);
      if (this.closed) refuse('unavailable', 'The engine let go of this run while it committed. Look at the run again.');
      await this.commit([{ type: 'WorkCommitted', ...commit, work: r.value, ...(c.key !== undefined ? { key: c.key } : {}) }]);
    });
  }

  /**
   * A command whose idempotency key is in the log already: the same command again is answered ok
   * and writes nothing; a key another command used is refused (P4: a client retrying after a lost
   * answer gets the first answer, never a second write).
   */
  private repeat(key: string | undefined, type: EngineEventBody['type'], also?: EngineEventBody['type']): boolean {
    if (key === undefined) return false;
    const was = this.state.keys.get(key);
    if (was === undefined) return false;
    if (was !== type && was !== also) refuse('conflict', `The key ${key} was used for ${was}, not ${type}.`);
    return true;
  }

  /** A command that acts on the run's work needs a run that has started and not ended or faulted. */
  private running_(): void {
    if (!this.state.runId) refuse('conflict', 'The run has not started.');
    if (this.state.ended) refuse('conflict', 'The run has ended.');
    if (this.state.faulted !== undefined) refuse('conflict', `The run stopped on an engine fault: ${this.state.faulted}`);
  }

  /** Permissions nobody can answer now are answered "no" to their workers (the fold has expired their items). */
  private dropAsks(): void {
    for (const [item, back] of this.asks) {
      if (this.state.items.get(item)?.answered) {
        this.asks.delete(item);
        back(undefined);
      }
    }
  }

  /* ─────────── the pump ─────────── */

  /**
   * Append a batch. Each event is proven by the event contract and folded before it is written, so
   * the log only ever holds what `open` can read back and fold (finding F2). An event that fails
   * either is the engine's bug: the run is marked faulted and closed. A batch the store cannot
   * write leaves the state ahead of the log: this engine lets go of the run (finding F11), and the
   * run is opened again from its log.
   */
  private async commit(bodies: EngineEventBody[]): Promise<EngineEvent[]> {
    const at = this.o.now();
    let evs: EngineEvent[];
    try {
      evs = proveEvents(this.runId, bodies, this.log.length, at);
      for (const e of evs) apply(this.state, e);
    } catch (e) {
      return this.faultNow(e instanceof EngineFault ? e : new EngineFault(this.runId, String(e)), at);
    }
    try {
      await this.o.log.append(this.runId, evs);
    } catch (e) {
      this.close();
      throw e;
    }
    this.log.push(...evs);
    this.o.onEvents?.(this.runId, evs);
    return evs;
  }

  /** The engine broke its own rules: the log says so (the last valid line), this engine lets go of the run, and the fault is thrown. */
  private async faultNow(fault: EngineFault, at: string): Promise<never> {
    const body: EngineEventBody = { type: 'RunFaulted', why: fault.message };
    const evs = proveEvents(this.runId, [body], this.log.length, at);
    this.close();
    await this.o.log.append(this.runId, evs);
    this.log.push(...evs);
    this.state.faulted = fault.message;
    this.o.onEvents?.(this.runId, evs);
    throw fault;
  }

  /**
   * The steps a worker is doing a turn or a script for now, counted once per step: begun (D6, a
   * restart would halt them) and not answered, and every worker at a turn or a script that has not
   * let go yet, given up or not (FLOW-129: a step whose old worker still stops and whose new effect
   * waits for it counts once). Once the run is stopped, only the workers that have not let go: a
   * stopped run counts none for long (FLOW-128). An effect asked for or waiting for room has not
   * begun and is never counted.
   */
  working(): number {
    if (this.closed) return 0;
    const at = new Set<string>();
    // a worker at a turn or a script, given up or not, works until it lets go (FLOW-129)
    for (const [id, w] of this.running) if (STARTED_KINDS.has(w.kind)) at.add(w.inst ?? id);
    if (!this.state.stopped) for (const ef of inFlight(this.state)) if (ef.started === true) at.add(ef.inst ?? ef.id);
    return at.size;
  }

  /** Whether this engine still runs the run (false after `close`, a fault or a failed write: open it again from its log). */
  get live(): boolean {
    return !this.closed;
  }

  /** This engine lets go of the run (shutdown, or another engine takes it): it writes nothing more and its workers are told to stop. */
  close(): void {
    this.closed = true;
    this.letGoOfRoom(new Set());
    // a slot taken for an effect that was never handed to its worker goes back now
    for (const [id, give] of this.slots) if (!this.running.has(id)) give();
    for (const w of this.running.values()) w.ctl.abort();
    for (const back of this.asks.values()) back(undefined);
    this.asks.clear();
    this.wake();
  }

  /**
   * ES3: `close`, then wait until every worker this engine handed an effect has let go of it (its
   * `perform` settled and its slot went back). A worker that ignores the stop is bounded by its own
   * stop bounds and, for the process, by P5; the engine adds no timer of its own.
   */
  async shutdown(): Promise<void> {
    this.close();
    await Promise.allSettled([...this.handed]);
  }

  /** Every change to the run goes through here, one at a time, in order. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.busy.then(() => {
      if (this.state.faulted !== undefined) refuse('conflict', `The run stopped on an engine fault: ${this.state.faulted}`);
      if (this.closed) refuse('unavailable', 'This engine no longer runs the run.');
      return fn();
    });
    // the queue goes on whatever one change did; the change's own caller gets its error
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
    const { base, perUnit } = this.o.actionBound ?? { base: MAX_ACTIONS, perUnit: ACTIONS_PER_UNIT };
    const bound = () => base + perUnit * (this.state.insts.size + this.state.scopes.size);
    let done = false;
    let i = 0;
    for (; i < bound(); i++) {
      const evs = decide(this.state);
      if (!evs.length) {
        done = true;
        break;
      }
      await this.commit(evs);
    }
    if (!done) {
      // bound B1: the scheduler did not come to rest; the run stops here, said in its log
      const last = this.log.at(-1);
      const why = `the scheduler took ${String(i)} actions without coming to rest (the last was ${last ? `${last.type} at seq ${String(last.seq)}` : 'none'}).`;
      await this.faultNow(new EngineFault(this.runId, why), this.o.now());
    }
    // an effect given up because its step was reset or skipped: its worker is told to stop
    for (const [id, w] of this.running) if (this.state.effects.get(id)?.abandoned) w.ctl.abort();
    this.dropAsks();
    if (this.state.stopped) return;
    // FLOW-129: a step's new effect waits while its own earlier worker, told to stop, has not let go
    // (Resume, a loop reset, a jump): it is not sent to the machine's room, and that worker's own
    // answer wakes it. Said once per effect: a pump that runs again records nothing new.
    const free: ReturnType<typeof inFlight> = [];
    const behind: Array<{ id: string; why: string }> = [];
    for (const ef of inFlight(this.state)) {
      if (this.running.has(ef.id)) continue;
      const why = this.stillAtWork(ef);
      if (why === undefined) free.push(ef);
      // only a turn or a script waits in the log (the fold's rule); anything else just stays in flight
      else if (STARTED_KINDS.has(ef.input.kind)) behind.push({ id: ef.id, why });
    }
    const go = this.admitted(free);
    const waits = [...behind, ...go.waits].filter((w) => this.state.effects.get(w.id)?.waiting !== w.why);
    if (waits.length) await this.commit(waits.map((w) => ({ type: 'EffectWaiting', id: w.id, why: w.why })));
    // a turn or a script is recorded as started before its worker gets it (decision D6): after a
    // crash, the log says whether it may have done part of its work
    const starting = go.ready.filter((ef) => STARTED_KINDS.has(ef.input.kind) && !ef.started);
    if (starting.length) await this.commit(starting.map((ef) => ({ type: 'EffectStarted', id: ef.id })));
    for (const ef of go.ready) this.dispatch(ef.id, ef.input);
  }

  /**
   * ADR-0061: of the effects to hand out, the ones there is room for on the machine now (a turn or a
   * script takes a slot; anything else goes at once), and why each of the others waits. A waiting
   * effect is asked for again when room comes back; one no longer in flight gives up its ticket.
   */
  private admitted(go: ReturnType<typeof inFlight>): { ready: ReturnType<typeof inFlight>; waits: Array<{ id: string; why: string }> } {
    const adm = this.o.admission;
    if (adm === undefined) return { ready: go, waits: [] };
    const ready: ReturnType<typeof inFlight> = [];
    const waits: Array<{ id: string; why: string }> = [];
    const open = this.state.controls.stepCaps.size > 0 ? openCopies(this.state) : new Map<string, string[]>();
    for (const ef of go) {
      if (!STARTED_KINDS.has(ef.input.kind)) {
        ready.push(ef);
        continue;
      }
      const t = adm.take({ ticket: this.ticket(ef.id), run: this.runId, step: ef.inst === undefined ? ef.id : capKeyOf(this.state, ef.inst), controls: this.controlsOf(ef, open) });
      if ('wait' in t) {
        waits.push({ id: ef.id, why: t.wait });
        continue;
      }
      this.slots.set(ef.id, () => {
        t.release();
      });
      ready.push(ef);
    }
    const still = new Set(waits.map((w) => w.id));
    this.letGoOfRoom(still);
    for (const id of still) this.queued.add(id);
    if (still.size > 0 && this.unRoom === undefined)
      this.unRoom = adm.onRoom(() => {
        this.unRoom = undefined;
        if (!this.closed)
          this.pump().catch((e: unknown) => {
            this.o.onError(this.runId, e);
          });
      });
    return { ready, waits };
  }

  /** Why the effect waits, when a worker of its own step, under another effect, has not let go yet (FLOW-129). */
  private stillAtWork(ef: ReturnType<typeof inFlight>[number]): string | undefined {
    if (ef.inst === undefined) return undefined;
    for (const [id, w] of this.running) if (id !== ef.id && w.inst === ef.inst) return `Waiting: its last ${w.kind === 'turn' || w.kind === 'script' ? w.kind : 'action'} is still stopping`;
    return undefined;
  }

  /** Tickets of effects no longer waiting (not in `still`) are given up. */
  private letGoOfRoom(still: ReadonlySet<string>): void {
    for (const id of this.queued) if (!still.has(id)) this.o.admission?.drop(this.ticket(id));
    this.queued = new Set([...this.queued].filter((id) => still.has(id)));
    if (this.queued.size === 0 && this.unRoom !== undefined) {
      this.unRoom();
      this.unRoom = undefined;
    }
  }

  /**
   * ADR-0060: the run's controls on this effect, from the run's fold (`controls`: cap, stepCaps,
   * paused, held, priority), only what is set. The one place the engine reads them for starts; the
   * machine's room decides with them. `open` is the run's open copies by copies step (`openCopies`).
   */
  private controlsOf(ef: ReturnType<typeof inFlight>[number], open: ReadonlyMap<string, string[]>): StepControls {
    const k = this.state.controls;
    const out: StepControls = {};
    if (k.cap !== undefined) out.cap = k.cap;
    if (k.paused) out.paused = true;
    const rank = priorityRank(k.priority);
    if (rank !== 0) out.priority = rank;
    if (ef.inst === undefined) return out;
    if (heldAt(this.state, ef.inst)) out.held = true;
    const stepCap = k.stepCaps.get(capKeyOf(this.state, ef.inst));
    if (stepCap !== undefined) out.stepCap = stepCap;
    const copyCaps = copyCapsOf(this.state, ef.inst, open);
    if (copyCaps.length > 0) out.copyCaps = copyCaps;
    return out;
  }

  private ticket(id: string): string {
    return `${this.runId}/${id}`;
  }

  private dispatch(id: string, input: EffectInput): void {
    const ctl = new AbortController();
    const inst = 'inst' in input ? input.inst : undefined;
    this.running.set(id, { ctl, inst, kind: input.kind });
    const live = () => !this.closed && !ctl.signal.aborted && this.running.has(id);
    // every error is reported, a failed write that closed the run too; only the refusal of a run
    // this engine let go of on purpose (close) is no news
    const fault = (e: unknown) => {
      if (!(e instanceof ContractError && e.code === 'unavailable')) this.o.onError(this.runId, e);
    };
    const ctx: WorkerCtx = {
      runId: this.runId,
      id,
      pinned: { harness: this.state.harness, place: must(this.state.place, this.runId, 'the place of a started run'), ...(this.state.layout !== undefined ? { layout: this.state.layout } : {}) },
      signal: ctl.signal,
      progress: (p) => {
        // a report that breaks the contract is the worker's bug: it is told at once, and nothing is recorded
        proven(check(Progress, p));
        if (live()) this.serial(() => this.record(id, p)).catch(fault);
      },
      permission: (p) => {
        const body = { kind: 'permission' as const, item: 'pending', ...p };
        proven(check(Progress, body));
        return new Promise<string | undefined>((done) => {
          const resolve = (v: string | undefined) => {
            this.blocked.delete(id);
            done(v);
          };
          if (!live()) {
            resolve(undefined);
            return;
          }
          this.serial(async () => {
            const item = `perm${String(this.state.seq + 1)}`;
            if (!(await this.record(id, { ...body, item }))) {
              resolve(undefined);
              return;
            }
            this.asks.set(item, resolve);
            this.blocked.add(id);
            this.wake();
          }).catch((e: unknown) => {
            resolve(undefined);
            fault(e);
          });
        });
      },
      onMessage: (take) => {
        if (inst !== undefined) this.steer.set(inst, take);
      },
    };
    const answered = (ev: EngineEventBody) =>
      this.serial(async () => {
        this.running.delete(id);
        // the worker let go: its slot goes back now, before the pump below starts its step's next effect (FLOW-129)
        this.giveSlot(id);
        if (inst !== undefined) this.steer.delete(inst);
        if (this.closed) return;
        // an answer that comes after Stop or a restart is for an effect given up: it is not recorded
        const ef = this.state.effects.get(id);
        if (!ctl.signal.aborted && ef && !ef.abandoned && !ef.result && ef.error === undefined) await this.commit([ev]);
        this.dropAsks();
        await this.pumpNow();
      });
    const work: Promise<void> = this.o.workers
      .perform(input, ctx)
      .then(
        (result): EngineEventBody => {
          // a worker's answer is an input from outside: proven against the effect it answers (R4)
          const r = checkResult(input, result);
          return r.ok ? { type: 'EffectDone', id, result: r.value } : { type: 'EffectFailed', id, error: `The worker's answer broke its contract: ${r.error.message}` };
        },
        (e: unknown): EngineEventBody => ({ type: 'EffectFailed', id, error: e instanceof Error && e.message ? e.message : `The worker failed: ${String(e)}`, ...(e instanceof RunFilesOnBranch ? { tracked: e.tracked } : {}), ...(e instanceof CheckoutOffBranch ? { offBranch: e.offBranch } : {}) }),
      )
      .then(answered)
      .catch(fault)
      .finally(() => {
        // the machine's slot goes back the moment the work ends, answered or not (once: `answered` may have given it)
        this.giveSlot(id);
        this.handed.delete(work);
        this.wake();
      });
    this.handed.add(work);
  }

  private giveSlot(id: string): void {
    this.slots.get(id)?.();
    this.slots.delete(id);
  }

  /** A worker's report, while its effect is still the one in flight; false when it is not. */
  private async record(id: string, p: Progress): Promise<boolean> {
    const ef = this.state.effects.get(id);
    if (!ef || ef.result || ef.error !== undefined || ef.abandoned || this.state.stopped) return false;
    await this.commit([{ type: 'EffectProgress', id, progress: p }]);
    return true;
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  /**
   * Resolves when the scheduler has nothing to do and every worker still at work waits on the
   * person. It waits on the engine's own signals (a worker finishing or blocking), never on a timer (R8).
   */
  async settled(): Promise<void> {
    for (;;) {
      await this.busy;
      if (this.closed || [...this.running.keys()].every((id) => this.blocked.has(id))) return;
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }
}

/**
 * What a start pins must fit its plan, or the start is refused: every capability a step needs
 * (unless optional) is bound, once, and nothing else is; a secret is never also a plain param, and
 * reaches only a param the plan declares secret (finding F22).
 */
function pinsHold(plan: RunPlanContract, c: StartRun): void {
  const steps = Object.values(plan.workflows).flatMap((w) => Object.values(w.steps));
  const needs = steps.flatMap((st) => (st.kind === 'agent' ? (st.needs ?? []) : []));
  const params = steps.flatMap((st) => (st.kind === 'agent' ? st.brief.params : []));
  const seen = new Set<string>();
  for (const b of c.bindings) {
    if (seen.has(b.capability)) refuse('invalid', `The capability ${b.capability} is bound twice.`);
    seen.add(b.capability);
    if (!needs.some((n) => n.capability === b.capability)) refuse('invalid', `The capability ${b.capability} is bound, but no step needs it.`);
  }
  for (const n of needs) if (!n.optional && !seen.has(n.capability)) refuse('invalid', `A step needs ${n.capability}, and nothing provides it for this run.`);
  for (const name of Object.keys(c.secrets)) {
    if (name in c.params) refuse('invalid', `${name} is given both as a plain value and as a secret.`);
    if (!params.some((p) => p.name === name && p.secret)) refuse('invalid', `${name} is a secret, and the workflow lets no secret reach a brief as ${name}.`);
  }
}

/** A restart or a continuation names another run; a continuation carries only steps the plan has (F6). */
function linksHold(plan: RunPlanContract, c: StartRun, runId: string): void {
  if (c.restartOf !== undefined && c.continues) refuse('invalid', 'A run either restarts another or continues one, not both.');
  if (c.restartOf === runId || c.continues?.run === runId) refuse('invalid', 'A run cannot restart or continue itself.');
  for (const id of c.continues?.carry ?? []) if (!stepOfInst(plan, c.workflow, id)) refuse('invalid', `${id} is not a step of this run's plan, so it cannot be carried.`);
}

/** Whether an instance id names a step of the plan, through the nested blocks its scope runs in. */
function stepOfInst(plan: RunPlanContract, root: string, id: string): boolean {
  let p;
  try {
    p = parseInst(id);
  } catch {
    return false;
  }
  const [head, ...path] = p.scope.split('/');
  if (head !== root) return false;
  let wf: RunPlanContract['workflows'][string] | undefined = plan.workflows[root];
  for (const seg of path) {
    const step: PlanStep | undefined = wf?.steps[seg.replace(/#\d+$/, '')];
    wf = step?.kind === 'workflow' ? plan.workflows[step.workflow] : undefined;
  }
  return wf?.steps[p.step] !== undefined;
}
