/**
 * A run's page from its engine log (docs/run-view-spec.md): `RunFold` takes the run's events one at
 * a time, in seq order, and answers the shapes the app draws (`RunView`, `RunSummary`,
 * `TranscriptLine`). Pure (R7): no clock, no randomness, no I/O; the same events give the same view.
 *
 * The engine's own fold (`@flowbench/engine` `apply`) is run underneath, so where a step is, what is
 * asked and what has expired is decided by the code that decides it for the engine, never worked
 * out twice. What the engine's state does not keep (when things happened, what agents said, the
 * tries a loop has gone back) is kept here, every list bounded (R5).
 */
import { isImportedStart, isSkipped, readEngineEvent, checkRunPlan, type ControlChange, type EffectInput, type EngineEvent, type InstanceId, type PlanStep, type PlanWf, type RunPlanContract, type ScopeId } from '@flowbench/contracts';
import { EngineFault, runStatus, apply as applyCore, childScope, controlSetting, emptyState, haltActions, haltTarget, inFlight, instId, label, openerOf, parseInst, planStep, runHaltActions, type ControlSet, type HaltOption, type InstState, type RunHalt, type RunState as CoreState } from '@flowbench/engine';
import type { AnswerOption, CopyMerge, CopyPass, CopyRow, CopySet, Lane, NeedsItem, PlanEntry, RunControlView, RunState, RunSummary, RunView, StepRef, StepRow, StepStatus, TranscriptLine } from '@flowbench/schema/runs';
import { endState } from './end.js';
import { SHOWN } from './states.js';
import { LIMIT_NAMES, RunViewFault, VIEW_LIMITS, need, room, type ViewLimits } from './fault.js';
import { answerLabel, copyLabel, firstLine, itemTitle, outputPaths, short, shown, sumTokens, type RawTokens } from './words.js';

/** A file's content hash by path; null: no such file. */
type Hashes = Record<string, string | null>;
/** What an instance's files held before its step and after each try's last turn. */
interface Held {
  before?: Hashes;
  tries: Array<{ attempt: number; after?: Hashes }>;
}

/** Who reads the view: their answers say "you", everyone else's "elsewhere". */
export interface RunFoldOptions {
  viewer?: string;
  /** Lower bounds than `VIEW_LIMITS` (tests prove each bound with these); a bound above its limit is refused. */
  limits?: Partial<ViewLimits>;
}

/**
 * A halt item's answers (ADR-0051): the ways on its halt allows (`retry`, `continue`, the engine's
 * own action names), and Abandon… with a reason. Its id is the halt's own (`halt<seq>`).
 */
export const HALT_RETRY = 'retry';
export const HALT_CONTINUE = 'continue';
/** ADR-0049 amendment 2: take FlowBench's run files off the branch, and go on. */
export const HALT_UNTRACK = 'untrack';
/** ADR-0049 amendment 3: put the checkout back on its branch, and do the step's work again. */
export const HALT_REBRANCH = 'rebranch';
/** ADR-0049 amendment 4: leave the step's own worktree as it is, and do the step's work again in a new one. */
export const HALT_NEW_WORKTREE = 'newWorktree';
export const HALT_ABANDON = 'abandon';
/** A question's one answer, Answer: the person's words. */
export const REPLY = 'reply';
export const ANSWER_LABEL = 'Answer';
/** The result a run given up ends with (the engine's `abandon` command). */
const ABANDONED = 'abandoned';


/** The engine command a person's answer on the run page becomes (`commandFor`). */
export type EngineCommandFor =
  | { type: 'answer'; body: { item: string; answer: string; comment?: string } }
  | { type: 'resumeHalt'; body: { halt: string; action: 'retry' | 'continue' | 'untrack' | 'rebranch' | 'newWorktree'; note?: string; author?: { name: string; email: string } } }
  | { type: 'abandon'; body: { why: string } };

interface ScopeRec {
  workflow: string;
  /** When it opened: its trigger fired then. */
  at: string;
  /** The copy's full id (`2`, `2-1`) when the scope is a copy or lies inside one. */
  copy?: string;
}

interface InstRec {
  startedAt?: string;
  endedAt?: string;
  line?: string;
  /** Its try's last turn's stderr (ADR-0051): shown on a halt that follows it; a new try's record has none. */
  stderr?: string;
}

interface LaneRec {
  id: string;
  inst: InstanceId;
  attempt: number;
  key: string;
  kind: 'agent' | 'script';
  who: string;
  title?: string;
  copy?: string;
  startedAt: string;
  lastAt: string;
  seenAt?: string;
  tools: number;
  now?: string;
  result?: string;
  failed: boolean;
  plan?: PlanEntry[];
  turns: Map<string, RawTokens>;
  context?: { used: number; size: number };
  /** A script's log in the run's files once it ended: its stdout file, or the report it wrote when it failed. */
  log?: string;
}

interface ItemRec {
  seq: number;
  /** The step it waits on; none for the run's own halt (ADR-0051 amendment 2). */
  inst: InstanceId | undefined;
  /** Gate, question and permission items are the engine's own (same id); a halt is the view's. */
  item: Omit<NeedsItem, 'answered' | 'expired'>;
  answered?: NonNullable<NeedsItem['answered']>;
}

interface PassRec {
  block: InstanceId;
  attempt: number;
  n: number;
  startedAt: string;
  copies: number[];
  /** The copies as they were when the block was last reset (a later pass started or will start). */
  frozen?: CopyRow[];
}

const PLAN_STATE: Record<string, PlanEntry['state'] | undefined> = { completed: 'done', in_progress: 'running', pending: 'pending' };

export class RunFold {
  private readonly core: CoreState = emptyState();
  private broken?: RunViewFault;
  private started?: { at: string; plan: RunPlanContract };
  private lastAt?: string;
  private endedAt?: string;
  private readonly scopes = new Map<ScopeId, ScopeRec>();
  private readonly insts = new Map<InstanceId, InstRec>();
  private readonly lanes = new Map<string, LaneRec>();
  /** The lane of each instance's current try. */
  private readonly laneOf = new Map<InstanceId, string>();
  /** Which lane each effect works for, and its turn's tokens so far. */
  private readonly effectLane = new Map<string, string>();
  /** ADR-0061: lanes whose step waits for room on the machine (their `now` says why). */
  private readonly waitingLane = new Set<string>();
  /** The files each instance has written so far, as its effects answered (a turn's hashes, a script's stdout and report). */
  private readonly made = new Map<InstanceId, Set<string>>();
  /**
   * What an agent step's files held, by instance (ADR-0051 amendment 1): before the step (its first
   * snapshot), and after each try's last turn, by try. Unchanged content is a fact the row shows,
   * never a reason to halt.
   */
  private readonly held = new Map<InstanceId, Held>();
  private readonly items = new Map<string, ItemRec>();
  /** The latest halt item of each instance (its id is the engine's halt id). */
  private readonly haltOf = new Map<InstanceId, string>();
  /** The ways on each halt allowed when it was made, to name the answer a person gave. */
  private readonly haltWays = new Map<string, HaltOption[]>();
  /** What a loop sent back to each step (shown until that step is done again). */
  private readonly tries = new Map<InstanceId, { k: number; max: number; loop: string }>();
  private readonly passes = new Map<InstanceId, PassRec[]>();
  /** When each merge back into the run's branch was asked for (effect id → at). */
  private readonly mergeAsked = new Map<string, string>();
  /** The copy each worktree branch was made for (branch → copy id). */
  private readonly branchCopy = new Map<string, string>();
  /** The commits people made of what the run left, oldest first (ADR-0048 item 6). */
  private readonly committedBy: Array<{ commit?: string; by?: string; message: string; at: string }> = [];
  /** The merges of each copy's work into the run's branch (copy id → merges, in order). */
  private readonly merges = new Map<string, CopyMerge[]>();
  private passCount = 0;
  private readonly lines: TranscriptLine[] = [];
  /** The text or thought line the last progress chunk went to: the next chunk of the same turn joins it. */
  private merge: { effect: string; kind: 'text' | 'thought' } | undefined;

  /** Gates whose answer sent the run back (the loop forgot them): shown as rejected until they are reached again. */
  private readonly rejected = new Map<InstanceId, { decision: string; comment?: string; at: string }>();
  /** Steps whose answer or result ran out of tries and jumped on (Jumped.from): they finished, so they are not shown as skipped. */
  private readonly jumpedFrom = new Set<InstanceId>();
  private readonly limits: ViewLimits;
  /** Tool lines still running, by effect id and call id (`<effect>\0<call>`). */
  private readonly calls = new Map<string, TranscriptLine>();

  constructor(private readonly o: RunFoldOptions = {}) {
    const limits: ViewLimits = { ...VIEW_LIMITS };
    for (const name of LIMIT_NAMES) {
      const v = o.limits?.[name];
      if (v === undefined) continue;
      if (!Number.isInteger(v) || v < 1 || v > VIEW_LIMITS[name]) throw new RunViewFault('bound', `the bound ${name} must be a whole number from 1 to ${String(VIEW_LIMITS[name])}.`);
      limits[name] = v;
    }
    this.limits = limits;
  }

  /** The events folded so far. */
  get seq(): number {
    return this.core.seq;
  }

