/**
 * Copies of a nested workflow on the run page (docs/runs-copies.md). A block that runs a nested
 * workflow once per item shows one row per copy, named by its item; opening a copy shows the
 * nested workflow's own steps for that copy, drawn by the same components as any step list,
 * from a run "as the copy sees it" (`copyRun`). Pure.
 */
import type { CopyPass, CopyRow, CopySet, Lane, NeedsItem, RunView, StepRef, StepRow } from './api';
import type { BlockState } from './graph';
import type { BadgeTone } from '../ui/Chip';
import { stepWord } from './words';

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

/** A step reference as copy `copy` sees it: in the copy, its copy id without the copy's own; outside it, undefined. */
export function atIn(at: StepRef, copy: string): StepRef | undefined {
  if (at.copy === copy) {
    const { copy: _c, ...rest } = at;
    return rest;
  }
  if (at.copy?.startsWith(`${copy}-`)) return { ...at, copy: at.copy.slice(copy.length + 1) };
  return undefined;
}

/** A lane of this copy, as the copy sees it (its key and copy without the copy's id). */
function laneIn(l: Lane, copy: string): Lane | undefined {
  if (!l.copy || (l.copy !== copy && !l.copy.startsWith(`${copy}-`))) return undefined;
  const key = unscope(l.key, copy);
  if (!key) return undefined;
  const inner = l.copy === copy ? undefined : l.copy.slice(copy.length + 1);
  const { copy: _c, at: _a, ...rest } = l;
  const at = l.at !== undefined ? atIn(l.at, copy) : undefined;
  return { ...rest, key, ...(inner ? { copy: inner } : {}), ...(at ? { at } : {}) };
}

/** The agents working in a copy: its runner, then the agents it started (keys as the copy sees them). */
export const lanesOfCopy = (lanes: Lane[] | undefined, copy: string): Lane[] => (lanes ?? []).flatMap((l) => laneIn(l, copy) ?? []);

/** The copy's runner: the agent that follows the nested workflow for it. */
export const runnerOf = (lanes: Lane[] | undefined, set: CopySet, c: CopyRow): Lane | undefined =>
  (lanes ?? []).filter((l) => l.copy === c.id && l.key === `${set.workflow}.${c.id}` && inRound(l, c)).pop();

/**
 * Whether an agent worked in this round's copy: a later round reuses copy ids ("1" was T1 in round
 * 1 and is T4 in round 2), so a lane counts only when it started while the copy ran.
 */
export const inRound = (l: Pick<Lane, 'startedAt'>, c: Pick<CopyRow, 'startedAt' | 'endedAt'>): boolean =>
  l.startedAt === undefined || c.startedAt === undefined || (l.startedAt >= c.startedAt && (c.endedAt === undefined || l.startedAt <= c.endedAt));

/** The run as one copy sees it: the nested workflow's rows are the copy's, its agents are the copy's, its copies are the ones it started. */
export function copyRun<T extends RunView>(run: T, set: CopySet, c: CopyRow): T {
  const mine = new Set(c.steps.map((r) => r.key));
  // an item by its ids when it names them (ADR-0051), else by its key
  const items = run.items.flatMap((i): NeedsItem[] => {
    if (i.at !== undefined) {
      const at = atIn(i.at, c.id);
      if (!at) return [];
      const k = i.key !== undefined ? unscope(i.key, c.id) : undefined;
      return [{ ...i, at, ...(k ? { key: k } : {}) }];
    }
    if (!i.key) return [];
    const k = unscope(i.key, c.id);
    return k ? [{ ...i, key: k }] : [];
  });
  return {
    ...run,
    steps: [...run.steps.filter((r) => !mine.has(r.key)), ...c.steps],
    lanes: lanesOfCopy(run.lanes, c.id).filter((l) => inRound(l, c)),
    items,
    copies: c.copies ?? [],
  };
}

