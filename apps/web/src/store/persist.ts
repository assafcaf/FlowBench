/** Autosave to localStorage, open / save a workflow .json, and the default example. */
import { parseWorkflowText, type WorkflowFile } from '@flowbench/schema';
import type { StoreApi } from 'zustand/vanilla';
import example from '../../../../examples/pad-like/workflow.json';
import type { Draft, EditorState } from './editor';

/** The saved project. While a draft is open this stays the version the draft started from. */
export const STORAGE_KEY = 'flowbench.doc.v1';
/** The open assistant draft, if any: `{doc, since}`. */
export const DRAFT_KEY = 'flowbench.draft.v1';
/** A project's versions, one per Save version (newest first, the last VERSIONS_MAX). The key carries
 *  the open project's id (setVersionScope). */
export const versionsKey = (project: string) => `flowbench.history.${project}.v1`;
export const VERSIONS_MAX = 50;
let scope = 'p1';
/** Which project's versions loadVersions and recordVersion read and write. */
export function setVersionScope(project: string): void {
  scope = project;
}

/** The PAD-like example (examples/pad-like/workflow.json), loaded when nothing is saved. */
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

/* ───────── versions ───────── */

/** One saved state of the project. v1 is where it started; every Save version makes the next one.
 *  Edits inside a draft (Edit … Save version) all land in the one version Update makes. */
export interface SavedVersion {
  id: string;
  /** Its number: v1, v2, … */
  n: number;
  /** When it was saved (ms). */
  at: number;
  /** What changed from the version before, in words. */
  note: string;
  doc: WorkflowFile;
}

export function loadVersions(): SavedVersion[] {
  const v = readJson(versionsKey(scope));
  return Array.isArray(v) ? (v as SavedVersion[]).filter((x) => x && typeof x.id === 'string' && typeof x.n === 'number' && isDoc(x.doc)) : [];
}

/** Save the next version (newest first). Returns the new list. */
export function recordVersion(doc: WorkflowFile, note: string, at = Date.now()): SavedVersion[] {
  const old = loadVersions();
  const n = (old[0]?.n ?? 0) + 1;
  const list = [{ id: `${at}-${Math.random().toString(36).slice(2, 7)}`, n, at, note, doc }, ...old].slice(0, VERSIONS_MAX);
  writeJson(versionsKey(scope), list);
  return list;
}

/** A project with no versions yet starts at v1: what it holds now. */
export function ensureHistory(doc: WorkflowFile): SavedVersion[] {
  const list = loadVersions();
  return list.length ? list : recordVersion(doc, 'Starting point');
}

export function dropHistory(project: string): void {
  writeJson(versionsKey(project), undefined);
}

/** What changed between two versions, in a few words: per workflow and for the Library. */
export function changeSummary(a: WorkflowFile, b: WorkflowFile): string {
  const parts: string[] = [];
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const ids = (xs: Array<{ id: string }>) => new Map(xs.map((x) => [x.id, JSON.stringify(x)]));
  const aw = new Map(a.workflows.map((w) => [w.id, w]));
  for (const w of b.workflows) {
    const o = aw.get(w.id);
    if (!o) {
      parts.push(`added ${w.name}`);
      continue;
    }
    const sa = ids(o.steps);
    const sb = ids(w.steps);
    let added = 0;
    let changed = 0;
    for (const [k, v] of sb) if (!sa.has(k)) added++;
    else if (sa.get(k) !== v) changed++;
    const removed = [...sa.keys()].filter((k) => !sb.has(k)).length;
    const wires = JSON.stringify(o.connections) !== JSON.stringify(w.connections);
    const bits = [added ? `+${plural(added, 'block')}` : '', removed ? `−${plural(removed, 'block')}` : '', changed ? `${plural(changed, 'block')} changed` : '', !added && !removed && !changed && wires ? 'connections' : '', o.name !== w.name ? 'renamed' : ''].filter(Boolean);
    if (!bits.length && o.description !== w.description) bits.push('description');
    if (bits.length) parts.push(`${w.name}: ${bits.join(', ')}`);
  }
  for (const w of a.workflows) if (!b.workflows.some((x) => x.id === w.id)) parts.push(`deleted ${w.name}`);
  let lib = 0;
  for (const k of Object.keys(b.library) as Array<keyof WorkflowFile['library']>) {
    const la = new Map((a.library[k] ?? []).map((e) => [e.name, JSON.stringify(e)]));
    const lb = new Map((b.library[k] ?? []).map((e) => [e.name, JSON.stringify(e)]));
    for (const [n, v] of lb) if (la.get(n) !== v) lib++;
    for (const n of la.keys()) if (!lb.has(n)) lib++;
  }
  if (lib) parts.push(`Library: ${plural(lib, 'entry')}`.replace('entrys', 'entries'));
  // Save version bumps the harness version itself: that alone is not a settings change.
  const settings = (d: WorkflowFile) => JSON.stringify([{ ...d.harness, version: '' }, d.params]);
  if (settings(a) !== settings(b)) parts.push('project settings');
  return parts.length ? parts.join(' · ') : 'Layout only';
}

/**
 * Save version records the next version: everything changed since Edit, in one (the store bumps
 * `saves` on each Save version that changed something). Discard draft saves nothing (the saved
 * version is still the latest). `onKeep` lets the UI refresh its list.
 */
export function trackVersions(store: StoreApi<EditorState>, onKeep: (list: SavedVersion[]) => void = () => {}): () => void {
  return store.subscribe((st, prev) => {
    const was = prev.draft;
    if (was && st.saves !== prev.saves && st.doc !== was.base) onKeep(recordVersion(st.doc, changeSummary(was.base, st.doc)));
  });
}