  /**
   * Fold the next line of the run's log. It is proven by the event contract first (R4); it must be
   * the next seq; the engine's fold must be able to place it. Anything else is a `RunViewFault`,
   * and the fold refuses everything after it.
   */
  apply(line: unknown): void {
    if (this.broken) throw new RunViewFault('broken', `an earlier event broke this view (${this.broken.message})`);
    try {
      this.applyNow(line);
    } catch (e) {
      const f = e instanceof RunViewFault ? e : e instanceof EngineFault ? new RunViewFault('unplaceable', e.message) : new RunViewFault('unplaceable', String(e));
      // a refusal before anything changed leaves the view as it was; anything later leaves it half folded
      if (f.code !== 'invalid' && f.code !== 'gap' && f.code !== 'repeat') this.broken = f;
      throw f;
    }
  }

  private applyNow(line: unknown): void {
    // an imported run's log (import/0) is not an engine log: importedView reads it
    if (isImportedStart(line)) throw new RunViewFault('invalid', 'this is an imported run\'s log (import/0): it is read as an imported run, not folded as an engine log.');
    // ADR-0055: the view reads the log as a client: an event type a newer engine added keeps its place and changes nothing
    const r = readEngineEvent(line);
    if (!r.ok) throw new RunViewFault('invalid', `a line is not a valid engine event: ${r.error.message}`);
    const e = r.value;
    const next = this.core.seq + 1;
    if (e.seq < next) throw new RunViewFault('repeat', `seq ${String(e.seq)} came again after seq ${String(this.core.seq)}.`);
    if (e.seq > next) throw new RunViewFault('gap', `seq ${String(e.seq)} came after seq ${String(this.core.seq)}; seq ${String(next)} is missing.`);
    room(this.core.seq, this.limits.events, 'The events of the run');
    if (isSkipped(e)) {
      this.core.seq = e.seq;
      this.lastAt = e.at;
      return;
    }
    if (e.type === 'RunStarted') {
      const plan = checkRunPlan(e.plan, e.workflow);
      if (!plan.ok) throw new RunViewFault('invalid', `the plan in RunStarted does not hold: ${plan.error.message}`);
    }
    // what an effect's answer finds before the engine folds it: a given-up effect's late answer is not recorded
    const live = 'id' in e && e.type !== 'EffectRequested' ? this.liveEffect(e.id) : false;
    if (e.type === 'LoopWentBack' || e.type === 'Jumped' || e.type === 'RetryPressed' || e.type === 'HaltResumed') this.freezePasses();
    // a gate whose answer sends the run back is forgotten by the loop: what it answered is kept first
    const sentBack = e.type === 'LoopWentBack' ? this.core.insts.get(e.from)?.answer : undefined;
    applyCore(this.core, e);
    this.lastAt = e.at;
    this.after(e, live);
    if (e.type === 'LoopWentBack' && sentBack && this.stepOf(e.from).kind === 'gate') {
      this.rejected.set(e.from, { decision: sentBack.answer, ...(sentBack.comment !== undefined ? { comment: sentBack.comment } : {}), at: e.at });
      this.milestone(e.at, 'step', e.from, ['rejected']);
    }
  }

  private liveEffect(id: string): boolean {
    const ef = this.core.effects.get(id);
    return ef !== undefined && !ef.abandoned && ef.result === undefined && ef.error === undefined;
  }

  /* ─────────── what the engine's state does not keep ─────────── */

  private after(e: EngineEvent, live: boolean): void {
    switch (e.type) {
      case 'RunStarted':
        this.started = { at: e.at, plan: e.plan };
        this.putScope(e.workflow, { workflow: e.workflow, at: e.at });
        break;
      case 'ScopeOpened': {
        const parent = e.parent !== undefined ? this.scopes.get(parseInst(e.parent).scope)?.copy : undefined;
        const copy = e.copy?.id ?? parent;
        this.putScope(e.scope, { workflow: e.workflow, at: e.at, ...(copy !== undefined ? { copy } : {}) });
        break;
      }
      case 'InstanceReady': {
        this.putInst(e.inst, { startedAt: e.at, ...(e.line !== undefined ? { line: e.line } : {}) });
        this.newTry(e.inst, e.attempt);
        this.rejected.delete(e.inst);
        this.jumpedFrom.delete(e.inst);
        const p = parseInst(e.inst);
        const st = this.stepOf(e.inst);
        if (st.kind === 'workflow' && st.copies && p.n === undefined) this.newPass(e.inst, e.attempt, e.at);
        if (st.kind === 'workflow' && st.copies && p.n !== undefined) this.passes.get(instId(p.scope, p.step))?.at(-1)?.copies.push(p.n);
        this.milestone(e.at, 'step', e.inst, ['start', ...(e.line !== undefined ? [e.line] : [])]);
        break;
      }
      case 'InstanceDone':
        this.ended(e.inst, e.at);
        this.milestone(e.at, 'step', e.inst, [this.failedScript(e.inst) ? 'failed' : 'done']);
        break;
      case 'StepSkipped':
        this.ended(e.inst, e.at);
        this.milestone(e.at, 'step', e.inst, ['skip']);
        break;
      case 'Cancelled':
        this.ended(e.inst, e.at);
        this.milestone(e.at, 'step', e.inst, ['skip', e.why]);
        break;
      case 'InstanceCarried':
        this.putInst(e.inst, { startedAt: e.at, endedAt: e.at });
        this.milestone(e.at, 'step', e.inst, ['done', `carried from run ${e.run} at ${e.commit.slice(0, 7)}`]);
        break;
      case 'MessageDelivered':
      case 'MessageDropped': {
        const lane = this.currentLane(e.to)?.id;
        const from = this.stepName(e.inst);
        const text = e.type === 'MessageDelivered' ? `A message from ${from} arrived: ${e.file}` : `A message from ${from} did not arrive (${e.file}): ${e.why}`;
        this.push({ at: e.at, kind: 'notice', text, ...(lane !== undefined ? { lane } : {}) });
        break;
      }
      case 'Jumped':
        for (const k of e.skipped) {
          this.ended(k, e.at);
          if (k === e.from) this.jumpedFrom.add(k);
          this.milestone(e.at, 'step', k, [k === e.from ? (this.failedScript(k) ? 'failed' : 'done') : 'skip']);
        }
        break;
      case 'Halted': {
        this.ended(e.inst, e.at);
        const lane = this.currentLane(e.inst);
        if (lane) lane.lastAt = e.at;
        const st = need(this.core.insts.get(e.inst), `The halted step ${e.inst}`);
        const h = need(st.halt, `The halt of ${e.inst}`);
        const said = this.insts.get(e.inst)?.stderr;
        const ways = haltActions(this.core, st);
        this.haltWays.set(h.id, ways);
        this.putItem(h.id, e, {
          id: h.id,
          rid: this.runId(),
          kind: 'halt',
          key: this.keyOf(e.inst),
          at: this.refOf(e.inst),
          halt: h.kind,
          step: this.stepName(e.inst),
          asks: 'the run',
          question: e.why,
          // what the agent said on its way out, when a turn of this try left words on stderr (ADR-0051)
          ...(said !== undefined ? { stderr: said } : {}),
          answers: [...ways.map((w) => this.wayOn(st, w)), { id: HALT_ABANDON, label: 'Abandon…', needsComment: true, consequence: 'Ends the run for good' }],
          show: [],
          since: e.at,
        });
        this.haltOf.set(e.inst, h.id);
        this.milestone(e.at, 'halt', e.inst, [e.why]);
        break;
      }
      case 'HaltResumed':
      case 'RetryPressed': {
        const h = e.type === 'HaltResumed' ? e.halt : this.haltOf.get(e.inst);
        const it = h !== undefined ? this.items.get(h) : undefined;
        const action = e.type === 'HaltResumed' ? e.action : HALT_RETRY;
        const label = it?.item.answers.find((a) => a.id === action)?.label ?? 'Retry';
        // the person who resumed it reads it as theirs; a 1.0 RetryPressed or a 1.2 HaltResumed names nobody
        if (it && !it.answered) it.answered = { answer: action, label, ...(e.note !== undefined ? { comment: e.note } : {}), at: e.at, by: this.byOf(e.type === 'HaltResumed' ? e.by : undefined) };
        this.milestone(e.at, action === HALT_CONTINUE || action === HALT_UNTRACK ? 'continue' : 'retry', e.inst, action === HALT_UNTRACK && e.type === 'HaltResumed' && e.commit !== undefined ? [`Removed FlowBench's run files from the branch in ${e.commit.slice(0, 7)}`] : e.note !== undefined ? [e.note] : []);
        break;
      }
      case 'RunHalted': {
        // ADR-0051 amendment 2: the run itself halts, at no step: its item names no step and no key
        const h = need(this.core.runHalt, 'The run halt');
        const ways = runHaltActions(this.core);
        this.haltWays.set(h.id, ways);
        this.putItem(h.id, { seq: e.seq, inst: undefined }, {
          id: h.id,
          rid: this.runId(),
          kind: 'halt',
          halt: h.kind,
          asks: 'the run',
          question: e.why,
          answers: [...ways.map((w) => this.runWayOn(h, w)), { id: HALT_ABANDON, label: 'Abandon…', needsComment: true, consequence: 'Ends the run for good' }],
          show: [],
          since: e.at,
        });
        this.push({ at: e.at, kind: 'notice', text: `The run halted: ${e.why}` });
        break;
      }
      case 'RunHaltResumed': {
        // the engine's fold placed it: the halt is the run's open one, and the way is one it offered
        const it = need(this.items.get(e.halt), `The run halt ${e.halt}`);
        const label = need(it.item.answers.find((a) => a.id === e.action), `The way on ${e.action}`).label;
        it.answered = { answer: e.action, label, at: e.at, by: this.byOf(e.by) };
        this.push({ at: e.at, kind: 'notice', text: "The run goes on: the engine reads its checkout again." });
        break;
      }
      case 'LoopWentBack': {
        for (const r of e.resets) this.tries.delete(r);
        const key = e.loop.slice(e.loop.indexOf('|') + 1);
        this.putTries(e.to, { k: e.count, max: e.max, loop: key });
        this.milestone(e.at, 'attempt', e.to, [String(e.max), ...e.resets.map((r) => this.keyOf(r))]);
        break;
      }
      case 'AskedPerson':
        this.asked(e);
        break;
      case 'Answered':
        this.answered(e);
        break;
      case 'EffectRequested':
        this.requested(e.id, e.input, e.inst, e.at);
        break;
      case 'EffectDone':
        this.closeCalls(e.at, e.id);
        this.keepStderr(e.id, e.result);
        if (live) this.effectDone(e);
        break;
      case 'EffectFailed':
        this.closeCalls(e.at, e.id);
        if (live) {
          const lane = this.laneOfEffect(e.id);
          if (lane) {
            lane.failed = true;
            lane.lastAt = e.at;
          }
        }
        break;
      case 'EffectProgress':
        if (live) this.progress(e);
        break;
      case 'EffectWaiting': {
        // ADR-0061: no room on the machine yet; the lane says why until the step starts
        const lane = live ? this.laneOfEffect(e.id) : undefined;
        if (lane) {
          lane.now = e.why;
          lane.lastAt = e.at;
          this.waitingLane.add(lane.id);
        }
        this.push({ at: e.at, kind: 'notice', text: `${e.why}.`, ...(lane ? { lane: lane.id } : {}) });
        break;
      }
      case 'Messaged': {
        const lane = this.currentLane(e.inst)?.id;
        this.push({ at: e.at, kind: 'you', text: e.text, ...(lane !== undefined ? { lane } : {}) });
        break;
      }
      case 'MessageNotTaken': {
        const lane = this.currentLane(e.inst)?.id;
        this.push({ at: e.at, kind: 'notice', text: `Your words did not reach the agent: ${e.why}`, ...(lane !== undefined ? { lane } : {}) });
        break;
      }
      case 'Stopped':
        this.push({ at: e.at, kind: 'notice', text: 'The run was stopped.' });
        break;
      case 'Resumed':
        // calls of a turn the engine lost in a crash never report their end
        if (e.crash === true) this.closeCalls(e.at);
        this.push({ at: e.at, kind: 'notice', text: e.crash === true ? 'The engine restarted; the run goes on.' : 'The run goes on.' });
        break;
      case 'RunEnded':
        this.closeCalls(e.at);
        this.endedAt = e.at;
        if (e.result === ABANDONED) this.abandoned(e);
        this.push({ at: e.at, kind: 'notice', text: e.notice });
        break;
      case 'RunFaulted':
        this.closeCalls(e.at);
        this.endedAt ??= e.at;
        this.push({ at: e.at, kind: 'notice', text: `The engine stopped the run on a fault: ${e.why}` });
        break;
      case 'RunControlled': {
        // ADR-0060: a control is a fact of its own, on the timeline as it was said back
        const who = e.by !== undefined ? ` · by ${e.by}${e.via === 'orchestrator' ? ' through the orchestrator' : ''}` : e.via === 'orchestrator' ? ' · through the orchestrator' : '';
        const text = e.undoes !== undefined ? `Undid "${this.controlText(e.prior)}": ${this.controlText(e.change)}${who}` : `${this.controlText(e.change)}${who}`;
        this.push({ at: e.at, kind: 'milestone', text, verb: 'control', fields: [text], ok: true });
        break;
      }
      case 'WorkCommitted': {
        // a person's commit of an ended run's work: a fact about its branch; the run stays as it ended
        const sha = e.work.commit !== undefined ? ` ${e.work.commit.slice(0, 7)}` : '';
        const who = e.by !== undefined ? ` by ${e.by}` : '';
        this.push({ at: e.at, kind: 'milestone', text: e.work.commit !== undefined ? `Committed${sha}${who}: "${e.message}"` : `Nothing to commit${who}: the files were committed already`, verb: 'commit', fields: [e.message], ok: true });
        room(this.committedBy.length, this.limits.events, 'The commits of the run');
        this.committedBy.push({ ...(e.work.commit !== undefined ? { commit: e.work.commit } : {}), ...(e.by !== undefined ? { by: e.by } : {}), message: e.message, at: e.at });
        break;
      }
      case 'EffectStarted': {
        const lane = this.laneOfEffect(e.id);
        if (lane && this.waitingLane.delete(lane.id)) delete lane.now;
        break;
      }
      case 'WaitingForSlot':
      case 'SlotTaken':
      case 'SlotGiven':
      case 'ScopeEnded':
        break;
    }
  }

