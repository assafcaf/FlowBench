/**
 * Review: a look back at what a run did (docs/run-view-spec.md §Review). `ReviewFold` takes the
 * run's engine events one at a time, in seq order, as `RunFold` does, and answers `review()`:
 *
 * - checks: the run held to the plan it is pinned to (stage order, the agent each step names, loop
 *   bounds, gate answers, every platform action done). A check that does not hold is the platform's
 *   problem, never the workflow's;
 * - steps: each of the run's own steps as it ran (tries, time, waits on a person, tokens, models);
 * - notes: what is worth a look, each with its evidence. Observations, never a verdict and never a
 *   proposed change: the workflow is the person's, the platform runs it as written (assaf,
 *   2026-12-02).
 *
 * Generic: it reads only the engine's events and the plan inside RunStarted, so it works for any
 * workflow and any harness. Pure (R7): no clock, no randomness, no I/O.
 */
import { isImportedStart, isSkipped, readEngineEvent, checkRunPlan, type EngineEvent, type InstanceId, type PlanStep, type PlanWf, type RunPlanContract } from '@flowbench/contracts';
import { EngineFault, TERMINAL, apply as applyCore, emptyState, instId, openerOf, parseInst, scopeChain, type RunState as CoreState } from '@flowbench/engine';
import { endState } from './end.js';
import { RunViewFault, VIEW_LIMITS, room } from './fault.js';

/** Where a line of the review points: one of the run's own steps (the root workflow's), and when. */
export interface ReviewRef {
  text: string;
  /** The root workflow's step it is part of (a nested step counts for the block that runs it). */
  step?: string;
  at?: string;
}

export type ReviewCheckId = 'order' | 'agents' | 'loops' | 'gates' | 'platform';

export interface ReviewCheck {
  id: ReviewCheckId;
  ok: boolean;
  text: string;
  /** How many things of this kind were looked at. */
  checked: number;
  issues: ReviewRef[];
  /** Issues past `REVIEW_LIMITS.refs`, counted, not listed. */
  more: number;
}

/** Where a step ended up: `not-reached` when the run never got to it. */
export type ReviewStepState = 'done' | 'skipped' | 'cancelled' | 'halted' | 'unfinished' | 'not-reached';

export interface ReviewStep {
  /** The step's id in the root workflow. */
  id: string;
  name: string;
  kind: PlanStep['kind'];
  state: ReviewStepState;
  /** Times it was made ready (its tries). */
  runs: number;
  /** Time from each start to its end, summed; a stop does not count. */
  ms: number;
  /** Time questions, gates and permissions inside it waited on a person. */
  waitedMs: number;
  /** Tokens in (with cache writes) and out, as the harness reported them; absent when none were. */
  tokens?: number;
  /** Agent turns inside it, nested steps included. */
  turns: number;
  halts: number;
  /** Questions and gates asked inside it. */
  asked: number;
  /** The models its turns reported running on, as the harness names them. */
  models: string[];
}

export type ReviewNoteKind = 'loop' | 'conflict' | 'repeat' | 'tool-errors' | 'tokens' | 'waits' | 'dropped' | 'uncommitted' | 'halt' | 'ended';

export interface ReviewNote {
  id: string;
  kind: ReviewNoteKind;
  title: string;
  refs: ReviewRef[];
}

/** How the run ended, as far as the log says. */
export type ReviewEnd = 'running' | 'stopped' | 'done' | 'failed' | 'cancelled' | 'abandoned' | 'faulted';

export interface RunReview {
  runId: string;
  /** The root workflow's name. */
  workflow: string;
  version?: number;
  end: ReviewEnd;
  /** The run's own end result (`RunEnded.result`), when it ended. */
  result?: string;
  startedAt: string;
  /** The last event's time. */
  lastAt: string;
  /** From the start to the end (or the last event), less the time it was stopped. */
  ms: number;
  waitedMs: number;
  tokens?: number;
  checks: ReviewCheck[];
  steps: ReviewStep[];
  notes: ReviewNote[];
}

/**
 * Bounds of what a review lists (R5). Every map it keeps grows by at most one entry per event, so
 * the event bound (V1) bounds them; a list it shows names how many it left out (`more`, "+n").
 */
export const REVIEW_LIMITS = {
  /** Events folded into one review, as the view's (V1). */
  events: VIEW_LIMITS.events,
  /** Lines of evidence under one check or note. */
  refs: 8,
  /** Notes of one kind that each stand alone (halts, repeated questions, failing tools). */
  perKind: 5,
} as const;

/** A loop back counts as "went round" from this many times. */
const LOOP_NOTE = 2;
/** The same tool failing this often is worth a look. */
const TOOL_NOTE = 3;
/** One step's share of the run's tokens worth a look (more than), among at least this many steps that used any. */
const TOKEN_SHARE = 0.5;
const TOKEN_STEPS = 3;
/** Waiting on a person worth a look: at least this long, and at least this share of the run. */
const WAIT_MS = 5 * 60_000;
const WAIT_SHARE = 0.25;

