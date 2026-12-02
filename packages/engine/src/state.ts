/**
 * Run state = fold(log). `apply` is the only code that changes state, one event at a time, and
 * it is pure: the same events always give the same state. Every reader (the scheduler, the run
 * page, the terminal, MCP) reads this, so none can disagree (docs/engine-spec.md §State).
 */
import { EMPTY_PLAN, type EffectInput, type EffectResult, type EngineEvent, type EngineEventBody, type InstanceId, type RunPlanContract, type ScopeId } from '@flowbench/contracts';
import { childScope, openerOf, parseInst, scopeChain, within } from './ids.js';

/** Where one instance is. Exactly one at a time. */
export type Status =
  /** Not reached yet (no entry in `insts`). */
  | 'pending'
  /** Reached: it may work once it has a place. */
  | 'ready'
  /** Its group is full: it starts when a place frees. */
  | 'waiting-slot'
  | 'working'
  /** A question or a gate is on the person. */
  | 'waiting-person'
  /** It cannot go on; the person decides (Retry). */
  | 'halted'
  | 'done'
  /** A branch not taken. */
  | 'skipped';

export const TERMINAL: ReadonlySet<Status> = new Set(['done', 'skipped']);
/** Statuses that want the machine: ready to start, waiting for a place, or at work. */
export const ACTIVE: ReadonlySet<Status> = new Set(['ready', 'waiting-slot', 'working']);

export interface InstState {
  id: InstanceId;
  status: Status;
  attempt: number;
  /** The item or copy line it runs for. */
  line?: string;
  /** Holds a place in its group (items of a step, copies of a block). */
  holds?: boolean;
  /** The last thing that happened to it: `<effect kind>` while one is in flight, `<kind>:done` after. */
  phase?: string;
  /** The effect in flight, if any. */
  effect?: string;
  last?: EffectResult;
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
  check?: number;
  checkTries: number;
  /** What the next turn tells its session (the person's answer). */
  say?: string;
  sameAsks: number;
  lastCause?: string;
  asked?: string;
  note?: string;
  // steps with items or copies
  lines?: string[] | null;
  gathered?: number;
  // gates
  answer?: { answer: string; comment?: string };
  // scripts
  tries: number;
  halt?: { why: string; loop?: string; redo?: InstanceId };
}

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
}

export interface RunState {
  runId: string;
  plan: RunPlanContract;
  versionHash: string;
  version?: number;
  workflow: string;
  inputs: Record<string, string>;
  params: Record<string, string>;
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
  /** Items Retry sends to be done again (a conflict): they run even after `join: first` is met. */
  redo: Set<InstanceId>;
  /** What a loop kept for the step it sent the run back to (a reviewer's words, a failed check's report). */
  feedback: Map<InstanceId, string>;
  /** Steps an exhausted loop sends the run to, run outside their stage's turn. */
  forced: Set<InstanceId>;
  /** Instances a loop sent back: a try that finds nothing to change keeps what it wrote before. */
  rerun: Set<InstanceId>;
  /** Instances by the scope they are in (an index of `insts`, kept by putInst/dropInst). */
  inScope: Map<ScopeId, Set<InstanceId>>;
  /** Scopes by the scope their opener is in (an index of `scopes`, kept by putScope/dropScope). */
  kids: Map<ScopeId, Set<ScopeId>>;
  stopped: boolean;
  /** The engine broke one of its own rules: what it found. The run moves no further. */
  faulted?: string;
  ended?: { result: string; notice: string };
  /** The root's end, waiting for what the repository holds (the `work` effect). */
  rootEnd?: string;
}

