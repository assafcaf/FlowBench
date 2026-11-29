/**
 * Core validate() in the browser: run on every doc change (debounced 150 ms), memoised on the
 * canonical doc without layout (moving a block never revalidates). One list feeds the block
 * badges, the inspector's Problems tab, the Validate drawer and the status pill.
 */
import { canonicalJson, validate, withoutLayout } from '@flowbench/core';
import type { Diagnostic, Slug, WorkflowFile } from '@flowbench/schema';
import { useSyncExternalStore } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { EditorState } from '../store/editor';

const cache = new Map<string, Diagnostic[]>();

/** Validate with a small memo keyed by the canonical doc (layout removed). */
export function diagnose(doc: WorkflowFile): Diagnostic[] {
  let key: string;
  try {
    key = canonicalJson(withoutLayout(doc), 0);
  } catch {
    return validate(doc);
  }
  const hit = cache.get(key);
  if (hit) return hit;
  const d = validate(doc);
  cache.set(key, d);
  if (cache.size > 40) cache.delete(cache.keys().next().value!);
  return d;
}

export const errorsOf = (ds: Diagnostic[]): Diagnostic[] => ds.filter((d) => d.level === 'error');
export const warningsOf = (ds: Diagnostic[]): Diagnostic[] => ds.filter((d) => d.level === 'warning');

/** Diagnostics pinned to one block (its step, its ports, or a connection leaving/entering it). */
export function forStep(ds: Diagnostic[], wf: Slug, step: Slug, connsOfStep: Set<Slug> = new Set()): Diagnostic[] {
  return ds.filter((d) => d.at.workflow === wf && (d.at.step === step || (d.at.step === undefined && d.at.connection !== undefined && connsOfStep.has(d.at.connection))));
}

export const forConnection = (ds: Diagnostic[], wf: Slug, conn: Slug): Diagnostic[] =>
  ds.filter((d) => d.at.workflow === wf && d.at.connection === conn);

/* ───────── live list, debounced ───────── */

type Listener = () => void;

export interface DiagFeed {
  get: () => Diagnostic[];
  subscribe: (l: Listener) => () => void;
  /** Recompute now (tests, after open). */
  flush: () => void;
}

export function createDiagFeed(store: StoreApi<EditorState>, delay = 150): DiagFeed {
  let current = diagnose(store.getState().doc);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<Listener>();
  const run = () => {
    timer = undefined;
    const next = diagnose(store.getState().doc);
    if (next === current) return;
    current = next;
    listeners.forEach((l) => l());
  };
  store.subscribe((s, p) => {
    if (s.doc === p.doc) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, delay);
  });
  return {
    get: () => current,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    flush: () => {
      if (timer) clearTimeout(timer);
      run();
    },
  };
}

let feed: DiagFeed | undefined;
export const installDiagFeed = (f: DiagFeed): void => {
  feed = f;
};

/** The current Diagnostic[] (same list as `flowbench validate`). */
export function useDiagnostics(): Diagnostic[] {
  if (!feed) throw new Error('diagnostics feed not installed');
  return useSyncExternalStore(feed.subscribe, feed.get, feed.get);
}