  private putScope(id: ScopeId, rec: ScopeRec): void {
    if (!this.scopes.has(id)) room(this.scopes.size, this.limits.places, 'The scopes of the run');
    this.scopes.set(id, rec);
  }

  private putInst(id: InstanceId, rec: InstRec): void {
    if (!this.insts.has(id)) room(this.insts.size, this.limits.places, 'The instances of the run');
    this.insts.set(id, rec);
  }

  private putTries(id: InstanceId, t: { k: number; max: number; loop: string }): void {
    if (!this.tries.has(id)) room(this.tries.size, this.limits.places, 'The loops of the run');
    this.tries.set(id, t);
  }

  /** An instance stops working: done, skipped or halted. */
  private ended(id: InstanceId, at: string): void {
    const rec = this.insts.get(id);
    if (rec) rec.endedAt = at;
    else this.putInst(id, { startedAt: at, endedAt: at });
  }

  private newPass(block: InstanceId, attempt: number, at: string): void {
    room(this.passCount, this.limits.passes, 'The passes of copies blocks');
    this.passCount++;
    const list = this.passes.get(block) ?? [];
    list.push({ block, attempt, n: list.length + 1, startedAt: at, copies: [] });
    this.passes.set(block, list);
  }

  /** Before a loop, a jump or a Retry forgets what ran, the copies of every live pass are kept as they are. */
  private freezePasses(): void {
    for (const list of this.passes.values()) {
      const pass = list.at(-1);
      if (pass && this.passLive(pass)) pass.frozen = this.copyRows(pass);
    }
  }

  private passLive(pass: PassRec): boolean {
    return this.core.insts.get(pass.block)?.attempt === pass.attempt && this.passes.get(pass.block)?.at(-1) === pass;
  }

  /* ─────────── effects: lanes and the transcript ─────────── */

  private requested(id: string, input: EffectInput, inst: InstanceId | undefined, at: string): void {
    if (inst === undefined) return;
    if (input.kind === 'integrate') {
      room(this.mergeAsked.size, this.limits.places, 'The merges of the run');
      this.mergeAsked.set(id, at);
    }
    let lane = this.currentLane(inst);
    if (!lane && (input.kind === 'turn' || input.kind === 'script')) lane = this.newLane(inst, input, at);
    if (!lane) return;
    room(this.effectLane.size, this.limits.places, 'The effects of the run');
    this.effectLane.set(id, lane.id);
    lane.lastAt = at;
    if (input.kind === 'turn' || input.kind === 'script') {
      lane.failed = false;
      delete lane.result;
    }
  }

  /** The lane of an instance's current try, if one was made for it. */
  private currentLane(inst: InstanceId): LaneRec | undefined {
    const id = this.laneOf.get(inst);
    const lane = id !== undefined ? this.lanes.get(id) : undefined;
    return lane && lane.attempt === this.core.insts.get(inst)?.attempt ? lane : undefined;
  }

  private newLane(inst: InstanceId, input: Extract<EffectInput, { kind: 'turn' | 'script' }>, at: string): LaneRec {
    room(this.lanes.size, this.limits.lanes, 'The lanes of the run');
    const st = need(this.core.insts.get(inst), `The instance ${inst}`);
    const key = this.keyOf(inst);
    const copy = this.scopes.get(parseInst(inst).scope)?.copy;
    const line = this.insts.get(inst)?.line;
    const title = input.kind === 'turn' ? (line !== undefined ? itemTitle(line) : undefined) : [input.script, ...input.args].join(' ');
    const lane: LaneRec = {
      id: `e-${key}#${String(st.attempt)}`,
      inst,
      attempt: st.attempt,
      key,
      kind: input.kind === 'turn' ? 'agent' : 'script',
      who: input.kind === 'turn' ? input.agent : input.script,
      ...(title ? { title } : {}),
      ...(copy !== undefined ? { copy } : {}),
      startedAt: at,
      lastAt: at,
      tools: 0,
      failed: false,
      turns: new Map(),
    };
    this.lanes.set(lane.id, lane);
    this.laneOf.set(inst, lane.id);
    return lane;
  }