export function emptyState(): RunState {
  return {
    runId: '',
    plan: EMPTY_PLAN,
    versionHash: '',
    workflow: '',
    inputs: {},
    params: {},
    seq: 0,
    scopes: new Map(),
    insts: new Map(),
    attempts: new Map(),
    slots: new Map(),
    effects: new Map(),
    items: new Map(),
    loops: new Map(),
    loopFrom: new Map(),
    redo: new Set(),
    feedback: new Map(),
    forced: new Set(),
    rerun: new Set(),
    inScope: new Map(),
    kids: new Map(),
    stopped: false,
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

/** A permission asked inside an effect that ended, failed or was given up: nobody can answer it now. */
function expire(s: RunState, effect: string): void {
  for (const it of s.items.values()) if (it.effect === effect && !it.answered) it.answered = { answer: 'expired', by: 'engine' };
}

export function fold(events: Iterable<EngineEvent>): RunState {
  const s = emptyState();
  for (const e of events) apply(s, e);
  return s;
}

const fresh = (id: InstanceId, attempt: number, status: Status = 'ready'): InstState => ({ id, status, attempt, checkTries: 0, sameAsks: 0, tries: 0 });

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
}

/** A copy that gave up its place wants it back when something inside it can work again. */
function wake(s: RunState, id: InstanceId): void {
  for (const sc of scopeChain(parseInst(id).scope)) {
    const op = openerOf(sc);
    const m = op ? s.insts.get(op) : undefined;
    if (m && parseInst(m.id).n !== undefined && !m.holds && m.status !== 'done' && m.status !== 'skipped') m.status = 'ready';
  }
}

export function apply(s: RunState, e: EngineEvent): RunState {
  s.seq = e.seq;
  const b: EngineEventBody = e;
  switch (b.type) {
    case 'RunStarted': {
      s.runId = b.runId;
      s.plan = b.plan;
      s.versionHash = b.versionHash;
      if (b.version !== undefined) s.version = b.version;
      s.workflow = b.workflow;
      s.inputs = { ...b.inputs };
      s.params = { ...b.params };
      putScope(s, { id: b.workflow, workflow: b.workflow });
      break;
    }
    case 'ScopeOpened':
      putScope(s, { id: b.scope, workflow: b.workflow, ...(b.parent ? { opener: b.parent } : {}), ...(b.copy ? { copy: { ...b.copy } } : {}) });
      break;
    case 'StepSkipped': {
      const st = s.insts.get(b.inst) ?? fresh(b.inst, s.attempts.get(b.inst) ?? 0, 'skipped');
      release(s, st);
      st.status = 'skipped';
      putInst(s, st);
      // what it asked is no longer needed (`join: first` was met without it)
      for (const it of s.items.values()) if (!it.answered && (it.inst === b.inst || within(it.inst, childScope(b.inst)))) it.answered = { answer: 'expired', by: 'engine' };
      delete st.asked;
      break;
    }
    case 'InstanceReady': {
      s.attempts.set(b.inst, b.attempt);
      putInst(s, { ...fresh(b.inst, b.attempt), ...(b.line !== undefined ? { line: b.line } : {}) });
      break;
    }
    case 'WaitingForSlot': {
      const st = s.insts.get(b.inst);
      if (st) st.status = 'waiting-slot';
      break;
    }
    case 'SlotTaken': {
      const st = s.insts.get(b.inst);
      if (!st) break;
      st.holds = true;
      st.status = 'working';
      let set = s.slots.get(b.group);
      if (!set) s.slots.set(b.group, (set = new Set()));
      set.add(b.inst);
      break;
    }
    case 'SlotGiven': {
      const st = s.insts.get(b.inst);
      if (!st) break;
      release(s, st);
      // a copy whose work all waits on the person
      st.status = 'waiting-person';
      break;
    }
    case 'EffectRequested': {
      s.effects.set(b.id, { id: b.id, ...(b.inst ? { inst: b.inst } : {}), input: b.input });
      const st = b.inst ? s.insts.get(b.inst) : undefined;
      if (st) {
        st.effect = b.id;
        st.phase = b.input.kind;
        if (st.status === 'ready') st.status = 'working';
        if (b.input.kind === 'script') st.tries = b.input.try;
        if (b.input.kind === 'turn') {
          // what the turn answers is judged afresh: its outputs, then each check
          if (b.input.fresh) delete st.session;
          delete st.say;
          delete st.note;
          delete st.turn;
          delete st.check;
          delete st.saved;
        }
      }
      break;
    }
    case 'EffectDone': {
      const ef = s.effects.get(b.id);
      if (!ef || ef.result || ef.abandoned) break;
      ef.result = b.result;
      expire(s, b.id);
      if (ef.input.kind === 'work' && s.rootEnd === undefined) break;
      const st = ef.inst ? s.insts.get(ef.inst) : undefined;
      if (!st || st.effect !== b.id) break;
      delete st.effect;
      st.last = b.result;
      st.phase = `${b.result.kind}:done`;
      const r = b.result;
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
          // a failed check goes back to the agent, its output as written
          st.checkTries++;
          st.say = r.output.trim().slice(-4000) || 'The check failed.';
        }
      }
      break;
    }
    case 'EffectFailed': {
      const ef = s.effects.get(b.id);
      if (!ef || ef.result || ef.abandoned) break;
      ef.error = b.error;
      expire(s, b.id);
      const st = ef.inst ? s.insts.get(ef.inst) : undefined;
      if (!st || st.effect !== b.id) break;
      delete st.effect;
      st.phase = 'failed';
      st.error = b.error;
      break;
    }
    case 'EffectProgress': {
      const ef = s.effects.get(b.id);
      if (!ef || ef.result || ef.error || ef.abandoned) break;
      const pr = b.progress;
      const st = ef.inst ? s.insts.get(ef.inst) : undefined;
      if (pr.kind === 'session' && st) st.session = pr.session;
      if (pr.kind === 'permission' && ef.inst)
        s.items.set(pr.item, { id: pr.item, inst: ef.inst, kind: 'permission', effect: b.id, question: `Allow ${pr.title}?`, answers: pr.options.map((o) => o.id), commentOn: [], show: [] });
      break;
    }
    case 'Messaged':
      break;
    case 'AskedPerson': {
      s.items.set(b.item, { id: b.item, inst: b.inst, kind: b.kind, question: b.question, answers: [...b.answers], commentOn: [...b.commentOn], show: [...b.show] });
      const st = s.insts.get(b.inst);
      if (!st) break;
      release(s, st);
      st.status = 'waiting-person';
      st.asked = b.item;
      const cause = b.cause ?? b.question;
      st.sameAsks = cause === st.lastCause ? st.sameAsks + 1 : 0;
      st.lastCause = cause;
      break;
    }
    case 'Answered': {
      const it = s.items.get(b.item);
      if (!it || it.answered) break;
      it.answered = { answer: b.answer, ...(b.comment !== undefined ? { comment: b.comment } : {}), ...(b.by ? { by: b.by } : {}) };
      const st = s.insts.get(it.inst);
      if (!st || st.asked !== b.item) break;
      delete st.asked;
      st.status = 'ready';
      st.phase = 'answered';
      if (it.kind === 'gate') st.answer = { answer: b.answer, ...(b.comment !== undefined ? { comment: b.comment } : {}) };
      else st.say = b.comment ?? b.answer;
      wake(s, st.id);
      break;
    }
    case 'InstanceDone': {
      s.redo.delete(b.inst);
      const st = s.insts.get(b.inst) ?? fresh(b.inst, s.attempts.get(b.inst) ?? 0);
      release(s, st);
      st.status = 'done';
      if (b.branch) st.branch = b.branch;
      putInst(s, st);
      s.forced.delete(b.inst);
      break;
    }
    case 'LoopWentBack': {
      for (const r of b.resets) forget(s, r);
      s.loops.set(b.loop, b.count);
      s.loopFrom.set(b.loop, b.from);
      for (const r of b.resets) s.rerun.add(r);
      s.rerun.add(b.to);
      if (b.feedback !== undefined) s.feedback.set(b.to, b.feedback);
      else s.feedback.delete(b.to);
      break;
    }
    case 'Jumped': {
      for (const k of b.skipped) {
        const st = s.insts.get(k) ?? fresh(k, s.attempts.get(k) ?? 0);
        release(s, st);
        st.status = 'skipped';
        putInst(s, st);
      }
      forget(s, b.to);
      s.forced.add(b.to);
      break;
    }
    case 'Halted': {
      const st = s.insts.get(b.inst) ?? fresh(b.inst, s.attempts.get(b.inst) ?? 0);
      release(s, st);
      st.status = 'halted';
      st.halt = { why: b.why, ...(b.loop ? { loop: b.loop } : {}), ...(b.redo ? { redo: b.redo } : {}) };
      putInst(s, st);
      break;
    }
    case 'RetryPressed': {
      const st = s.insts.get(b.inst);
      if (!st || st.status !== 'halted') break;
      // work that conflicts with what was merged since it began is done again
      if (st.halt?.redo) {
        forget(s, st.halt.redo);
        s.redo.add(st.halt.redo);
      }
      delete st.halt;
      delete st.error;
      st.status = 'ready';
      st.phase = 'retried';
      st.checkTries = 0;
      st.sameAsks = 0;
      delete st.lastCause;
      if (b.note !== undefined) st.note = b.note;
      // continued in its session when there is something to tell it; otherwise it starts afresh
      if (!(st.session && b.note)) {
        delete st.session;
        delete st.cwd;
        delete st.baseline;
        delete st.turn;
        delete st.check;
        delete st.saved;
        delete st.committed;
      }
      if (st.last?.kind === 'integrate') delete st.last;
      // a copy or nested block retried runs its workflow again from the start
      const child = childScope(st.id);
      for (const k of [...s.scopes.keys()]) if (k === child || within(k, child)) dropScope(s, k);
      for (const k of [...s.insts.keys()]) if (within(k, child)) dropInst(s, k);
      delete st.lines;
      delete st.gathered;
      wake(s, st.id);
      break;
    }
    case 'ScopeEnded': {
      const sc = s.scopes.get(b.scope);
      if (sc) sc.ended = b.result;
      if (b.scope === s.workflow) s.rootEnd = b.result;
      break;
    }
    case 'Stopped':
      s.stopped = true;
      // what was asked inside a turn cannot be answered once the turn is stopped
      for (const ef of s.effects.values()) if (!ef.result && !ef.error && !ef.abandoned) expire(s, ef.id);
      break;
    case 'Resumed': {
      s.stopped = false;
      // what was in flight is given up: the scheduler asks again (a turn starts afresh from its brief)
      for (const ef of s.effects.values()) {
        if (ef.result || ef.error || ef.abandoned) continue;
        ef.abandoned = true;
        expire(s, ef.id);
        const st = ef.inst ? s.insts.get(ef.inst) : undefined;
        if (!st || st.effect !== ef.id) continue;
        delete st.effect;
        st.phase = ef.input.kind === 'turn' ? 'resumed' : `${ef.input.kind}:again`;
        if (ef.input.kind === 'turn') delete st.session;
      }
      break;
    }
    case 'RunEnded':
      s.ended = { result: b.result, notice: b.notice };
      break;
    case 'RunFaulted':
      s.faulted = b.why;
      break;
  }
  return s;
}

/** Effects asked for and not answered yet (what the runtime must have a worker doing). */
export function inFlight(s: RunState): EffectState[] {
  return [...s.effects.values()].filter((e) => !e.result && !e.error && !e.abandoned);
}
