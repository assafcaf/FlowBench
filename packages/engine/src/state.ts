/**
 * Run state = fold(log). `apply` is the only code that changes state, one event at a time, and
 * it is pure: the same events always give the same state. Every reader (the scheduler, the run
 * page, the terminal, MCP) reads this, so none can disagree (docs/engine-spec.md §State).
 */
import { EMPTY_PLAN, type Binding, type ControlChange, type ControlVia, type RunPriority, type RunLayout, type RunPlace, type EffectInput, type EffectResult, type EngineEvent, type EngineEventBody, type HaltAction, type HaltKind, type InstanceId, type PlanLoop, type PlanRoute, type PlanStep, type RunPlanContract, type RunFilesTracked, type OffBranch, type RunStatus, type ScopeId, type WorkReading, type Head } from '@flowbench/contracts';
import { EngineFault, must } from './fault.js';
import { childScope, instId, opened, openerOf, parseInst, scopeChain, within } from './ids.js';

/** Where one instance is. Exactly one at a time. */
export type Status =
  /** Not reached yet (no entry in `insts`). */
  | 'pending'
  /** Reached: it may work once it has a place. */
  | 'ready'
  /** Its group is full: it starts when a place frees. */
  | 'waiting-slot'
  | 'working'
  /** It was working when the person pressed Stop: its work was told to end; Resume sets it working again (finding G8: no status implied by a run flag). */
  | 'stopped'
  /** A question or a gate is on the person. */
  | 'waiting-person'
  /** It cannot go on; the person decides (`resumeHalt`, ADR-0051). */
  | 'halted'
  | 'done'
  /** A branch not taken. */
  | 'skipped'
  /** Begun, then stopped because `join: first` was met by another item or copy. */
  | 'cancelled';

export const TERMINAL: ReadonlySet<Status> = new Set(['done', 'skipped', 'cancelled']);
/** Statuses that want the machine: ready to start, waiting for a place, or at work. */
export const ACTIVE: ReadonlySet<Status> = new Set(['ready', 'waiting-slot', 'working']);

export interface InstState {
  id: InstanceId;
  status: Status;
  attempt: number;
  /** Done in the run this one continues, not here (F6): where its work is. */
  carried?: { run: string; commit: string };
  /** Messages it sent or dropped, as `<to>|<hash>` (ADR-0019): one note is delivered once. */
  sent?: Set<string>;
  /** The message its deliver effect carries. */
  sending?: { to: InstanceId; file: string; hash: string };
  /** The item or copy line it runs for. */
  line?: string;
  /** Holds a place in its group (items of a step, copies of a block). */
  holds?: boolean;
  /** The last thing that happened to it: `<effect kind>` while one is in flight, `<kind>:done` after. */
  phase?: string;
  /** The effect in flight, if any. */
  effect?: string;
  last?: EffectResult;
  /** ADR-0059 amendment 1: where the run's checkout stood after its last effect that read it; its `InstanceDone` records it. */
  head?: Head;
  error?: string;
  // agent steps
  /** The agent session it works in (from its last turn); absent: the next turn starts a new one. */
  session?: string;
  cwd?: string;
  branch?: string;
  committed?: boolean;
  /** Its work is committed in its worktree. */
  saved?: boolean;
  baseline?: Record<string, string | null>;
  turn?: Extract<EffectResult, { kind: 'turn' }>;
  /** ADR-0049 amendment 2: the run files its last turn's branch tracked were taken off by the person (`untrack`); that turn goes on. */
  untracked?: boolean;
  /** ADR-0049 amendment 2: its effect stopped because a branch of the run tracks FlowBench's run files. */
  tracked?: RunFilesTracked;
  /** ADR-0049 amendment 3: its effect stopped because a checkout of the run is not on its branch. */
  offBranch?: OffBranch;
  /**
   * What its last turn did, from the log's own facts (QA P12-1): when it was asked for and when it
   * answered, and its tool calls (each call id once; a 1.0 report without one is one finished call).
   */
  turnFacts?: TurnFacts;
  check?: number;
  checkTries: number;
  /** ADR-0069: what this try spent (input + cache writes + output, summed over its ended turns); none yet when absent. */
  spent?: number;
  /** What the next turn tells its session (the person's answer). */
  say?: string;
  lastCause?: string;
  asked?: string;
  /** The cause (`question:<hash>`) of the last question its agent wrote (decision E3); a Retry keeps it, so a file left as it was is never asked again. */
  lastQuestion?: string;
  /** 1.0 logs only: a Retry's note, read as `RunState.notes` is now. */
  note?: string;
  // steps with items or copies
  lines?: string[] | null;
  gathered?: number;
  // gates
  answer?: { answer: string; comment?: string };
  // scripts
  tries: number;
  /** Why it halted (ADR-0051): its id (`halt<seq>`), its kind, and what a loop or a conflict adds. */
  halt?: Halt;
}

/** What one turn did, as its log tells it: from request to answer, and how many tool calls it made. */
export interface TurnFacts {
  from: string;
  to?: string;
  calls: Set<string>;
  /** Tool reports that named no call (1.0): each is one finished call. */
  bare: number;
}

/** How many tool calls a turn made. */
export const toolCalls = (f: TurnFacts): number => f.calls.size + f.bare;

/** A halt (ADR-0051): `loop` is the loop out of tries (`<scope>|<key>`), `redo` the item a conflict does again. */
export interface Halt {
  id: string;
  kind: HaltKind;
  why: string;
  loop?: string;
  redo?: InstanceId;
  /** ADR-0049 amendment 2: the run files a branch of the run tracks; `untrack` takes them off. */
  tracked?: RunFilesTracked;
  /** ADR-0049 amendment 3: a checkout of the run on another branch than its own; `rebranch` puts it back. */
  offBranch?: OffBranch;
  /** ADR-0069: a step's try past its token limit, or a loop whose budget ended it: what was spent, against what. */
  budget?: { spent: number; limit: number };
}

/** A halt's id: `halt` and the seq of its `Halted` event, so a replay names it the same. */
export const haltId = (seq: number): string => `halt${String(seq)}`;

export interface ScopeState {
  id: ScopeId;
  workflow: string;
  opener?: InstanceId;
  copy?: NonNullable<Extract<EngineEventBody, { type: 'ScopeOpened' }>['copy']>;
  ended?: string;
}

export interface AskItem {
  id: string;
  inst: InstanceId;
  /** A permission is asked inside a turn: its effect stays in flight and its answer goes back to the worker. */
  kind: 'gate' | 'question' | 'permission';
  /** The effect a permission belongs to. */
  effect?: string;
  question: string;
  answers: string[];
  commentOn: string[];
  show: string[];
  answered?: { answer: string; comment?: string; by?: string };
}

export interface EffectState {
  id: string;
  inst?: InstanceId;
  input: EffectInput;
  result?: EffectResult;
  error?: string;
  /** In flight when the run stopped or the engine restarted: given up; the scheduler asks again. */
  abandoned?: boolean;
  /** Handed to its worker (a turn or a script, decision D6): it may have done part of its work. */
  started?: boolean;
  /** ADR-0061: why it waits for room on this machine before it starts; cleared when it starts. */
  waiting?: string;
  /** ADR-0049 amendment 3: it failed because a checkout of the run is not on its branch. */
  offBranch?: OffBranch;
  /** ADR-0051 amendment 2: a failed run-level effect the person sent on from the run's halt (`RunHaltResumed`): asked again, never halted on again. */
  retried?: boolean;
}

/**
 * ADR-0051 amendment 2: the run's own halt, at no step: the end's reading of its checkout (`effect`,
 * a run-level `work` effect) failed. Its id is `halt<seq>`, as every halt's.
 */