const ms = (iso: string): number => Date.parse(iso);
const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim();
const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${String(n)} times`);
const plural = (n: number, one: string, many = `${one}s`): string => `${String(n)} ${n === 1 ? one : many}`;
/** Tokens as the run page counts them: in (with cache writes) and out. */
/** Every token a turn spent as its harness reported it: new input, cache writes, cache reads and output (runs (k), ADR-0051). */
const spent = (t: { input: number; output: number; cacheRead?: number | undefined; cacheWrite?: number | undefined }): number => t.input + (t.cacheWrite ?? 0) + (t.cacheRead ?? 0) + t.output;

export function tokWord(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${String(Math.round(n / 1e3))}k`;
  return String(n);
}

export function durWord(n: number): string {
  const s = Math.round(n / 1000);
  if (s < 60) return `${String(s)} s`;
  const mi = Math.floor(s / 60);
  if (mi < 60) return `${String(mi)} min`;
  const h = Math.floor(mi / 60);
  return `${String(h)} h${mi % 60 ? ` ${String(mi % 60)} min` : ''}`;
}

interface StepRec {
  runs: number;
  ms: number;
  waitedMs: number;
  tokens: number;
  reported: boolean;
  turns: number;
  halts: number;
  asked: number;
  models: Set<string>;
  /** Since when it works now (a start not yet ended). */
  open?: number;
}

interface Asked {
  at: string;
  inst: InstanceId;
  kind: 'gate' | 'question' | 'permission';
  question: string;
  cause?: string;
}

interface LoopRec {
  key: string;
  from: InstanceId;
  to: InstanceId;
  count: number;
  max: number;
  feedback?: string;
  at: string;
  /** Out of tries: halted, or jumped on to the step it names. */
  out?: { at: string; to?: InstanceId };
}

interface ToolRec {
  n: number;
  step?: string;
  who: string;
  error: string;
  at: string;
}

const CHECK_TEXT: Record<ReviewCheckId, string> = {
  order: 'Every step started after the stages before it had finished',
  agents: 'Each agent step was worked by the agent it names',
  loops: 'No loop went round more often than it allows',
  gates: 'Every gate went on only with an answer it offers',
  platform: 'Every action the platform took was carried out',
};

/** A fold of a run's events into its review. One instance per run. */
export class ReviewFold {
  private readonly core: CoreState = emptyState();
  private broken: RunViewFault | undefined;
  private started: { at: string; plan: RunPlanContract; workflow: string; runId: string; version?: number } | undefined;
  private lastAt = '';
  private readonly steps = new Map<string, StepRec>();
  private readonly checks = new Map<ReviewCheckId, { checked: number; issues: ReviewRef[]; more: number }>();
  private readonly asked = new Map<string, Asked>();
  private readonly loops = new Map<string, LoopRec>();
  private readonly effects = new Map<string, { inst?: InstanceId; kind: string; who?: string; model?: string }>();
  private readonly conflicts: ReviewRef[] = [];
  private readonly conflictFiles = new Set<string>();
  private conflictCount = 0;
  private readonly repeats = new Map<string, { n: number; who: string; question: string; step?: string; at: string }>();
  private readonly tools = new Map<string, ToolRec>();
  private readonly dropped: ReviewRef[] = [];
  private droppedCount = 0;
  private readonly halts: Array<{ inst: InstanceId; why: string; at: string; loop?: string }> = [];
  private dirty: { n: number; branch?: string; at: string } | undefined;
  private end: { kind: ReviewEnd; at: string; result?: string; why?: string } | undefined;
  /** When the run was stopped, while it is. */
  private stoppedAt: number | undefined;
  private stoppedMs = 0;
  /** Root steps a stop paused, started again by a resume. */
  private readonly paused = new Set<string>();
  private readonly waits: Array<{ ms: number; step?: string; what: string; at: string }> = [];

  constructor() {
    for (const id of Object.keys(CHECK_TEXT) as ReviewCheckId[]) this.checks.set(id, { checked: 0, issues: [], more: 0 });
  }

  /** The events folded so far. */
  get seq(): number {
    return this.core.seq;
  }

