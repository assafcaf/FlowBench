/**
 * The one store (docs/04-architecture.md §8): `doc` is the sole truth (canvas nodes and edges
 * are derived from it per render; positions live in `workflow.layout`), `ui` holds selection,
 * open workflow, drawer, picker and route, `past`/`future` hold undo history (max 100 docs).
 */
import { adoptDerived } from '@flowbench/core';
import type { ConnectionKind, Slug, WorkflowFile } from '@flowbench/schema';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { EntityKind } from '../ui/types';
import { parseRoute, type Route } from './route';
import { wfOf } from './ops';
import { layoutOnly } from './persist';
import { watchEdits } from './watch';

export type Selection = { kind: 'step'; id: Slug } | { kind: 'connection'; id: Slug } | null;

/** What the shared Picker is asked for. `onPick` receives the picked name or id. */
export interface PickerRequest {
  kind: EntityKind | 'workflow' | 'step';
  title: string;
  /** Names already chosen: shown as chosen, not offered again. */
  exclude?: string[];
  /** For kind "step": the candidate step ids (this workflow). */
  steps?: Slug[];
  /** Offer "New … in the Library" at the bottom. */
  allowNew?: boolean;
  /** For kind "step": offer "New block…" last, which runs this instead of picking (authoring #21). */
  newBlock?: () => void;
  onPick: (name: string) => void;
}

/** A button on a toast: Undo of a discard, Edit when view only. */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  /** Undo the last edit (the store's undo). */
  undo?: boolean;
  /** Or a button of its own. */
  action?: ToastAction;
}

export interface Ui {
  selection: Selection;
  drawer: boolean;
  inspectorTab: 'details' | 'problems';
  leftTab: 'blocks' | 'outline';
  drawKind: Exclude<ConnectionKind, 'loop'>;
  picker: PickerRequest | null;
  /** Bumped to ask the canvas to centre a block. */
  focus: { step: Slug; n: number } | null;
  /** Asks the canvas to run Tidy up / fit once. */
  tidyTick: number;
  fitTick: number;
  toast: Toast | null;
  librarySearch: string;
}

/** The open draft: the person pressed Edit (or a write action opened it). `doc` is the draft the
 *  canvas shows; `base` is the saved version, kept (and autosaved) unchanged until Save version. */
export interface Draft {
  base: WorkflowFile;
  /** When Edit was pressed (ms). */
  since: number;
}

export interface EditorState {
  doc: WorkflowFile;
  /** Non-null while editing: changes land in `doc`, the saved version is `draft.base`. */
  draft: Draft | null;
  /** The draft Discard draft dropped, until anything else changes: Undo restores it. */
  discarded: { doc: WorkflowFile; draft: Draft } | null;
  /** Bumped by each Save version that saved a change (projects.ts publishes the version on it). */
  saves: number;
  past: WorkflowFile[];
  future: WorkflowFile[];
  route: Route;
  ui: Ui;
  /** Applies `fn` to a clone of the doc as one undo step. Edits that share `coalesce` within
   *  1.2 s (typing in one field) fold into one step. */
  edit: (fn: (draft: WorkflowFile) => void, coalesce?: string) => void;
  /** Replaces the doc (open file, reset); keeps history unless `fresh`. */
  replace: (doc: WorkflowFile, fresh?: boolean) => void;
  /** A workflow Claude edited (the Claude panel). All edits of one turn fold into one undo step.
   *  Ignored unless a draft is open (the person pressed Edit). */
  applyAgent: (doc: WorkflowFile, turn: string) => void;
  /** Edit pressed: open a draft over the saved version (no-op when one is open). */
  startDraft: () => void;
  /** Save version: the draft becomes the saved project. The harness version's patch goes up by
   *  one unless the draft changed the harness version itself. Returns the replaced version. */
  commitDraft: () => WorkflowFile | undefined;
  /** Discard draft: back to the saved version; the draft is kept aside for restoreDraft. */
  discardDraft: () => void;
  /** Undo of Discard draft: the dropped draft is open again (only while nothing else changed). */
  restoreDraft: () => boolean;
  undo: () => void;
  redo: () => void;
  setUi: (patch: Partial<Ui>) => void;
  select: (sel: Selection) => void;
  navigate: (r: Route) => void;
  /** Opens a workflow on the canvas, selects a block and centres it. */
  goToStep: (workflow: Slug, step: Slug) => void;
  pick: (req: PickerRequest) => void;
  toast: (text: string, undo?: boolean | ToastAction) => void;
}

