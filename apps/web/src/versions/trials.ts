/**
 * ADR-0069: a version run as a set of trials. The runs of a set are the person's runs that name it
 * (`trial.set`); this reads them, and never works a result out on its own: recording one is the
 * person's click (`resultOf` only fills the form they may change).
 */
import type { RunState, RunSummary, Tokens } from '../runs/api';

/** A run that is through: it will not go on by itself. A stopped run counts, as a trial that did not succeed unless the person says so. */
const THROUGH: ReadonlySet<RunState> = new Set(['done', 'failed', 'cancelled', 'abandoned', 'stopped']);

/** What a run spent, as a token budget counts it (ADR-0069): input, cache writes and output; never cache reads. */
export const spentOf = (t: Tokens | undefined): number | undefined => (t === undefined ? undefined : t.input + t.output + (t.cacheWrite ?? 0));

/** "Trial 2 of 5". */
export const trialWords = (t: { index: number; of: number }): string => `Trial ${String(t.index)} of ${String(t.of)}`;

export interface TrialSet {
  set: string;
  /** How many runs the set was started with. */
  of: number;
  /** Its runs this person still has, in trial order. */
  runs: RunSummary[];
  done: number;
  /** Not through yet: running, or waiting on the person. */
  running: number;
  /** Through, but not done: ended otherwise (failed, cancelled, given up) or stopped by a person. */
  other: number;
  /** Every run of the set it still has is through (a deleted run is through too): it may be recorded as a result. */
  through: boolean;
  /** Least, median and most a run spent, over the runs that reported it. */
  spent?: { least: number; median: number; most: number; total: number; runs: number };
  startedAt: string;
}

/** The sets of trials of a version, newest first. */
export function trialSets(runs: readonly RunSummary[], project: string, version: number): TrialSet[] {
  const by = new Map<string, RunSummary[]>();
  for (const r of runs) {
    if (r.trial === undefined || r.project !== project || r.version !== version) continue;
    by.set(r.trial.set, [...(by.get(r.trial.set) ?? []), r]);
  }
  const out: TrialSet[] = [];
  for (const [set, list] of by) {
    const sorted = [...list].sort((a, b) => (a.trial?.index ?? 0) - (b.trial?.index ?? 0));
    const of = sorted[0]?.trial?.of ?? sorted.length;
    const done = sorted.filter((r) => r.state === 'done').length;
    const running = sorted.filter((r) => !THROUGH.has(r.state)).length;
    const spends = sorted.map((r) => spentOf(r.tokens)).filter((n): n is number => n !== undefined).sort((a, b) => a - b);
    const mid = Math.floor(spends.length / 2);
    const median = spends.length % 2 ? (spends[mid] ?? 0) : Math.round(((spends[mid - 1] ?? 0) + (spends[mid] ?? 0)) / 2);
    out.push({
      set,
      of,
      runs: sorted,
      done,
      running,
      other: sorted.length - done - running,
      through: running === 0,
      ...(spends.length ? { spent: { least: spends[0] ?? 0, median, most: spends[spends.length - 1] ?? 0, total: spends.reduce((a, b) => a + b, 0), runs: spends.length } } : {}),
      startedAt: sorted.map((r) => r.startedAt).sort()[0] ?? '',
    });
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** The result a set would record (`result.record`): its trials, the successes the person gave, what it spent, and a link to it. */
export function resultOf(s: TrialSet, project: string, version: number, task: string, successes: number, link?: string) {
  return {
    project,
    version,
    task: task.trim(),
    trials: s.of,
    successes,
    ...(s.spent !== undefined && s.spent.runs === s.of ? { cost: { tokens: s.spent.total } } : {}),
    ...(link !== undefined ? { link } : {}),
  };
}