  /** Fold the next line of the run's log; the same refusals as `RunFold.apply` (RV1–RV3). */
  apply(line: unknown): void {
    if (this.broken) throw new RunViewFault('broken', `an earlier event broke this review (${this.broken.message})`);
    try {
      this.applyNow(line);
    } catch (e) {
      const f = e instanceof RunViewFault ? e : e instanceof EngineFault ? new RunViewFault('unplaceable', e.message) : new RunViewFault('unplaceable', String(e));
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
    room(this.core.seq, REVIEW_LIMITS.events, 'The events of the run');
    if (isSkipped(e)) {
      this.core.seq = e.seq;
      this.lastAt = e.at;
      return;
    }
    if (e.type === 'RunStarted') {
      const plan = checkRunPlan(e.plan, e.workflow);
      if (!plan.ok) throw new RunViewFault('invalid', `the plan in RunStarted does not hold: ${plan.error.message}`);
    }
    // what must hold is judged on the state before the event, as the engine decided it
    this.before(e);
    applyCore(this.core, e);
    this.lastAt = e.at;
    this.after(e);
  }

  /* ─────────── where things are ─────────── */

  private plan(): RunPlanContract {
    const s = this.started;
    if (!s) throw new RunViewFault('unplaceable', 'an event came before RunStarted.');
    return s.plan;
  }

  private wfOf(scope: string): PlanWf {
    const sc = this.core.scopes.get(scope);
    const wf = sc ? this.plan().workflows[sc.workflow] : undefined;
    if (!wf) throw new RunViewFault('unplaceable', `the scope ${scope} is not open.`);
    return wf;
  }

  private stepOf(inst: InstanceId): PlanStep {
    const p = parseInst(inst);
    const st = this.wfOf(p.scope).steps[p.step];
    if (!st) throw new RunViewFault('unplaceable', `the step ${p.step} of ${inst} is not in its workflow.`);
    return st;
  }

  /** The root workflow's step an instance is part of: itself, or the block that runs its scope. */
  private rootStep(inst: InstanceId): string {
    const p = parseInst(inst);
    const chain = scopeChain(p.scope);
    const top = chain[1];
    if (top === undefined) return p.step;
    const opener = openerOf(top);
    return opener === undefined ? p.step : parseInst(opener).step;
  }

  private rec(step: string): StepRec {
    let r = this.steps.get(step);
    if (!r) this.steps.set(step, (r = { runs: 0, ms: 0, waitedMs: 0, tokens: 0, reported: false, turns: 0, halts: 0, asked: 0, models: new Set() }));
    return r;
  }

  private ref(text: string, inst: InstanceId | undefined, at?: string): ReviewRef {
    return { text, ...(inst !== undefined ? { step: this.rootStep(inst) } : {}), ...(at !== undefined ? { at } : {}) };
  }

  private issue(id: ReviewCheckId, r: ReviewRef): void {
    const c = this.checks.get(id);
    if (!c) return;
    if (c.issues.length < REVIEW_LIMITS.refs) c.issues.push(r);
    else c.more++;
  }

  private looked(id: ReviewCheckId): void {
    const c = this.checks.get(id);
    if (c) c.checked++;
  }

  private isRoot(inst: InstanceId): boolean {
    const p = parseInst(inst);
    return p.scope === this.started?.workflow && p.n === undefined;
  }

  /** A root step stops working (done, skipped, halted, sent back). */
  private close(inst: InstanceId, at: string): void {
    if (!this.isRoot(inst)) return;
    const r = this.rec(parseInst(inst).step);
    if (r.open !== undefined) r.ms += Math.max(0, ms(at) - r.open);
    delete r.open;
  }

  /* ─────────── what must hold, before the event ─────────── */

  private before(e: EngineEvent): void {
    switch (e.type) {
      case 'InstanceReady':
        this.checkOrder(e.inst, e.at);
        break;
      case 'EffectRequested':
        if (e.input.kind === 'turn') this.checkAgent(e.input.inst, e.input.agent, e.at);
        break;
      case 'LoopWentBack':
        this.checkLoop(e);
        break;
      case 'Answered': {
        const it = this.core.items.get(e.item);
        if (it?.kind === 'gate') {
          this.looked('gates');
          this.checkGateAnswer(it.inst, e.answer, e.at);
        }
        break;
      }
      case 'InstanceDone':
        if (this.stepOf(e.inst).kind === 'gate' && this.core.insts.get(e.inst)?.answer === undefined) {
          this.looked('gates');
          this.issue('gates', this.ref(`${this.stepOf(e.inst).name} went on with no answer from a person`, e.inst, e.at));
        }
        break;
      case 'RunStarted':
      case 'ScopeOpened':
      case 'StepSkipped':
      case 'InstanceCarried':
      case 'Cancelled':
      case 'WaitingForSlot':
      case 'SlotTaken':
      case 'SlotGiven':
      case 'EffectDone':
      case 'EffectFailed':
      case 'EffectStarted':
      case 'EffectWaiting':
      case 'EffectProgress':
      case 'Messaged':
      case 'MessageNotTaken':
      case 'MessageDelivered':
      case 'MessageDropped':
      case 'AskedPerson':
      case 'Jumped':
      case 'Halted':
      case 'RetryPressed':
      case 'HaltResumed':
      case 'RunHalted':
      case 'RunHaltResumed':
      case 'ScopeEnded':
      case 'Stopped':
      case 'Resumed':
      case 'RunEnded':
      case 'RunFaulted':
      case 'WorkCommitted':
      case 'RunControlled':
        break;
    }
  }

  /** A step starts only once every step of the stages before its own has finished (a loop's jump excepted). */
  private checkOrder(inst: InstanceId, at: string): void {
    const p = parseInst(inst);
    const wf = this.wfOf(p.scope);
    const base = instId(p.scope, p.step);
    this.looked('order');
    // a loop out of tries sends the run on to the step it names, wherever its stage is
    if (this.core.forced.has(base)) return;
    const stage = wf.stages.findIndex((s) => s.includes(p.step));
    const open: string[] = [];
    for (const ids of wf.stages.slice(1, Math.max(1, stage)))
      for (const id of ids) {
        const st = wf.steps[id];
        if (!st || st.kind === 'trigger') continue;
        const status = this.core.insts.get(instId(p.scope, id))?.status ?? 'pending';
        if (!TERMINAL.has(status)) open.push(st.name);
      }
    if (open.length) this.issue('order', this.ref(`${this.stepOf(inst).name} started while ${open.join(', ')} had not finished`, inst, at));
  }

  private checkAgent(inst: InstanceId, agent: string, at: string): void {
    const st = this.stepOf(inst);
    this.looked('agents');
    if (st.kind !== 'agent') this.issue('agents', this.ref(`An agent (${agent}) worked at ${st.name}, which is not an agent step`, inst, at));
    else if (st.agent !== agent) this.issue('agents', this.ref(`${agent} worked at ${st.name}; the workflow names ${st.agent}`, inst, at));
  }

  private checkLoop(e: Extract<EngineEvent, { type: 'LoopWentBack' }>): void {
    this.looked('loops');
    const bar = e.loop.indexOf('|');
    const scope = e.loop.slice(0, bar);
    const key = e.loop.slice(bar + 1);
    const wf = this.wfOf(scope);
    const def = loopsOf(wf).find((l) => l.key === key);
    if (!def) {
      this.issue('loops', this.ref(`A loop the workflow does not have (${key}) sent the run back`, e.from, e.at));
      return;
    }
    const to = wf.steps[def.to]?.name ?? def.to;
    if (e.max !== def.max) this.issue('loops', this.ref(`The loop back to ${to} counted to ${String(e.max)}; the workflow allows ${String(def.max)}`, e.from, e.at));
    if (e.count > def.max) this.issue('loops', this.ref(`The loop back to ${to} went round ${times(e.count)}; the workflow allows ${String(def.max)}`, e.from, e.at));
    if (e.to !== instId(scope, def.to)) this.issue('loops', this.ref(`The loop went back to ${parseInst(e.to).step}; the workflow sends it to ${to}`, e.from, e.at));
  }

  private checkGateAnswer(inst: InstanceId, answer: string, at: string): void {
    const st = this.stepOf(inst);
    if (st.kind === 'gate' && !st.answers.includes(answer)) this.issue('gates', this.ref(`${st.name} was answered "${answer}", which it does not offer`, inst, at));
  }

  /* ─────────── what happened, after the event ─────────── */

  private after(e: EngineEvent): void {
    switch (e.type) {
      case 'RunStarted':
        this.started = { at: e.at, plan: e.plan, workflow: e.workflow, runId: e.runId, ...(e.version !== undefined ? { version: e.version } : {}) };
        break;
      case 'InstanceReady':
        if (this.isRoot(e.inst)) {
          const r = this.rec(parseInst(e.inst).step);
          r.runs++;
          r.open ??= ms(e.at);
        }
        break;
      case 'InstanceDone':
      case 'StepSkipped':
      case 'Cancelled':
        this.close(e.inst, e.at);
        break;
      case 'Jumped':
        for (const k of e.skipped) this.close(k, e.at);
        this.close(e.from, e.at);
        this.loopOut(e.from, e.at, e.to);
        break;
      case 'LoopWentBack':
        this.close(e.from, e.at);
        for (const k of e.resets) if (k !== e.to) this.close(k, e.at);
        this.loops.set(e.loop, { key: e.loop, from: e.from, to: e.to, count: e.count, max: e.max, at: e.at, ...(e.feedback !== undefined ? { feedback: e.feedback } : {}) });
        break;
      case 'Halted':
        this.close(e.inst, e.at);
        this.rec(this.rootStep(e.inst)).halts++;
        this.halts.push({ inst: e.inst, why: e.why, at: e.at, ...(e.loop !== undefined ? { loop: e.loop } : {}) });
        if (e.loop !== undefined) {
          const l = this.loops.get(e.loop);
          if (l) l.out = { at: e.at };
          else this.loops.set(e.loop, { key: e.loop, from: e.inst, to: e.inst, count: 0, max: 0, at: e.at, out: { at: e.at } });
        }
        break;
      case 'EffectRequested':
        this.effects.set(e.id, { ...(e.inst !== undefined ? { inst: e.inst } : {}), kind: e.input.kind, ...(e.input.kind === 'turn' ? { who: e.input.agent, ...(e.input.model !== undefined ? { model: e.input.model } : {}) } : {}) });
        if (e.input.kind === 'turn') this.rec(this.rootStep(e.input.inst)).turns++;
        break;
      case 'EffectDone':
        this.effectDone(e);
        break;
      case 'EffectFailed': {
        this.looked('platform');
        const ef = this.effects.get(e.id);
        this.issue('platform', this.ref(`The platform could not ${verb(ef?.kind)}${ef?.inst !== undefined ? ` for ${this.stepOf(ef.inst).name}` : ''}: ${cut(oneLine(e.error), 240)}`, ef?.inst, e.at));
        break;
      }
      case 'EffectProgress':
        this.progress(e);
        break;
      case 'AskedPerson': {
        this.asked.set(e.item, { at: e.at, inst: e.inst, kind: e.kind, question: e.question, ...(e.cause !== undefined ? { cause: e.cause } : {}) });
        this.rec(this.rootStep(e.inst)).asked++;
        if (e.kind === 'question') {
          const st = this.stepOf(e.inst);
          const k = `${this.rootStep(e.inst)}|${st.id}|${oneLine(e.cause ?? e.question).toLowerCase().slice(0, 200)}`;
          const had = this.repeats.get(k);
          if (had) had.n++;
          else this.repeats.set(k, { n: 1, who: st.kind === 'agent' ? st.agent : st.name, question: e.question, step: this.rootStep(e.inst), at: e.at });
        }
        break;
      }
      case 'Answered': {
        const a = this.asked.get(e.item);
        if (a) {
          this.waited(a, e.at);
          this.asked.delete(e.item);
        }
        break;
      }
      case 'MessageDropped':
        this.droppedCount++;
        if (this.dropped.length < REVIEW_LIMITS.refs) this.dropped.push(this.ref(`${this.stepOf(e.inst).name} → ${this.stepOf(e.to).name} (${e.file}): ${cut(oneLine(e.why), 200)}`, e.to, e.at));
        break;
      case 'Stopped':
        this.stoppedAt ??= ms(e.at);
        if (!this.end) this.end = { kind: 'stopped', at: e.at };
        // a stop ends every step's work until a resume
        for (const [id, r] of this.steps)
          if (r.open !== undefined) {
            r.ms += Math.max(0, ms(e.at) - r.open);
            delete r.open;
            this.paused.add(id);
          }
        break;
      case 'Resumed':
        if (this.stoppedAt !== undefined) this.stoppedMs += Math.max(0, ms(e.at) - this.stoppedAt);
        this.stoppedAt = undefined;
        if (this.end?.kind === 'stopped') this.end = undefined;
        // a resume starts the steps a stop paused again
        for (const id of this.paused) this.rec(id).open = ms(e.at);
        this.paused.clear();
        break;
      case 'RunEnded':
        this.end = { kind: e.result === 'abandoned' ? 'abandoned' : endState(e.result), at: e.at, result: e.result, ...(e.why !== undefined ? { why: e.why } : {}) };
        this.closeAll(e.at);
        break;
      case 'RunControlled':
        // ADR-0060: a control changes when steps start, never what runs: nothing to hold the run to
        break;
      case 'WorkCommitted':
        // a person committed what the run left: what is uncommitted now is what this reading says
        this.dirty = e.work.dirty > 0 ? { n: e.work.dirty, at: e.at, ...(e.work.branch !== undefined ? { branch: e.work.branch } : {}) } : undefined;
        break;
      case 'RunFaulted':
        this.end = { kind: 'faulted', at: e.at, why: e.why };
        this.looked('platform');
        this.issue('platform', { text: `The engine stopped the run on a fault of its own: ${cut(oneLine(e.why), 300)}`, at: e.at });
        this.closeAll(e.at);
        break;
      case 'EffectStarted':
      case 'EffectWaiting':
      case 'InstanceCarried':
      case 'Messaged':
      case 'MessageDelivered':
      case 'MessageNotTaken':
      case 'RetryPressed':
      case 'HaltResumed':
      case 'RunHalted':
      case 'RunHaltResumed':
      case 'ScopeEnded':
      case 'ScopeOpened':
      case 'SlotGiven':
      case 'SlotTaken':
      case 'WaitingForSlot':
        break;
    }
  }

  private closeAll(at: string): void {
    for (const r of this.steps.values()) {
      if (r.open !== undefined) r.ms += Math.max(0, ms(at) - r.open);
      delete r.open;
    }
  }

  private loopOut(from: InstanceId, at: string, to: InstanceId): void {
    const p = parseInst(from);
    for (const l of this.loops.values()) if (l.key.startsWith(`${p.scope}|`) && l.from === from && !l.out) l.out = { at, to };
  }

  private waited(a: Asked, at: string): void {
    const d = Math.max(0, ms(at) - ms(a.at));
    const step = this.rootStep(a.inst);
    this.rec(step).waitedMs += d;
    this.waits.push({ ms: d, step, what: this.stepOf(a.inst).name, at: a.at });
  }

  private effectDone(e: Extract<EngineEvent, { type: 'EffectDone' }>): void {
    const ef = this.effects.get(e.id);
    const res = e.result;
    if (res.kind === 'turn' && ef?.inst !== undefined) {
      const r = this.rec(this.rootStep(ef.inst));
      if (res.tokens) {
        r.tokens += spent(res.tokens);
        r.reported = true;
      }
      // the models the harness says the turn ran on; when it says none, the model the step asked for, marked so (ADR-0051)
      const ran = res.model !== undefined ? [res.model] : [];
      for (const m of ran) r.models.add(m);
      if (ran.length === 0 && ef.model !== undefined) r.models.add(`${ef.model} (requested)`);
    }
    if (res.kind === 'integrate' && !res.ok) {
      this.conflictCount++;
      for (const f of res.files) this.conflictFiles.add(f);
      if (this.conflicts.length < REVIEW_LIMITS.refs) {
        const where = ef?.inst !== undefined ? this.stepOf(ef.inst).name : 'A merge';
        this.conflicts.push(this.ref(`${where}: ${res.branch}${res.files.length ? ` · ${cut(res.files.join(', '), 160)}` : ''}`, ef?.inst, e.at));
      }
    }
    if (res.kind === 'work' && res.dirty > 0) this.dirty = { n: res.dirty, at: e.at, ...(res.branch !== undefined ? { branch: res.branch } : {}) };
  }

  private progress(e: Extract<EngineEvent, { type: 'EffectProgress' }>): void {
    const ef = this.effects.get(e.id);
    const pr = e.progress;
    if (pr.kind === 'permission' && ef?.inst !== undefined) {
      this.asked.set(pr.item, { at: e.at, inst: ef.inst, kind: 'permission', question: pr.title });
      return;
    }
    if (pr.kind !== 'tool' || pr.ok !== false) return;
    const err = oneLine(firstWords(pr.error ?? pr.name));
    if (!err) return;
    const step = ef?.inst !== undefined ? this.rootStep(ef.inst) : undefined;
    const shape = err.toLowerCase().replace(/\d+/g, '#').slice(0, 120);
    const k = `${ef?.inst ?? ''}|${shape}`;
    const had = this.tools.get(k);
    if (had) had.n++;
    else this.tools.set(k, { n: 1, who: ef?.who ?? 'An agent', error: err, at: e.at, ...(step !== undefined ? { step } : {}) });
  }

  /* ─────────── the review ─────────── */

  /** The review of what is folded so far, worked out afresh. */
  review(): RunReview {
    if (this.broken) throw new RunViewFault('broken', `an earlier event broke this review (${this.broken.message})`);
    const s = this.started;
    if (!s) throw new RunViewFault('unplaceable', 'the run has not started.');
    const root = s.plan.workflows[s.workflow];
    if (!root) throw new RunViewFault('unplaceable', `the workflow ${s.workflow} is not in the plan.`);
    const endAt = this.end && this.end.kind !== 'stopped' ? this.end.at : this.lastAt;
    const stopped = this.stoppedAt !== undefined ? Math.max(0, ms(endAt) - this.stoppedAt) : 0;
    const total = Math.max(0, ms(endAt) - ms(s.at) - this.stoppedMs - stopped);
    // what is still asked counts up to the end
    const open = [...this.asked.values()].filter((a) => a.kind !== 'permission');
    const waits = [...this.waits, ...open.map((a) => ({ ms: Math.max(0, ms(endAt) - ms(a.at)), step: this.rootStep(a.inst), what: this.stepOf(a.inst).name, at: a.at }))];
    const waitedMs = waits.reduce((n, w) => n + w.ms, 0);
    const steps = this.stepsOf(root, endAt, open);
    const tokens = steps.reduce((n, x) => n + (x.tokens ?? 0), 0);
    const anyTokens = [...this.steps.values()].some((r) => r.reported);
    const checks: ReviewCheck[] = (Object.keys(CHECK_TEXT) as ReviewCheckId[]).map((id) => {
      const c = this.checks.get(id) ?? { checked: 0, issues: [], more: 0 };
      return { id, ok: c.issues.length === 0, text: CHECK_TEXT[id], checked: c.checked, issues: c.issues.map((r) => ({ ...r })), more: c.more };
    });
    return {
      runId: s.runId,
      workflow: root.name,
      ...(s.version !== undefined ? { version: s.version } : {}),
      end: this.end?.kind ?? 'running',
      ...(this.end?.result !== undefined ? { result: this.end.result } : {}),
      startedAt: s.at,
      lastAt: this.lastAt,
      ms: total,
      waitedMs,
      ...(anyTokens ? { tokens } : {}),
      checks,
      steps,
      notes: this.notesOf(steps, waits, waitedMs, total),
    };
  }

  private stepsOf(root: PlanWf, endAt: string, open: Asked[]): ReviewStep[] {
    const out: ReviewStep[] = [];
    const rootScope = this.started?.workflow ?? '';
    for (const id of root.stages.flat()) {
      const st = root.steps[id];
      if (!st || st.kind === 'trigger') continue;
      const r = this.steps.get(id);
      const status = this.core.insts.get(instId(rootScope, id))?.status;
      const running = r?.open !== undefined ? Math.max(0, ms(endAt) - r.open) : 0;
      const stillAsked = open.filter((a) => this.rootStep(a.inst) === id).reduce((n, a) => n + Math.max(0, ms(endAt) - ms(a.at)), 0);
      out.push({
        id,
        name: st.name,
        kind: st.kind,
        state: status === undefined ? 'not-reached' : status === 'done' || status === 'skipped' || status === 'cancelled' || status === 'halted' ? status : 'unfinished',
        // an End is done when it is reached, never made ready
        runs: st.kind === 'end' ? (status === 'done' ? 1 : 0) : (r?.runs ?? 0),
        ms: (r?.ms ?? 0) + running,
        waitedMs: (r?.waitedMs ?? 0) + stillAsked,
        ...(r?.reported === true ? { tokens: r.tokens } : {}),
        turns: r?.turns ?? 0,
        halts: r?.halts ?? 0,
        asked: r?.asked ?? 0,
        models: [...(r?.models ?? [])].sort(),
      });
    }
    return out;
  }

  private notesOf(steps: ReviewStep[], waits: Array<{ ms: number; step?: string; what: string; at: string }>, waitedMs: number, total: number): ReviewNote[] {
    const notes: ReviewNote[] = [];
    const covered = new Set<string>();

    // loops that went round, or ran out of tries
    for (const l of this.loops.values()) {
      if (l.count < LOOP_NOTE && !l.out) continue;
      const from = this.nameOf(l.from);
      const to = this.nameOf(l.to);
      const refs: ReviewRef[] = [];
      if (l.feedback?.trim()) refs.push(this.ref(`Last feedback: ${cut(oneLine(l.feedback), 240)}`, l.to, l.at));
      if (l.out?.to !== undefined) refs.push(this.ref(`Out of tries, the run went on to ${this.nameOf(l.out.to)}`, l.out.to, l.out.at));
      if (l.out && l.out.to === undefined) covered.add(`${l.key}@${l.out.at}`);
      const went = l.count > 0 ? `${from} sent ${to} back ${times(l.count)}` : `${from} ran out of tries`;
      notes.push({ id: `loop:${l.key}`, kind: 'loop', title: l.out ? `${went}; no tries were left` : `${went} (it allows ${String(l.max)})`, refs });
    }

    // merges that conflicted: work done side by side changed the same files
    if (this.conflictCount) {
      const files = [...this.conflictFiles];
      const list = files.length ? ` (${cut(files.slice(0, 3).join(', '), 120)}${files.length > 3 ? ` and ${String(files.length - 3)} more` : ''})` : '';
      notes.push({ id: 'conflict', kind: 'conflict', title: `Work done side by side changed the same ${files.length === 1 ? 'file' : 'files'}${list}: ${plural(this.conflictCount, 'merge conflict')}`, refs: this.conflicts.map((r) => ({ ...r })) });
    }

    // the same question again
    const repeats = [...this.repeats.values()].filter((r) => r.n >= 2).sort((a, b) => b.n - a.n);
    for (const r of repeats.slice(0, REVIEW_LIMITS.perKind)) {
      notes.push({ id: `repeat:${r.who}:${r.at}`, kind: 'repeat', title: `${r.who} asked the same thing ${times(r.n)}`, refs: [{ text: cut(oneLine(r.question), 240), ...(r.step !== undefined ? { step: r.step } : {}), at: r.at }] });
    }

    // tools that failed the same way, again and again
    const tools = [...this.tools.values()].filter((t) => t.n >= TOOL_NOTE).sort((a, b) => b.n - a.n);
    for (const t of tools.slice(0, REVIEW_LIMITS.perKind)) {
      notes.push({ id: `tools:${t.who}:${t.at}`, kind: 'tool-errors', title: `${t.who}: ${String(t.n)} tool calls failed the same way`, refs: [{ text: cut(t.error, 240), ...(t.step !== undefined ? { step: t.step } : {}), at: t.at }] });
    }

    // one step that used most of the tokens
    const withTk = steps.filter((x) => x.tokens !== undefined && x.tokens > 0);
    const sum = withTk.reduce((n, x) => n + (x.tokens ?? 0), 0);
    const top = [...withTk].sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0))[0];
    if (withTk.length >= TOKEN_STEPS && top?.tokens !== undefined && top.tokens / sum > TOKEN_SHARE) {
      notes.push({ id: 'tokens', kind: 'tokens', title: `${top.name} used ${String(Math.round((top.tokens / sum) * 100))}% of the run's tokens (${tokWord(top.tokens)})`, refs: [{ text: `${plural(top.turns, 'agent turn')}, started ${times(Math.max(1, top.runs))}`, step: top.id }] });
    }

