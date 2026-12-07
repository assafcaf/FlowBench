/**
 * Continue a run on a newer version (docs/runs-update.md, ADR-0016, ADR-0059): which of the old
 * run's finished work still holds under the new version, and so is carried into the run that
 * continues it. Pure: it reads the two versions (each its run plan and its compiled harness) and the
 * old run's instances, and answers rows to show and the instances to carry (`StartRun.continues.carry`).
 *
 * The rule (Argo's memoized resubmit, Camunda's migration plan, Temporal's upgrade on
 * continue-as-new), ADR-0059:
 * - CARRY1 A step's work carries only when the step is in the new version and its compiled step is
 *   unchanged, compared whole (`stepIdentity`, the text a hash of the step would digest: both sides
 *   are here, so they are compared as they are, with no collision): its run-plan step (all but its
 *   name) with the text of its agent's definition, its script and the tool servers it names. Names and stages may change
 *   freely. The words of a row say what differs, as far as they can tell.
 * - CARRY2 Every input it read must be a carried output: every step with a connection into it (any
 *   kind but a loop back, which points back and is not "before") must carry too, so everything
 *   downstream of a step that runs again runs again. A step inside a nested workflow reads what its
 *   workflow block reads.
 * - CARRY3 The person may untick a carry (`rerun`, step keys `<workflow>.<step>`): that step runs
 *   again, and so does everything downstream of it. Nothing makes a step carry that the rule refuses.
 * - CARRY4 Only finished work carries: an instance that is done (a script that failed is not) or
 *   skipped. Items of a step under way carry one by one; a nested block's finished steps carry
 *   when the block itself is not finished.
 * - CARRY5 Rows: `keep` (finished and carries), `again` (finished, runs again: with why), `new` (not
 *   in the old version), `todo` (not finished; why only when it changed itself), `gone` (in the old
 *   version with progress, not in the new). `startsAt`: the first step of the root workflow that
 *   is not kept.
 * - ADR-0059 amendment 1: both sides must come from one compiler (the caller compiles the old
 *   version now, never the old run's own plan), so a change of the compiler alone is no change of a
 *   step. Each step inside a nested workflow carries by itself; a block that runs copies carries per
 *   copy only while its copies (how many, from which list) are unchanged: otherwise every copy runs
 *   again ("how it runs its copies", or its list's producer changed).
 */
import type { InstanceId, RunPlanContract } from '@flowbench/contracts';
import { openerOf, parseInst, scopeChain, type InstState } from '@flowbench/engine';
import type { Manifest, ManifestStep, ManifestWorkflow } from '@flowbench/schema';
import type { CarryRow, StepStatus } from '@flowbench/schema/runs';
import { statusOf } from './fold.js';

export type { CarryRow };

/** A harness file as the compiler emits it: `target` is where it lands in the repository. */
export interface HarnessFile {
  path: string;
  target?: string;
  content: string;
}

/** One version, as continuing compares it: its run plan and its compiled harness. */
export interface CarrySide {
  plan: RunPlanContract;
  harness: readonly HarnessFile[];
}

/** An instance of the old run, as the engine's fold holds it. */
export type CarryInst = Pick<InstState, 'id' | 'status' | 'last'>;

export interface CarryInput {
  old: CarrySide;
  next: CarrySide;
  /** The root workflow of the run (the same id in both versions). */
  root: string;
  /** Every instance of the old run (`fold(events).insts.values()`). */
  insts: Iterable<CarryInst>;
  /** Step keys `<workflow>.<step>` the person chose to run again although they would carry (CARRY3). */
  rerun?: readonly string[];
}

export interface CarryPlan {
  rows: CarryRow[];
  /** The old run's instances that carry, sorted: `StartRun.continues.carry`. Triggers included, so a start that carries no work still names its source. */
  carry: InstanceId[];
  /** How many steps of work carry (triggers not counted). */
  carried: number;
  /** The first step of the root workflow the new run does (its name), when there is one. */
  startsAt?: string;
  /** Why this cannot be compared at all (a harness without a manifest, a root the new version lacks). */
  blocked?: string;
}

const FINISHED: ReadonlySet<StepStatus> = new Set(['done', 'skip']);
/** Engine statuses whose work carries: done (not a failed script) and skipped; cancelled work was not wanted. */
const CARRIES: ReadonlySet<string> = new Set(['done', 'skipped']);
const MANIFEST = '.flowbench/manifest.json';

interface Side {
  plan: RunPlanContract;
  manifest: Manifest;
  file: (path: string) => string | undefined;
}