export interface RunHalt {
  id: string;
  effect: string;
  kind: HaltKind;
  why: string;
  offBranch?: OffBranch;
}

/**
 * The run controls in force (ADR-0060): when the run's steps start, never what runs. `cap` (the
 * run) and `stepCaps` (by step key, `<workflow>.<step id>`) are at most so many at once; `held`
 * are copies (an instance or a scope) that wait until released. Read by the machine's scheduler.
 */
export interface RunControls {
  cap?: number;
  stepCaps: Map<string, number>;
  paused: boolean;
  held: Set<string>;
  priority: RunPriority;
}

/** One `RunControlled` as the run keeps it: by the seq it was set at, for its Undo. */
export interface ControlSet {
  seq: number;
  at: string;
  change: ControlChange;
  prior: ControlChange;
  by?: string;
  /** `orchestrator`: the person said it in words to the run's orchestrator (ADR-0060). */
  via?: ControlVia;
  /** The seq of the control this one undid. */
  undoes?: number;
  /** Undone by the control set at this seq. */
  undoneBy?: number;
  /** A later control changed the same setting: this one is no longer what stands. */
  replacedBy?: number;
}

export const noControls = (): RunControls => ({ stepCaps: new Map(), paused: false, held: new Set(), priority: 'normal' });

/** Which setting a change is about: one cap (the run's or a step's), the pause, one copy's hold, the priority. */
export function controlSetting(c: ControlChange): string {
  switch (c.what) {
    case 'cap':
      return `cap|${c.step ?? ''}`;
    case 'pause':
      return 'pause';
    case 'hold':
      return `hold|${c.copy}`;
    case 'priority':
      return 'priority';
  }
}

/** The setting `c` is about, as it stands now in `k`: what a change to it replaces. */
export function standing(k: RunControls, c: ControlChange): ControlChange {
  switch (c.what) {
    case 'cap':
      return { what: 'cap', ...(c.step !== undefined ? { step: c.step } : {}), at: (c.step !== undefined ? k.stepCaps.get(c.step) : k.cap) ?? null };
    case 'pause':
      return { what: 'pause', paused: k.paused };
    case 'hold':
      return { what: 'hold', copy: c.copy, held: k.held.has(c.copy) };
    case 'priority':
      return { what: 'priority', priority: k.priority };
  }
}

/** `k` with `c` in force. */
export function putControl(k: RunControls, c: ControlChange): void {
  switch (c.what) {
    case 'cap':
      if (c.step === undefined) {
        if (c.at === null) delete k.cap;
        else k.cap = c.at;
      } else if (c.at === null) k.stepCaps.delete(c.step);
      else k.stepCaps.set(c.step, c.at);
      return;
    case 'pause':
      k.paused = c.paused;
      return;
    case 'hold':
      if (c.held) k.held.add(c.copy);
      else k.held.delete(c.copy);
      return;
    case 'priority':
      k.priority = c.priority;
      return;
  }
}

/** Whether two changes set the same setting to the same value. */
export function sameControl(a: ControlChange, b: ControlChange): boolean {
  switch (a.what) {
    case 'cap':
      return b.what === 'cap' && a.step === b.step && a.at === b.at;
    case 'pause':
      return b.what === 'pause' && a.paused === b.paused;
    case 'hold':
      return b.what === 'hold' && a.copy === b.copy && a.held === b.held;
    case 'priority':
      return b.what === 'priority' && a.priority === b.priority;
  }
}

export interface RunState {
  runId: string;
  plan: RunPlanContract;
  project: string;
  versionHash: string;
  version?: number;
  /** What the run is pinned to (finding F3): the harness's content hash, its place, its capability bindings. */
  harness: string;
  place?: RunPlace;
  /** The run folder's layout (ADR-0049), absent for a run started before it. */
  layout?: RunLayout;
  bindings: Binding[];
  workflow: string;
  inputs: Record<string, string>;
  params: Record<string, string>;
  /** Secret params by the name of the secret holding each (finding F22); the values never enter the log. */
  secrets: Record<string, string>;
  seq: number;
  scopes: Map<ScopeId, ScopeState>;
  insts: Map<InstanceId, InstState>;
  /** How many times an instance was made ready, kept across loops (attempt numbers only grow). */
  attempts: Map<InstanceId, number>;
  /** Places per group (the owner instance): who holds one. */
  slots: Map<string, Set<InstanceId>>;
  effects: Map<string, EffectState>;
  items: Map<string, AskItem>;
  /** Loop counters, per scope: `<scope>|<loop key>`. */
  loops: Map<string, number>;
  /** The step each loop was last sent from: a loop whose step is reset by another loop starts again. */
  loopFrom: Map<string, InstanceId>;
  /**
   * ADR-0069: what the steps each loop runs over spent (input + cache writes + output of their ended
   * turns, nested workflows and copies included), keyed like `loops`. It starts again when an outer
   * loop resets the loop's own step, as its count does; its own going back keeps it.
   */
  loopSpent: Map<string, number>;
  /** Items Retry sends to be done again (a conflict): they run even after `join: first` is met. */
  redo: Set<InstanceId>;
  /**
   * The person's note from a halt, for the next turn of the step that works next (ADR-0051): the
   * halted agent, the item a conflict does again, the step a loop goes back to. Its next turn takes it.
   */
  notes: Map<InstanceId, string>;
  /** What a loop kept for the step it sent the run back to (a reviewer's words, a failed check's report). */
  feedback: Map<InstanceId, string>;
  /** Steps an exhausted loop sends the run to, run outside their stage's turn. */
  forced: Set<InstanceId>;
  /**
   * engine/1.11 (QA P9): the step a loop sent back, the loop (its plan key) and the try of the step
   * that sent it, for the brief's `again`. Dropped when the step is reset any other way.
   */
  sentBack: Map<InstanceId, { loop: string; back: number }>;
  /**
   * ADR-0063: the session a step whose plan says `session: keep` worked in when a loop reset it, for
   * its next try (its `InstanceReady` takes it). Each item keeps its own (`id#n`).
   */
  kept: Map<InstanceId, string>;
  /** engine/1.11: the try that last wrote each file an agent's turn watched (by its filled path), for `{wrote:<i>}`. A file kept as it was keeps its try. */
  wrote: Map<string, number>;
  /** Instances by the scope they are in (an index of `insts`, kept by putInst/dropInst). */
  inScope: Map<ScopeId, Set<InstanceId>>;
  /** Scopes by the scope their opener is in (an index of `scopes`, kept by putScope/dropScope). */
  kids: Map<ScopeId, Set<ScopeId>>;
  /**
   * ADR-0061 amendment 1: scopes at work since their last halt: a turn or a script inside began
   * (`EffectStarted`), and no halt inside has left them with none at work since; dropped when they end.
   * A cap on a copies step counts the copies among them (`openCopies`).
   */
  copiesOpen: Set<ScopeId>;
  stopped: boolean;
  /** The engine broke one of its own rules: what it found. The run moves no further. */
  faulted?: string;
  ended?: { result: string; notice: string; by?: string; why?: string };
  /** The engine's last reading of the run's checkout: a `work` effect's result, or the one a person's commit made (`WorkCommitted`). */
  work?: WorkReading;
  /**
   * ADR-0059 amendment 1: the last recorded place of the run's checkout: a step's end, the run's end,
   * or a person's commit after it (`InstanceDone`, `RunEnded`, `WorkCommitted`), in log order. Absent
   * in a log written before the engine recorded it: a run that continues it starts where the person picks.
   */
  head?: Head;
  /** The run this one restarts, if any (F6). */
  restartOf?: string;
  /** ADR-0069: the set of trials this run is one of (RunStarted). */
  trial?: { set: string; index: number; of: number };
  /** The run's repository as its host names it (RunStarted, ADR-0047 amendment 1). */
  repository?: string;
  /** The run this one goes on from (F6): its steps in `carry` are recorded as carried, not run. */
  continues?: { run: string; commit: string; carry: ReadonlySet<InstanceId> };
  /** Steps carried so far: one carried and then reset by a loop runs for real. */
  carried: Set<InstanceId>;
  /** Idempotency keys of the commands in the log, with the event each wrote. */
  keys: Map<string, EngineEventBody['type']>;
  /** The root's end, waiting for what the repository holds (the `work` effect). */
  rootEnd?: string;
  /** ADR-0051 amendment 2: the run's own halt (its end's reading failed), until the person answers it; kept after an Abandon, which answers it. */
  runHalt?: RunHalt;
  /** ADR-0060: the run controls in force, and each one set, by its seq. */
  controls: RunControls;
  controlled: Map<number, ControlSet>;
}

