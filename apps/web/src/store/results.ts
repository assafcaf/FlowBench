/**
 * Results on a version (ADR-0064, FLOW-167): each version's summary, read from the Registry when a
 * page shows it and read again when the live stream says a result under that project was recorded
 * or withdrawn (`ResultRecorded`, `ResultWithdrawn`; `followRegistry` calls `resultsChanged`).
 * Nothing here works numbers out: the rates and their intervals are the Registry's.
 */
import { useEffect } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { RegistryAnswer } from '@flowbench/contracts';

export type ResultSummary = RegistryAnswer<'result.summary'>;

/** One version's results as the page has them. */
export type ResultsEntry = { state: 'loading' } | { state: 'ok'; summary: ResultSummary } | { state: 'failed'; message: string };

interface ResultsState {
  entries: Record<string, ResultsEntry>;
  /** Bumped per project when its results change: every summary of it is read again. */
  epoch: Record<string, number>;
  /** The epoch each entry was last asked at. */
  asked: Record<string, number>;
}

export const results = createStore<ResultsState>()(() => ({ entries: {}, epoch: {}, asked: {} }));

type Reader = (project: string, version: number) => Promise<ResultSummary>;
let reader: Reader | undefined;

/** The Registry client's `result.summary` (projects.ts hands it in, and tests their own). */
export function setResultsReader(r: Reader): void {
  reader = r;
}

const keyOf = (project: string, version: number): string => `${project}@${String(version)}`;

/** A result under `project` was recorded or withdrawn: every summary of it read so far is read again. */
export function resultsChanged(project: string): void {
  results.setState((s) => ({ epoch: { ...s.epoch, [project]: (s.epoch[project] ?? 0) + 1 } }));
  for (const k of Object.keys(results.getState().asked)) {
    const at = k.lastIndexOf('@');
    if (k.slice(0, at) === project) void loadResults(project, Number(k.slice(at + 1)));
  }
}

/** Reads one version's summary unless it was already asked at this epoch. */
export async function loadResults(project: string, version: number): Promise<void> {
  const k = keyOf(project, version);
  const s = results.getState();
  const epoch = s.epoch[project] ?? 0;
  if (s.asked[k] === epoch || reader === undefined) return;
  results.setState((x) => ({ asked: { ...x.asked, [k]: epoch }, entries: x.entries[k] === undefined ? { ...x.entries, [k]: { state: 'loading' } } : x.entries }));
  let entry: ResultsEntry;
  try {
    entry = { state: 'ok', summary: await reader(project, version) };
  } catch (e) {
    entry = { state: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
  // an answer to an older ask never replaces a newer one
  if (results.getState().asked[k] !== epoch) return;
  results.setState((x) => ({ entries: { ...x.entries, [k]: entry } }));
}

/** One version's results, read when first shown and again when they change. */
export function useResults(project: string, version: number | undefined): ResultsEntry | undefined {
  const k = version === undefined ? '' : keyOf(project, version);
  const epoch = useStore(results, (s) => s.epoch[project] ?? 0);
  const entry = useStore(results, (s) => s.entries[k]);
  useEffect(() => {
    if (version !== undefined && project !== '') void loadResults(project, version);
  }, [project, version, epoch]);
  return version === undefined ? undefined : entry;
}
