/**
 * The workflow tree the sidebar draws: the root, then each nested workflow under the parent whose
 * Workflow block uses it. A workflow used by several parents shows under each of them (marked
 * "used in n"), so every place it runs is visible where you look for it. Workflows no Workflow
 * block reaches are listed after the tree. Pure: no DOM, no store.
 */
import type { Diagnostic, Slug, WorkflowFile } from '@flowbench/schema';
import { wfOf } from '../store/ops';
import type { Route } from '../store/route';

/** True on a workflow route that names a workflow the project does not have (a not-found page). */
export const unknownWorkflow = (s: { route: Route; doc: WorkflowFile }): boolean => s.route.screen === 'workflow' && !!s.route.workflow && !wfOf(s.doc, s.route.workflow);

export interface WfNode {
  id: Slug;
  name: string;
  /** Ids from the top of this tree down to and including this node. */
  path: Slug[];
  depth: number;
  children: WfNode[];
  /** Names of the distinct workflows whose Workflow blocks use this one. */
  usedIn: string[];
  /** This node closes a loop (a workflow that contains itself, directly or not): not expanded. */
  cycle?: true;
}

export interface WfTree {
  root?: WfNode;
  /** Workflows no Workflow block reaches from the root, each with its own subtree. */
  unused: WfNode[];
}

/** Nested workflow ids a workflow's Workflow blocks use, in block order, each once. */
export function childIds(doc: WorkflowFile, id: Slug): Slug[] {
  const out: Slug[] = [];
  for (const s of wfOf(doc, id)?.steps ?? []) if (s.kind === 'workflow' && wfOf(doc, s.workflow) && !out.includes(s.workflow)) out.push(s.workflow);
  return out;
}

/** For each workflow, the distinct parents that use it, in document order. */
export function parentsOf(doc: WorkflowFile): Map<Slug, Slug[]> {
  const m = new Map<Slug, Slug[]>();
  for (const w of doc.workflows)
    for (const c of childIds(doc, w.id)) {
      const ps = m.get(c) ?? [];
      if (!ps.includes(w.id)) ps.push(w.id);
      m.set(c, ps);
    }
  return m;
}

export function workflowTree(doc: WorkflowFile): WfTree {
  const parents = parentsOf(doc);
  const nameOf = (id: Slug) => wfOf(doc, id)?.name ?? id;
  const seen = new Set<Slug>();
  const build = (id: Slug, path: Slug[]): WfNode => {
    seen.add(id);
    const here = [...path, id];
    const node: WfNode = { id, name: nameOf(id), path: here, depth: path.length, children: [], usedIn: (parents.get(id) ?? []).map(nameOf) };
    if (path.includes(id)) {
      node.cycle = true;
      return node;
    }
    node.children = childIds(doc, id).map((c) => build(c, here));
    return node;
  };
  const root = wfOf(doc, doc.root) ? build(doc.root, []) : undefined;
  const unused: WfNode[] = [];
  // Unreached workflows nobody else uses first (tops of their own trees), then any left (loops).
  const rest = doc.workflows.map((w) => w.id).filter((id) => !seen.has(id));
  for (const id of [...rest.filter((r) => !(parents.get(r) ?? []).length), ...rest]) if (!seen.has(id)) unused.push(build(id, []));
  return { root, unused };
}

/** Every node of a tree, depth first. */
export function flatten(t: WfTree): WfNode[] {
  const out: WfNode[] = [];
  const walk = (n: WfNode) => {
    out.push(n);
    n.children.forEach(walk);
  };
  if (t.root) walk(t.root);
  t.unused.forEach(walk);
  return out;
}

/**
 * The path shown for a workflow route: the `via` the user came through when it is a real path
 * (starts at the root or another workflow people start, each workflow uses the next), else the
 * first path from the root.
 */
export function trailFor(doc: WorkflowFile, target: Slug, via: Slug[] | undefined, fallback: (doc: WorkflowFile, t: Slug) => Slug[]): Slug[] {
  if (via?.length && (via[0] === doc.root || isStarted(doc, via[0]!))) {
    const full = [...via, target];
    if (full.every((id, i) => i === 0 || childIds(doc, full[i - 1]!).includes(id)) && new Set(full).size === full.length) return full;
  }
  return fallback(doc, target);
}