export function emptyState(): RunState {
  return {
    runId: '',
    plan: EMPTY_PLAN,
    project: '',
    versionHash: '',
    harness: '',
    bindings: [],
    workflow: '',
    inputs: {},
    params: {},
    secrets: {},
    seq: 0,
    scopes: new Map(),
    insts: new Map(),
    attempts: new Map(),
    slots: new Map(),
    effects: new Map(),
    items: new Map(),
    loops: new Map(),
    loopFrom: new Map(),
    loopSpent: new Map(),
    redo: new Set(),
    copiesOpen: new Set(),
    notes: new Map(),
    feedback: new Map(),
    forced: new Set(),
    sentBack: new Map(),
    kept: new Map(),
    wrote: new Map(),
    inScope: new Map(),
    kids: new Map(),
    stopped: false,
    carried: new Set(),
    keys: new Map(),
    controls: noControls(),
    controlled: new Map(),
  };
}

/* The indexes: every change to `insts` and `scopes` goes through these four, so a scope's
   instances and child scopes are found without scanning the whole run. */
function indexOf<K, V>(m: Map<K, Set<V>>, k: K): Set<V> {
  let set = m.get(k);
  if (!set) m.set(k, (set = new Set()));
  return set;
}
function putInst(s: RunState, st: InstState): void {
  s.insts.set(st.id, st);
  indexOf(s.inScope, parseInst(st.id).scope).add(st.id);
}
function dropInst(s: RunState, id: InstanceId): void {
  const st = s.insts.get(id);
  if (st) giveUp(s, st);
  s.insts.delete(id);
  s.inScope.get(parseInst(id).scope)?.delete(id);
}
function putScope(s: RunState, sc: ScopeState): void {
  s.scopes.set(sc.id, sc);
  if (sc.opener !== undefined) indexOf(s.kids, parseInst(sc.opener).scope).add(sc.id);
}
function dropScope(s: RunState, id: ScopeId): void {
  const sc = s.scopes.get(id);
  s.scopes.delete(id);
  s.copiesOpen.delete(id);
  if (sc?.opener !== undefined) s.kids.get(parseInst(sc.opener).scope)?.delete(id);
}

/** No instance inside the scope, or any scope under it, works or wants to, and no effect of it is in flight. */
export function idleScope(s: RunState, root: ScopeId): boolean {
  const todo = [root];
  for (let sc = todo.pop(); sc !== undefined; sc = todo.pop()) {
    for (const id of s.inScope.get(sc) ?? []) {
      const st = s.insts.get(id);
      if (st && (ACTIVE.has(st.status) || st.effect !== undefined)) return false;
    }
    for (const k of s.kids.get(sc) ?? []) todo.push(k);
  }
  return true;
}

/**
 * An instance that is forgotten or skipped while an effect of its own is in flight no longer waits
 * for it: the effect is given up (the runtime tells its worker to stop), and its late answer is
 * not recorded.
 */
function giveUp(s: RunState, st: InstState): void {
  if (st.effect === undefined) return;
  const ef = s.effects.get(st.effect);
  if (ef && !ef.result && ef.error === undefined) {
    ef.abandoned = true;
    expire(s, ef.id);
  }
  delete st.effect;
}

/** ADR-0069: what a turn spent against a token limit: input, cache writes and output; cache reads re-read what was paid for. */
export function spentOf(t: { input: number; output: number; cacheWrite?: number | undefined }): number {
  return t.input + t.output + (t.cacheWrite ?? 0);
}

/** Engineering standard R6: an event the fold cannot place is corruption or an engine bug, never skipped. */
function broken(s: RunState, e: EngineEvent, what: string): never {
  throw new EngineFault(s.runId, `${e.type} at seq ${String(e.seq)} ${what}.`);
}

/** The instance an event names: there, or a fault. */
function instOf(s: RunState, e: EngineEvent, id: InstanceId): InstState {
  const st = s.insts.get(id);
  if (!st) broken(s, e, `names ${id}, which is not in the run`);
  return st;
}

/** The scope an instance belongs to must be open before anything happens to it there. */
function scopeOpen(s: RunState, e: EngineEvent, id: InstanceId): void {
  const sc = parseInst(id).scope;
  if (!s.scopes.has(sc)) broken(s, e, `names ${id}, whose scope ${sc} is not open`);
}

/** The effect an answer or report names: one that was asked for and not answered yet; undefined when it was given up. */
function liveEffect(s: RunState, e: EngineEvent, id: string): EffectState | undefined {
  const ef = s.effects.get(id);
  if (!ef) broken(s, e, `answers the effect ${id}, which was never asked for`);
  if (ef.abandoned) return undefined;
  if (ef.result || ef.error !== undefined) broken(s, e, `answers the effect ${id}, which was answered already`);
  return ef;
}

/** A permission asked inside an effect that ended, failed or was given up: nobody can answer it now. */
function expire(s: RunState, effect: string): void {
  for (const it of s.items.values()) if (it.effect === effect && !it.answered) it.answered = { answer: 'expired', by: 'engine' };
}

export function fold(events: Iterable<EngineEvent>): RunState {
  const s = emptyState();
  for (const e of events) apply(s, e);
  return s;
}

/** A failed check's output goes back to the agent as written, up to its last this many characters (assumption F21a). */
export const CHECK_SAY = 4000;

const fresh = (id: InstanceId, attempt: number, status: Status = 'ready'): InstState => ({ id, status, attempt, checkTries: 0, tries: 0 });

function release(s: RunState, st: InstState): void {
  if (!st.holds) return;
  st.holds = false;
  for (const set of s.slots.values()) set.delete(st.id);
}

/** An instance and everything under it (its items, its copies, the scopes it opened) are forgotten: it runs again from the start. */
function forget(s: RunState, id: InstanceId): void {
  const child = childScope(id);
  const gone = (k: string) => k === id || k.startsWith(`${id}#`) || within(k, child) || k.startsWith(`${child}#`);
  for (const [k, st] of [...s.insts.entries()]) {
    if (!gone(k)) continue;
    release(s, st);
    dropInst(s, k);
    s.forced.delete(k);
  }
  for (const k of [...s.scopes.keys()]) if (gone(k)) dropScope(s, k);
  for (const it of s.items.values()) if (!it.answered && gone(it.inst)) it.answered = { answer: 'expired', by: 'engine' };
  s.slots.delete(id);
  for (const k of [...s.sentBack.keys()]) if (gone(k)) s.sentBack.delete(k);
  for (const k of [...s.kept.keys()]) if (gone(k)) s.kept.delete(k);
  // the loops inside what is run again start their count again
  for (const k of [...s.loops.keys()]) {
    const at = k.lastIndexOf('|');
    const scope = k.slice(0, at);
    const from = s.loopFrom.get(k);
    if (gone(scope) || (from && gone(from))) {
      s.loops.delete(k);
      s.loopFrom.delete(k);
    }
  }
  for (const k of [...s.loopSpent.keys()]) {
    const at = k.lastIndexOf('|');
    const scope = k.slice(0, at);
    const from = loopSource(s, scope, k.slice(at + 1));
    if (gone(scope) || (from !== undefined && gone(instId(scope, from)))) s.loopSpent.delete(k);
  }
}

