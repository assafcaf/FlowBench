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
import { usedEmptyAgents, webChecks } from './webChecks';

const cache = new Map<string, Diagnostic[]>();

/** Core validate() plus the web-side checks (webChecks.ts), in one list: errors first. */
export function check(doc: WorkflowFile): Diagnostic[] {
  const core = validate(doc);
  if (core.some((d) => d.rule === 'S0')) return core;
  let web: Diagnostic[] = [];
  try {
    web = webChecks(doc);
  } catch {
    /* a doc core accepts but these checks cannot read: core's answer stands */
  }
  return web.length ? [...core, ...web] : core;
}

/** Validate with a small memo keyed by the canonical doc (layout removed). */
export function diagnose(doc: WorkflowFile): Diagnostic[] {
  let key: string;
  try {
    key = canonicalJson(withoutLayout(doc), 0);
  } catch {
    return check(doc);
  }
  const hit = cache.get(key);
  if (hit) return hit;
  const d = check(doc);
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

/* ───────── what was checked, causes, and what is still to do ───────── */

/** What a check covered: "13 blocks and 21 connections in 2 workflows". */
export function checkedCounts(doc: WorkflowFile): { workflows: number; blocks: number; connections: number } {
  return {
    workflows: doc.workflows.length,
    blocks: doc.workflows.reduce((n, w) => n + w.steps.length, 0),
    connections: doc.workflows.reduce((n, w) => n + w.connections.length, 0),
  };
}

export function checkedLine(doc: WorkflowFile): string {
  const c = checkedCounts(doc);
  const pl = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return `${pl(c.blocks, 'block')} and ${pl(c.connections, 'connection')} in ${pl(c.workflows, 'workflow')}`;
}

/** A row of the list: one problem, or one cause with the problems that follow from it. */
export interface ProblemGroup {
  d: Diagnostic;
  /** Problems that only follow from `d` (shown folded under it). */
  follows: Diagnostic[];
}

/**
 * One row per cause: when a block cannot start (C27), every block after it cannot start either;
 * the first is the cause and the rest fold under it ("5 later blocks can't start either"). The
 * same for blocks that cannot reach an End (F5). Everything else is a row of its own.
 */
export function groupByCause(ds: Diagnostic[]): ProblemGroup[] {
  const out: ProblemGroup[] = [];
  const lead = new Map<string, ProblemGroup>();
  for (const d of ds) {
    if (d.rule === 'C27' || d.rule === 'F5') {
      const k = `${d.rule}:${d.at.workflow ?? ''}`;
      const g = lead.get(k);
      if (g) {
        g.follows.push(d);
        continue;
      }
      const ng = { d, follows: [] };
      lead.set(k, ng);
      out.push(ng);
      continue;
    }
    out.push({ d, follows: [] });
  }
  return out;
}

/** Not a problem, not ready either: what a new project still needs before it does anything. */
export interface Todo {
  text: string;
  /** Where to go to do it. */
  workflow?: Slug;
  agent?: string;
}

export function todosOf(doc: WorkflowFile): Todo[] {
  const out: Todo[] = [];
  const work = doc.workflows.some((w) => w.steps.some((s) => s.kind !== 'trigger' && s.kind !== 'end'));
  if (!work) out.push({ text: 'No step yet: add a block between the Trigger and the End.', workflow: doc.root });
  const warned = usedEmptyAgents(doc);
  for (const a of doc.library.agents) if (!a.system?.trim() && !warned.has(a.name)) out.push({ text: `Agent "${a.name}" has no role prompt yet: say what it does.`, agent: a.name });
  return out;
}