/** Error and warning counts per workflow. */
export function problemsByWorkflow(ds: Diagnostic[]): Map<Slug, { errors: number; warnings: number }> {
  const m = new Map<Slug, { errors: number; warnings: number }>();
  for (const d of ds) {
    const w = d.at.workflow;
    if (!w) continue;
    const c = m.get(w) ?? { errors: 0, warnings: 0 };
    if (d.level === 'error') c.errors++;
    else if (d.level === 'warning') c.warnings++;
    m.set(w, c);
  }
  return m;
}

/** One or two letters that stand for a workflow: initials of its first two words. */
export function monogram(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).replace(/^./, (c) => c.toUpperCase());
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

/** A workflow people (or a schedule or event) can start: it has a Trigger that is not "called". */
export function isStarted(doc: WorkflowFile, id: Slug): boolean {
  return !!wfOf(doc, id)?.steps.some((s) => s.kind === 'trigger' && s.on !== 'called');
}

export interface WfItem {
  id: Slug;
  name: string;
  /** Slash commands its started Triggers become (without the namespace). */
  commands: string[];
  /** Names of the distinct workflows whose Workflow blocks run this one. */
  usedIn: string[];
}

/**
 * The sidebar's two flat lists, each workflow once, in file order. Workflows people can start
 * (black; they may also run as a block somewhere), and sub-workflows that only run as a block
 * (white: their one Trigger is "called").
 */
export function workflowLists(doc: WorkflowFile): { started: WfItem[]; subs: WfItem[] } {
  const parents = parentsOf(doc);
  const nameOf = (id: Slug) => wfOf(doc, id)?.name ?? id;
  const started: WfItem[] = [];
  const subs: WfItem[] = [];
  for (const w of doc.workflows) {
    const commands = w.steps.flatMap((s) => (s.kind === 'trigger' && s.on !== 'called' ? [s.command ?? s.id] : []));
    const item = { id: w.id, name: w.name, commands, usedIn: (parents.get(w.id) ?? []).map(nameOf) };
    const hasTrigger = w.steps.some((s) => s.kind === 'trigger');
    (commands.length || !hasTrigger ? started : subs).push(item);
  }
  return { started, subs };
}

export interface ForestNode extends WfItem {
  /** Ids from the top-level workflow down to and including this one. */
  path: Slug[];
  depth: number;
  started: boolean;
  children: ForestNode[];
  /** Closes a loop (a workflow that contains itself): not expanded. */
  cycle?: true;
}

/**
 * The sidebar's tree: each workflow people start at the top, with the sub-workflows its Workflow
 * blocks use nested under it (and theirs under them). A sub-workflow used in several places shows
 * under each; one nothing uses is listed apart, so every workflow appears at least once.
 */
export function workflowForest(doc: WorkflowFile): { roots: ForestNode[]; unused: ForestNode[] } {
  const { started, subs } = workflowLists(doc);
  const items = new Map<Slug, WfItem>([...started, ...subs].map((i) => [i.id, i]));
  const isTop = new Set(started.map((i) => i.id));
  const seen = new Set<Slug>();
  const build = (id: Slug, path: Slug[]): ForestNode => {
    seen.add(id);
    const here = [...path, id];
    const node: ForestNode = { ...items.get(id)!, path: here, depth: path.length, started: isTop.has(id), children: [] };
    if (path.includes(id)) return { ...node, cycle: true };
    node.children = childIds(doc, id)
      .filter((c) => items.has(c))
      .map((c) => build(c, here));
    return node;
  };
  const roots = started.map((i) => build(i.id, []));
  const unused: ForestNode[] = [];
  // Sub-workflows nothing reaches: the ones no other workflow uses first (the tops of their own
  // little trees), then any left over (loops), each once.
  const parents = parentsOf(doc);
  const rest = subs.map((i) => i.id).filter((id) => !seen.has(id));
  for (const id of [...rest.filter((r) => !(parents.get(r) ?? []).length), ...rest]) if (!seen.has(id)) unused.push(build(id, []));
  return { roots, unused };
}