interface BudgetLoop {
  from: string;
  loop: PlanLoop;
  resets: ReadonlySet<string>;
}

/** The loops with a token budget of each plan workflow, worked out once per plan (plans are never changed in place). */
const BUDGETED = new WeakMap<object, BudgetLoop[]>();

/** The loops with a token budget of a workflow, each with the step it goes back from and its reset steps. */
function loopsIn(s: RunState, workflow: string): BudgetLoop[] {
  const wf = s.plan.workflows[workflow];
  if (!wf) return [];
  let out = BUDGETED.get(wf);
  if (out === undefined) {
    out = [];
    for (const [id, step] of Object.entries(wf.steps)) for (const r of routesOf(step)) if ('loop' in r && r.loop.maxTokens !== undefined) out.push({ from: id, loop: r.loop, resets: new Set(r.loop.resets) });
    BUDGETED.set(wf, out);
  }
  return out;
}

/** The routes a step decides between: a gate's answers, a script's or a check's pass and fail. */
function routesOf(step: PlanStep): PlanRoute[] {
  return step.kind === 'gate' ? Object.values(step.routes) : step.kind === 'script' || step.kind === 'check' ? [step.pass, step.fail] : [];
}

function loopSource(s: RunState, scope: ScopeId, key: string): string | undefined {
  const sc = s.scopes.get(scope);
  return sc ? loopsIn(s, sc.workflow).find((x) => x.loop.key === key)?.from : undefined;
}

/**
 * ADR-0069: a turn's spend counts toward every loop that runs over its step: the loops of its own
 * workflow whose reset steps hold it, and those of each workflow it is nested in, through the block
 * that opened its scope.
 */
function loopSpend(s: RunState, id: InstanceId, n: number): void {
  let inst: InstanceId | undefined = id;
  while (inst !== undefined) {
    const p = parseInst(inst);
    const sc = s.scopes.get(p.scope);
    if (sc) {
      const key = `${sc.workflow}.${p.step}`;
      for (const { loop, resets } of loopsIn(s, sc.workflow)) if (resets.has(key)) s.loopSpent.set(`${p.scope}|${loop.key}`, (s.loopSpent.get(`${p.scope}|${loop.key}`) ?? 0) + n);
    }
    inst = openerOf(p.scope);
  }
}

/**
 * ADR-0063: the sessions a loop's reset keeps: of each reset step whose plan says `session: keep`,
 * the step itself or each of its items (`id#n`), each its own. A log without `keep` keeps none.
 */
function keptSessions(s: RunState, resets: readonly InstanceId[]): Map<InstanceId, string> {
  const out = new Map<InstanceId, string>();
  for (const r of resets) {
    const step = planStep(s, r);
    if (step?.kind !== 'agent' || step.session !== 'keep') continue;
    for (const k of s.inScope.get(parseInst(r).scope) ?? []) {
      const session = s.insts.get(k)?.session;
      if ((k === r || k.startsWith(`${r}#`)) && session !== undefined) out.set(k, session);
    }
  }
  return out;
}

/** A copy that gave up its place wants it back when something inside it can work again. */
function wake(s: RunState, id: InstanceId): void {
  for (const sc of scopeChain(parseInst(id).scope)) {
    const op = openerOf(sc);
    const m = op ? s.insts.get(op) : undefined;
    if (m && parseInst(m.id).n !== undefined && !m.holds && !TERMINAL.has(m.status)) m.status = 'ready';
  }
}