export const HISTORY_MAX = 100;
const COALESCE_MS = 1200;

/** Workflow shown on the canvas for a route (the root when none or unknown). */
export function currentWorkflow(s: Pick<EditorState, 'doc' | 'route'>): Slug {
  const id = s.route.screen === 'workflow' ? s.route.workflow : undefined;
  return id && wfOf(s.doc, id) ? id : s.doc.root;
}

const clone = <T,>(v: T): T => structuredClone(v);

/** What a change says while the project is view only (the toast carries an Edit button). */
export const LOCKED = 'View only. Edit opens a draft of the project.';

/** 1.4.2 → 1.4.3 (a pre-release or build suffix is dropped); anything else stays as it is. */
export function bumpPatch(v: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : v;
}

export function createEditor(
  doc: WorkflowFile,
  opts: { now?: () => number; route?: Route; draft?: Draft | null; /** Changes need Edit (a draft) first; the app sets it, tests mostly don't. */ requireDraft?: boolean } = {},
): StoreApi<EditorState> {
  const now = opts.now ?? (() => Date.now());
  let lastKey: string | undefined;
  let lastAt = 0;
  let toastN = 0;
  return createStore<EditorState>()((set, get) => ({
    doc,
    draft: opts.draft ?? null,
    discarded: null,
    saves: 0,
    past: [],
    future: [],
    route: opts.route ?? { screen: 'workflow' },
    ui: {
      selection: null,
      drawer: false,
      inspectorTab: 'details',
      leftTab: 'blocks',
      drawKind: 'handoff',
      picker: null,
      focus: null,
      tidyTick: 0,
      fitTick: 0,
      toast: null,
      librarySearch: '',
    },
    edit: (fn, coalesce) => {
      if (opts.requireDraft && !get().draft) return get().toast(LOCKED, { label: 'Edit', run: () => get().startDraft() });
      const { doc: cur, past } = get();
      const next = clone(cur);
      fn(next);
      const t = now();
      const fold = coalesce !== undefined && coalesce === lastKey && t - lastAt < COALESCE_MS;
      lastKey = coalesce;
      lastAt = t;
      set({ doc: next, past: fold ? past : [...past, cur].slice(-HISTORY_MAX), future: [] });
    },
    replace: (d, fresh) => {
      lastKey = undefined;
      const { doc: cur, past } = get();
      set((s) => ({
        doc: d,
        draft: null,
        discarded: null,
        past: fresh ? [] : [...past, cur].slice(-HISTORY_MAX),
        future: [],
        ui: { ...s.ui, selection: null, focus: null },
      }));
    },
    applyAgent: (d, turn) => {
      if (!get().draft) return;
      const key = `agent:${turn}`;
      const { doc: cur, past } = get();
      const fold = lastKey === key;
      lastKey = key;
      set({ doc: d, past: fold ? past : [...past, cur].slice(-HISTORY_MAX), future: [] });
      get().select(validSelection(get()));
    },
    startDraft: () => {
      if (get().draft) return;
      lastKey = undefined;
      // A file saved before ADR-0052 stored names and Workflow-block ports the app now works out;
      // the draft starts without the ones it would show anyway, so no block looks different and
      // the base carries the same change (a draft never shows it as an edit of the person's).
      const saved = get().doc;
      const migrated = clone(saved);
      const r = adoptDerived(migrated);
      const base = r.names || r.ports ? migrated : saved;
      // Undo stays inside the draft: it never reaches back past the saved workflow.
      set({ doc: base, draft: { base, since: now() }, discarded: null, past: [], future: [] });
    },
    commitDraft: () => {
      const d = get().draft;
      if (!d) return undefined;
      lastKey = undefined;
      const cur = get().doc;
      // Nothing but blocks moved (or added and deleted again): no new version; the layout is kept.
      if (cur === d.base || layoutOnly(d.base, cur)) {
        set({ draft: null, discarded: null, past: [], future: [] });
        return d.base;
      }
      // One version line: each saved version is a new harness release, unless the draft set one.
      const same = cur.harness.version === d.base.harness.version;
      const doc = same ? { ...cur, harness: { ...cur.harness, version: bumpPatch(cur.harness.version) } } : cur;
      set((s) => ({ doc, draft: null, discarded: null, saves: s.saves + 1, past: [], future: [] }));
      return d.base;
    },
    discardDraft: () => {
      const d = get().draft;
      if (!d) return;
      lastKey = undefined;
      const { doc: cur, past } = get();
      set({ doc: d.base, draft: null, discarded: cur === d.base ? null : { doc: cur, draft: d }, past: opts.requireDraft ? [] : [...past, cur].slice(-HISTORY_MAX), future: [] });
      get().select(validSelection(get()));
    },
    restoreDraft: () => {
      const x = get().discarded;
      if (!x || get().draft || get().doc !== x.draft.base) return false;
      lastKey = undefined;
      set({ doc: x.doc, draft: x.draft, discarded: null, past: [], future: [] });
      get().select(validSelection(get()));
      return true;
    },
    undo: () => {
      if (opts.requireDraft && !get().draft) return;
      const { past, doc: cur, future } = get();
      const prev = past[past.length - 1];
      if (!prev) return;
      lastKey = undefined;
      set({ doc: prev, past: past.slice(0, -1), future: [cur, ...future] });
      get().select(validSelection(get()));
    },
    redo: () => {
      if (opts.requireDraft && !get().draft) return;
      const { past, doc: cur, future } = get();
      const next = future[0];
      if (!next) return;
      lastKey = undefined;
      set({ doc: next, past: [...past, cur].slice(-HISTORY_MAX), future: future.slice(1) });
      get().select(validSelection(get()));
    },
    setUi: (patch) => set((s) => ({ ui: { ...s.ui, ...patch } })),
    select: (selection) =>
      set((s) => (s.ui.selection === selection ? s : { ui: { ...s.ui, selection, inspectorTab: selection ? s.ui.inspectorTab : 'details' } })),
    navigate: (route) => {
      const prev = get().route;
      const sameWf = prev.screen === 'workflow' && route.screen === 'workflow' && prev.workflow === route.workflow;
      set((s) => ({ route, ui: sameWf ? s.ui : { ...s.ui, selection: null } }));
    },
    goToStep: (workflow, step) => {
      set((s) => ({
        route: { screen: 'workflow', workflow },
        ui: { ...s.ui, selection: { kind: 'step', id: step }, focus: { step, n: (s.ui.focus?.n ?? 0) + 1 } },
      }));
    },
    pick: (picker) => get().setUi({ picker }),
    toast: (text, undo) => get().setUi({ toast: { id: ++toastN, text, ...(undo === true ? { undo } : undo ? { action: undo } : {}) } }),
  }));
}

/** Drops a selection that no longer exists in the open workflow (after undo/redo). */
function validSelection(s: EditorState): Selection {
  const sel = s.ui.selection;
  if (!sel) return null;
  const wf = wfOf(s.doc, currentWorkflow(s));
  if (!wf) return null;
  if (sel.kind === 'step') return wf.steps.some((x) => x.id === sel.id) ? sel : null;
  return wf.connections.some((x) => x.id === sel.id) ? sel : null;
}

/* ───────── the app's instance ───────── */

let app: StoreApi<EditorState> | undefined;

/** Installs the app store (main.tsx; tests make their own with createEditor), with what it
 *  does after each change (watch.ts: layout freeze, Undo toast cleanup). */
export function installEditor(store: StoreApi<EditorState>): void {
  app = store;
  watchEdits(store);
}

export function editor(): StoreApi<EditorState> {
  if (!app) throw new Error('editor store not installed');
  return app;
}

/** React hook on the app store. */
export function useEditor<T>(selector: (s: EditorState) => T): T {
  return useStore(editor(), selector);
}

export const routeFromLocation = (): Route => parseRoute(typeof location === 'undefined' ? '' : location.hash);