/** A side's manifest and files; a string says why there is none. */
function sideOf(s: CarrySide, which: string): Side | string {
  const byTarget = new Map<string, string>();
  const byPath = new Map<string, string>();
  for (const f of s.harness) {
    byPath.set(f.path, f.content);
    if (f.target !== undefined) byTarget.set(f.target, f.content);
  }
  const text = byTarget.get(MANIFEST) ?? byPath.get('manifest.json');
  let manifest: unknown;
  try {
    manifest = text === undefined ? undefined : JSON.parse(text);
  } catch {
    manifest = undefined;
  }
  const m = manifest as Partial<Manifest> | undefined;
  if (!Array.isArray(m?.workflows) || !Array.isArray(m.agents)) return `The ${which} harness has no manifest FlowBench reads, so the versions cannot be compared.`;
  return { plan: s.plan, manifest: m as Manifest, file: (p) => byTarget.get(p) };
}

/** What a step is, for comparing across versions: no name, no stage (both may move without the work changing). */
function definition(s: ManifestStep): string {
  return JSON.stringify([s.kind, s.agent ?? '', s.workflow ?? '', s.script ?? '', s.inputs.map((p) => [p.port, p.artifact ?? '', p.path ?? '']), s.outputs.map((p) => [p.port, p.artifact ?? '', p.path ?? '']), s.reportLine]);
}

/** A file's text with CRs dropped (a CRLF copy of the same file is the same file); a missing file differs from every present one. */
const text = (side: Side, path: string | undefined): string => (path === undefined ? '' : (side.file(path) ?? '\0missing').replace(/\r/g, ''));

/** What a step is told: the brief the engine sends it. */
function brief(side: Side, wf: string, id: string): string {
  const p = side.plan.workflows[wf]?.steps[id];
  return p?.kind === 'agent' ? JSON.stringify(p.brief) : '';
}

const agentFile = (m: Manifest, name: string | undefined): string | undefined => (name === undefined ? undefined : m.agents.find((a) => a.name === name)?.file);

function gateOf(side: Side, wf: string, id: string): string {
  const g = side.manifest.workflows.find((w) => w.id === wf)?.gates.find((x) => x.step === id);
  return g ? JSON.stringify([g.question, g.decisions.map((d) => [d.decision, d.advances])]) : '';
}

/** A workflow block's copies as its run plan holds them (how many, from which list, how many at once), '' when it runs in place. */
function copiesOf(side: Side, wf: string, id: string): string {
  const p = side.plan.workflows[wf]?.steps[id];
  return p?.kind === 'workflow' && p.copies !== undefined ? JSON.stringify(canonical(p.copies)) : '';
}

/** In words, what differs between the old and the new step; [] when nothing does (CARRY1). */
function stepChanges(oldSide: Side, a: ManifestStep, newSide: Side, b: ManifestStep, wf: string): string[] {
  if (a.kind !== b.kind) return ['its kind'];
  const out: string[] = [];
  if ((a.agent ?? '') !== (b.agent ?? '')) out.push('its agent');
  else if (text(oldSide, agentFile(oldSide.manifest, a.agent)) !== text(newSide, agentFile(newSide.manifest, b.agent))) out.push("its agent's definition");
  if ((a.script ?? '') !== (b.script ?? '') || text(oldSide, a.script) !== text(newSide, b.script)) out.push('its script');
  if ((a.workflow ?? '') !== (b.workflow ?? '')) out.push('the workflow it runs');
  else if (a.kind === 'workflow' && copiesOf(oldSide, wf, a.id) !== copiesOf(newSide, wf, b.id)) out.push('how it runs its copies');
  if (JSON.stringify([a.inputs, a.outputs]) !== JSON.stringify([b.inputs, b.outputs])) out.push('its inputs or outputs');
  if (brief(oldSide, wf, a.id) !== brief(newSide, wf, b.id)) out.push('its instructions');
  if (a.kind === 'gate' && gateOf(oldSide, wf, a.id) !== gateOf(newSide, wf, b.id)) out.push('its question or answers');
  if (!out.length && definition(a) !== definition(b)) out.push('how it reports');
  return out;
}

/** Keys in a stable order, so one value always reads as one text. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)]));
  return v;
}

/**
 * What a step is, compiled (CARRY1, ADR-0059): its step in the run plan, all but its name, with the
 * text of the files it runs (its agent's definition, its script) and the tool servers it names, as one
 * canonical text. Two versions' steps are the same work exactly when these are equal. Undefined when
 * the plan has no such step.
 */
function stepIdentity(side: Side, wf: string, id: string, step: ManifestStep): string | undefined {
  const p = side.plan.workflows[wf]?.steps[id];
  if (p === undefined) return undefined;
  const { name: _name, ...compiled } = p;
  const servers = p.kind === 'agent' ? (p.servers ?? []).map((n) => [n, side.plan.servers?.[n] ?? null]) : [];
  const files = [agentFile(side.manifest, step.agent), step.script].map((f) => (f === undefined ? null : text(side, f)));
  // the harness's own record of the step too (its ports, report line, a gate's question): all of it, but its name and stage
  return JSON.stringify(canonical([compiled, definition(step), gateOf(side, wf, id), files, servers]));
}

