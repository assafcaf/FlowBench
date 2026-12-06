/**
 * The run page as a workspace (docs/runs-workspace.md): the run's own graph on top, the steps on
 * the left with who works in each, the selected one in the middle, its status on the right. Pure:
 * Workspace.tsx and RunBand.tsx draw what these work out.
 *
 * - A level is one workflow of the run: the root, or a nested workflow opened in place (and, when
 *   it runs once per item, one copy of it). `scopeAt` gives the run as that level sees it.
 * - The agents of a step form a tree: an agent started by an agent sits under it, at any depth.
 *   Finished siblings fold ("researcher ×20 · 1 failed", "+3 done"); what works or failed stays.
 * - The step list holds what started; the graph draws the whole workflow.
 */
import type { Slug, Step, Workflow, WorkflowFile } from '@flowbench/schema';
import type { CopyRow, CopySet, Lane, NeedsItem, RunView } from './api';
import { copyRun, copySetOf, copyState, lastPass } from './copies';
import { blockStates, inStageOrder, workflowOf, type BlockRun, type BlockState } from './graph';
import { lanesOf } from './activity';
import { shownName } from '@flowbench/core';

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
    // a copy among several is named by its item: "Build · T1" (the copies' lanes in the band pick another)
    crumbs.push({
      name: copy && (all.length > 1 || (set?.passes.length ?? 0) > 1) ? `${shownName(step)} · ${copy.label}` : shownName(step),
      path: [...kept],
    });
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
  return s.run.items.filter((i) => stepOfItem(s, i) === id || (i.lane && lanes.has(i.lane)));
}

/**
 * The step of this level a request waits on, by its ids (ADR-0051 item 4: a link names the step,
 * never a position): its workflow is this level's and it is in no copy below it. A run recorded
 * before items named their step falls back to its key, matched whole against this level's steps.
 */
export function stepOfItem(s: Pick<Scope, 'wf'>, i: Pick<NeedsItem, 'at' | 'key'>): Slug | undefined {
  if (i.at !== undefined) return i.at.workflow === s.wf.id && i.at.copy === undefined && s.wf.steps.some((x) => x.id === i.at?.step) ? i.at.step : undefined;
  const key = i.key;
  if (key === undefined) return undefined;
  return s.wf.steps.find((x) => key === `${s.wf.id}.${x.id}` || key.startsWith(`${s.wf.id}.${x.id}.`))?.id;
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

/* ─────────── the step list: what ran and what runs ─────────── */

/**
 * The list on the left holds the steps that started (done, at work, waiting on you, failed,
 * stopped…), in order; what has not started is on the graph, where the whole workflow is drawn.
 * The selected step stays listed, so a pick on the graph is never lost from the list.
 */
export function listedSteps(s: Scope, keep?: Slug): Step[] {
  return stepsInOrder(s).filter((x) => x.id === keep || (s.states.get(x.id)?.state ?? 'idle') !== 'idle');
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
  // A request on a nested workflow's own block (it ended unsuccessfully) is answered inside it, at
  // the step that halted there: a nested workflow is never itself a selection on the page.
  const inside = (s: Scope, hit: { path: Level[]; step: Slug; lane?: string }): { path: Level[]; step: Slug; lane?: string } => {
    if (s.wf.steps.find((x) => x.id === hit.step)?.kind !== 'workflow') return hit;
    const path = settlePath(doc, root, run, [...hit.path, { block: hit.step }]);
    const st = defaultStep(scopeAt(doc, root, run, path), true);
    return st !== undefined ? { path, step: st, ...(hit.lane !== undefined ? { lane: hit.lane } : {}) } : hit;
  };
  const here = (s: Scope) => {
    const it = s.run.items.find((i) => i.id === id);
    if (!it) return undefined;
    const lane = it.lane ? (s.run.lanes ?? []).find((l) => l.id === it.lane) : undefined;
    const st = stepOfItem(s, lane ?? it);
    if (st === undefined) return undefined;
    return { path: s.path, step: st, ...(lane ? { lane: lane.id } : {}) };
  };
  const walk = (path: Level[], depth: number): ReturnType<typeof placeOf> => {
    const s = scopeAt(doc, root, run, path);
    const hit = here(s);
    if (hit || depth > 5) return hit && inside(s, hit);
    for (const b of s.wf.steps) {
      if (b.kind !== 'workflow') continue;
      const set = copySetOf(s.run, `${s.wf.id}.${b.id}`);
      const tries: Level[] = set ? lastPass(set).copies.map((c) => ({ block: b.id, copy: c.id })) : [{ block: b.id }];
      for (const lv of tries) {
        const next = [...s.path, lv];
        // only a level that still holds the request is worth going into
        if (!scopeAt(doc, root, run, next).run.items.some((i) => i.id === id)) continue;
        const got = walk(next, depth + 1);
        if (got) return got;
      }
    }
    return undefined;
  };
  return walk([], 0);
}

/**
 * The open halt a selection shows, if any (ADR-0051: one resume command). Its card holds the one
 * text field, the note that goes with the way on you pick, so the box under the selection does not
 * offer a second one: messaging outside a resume is the run's conversation.
 */
export function openHalt(items: readonly NeedsItem[]): NeedsItem | undefined {
  return items.find((i) => i.kind === 'halt' && !i.answered && !i.expired);
}