  private laneOfEffect(effect: string): LaneRec | undefined {
    const id = this.effectLane.get(effect);
    return id !== undefined ? this.lanes.get(id) : undefined;
  }

  private effectDone(e: Extract<EngineEvent, { type: 'EffectDone' }>): void {
    const r = e.result;
    this.wrote(e.id, r);
    this.keepHeld(e.id, r);
    if (r.kind === 'commit') {
      const ef = this.core.effects.get(e.id);
      if (ef?.input.kind === 'commit') this.push({ at: e.at, kind: 'milestone', text: `commit "${ef.input.message}"`, verb: 'commit', fields: [ef.input.message], ok: true });
    }
    if (r.kind === 'work') {
      // a person's commit of what the run left: theirs in the log, in their words (ADR-0048 item 6)
      const ef = this.core.effects.get(e.id);
      const c = ef?.input.kind === 'work' ? ef.input.commit : undefined;
      if (c) {
        this.push({ at: e.at, kind: 'milestone', text: `commit "${c.message}"${c.by !== undefined ? ` by ${c.by}` : ''}`, verb: 'commit', fields: [c.message], ok: true });
        this.committedBy.push({ ...(r.commit !== undefined ? { commit: r.commit } : {}), ...(c.by !== undefined ? { by: c.by } : {}), message: c.message, at: e.at });
      }
    }
    if (r.kind === 'integrate') {
      const ef = this.core.effects.get(e.id);
      const branches = ef?.input.kind === 'integrate' ? ef.input.branches : [];
      this.push({ at: e.at, kind: 'milestone', text: `integrate ${branches.join(' ')}`, verb: 'integrate', fields: branches, ok: r.ok, ...(r.ok ? {} : { error: `Conflicts in ${r.files.join(', ')}` }) });
      if (ef?.input.kind === 'integrate') this.merged(ef.input.inst, branches, e.id, e.at, r);
    }
    if (r.kind === 'worktree' || (r.kind === 'save' && r.branch !== null)) {
      // the copy a branch holds the work of, wherever the merge that lands it is asked for
      const ef = this.core.effects.get(e.id);
      const copy = ef && 'inst' in ef.input ? this.scopes.get(parseInst(ef.input.inst).scope)?.copy : undefined;
      if (copy !== undefined && r.branch) {
        room(this.branchCopy.size, this.limits.places, 'The branches of the run');
        this.branchCopy.set(r.branch, copy);
      }
    }
    const lane = this.laneOfEffect(e.id);
    if (!lane) return;
    lane.lastAt = e.at;
    lane.seenAt = e.at;
    if (r.kind === 'turn') {
      if (r.tokens) this.putTurn(lane, e.id, r.tokens);
      const said = r.error ?? firstLine(r.last);
      if (said !== undefined) lane.result = said;
      else delete lane.result;
    }
    if (r.kind === 'script') {
      lane.result = r.passed ? 'passed' : 'failed';
      lane.failed = !r.passed;
      const input = this.core.effects.get(e.id)?.input;
      const log = input?.kind === 'script' ? (input.stdout ?? (r.report !== undefined ? input.report : undefined)) : undefined;
      if (log !== undefined) lane.log = log;
    }
  }

  /** What an effect's answer says its instance wrote: each watched file a turn left in place, a script's stdout file, and its report when it gave one. */
  /**
   * A copy's work merged back into the run's branch: its own phase on the copies' timeline. The
   * merge may be asked for inside the copy or by a step that lands several copies' branches at
   * once (they go in order, and a conflict stops the rest); each branch counts for its copy.
   */
  private merged(inst: InstanceId, branches: readonly string[], effect: string, at: string, r: Extract<EngineEvent, { type: 'EffectDone' }>['result']): void {
    const from = this.mergeAsked.get(effect);
    if (from === undefined || r.kind !== 'integrate') return;
    const own = this.scopes.get(parseInst(inst).scope)?.copy;
    const add = (copy: string, ok: boolean) => {
      const list = this.merges.get(copy) ?? [];
      list.push({ from, at, ok });
      this.merges.set(copy, list);
    };
    const seen = new Set<string>();
    for (const b of branches) {
      const ok = r.ok || b !== r.branch;
      const copy = this.branchCopy.get(b) ?? own;
      if (copy !== undefined && !seen.has(copy)) {
        seen.add(copy);
        add(copy, ok);
      }
      if (!ok) return;
    }
  }

  /** A turn's stderr, kept on its instance's record for this try (the last turn's wins); a new try's record starts without it. */
  private keepStderr(id: string, r: Extract<EngineEvent, { type: 'EffectDone' }>['result']): void {
    const input = this.core.effects.get(id)?.input;
    if (input?.kind !== 'turn' || r.kind !== 'turn') return;
    // a turn runs only in a try that InstanceReady opened, so its record is there
    const rec = need(this.insts.get(input.inst), `The instance ${input.inst} of a turn`);
    if (r.stderr === undefined) delete rec.stderr;
    else rec.stderr = r.stderr;
  }

  private heldBy(inst: InstanceId): Held {
    let h = this.held.get(inst);
    if (!h) {
      room(this.held.size, this.limits.places, 'The instances whose files the view compares');
      this.held.set(inst, (h = { tries: [] }));
    }
    return h;
  }

  private newTry(inst: InstanceId, attempt: number): void {
    const h = this.heldBy(inst);
    room(h.tries.length, this.limits.lanes, `The tries of ${inst}`);
    h.tries.push({ attempt });
  }

  /** What the files held before the step (its first snapshot) and after each try's last turn. */
  private keepHeld(id: string, r: Extract<EngineEvent, { type: 'EffectDone' }>['result']): void {
    const input = this.core.effects.get(id)?.input;
    if (input?.kind === 'snapshot' && r.kind === 'snapshot') {
      const h = this.heldBy(input.inst);
      h.before ??= { ...r.hashes };
    }
    if (input?.kind === 'turn' && r.kind === 'turn') {
      // a turn runs only in a try that InstanceReady opened
      const t = need(this.held.get(input.inst)?.tries.at(-1), `The try of ${input.inst} a turn ran in`);
      t.after = { ...r.hashes };
    }
  }

  /**
   * The outputs whose content the last try left as it was: since before the step (no `since`), or
   * since the earliest try in an unbroken run of tries that left it the same.
   */
  private unchangedOf(inst: InstanceId, outs: readonly string[]): Array<{ path: string; since?: number }> {
    const h = this.held.get(inst);
    const done = h ? h.tries.filter((t) => t.after !== undefined) : [];
    const last = done.at(-1);
    if (!h || !last) return [];
    const found: Array<{ path: string; since?: number }> = [];
    for (const path of outs) {
      const now = last.after?.[path] ?? null;
      if (now === null) continue;
      let i = done.length - 1;
      while (i > 0 && (done[i - 1]?.after?.[path] ?? null) === now) i--;
      const first = done[i];
      if (i === 0 && (h.before?.[path] ?? null) === now) found.push({ path });
      else if (first && first !== last) found.push({ path, since: first.attempt });
    }
    return found;
  }

  private wrote(id: string, r: Extract<EngineEvent, { type: 'EffectDone' }>['result']): void {
    const input = this.core.effects.get(id)?.input;
    if (input?.kind !== 'turn' && input?.kind !== 'script') return;
    const paths = input.kind === 'turn' && r.kind === 'turn' ? Object.keys(r.hashes).filter((p) => r.hashes[p] !== null) : input.kind === 'script' && r.kind === 'script' ? [...(input.stdout !== undefined ? [input.stdout] : []), ...(r.report !== undefined && input.report !== undefined ? [input.report] : [])] : [];
    if (!paths.length) return;
    let set = this.made.get(input.inst);
    if (!set) {
      room(this.made.size, this.limits.places, 'The instances that wrote files');
      this.made.set(input.inst, (set = new Set()));
    }
    for (const p of paths) set.add(p);
  }

  private putTurn(lane: LaneRec, effect: string, t: RawTokens): void {
    if (!lane.turns.has(effect)) room(lane.turns.size, this.limits.turns, `The turns of lane ${lane.id}`);
    lane.turns.set(effect, t);
  }