const keyOf = (wf: string, id: string): string => `${wf}.${id}`;

/**
 * Where an instance of the old run sits in a version: its step key, and the block instances whose
 * scopes it is inside (outermost first). Undefined when the scope path names no workflow block of
 * that version.
 */
function locate(plan: RunPlanContract, root: string, id: InstanceId): { key: string; openers: string[]; item: boolean } | undefined {
  const p = parseInst(id);
  const [head, ...path] = p.scope.split('/');
  if (head !== root) return undefined;
  let wf = root;
  const openers: string[] = [];
  for (const seg of path) {
    const step = seg.replace(/#\d+$/, '');
    const s = plan.workflows[wf]?.steps[step];
    if (s?.kind !== 'workflow') return undefined;
    openers.push(keyOf(wf, step));
    wf = s.workflow;
  }
  if (plan.workflows[wf]?.steps[p.step] === undefined) return undefined;
  return { key: keyOf(wf, p.step), openers, item: p.n !== undefined };
}

/** Which of the old run's work carries over to a run of the new version. */
export function planContinue(o: CarryInput): CarryPlan {
  const old = sideOf(o.old, 'old');
  const next = sideOf(o.next, 'new');
  const none = (blocked: string): CarryPlan => ({ rows: [], carry: [], carried: 0, blocked });
  if (typeof old === 'string') return none(old);
  if (typeof next === 'string') return none(next);
  const rootWf = next.manifest.workflows.find((w) => w.id === o.root);
  if (rootWf === undefined || o.old.plan.workflows[o.root] === undefined) return none(`The new version has no workflow ${o.root}, so the run cannot continue on it.`);

  const rerun = new Set(o.rerun ?? []);
  const insts = [...o.insts].map((st) => ({ st, at: locate(o.old.plan, o.root, st.id), status: statusOf(st as InstState, st.last?.kind === 'script' && !st.last.passed) }));
  /** The step's own status (not an item's), from its shallowest instance. */
  const was = new Map<string, StepStatus>();
  const progressed = new Set<string>();
  for (const i of [...insts].sort((a, b) => (a.at?.openers.length ?? 0) - (b.at?.openers.length ?? 0) || a.st.id.localeCompare(b.st.id))) {
    if (i.at === undefined || i.status === undefined) continue;
    progressed.add(i.at.key);
    if (!i.at.item && !was.has(i.at.key)) was.set(i.at.key, i.status);
  }

  const rows: CarryRow[] = [];
  const keep = new Set<string>();
  const tainted = new Map<string, boolean>();
  /** Block keys changed from outside (their own change or a change before them): what is inside them runs again too. */
  const outside = new Set<string>();
  const inside = new Map<string, boolean>();
  const oldWf = (id: string): ManifestWorkflow | undefined => old.manifest.workflows.find((w) => w.id === id);
  const newWf = (id: string): ManifestWorkflow | undefined => next.manifest.workflows.find((w) => w.id === id);

  /** Visits a workflow of the new version; answers whether anything inside it changed. */
  const visit = (w: ManifestWorkflow, depth: number, outer: string | undefined): boolean => {
    const seen = inside.get(w.id);
    if (seen !== undefined) return seen;
    inside.set(w.id, false);
    let changed = false;
    const ow = oldWf(w.id);
    const stageOf = new Map(w.steps.map((s) => [s.id, s.stage]));
    for (const s of [...w.steps].sort((a, b) => a.stage - b.stage)) {
      const k = keyOf(w.id, s.id);
      // CARRY2: every step with a connection into this one, of any kind, but a loop back
      const before = w.connections.filter((c) => c.to.step === s.id && (stageOf.get(c.from.step) ?? 0) < s.stage).map((c) => keyOf(w.id, c.from.step));
      const prev = ow?.steps.find((x) => x.id === s.id);
      // CARRY1: by what the step is, compiled; the words say what differs, as far as they can tell
      const was0 = prev === undefined ? undefined : stepIdentity(old, w.id, prev.id, prev);
      const same = was0 !== undefined && was0 === stepIdentity(next, w.id, s.id, s);
      const words = prev ? stepChanges(old, prev, next, s, w.id) : ['new'];
      const changes = same ? [] : words.length > 0 ? words : ['its compiled step'];
      // CARRY3: the person unticked its carry: it runs again, and so does what follows it
      const chosen = prev !== undefined && changes.length === 0 && rerun.has(k);
      const own = chosen ? ['you chose to run it again'] : changes;
      const ownChanged = own.length > 0;
      const upstream = [outer, ...before].find((b) => b !== undefined && tainted.get(b) === true);
      if (s.kind === 'workflow' && (ownChanged || upstream !== undefined)) {
        outside.add(k);
        // what is inside a block that changed itself waits on that change
        tainted.set(k, true);
      }
      // CARRY2: a nested step waits on what its workflow block waits on, not on the block itself
      let innerChanged = false;
      if (s.kind === 'workflow' && s.workflow !== undefined) {
        const nw = newWf(s.workflow);
        if (nw) innerChanged = visit(nw, depth + 1, upstream ?? (ownChanged ? k : outer));
      }
      if (ownChanged || innerChanged) changed = true;
      const t = ownChanged || innerChanged || upstream !== undefined;
      tainted.set(k, t);
      const w0 = was.get(k);
      const base = { key: k, name: s.name, depth, ...(w0 !== undefined ? { was: w0 } : {}) };
      let row: CarryRow;
      if (!prev) row = { ...base, fate: 'new' };
      else if (!t) {
        row = { ...base, fate: w0 !== undefined && FINISHED.has(w0) ? 'keep' : 'todo' };
        keep.add(k);
      } else {
        const why = ownChanged ? own.join(', ') : upstream !== undefined ? `${nameOf(next, upstream)} changed` : 'steps inside it changed';
        const again = w0 !== undefined && FINISHED.has(w0);
        // a step not finished yet says why only when it changed itself (one after a change is simply still to do)
        row = { ...base, fate: again ? 'again' : 'todo', ...(again || ownChanged ? { why } : {}), ...(ownChanged ? { own: true as const } : {}), ...(chosen ? { rerun: true as const } : {}) };
      }
      if (s.kind === 'trigger') continue;
      // a workflow block's row goes before its nested rows
      const at = s.kind === 'workflow' ? rows.findIndex((r) => r.depth > depth && r.key.startsWith(`${s.workflow ?? ''}.`)) : -1;
      if (at >= 0) rows.splice(at, 0, row);
      else rows.push(row);
    }
    // steps the old version had here and the new one has not: listed when the run got that far
    for (const s of ow?.steps ?? []) {
      const k = keyOf(w.id, s.id);
      if (w.steps.some((x) => x.id === s.id) || !progressed.has(k)) continue;
      const w0 = was.get(k);
      rows.push({ key: k, name: s.name, depth, fate: 'gone', ...(w0 !== undefined ? { was: w0 } : {}) });
      changed = true;
    }
    inside.set(w.id, changed);
    return changed;
  };
  visit(rootWf, 0, undefined);

  const triggers = new Set(next.manifest.workflows.flatMap((w) => w.steps.filter((s) => s.kind === 'trigger').map((s) => keyOf(w.id, s.id))));
  /** Carried instance → its step key. */
  const carry = new Map<InstanceId, string>();
  for (const i of insts) {
    // CARRY4: finished work of a kept step, inside no block that changed from outside, at a step the new plan has
    if (i.at === undefined || !CARRIES.has(i.st.status) || i.status === 'failed' || !keep.has(i.at.key)) continue;
    if (i.at.openers.some((b) => outside.has(b)) || locate(o.next.plan, o.root, i.st.id) === undefined) continue;
    carry.set(i.st.id, i.at.key);
  }
  // a block that carries is never opened, so what is inside it needs no carrying of its own
  const underCarried = (id: InstanceId): boolean =>
    scopeChain(parseInst(id).scope).some((sc) => {
      const op = openerOf(sc);
      return op !== undefined && carry.has(op);
    });
  const kept = [...carry].filter(([id]) => !underCarried(id));
  const carried = kept.filter(([, key]) => !triggers.has(key)).length;
  const startsAt = rows.find((r) => r.depth === 0 && r.fate !== 'keep' && r.fate !== 'gone')?.name;
  return { rows, carry: kept.map(([id]) => id).sort(), carried, ...(startsAt !== undefined ? { startsAt } : {}) };
}

const nameOf = (side: Side, key: string): string => {
  const [wf, id] = key.split('.');
  return side.manifest.workflows.find((w) => w.id === wf)?.steps.find((s) => s.id === id)?.name ?? key;
};

/**
 * Why a run cannot continue now, from what it is (`working`: a turn or script of it is in flight);
 * undefined when it can (the rest is `planContinue`'s). ADR-0059: any run that is not running
 * continues, whether it stopped, is done, failed, was cancelled or abandoned.
 */
export function whyNotContinue(run: { working: boolean; continuedAs?: string | undefined; version?: number | undefined; branch?: string | undefined }, to: number): string | undefined {
  if (run.working) return 'The run is working. Stop it first: the new run picks up from where it stopped.';
  if (run.continuedAs !== undefined) return 'This run was already continued on a newer version.';
  if (run.version === to) return 'The run already works with this version.';
  if (run.branch === undefined) return 'The run has no branch, so its work cannot come along. Restart it from scratch instead.';
  return undefined;
}
