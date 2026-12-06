/**
 * The run as a short plan (docs/runs-progress.md): the workflow's blocks in stage order, cut into
 * phases, with the checks folded onto the step they judge. Pure; RunGraph.tsx draws it.
 *
 * - A phase ends after a gate (a person decides), and a sub-workflow is a phase of its own.
 * - A check (Script · pass/fail) is a mark on the step it judges, never a row: the step whose
 *   work reaches it, through other checks if they are chained.
 * - Triggers and Ends are not rows: the run's header says when it started and how it ended.
 */
import type { Slug, Step, Workflow } from '@flowbench/schema';
import type { RunView, StepRow } from './api';
import { inStageOrder, type BlockRun, type BlockState } from './graph';
import { ORDERING_KINDS } from '@flowbench/core';
import { shownName } from '@flowbench/core';

export interface ProgressStep {
  step: Step;
  /** The checks that judge it, in stage order. */
  checks: Step[];
}

export interface Phase {
  /** The key of its first step: stable while the run goes on. */
  id: string;
  name: string;
  steps: ProgressStep[];
  /** Set when the phase is a sub-workflow block. */
  workflow?: Slug;
}

const WAKES = new Set<string>(ORDERING_KINDS);
const isRow = (s: Step): boolean => s.kind !== 'trigger' && s.kind !== 'end' && s.kind !== 'check';

/** Each check → the step it judges (absent: it judges nothing that is a row, and is shown as one). */
export function judgedBy(wf: Workflow): Map<Slug, Slug> {
  const byId = new Map(wf.steps.map((s) => [s.id, s]));
  const out = new Map<Slug, Slug>();
  const find = (id: Slug, seen: Set<Slug>): Slug | undefined => {
    if (seen.has(id)) return undefined;
    seen.add(id);
    for (const c of wf.connections) {
      if (c.to.step !== id || !WAKES.has(c.kind)) continue;
      const from = byId.get(c.from.step);
      if (!from) continue;
      if (isRow(from)) return from.id;
      if (from.kind === 'check') {
        const up = find(from.id, seen);
        if (up) return up;
      }
    }
    return undefined;
  };
  for (const s of wf.steps) if (s.kind === 'check') {
    const j = find(s.id, new Set());
    if (j) out.set(s.id, j);
  }
  return out;
}

/** The workflow's rows in stage order, cut into phases. */
export function phasesOf(wf: Workflow, states: Map<Slug, BlockRun>, run: Pick<RunView, 'steps'>): Phase[] {
  const order = inStageOrder(wf, states, run);
  const judged = judgedBy(wf);
  const checks = new Map<Slug, Step[]>();
  for (const s of order) {
    const j = s.kind === 'check' ? judged.get(s.id) : undefined;
    if (j) checks.set(j, [...(checks.get(j) ?? []), s]);
  }
  const phases: Phase[] = [];
  let cur: ProgressStep[] = [];
  const close = () => {
    if (!cur.length) return;
    phases.push({ id: `${wf.id}.${cur[0]!.step.id}`, name: phaseName(cur), steps: cur });
    cur = [];
  };
  for (const s of order) {
    if (s.kind === 'trigger' || s.kind === 'end' || (s.kind === 'check' && judged.has(s.id))) continue;
    const row = { step: s, checks: checks.get(s.id) ?? [] };
    if (s.kind === 'workflow') {
      close();
      phases.push({
        id: `${wf.id}.${s.id}`,
        name: shownName(s),
        steps: [row],
        workflow: s.workflow,
      });
      continue;
    }
    cur.push(row);
    if (s.kind === 'gate') close();
  }
  close();
  return phases;
}

/** A phase is named by its first agent's work ("Write spec"), else by its first step. */
const phaseName = (steps: ProgressStep[]): string => shownName((steps.find((s) => s.step.kind === 'agent') ?? steps[0]!).step);

/** The order states win in for a phase or a check mark: what needs you first, then trouble, then work. */
const RANK: BlockState[] = ['needs-you', 'abandoned', 'failed', 'rejected', 'blocked', 'stopped', 'running'];

/** A phase's state: needs you / failed / … / running if any step is; done when every step is done or skipped; else not started. */
export function phaseState(p: Phase, states: Map<Slug, BlockRun>): BlockState {
  const all = p.steps.flatMap((s) => [s.step, ...s.checks]).map((s) => states.get(s.id)?.state ?? 'idle');
  for (const st of RANK) if (all.includes(st)) return st;
  if (all.every((s) => s === 'done' || s === 'skipped')) return 'done';
  return all.some((s) => s === 'done') ? 'running' : 'idle';
}

/** How far a phase is, 0..1, for its segment of the strip: its finished steps over its steps. */
export function phaseShare(p: Phase, states: Map<Slug, BlockRun>): number {
  const rows = p.steps.map((s) => states.get(s.step.id));
  if (p.workflow && rows[0]?.progress) return rows[0].progress.total ? rows[0].progress.done / rows[0].progress.total : 0;
  const done = rows.filter((b) => b && ['done', 'skipped'].includes(b.state)).length;
  const half = rows.filter((b) => b && b.state !== 'idle' && !['done', 'skipped'].includes(b.state)).length;
  return rows.length ? (done + half / 2) / rows.length : 0;
}

/**
 * A loop that fired, in words, on the step it went back to: "try 2 of 3 · sent back by Tests
 * pass?" while it runs, "took 2 tries · sent back by Tests pass?" once it is done. None when no
 * loop went back to it.
 */
export function retryWord(wf: Workflow, rows: StepRow[], state: BlockState): string | undefined {
  const t = rows.find((r) => r.tries)?.tries;
  if (!t || t.k < 2) return undefined;
  const conn = wf.connections.find((c) => `${wf.id}.${c.id}` === t.loop || c.id === t.loop);
  const sender = conn ? wf.steps.find((s) => s.id === conn.from.step) : undefined;
  const by = sender ? shownName(sender) : undefined;
  const head = state === 'done' ? `took ${t.k} tries` : `try ${t.k} of ${t.max}`;
  return by ? `${head} · sent back by ${by}` : head;
}

/** The phases that open on their own: the ones at work or in trouble; else, once nothing is, the last one that ran. */
export function openPhases(phases: Phase[], states: Map<Slug, BlockRun>): Set<string> {
  const st = phases.map((p) => phaseState(p, states));
  const live = phases.filter((_, i) => st[i] !== 'done' && st[i] !== 'idle').map((p) => p.id);
  if (live.length) return new Set(live);
  for (let i = phases.length - 1; i >= 0; i--) if (st[i] === 'done') return new Set([phases[i]!.id]);
  return new Set(phases[0] ? [phases[0].id] : []);
}

/** The phase that holds a block of this workflow. */
export const phaseOfBlock = (phases: Phase[], id: Slug): Phase | undefined => phases.find((p) => p.steps.some((s) => s.step.id === id || s.checks.some((c) => c.id === id)));
