/** What changed between versions, open / save a workflow .json, and the default example. The
 *  project, its draft and its versions are kept by the Registry (store/projects.ts). */
import { nameOf } from './names';
import { adoptDerived, COLLECTION, ENTITY_KINDS } from '@flowbench/core';
import { parseWorkflowText, type LibraryBase, type WorkflowFile } from '@flowbench/schema';
import example from '../../../../examples/pad-like/workflow.json';

/** The PAD-like example (examples/pad-like/workflow.json): the first project of an empty Registry. */
/** The example project, in the shape the app saves (ADR-0052): blocks keep only names of their
 *  own, Workflow blocks no stored ports. */
export function exampleDoc(): WorkflowFile {
  const d = structuredClone(example as unknown as WorkflowFile);
  adoptDerived(d);
  return d;
}

/** One published version of the project, as the Registry keeps it (version.list / version.get).
 *  v1 is where it started; every Save version makes the next one. */
export interface SavedVersion {
  id: string;
  /** Its number: v1, v2, … */
  n: number;
  /** When it was published (ms). */
  at: number;
  /** What changed from the version before, in words. */
  note: string;
  /** The Registry's hash of its document. */
  hash: string;
  doc: WorkflowFile;
  /** The Registry's verdict, judged by the compiler when the version was published and never
   *  re-derived here (QA P13-1): the workflows a run may start at, or the problems that stop it. */
  verdict: Verdict;
  /** Its build was recorded by the one-time upgrade with this compiler, at this time (ms), not at publish (ADR-0058). */
  rebuilt?: { compiler: string; at: number };
  /**
   * Why it cannot run as it is kept (ADR-0058, P7-2): `does-not-compile`, today's compiler cannot
   * build it (open it as a draft, fix it and publish); `plan-unreadable`, its kept plan is in a format
   * this FlowBench cannot read and it compiles today (publish it again as the next version).
   */
  republish?: 'does-not-compile' | 'plan-unreadable';
  /** ADR-0065: the version its draft started from (absent when the Registry did not record it). */
  parent?: number;
  /** ADR-0065: the branch it is on (absent: `main`). */
  branch?: string;
}

/** Runnable with the workflows the plan starts at (its entries), or not runnable with its problems. */
export type Verdict = { runnable: true; entries: string[] } | { runnable: false; problems: { message: string }[] };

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
  for (const k of COLLECTIONS) {
    const la = new Map((a.library[k] ?? []).map((e) => [e.name, JSON.stringify(e)]));
    const lb = new Map((b.library[k] ?? []).map((e) => [e.name, JSON.stringify(e)]));
    for (const [n, v] of lb) if (la.get(n) !== v) lib++;
    for (const n of la.keys()) if (!lb.has(n)) lib++;
  }
  lib += originChanges(a, b).length;
  if (lib) parts.push(`Library: ${plural(lib, 'entry')}`.replace('entrys', 'entries'));
  // Save version bumps the harness version itself: that alone is not a settings change.
  const settings = (d: WorkflowFile) => JSON.stringify([{ ...d.harness, version: '' }, d.params]);
  if (settings(a) !== settings(b)) parts.push('project settings');
  // ADR-0065: an earlier version opened as a draft and saved as it was differs only in its harness version
  if (!parts.length && a.harness.version !== b.harness.version) return `No change but the harness version (${b.harness.version})`;
  return parts.length ? parts.join(' · ') : 'Layout only';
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
    | { kind: 'entity'; collection: Collection; name: string }
    | { kind: 'settings' }
    | null;
}

const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

type Collection = (typeof COLLECTION)[keyof typeof COLLECTION];
/** The Library's collections (not `from`, which records where copies came from). */
const COLLECTIONS: readonly Collection[] = ENTITY_KINDS.map((k) => COLLECTION[k]);

/** Copies in both files whose recorded Library origin differs. An added, removed or renamed
 *  entity is listed as that; its origin goes with it. */
function originChanges(a: WorkflowFile, b: WorkflowFile): Array<{ collection: Collection; name: string; base: LibraryBase | undefined }> {
  const out: Array<{ collection: Collection; name: string; base: LibraryBase | undefined }> = [];
  for (const k of COLLECTIONS) {
    const fa = a.library.from?.[k] ?? {};
    const fb = b.library.from?.[k] ?? {};
    const was = new Set((a.library[k] ?? []).map((e) => e.name));
    const there = new Set((b.library[k] ?? []).map((e) => e.name));
    for (const name of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
      if (!was.has(name) || !there.has(name) || same(fa[name], fb[name])) continue;
      out.push({ collection: k, name, base: fb[name] });
    }
  }
  return out;
}

/**
 * What the draft changed, one row per thing a person did (round 4): a block added, removed or
 * changed; a connection added, removed or changed, unless it only follows a block change (the
 * wires of an added or removed block, or the wire a block was inserted on); a workflow added,
 * removed or renamed; a Library entry; the project settings. Moving blocks (layout) is not a
 * change, and the harness version Save version bumps is not one either. Adding then deleting a
 * block leaves nothing.
 */
export function draftChanges(a0: WorkflowFile, b0: WorkflowFile): DraftChange[] {
  if (a0 === b0) return [];
  // What the app works out (ADR-0052's names and ports) is compared as it is shown: a name or a
  // port list a file stores that equals the derived one is never a change (QA P13-4).
  const a = shown(a0);
  const b = shown(b0);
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
      if (!was)
        out.push({
          label: `Added ${nameOf(b, w.id, x.id)}`,
          to: { kind: 'step', workflow: w.id, step: x.id },
        });
      else if (!same(was, x))
        out.push({
          label: `Changed ${nameOf(b, w.id, x.id)}`,
          to: { kind: 'step', workflow: w.id, step: x.id },
        });
    }
    for (const x of o.steps)
      if (removed.has(x.id))
        out.push({
          label: `Removed ${nameOf(a, w.id, x.id)}`,
          to: { kind: 'workflow', workflow: w.id },
        });
    // Connections: only the ones no block change explains.
    const ca = new Map(o.connections.map((c) => [c.id, c]));
    const cb = new Map(w.connections.map((c) => [c.id, c]));
    const touches = (c: { from: { step: string }; to: { step: string } }) => added.has(c.from.step) || added.has(c.to.step) || removed.has(c.from.step) || removed.has(c.to.step);
    const stepWord = (id: string) => (sb.has(id) ? nameOf(b, w.id, id) : nameOf(a, w.id, id));
    const wireWords = (c: { from: { step: string }; to: { step: string } }) => `${stepWord(c.from.step)} → ${stepWord(c.to.step)}`;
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
  for (const o of originChanges(a, b)) out.push({ label: o.base ? `Recorded ${o.name} as Library v${String(o.base.version)}` : `Forgot where ${o.name} came from`, to: o.base ? { kind: 'entity', collection: o.collection, name: o.name } : null });
  for (const k of COLLECTIONS) {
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

/** `d` without what it stores that the app works out anyway (a copy; `d` itself when nothing is). */
function shown(d: WorkflowFile): WorkflowFile {
  const c = structuredClone(d);
  const r = adoptDerived(c);
  return r.names || r.ports ? c : d;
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
