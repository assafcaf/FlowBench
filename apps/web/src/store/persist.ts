/** Autosave to localStorage, open / save a workflow .json, and the default example. */
import { parseWorkflowText, type WorkflowFile } from '@flowbench/schema';
import type { StoreApi } from 'zustand/vanilla';
import example from '../../../../fixtures/pad-like/workflow.json';
import type { Draft, EditorState } from './editor';

/** The saved workflow. While an assistant draft is open this stays the version before it. */
export const STORAGE_KEY = 'flowbench.doc.v1';
/** The open assistant draft, if any: `{doc, since}`. */
export const DRAFT_KEY = 'flowbench.draft.v1';
/** Earlier versions kept on Update, Discard and Open (newest first, at most VERSIONS_MAX). */
export const VERSIONS_KEY = 'flowbench.versions.v1';
export const VERSIONS_MAX = 20;

/** The PAD-like example (fixtures/pad-like/workflow.json), loaded when nothing is saved. */
export const exampleDoc = (): WorkflowFile => structuredClone(example as unknown as WorkflowFile);

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

const isDoc = (v: unknown): v is WorkflowFile => {
  const o = v as Partial<WorkflowFile> | null;
  return !!o && typeof o === 'object' && Array.isArray(o.workflows) && !!o.library && typeof o.root === 'string';
};

function readJson(key: string): unknown {
  try {
    const raw = storage()?.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, v: unknown): void {
  try {
    if (v === undefined) storage()?.removeItem(key);
    else storage()?.setItem(key, JSON.stringify(v));
  } catch {
    /* storage full or blocked: the in-memory doc is still the truth */
  }
}

/** The saved doc if it is at least a workflow-shaped object; else the example. */
export function loadDoc(): WorkflowFile {
  const v = readJson(STORAGE_KEY);
  return isDoc(v) ? v : exampleDoc();
}

/** The saved workflow and the assistant draft over it, if one was open when the page closed. */
export function loadSession(): { doc: WorkflowFile; draft: Draft | null } {
  const base = loadDoc();
  const d = readJson(DRAFT_KEY) as { doc?: unknown; since?: unknown } | undefined;
  if (d && isDoc(d.doc) && typeof d.since === 'number') return { doc: d.doc, draft: { base, since: d.since } };
  return { doc: base, draft: null };
}

/** Writes the saved workflow (the draft's base while a draft is open) and the draft, 300 ms
 *  after the last change. Returns the unsubscribe. */
export function autosave(store: StoreApi<EditorState>, delay = 300): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return store.subscribe((st, prev) => {
    if (st.doc === prev.doc && st.draft === prev.draft) return;
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      const s = store.getState();
      writeJson(STORAGE_KEY, s.draft ? s.draft.base : s.doc);
      writeJson(DRAFT_KEY, s.draft ? { doc: s.doc, since: s.draft.since } : undefined);
    }, delay);
  });
}

/* ───────── earlier versions ───────── */

export interface SavedVersion {
  id: string;
  /** When it was put aside (ms). */
  at: number;
  /** Why it was kept, in words ("Before the assistant's changes"). */
  note: string;
  doc: WorkflowFile;
}

export function loadVersions(): SavedVersion[] {
  const v = readJson(VERSIONS_KEY);
  return Array.isArray(v) ? (v as SavedVersion[]).filter((x) => x && typeof x.id === 'string' && isDoc(x.doc)) : [];
}

/** Keep a version (newest first). Returns the new list. */
export function keepVersion(doc: WorkflowFile, note: string, at = Date.now()): SavedVersion[] {
  const list = [{ id: `${at}-${Math.random().toString(36).slice(2, 7)}`, at, note, doc }, ...loadVersions()].slice(0, VERSIONS_MAX);
  writeJson(VERSIONS_KEY, list);
  return list;
}

/**
 * Keeps the version a change replaces: the saved workflow when a draft is applied (Update), the
 * draft when it is discarded, the open workflow when a file or the example replaces it.
 * `onKeep` lets the UI refresh its list.
 */
export function trackVersions(store: StoreApi<EditorState>, onKeep: (list: SavedVersion[]) => void = () => {}): () => void {
  return store.subscribe((st, prev) => {
    const was = prev.draft;
    if (was && !st.draft) {
      if (st.doc === was.base) onKeep(keepVersion(prev.doc, "The assistant's draft you discarded"));
      else if (st.doc === prev.doc) onKeep(keepVersion(was.base, "Before you applied the assistant's changes"));
      else onKeep(keepVersion(was.base, 'Before you opened another workflow'));
    }
  });
}

/** The text a saved .json holds (what the CLI reads). */
export const docText = (doc: WorkflowFile): string => JSON.stringify(doc, null, 2) + '\n';

export function saveFile(doc: WorkflowFile): void {
  const blob = new Blob([docText(doc)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${doc.harness?.name || 'workflow'}.workflow.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Reads a picked file. Accepts any JSON with workflows + library + root, even with schema
 * problems (they show in the Validate drawer); refuses non-JSON with a plain message.
 */
export async function readFile(file: File): Promise<{ ok: true; doc: WorkflowFile; problems: number } | { ok: false; message: string }> {
  const text = await file.text();
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, message: `${file.name} is not JSON. Pick a FlowBench workflow .json file.` };
  }
  const o = v as Partial<WorkflowFile>;
  if (!o || typeof o !== 'object' || !Array.isArray(o.workflows) || !o.library || typeof o.root !== 'string')
    return { ok: false, message: `${file.name} is not a FlowBench workflow: it needs format, harness, library, workflows and root.` };
  const parsed = parseWorkflowText(text);
  return { ok: true, doc: o as WorkflowFile, problems: parsed.ok ? 0 : parsed.diagnostics.length };
}
