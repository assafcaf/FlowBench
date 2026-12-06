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
import { webChecks } from './webChecks';
import { nameOf } from '../store/names';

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

/**
 * Findings the editor shows as a neutral to-do, not an error (tech lead on QA (p), ADR-0048 item 7):
 * a new workflow with no step yet (F31) and an agent step whose task is not written yet (F32). A
 * fresh draft must not greet the person with an error. They are still errors to the compiler, so a
 * version saved with one is not runnable and Run refuses it; only how the editor shows them differs.
 */
export const TODO_RULES: ReadonlySet<string> = new Set(['F31', 'F32']);
/** Errors as the editor shows them (pills, counts, the Problems list): to-dos left out. */
export const errorsOf = (ds: Diagnostic[]): Diagnostic[] => ds.filter((d) => d.level === 'error' && !TODO_RULES.has(d.rule));
/** Everything that keeps a version from compiling: errors and to-dos (Compile, the fallback compile). */
export const blockersOf = (ds: Diagnostic[]): Diagnostic[] => ds.filter((d) => d.level === 'error');
/** The list without the to-dos; the same list back when it holds none, so callers can compare by identity. */
export function withoutTodos(ds: Diagnostic[]): Diagnostic[] {
  return ds.some((d) => TODO_RULES.has(d.rule)) ? ds.filter((d) => !TODO_RULES.has(d.rule)) : ds;
}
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
  /** Every finding, to-dos included: what Compile, export and Run go by. */
  get: () => Diagnostic[];
  /** What the editor shows: every finding but the to-dos (TODO_RULES), which the to-do list carries. */
  shown: () => Diagnostic[];
  subscribe: (l: Listener) => () => void;
  /** Recompute now (tests, after open). */
  flush: () => void;
}

export function createDiagFeed(store: StoreApi<EditorState>, delay = 150): DiagFeed {
  let current = diagnose(store.getState().doc);
  let shown = withoutTodos(current);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<Listener>();
  const run = () => {
    timer = undefined;
    const next = diagnose(store.getState().doc);
    if (next === current) return;
    current = next;
    shown = withoutTodos(next);
    listeners.forEach((l) => l());
  };
  store.subscribe((s, p) => {
    if (s.doc === p.doc) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, delay);
  });
  return {
    get: () => current,
    shown: () => shown,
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

/** The findings the editor shows: the live list without the to-dos (they appear in the to-do list). */
export function useDiagnostics(): Diagnostic[] {
  if (!feed) throw new Error('diagnostics feed not installed');
  return useSyncExternalStore(feed.subscribe, feed.shown, feed.shown);
}

/** Every live finding, to-dos included (same list as `flowbench validate`): for Compile, export and Run. */
export function useAllDiagnostics(): Diagnostic[] {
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
  step?: Slug;
  agent?: string;
}

export function todosOf(doc: WorkflowFile): Todo[] {
  const out: Todo[] = [];
  // Core's F31 and F32, shown as what to do next (TODO_RULES); a used agent with no role prompt is core's F33 warning.
  for (const d of diagnose(doc)) {
    const wf = doc.workflows.find((w) => w.id === d.at.workflow);
    if (!wf) continue;
    if (d.rule === 'F31') out.push({ text: `Add a first step to "${wf.name}".`, workflow: wf.id });
    if (d.rule === 'F32' && d.at.step) out.push({ text: `Write what "${nameOf(doc, wf.id, d.at.step)}" does.`, workflow: wf.id, step: d.at.step });
  }
  const used = new Set(doc.workflows.flatMap((w) => w.steps.flatMap((s) => (s.kind === 'agent' ? [s.agent] : []))));
  for (const a of doc.library.agents) if (!a.system?.trim() && !used.has(a.name)) out.push({ text: `Agent "${a.name}" has no role prompt yet: say what it does.`, agent: a.name });
  return out;
}

/**
 * Why a version of this file would not run, said as what to do: the first to-do the compiler
 * refuses (F31, F32), else the first error. Undefined when nothing keeps it from compiling.
 */
export function notRunnableReason(doc: WorkflowFile): string | undefined {
  const todo = runTodosOf(doc)[0];
  return todo ? todo.text : blockersOf(diagnose(doc))[0]?.message;
}

/** The to-dos that keep a version from running (F31, F32); an agent's missing role prompt does not. */
export const runTodosOf = (doc: WorkflowFile): Todo[] => todosOf(doc).filter((t) => t.workflow !== undefined);

/**
 * Why saved version `n` cannot run, in the words Save version uses: its first to-do, quoted
 * ("v1 won't run yet: Add a first step to …"), else that it has errors. Undefined when it compiles.
 */
export function versionBlocker(n: number, doc: WorkflowFile): string | undefined {
  const todo = runTodosOf(doc)[0];
  if (todo) return `v${String(n)} won't run yet: ${todo.text}`;
  return blockersOf(diagnose(doc)).length ? `v${String(n)} has errors. Fix them and save a version` : undefined;
}