  private progress(e: Extract<EngineEvent, { type: 'EffectProgress' }>): void {
    const lane = this.laneOfEffect(e.id);
    const p = e.progress;
    const by = lane ? { lane: lane.id } : {};
    if (lane) {
      lane.seenAt = e.at;
      lane.lastAt = e.at;
    }
    switch (p.kind) {
      case 'text': {
        const kind = p.thought === true ? 'thought' : 'text';
        const last = this.lines.at(-1);
        if (last && this.merge?.effect === e.id && this.merge.kind === kind) {
          last.text += p.text;
          return;
        }
        this.push({ at: e.at, kind, text: p.text, ...by });
        this.merge = { effect: e.id, kind };
        return;
      }
      case 'tool': {
        if (lane) lane.now = p.name;
        // a call reported from its start (engine 1.1) is one line, updated in place as it goes (ADR-0051)
        const key = p.call !== undefined ? `${e.id}\u0000${p.call}` : undefined;
        const open = key !== undefined ? this.calls.get(key) : undefined;
        const running = p.status === 'pending' || p.status === 'running';
        const ok = p.ok ?? (p.status === 'completed' ? true : p.status === 'failed' ? false : undefined);
        const line: TranscriptLine = open ?? { at: e.at, kind: 'tool', text: p.name, ...by };
        line.text = p.name;
        // what the latest report shows, and nothing an earlier report showed that this one does not
        if (p.tool !== undefined) line.tool = p.tool;
        else delete line.tool;
        if (p.act !== undefined) line.act = p.act;
        else delete line.act;
        if (p.error !== undefined) line.error = p.error;
        else delete line.error;
        if (p.paths !== undefined) line.paths = [...p.paths];
        else delete line.paths;
        if (ok !== undefined) line.ok = ok;
        if (running) line.running = true;
        else {
          delete line.running;
          if (open !== undefined) line.endedAt = e.at;
        }
        if (open === undefined) {
          if (lane) lane.tools++;
          this.push(line);
        }
        if (key !== undefined && running && open === undefined) {
          room(this.calls.size, this.limits.places, 'The tool calls still running');
          this.calls.set(key, line);
        } else if (key !== undefined && !running) this.calls.delete(key);
        return;
      }
      case 'notice':
        this.push({ at: e.at, kind: 'notice', text: p.text, ...by });
        return;
      case 'usage':
        if (lane && p.tokens) this.putTurn(lane, e.id, p.tokens);
        if (lane && p.used !== undefined && p.size !== undefined) lane.context = { used: p.used, size: p.size };
        return;
      case 'plan':
        if (lane) lane.plan = p.entries.map((x) => ({ text: x.content, state: PLAN_STATE[x.status] ?? 'pending' }));
        return;
      case 'permission': {
        const ef = this.core.effects.get(e.id);
        const inst = need(ef?.inst, `The step of the effect ${e.id}`);
        this.putItem(p.item, { seq: e.seq, inst }, {
          id: p.item,
          rid: this.runId(),
          kind: 'permission',
          key: this.keyOf(inst),
          at: this.refOf(inst),
          step: this.stepName(inst),
          asks: ef?.input.kind === 'turn' ? ef.input.agent : this.stepName(inst),
          question: `Allow ${p.title}?`,
          ...(lane ? { lane: lane.id } : {}),
          answers: p.options.map((x) => ({ id: x.id, label: x.label, ...(x.kind !== undefined ? { kind: x.kind } : {}) })),
          show: [],
          tool: { title: p.title, ...(p.detail !== undefined ? { detail: p.detail } : {}) },
          since: e.at,
        });
        return;
      }
      case 'session':
        return;
    }
  }

  /* ─────────── what is asked of the person ─────────── */

  private asked(e: Extract<EngineEvent, { type: 'AskedPerson' }>): void {
    const step = this.stepOf(e.inst);
    const lane = this.currentLane(e.inst)?.id;
    const base = { id: e.item, rid: this.runId(), key: this.keyOf(e.inst), at: this.refOf(e.inst), step: this.stepName(e.inst), question: e.question, show: shown(e.show), since: e.at };
    if (e.kind === 'question') {
      // one action, Answer: the person's words go back to the agent that asked (ADR-0051, runs (r))
      this.putItem(e.item, e, { ...base, kind: 'question', asks: step.kind === 'agent' ? step.agent : base.step, ...(lane !== undefined ? { lane } : {}), answers: [{ id: REPLY, label: ANSWER_LABEL, needsComment: true }] });
    } else {
      const answers = e.answers.map((a): AnswerOption => {
        const c = step.kind === 'gate' ? this.consequence(e.inst, step.routes[a]) : undefined;
        return { id: a, label: answerLabel(a), ...(e.commentOn.includes(a) ? { needsComment: true } : {}), ...(c !== undefined ? { consequence: c } : {}) };
      });
      const ask = step.kind === 'gate' && step.ask !== undefined && step.ask.trim() !== '' ? step.ask : undefined;
      this.putItem(e.item, e, { ...base, kind: 'gate', ...(ask !== undefined ? { asks: ask } : {}), answers });
    }
    this.milestone(e.at, 'wait', e.inst, [e.kind, e.question]);
  }

  /** What a gate answer does next, from its route and how often its loop went back. */
  private consequence(inst: InstanceId, route: Extract<PlanStep, { kind: 'gate' }>['routes'][string] | undefined): string | undefined {
    if (!route || 'go' in route) return undefined;
    if ('halt' in route) return 'The run halts here';
    const scope = parseInst(inst).scope;
    const l = route.loop;
    const to = this.stepName(instId(scope, l.to));
    const count = this.core.loops.get(`${scope}|${l.key}`) ?? 0;
    if (count < l.max) return `Back to ${to} · try ${String(count + 1)} of ${String(l.max)}`;
    return l.exhausted === 'halt' ? `Back to ${to} · no tries left: the run halts` : `No tries left: on to ${this.stepName(instId(scope, l.exhausted))}`;
  }

  private answered(e: Extract<EngineEvent, { type: 'Answered' }>): void {
    const it = need(this.items.get(e.item), `The item ${e.item}`);
    const by = this.byOf(e.by);
    if (it.item.kind === 'question') {
      it.answered = { answer: REPLY, label: ANSWER_LABEL, comment: e.comment ?? e.answer, at: e.at, by };
      return;
    }
    const label = it.item.answers.find((a) => a.id === e.answer)?.label ?? answerLabel(e.answer);
    it.answered = { answer: e.answer, label, ...(e.comment !== undefined ? { comment: e.comment } : {}), at: e.at, by };
    if (it.item.kind === 'gate') this.milestone(e.at, 'gate', need(it.inst, `The step of ${e.item}`), [e.answer, ...(e.comment !== undefined ? [e.comment] : [])]);
  }

  /** Who answered, as the viewer reads it. */
  private byOf(by: string | undefined): 'you' | 'elsewhere' {
    return by !== undefined && by === this.o.viewer ? 'you' : 'elsewhere';
  }

  /** The run given up: what still waited on the person was answered by giving it up. */
  private abandoned(e: Extract<EngineEvent, { type: 'RunEnded' }>): void {
    for (const [id, it] of this.items)
      if (this.itemState(id, it) === 'open') it.answered = { answer: HALT_ABANDON, label: 'Abandon', ...(e.why !== undefined ? { comment: e.why } : {}), at: e.at, by: this.byOf(e.by) };
  }

  private putItem(id: string, at: { seq: number; inst: InstanceId | undefined }, item: ItemRec['item']): void {
    room(this.items.size, this.limits.items, 'The items of the run');
    this.items.set(id, { seq: at.seq, inst: at.inst, item });
  }

  /** Open: not answered, and the engine still waits on it. Expired: neither answered nor waited on. */
  private itemState(id: string, it: ItemRec): 'open' | 'answered' | 'expired' {
    if (it.answered) return 'answered';
    // the run's own halt waits until the person answers it, or gives the run up (ADR-0051 amendment 2)
    if (it.item.kind === 'halt') {
      if (it.inst === undefined) return this.core.runHalt?.id === id ? 'open' : 'expired';
      return this.haltOf.get(it.inst) === id && this.core.insts.get(it.inst)?.status === 'halted' ? 'open' : 'expired';
    }
    // the engine marks what nobody can answer any more as answered by itself
    return this.core.items.get(id)?.answered ? 'expired' : 'open';
  }

  /* ─────────── names and keys ─────────── */

  private runId(): string {
    return this.core.runId;
  }

  private plan(): RunPlanContract {
    return need(this.started, 'RunStarted').plan;
  }

  private wf(id: string): PlanWf {
    return need(this.plan().workflows[id], `The workflow ${id} of the plan`);
  }

  private stepOf(inst: InstanceId): PlanStep {
    const p = parseInst(inst);
    const sc = need(this.scopes.get(p.scope), `The scope ${p.scope}`);
    return need(this.wf(sc.workflow).steps[p.step], `The step ${p.step} of ${sc.workflow}`);
  }

  private stepName(inst: InstanceId): string {
    return label(inst, this.stepOf(inst).name);
  }

  /** The schema's key of an instance: `<wf>.<step>[.<n>]`, with the copy's id after the workflow inside a copy (`<wf>.<copy>.<step>`). */
  private keyOf(inst: InstanceId): string {
    const p = parseInst(inst);
    const sc = need(this.scopes.get(p.scope), `The scope ${p.scope}`);
    return `${sc.workflow}${sc.copy !== undefined ? `.${sc.copy}` : ''}.${p.step}${p.n !== undefined ? `.${String(p.n)}` : ''}`;
  }

  /** Where an instance is, by ids (ADR-0051 item 4): its workflow, its step, the copy it is in, its item, its try. Links name these, never a position. */
  private refOf(inst: InstanceId): StepRef {
    const p = parseInst(inst);
    const sc = need(this.scopes.get(p.scope), `The scope ${p.scope}`);
    const attempt = this.core.insts.get(inst)?.attempt;
    return { workflow: sc.workflow, step: p.step, ...(sc.copy !== undefined ? { copy: sc.copy } : {}), ...(p.n !== undefined ? { n: p.n } : {}), ...(attempt !== undefined ? { attempt } : {}) };
  }