export function apply(s: RunState, e: EngineEvent): RunState {
  const b: EngineEventBody = e;
  if (b.type !== 'RunStarted' && !s.runId) broken(s, e, 'comes before the run started');
  if (e.seq !== s.seq + 1) broken(s, e, `follows seq ${String(s.seq)}`);
  s.seq = e.seq;
  // a command's idempotency key is used once (the runtime answers a repeat without writing)
  if ('key' in b && b.key !== undefined) {
    if (s.keys.has(b.key)) broken(s, e, `uses the key ${b.key}, which was used already`);
    s.keys.set(b.key, b.type);
  }
  switch (b.type) {
    case 'RunStarted': {
      if (s.runId) broken(s, e, 'starts a run that has started');
      s.runId = b.runId;
      s.plan = b.plan;
      s.project = b.project;
      s.versionHash = b.versionHash;
      if (b.version !== undefined) s.version = b.version;
      s.harness = b.harness;
      s.place = { ...b.place };
      if (b.layout !== undefined) s.layout = b.layout;
      s.bindings = b.bindings.map((x) => ({ capability: x.capability, servers: [...x.servers] }));
      s.workflow = b.workflow;
      s.inputs = { ...b.inputs };
      s.params = { ...b.params };
      s.secrets = { ...b.secrets };
      if (b.restartOf !== undefined) s.restartOf = b.restartOf;
      if (b.trial !== undefined) s.trial = { ...b.trial };
      if (b.repository !== undefined) s.repository = b.repository;
      if (b.continues) s.continues = { run: b.continues.run, commit: b.continues.commit, carry: new Set(b.continues.carry) };
      putScope(s, { id: b.workflow, workflow: b.workflow });
      break;
    }
    case 'InstanceCarried': {
      scopeOpen(s, e, b.inst);
      const c = s.continues;
      if (!c || !c.carry.has(b.inst) || c.run !== b.run || c.commit !== b.commit) broken(s, e, `carries ${b.inst}, which the run was not started to carry from ${b.run}`);
      if (s.carried.has(b.inst)) broken(s, e, `carries ${b.inst} a second time`);
      if (s.insts.has(b.inst)) broken(s, e, `carries ${b.inst}, which is in the run already`);
      s.carried.add(b.inst);
      putInst(s, { ...fresh(b.inst, s.attempts.get(b.inst) ?? 0, 'done'), carried: { run: b.run, commit: b.commit } });
      break;
    }
    case 'ScopeOpened':
      if (s.scopes.has(b.scope)) broken(s, e, `opens ${b.scope}, which is open`);
      if (b.parent !== undefined) instOf(s, e, b.parent);
      putScope(s, { id: b.scope, workflow: b.workflow, ...(b.parent ? { opener: b.parent } : {}), ...(b.copy ? { copy: { ...b.copy } } : {}) });
      break;
    case 'StepSkipped': {
      scopeOpen(s, e, b.inst);
      const st = s.insts.get(b.inst) ?? fresh(b.inst, s.attempts.get(b.inst) ?? 0, 'skipped');
      release(s, st);
      giveUp(s, st);
      st.status = 'skipped';
      putInst(s, st);
      // what it asked is no longer needed (`join: first` was met without it)
      for (const it of s.items.values()) if (!it.answered && (it.inst === b.inst || within(it.inst, childScope(b.inst)))) it.answered = { answer: 'expired', by: 'engine' };
      delete st.asked;
      break;
    }
    case 'Cancelled': {
      const st = instOf(s, e, b.inst);
      if (TERMINAL.has(st.status)) broken(s, e, `cancels ${b.inst}, which is ${st.status}`);
      // it, and everything inside it (a copy's whole scope), stops at once: its effects are given up
      // (the runtime tells their workers to stop) and what it asked is no longer needed
      const todo = [opened(b.inst)];
      const all = [st];
      for (let sc = todo.pop(); sc !== undefined; sc = todo.pop()) {
        for (const id of s.inScope.get(sc) ?? []) {
          const x = s.insts.get(id);
          if (x && !TERMINAL.has(x.status)) all.push(x);
        }
        for (const k of s.kids.get(sc) ?? []) todo.push(k);
      }
      for (const x of all) {
        release(s, x);
        giveUp(s, x);
        x.status = 'cancelled';
        delete x.halt;
        delete x.asked;
      }
      for (const it of s.items.values()) if (!it.answered && (it.inst === b.inst || within(it.inst, opened(b.inst)))) it.answered = { answer: 'expired', by: 'engine' };
      break;
    }
    case 'InstanceReady': {
      scopeOpen(s, e, b.inst);
      if (s.insts.has(b.inst)) broken(s, e, `makes ${b.inst} ready, which is in the run already`);
      s.attempts.set(b.inst, b.attempt);
      // ADR-0063: a try a loop sent back to a step that keeps its session starts in that session
      const session = s.kept.get(b.inst);
      s.kept.delete(b.inst);
      putInst(s, { ...fresh(b.inst, b.attempt), ...(b.line !== undefined ? { line: b.line } : {}), ...(session !== undefined ? { session } : {}) });
      break;
    }
    case 'WaitingForSlot':
      instOf(s, e, b.inst).status = 'waiting-slot';
      break;
    case 'SlotTaken': {
      const st = instOf(s, e, b.inst);
      st.holds = true;
      st.status = 'working';
      let set = s.slots.get(b.group);
      if (!set) s.slots.set(b.group, (set = new Set()));
      set.add(b.inst);
      break;
    }
    case 'SlotGiven': {
      const st = instOf(s, e, b.inst);
      release(s, st);
      // a copy whose work all waits on the person
      st.status = 'waiting-person';
      break;
    }
    case 'EffectRequested': {
      if (s.effects.has(b.id)) broken(s, e, `asks for the effect ${b.id} a second time`);
      const st = b.inst !== undefined ? instOf(s, e, b.inst) : undefined;
      s.effects.set(b.id, { id: b.id, ...(b.inst ? { inst: b.inst } : {}), input: b.input });
      if (st) {
        if (st.effect !== undefined) broken(s, e, `asks for a second effect for ${st.id} while ${st.effect} is in flight`);
        st.effect = b.id;
        st.phase = b.input.kind;
        if (st.status === 'ready') st.status = 'working';
        if (b.input.kind === 'script') st.tries = b.input.try;
        if (b.input.kind === 'deliver') {
          const hash = st.turn?.hashes[b.input.file];
          if (!hash) broken(s, e, `delivers ${b.input.file}, which the turn of ${st.id} did not write`);
          st.sending = { to: b.input.to, file: b.input.file, hash };
        }
        if (b.input.kind === 'turn') {
          // what the turn answers is judged afresh: its outputs, then each check
          if (b.input.fresh) delete st.session;
          delete st.say;
          delete st.note;
          // the person's note reached this turn (decide put it there)
          s.notes.delete(st.id);
          delete st.turn;
          delete st.check;
          delete st.saved;
          st.turnFacts = { from: e.at, calls: new Set(), bare: 0 };
        }
      }
      break;
    }
    case 'EffectDone': {
      const ef = liveEffect(s, e, b.id);
      if (!ef) break;
      ef.result = b.result;
      expire(s, b.id);
      if (b.result.kind === 'work') s.work = b.result;
      const st = ef.inst !== undefined ? waiter(s, e, ef) : undefined;
      if (!st) break;
      delete st.effect;
      st.last = b.result;
      st.phase = `${b.result.kind}:done`;
      const r = b.result;
      if ('head' in r && r.head !== undefined) st.head = r.head;
      if (r.kind === 'commit') st.committed = true;
      if (r.kind === 'worktree') {
        st.cwd = r.dir;
        st.branch = r.branch;
      }
      if (r.kind === 'snapshot') st.baseline = { ...r.hashes };
      if (r.kind === 'turn') {
        if (r.session) st.session = r.session;
        else delete st.session;
        st.turn = r;
        if (r.tokens) {
          const n = spentOf(r.tokens);
          st.spent = (st.spent ?? 0) + n;
          loopSpend(s, st.id, n);
        }
        delete st.untracked;
        if (st.turnFacts) st.turnFacts.to = e.at;
        // what this try changed against what was there before it began
        for (const [path, hash] of Object.entries(r.hashes)) if (hash !== null && hash !== (st.baseline?.[path] ?? null)) s.wrote.set(path, st.attempt);
      }
      if (r.kind === 'list') st.lines = r.lines;
      if (r.kind === 'save') {
        st.saved = true;
        if (r.branch) st.branch = r.branch;
      }
      if (r.kind === 'gather') st.gathered = (st.gathered ?? 0) + (r.ok ? 1 : 0);
      if (r.kind === 'check') {
        if (r.passed) st.check = (st.check ?? 0) + 1;
        else {
          st.checkTries++;
          // a failed check goes back to the agent, its output as written (assumption F21a: its last
          // CHECK_SAY characters); a check that printed nothing has nothing to tell it (decide halts)
          const said = r.output.trim().slice(-CHECK_SAY);
          if (said) st.say = said;
        }
      }
      break;
    }
    case 'EffectFailed': {
      const ef = liveEffect(s, e, b.id);
      if (!ef) break;
      ef.error = b.error;
      if (b.offBranch !== undefined) ef.offBranch = b.offBranch;
      expire(s, b.id);
      const st = ef.inst !== undefined ? waiter(s, e, ef) : undefined;
      if (!st) break;
      delete st.effect;
      st.phase = 'failed';
      st.error = b.error;
      // ADR-0063: a kept session its worker could not continue is gone: the halt's one way on is Retry, from the brief
      if (ef.input.kind === 'turn' && ef.input.keep === true) delete st.session;
      if (b.tracked !== undefined) st.tracked = b.tracked;
      else delete st.tracked;
      if (b.offBranch !== undefined) st.offBranch = b.offBranch;
      else delete st.offBranch;
      break;
    }
    case 'MessageDelivered':
    case 'MessageDropped': {
      const st = instOf(s, e, b.inst);
      const k = `${b.to}|${b.hash}`;
      if (st.sent?.has(k)) broken(s, e, `sends ${b.file} to ${b.to} a second time`);
      (st.sent ??= new Set()).add(k);
      delete st.sending;
      break;
    }
    case 'EffectStarted': {
      const ef = liveEffect(s, e, b.id);
      if (!ef) break;
      if (!STARTED_KINDS.has(ef.input.kind)) broken(s, e, `starts ${b.id}, a ${ef.input.kind}, which is redone safely and never marked started`);
      if (ef.started) broken(s, e, `starts ${b.id} a second time`);
      ef.started = true;
      delete ef.waiting;
      if (ef.inst !== undefined) for (const sc of scopeChain(parseInst(ef.inst).scope)) s.copiesOpen.add(sc);
      break;
    }
    case 'EffectWaiting': {
      const ef = liveEffect(s, e, b.id);
      if (!ef) break;
      if (!STARTED_KINDS.has(ef.input.kind)) broken(s, e, `waits for room for ${b.id}, a ${ef.input.kind}, which takes none`);
      if (ef.started) broken(s, e, `waits for room for ${b.id}, which started already`);
      ef.waiting = b.why;
      break;
    }
    case 'EffectProgress': {
      const ef = liveEffect(s, e, b.id);
      if (!ef) break;
      const pr = b.progress;
      const st = ef.inst !== undefined ? waiter(s, e, ef) : undefined;
      if (pr.kind === 'session' && st) st.session = pr.session;
      if (pr.kind === 'tool' && st?.turnFacts && ef.input.kind === 'turn') {
        if (pr.call !== undefined) st.turnFacts.calls.add(pr.call);
        else st.turnFacts.bare++;
      }
      if (pr.kind === 'permission') {
        if (!st) broken(s, e, `asks a permission inside ${ef.id}, which no step does`);
        if (s.items.has(pr.item)) broken(s, e, `asks ${pr.item}, which was asked already`);
        s.items.set(pr.item, { id: pr.item, inst: st.id, kind: 'permission', effect: b.id, question: `Allow ${pr.title}?`, answers: pr.options.map((o) => o.id), commentOn: [], show: [] });
      }
      break;
    }
    case 'Messaged':
    case 'MessageNotTaken':
      instOf(s, e, b.inst);
      break;
    case 'AskedPerson': {
      if (s.items.has(b.item)) broken(s, e, `asks ${b.item}, which was asked already`);
      const st = instOf(s, e, b.inst);
      s.items.set(b.item, { id: b.item, inst: b.inst, kind: b.kind, question: b.question, answers: [...b.answers], commentOn: [...b.commentOn], show: [...b.show] });
      release(s, st);
      st.status = 'waiting-person';
      st.asked = b.item;
      const cause = b.cause ?? b.question;
      st.lastCause = cause;
      if (cause.startsWith('question:')) st.lastQuestion = cause;
      break;
    }
    case 'Answered': {
      const it = s.items.get(b.item);
      if (!it) broken(s, e, `answers ${b.item}, which nothing asked`);
      if (it.answered) broken(s, e, `answers ${b.item}, which was answered already`);
      it.answered = { answer: b.answer, ...(b.comment !== undefined ? { comment: b.comment } : {}), ...(b.by ? { by: b.by } : {}) };
      // a permission's answer goes back into its turn: the step itself waits on nothing
      if (it.kind === 'permission') break;
      const st = instOf(s, e, it.inst);
      if (st.asked !== b.item) broken(s, e, `answers ${b.item}, which ${st.id} no longer waits on`);
      delete st.asked;
      st.status = 'ready';
      st.phase = 'answered';
      if (it.kind === 'gate') st.answer = { answer: b.answer, ...(b.comment !== undefined ? { comment: b.comment } : {}) };
      else st.say = b.comment ?? b.answer;
      wake(s, st.id);
      break;
    }
    case 'InstanceDone': {
      scopeOpen(s, e, b.inst);
      s.redo.delete(b.inst);
      const st = s.insts.get(b.inst) ?? fresh(b.inst, s.attempts.get(b.inst) ?? 0);
      if (st.effect !== undefined) broken(s, e, `ends ${b.inst} while its effect ${st.effect} is in flight`);
      release(s, st);
      st.status = 'done';
      if (b.branch) st.branch = b.branch;
      if (b.head !== undefined) s.head = b.head;
      putInst(s, st);
      s.forced.delete(b.inst);
      break;
    }
    case 'LoopWentBack': {
      // the try that sent it back, read before the reset starts it again
      const back = s.insts.get(b.from)?.attempt;
      // ADR-0063: what a step that keeps its session worked in, read before the reset forgets it
      const keep = keptSessions(s, b.resets);
      // ADR-0069: the loop's own spend stays when it goes back; only an outer loop's reset starts it again
      const spent = s.loopSpent.get(b.loop);
      for (const r of b.resets) forget(s, r);
      if (spent !== undefined) s.loopSpent.set(b.loop, spent);
      for (const [k, session] of keep) s.kept.set(k, session);
      if (back !== undefined) s.sentBack.set(b.to, { loop: b.loop.slice(b.loop.lastIndexOf('|') + 1), back });
      s.loops.set(b.loop, b.count);
      s.loopFrom.set(b.loop, b.from);
      if (b.feedback !== undefined) s.feedback.set(b.to, b.feedback);
      else s.feedback.delete(b.to);
      break;
    }
    case 'Jumped': {
      for (const k of b.skipped) {
        scopeOpen(s, e, k);
        const st = s.insts.get(k) ?? fresh(k, s.attempts.get(k) ?? 0);
        release(s, st);
        giveUp(s, st);
        st.status = 'skipped';
        putInst(s, st);
      }
      forget(s, b.to);
      s.forced.add(b.to);
      break;
    }
    case 'Halted': {
      scopeOpen(s, e, b.inst);
      const st = s.insts.get(b.inst) ?? fresh(b.inst, s.attempts.get(b.inst) ?? 0);
      if (st.effect !== undefined) broken(s, e, `halts ${b.inst} while its effect ${st.effect} is in flight`);
      release(s, st);
      st.status = 'halted';
      // a 1.0 log names no kind: its conflict and loop halts say so by what they carry
      const kind: HaltKind = b.kind ?? (b.redo !== undefined ? 'conflict' : b.loop !== undefined ? 'loop' : 'step');
      st.halt = { id: haltId(e.seq), kind, why: b.why, ...(b.loop ? { loop: b.loop } : {}), ...(b.redo ? { redo: b.redo } : {}), ...(b.tracked ? { tracked: b.tracked } : {}), ...(b.offBranch ? { offBranch: b.offBranch } : {}), ...(b.budget ? { budget: b.budget } : {}) };
      putInst(s, st);
      // a scope this halt leaves with no turn or script at work holds no worker: its next start is a new one (ADR-0061 amendment 1)
      for (const sc of scopeChain(parseInst(b.inst).scope)) if (!atWork(s, sc)) s.copiesOpen.delete(sc);
      break;
    }
    case 'HaltResumed': {
      const st = instOf(s, e, b.inst);
      if (st.status !== 'halted' || st.halt?.id !== b.halt) broken(s, e, `resumes ${b.halt} of ${b.inst}, which ${st.halt ? `waits on ${st.halt.id}` : `is ${st.status}`}`);
      const allowed = haltActions(s, st).find((a) => a.action === b.action);
      if (!allowed) broken(s, e, `resumes ${b.halt} by ${b.action}, which that halt does not allow`);
      if (allowed.note === 'none' && b.note !== undefined) broken(s, e, `gives ${b.halt} a note, which no step after it takes`);
      if (allowed.note === 'required' && b.note === undefined) broken(s, e, `continues ${b.halt} with no note to tell the agent`);
      resume(s, st, b.action, b.note, true);
      break;
    }
    case 'RetryPressed': {
      // a 1.0 log's Retry: it went on in the agent's session when there was one and a note, else afresh
      const st = instOf(s, e, b.inst);
      if (st.status !== 'halted' || !st.halt) broken(s, e, `retries ${b.inst}, which is ${st.status}, not halted`);
      // its loop's note went back as the loop's feedback (the LoopWentBack after it), not as a note
      resume(s, st, st.session && b.note ? 'continue' : 'retry', b.note, st.halt.loop === undefined);
      break;
    }
    case 'RunHalted': {
      // ADR-0051 amendment 2: once per failed run-level effect, and only while the run has not ended
      if (s.ended) broken(s, e, 'halts a run that has ended');
      if (s.runHalt) broken(s, e, `halts the run, which waits on ${s.runHalt.id} already`);
      const ef = s.effects.get(b.effect);
      if (!ef || ef.inst !== undefined || ef.error === undefined || ef.retried === true) broken(s, e, `halts the run on ${b.effect}, which is not a run-level effect that failed and waits on the person`);
      s.runHalt = { id: haltId(e.seq), effect: b.effect, kind: b.kind, why: b.why, ...(b.offBranch ? { offBranch: b.offBranch } : {}) };
      break;
    }
    case 'RunHaltResumed': {
      const h = s.runHalt;
      if (s.ended || h?.id !== b.halt) broken(s, e, `resumes ${b.halt}, which the run ${h ? `does not wait on (it waits on ${h.id})` : 'does not wait on'}`);
      if (!runHaltActions(s).some((a) => a.action === b.action)) broken(s, e, `resumes ${b.halt} by ${b.action}, which that halt does not allow`);
      // the failed effect is sent on: the scheduler asks for its reading again, and never halts on it again
      must(s.effects.get(h.effect), s.runId, `the effect ${h.effect} of ${h.id}`).retried = true;
      delete s.runHalt;
      break;
    }
    case 'ScopeEnded': {
      const sc = s.scopes.get(b.scope);
      if (!sc) broken(s, e, `ends ${b.scope}, which is not open`);
      if (sc.ended !== undefined) broken(s, e, `ends ${b.scope}, which ended already`);
      sc.ended = b.result;
      if (b.scope === s.workflow) s.rootEnd = b.result;
      s.copiesOpen.delete(b.scope);
      break;
    }
    case 'Stopped':
      if (s.stopped) broken(s, e, 'stops a run that is stopped');
      s.stopped = true;
      for (const st of s.insts.values()) if (st.status === 'working') st.status = 'stopped';
      // what was asked inside a turn cannot be answered once the turn is stopped; an effect no worker
      // began (asked for, or waiting for room) is given up now, so a stopped run has nothing in
      // flight it will never start (FLOW-128); Resume asks for it again. One a worker began stays in
      // flight until Resume (its worker is told to stop, and its late answer is not recorded).
      for (const ef of s.effects.values()) {
        if (ef.result || ef.error || ef.abandoned) continue;
        expire(s, ef.id);
        if (!ef.started) askAgain(s, ef, false);
      }
      break;
    case 'Resumed': {
      s.stopped = false;
      // what Stop ended works again: the scheduler asks for its work again below
      for (const st of s.insts.values()) if (st.status === 'stopped') st.status = 'working';
      // what is still in flight is given up and asked for again; after a crash, a turn or a script
      // that had begun halts instead (D6)
      for (const ef of s.effects.values()) {
        if (ef.result || ef.error || ef.abandoned) continue;
        expire(s, ef.id);
        askAgain(s, ef, b.crash === true);
      }
      break;
    }
    case 'RunEnded':
      if (s.ended) broken(s, e, 'ends a run that has ended');
      s.ended = { result: b.result, notice: b.notice, ...(b.by !== undefined ? { by: b.by } : {}), ...(b.why !== undefined ? { why: b.why } : {}) };
      if (b.head !== undefined) s.head = b.head;
      // a run given up gives up what is in flight: the runtime tells each worker to stop (F6)
      for (const ef of s.effects.values()) {
        if (ef.result || ef.error || ef.abandoned) continue;
        ef.abandoned = true;
        expire(s, ef.id);
        const st = ef.inst ? s.insts.get(ef.inst) : undefined;
        if (st?.effect === ef.id) delete st.effect;
      }
      break;
    case 'RunFaulted':
      s.faulted = b.why;
      break;
    case 'RunControlled': {
      // ADR-0060: when steps start, never what runs; the scheduler reads `controls`
      if (!s.runId) broken(s, e, 'sets a control on a run that has not started');
      if (s.ended) broken(s, e, 'sets a control on a run that has ended');
      if (controlSetting(b.change) !== controlSetting(b.prior)) broken(s, e, 'replaces a control of another setting');
      if (!sameControl(b.prior, standing(s.controls, b.change))) broken(s, e, `replaces ${JSON.stringify(b.prior)}, which is not what stands`);
      if (b.undoes !== undefined) {
        const was = s.controlled.get(b.undoes);
        // an undo is a fact of its own, which nothing undoes again: the person sets the control anew
        if (!was || was.undoes !== undefined || was.undoneBy !== undefined || was.replacedBy !== undefined) broken(s, e, `undoes the control set at ${String(b.undoes)}, which is not one that stands`);
        if (!sameControl(b.change, was.prior)) broken(s, e, `undoes the control set at ${String(b.undoes)} with another value than it replaced`);
        was.undoneBy = e.seq;
      }
      const setting = controlSetting(b.change);
      for (const c of s.controlled.values()) if (c.seq !== b.undoes && c.undoneBy === undefined && c.replacedBy === undefined && controlSetting(c.change) === setting) c.replacedBy = e.seq;
      putControl(s.controls, b.change);
      s.controlled.set(e.seq, { seq: e.seq, at: e.at, change: b.change, prior: b.prior, ...(b.by !== undefined ? { by: b.by } : {}), ...(b.via !== undefined ? { via: b.via } : {}), ...(b.undoes !== undefined ? { undoes: b.undoes } : {}) });
      break;
    }
    case 'WorkCommitted':
      // a fact about the run's branch, never a move of the run: it stays as it ended (QA P11-1)
      if (!s.ended) broken(s, e, 'commits the work of a run that has not ended');
      s.work = b.work;
      if (b.work.head !== undefined) s.head = b.work.head;
      break;
  }
  return s;
}