    // a large share of the run spent waiting on a person
    if (total > 0 && waitedMs >= WAIT_MS && waitedMs / total >= WAIT_SHARE) {
      const longest = [...waits].sort((a, b) => b.ms - a.ms)[0];
      notes.push({
        id: 'waits',
        kind: 'waits',
        title: `The run waited on a person for ${durWord(waitedMs)}, ${String(Math.round((waitedMs / total) * 100))}% of its time`,
        refs: longest ? [{ text: `Longest: ${longest.what}, ${durWord(longest.ms)}`, ...(longest.step !== undefined ? { step: longest.step } : {}), at: longest.at }] : [],
      });
    }

    // message connections whose note never arrived
    if (this.droppedCount) notes.push({ id: 'dropped', kind: 'dropped', title: `${plural(this.droppedCount, 'message')} between agents did not arrive`, refs: this.dropped.map((r) => ({ ...r })) });

    // work left uncommitted at the end
    if (this.dirty) notes.push({ id: 'uncommitted', kind: 'uncommitted', title: `The run ended with ${plural(this.dirty.n, 'changed file')} not committed${this.dirty.branch !== undefined ? ` on ${this.dirty.branch}` : ''}`, refs: [] });

    // every other halt, in its own words
    const halts = this.halts.filter((h) => h.loop === undefined || !covered.has(`${h.loop}@${h.at}`));
    for (const h of halts.slice(0, REVIEW_LIMITS.perKind)) notes.push({ id: `halt:${h.inst}:${h.at}`, kind: 'halt', title: `${this.nameOf(h.inst)} halted`, refs: [this.ref(cut(oneLine(h.why), 300), h.inst, h.at)] });
    if (halts.length > REVIEW_LIMITS.perKind) notes.push({ id: 'halt:more', kind: 'halt', title: plural(halts.length - REVIEW_LIMITS.perKind, 'more halt'), refs: [] });

