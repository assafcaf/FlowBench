/**
 * Run controls (ADR-0060): what a person may set on a running run, proven against the run before
 * it becomes a `RunControlled` fact. A control changes when steps start, never what runs: every
 * value the workflow fixes (its fan-out, its steps, its copies) bounds what is accepted here.
 *
 * Pure: the same state and change always give the same answer, so the command, its tests and
 * any reader agree on what a run accepts.
 */
import type { ControlChange, InstanceId, RunPlanContract, RunPriority, ScopeId, ServiceError } from '@flowbench/contracts';
import { opened, openerOf, parseInst, scopeChain, within } from './ids.js';
import { TERMINAL, planStep, sameControl, standing, type ControlSet, type RunState } from './state.js';

/** A step of the plan that runs at most `max` items or copies at once: what a cap may narrow. */
export interface FanOut {
  /** `<workflow id>.<step id>`, as a cap names it. */
  key: string;
  name: string;
  kind: 'items' | 'copies';
  max: number;
}

/** Every fan-out step of a plan, in plan order. */
export function fanOuts(plan: RunPlanContract): FanOut[] {
  const out: FanOut[] = [];
  for (const [wf, w] of Object.entries(plan.workflows)) {
    for (const [id, st] of Object.entries(w.steps)) {
      if (st.kind === 'agent' && st.items) out.push({ key: `${wf}.${id}`, name: st.name, kind: 'items', max: st.items.max });
      if (st.kind === 'workflow' && st.copies) out.push({ key: `${wf}.${id}`, name: st.name, kind: 'copies', max: st.copies.max });
    }
  }
  return out;
}

/** The step key (`<workflow id>.<step id>`) of an instance, as caps name steps. */
export function stepKeyOf(s: RunState, id: InstanceId): string | undefined {
  const p = parseInst(id);
  const sc = s.scopes.get(p.scope);
  return sc ? `${sc.workflow}.${p.step}` : undefined;
}

/** What a control command does to the run: the change to record, or why the run cannot take it. */
export type ControlVerdict = { ok: true; change: ControlChange; undoes?: number } | { ok: false; code: ServiceError['code']; why: string };

const no = (code: ServiceError['code'], why: string): ControlVerdict => ({ ok: false, code, why });

/** Words for a change, as the refusals and the orchestrator say it back. */
export function controlWords(c: ControlChange, plan: RunPlanContract): string {
  switch (c.what) {
    case 'cap': {
      const step = c.step !== undefined ? (fanOuts(plan).find((f) => f.key === c.step)?.name ?? c.step) : undefined;
      const where = step !== undefined ? ` in ${step}` : '';
      return c.at === null ? `no cap of its own${where}` : `at most ${String(c.at)} at once${where}`;
    }
    case 'pause':
      return c.paused ? 'new starts paused' : 'new starts resumed';
    case 'hold':
      return c.held ? `copy ${c.copy} held` : `copy ${c.copy} released`;
    case 'priority':
      return `priority ${c.priority}`;
  }
}

/**
 * The copy a hold names, as the scheduler matches it: an item of a step over items is its instance
 * (`main:review#2`); a copy of a nested workflow is the scope it opened (`main/slice#2`), which
 * holds every step inside it. The person may name a copy either way.
 */
export function copyOf(s: RunState, id: string): { ok: true; copy: string; done: boolean } | { ok: false; code: ServiceError['code']; why: string } {
  const unknown = { ok: false as const, code: 'not_found' as const, why: `This run has no copy ${id}. Ask for the run's copies to see their names.` };
  const sc = s.scopes.get(id);
  if (sc) {
    const op = openerOf(id);
    const st = op !== undefined ? planStep(s, op) : undefined;
    if (op === undefined || parseInst(op).n === undefined || st?.kind !== 'workflow' || !st.copies) return { ok: false, code: 'invalid', why: `${id} is not a copy of a fan-out: only a copy can be held.` };
    return { ok: true, copy: id, done: sc.ended !== undefined };
  }
  let p: ReturnType<typeof parseInst>;
  try {
    p = parseInst(id);
  } catch {
    return unknown;
  }
  const inst = s.insts.get(id);
  if (!inst) return unknown;
  const st = planStep(s, id);
  if (p.n !== undefined && st?.kind === 'agent' && st.items) return { ok: true, copy: id, done: TERMINAL.has(inst.status) };
  if (p.n !== undefined && st?.kind === 'workflow' && st.copies) {
    const scope = opened(id);
    return { ok: true, copy: scope, done: TERMINAL.has(inst.status) };
  }
  return { ok: false, code: 'invalid', why: `${id} is not a copy of a fan-out: only an item or a copy of a fan-out step can be held.` };
}

/** Whether the run is one a control can act on: started, not ended, not faulted. */
function live(s: RunState): ControlVerdict | undefined {
  if (!s.runId) return no('conflict', 'The run has not started.');
  if (s.ended) return no('conflict', 'The run has ended: there is nothing left to pace. To work on it again, Continue it.');
  if (s.faulted !== undefined) return no('conflict', `The run stopped on an engine fault: ${s.faulted}`);
  return undefined;
}

