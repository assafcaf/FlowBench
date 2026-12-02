/**
 * A step's expected files against what the run has written (docs/runs-activity.md, "Expected
 * files"). A file the workflow promises but nobody wrote yet reads as a ghost: "to come" before
 * its step starts, "being written" while it runs, "missing" once it ended without it. Pure.
 */
import type { StepRow } from './api';

export type OutState = 'made' | 'to-come' | 'writing' | 'missing';
export interface Output {
  path: string;
  state: OutState;
  step: string; // the step's name
}

export const OUT_WORD: Record<Exclude<OutState, 'made'>, string> = { 'to-come': 'to come', writing: 'being written', missing: 'missing' };

const stateOf = (r: StepRow, path: string): OutState => {
  if (r.made?.includes(path)) return 'made';
  if (!r.status) return 'to-come';
  // A nested workflow's files are written by its own steps, one at a time, some on branches it
  // may never take: while it runs they are still to come (the step writing one says so itself).
  // A step the run stopped in is not writing anything either.
  if (r.status === 'start') return r.kind === 'workflow' || r.stopped ? 'to-come' : 'writing';
  return r.status === 'skip' ? 'to-come' : 'missing';
};

/** Each expected file of these rows once, with its state (a file several rows expect is made when any wrote it). */
export function outputsOf(rows: StepRow[]): Output[] {
  const out = new Map<string, Output>();
  const rank: Record<OutState, number> = { made: 3, missing: 2, writing: 1, 'to-come': 0 };
  for (const r of rows)
    for (const path of r.outputs ?? []) {
      // a check writes its report when it fails: a check that passed owes nothing
      if (r.kind === 'check' && r.status === 'done' && !r.made?.includes(path)) continue;
      const o = { path, state: stateOf(r, path), step: r.name };
      const had = out.get(path);
      if (!had || rank[o.state] > rank[had.state]) out.set(path, o);
    }
  return [...out.values()];
}

/** Files the run should write and has not: for the Files tab, in step order. */
export const pendingOf = (steps: StepRow[]): Output[] => outputsOf(steps).filter((o) => o.state !== 'made');

/** "1 file missing" for a block that ended without a file it should have written. */
export function missingWord(rows: StepRow[]): string | undefined {
  const n = outputsOf(rows).filter((o) => o.state === 'missing').length;
  return n ? `${n} file${n > 1 ? 's' : ''} missing` : undefined;
}