/**
 * How a halt may go on, and whether each way takes the person's note (ADR-0051): every halt can be
 * retried; an agent's own halt (not a conflict or a loop) can also continue in its session, which
 * needs words to tell it. A note is taken only where the step that works next is one agent that
 * takes turns: the note reaches its next turn.
 */
export interface HaltOption {
  action: HaltAction;
  note: 'none' | 'optional' | 'required';
}

export function haltActions(s: RunState, st: InstState): HaltOption[] {
  const h = st.halt;
  if (st.status !== 'halted' || !h) return [];
  // run files committed to a branch of the run: taken off, the step goes on where it stood (ADR-0049 amendment 2)
  if (h.tracked !== undefined) return [{ action: 'untrack', note: 'none' }];
  const fromBrief: HaltOption['note'] = takesTurns(s, haltTarget(s, st, h)) ? 'optional' : 'none';
  if (h.offBranch !== undefined) {
    // a checkout of the run left on another branch: put back, the step's work is done again (ADR-0049 amendment 3); a plain retry would meet it again
    const back: HaltOption = { action: 'rebranch', note: 'none' };
    // the step's own worktree (not the run checkout, nor an item's worktree its parent integrates): or left as it is, and
    // the step done again in a new one from the run branch, which a worktree with uncommitted changes needs (ADR-0049 amendment 4)
    return st.branch !== undefined && h.offBranch.expected === st.branch ? [back, { action: 'newWorktree', note: fromBrief }] : [back];
  }
  const out: HaltOption[] = [{ action: 'retry', note: fromBrief }];
  if ((h.kind === 'step' || h.kind === 'crash' || h.kind === 'worker') && st.session !== undefined && takesTurns(s, st.id)) out.push({ action: 'continue', note: 'required' });
  return out;
}

