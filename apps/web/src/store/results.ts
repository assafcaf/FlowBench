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

/** How many shown places watch each summary: only those are read again when results change. */
const watched = new Map<string, number>();
const due = new Set<string>();

/** A page shows version `version`'s results until the returned function is called. */
export function watchResults(project: string, version: number): () => void {
  const k = keyOf(project, version);
  watched.set(k, (watched.get(k) ?? 0) + 1);
  return () => {
    const n = (watched.get(k) ?? 1) - 1;
    if (n) watched.set(k, n);
    else watched.delete(k);
  };
}

/**
 * A result under `project` was recorded or withdrawn: the summaries of it shown now are read again,
 * once for every event heard in the same turn (a page of events is one read, not one per event).
 */
export function resultsChanged(project: string): void {
  results.setState((s) => ({ epoch: { ...s.epoch, [project]: (s.epoch[project] ?? 0) + 1 } }));
  if (due.has(project)) return;
  due.add(project);
  queueMicrotask(() => {
    due.delete(project);
    for (const k of watched.keys()) {
      const at = k.lastIndexOf('@');
      if (k.slice(0, at) === project) void loadResults(project, Number(k.slice(at + 1)));
    }
  });
}

/** Reads a summary that could not be read again, now (Try again). */
export function retryResults(project: string, version: number): void {
  const k = keyOf(project, version);
  results.setState((s) => {
    const { [k]: _gone, ...asked } = s.asked;
    return { asked, entries: { ...s.entries, [k]: { state: 'loading' } } };
  });
  void loadResults(project, version);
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
    entry = { state: 'failed', message: failure(e) };
  }
  // an answer to an older ask never replaces a newer one
  if (results.getState().asked[k] !== epoch) return;
  results.setState((x) => ({ entries: { ...x.entries, [k]: entry } }));
}

/** A failed read in plain words: a refusal names the project by its id, so it is said without it. */
function failure(e: unknown): string {
  const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined;
  if (code === 'not_found') return 'this version or its project is no longer in the Registry.';
  if (code === 'unavailable' && e instanceof Error) return e.message;
  return code === undefined && e instanceof Error ? e.message : 'the Registry refused to answer.';
}

/** One version's results, read when first shown and again when they change (undefined `version`: none). */
export function useResults(project: string, version: number | undefined): ResultsEntry | undefined {
  const k = version === undefined ? '' : keyOf(project, version);
  const entry = useStore(results, (s) => s.entries[k]);
  useEffect(() => {
    if (version === undefined || project === '') return undefined;
    void loadResults(project, version);
    return watchResults(project, version);
  }, [project, version]);
  return version === undefined ? undefined : entry;
}