  /** A way on from a halt as its button says it: what it does next, and whether it takes the note. */
  private wayOn(st: InstState, w: HaltOption): AnswerOption {
    const h = need(st.halt, `The halt of ${st.id}`);
    const step = this.stepName(st.id);
    if (w.action === HALT_REBRANCH) {
      const off = h.offBranch;
      const left = off?.on !== undefined ? `; ${off.on} is left as it is` : '';
      // a step's own worktree is put back on its own branch, not the run's (FLOW-133)
      if (off !== undefined && off.expected !== this.core.place?.branch) {
        return { id: HALT_REBRANCH, label: `Put the worktree back on its branch and run ${step} again`, consequence: `Switches ${step}'s worktree back to ${off.expected} (never forced${left}), then runs ${step} again from the start` };
      }
      return { id: HALT_REBRANCH, label: `Put the checkout back on the run branch and run ${step} again`, consequence: `Switches the checkout back to ${off?.expected ?? 'its branch'} (never forced${left}), then runs ${step} again from the start` };
    }
    if (w.action === HALT_NEW_WORKTREE) {
      const on = h.offBranch?.on !== undefined ? `on ${h.offBranch.on}, ` : '';
      return { id: HALT_NEW_WORKTREE, label: `Start ${step} again in a new worktree`, consequence: `Leaves try ${String(st.attempt)}'s worktree as it is (${on}with any uncommitted changes, never merged into the run), then runs ${step} again from the start in a new worktree from the run branch`, ...(w.note === 'optional' ? { takesNote: true as const } : {}) };
    }
    if (w.action === HALT_UNTRACK) return { id: HALT_UNTRACK, label: 'Remove them from the branch and continue', consequence: `Commits their removal from ${h.tracked?.branch ?? "the run's branch"} as you (the files stay on disk), then ${step} goes on` };
    const note = w.note === 'required' ? { needsComment: true } : w.note === 'optional' ? { takesNote: true as const } : {};
    if (w.action === HALT_CONTINUE) {
      const p = planStep(this.core, st.id);
      return { id: HALT_CONTINUE, label: 'Continue', consequence: `Tells ${p?.kind === 'agent' ? p.agent : step} your note in its session`, ...note };
    }
    const target = haltTarget(this.core, st, h);
    const to = this.stepName(target);
    const loop = h.loop !== undefined ? this.loopOf(st.id, h.loop) : undefined;
    const consequence =
      loop !== undefined
        ? `Back to ${to} · ${loop.max === 1 ? 'one more try' : `${String(loop.max)} more tries`}`
        : h.kind === 'conflict'
          ? `Does ${to} again on the run branch as it is now`
          : planStep(this.core, target)?.kind === 'agent' && target === st.id
            ? `Runs ${step} again from its brief`
            : `Runs ${step} again`;
    return { id: HALT_RETRY, label: 'Retry', consequence, ...note };
  }

  /** A way on from the run's own halt (ADR-0051 amendment 2): no step works next, so none takes a note. */
  private runWayOn(h: RunHalt, w: HaltOption): AnswerOption {
    if (w.action === HALT_REBRANCH) {
      const off = need(h.offBranch, `The branch of ${h.id}`);
      const left = off.on !== undefined ? `; ${off.on} is left as it is` : '';
      return { id: HALT_REBRANCH, label: 'Put the checkout back on the run branch and read it again', consequence: `Switches the checkout back to ${off.expected} (never forced${left}), then reads what the run left and ends the run` };
    }
    return { id: HALT_RETRY, label: 'Retry', consequence: "Reads what the run left in its checkout again, then ends the run" };
  }

  private loopOf(inst: InstanceId, scopedKey: string): { to: string; max: number } | undefined {
    const key = scopedKey.slice(scopedKey.indexOf('|') + 1);
    const st = this.stepOf(inst);
    const routes = st.kind === 'gate' ? Object.values(st.routes) : st.kind === 'script' || st.kind === 'check' ? [st.pass, st.fail] : [];
    for (const r of routes) if ('loop' in r && r.loop.key === key) return { to: r.loop.to, max: r.loop.max };
    return undefined;
  }

  private failedScript(inst: InstanceId): boolean {
    const st = this.core.insts.get(inst);
    return st?.last?.kind === 'script' && !st.last.passed;
  }

