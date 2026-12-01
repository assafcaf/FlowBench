/**
 * Continue a run on a new workflow version (docs/runs-update.md). Pure: which of the old run's
 * finished work still holds under the new version, and so carries over to the run that continues it.
 *
 * The rule (Argo's memoized resubmit, Camunda's migration plan, Temporal's upgrade on
 * continue-as-new): a step's progress carries over only when the step is in the new version, is
 * unchanged (its definition, its instructions, its agent, its script), and every step it waits on
 * carries over too. Everything downstream of a change runs again; nothing is skipped that the new
 * version adds before the run's position; a gate's answer carries only with the work it approved.
 */
import type { Manifest, ManifestStep, ManifestWorkflow } from '@flowbench/schema';
import type { FbState } from './fb.js';
import type { CarryRow, StepStatus } from './types.js';
import { DRESSED_WORKFLOW, ORDERING_KINDS, runPlan, type RunPlan } from '@flowbench/core';

export type { CarryRow };
export type Fate = CarryRow['fate'];

export interface CarryPlan {
  rows: CarryRow[];
  /** State keys to copy: steps (and their items) with status, gates, checks under them. */
  keys: string[];
  /** Loop counters to copy (`<wf>.<connection>`). */
  loops: string[];
  /** The first step of the root workflow the new run does (its name), when there is one. */
  startsAt?: string;
}

export interface Side {
  manifest: Manifest;
  /** A harness file's text, repo-relative ("." paths as the manifest names them); undefined when missing. */
  file: (path: string) => string | undefined;
}

const WAKING = new Set<string>(ORDERING_KINDS);
const DONE = new Set<StepStatus>(['done', 'skip']);

/** What a step is, for comparing across versions: no name, no stage (both may move without the work changing). */
function definition(s: ManifestStep): string {
  return JSON.stringify([s.kind, s.agent ?? '', s.workflow ?? '', s.script ?? '', s.inputs.map((p) => [p.port, p.artifact ?? '', p.path ?? '']), s.outputs.map((p) => [p.port, p.artifact ?? '', p.path ?? '']), s.reportLine]);
}

/** CRs dropped: a CRLF checkout of the same file is the same file. */
const text = (side: Side, path: string | undefined): string => (path ? (side.file(path) ?? '\0missing').replace(/\r/g, '') : '');

const plans = new WeakMap<Side, RunPlan | null>();
/** The run plan of the workflow a side holds (`.flowbench/workflow.json`), or null when it holds none. */
function planOf(side: Side): RunPlan | null {
  if (plans.has(side)) return plans.get(side)!;
  let plan: RunPlan | null = null;
  try {
    const text = side.file(DRESSED_WORKFLOW);
    const r = text === undefined ? undefined : runPlan(JSON.parse(text) as unknown);
    if (r?.ok) plan = r.plan;
  } catch {
    /* not a workflow this app reads */
  }
  plans.set(side, plan);
  return plan;
}

/**
 * What a step is told, for comparing: the brief the engine sends it (the workflow's own words), from
 * each side's workflow; a repo dressed before the harness carried its workflow has a job file instead.
 */
function instructions(side: Side, wf: string | undefined, s: ManifestStep & { job?: string }): string {
  const p = wf ? planOf(side)?.workflows[wf]?.steps[s.id] : undefined;
  if (p) return p.kind === 'agent' ? JSON.stringify(p.brief) : '';
  return text(side, s.job);
}

const agentFile = (m: Manifest, name: string | undefined): string | undefined => (name ? m.agents.find((a) => a.name === name)?.file : undefined);

/** In words, what differs between the old and the new step; [] when nothing does. */
export function stepChanges(oldSide: Side, a: ManifestStep, newSide: Side, b: ManifestStep, wf?: string): string[] {
  const out: string[] = [];
  const gate = (side: Side) => {
    const g = side.manifest.workflows.find((w) => w.id === wf)?.gates.find((x) => x.step === a.id);
    return g ? JSON.stringify([g.question, g.decisions.map((d) => [d.decision, d.advances])]) : '';
  };
  if (a.kind !== b.kind) return ['its kind'];
  if ((a.agent ?? '') !== (b.agent ?? '')) out.push('its agent');
  else if (text(oldSide, agentFile(oldSide.manifest, a.agent)) !== text(newSide, agentFile(newSide.manifest, b.agent))) out.push("its agent's definition");
  if ((a.script ?? '') !== (b.script ?? '') || text(oldSide, a.script) !== text(newSide, b.script)) out.push('its script');
  if ((a.workflow ?? '') !== (b.workflow ?? '')) out.push('the workflow it runs');
  if (JSON.stringify([a.inputs, a.outputs]) !== JSON.stringify([b.inputs, b.outputs])) out.push('its inputs or outputs');
  if (instructions(oldSide, wf, a) !== instructions(newSide, wf, b)) out.push('its instructions');
  if (a.kind === 'gate' && gate(oldSide) !== gate(newSide)) out.push('its question or answers');
  if (!out.length && definition(a) !== definition(b)) out.push('how it reports');
  return out;
}

const keyOf = (wf: string, id: string) => `${wf}.${id}`;
/** The step key a state key belongs to: "<wf>.<step>" of "<wf>.<step>.<n>" or a check "<wf>.<step>.<name>…". */
export const stepKeyOf = (key: string): string => key.split('.').slice(0, 2).join('.');