    // how it ended, when it did not finish well
    const end = this.end;
    if (end && end.kind !== 'done') {
      const at = steps.find((x) => x.state === 'unfinished' || x.state === 'halted');
      const title = end.kind === 'abandoned' ? 'The run was abandoned' : end.kind === 'stopped' ? 'The run is stopped' : end.kind === 'faulted' ? 'The engine stopped the run on a fault' : `The run ended ${end.result ?? 'failed'}`;
      const why = end.why ?? (end.result !== undefined && (end.kind === 'failed' || end.kind === 'cancelled') ? `Its workflow ended with ${end.result}.` : undefined);
      notes.push({ id: 'ended', kind: 'ended', title, refs: [{ text: `${at ? `At ${at.name}` : 'After its last step'}${why !== undefined ? `: ${cut(oneLine(why), 300)}` : ''}`, ...(at ? { step: at.id } : {}), at: end.at }] });
    }
    return notes;
  }

  private nameOf(inst: InstanceId): string {
    try {
      return this.stepOf(inst).name;
    } catch {
      // a scope that closed: its step is named by its id
      return parseInst(inst).step;
    }
  }
}


/** Every loop a workflow's routes name. */
function loopsOf(wf: PlanWf): Array<{ key: string; max: number; to: string }> {
  const out: Array<{ key: string; max: number; to: string }> = [];
  for (const st of Object.values(wf.steps)) {
    const routes = st.kind === 'script' || st.kind === 'check' ? [st.pass, st.fail] : st.kind === 'gate' ? Object.values(st.routes) : [];
    for (const r of routes) if ('loop' in r) out.push({ key: r.loop.key, max: r.loop.max, to: r.loop.to });
  }
  return out;
}

const VERBS: Record<string, string> = {
  commit: 'commit the run',
  worktree: 'make a worktree',
  snapshot: 'read the outputs',
  turn: 'run an agent turn',
  check: 'run a check',
  script: 'run a script',
  list: 'read an item list',
  files: 'copy the files',
  save: 'save the work',
  integrate: 'merge the work',
  gather: 'gather what the copies wrote',
  work: 'read the repository at the end',
  deliver: 'deliver a message',
};
const verb = (kind: string | undefined): string => (kind !== undefined ? (VERBS[kind] ?? `do ${kind}`) : 'do an action');

/** The first line of an error with words. */
function firstWords(t: string): string {
  return (
    t
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
  );
}