/** One change in a draft, as the draft chip's menu lists it: what, in words, and where it is. */
export interface DraftChange {
  /** "Added Plan", "Changed planner", "Project settings". */
  label: string;
  /** Where it lives now (a workflow, a block, a wire, a Library entry, the settings), if anywhere. */
  to:
    | { kind: 'workflow'; workflow: string }
    | { kind: 'step'; workflow: string; step: string }
    | { kind: 'wire'; workflow: string; wire: string }
    | { kind: 'entity'; collection: keyof WorkflowFile['library']; name: string }
    | { kind: 'settings' }
    | null;
}

const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

/**
 * What the draft changed, one row per thing a person did (round 4): a block added, removed or
 * changed; a connection added, removed or changed, unless it only follows a block change (the
 * wires of an added or removed block, or the wire a block was inserted on); a workflow added,
 * removed or renamed; a Library entry; the project settings. Moving blocks (layout) is not a
 * change, and the harness version Save version bumps is not one either. Adding then deleting a
 * block leaves nothing.
 */
export function draftChanges(a: WorkflowFile, b: WorkflowFile): DraftChange[] {
  if (a === b) return [];
  const out: DraftChange[] = [];
  const aw = new Map(a.workflows.map((w) => [w.id, w]));
  for (const w of b.workflows) {
    const o = aw.get(w.id);
    if (!o) {
      out.push({ label: `Added ${w.name}`, to: { kind: 'workflow', workflow: w.id } });
      continue;
    }
    if (o === w) continue;
    if (o.name !== w.name || o.description !== w.description) out.push({ label: o.name !== w.name ? `Renamed ${o.name} to ${w.name}` : `Described ${w.name}`, to: { kind: 'workflow', workflow: w.id } });
    const sa = new Map(o.steps.map((x) => [x.id, x]));
    const sb = new Map(w.steps.map((x) => [x.id, x]));
    const added = new Set([...sb.keys()].filter((k) => !sa.has(k)));
    const removed = new Set([...sa.keys()].filter((k) => !sb.has(k)));
    for (const x of w.steps) {
      const was = sa.get(x.id);
      if (!was) out.push({ label: `Added ${x.name}`, to: { kind: 'step', workflow: w.id, step: x.id } });
      else if (!same(was, x)) out.push({ label: `Changed ${x.name}`, to: { kind: 'step', workflow: w.id, step: x.id } });
    }
    for (const x of o.steps) if (removed.has(x.id)) out.push({ label: `Removed ${x.name}`, to: { kind: 'workflow', workflow: w.id } });
    // Connections: only the ones no block change explains.
    const ca = new Map(o.connections.map((c) => [c.id, c]));
    const cb = new Map(w.connections.map((c) => [c.id, c]));
    const touches = (c: { from: { step: string }; to: { step: string } }) => added.has(c.from.step) || added.has(c.to.step) || removed.has(c.from.step) || removed.has(c.to.step);
    const nameOf = (id: string) => (sb.get(id) ?? sa.get(id))?.name ?? id;
    const wireWords = (c: { from: { step: string }; to: { step: string } }) => `${nameOf(c.from.step)} → ${nameOf(c.to.step)}`;
    // A block inserted on a wire: the old wire's ends now reach the new block.
    const spliced = (c: { from: { step: string }; to: { step: string } }) =>
      [...added].some((s) => w.connections.some((x) => x.from.step === c.from.step && x.to.step === s) && w.connections.some((x) => x.from.step === s && x.to.step === c.to.step));
    for (const c of w.connections) {
      const was = ca.get(c.id);
      if (touches(c)) continue;
      if (!was) out.push({ label: `Connected ${wireWords(c)}`, to: { kind: 'wire', workflow: w.id, wire: c.id } });
      else if (!same(was, c)) out.push({ label: `Changed ${wireWords(c)}`, to: { kind: 'wire', workflow: w.id, wire: c.id } });
    }
    for (const c of o.connections) if (!cb.has(c.id) && !touches(c) && !spliced(c)) out.push({ label: `Disconnected ${wireWords(c)}`, to: { kind: 'workflow', workflow: w.id } });
  }
  for (const w of a.workflows) if (!b.workflows.some((x) => x.id === w.id)) out.push({ label: `Deleted ${w.name}`, to: null });
  for (const k of Object.keys(b.library) as Array<keyof WorkflowFile['library']>) {
    const la = new Map((a.library[k] ?? []).map((e) => [e.name, e]));
    const lb = new Map((b.library[k] ?? []).map((e) => [e.name, e]));
    for (const [n, e] of lb) {
      const was = la.get(n);
      if (!was) out.push({ label: `Added ${n}`, to: { kind: 'entity', collection: k, name: n } });
      else if (!same(was, e)) out.push({ label: `Changed ${n}`, to: { kind: 'entity', collection: k, name: n } });
    }
    for (const n of la.keys()) if (!lb.has(n)) out.push({ label: `Removed ${n}`, to: null });
  }
  const settings = (d: WorkflowFile) => [d.harness, d.params, d.root];
  if (!same(settings(a), settings(b))) out.push({ label: 'Project settings', to: { kind: 'settings' } });
  return out;
}

/** How many things the draft changed (the rows of draftChanges): the one count every place shows. */
export const changeCount = (a: WorkflowFile, b: WorkflowFile): number => draftChanges(a, b).length;

/** True when two docs differ only in where blocks sit (or not at all). */
export const layoutOnly = (a: WorkflowFile, b: WorkflowFile): boolean => a === b || changeCount(a, b) === 0;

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