/**
 * ADR-0051 amendment 2: how the run's own halt may go on: its reading asked again (`retry`), or, when
 * it found the checkout on another branch, the checkout put back first, then read again (`rebranch`). No agent works
 * next, so neither takes a note. Abandon is the run's `abandon` command, not a way on.
 */
export function runHaltActions(s: RunState): HaltOption[] {
  const h = s.runHalt;
  if (!h || s.ended) return [];
  // a checkout left on another branch: put back first, as a step's halt does (ADR-0049 amendment 3); a plain retry would meet it again
  return [{ action: h.offBranch !== undefined ? 'rebranch' : 'retry', note: 'none' }];
}

/** The step that works next when a halt goes on: the item a conflict does again, the step a loop goes back to, else the halted step itself. */
export function haltTarget(s: RunState, st: InstState, h: Halt): InstanceId {
  if (h.redo !== undefined) return h.redo;
  if (h.loop !== undefined) {
    const l = loopOf(s, st.id, h.loop);
    if (!l) throw new EngineFault(s.runId, `${st.id} halted on the loop ${h.loop}, which its step does not have.`);
    return instId(parseInst(st.id).scope, l.to);
  }
  return st.id;
}

/** The loop of a step's routes that a scoped key (`<scope>|<key>`) names. */
export function loopOf(s: RunState, id: InstanceId, scoped: string): PlanLoop | undefined {
  const step = planStep(s, id);
  if (!step) return undefined;
  const p = parseInst(id);
  for (const r of routesOf(step)) if ('loop' in r && `${p.scope}|${r.loop.key}` === scoped) return r.loop;
  return undefined;
}