  private milestone(at: string, verb: string, inst: InstanceId, fields: string[]): void {
    const key = this.keyOf(inst);
    const words = [verb, key, ...fields].map((a) => (/^[\w./:=,#-]+$/.test(a) ? a : `"${a.replace(/"/g, "'")}"`)).join(' ');
    this.push({ at, kind: 'milestone', text: words, verb, key, ...(fields.length ? { fields } : {}), ok: true });
  }

  /** Calls whose effect ended (or every call, with no effect) stop running: how they ended was not reported. */
  private closeCalls(at: string, effect?: string): void {
    for (const [key, line] of this.calls) {
      if (effect !== undefined && !key.startsWith(`${effect}\u0000`)) continue;
      delete line.running;
      line.endedAt = at;
      this.calls.delete(key);
    }
  }

  private push(line: TranscriptLine): void {
    room(this.lines.length, this.limits.lines, 'The transcript of the run');
    this.lines.push(line);
    this.merge = undefined;
  }

  /* ─────────── the view ─────────── */

  private check(): void {
    if (this.broken) throw new RunViewFault('broken', `an earlier event broke this view (${this.broken.message})`);
    if (!this.started) throw new RunViewFault('unplaceable', 'The run has not started: no RunStarted was folded.');
  }

  /** The run as the run list shows it. */
  summary(): RunSummary {
    this.check();
    return this.summaryOf(this.stepRows().steps, this.itemList());
  }

  /** The engine instance a lane works for (where the `message` command goes); undefined for no such lane. */
  instOfLane(laneId: string): InstanceId | undefined {
    return this.lanes.get(laneId)?.inst;
  }

  /** The instances whose turn is in flight now, in the order their turns were asked for: a message with no lane goes to the first. */
  working(): InstanceId[] {
    this.check();
    const out: InstanceId[] = [];
    // a stopped or finished run takes no words
    if (this.core.stopped || this.core.ended || this.core.faulted !== undefined) return out;
    for (const ef of inFlight(this.core)) if (ef.input.kind === 'turn' && ef.inst !== undefined && !out.includes(ef.inst)) out.push(ef.inst);
    return out;
  }

  /**
   * The engine command a person's answer on an item becomes: a gate's, question's or permission's
   * answer is `answer`; a halt's way on is `resumeHalt` (ADR-0051: the halt's id, the action, the
   * comment as its note), its Abandon is `abandon` (the comment as why). Undefined for an item the
   * run never had, an answer the item does not offer, or an Abandon with no reason.
   */
  commandFor(itemId: string, answerId: string, comment?: string, author?: { name: string; email: string }): EngineCommandFor | undefined {
    this.check();
    const it = this.items.get(itemId);
    if (!it) return undefined;
    const said = comment !== undefined ? { comment } : {};
    switch (it.item.kind) {
      case 'halt':
        // the person's commit that takes the run files off the branch: by them, as their repository or they name them
        if (answerId === HALT_UNTRACK) return this.haltWays.get(itemId)?.some((w) => w.action === HALT_UNTRACK) === true ? { type: 'resumeHalt', body: { halt: itemId, action: HALT_UNTRACK, ...(author !== undefined ? { author } : {}) } } : undefined;
        // the checkout back on its branch, then the step again: no note, no author (ADR-0049 amendment 3)
        if (answerId === HALT_REBRANCH) return this.haltWays.get(itemId)?.some((w) => w.action === HALT_REBRANCH) === true ? { type: 'resumeHalt', body: { halt: itemId, action: HALT_REBRANCH } } : undefined;
        if (answerId === HALT_RETRY || answerId === HALT_CONTINUE || answerId === HALT_NEW_WORKTREE) {
          // the same rule the engine holds: a way that takes no note gets none, one that needs a note has one
          const way = this.haltWays.get(itemId)?.find((w) => w.action === answerId);
          if (way === undefined) return undefined;
          const written = comment !== undefined && comment.trim() !== '' ? comment : undefined;
          if (way.note === 'required' && written === undefined) return undefined;
          const note = written !== undefined && way.note !== 'none' ? { note: written } : {};
          return { type: 'resumeHalt', body: { halt: itemId, action: answerId, ...note } };
        }
        if (answerId === HALT_ABANDON && comment !== undefined && comment.trim() !== '') return { type: 'abandon', body: { why: comment } };
        return undefined;
      case 'question':
        return { type: 'answer', body: { item: itemId, answer: answerId, ...said } };
      case 'gate':
      case 'permission':
        return it.item.answers.some((a) => a.id === answerId) ? { type: 'answer', body: { item: itemId, answer: answerId, ...said } } : undefined;
    }
  }

  /** The run page: the run with its steps, lanes and items, and its transcript. */
  view(): { run: RunView; lines: TranscriptLine[] } {
    this.check();
    const { steps, copies } = this.stepRows();
    const items = this.itemList();
    const summary = this.summaryOf(steps, items);
    const finished = summary.state === 'done' || summary.state === 'failed' || summary.state === 'cancelled' || summary.state === 'abandoned';
    const turning = !finished && !this.core.stopped && inFlight(this.core).some((ef) => ef.input.kind === 'turn');
    const request = this.request();
    const run: RunView = {
      ...summary,
      steps,
      lanes: this.laneList(),
      items: items.map((x) => x.item),
      ...(request !== undefined ? { request } : {}),
      files: [],
      ...(this.lastAt !== undefined ? { lastEventAt: this.lastAt } : {}),
      ...(turning ? { answersNow: true } : {}),
      ...(copies.length ? { copies } : {}),
      names: this.names(),
    };
    const controls = this.controlList();
    if (controls.length) run.controls = controls;
    return { run, lines: this.lines.map((l) => ({ ...l, ...(l.paths ? { paths: [...l.paths] } : {}), ...(l.fields ? { fields: [...l.fields] } : {}) })) };
  }

  /** A run control in words, as the run page and its timeline say it (ADR-0060). */
  private controlText(c: ControlChange): string {
    switch (c.what) {
      case 'cap': {
        const where = c.step !== undefined ? ` in ${this.blockName(c.step)}` : '';
        return c.at === null ? `No cap${where}` : `At most ${String(c.at)} at once${where}`;
      }
      case 'pause':
        return c.paused ? 'New starts paused' : 'New starts resumed';
      case 'hold':
        return `${this.copyName(c.copy)} ${c.held ? 'held' : 'released'}`;
      case 'priority':
        return `Priority ${c.priority}`;
    }
  }

  /** A block by its key, `<wf>.<step>`, as the plan names it. */
  private blockName(key: string): string {
    const [wf, id] = key.split('.');
    return (wf !== undefined && id !== undefined ? this.plan().workflows[wf]?.steps[id]?.name : undefined) ?? key;
  }

  /** A held copy in words: an item of a step (`main:a#2`), or the scope a copy opened (`main/c#2`), by the copy's own place. */
  private copyName(copy: string): string {
    const at = this.core.scopes.has(copy) ? openerOf(copy) : copy;
    return at !== undefined && this.core.insts.has(at) ? this.stepName(at) : copy;
  }

  /** The controls in force, each with the control that set it, to undo it by (ADR-0060). */
  private controlList(): RunControlView[] {
    const k = this.core.controls;
    const now: ControlChange[] = [
      ...(k.cap !== undefined ? [{ what: 'cap' as const, at: k.cap }] : []),
      ...[...k.stepCaps].map(([step, at]) => ({ what: 'cap' as const, step, at })),
      ...(k.paused ? [{ what: 'pause' as const, paused: true }] : []),
      ...[...k.held].map((copy) => ({ what: 'hold' as const, copy, held: true })),
      ...(k.priority !== 'normal' ? [{ what: 'priority' as const, priority: k.priority }] : []),
    ];
    const sets = [...this.core.controlled.values()];
    return now.map((c) => {
      const setting = controlSetting(c);
      // only a RunControlled moves a control off its default, so one in force was set by one
      const last: ControlSet = need(sets.filter((x) => controlSetting(x.change) === setting).at(-1), `The control that set ${setting}`);
      const undoable = last.undoes === undefined && last.undoneBy === undefined && last.replacedBy === undefined;
      return { setting, text: this.controlText(c), at: last.at, ...(last.by !== undefined ? { by: last.by } : {}), ...(last.via !== undefined ? { via: last.via } : {}), ...(undoable ? { undo: last.seq } : {}) };
    });
  }

  /** Every block's name as the plan gave it, `<wf>.<step>`, in every workflow of the plan. */
  private names(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [wf, w] of Object.entries(this.plan().workflows)) for (const [id, p] of Object.entries(w.steps)) out[`${wf}.${id}`] = p.name;
    return out;
  }

  private request(): string | undefined {
    return Object.values(this.core.inputs).find((v) => v.trim() !== '');
  }

  private summaryOf(steps: StepRow[], items: Array<{ item: NeedsItem; open: boolean }>): RunSummary {
    const started = need(this.started, 'RunStarted');
    const root = this.wf(this.core.workflow);
    const open = items.filter((x) => x.open);
    const halt = open.find((x) => x.item.kind === 'halt');
    // the engine's own status, worked out where the engine API works it out (QA P11-1); the page's words follow from it
    const status = runStatus(this.core);
    const state: RunState =
      status === 'faulted'
        ? 'failed'
        : status === 'ended'
          ? this.core.ended?.result === ABANDONED
            ? 'abandoned'
            : endState(this.core.ended?.result ?? '')
          : status === 'stopped'
            ? 'stopped'
            : open.length
              ? 'needs-you'
              : 'running';
    const finished = state === 'done' || state === 'failed' || state === 'cancelled' || state === 'abandoned';
    const note = this.core.faulted ?? (state === 'abandoned' ? this.core.ended?.why : undefined) ?? (finished ? undefined : halt?.item.question);
    const current = finished ? undefined : steps.find((s) => s.status === 'start')?.name;
    const entry = this.plan().entries.find((x) => x.workflow === this.core.workflow);
    const request = this.request();
    const title = request !== undefined ? firstLine(request) : undefined;
    const tokens = sumTokens([...this.lanes.values()].flatMap((l) => [...l.turns.values()]));
    const place = this.core.place;
    return {
      rid: this.core.runId,
      runId: this.core.runId,
      folder: place?.repo ?? '',
      folderName: place?.repo ?? '',
      command: entry ? `/${entry.command}` : '',
      workflow: root.name,
      ...(place ? { branch: place.branch } : {}),
      state,
      engineStatus: status,
      ...(current !== undefined ? { current } : {}),
      ...(note !== undefined ? { note } : {}),
      startedAt: started.at,
      ...(finished && this.endedAt !== undefined ? { endedAt: this.endedAt } : {}),
      open: finished ? 0 : open.length,
      ...(tokens ? { tokens } : {}),
      project: this.core.project,
      workflowId: this.core.workflow,
      ...(this.core.version !== undefined ? { version: this.core.version } : {}),
      harnessHash: this.core.harness,
      ...(title !== undefined ? { title } : {}),
      ...(this.core.restartOf !== undefined ? { restartOf: this.core.restartOf } : {}),
      ...(this.core.trial !== undefined ? { trial: { ...this.core.trial } } : {}),
      ...(this.core.continues !== undefined ? { continues: this.core.continues.run } : {}),
      ...(finished ? this.uncommitted() : {}),
      driver: 'engine',
    };
  }

  /** Newest first, open ones first. */
  private itemList(): Array<{ item: NeedsItem; open: boolean }> {
    const out: Array<{ item: NeedsItem; open: boolean; seq: number }> = [];
    for (const [id, it] of this.items) {
      const s = this.itemState(id, it);
      out.push({ item: { ...it.item, answers: it.item.answers.map((a) => ({ ...a })), show: it.item.show.map((x) => ({ ...x })), ...(it.answered ? { answered: { ...it.answered } } : {}), ...(s === 'expired' ? { expired: true as const } : {}) }, open: s === 'open', seq: it.seq });
    }
    out.sort((a, b) => Number(b.open) - Number(a.open) || b.item.since.localeCompare(a.item.since) || b.seq - a.seq);
    return out.map(({ item, open }) => ({ item, open }));
  }

  /**
   * What the engine's last reading of the checkout found uncommitted (ADR-0048 item 6), the author
   * a commit would take from the repository's own settings, and the last commit a person made of
   * it. A commit asked as an effect (logs before engine/1.9) that is not done yet is `committing`.
   */
  private uncommitted(): Pick<RunSummary, 'uncommitted' | 'committed'> {
    const read = this.core.work;
    const facts = this.committedBy;
    const committed = facts.at(-1);
    const out: Pick<RunSummary, 'uncommitted' | 'committed'> = committed !== undefined ? { committed: { ...committed } } : {};
    if (read === undefined || read.dirty === 0) return out;
    const committing = [...this.core.effects.values()].some((e) => e.input.kind === 'work' && e.input.commit !== undefined && e.result === undefined && e.error === undefined && !e.abandoned);
    return { ...out, uncommitted: { n: read.dirty, files: [...(read.files ?? [])], ...(read.author !== undefined ? { author: { ...read.author } } : {}), ...(committing ? { committing: true as const } : {}) } };
  }

  /** Oldest first. */
  private laneList(): Lane[] {
    // the steps an open question or permission waits on, found once for every lane
    const asking = new Set<InstanceId>();
    for (const [id, it] of this.items) if (it.item.kind !== 'halt' && this.itemState(id, it) === 'open') asking.add(need(it.inst, `The step of ${id}`));
    return [...this.lanes.values()].map((l) => this.lane(l, asking));
  }

  private lane(l: LaneRec, asking: ReadonlySet<InstanceId>): Lane {
    const st = this.core.insts.get(l.inst);
    const current = st?.attempt === l.attempt;
    const live = this.core.ended === undefined && this.core.faulted === undefined;
    // the current try, while the run is live, is what the one table says of its step (a halt needs
    // you, never failed); an earlier try, or any once the run is over, ended: failed only when its worker failed
    const shown = current && live ? SHOWN[st.status].lane : undefined;
    const state: Lane['state'] = current && live && asking.has(l.inst) ? 'waiting' : (shown ?? (l.failed ? 'failed' : 'done'));
    const tokens = sumTokens(l.turns.values());
    return {
      id: l.id,
      key: l.key,
      at: { ...this.refOf(l.inst), attempt: l.attempt },
      kind: l.kind,
      who: l.who,
      ...(l.title !== undefined ? { title: l.title } : {}),
      ...(l.now !== undefined ? { now: l.now } : {}),
      state,
      startedAt: l.startedAt,
      ...(state === 'done' || state === 'failed' ? { endedAt: l.lastAt } : {}),
      ...(l.seenAt !== undefined ? { seenAt: l.seenAt } : {}),
      ...(l.kind === 'agent' ? { tools: l.tools } : {}),
      ...(l.result !== undefined ? { result: l.result } : {}),
      ...(l.copy !== undefined ? { copy: l.copy } : {}),
      ...(l.log !== undefined ? { log: l.log } : {}),
      ...(l.plan ? { plan: l.plan.map((x) => ({ ...x })) } : {}),
      ...(tokens ? { tokens } : {}),
      ...(l.context ? { context: { ...l.context } } : {}),
    };
  }

  /* ─────────── steps and copies ─────────── */

  private stepRows(): { steps: StepRow[]; copies: CopySet[] } {
    const steps: StepRow[] = [];
    const copies: CopySet[] = [];
    this.walk(this.core.workflow, this.core.workflow, 0, steps, copies, new Set());
    return { steps, copies };
  }

  /**
   * One row per step of a workflow in stage order, items and copies under theirs, a nested workflow
   * run in place indented under its block (each workflow once, as the earlier pages drew it).
   */
  private walk(wfId: string, scope: ScopeId, depth: number, out: StepRow[], copies: CopySet[], seen: Set<string>): void {
    if (seen.has(wfId)) return;
    seen.add(wfId);
    const wf = this.wf(wfId);
    const copy = this.scopes.get(scope)?.copy;
    for (const id of wf.stages.flat()) {
      const p = need(wf.steps[id], `The step ${id} of ${wfId}`);
      const inst = instId(scope, id);
      const key = `${wfId}.${id}`;
      const row = this.row(p, inst, key, depth, outputsOf(p), copy);
      out.push(row);
      const numbered = (p.kind === 'agent' && p.items !== undefined) || (p.kind === 'workflow' && p.copies !== undefined);
      if (numbered) {
        const rows = this.numbered(scope, id).map((n) => {
          const sub = instId(scope, id, n);
          const line = this.insts.get(sub)?.line;
          const r = this.row({ ...p, name: `${p.name} · ${line !== undefined && itemTitle(line) ? short(itemTitle(line)) : String(n)}` }, sub, `${key}.${String(n)}`, depth + 1, p.kind === 'agent' ? outputsOf(p) : [], copy, n, 'item');
          // a copy whose own step halted waits on the person, whatever the copy's own mark says
          return p.kind === 'workflow' && r.status !== 'done' && this.haltedWithin(childScope(inst, n)) ? { ...r, status: 'blocked' as const } : r;
        });
        out.push(...rows);
        const open = rows.filter((r) => r.status !== 'done');
        if (p.kind === 'workflow' && open.length && open.every((r) => r.status === 'blocked') && row.status !== 'done') row.status = 'blocked';
      }
      if (p.kind === 'workflow' && p.copies !== undefined) copies.push({ key, workflow: p.workflow, passes: this.passesOf(inst) });
      else if (p.kind === 'workflow') this.walk(p.workflow, childScope(inst), depth + 1, out, copies, seen);
    }
  }

  private row(p: PlanStep, inst: InstanceId, key: string, depth: number, outputs: string[], copy: string | undefined, n?: number, kind?: string): StepRow {
    const st = this.core.insts.get(inst);
    const back = st ? undefined : this.rejected.get(inst);
    if (back) {
      const rec = this.insts.get(inst);
      return { key, name: p.name, kind: kind ?? p.kind, depth, status: 'rejected', ...(rec?.startedAt !== undefined ? { startedAt: rec.startedAt } : {}), endedAt: back.at, gate: { decision: back.decision, ...(back.comment !== undefined ? { comment: back.comment } : {}) } };
    }
    // a trigger fired when its scope opened: the engine records nothing more for it
    const opened = !st && p.kind === 'trigger' && this.core.scopes.has(parseInst(inst).scope) ? this.scopes.get(parseInst(inst).scope)?.at : undefined;
    if (opened !== undefined) return { key, name: p.name, kind: kind ?? p.kind, depth, status: 'done', startedAt: opened, endedAt: opened };
    // the step that decided a jump (an answered gate, a failed check) finished: done or failed, never skipped
    const status = st?.status === 'skipped' && this.jumpedFrom.has(inst) ? (this.failedScript(inst) ? 'failed' : 'done') : statusOf(st, this.failedScript(inst));
    // a run that ended (abandoned, failed, done) or faulted waits on nobody, whatever its steps' marks say
    const over = this.core.ended !== undefined || this.core.faulted !== undefined;
    const waiting = !over && st !== undefined && SHOWN[st.status].needsYou;
    const rec = this.insts.get(inst);
    const tries = this.tries.get(inst);
    const outs = outputPaths(outputs, { run: this.core.runId, ...(n !== undefined ? { item: n } : {}), ...(copy !== undefined ? { copy } : {}) });
    const wrote = this.made.get(inst);
    const made = wrote ? outs.filter((o) => wrote.has(o)) : [];
    const same = this.unchangedOf(inst, made);
    return {
      key,
      name: p.name,
      kind: kind ?? p.kind,
      depth,
      ...(status !== undefined ? { status } : {}),
      ...(waiting ? { waiting: true as const } : {}),
      ...(status !== undefined && rec?.startedAt !== undefined ? { startedAt: rec.startedAt } : {}),
      ...(status !== undefined && status !== 'start' && rec?.endedAt !== undefined ? { endedAt: rec.endedAt } : {}),
      ...(tries && status !== 'done' ? { tries: { ...tries } } : {}),
      ...(st?.answer ? { gate: { decision: st.answer.answer, ...(st.answer.comment !== undefined ? { comment: st.answer.comment } : {}) } } : {}),
      ...(outs.length ? { outputs: outs } : {}),
      ...(made.length ? { made } : {}),
      ...(same.length ? { unchanged: same } : {}),
    };
  }

  /** The item or copy numbers of a step in a scope, as the engine holds them now. */
  private numbered(scope: ScopeId, step: string): number[] {
    const ns: number[] = [];
    for (const id of this.core.inScope.get(scope) ?? []) {
      const p = parseInst(id);
      if (p.step === step && p.n !== undefined) ns.push(p.n);
    }
    return ns.sort((a, b) => a - b);
  }

  /** Whether anything in a scope, or a scope under it, is halted. */
  private haltedWithin(root: ScopeId): boolean {
    const todo = [root];
    for (let sc = todo.pop(); sc !== undefined; sc = todo.pop()) {
      for (const id of this.core.inScope.get(sc) ?? []) if (this.core.insts.get(id)?.status === 'halted') return true;
      for (const k of this.core.kids.get(sc) ?? []) todo.push(k);
    }
    return false;
  }

  private passesOf(block: InstanceId): CopyPass[] {
    return (this.passes.get(block) ?? []).map((pass) => ({ n: pass.n, startedAt: pass.startedAt, copies: this.passLive(pass) ? this.copyRows(pass) : (pass.frozen ?? []) }));
  }

  /** The copies of a live pass, each with the nested workflow's rows as the copy sees them. */
  private copyRows(pass: PassRec): CopyRow[] {
    const p = parseInst(pass.block);
    const step = this.stepOf(pass.block);
    const wfId = step.kind === 'workflow' ? step.workflow : '';
    return [...new Set(pass.copies)]
      .sort((a, b) => a - b)
      .map((n) => {
        const place = instId(p.scope, p.step, n);
        const rec = this.insts.get(place);
        const scope = childScope(pass.block, n);
        const steps: StepRow[] = [];
        const inner: CopySet[] = [];
        this.walk(wfId, scope, 0, steps, inner, new Set());
        const st = this.core.insts.get(place);
        let status = statusOf(st, false);
        if (status !== 'done' && status !== undefined && this.haltedWithin(scope)) status = 'blocked';
        const { label: lbl, title } = copyLabel(rec?.line, String(n));
        const cid = this.scopes.get(scope)?.copy;
        // this copy's merges: those since it began (a later pass reuses the copy's id)
        const merged = (cid !== undefined ? (this.merges.get(cid) ?? []) : []).filter((m) => rec?.startedAt === undefined || m.from >= rec.startedAt);
        return {
          id: String(n),
          label: lbl,
          ...(title !== undefined ? { title } : {}),
          ...(rec?.line !== undefined ? { item: rec.line } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(rec?.startedAt !== undefined ? { startedAt: rec.startedAt } : {}),
          ...(status !== undefined && status !== 'start' && rec?.endedAt !== undefined ? { endedAt: rec.endedAt } : {}),
          steps,
          ...(merged.length ? { merges: merged } : {}),
          ...(inner.length ? { copies: inner } : {}),
        };
      });
  }
}

/** A step's own output paths as the plan names them: an agent's brief outputs, a script's stdout file. */
function outputsOf(p: PlanStep): string[] {
  if (p.kind === 'agent') return p.brief.outputs;
  if ((p.kind === 'script' || p.kind === 'check') && p.stdout !== undefined) return [p.stdout];
  return [];
}

/** The row status of an instance: the one table (`SHOWN`), and a script or check that finished failing (it went on by its fail route) is failed. */
export function statusOf(st: InstState | undefined, scriptFailed: boolean): StepStatus | undefined {
  if (!st) return undefined;
  return st.status === 'done' && scriptFailed ? 'failed' : SHOWN[st.status].step;
}
