/**
 * Copies of a nested workflow on the run page (docs/runs-copies.md). A block that runs a nested
 * workflow once per item shows one row per copy, named by its item; opening a copy shows the
 * nested workflow's own steps for that copy, drawn by the same components as any step list,
 * from a run "as the copy sees it" (`copyRun`). Pure.
 */
import type { CopyPass, CopyRow, CopySet, Lane, RunView, StepRow } from './api';
import type { BlockState } from './graph';

/** The copies of a block (its key `<wf>.<step>`), when it ran any. */
export const copySetOf = (run: Pick<RunView, 'copies'>, key: string): CopySet | undefined => run.copies?.find((c) => c.key === key);

/** The pass shown first: the latest; a set that has no pass yet (it just started) shows an empty one. */
export const lastPass = (set: CopySet): CopyPass => set.passes.at(-1) ?? { n: 1, copies: [] };

/** "3" in a key of copy "3": `wf.3.step` → `wf.step`; `wf.3-2.step` → `wf.2.step`; other keys untouched. */
export function unscope(key: string, copy: string): string | undefined {
  const m = key.match(/^([\w-]+)\.(\d+(?:-\d+)*)\.(.+)$/);
  if (!m) return undefined;
  if (m[2] === copy) return `${m[1]}.${m[3]}`;
  if (m[2]!.startsWith(`${copy}-`)) return `${m[1]}.${m[2]!.slice(copy.length + 1)}.${m[3]}`;
  return undefined;
}

/** A lane of this copy, as the copy sees it (its key and copy without the copy's id). */
function laneIn(l: Lane, copy: string): Lane | undefined {
  if (!l.copy || (l.copy !== copy && !l.copy.startsWith(`${copy}-`))) return undefined;
  const key = unscope(l.key, copy);
  if (!key) return undefined;
  const inner = l.copy === copy ? undefined : l.copy.slice(copy.length + 1);
  const { copy: _c, ...rest } = l;
  return { ...rest, key, ...(inner ? { copy: inner } : {}) };
}

/** The agents working in a copy: its runner, then the agents it started (keys as the copy sees them). */
export const lanesOfCopy = (lanes: Lane[] | undefined, copy: string): Lane[] => (lanes ?? []).flatMap((l) => laneIn(l, copy) ?? []);

/** The copy's runner: the agent that follows the nested workflow for it. */
export const runnerOf = (lanes: Lane[] | undefined, set: CopySet, copy: string): Lane | undefined =>
  (lanes ?? []).filter((l) => l.copy === copy && l.key === `${set.workflow}.${copy}`).pop();

/** The run as one copy sees it: the nested workflow's rows are the copy's, its agents are the copy's, its copies are the ones it started. */
export function copyRun<T extends RunView>(run: T, set: CopySet, c: CopyRow): T {
  const mine = new Set(c.steps.map((r) => r.key));
  const items = run.items.flatMap((i) => {
    if (!i.key) return [];
    const k = unscope(i.key, c.id);
    return k ? [{ ...i, key: k }] : [];
  });
  return {
    ...run,
    steps: [...run.steps.filter((r) => !mine.has(r.key)), ...c.steps],
    lanes: lanesOfCopy(run.lanes, c.id),
    items,
    copies: c.copies ?? [],
  };
}

/** A copy's state, as a block's: what waits on you first, then trouble, then work. */
export function copyState(c: CopyRow, run: Pick<RunView, 'items' | 'state'>): BlockState {
  const asks = run.items.some((i) => !i.answered && !i.expired && i.key && unscope(i.key, c.id));
  const live = run.state === 'running' || run.state === 'needs-you' || run.state === 'stopped';
  // a halted step in it (blocked) waits for the person's Retry, whatever the copy's own mark says, while the run can go on
  if (live && (asks || c.steps.some((r) => r.waiting || r.status === 'blocked'))) return 'needs-you';
  // given up: what it left unfinished was abandoned there
  if (run.state === 'abandoned' && c.status !== 'done' && c.status !== 'skip' && c.status !== undefined) return 'abandoned';
  switch (c.status) {
    case 'done':
      return 'done';
    case 'failed':
      return 'failed';
    case 'blocked':
      return 'blocked';
    case 'rejected':
      return 'rejected';
    case 'skip':
      return 'skipped';
    case 'start':
      return run.state === 'running' || run.state === 'needs-you' ? 'running' : 'stopped';
    default:
      return 'idle';
  }
}

/** The steps a copy's strip shows: the nested workflow's own work, in order (no trigger, end or nested rows). */
export const stripRows = (c: CopyRow): StepRow[] => c.steps.filter((r) => r.depth === 0 && r.kind !== 'trigger' && r.kind !== 'end');

/** Where a copy is: the step at work, else the last that ended. */
export function copyAt(c: CopyRow): StepRow | undefined {
  const rows = stripRows(c);
  return rows.find((r) => r.status === 'start') ?? [...rows].reverse().find((r) => r.status);
}

/** How a block's copies stand: "1 of 3 done". */
export const copiesWord = (p: CopyPass): string => `${p.copies.filter((c) => c.status === 'done').length} of ${p.copies.length} done`;