/**
 * Which of the old run's state carries over. `force`: step keys the person keeps although they
 * changed (only the step's own change is forgiven: a change before it still counts).
 */
export function planCarry(o: { old: Side; next: Side; root: string; state: FbState; targets?: Record<string, string>; force?: string[] }): CarryPlan {
  const { old, next, state } = o;
  const force = new Set(o.force ?? []);
  const rows: CarryRow[] = [];
  const keepSteps = new Set<string>();
  const tainted = new Map<string, boolean>();
  const oldWf = (id: string) => old.manifest.workflows.find((w) => w.id === id);
  const newWf = (id: string) => next.manifest.workflows.find((w) => w.id === id);
  const statusOf = (k: string): StepStatus | undefined => state.steps[k];
  /** Some progress under this step: its status, an item's, a nested step's. */
  const progressed = (k: string): boolean => Object.keys(state.steps).some((s) => s === k || s.startsWith(`${k}.`)) || Object.keys(state.gates).some((g) => g === k);

  /** workflow id → something inside it changed (a step's own change or a new step, at any depth). */
  const inside = new Map<string, boolean>();
  const visit = (w: ManifestWorkflow, depth: number, outer: string | undefined): boolean => {
    if (inside.has(w.id)) return inside.get(w.id)!;
    inside.set(w.id, false);
    let changed = false;
    const ow = oldWf(w.id);
    const order = [...w.steps].sort((a, b) => a.stage - b.stage);
    const stageOf = new Map(w.steps.map((s) => [s.id, s.stage]));
    for (const s of order) {
      const k = keyOf(w.id, s.id);
      const before = w.connections.filter((c) => c.to.step === s.id && WAKING.has(c.kind) && (stageOf.get(c.from.step) ?? 0) < s.stage).map((c) => keyOf(w.id, c.from.step));
      const prev = ow?.steps.find((x) => x.id === s.id);
      const own = prev ? stepChanges(old, prev, next, s, w.id) : ['new'];
      const ownChanged = own.length > 0 && !(prev && force.has(k));
      const upstream = [outer, ...before].find((b) => b && tainted.get(b));
      // a nested step waits on what its workflow step waits on, not on the workflow step itself
      let innerChanged = false;
      if (s.kind === 'workflow' && s.workflow) {
        const nw = newWf(s.workflow);
        if (nw) innerChanged = visit(nw, depth + 1, upstream ?? (ownChanged ? k : outer));
      }
      if (ownChanged || !prev) changed = true;
      if (innerChanged) changed = true;
      const t = ownChanged || innerChanged || !!upstream;
      tainted.set(k, t);
      const was = statusOf(k);
      const name = s.name;
      let row: CarryRow;
      if (!prev) row = { key: k, name, depth, fate: 'new' };
      else if (!t) {
        row = { key: k, name, depth, fate: was && DONE.has(was) ? 'keep' : 'todo', ...(was ? { was } : {}), ...(own.length ? { forced: true as const } : {}) };
        keepSteps.add(k);
      } else {
        const why = ownChanged ? own.join(', ') : upstream ? `${nameOf(next, upstream)} changed` : 'steps inside it changed';
        const again = !!was && DONE.has(was);
        // a step not done yet says why only when it changed itself (a step after a change is simply still to do)
        row = { key: k, name, depth, fate: again ? 'again' : 'todo', ...(was ? { was } : {}), ...(again || ownChanged ? { why } : {}), ...(ownChanged && prev ? { own: true as const } : {}) };
      }
      if (s.kind === 'trigger') continue;
      // the workflow step's row goes before its nested rows
      const at = rows.findIndex((r) => r.depth > depth && r.key.startsWith(`${s.workflow ?? '\0'}.`));
      if (s.kind === 'workflow' && at >= 0) rows.splice(at, 0, row);
      else rows.push(row);
    }
    // steps the old version had here and the new one has not: listed when the run got that far
    for (const s of ow?.steps ?? []) {
      const k = keyOf(w.id, s.id);
      if (!w.steps.some((x) => x.id === s.id) && progressed(k)) {
        rows.push({ key: k, name: s.name, depth, fate: 'gone', ...(statusOf(k) ? { was: statusOf(k)! } : {}) });
        changed = true;
      }
    }
    inside.set(w.id, changed);
    return changed;
  };
  const root = newWf(o.root);
  if (root) visit(root, 0, undefined);

  const keys = new Set<string>();
  for (const k of Object.keys(state.steps)) {
    const sk = stepKeyOf(k);
    if (!keepSteps.has(sk)) continue;
    // the step itself only when finished; its items (a fan-out in progress) each when finished
    if (DONE.has(state.steps[k]!)) keys.add(k);
  }
  const loops = Object.keys(state.loops).filter((l) => {
    const t = o.targets?.[l];
    return t ? keepSteps.has(stepKeyOf(t)) : false;
  });
  const startsAt = rows.find((r) => r.depth === 0 && (r.fate === 'again' || r.fate === 'new' || r.fate === 'todo') && next.manifest.workflows.find((w) => w.id === o.root)?.steps.some((s) => keyOf(o.root, s.id) === r.key && s.kind !== 'trigger'))?.name;
  return { rows, keys: [...keys].sort(), loops: loops.sort(), ...(startsAt ? { startsAt } : {}) };
}

const nameOf = (side: Side, key: string): string => {
  const [wf, id] = key.split('.');
  return side.manifest.workflows.find((w) => w.id === wf)?.steps.find((s) => s.id === id)?.name ?? key;
};
