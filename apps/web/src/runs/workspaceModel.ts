/**
 * The run page as a workspace (docs/runs-workspace.md): the run's own graph on top, the steps on
 * the left with who works in each, the selected one in the middle, its status on the right. Pure:
 * Workspace.tsx and RunBand.tsx draw what these work out.
 *
 * - A level is one workflow of the run: the root, or a nested workflow opened in place (and, when
 *   it runs once per item, one copy of it). `scopeAt` gives the run as that level sees it.
 * - The agents of a step form a tree: an agent started by an agent sits under it, at any depth.
 *   Finished siblings fold ("researcher ×20 · 1 failed", "+3 done"); what works or failed stays.
 * - Steps that have not started fold into one "later steps" group, except the next ones.
 */
import type { Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import type { CopyRow, CopySet, Lane, NeedsItem, RunView } from './api';
import { copyRun, copySetOf, copyState, lastPass } from './copies';
import { blockStates, inStageOrder, workflowOf, type BlockRun, type BlockState } from './graph';
import { lanesOf } from './activity';

/* ─────────── levels: the root workflow, or a nested one opened in place ─────────── */

/** One step down: a workflow block of the level above, and the copy shown when it runs per item. */
export interface Level {
  block: Slug;
  copy?: string;
}

export interface Scope {
  wf: Workflow;
  /** The run as this level sees it (a copy's own rows and agents). */
  run: RunView;
  states: Map<Slug, BlockRun>;
  /** From the root down: each level's name and the path that opens it. */
  crumbs: Array<{ name: string; path: Level[] }>;
  /** The copies of the block this level is, and the one shown. */
  copies?: { set: CopySet; copy: CopyRow; all: CopyRow[] };
  /** The path that reached it (levels that do not exist are dropped). */
  path: Level[];
}

/** The copy shown first: the one that needs you, else one at work, else the last. */
export function defaultCopy(all: CopyRow[], run: Pick<RunView, 'items' | 'state'>): CopyRow | undefined {
  const st = (c: CopyRow) => copyState(c, run);
  return all.find((c) => st(c) === 'needs-you') ?? all.find((c) => st(c) === 'failed') ?? all.find((c) => st(c) === 'running') ?? all.at(-1);
}

export function scopeAt(doc: WorkflowFile, root: Workflow, run: RunView, path: Level[]): Scope {
  let wf = root;
  let at = run;
  let copies: Scope['copies'];
  const crumbs: Scope['crumbs'] = [{ name: 'Run', path: [] }];
  const kept: Level[] = [];
  for (const lv of path) {
    const step = wf.steps.find((s) => s.id === lv.block);
    const sub = step?.kind === 'workflow' ? workflowOf(doc, step.workflow) : undefined;
    if (!step || step.kind !== 'workflow' || !sub) break;
    const set = copySetOf(at, `${wf.id}.${step.id}`);
    const all = set ? lastPass(set).copies : [];
    const copy = all.find((c) => c.id === lv.copy) ?? (all.length ? defaultCopy(all, at) : undefined);
    copies = undefined;
    if (set && copy) {
      at = copyRun(at, set, copy);
      copies = { set, copy, all };
    }
    wf = sub;
    kept.push({ block: step.id, ...(copy ? { copy: copy.id } : {}) });
    crumbs.push({ name: step.name, path: [...kept] });
  }
  return { wf, run: at, states: blockStates(doc, wf.id, at), crumbs, ...(copies ? { copies } : {}), path: kept };
}

/* ─────────── who works in a step: a tree of agents ─────────── */

export interface LaneNode {
  lane: Lane;
  kids: LaneNode[];
}

const isAgent = (l: Lane) => l.kind === 'agent';

/** Every agent under a lane, at any depth (the lanes of the whole run, by parent). */
function treeOf(lane: Lane, byParent: Map<string, Lane[]>, seen: Set<string>): LaneNode {
  seen.add(lane.id);
  const kids = (byParent.get(lane.id) ?? []).filter((k) => !seen.has(k.id)).map((k) => treeOf(k, byParent, seen));
  return { lane, kids };
}

/**
 * The agents of a step (its own key, its items `<key>.<n>`), each with the agents it started
 * under it. A lane whose parent works in the same step sits under that parent, not beside it.
 */
export function laneTree(lanes: Lane[] | undefined, own: string): LaneNode[] {
  const all = (lanes ?? []).filter(isAgent);
  const mine = lanesOf(all, own);
  const ids = new Set(mine.map((l) => l.id));
  const byParent = new Map<string, Lane[]>();
  for (const l of all) if (l.parent) byParent.set(l.parent, [...(byParent.get(l.parent) ?? []), l]);
  const seen = new Set<string>();
  return mine.filter((l) => !l.parent || !ids.has(l.parent)).map((l) => treeOf(l, byParent, seen));
}

/** Every node under these, at any depth. */
export const below = (nodes: LaneNode[]): LaneNode[] => nodes.flatMap((n) => [n, ...below(n.kids)]);

const active = (l: Lane) => l.state === 'running' || l.state === 'waiting';

/** What a row in the tree is: one agent, or several finished siblings folded into one line. */
export type TreeRow = { kind: 'lane'; node: LaneNode } | { kind: 'fold'; id: string; nodes: LaneNode[]; who?: string; failed: number; all: boolean };

/** Siblings this many or more fold what is finished. */
export const FOLD_AT = 4;

/**
 * Siblings as the tree lists them: with FOLD_AT or more, finished ones fold into one row (all of
 * them: "researcher ×20 · 1 failed"; some, while others work: "+3 done"). A failed one stays in
 * view while its siblings work; `keep` (the selected lane and the lanes above it) never folds.
 */
export function foldSiblings(nodes: LaneNode[], keep: Set<string>, parent = ''): TreeRow[] {
  const rows = nodes.map((node) => ({ kind: 'lane' as const, node }));
  if (nodes.length < FOLD_AT) return rows;
  const held = (n: LaneNode) => below([n]).some((x) => keep.has(x.lane.id));
  const anyActive = nodes.some((n) => below([n]).some((x) => active(x.lane)));
  const foldable = nodes.filter((n) => !held(n) && !below([n]).some((x) => active(x.lane)) && (!anyActive || n.lane.state === 'done'));
  if (foldable.length < 2) return rows;
  const whos = new Set(foldable.map((n) => n.lane.who));
  const fold: TreeRow = {
    kind: 'fold',
    id: `fold:${parent}`,
    nodes: foldable,
    ...(whos.size === 1 ? { who: [...whos][0]! } : {}),
    failed: foldable.filter((n) => n.lane.state === 'failed').length,
    all: foldable.length === nodes.length,
  };
  const out: TreeRow[] = rows.filter((r) => !foldable.includes(r.node));
  // The fold sits where its first member was: a finished group reads in start order.
  const at = nodes.indexOf(foldable[0]!);
  out.splice(Math.min(at, out.length), 0, fold);
  return out;
}

/** "researcher ×20 · 1 failed" (a whole group), "+3 done" (some, while others work). */
export function foldWord(f: Extract<TreeRow, { kind: 'fold' }>): string {
  const failed = f.failed ? ` · ${f.failed} failed` : '';
  if (f.all) return `${f.who ?? 'agents'} ×${f.nodes.length}${failed}`;
  return `+${f.nodes.length} done${failed}`;
}

export interface WorkCount {
  direct: number; // agents the step started itself
  total: number; // with every agent they started, at any depth
  needs: number; // waiting on a person
  running: number;
}

export function countWork(nodes: LaneNode[]): WorkCount {
  const all = below(nodes);
  return { direct: nodes.length, total: all.length, needs: all.filter((n) => n.lane.state === 'waiting').length, running: all.filter((n) => n.lane.state === 'running').length };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "1 agent · 6 subagents · 1 needs you": the step's agents, direct and under them. */
export function workWords(c: WorkCount): string {
  if (!c.total) return '';
  return [plural(c.direct, 'agent'), c.total > c.direct ? plural(c.total - c.direct, 'subagent') : '', c.needs ? `${c.needs} ${c.needs === 1 ? 'needs' : 'need'} you` : ''].filter(Boolean).join(' · ');
}

/** The tile's short line: "spec-writer · 5 sub" (one agent), "implementer ×5" (one kind), "3 agents · 4 sub". */
export function tileWork(nodes: LaneNode[]): string | undefined {
  if (!nodes.length) return undefined;
  const c = countWork(nodes);
  const whos = new Set(nodes.map((n) => n.lane.who));
  const head = nodes.length === 1 ? nodes[0]!.lane.who : whos.size === 1 ? `${[...whos][0]} ×${nodes.length}` : plural(nodes.length, 'agent');
  return c.total > c.direct ? `${head} · ${c.total - c.direct} sub` : head;
}

/** Per level below an agent: "researcher ×3 · 2 done, 1 working" (the status column's Who works here). */
export function levelWords(nodes: LaneNode[]): Array<{ depth: number; text: string }> {
  const out: Array<{ depth: number; text: string }> = [];
  let level = nodes.flatMap((n) => n.kids);
  for (let depth = 1; level.length && depth < 8; depth++) {
    const whos = new Set(level.map((n) => n.lane.who));
    const n = (s: Lane['state']) => level.filter((x) => x.lane.state === s).length;
    const parts = [
      [n('done'), 'done'],
      [n('running'), 'working'],
      [n('waiting'), n('waiting') > 1 ? 'need you' : 'needs you'],
      [n('failed'), 'failed'],
    ]
      .filter(([k]) => k)
      .map(([k, w]) => `${k} ${w}`);
    out.push({ depth, text: `${whos.size === 1 ? [...whos][0] : 'agents'} ×${level.length} · ${parts.join(', ')}` });
    level = level.flatMap((x) => x.kids);
  }
  return out;
}

/** A lane by id, and the lanes above it (its parent, that one's parent…), nearest first. */
export function ancestors(lanes: Lane[] | undefined, id: string): Lane[] {
  const by = new Map((lanes ?? []).map((l) => [l.id, l]));
  const out: Lane[] = [];
  let at = by.get(id)?.parent;
  while (at && by.has(at) && out.length < 16) {
    out.push(by.get(at)!);
    at = by.get(at)!.parent;
  }
  return out;
}

/* ─────────── the steps in order, and what each holds ─────────── */

/** Every step of the level, of every kind, in the order the run takes them. */
export const stepsInOrder = (s: Scope): Step[] => inStageOrder(s.wf, s.states, s.run);

/** The step a lane works for at this level (`<wf>.<step>`, an item `<wf>.<step>.<n>`, a check under it). */
export function stepOfLane(s: Scope, lane: Lane): Slug | undefined {
  const p = lane.key.split('.');
  if (p[0] !== s.wf.id) return undefined;
  return s.wf.steps.find((x) => x.id === p[1])?.id;
}

/** The open requests of a step: its gate or halt, and the questions of the agents in it. */
export function itemsOf(s: Scope, id: Slug): NeedsItem[] {
  const own = `${s.wf.id}.${id}`;
  const lanes = new Set(below(laneTree(s.run.lanes, own)).map((n) => n.lane.id));
  return s.run.items.filter((i) => (i.key && (i.key === own || i.key.startsWith(`${own}.`))) || (i.lane && lanes.has(i.lane)));
}

/** The step to select first: what needs you, else what works, else the last that ended. */
export function defaultStep(s: Scope, notWorkflows = false): Slug | undefined {
  const order = stepsInOrder(s).filter((x) => !notWorkflows || x.kind !== 'workflow');
  const by = (st: BlockState) => order.find((x) => s.states.get(x.id)?.state === st)?.id;
  const ended = order.filter((x) => x.kind !== 'trigger' && s.states.get(x.id)?.state !== 'idle');
  return by('needs-you') ?? by('failed') ?? by('running') ?? by('blocked') ?? by('stopped') ?? ended.at(-1)?.id ?? order[0]?.id;
}

/** What comes after a step: where its waking connections lead, and where a loop goes back to. */
export function nextOf(wf: Workflow, id: Slug): Array<{ step: Step; loop?: { max?: number; when?: string } }> {
  const by = new Map(wf.steps.map((s) => [s.id, s]));
  const out: Array<{ step: Step; loop?: { max?: number; when?: string } }> = [];
  for (const c of wf.connections) {
    if (c.from.step !== id || c.kind === 'message') continue;
    const step = by.get(c.to.step);
    if (!step || out.some((o) => o.step.id === step.id && !o.loop === (c.kind !== 'loop'))) continue;
    if (c.kind === 'loop') out.push({ step, loop: { ...(c.maxAttempts ? { max: c.maxAttempts } : {}), ...(c.from.port ? { when: c.from.port } : {}) } });
    else out.push({ step });
  }
  return out;
}

/* ─────────── later steps: folded into one group ─────────── */

export interface FoldPlan {
  hidden: Set<Slug>;
  /** "4 later steps · 1 needs your approval"; "Later steps" when branches, loops or copies make the count unknown. */
  label: string;
}

const WAKING = new Set(['handoff', 'dispatch', 'after']);
const NEVER_FOLD = new Set<BlockState>(['failed', 'blocked', 'needs-you', 'running', 'rejected', 'stopped', 'skipped', 'done']);

/**
 * Steps that have not started and are not next fold into one group. Next: an idle step whose
 * waking inputs have all started (all of them where the flow branches); before anything started,
 * what the trigger wakes. Started steps, and those that need you or failed, never fold. Under two steps
 * to fold, nothing folds.
 */
export function foldLater(wf: Workflow, states: Map<Slug, BlockRun>, open = false): FoldPlan | undefined {
  if (open) return undefined;
  const state = (id: Slug) => states.get(id)?.state ?? 'idle';
  const started = (id: Slug) => NEVER_FOLD.has(state(id)) || wf.steps.find((s) => s.id === id)?.kind === 'trigger';
  // Next: every step that wakes it has started (a handoff joins all its inputs).
  const next = new Set<Slug>();
  for (const s of wf.steps) {
    if (started(s.id)) continue;
    const from = wf.connections.filter((c) => WAKING.has(c.kind) && c.to.step === s.id).map((c) => c.from.step);
    if (from.length && from.every(started)) next.add(s.id);
  }
  const hidden = new Set(wf.steps.filter((s) => !started(s.id) && !next.has(s.id)).map((s) => s.id));
  if (hidden.size < 2) return undefined;
  const inside = wf.connections.filter((c) => hidden.has(c.from.step) || hidden.has(c.to.step));
  const branches = [...hidden].some((id) => new Set(wf.connections.filter((c) => c.from.step === id && WAKING.has(c.kind)).map((c) => c.to.step)).size > 1);
  const unknown = branches || inside.some((c) => c.kind === 'loop' || (c.kind === 'dispatch' && (c.forEach || (c.fanOut ?? 1) > 1)));
  const gates = wf.steps.filter((s) => hidden.has(s.id) && s.kind === 'gate').length;
  const count = [...hidden].filter((id) => wf.steps.find((s) => s.id === id)?.kind !== 'end').length;
  const head = unknown || !count ? 'Later steps' : `${count} later ${count === 1 ? 'step' : 'steps'}`;
  return { hidden, label: gates ? `${head} · ${gates} ${gates === 1 ? 'needs' : 'need'} your approval` : head };
}

/** Where the page opens: down into the nested workflow at work (that needs you, or runs), level by level. */
export function activePath(doc: WorkflowFile, root: Workflow, run: RunView): Level[] {
  const path: Level[] = [];
  for (let i = 0; i < 6; i++) {
    const s = scopeAt(doc, root, run, path);
    const id = defaultStep(s);
    const step = s.wf.steps.find((x) => x.id === id);
    const st = id ? s.states.get(id)?.state : undefined;
    if (step?.kind !== 'workflow' || (st !== 'running' && st !== 'needs-you')) break;
    path.push({ block: step.id });
  }
  return path;
}

/**
 * Where a press on a nested workflow lands: inside it, and on down while the step that would be
 * selected there is itself a nested workflow that started (a finished one shows its last step).
 */
export function settlePath(doc: WorkflowFile, root: Workflow, run: RunView, start: Level[]): Level[] {
  let path = scopeAt(doc, root, run, start).path;
  for (let i = 0; i < 6; i++) {
    const s = scopeAt(doc, root, run, path);
    const id = defaultStep(s);
    const step = s.wf.steps.find((x) => x.id === id);
    if (step?.kind !== 'workflow' || (s.states.get(step.id)?.state ?? 'idle') === 'idle') break;
    path = scopeAt(doc, root, run, [...path, { block: step.id }]).path;
  }
  return path;
}

/** How the page names an agent: "implementer · 2" (its item); one an agent started, by its own name. */
export function nameOf(l: Lane, lanes: Lane[] | undefined): string {
  const parent = l.parent ? (lanes ?? []).find((x) => x.id === l.parent) : undefined;
  if (parent && parent.key === l.key) return l.who;
  const n = l.key.match(/\.(\d+)$/)?.[1];
  return n ? `${l.who} · ${n}` : l.who;
}

/* ─────────── where a request is answered ─────────── */

/**
 * The level and step where a request shows (and its agent, when it has one): down through nested
 * workflows and into the copy that holds it, so an Inbox link or "Open" lands on its card.
 */
export function placeOf(doc: WorkflowFile, root: Workflow, run: RunView, id: string): { path: Level[]; step: Slug; lane?: string } | undefined {
  return findPlace(doc, root, run, (r) => r.items.find((i) => i.id === id)?.lane, (r) => r.items.find((i) => i.id === id)?.key, (r) => r.items.some((i) => i.id === id));
}

/** Where an agent (its lane id) works, at any depth, copies too: a review's "Show" opens it there. */
export function placeOfLane(doc: WorkflowFile, root: Workflow, run: RunView, lane: string): { path: Level[]; step: Slug; lane?: string } | undefined {
  return findPlace(doc, root, run, () => lane, () => undefined, (r) => (r.lanes ?? []).some((l) => l.id === lane));
}

/** The first level (depth first, the last pass of copies) whose own run holds something: its step, and the agent there. */
function findPlace(doc: WorkflowFile, root: Workflow, run: RunView, laneOf: (r: RunView) => string | undefined, keyOf: (r: RunView) => string | undefined, holds: (r: RunView) => boolean): { path: Level[]; step: Slug; lane?: string } | undefined {
  const here = (s: Scope) => {
    if (!holds(s.run)) return undefined;
    const l = laneOf(s.run);
    const lane = l ? (s.run.lanes ?? []).find((x) => x.id === l) : undefined;
    const key = lane?.key ?? keyOf(s.run);
    const [wf, st] = key?.split('.') ?? [];
    if (wf !== s.wf.id || !st || !s.wf.steps.some((x) => x.id === st)) return undefined;
    return { path: s.path, step: st, ...(lane ? { lane: lane.id } : {}) };
  };
  const walk = (path: Level[], depth: number): ReturnType<typeof placeOf> => {
    const s = scopeAt(doc, root, run, path);
    const hit = here(s);
    if (hit || depth > 5) return hit;
    for (const b of s.wf.steps) {
      if (b.kind !== 'workflow') continue;
      const set = copySetOf(s.run, `${s.wf.id}.${b.id}`);
      const tries: Level[] = set ? lastPass(set).copies.map((c) => ({ block: b.id, copy: c.id })) : [{ block: b.id }];
      for (const lv of tries) {
        const next = [...s.path, lv];
        // only a level that still holds it is worth going into
        if (!holds(scopeAt(doc, root, run, next).run)) continue;
        const got = walk(next, depth + 1);
        if (got) return got;
      }
    }
    return undefined;
  };
  return walk([], 0);
}