/** A copy's state, as a block's: what waits on you first, then trouble, then work. */
export function copyState(c: CopyRow, run: Pick<RunView, 'items' | 'state'>): BlockState {
  const asks = run.items.some((i) => !i.answered && !i.expired && (i.at !== undefined ? atIn(i.at, c.id) !== undefined : i.key !== undefined && unscope(i.key, c.id) !== undefined));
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

/* ─────────── rounds and the copies' timeline (docs/runs-copies.md §Parallel at a glance) ─────────── */

/** An item a copy works on, the same in every round: its line, else its label. */
const itemOf = (c: CopyRow): string => c.item ?? c.label;

/** "Round 2 · redo T4, T5": a round after the first names the items it does again. */
export function roundWord(set: CopySet, p: CopyPass): string {
  if (set.passes.length < 2) return '';
  const first = set.passes[0]!;
  if (p === first) return `Round 1 · ${p.copies.length === 1 ? 'one copy' : `${p.copies.length} copies`}`;
  const before = new Set(set.passes.filter((x) => x.n < p.n).flatMap((x) => x.copies.map(itemOf)));
  const again = p.copies.filter((c) => before.has(itemOf(c))).map((c) => c.label);
  const fresh = p.copies.length - again.length;
  const names = again.length > 3 ? `${again.slice(0, 3).join(', ')} and ${again.length - 3} more` : again.join(', ');
  const what = !again.length ? `${p.copies.length} copies` : `redo ${names}${fresh ? ` + ${fresh} new` : ''}`;
  return `Round ${p.n} · ${what}`;
}

/**
 * Every item of a block over all its rounds, each counted by its latest copy: "5 of 5 done"
 * when round 1 did three and round 2 redid the other two (not round 2's own "2 of 2").
 */
export function itemsDone(set: CopySet): { done: number; total: number } {
  const last = new Map<string, CopyRow>();
  for (const p of set.passes) for (const c of p.copies) last.set(itemOf(c), c);
  return { done: [...last.values()].filter((c) => c.status === 'done').length, total: last.size };
}

/** A stretch of a lane on the timeline, in ms since the epoch. `tone` 'wait' is time waiting for a place. */
export interface Span {
  from: number;
  to: number;
  tone: BadgeTone | 'wait';
  name: string;
  word: string;
}

export interface Track {
  pass: number;
  c: CopyRow;
  state: BlockState;
  /** It can be followed (a copy of the latest round): the band opens it. */
  live: boolean;
  spans: Span[];
}

export interface Merge extends Span {
  label: string;
}

export interface Timeline {
  from: number;
  to: number;
  /** Rounds in order, each with its tracks; one round reads as one group without a header. */
  rounds: Array<{ n: number; word: string; tracks: Track[]; peak: number }>;
  /** Most copies at work at the same moment (waiting for a place does not count). */
  peak: number;
  /** Each copy's work merged back into the run's branch, in the order it happened: one at a time. */
  merges: Merge[];
}

const ms = (iso: string | undefined): number | undefined => {
  if (iso === undefined) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};

/** Most intervals open at once. */
export function peakOf(spans: Array<{ from: number; to: number }>): number {
  const ev = spans.flatMap((s) => [
    [s.from, 1],
    [s.to, -1],
  ] as const);
  // an end before a start at the same moment: back to back is not at once
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let k = 0;
  let top = 0;
  for (const [, d] of ev) top = Math.max(top, (k += d));
  return top;
}

/**
 * The copies of a block on one clock (Buildkite's waterfall, Temporal's timeline): a lane per
 * copy, its steps as stretches, the wait for a place hatched; rounds as groups; the merges back
 * as their own phase. Pure: `now` ends what is still at work.
 */
export function timelineOf(set: CopySet, run: Pick<RunView, 'items' | 'state'>, now: number): Timeline {
  const going = run.state === 'running' || run.state === 'needs-you';
  const lastN = set.passes.at(-1)?.n;
  const rounds: Timeline['rounds'] = [];
  const work: Array<{ from: number; to: number }> = [];
  const merges: Merge[] = [];
  let from = Infinity;
  let to = -Infinity;
  for (const p of set.passes) {
    const tracks: Track[] = [];
    const roundWork: Array<{ from: number; to: number }> = [];
    for (const c of p.copies) {
      const live = p.n === lastN;
      const state = live ? copyState(c, run) : c.status === 'done' ? 'done' : 'stopped';
      const rows = stripRows(c).filter((r) => r.startedAt !== undefined);
      const end = (t: number | undefined): number => t ?? (going && live && (state === 'running' || state === 'needs-you') ? now : Math.max(...rows.map((r) => ms(r.endedAt) ?? ms(r.startedAt)!), ms(c.startedAt) ?? 0));
      const spans: Span[] = [];
      const start = ms(c.startedAt) ?? ms(rows[0]?.startedAt);
      const first = ms(rows[0]?.startedAt);
      if (start !== undefined && first !== undefined && first - start >= 1000) spans.push({ from: start, to: first, tone: 'wait', name: 'Waiting to start', word: 'Not started yet' });
      for (const r of rows) {
        const w = stepWord(r);
        const s = ms(r.startedAt)!;
        spans.push({ from: s, to: Math.max(s, end(ms(r.endedAt))), tone: w.tone, name: r.name, word: w.word });
      }
      const cEnd = spans.length ? Math.max(...spans.map((x) => x.to), end(ms(c.endedAt))) : undefined;
      if (start !== undefined && cEnd !== undefined) {
        from = Math.min(from, start);
        to = Math.max(to, cEnd);
      }
      if (first !== undefined && cEnd !== undefined) roundWork.push({ from: first, to: cEnd });
      for (const m of c.merges ?? []) {
        const a = ms(m.from);
        const b = ms(m.at);
        if (a === undefined || b === undefined) continue;
        merges.push({ from: a, to: b, tone: m.ok ? 'done' : 'failed', name: 'Merged into the run', word: m.ok ? 'Merged' : 'Conflicted', label: c.label });
        to = Math.max(to, b);
      }
      tracks.push({ pass: p.n, c, state, live, spans });
    }
    work.push(...roundWork);
    rounds.push({ n: p.n, word: roundWord(set, p), tracks, peak: peakOf(roundWork) });
  }
  if (!Number.isFinite(from)) from = now;
  if (!Number.isFinite(to) || to <= from) to = from + 1000;
  merges.sort((a, b) => a.to - b.to);
  return { from, to, rounds, peak: peakOf(work), merges };
}