/** The plan's step of an instance: its scope's workflow, then the step. */
export function planStep(s: RunState, id: InstanceId): PlanStep | undefined {
  const p = parseInst(id);
  const sc = s.scopes.get(p.scope);
  return sc ? s.plan.workflows[sc.workflow]?.steps[p.step] : undefined;
}

/** Whether an instance is one agent that takes turns (an agent step, or one item of a step over items). */
function takesTurns(s: RunState, id: InstanceId): boolean {
  const step = planStep(s, id);
  return step?.kind === 'agent' && (step.items === undefined || parseInst(id).n !== undefined);
}

/**
 * A halted step goes on (ADR-0051), the same for every kind of halt: a conflict's item is done
 * again; `continue` tells the agent's session the note; `retry` starts its work again and the note
 * waits for the next turn of the step that works next (`notes`). `noted`: the note goes there (a
 * 1.0 Retry on a loop sent its note as the loop's feedback instead).
 */
function resume(s: RunState, st: InstState, action: HaltAction, note: string | undefined, noted: boolean): void {
  const h = must(st.halt, s.runId, `the halt of ${st.id}`);
  const target = haltTarget(s, st, h);
  // work that conflicts with what was merged since it began is done again
  if (h.redo !== undefined) {
    forget(s, h.redo);
    s.redo.add(h.redo);
  }
  delete st.halt;
  delete st.error;
  delete st.tracked;
  delete st.offBranch;
  st.status = 'ready';
  st.phase = 'retried';
  st.checkTries = 0;
  // ADR-0069: every way on from a halt is a new try, with its token limit whole again
  delete st.spent;
  delete st.lastCause;
  if (action === 'untrack') {
    // the files are off the branch: what the step did stands, and it goes on from there (its turn
    // is not asked again; an effect that stopped on them is asked again)
    if (st.turn !== undefined) st.untracked = true;
  } else if (action === 'continue') {
    // its session is told the note: what it did stays as it is
    if (note !== undefined) st.say = note;
  } else {
    // retry, and rebranch (ADR-0049 amendment 3): the checkout is back on its branch, and the work
    // done off it is not on that branch, so it is done again from the start
    if (action === 'newWorktree') {
      // ADR-0049 amendment 4: the next attempt, so its worktree is a new one from the run branch; the
      // old one and its branch are left as they are, and its branch is never integrated
      st.attempt = (s.attempts.get(st.id) ?? st.attempt) + 1;
      s.attempts.set(st.id, st.attempt);
      delete st.branch;
    }
    delete st.session;
    delete st.cwd;
    delete st.baseline;
    delete st.turn;
    delete st.check;
    delete st.saved;
    delete st.committed;
    if (note !== undefined && noted) s.notes.set(target, note);
  }
  if (st.last?.kind === 'integrate') delete st.last;
  // a copy or nested block retried runs its workflow again from the start
  const child = childScope(st.id);
  for (const k of [...s.scopes.keys()]) if (k === child || within(k, child)) dropScope(s, k);
  for (const k of [...s.insts.keys()]) if (within(k, child)) dropInst(s, k);
  delete st.lines;
  delete st.gathered;
  wake(s, st.id);
}

/** The effects that act outside the engine's control and may not be redone safely (decision D6). */
export const STARTED_KINDS: ReadonlySet<EffectInput['kind']> = new Set(['turn', 'script']);

/** Why a step halts when its turn or script may have half-run (decision D6). */
function halfDone(i: Extract<EffectInput, { kind: 'turn' | 'script' }>): string {
  return i.kind === 'turn'
    ? `${i.step} was working when the engine stopped, so its turn may have done part of its work. Look at what it left, then retry it from its brief or continue it in its session.`
    : `The script ${i.script} was running when the engine stopped, so it may have done part of its work. Look at what it left, then retry it.`;
}

/**
 * An effect in flight is given up, and its step asks for it again (a turn afresh from its brief);
 * but a turn or a script that had begun when the engine went down (`crash`) may have done part of
 * its work, so its step halts and the person decides (decision D6): it is never redone on its own.
 */
function askAgain(s: RunState, ef: EffectState, crash: boolean): void {
  ef.abandoned = true;
  const st = ef.inst ? s.insts.get(ef.inst) : undefined;
  if (!st || st.effect !== ef.id) return;
  delete st.effect;
  // only a turn or a script is ever marked started (the fold refuses any other)
  if (crash && ef.started && (ef.input.kind === 'turn' || ef.input.kind === 'script')) {
    st.phase = 'crashed';
    st.error = halfDone(ef.input);
    return;
  }
  st.phase = ef.input.kind === 'turn' ? 'resumed' : `${ef.input.kind}:again`;
  // a turn that never began is asked again afresh, but one that keeps its session goes on in it (ADR-0063)
  if (ef.input.kind === 'turn' && ef.input.keep !== true) delete st.session;
}

/** The instance an effect's answer is for: it must still be waiting for exactly that effect. */
function waiter(s: RunState, e: EngineEvent, ef: EffectState): InstState {
  const st = instOf(s, e, must(ef.inst, s.runId, `the instance of ${ef.id}`));
  if (st.effect !== ef.id) broken(s, e, `answers ${ef.id}, which ${st.id} no longer waits for`);
  return st;
}

/** Whether a turn or a script inside `scope` began and is not answered or given up. */
function atWork(s: RunState, scope: ScopeId): boolean {
  for (const ef of s.effects.values()) if (ef.started === true && ef.inst !== undefined && !ef.result && !ef.error && !ef.abandoned && within(ef.inst, scope)) return true;
  return false;
}

/** Effects asked for and not answered yet (what the runtime must have a worker doing). */
export function inFlight(s: RunState): EffectState[] {
  return [...s.effects.values()].filter((e) => !e.result && !e.error && !e.abandoned);
}

/**
 * The run's status, worked out in one place (QA P11-1): the engine API's run list and the run view
 * both read it. What came after the end (a person's commit) never changes it.
 */
export function statusOf(r: { faulted: boolean; ended: boolean; stopped: boolean; halted: boolean }): RunStatus {
  return r.faulted ? 'faulted' : r.ended ? 'ended' : r.stopped ? 'stopped' : r.halted ? 'halted' : 'running';
}

/** `statusOf` a run's folded state. */
export function runStatus(s: RunState): RunStatus {
  return statusOf({ faulted: s.faulted !== undefined, ended: s.ended !== undefined, stopped: s.stopped, halted: s.runHalt !== undefined || [...s.insts.values()].some((st) => st.status === 'halted') });
}
