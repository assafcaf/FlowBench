/**
 * A run's pace, as the orchestrator reads it before it sets a control (ADR-0060): the controls in
 * force (each with the seq to undo it by), every fan-out step with the limit its workflow sets and
 * how many of it work now, and every copy, named as a hold names it. Pure: the run's events, folded
 * by the engine's own fold, so the tools and the engine never disagree on what stands.
 */
import type { ControlChange, EngineEvent, RunStatus } from '@flowbench/contracts';
import { apply, controlWords, copyOf, emptyState, fanOuts, label, must, planStep, runStatus, stepKeyOf, type RunState } from '@flowbench/engine';

export interface PaceControl {
  /** In words: "at most 2 at once", "new starts paused". */
  text: string;
  by?: string;
  via?: 'orchestrator';
  /** The seq that `undo_run_control` takes; absent when an undo put this value back. */
  undo?: number;
}

export interface PaceFanOut {
  /** As a cap names it: `<workflow id>.<step id>`. */
  step: string;
  name: string;
  kind: 'items' | 'copies';
  /** At most so many at once, as the workflow says: a cap may only lower it. */
  max: number;
  /** The cap in force on this step, if any. */
  cap?: number;
  working: number;
  waiting: number;
  finished: number;
}

export interface PaceCopy {
  /** As a hold names it. */
  copy: string;
  /** Its fan-out step, `<workflow id>.<step id>`. */
  step: string;
  /** In words: "Slices · 2", "Review · 3 (copy 1)". */
  name: string;
  /** Its own item, when it was given one. */
  item?: string;
  status: string;
  held: boolean;
}

export interface Pace {
  run: string;
  status: RunStatus;
  /** At most so many at once in the whole run, when capped. */
  cap?: number;
  paused: boolean;
  priority: 'high' | 'normal' | 'low';
  inForce: PaceControl[];
  fanOuts: PaceFanOut[];
  copies: PaceCopy[];
}

const WORKING = new Set(['working']);
const WAITING = new Set(['ready', 'waiting-slot']);
const FINISHED = new Set(['done', 'skipped', 'cancelled']);

/** The run's state, folded from its events by the engine's own fold. */
export function stateOf(events: readonly EngineEvent[]): RunState {
  return events.reduce((s, e) => apply(s, e), emptyState());
}

export function paceOf(s: RunState): Pace {
  const k = s.controls;
  const steps = fanOuts(s.plan);
  const copies: PaceCopy[] = [];
  const counts = new Map(steps.map((f) => [f.key, { working: 0, waiting: 0, finished: 0 }]));
  for (const [id, st] of s.insts) {
    // only an item of a fan-out step, or a copy of a fan-out block, is a copy
    const named = copyOf(s, id);
    if (!named.ok) continue;
    const step = must(stepKeyOf(s, id), s.runId, `the step of ${id}`);
    const c = must(counts.get(step), s.runId, `the fan-out ${step}`);
    if (WORKING.has(st.status)) c.working += 1;
    else if (WAITING.has(st.status)) c.waiting += 1;
    else if (FINISHED.has(st.status)) c.finished += 1;
    copies.push({ copy: named.copy, step, name: label(id, must(planStep(s, id), s.runId, `the plan step of ${id}`).name), ...(st.line !== undefined ? { item: st.line } : {}), status: st.status, held: k.held.has(named.copy) });
  }
  const sets = [...s.controlled.values()];
  const inForce = sets
    .filter((c) => c.undoneBy === undefined && c.replacedBy === undefined)
    .filter((c) => !isDefault(c.change))
    .map((c) => ({ text: controlWords(c.change, s.plan), ...(c.by !== undefined ? { by: c.by } : {}), ...(c.via !== undefined ? { via: c.via } : {}), ...(c.undoes === undefined ? { undo: c.seq } : {}) }));
  return {
    run: s.runId,
    status: runStatus(s),
    ...(k.cap !== undefined ? { cap: k.cap } : {}),
    paused: k.paused,
    priority: k.priority,
    inForce,
    fanOuts: steps.map((f) => {
      const cap = k.stepCaps.get(f.key);
      return { step: f.key, name: f.name, kind: f.kind, max: f.max, ...(cap !== undefined ? { cap } : {}), ...must(counts.get(f.key), s.runId, `the fan-out ${f.key}`) };
    }),
    copies,
  };
}

/** A control at its default (no cap, not paused, not held, normal): nothing in force to show. */
function isDefault(c: ControlChange): boolean {
  switch (c.what) {
    case 'cap':
      return c.at === null;
    case 'pause':
      return !c.paused;
    case 'hold':
      return !c.held;
    case 'priority':
      return c.priority === 'normal';
  }
}