/** A change the person asks for, proven against the run (ADR-0060 item 2 and its forbidden list). */
export function controlOf(s: RunState, asked: ControlChange): ControlVerdict {
  const off = live(s);
  if (off) return off;
  let change = asked;
  switch (asked.what) {
    case 'cap': {
      const all = fanOuts(s.plan);
      if (all.length === 0) return no('invalid', 'This run has no fan-out step: it already starts one step at a time where its workflow says so, so there is nothing to cap. To change what it runs, publish a new version and Continue.');
      if (asked.step !== undefined) {
        const f = all.find((x) => x.key === asked.step);
        if (!f) {
          const [wf, id] = asked.step.split('.');
          const st = wf !== undefined && id !== undefined ? s.plan.workflows[wf]?.steps[id] : undefined;
          if (!st) return no('not_found', `This run has no step ${asked.step}. Its fan-out steps: ${all.map((x) => `${x.name} (${x.key})`).join(', ')}.`);
          return no('invalid', `${st.name} runs once, not as items or copies: only a fan-out step can be capped. Its fan-out steps: ${all.map((x) => `${x.name} (${x.key})`).join(', ')}.`);
        }
        if (asked.at !== null && asked.at > f.max) return no('invalid', `${f.name} runs at most ${String(f.max)} at once, as its workflow says: a cap can only lower that. To run more at once, publish a new version with a higher limit and Continue.`);
      } else {
        const max = Math.max(...all.map((x) => x.max));
        if (asked.at !== null && asked.at > max) return no('invalid', `This run's workflow runs at most ${String(max)} at once in any fan-out: a cap can only lower that. To run more at once, publish a new version with a higher limit and Continue.`);
      }
      break;
    }
    case 'hold': {
      const c = copyOf(s, asked.copy);
      if (!c.ok) return no(c.code, c.why);
      if (asked.held && c.done) return no('conflict', `Copy ${asked.copy} has finished already: holding it changes nothing.`);
      change = { what: 'hold', copy: c.copy, held: asked.held };
      break;
    }
    case 'pause':
    case 'priority':
      break;
  }
  if (sameControl(change, standing(s.controls, change))) return no('conflict', `Nothing to change: ${controlWords(change, s.plan)} is what stands already.`);
  return { ok: true, change };
}

/** The control set at `seq`, undone: what it replaced, put back (an undo is a fact of its own). */
export function undoOf(s: RunState, seq: number): ControlVerdict {
  const off = live(s);
  if (off) return off;
  const was: ControlSet | undefined = s.controlled.get(seq);
  if (!was) return no('not_found', `No control was set at ${String(seq)} in this run.`);
  if (was.undoes !== undefined) return no('invalid', 'That was an undo: set the control again instead.');
  if (was.undoneBy !== undefined) return no('conflict', 'That control was undone already.');
  if (was.replacedBy !== undefined) return no('conflict', `That control no longer stands: a later one changed the same setting (${controlWords(standing(s.controls, was.change), s.plan)} stands now). Undo that one, or set it anew.`);
  return { ok: true, change: was.prior, undoes: seq };
}

/** Whether an instance lies in a held copy (a held item, or anything inside a held copy's scope). */
export function heldAt(s: RunState, id: InstanceId): boolean {
  for (const h of s.controls.held) if (within(id, h)) return true;
  return false;
}

/**
 * The key an instance's turns and scripts are counted under at the machine's room: its own step
 * (`<workflow id>.<step id>`), the same key a step cap names (`stepCaps`). Its own id when its
 * scope is unknown, so a key is always there.
 */
export function capKeyOf(s: RunState, id: InstanceId): string {
  return stepKeyOf(s, id) ?? id;
}

/**
 * ADR-0061 amendment 1: a cap on a copies step counts its copies. One entry per capped copies step
 * above an instance: the step's key and name, its cap, the copy the instance lies in (its scope),
 * and the copies of that step open now.
 */
export interface CopyCap {
  /** The copies step's key, `<workflow id>.<step id>`, as its cap names it. */
  key: string;
  /** The step's name, for the wait reason. */
  name: string;
  /** At most this many of its copies open at once. */
  at: number;
  /** The copy the ask lies in (its scope id). */
  copy: string;
  /** The copies of this step the run's fold shows open (each a scope id). */
  open: string[];
}

/** The copies step a scope is one copy of, or undefined when the scope is not a copy (the root, a block run in place). */
function copyStepOf(s: RunState, scope: ScopeId): { key: string; name: string } | undefined {
  const op = openerOf(scope);
  if (op === undefined || parseInst(op).n === undefined) return undefined;
  const st = planStep(s, op);
  const key = stepKeyOf(s, op);
  return st?.kind === 'workflow' && st.copies && key !== undefined ? { key, name: st.name } : undefined;
}

/**
 * The open copies of each copies step, by its key (ADR-0061 amendment 1). A copy is open from its
 * first started turn or script until its scope ends; a halt that leaves it with nothing at work
 * closes it (it holds no worker), and its next start after the person's Retry or Resume opens it
 * again like any new copy's (`RunState.copiesOpen`).
 */
export function openCopies(s: RunState): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const id of s.copiesOpen) {
    const c = s.scopes.has(id) ? copyStepOf(s, id) : undefined;
    if (c === undefined) continue;
    out.set(c.key, [...(out.get(c.key) ?? []), id]);
  }
  return out;
}

/** Every capped copies step above an instance, nearest last: each binds (nothing is summed or shadowed). */
export function copyCapsOf(s: RunState, id: InstanceId, open: ReadonlyMap<string, string[]>): CopyCap[] {
  const out: CopyCap[] = [];
  for (const scope of scopeChain(parseInst(id).scope)) {
    const c = copyStepOf(s, scope);
    const at = c !== undefined ? s.controls.stepCaps.get(c.key) : undefined;
    if (c === undefined || at === undefined) continue;
    out.push({ key: c.key, name: c.name, at, copy: scope, open: open.get(c.key) ?? [] });
  }
  return out;
}

/** A run's priority as the machine's room orders waiting asks: higher first; normal is the room's default, 0 (assumption E25). */
export function priorityRank(p: RunPriority): number {
  switch (p) {
    case 'high':
      return 1;
    case 'normal':
      return 0;
    case 'low':
      return -1;
  }
}
