/**
 * The scheduler: what happens next, from the state alone (docs/engine-spec.md §Scheduler).
 *
 * `decide(state)` returns the events of the next single action (an instance made ready, a place
 * taken, an effect asked for, a person asked, a route taken), or nothing when the run has nothing
 * to do until a worker answers, a person answers, or someone presses a button. The runtime appends
 * what it returns, folds it, and asks again. It is pure: there is no other place where the engine
 * makes a choice, so what a run did can always be explained from its log.
 *
 * The engine runs the workflow as defined: it never retries, redoes or reorders what the workflow
 * did not ask for. When an agent falls short it follows the run plan's policy (defaults below).
 */
import { PLAN_LIMITS, type EffectInput, type EngineEventBody, type InstanceId, type PlanAgent, type PlanEnd, type PlanGate, type PlanItems, type PlanLoop, type PlanRoute, type PlanScript, type PlanStep, type PlanWf, type PlanWorkflow, type RunFilesTracked, type OffBranch, type Head, type WorktreeStand, type ScopeId } from '@flowbench/contracts';
import { must, offBranchWhy } from './fault.js';
import { childScope, instId, label, parseInst } from './ids.js';
import { TERMINAL, idleScope, toolCalls, type InstState, type RunState, type ScopeState } from './state.js';
import { STOP_WORDS, endedWithout, expand, lastLines, times, tokenWords } from './text.js';

/**
 * Every tool server a turn of `p` is given (ADR-0047): each bound need's servers, named in the
 * session as the need (then `<need>-2`…), and its agent's own plugins', named as themselves; each
 * with the plan's pinned definition when the plan has one (an older plan: the engine's own).
 */
export function turnServers(s: Pick<RunState, 'plan'>, p: Pick<PlanAgent, 'servers'>, bound: ReadonlyArray<{ capability: string; servers: readonly string[] }>): Array<{ as: string; server: string; def?: NonNullable<RunState['plan']['servers']>[string] }> {
  const defs = s.plan.servers ?? {};
  const one = (as: string, server: string) => {
    const def = defs[server];
    return { as, server, ...(def !== undefined ? { def } : {}) };
  };
  const out = bound.flatMap((b) => b.servers.map((server, i) => one(i ? `${b.capability}-${String(i + 1)}` : b.capability, server)));
  for (const server of p.servers ?? []) if (!out.some((x) => x.as === server)) out.push(one(server, server));
  return out;
}

/** Defaults of the run plan's policy: how often a failed output check goes back to the agent (its output as is) before the step halts. */
export const CHECK_TRIES = 2;

const policy = (s: RunState) => ({ checkTries: s.plan.policy?.checkTries ?? CHECK_TRIES });

type Ev = EngineEventBody;
/** Ids an action names before it is appended: filled with the log position (deterministic on replay). */
const NEW = '\u0000new';

export function decide(s: RunState): Ev[] {
  // ADR-0051 amendment 2: a run halted on its own end reading waits for the person, as a halted step does
  if (!s.runId || s.stopped || s.ended || s.faulted !== undefined || s.runHalt !== undefined) return [];
  // RunStarted opens the root scope: a started run without one is a fault
  const root = must(s.scopes.get(s.workflow), s.runId, `the root scope ${s.workflow}`);
  if (root.ended !== undefined) return name(s, endRun(s, root));
  return name(s, scope(s, root) ?? []);
}

/**
 * Give new effects and questions their ids: `fx<seq>`, `ask<seq>`, by where they land in the log.
 * ADR-0059 amendment 1: a step's end and the run's end record where the run's checkout stood, as the
 * step's own last effect read it and as the end's reading found it (a step no effect of which read
 * the checkout, a gate, records nothing: the checkout did not move under it).
 */
function name(s: RunState, evs: Ev[]): Ev[] {
  return evs.map((e, i) => {
    const seq = s.seq + i + 1;
    if (e.type === 'EffectRequested' && e.id === NEW) return { ...e, id: `fx${seq}` };
    if (e.type === 'AskedPerson' && e.item === NEW) return { ...e, item: `ask${seq}` };
    if (e.type === 'InstanceDone' && e.head === undefined) {
      const head = s.insts.get(e.inst)?.head;
      if (head !== undefined) return { ...e, head };
    }
    if (e.type === 'RunEnded' && e.head === undefined) {
      const head = s.work?.head;
      if (head !== undefined) return { ...e, head };
    }
    return e;
  });
}

/* ─────────── the run's end ─────────── */

function endRun(s: RunState, root: ScopeState): Ev[] {
  const wf = must(s.plan.workflows[root.workflow], s.runId, `the workflow ${root.workflow}`);
  const end = Object.values(wf.steps).find((x): x is PlanEnd => x.kind === 'end' && s.insts.get(instId(root.id, x.id))?.status === 'done');
  // what the repository really holds now, never a guess
  const work = [...s.effects.values()].reverse().find((e) => e.input.kind === 'work');
  if (!work) return [{ type: 'EffectRequested', id: NEW, input: { kind: 'work' } }];
  // ADR-0051 amendment 2 (FLOW-130): a reading that failed halts the run, once for that effect; the
  // person's Retry asks for it again. A run never ends "finished" with no sign that its end failed.
  if (work.error !== undefined) return work.retried === true ? [{ type: 'EffectRequested', id: NEW, input: { kind: 'work' } }] : [{ type: 'RunHalted', effect: work.id, kind: 'worker', why: endReadWhy(work.error), ...(work.offBranch !== undefined ? { offBranch: work.offBranch } : {}) }];
  if (!work.result) return work.abandoned ? [{ type: 'EffectRequested', id: NEW, input: { kind: 'work' } }] : [];
  const w = work.result.kind === 'work' ? work.result : undefined;
  const left = w?.dirty ? `${w.dirty} changed file${w.dirty === 1 ? ' is' : 's are'} left uncommitted in the run's checkout` : '';
  const br = !w?.branch
    ? left
      ? ` ${left}.`
      : ''
    : w.commits
      ? ` Its work is on the branch ${w.branch} (${w.commits} commit${w.commits === 1 ? '' : 's'})${left ? `; ${left}` : ''}.`
      : w.commits === 0
        ? ` Nothing was committed on the branch ${w.branch}${left ? `; ${left}` : ''}.`
        : ` Its branch is ${w.branch}${left ? `; ${left}` : ''}.`;
  const result = root.ended ?? 'done';
  const notice = end
    ? `${end.name}: the run is finished (${end.result}).${br}${end.deliver ? ` The workflow asks: "${end.deliver}" Publishing it is yours, with whatever tool your repository uses.` : ''}`
    : `The run is finished.${br}`;
  return [{ type: 'RunEnded', result, notice }];
}

/** Why the run halts when its end's reading of the checkout failed: the worker's own words, and what the person can do. */
function endReadWhy(error: string): string {
  const said = error.trim();
  return `Every step is through, but the engine could not read what the run left in its checkout, so the run has not ended: ${said}${/[.!?]$/.test(said) ? '' : '.'} Retry reads it again; Abandon ends the run.`;
}

/* ─────────── scopes and stages ─────────── */

/** The next action inside one running workflow, or undefined. */
function scope(s: RunState, sc: ScopeState): Ev[] | undefined {
  // the plan is proven: every nested block names a workflow of the plan
  const wf = must(s.plan.workflows[sc.workflow], s.runId, `the workflow ${sc.workflow}`);
  // a step an exhausted loop sent the run to runs first, wherever its stage is
  for (const id of s.forced) {
    const p = parseInst(id);
    if (p.scope !== sc.id) continue;
    const st = must(wf.steps[p.step], s.runId, `the step ${p.step} a loop jumped to`);
    if (!TERMINAL.has(s.insts.get(id)?.status ?? 'pending')) return step(s, sc, wf, st) ?? [];
  }
  // the run's start inputs are written where its triggers say, before any step (ADR-0036)
  if (sc.id === s.workflow) {
    const evs = startInputs(s, sc, wf);
    if (evs !== 'done') return evs;
  }
  for (const stage of wf.stages.slice(1)) {
    // the plan is proven: every id in a stage is a step of its workflow
    const steps = stage.map((id) => must(wf.steps[id], s.runId, `step ${id} of ${wf.id}`)).filter((p) => p.kind !== 'trigger');
    const open = steps.filter((p) => !TERMINAL.has(s.insts.get(instId(sc.id, p.id))?.status ?? 'pending'));
    if (!open.length) continue;
    // the stage's steps work side by side; the next stage waits for every one of them
    for (const p of open) {
      const evs = step(s, sc, wf, p);
      if (evs?.length) return evs;
    }
    return undefined;
  }
  // every stage is through, and no End was reached: the workflow is done
  return [{ type: 'ScopeEnded', scope: sc.id, result: 'done' }];
}

/**
 * The root workflow's start inputs (ADR-0036): each trigger that names where its outputs go, and
 * was given an input for one of them, writes those files as its own instance, before any step. An
 * input the plan names no file for is kept in the log only; a trigger given none does nothing.
 * Answers 'done' when every such trigger is done; else its next action, or undefined to wait.
 */
function startInputs(s: RunState, sc: ScopeState, wf: PlanWf): Ev[] | undefined | 'done' {
  for (const p of Object.values(wf.steps)) {
    if (p.kind !== 'trigger') continue;
    const write = (p.inputs ?? []).flatMap((i) => {
      const text = s.inputs[i.port];
      return text === undefined ? [] : [{ to: filled(s, sc, i.path), text }];
    });
    if (!write.length) continue;
    const id = instId(sc.id, p.id);
    const st = s.insts.get(id);
    if (!st) return [ready(s, id)];
    if (TERMINAL.has(st.status)) continue;
    // halted (the files could not be written): only the person moves it, with Retry
    if (st.status === 'halted' || st.effect) return undefined;
    const fell = broke(st, 'Its inputs could not be written.');
    if (fell) return fell;
    if (st.phase === 'files:done') return [{ type: 'InstanceDone', inst: id }];
    return [effect(id, { kind: 'files', inst: id, copy: [], write })];
  }
  return 'done';
}

/**
 * A step whose effect the worker could not do (`worker`: the platform's failure, an agent not
 * signed in), or that was working when the engine went down (`crash`, decision D6), halts and the
 * person decides (ADR-0051). Undefined when neither happened.
 */
function broke(st: InstState, otherwise = 'It could not be done.'): Ev[] | undefined {
  if (st.phase === 'crashed') return [{ type: 'Halted', inst: st.id, kind: 'crash', why: st.error ?? otherwise }];
  if (st.phase === 'failed') return [{ type: 'Halted', inst: st.id, kind: 'worker', ...(st.tracked !== undefined ? { why: trackedWhy(st.tracked), tracked: st.tracked } : st.offBranch !== undefined ? { why: st.error ?? offBranchWhy(st.offBranch), offBranch: st.offBranch } : { why: st.error ?? otherwise }) }];
  return undefined;
}

/**
 * ADR-0049 amendment 3: the one rule for a checkout that must be on `expected`: as its worker named
 * it, else as its `head` says. A HEAD on no branch (detached) is off too. No `head` or no branch to
 * be on says nothing, and nothing halts (a log written before the reading).
 */
function offOf(expected: string | undefined, r: { head?: Head | undefined; offBranch?: OffBranch | undefined }): OffBranch | undefined {
  if (r.offBranch !== undefined) return r.offBranch;
  if (r.head === undefined || expected === undefined || r.head.branch === expected) return undefined;
  return { expected, ...(r.head.branch !== undefined ? { on: r.head.branch } : {}) };
}

/** ADR-0049 amendment 3, the invariant: the run checkout is on the run branch. Where a turn, a script or a check left it when it is not. */
const leftOff = (s: RunState, r: { head?: Head | undefined; offBranch?: OffBranch | undefined }): OffBranch | undefined => offOf(s.place?.branch, r);

/**
 * FLOW-133, the same invariant for a step's own worktree: on its own branch (`st.branch`, as the
 * worktree effect answered it) after its turn or check. A result with no `worktree` (a step in the
 * run checkout, or an older log) says nothing.
 */
const leftOffIn = (st: InstState, r: { worktree?: WorktreeStand | undefined }): OffBranch | undefined => (r.worktree !== undefined ? offOf(st.branch, r.worktree) : undefined);

/**
 * The step whose turn, script or check left a checkout off its branch halts, naming both (ADR-0049
 * amendment 3). The run checkout is read first: one halt a turn, and the run checkout's wins.
 */
const offHalt = (st: InstState, off: OffBranch, who: string, folder: 'checkout' | 'worktree' = 'checkout'): Ev[] => [{ type: 'Halted', inst: st.id, kind: 'worker', why: offBranchWhy(off, who, folder), offBranch: off }];

/** Where a turn or a check left the run checkout, else the step's own worktree, off its branch: its step's halt, or undefined. */
function strayed(s: RunState, st: InstState, r: { head?: Head | undefined; offBranch?: OffBranch | undefined; worktree?: WorktreeStand | undefined }, who: string): Ev[] | undefined {
  const run = leftOff(s, r);
  if (run !== undefined) return offHalt(st, run, who);
  const own = leftOffIn(st, r);
  return own !== undefined ? offHalt(st, own, who, 'worktree') : undefined;
}

/**
 * ADR-0049 amendment 2: the words of a halt on FlowBench's run files committed to a branch of the
 * run: who did it (when a step's turn did), the commit, and the files as git names them.
 */
export function trackedWhy(t: RunFilesTracked, who?: string): string {
  const files = `${t.paths.slice(0, 3).join(', ')}${t.paths.length > 3 || t.more !== undefined ? ', …' : ''}`;
  const at = `(commit ${t.commit.slice(0, 7)}: ${files})`;
  return who !== undefined ? `${who} committed FlowBench's run files to the run's branch ${at}.` : `FlowBench's run files are committed to ${t.branch} ${at}, so the run cannot go on there.`;
}

function ready(s: RunState, id: InstanceId, line?: string): Ev {
  // a step done in the run this one continues is carried, once (a loop that resets it runs it for real)
  const c = s.continues;
  if (c?.carry.has(id) && !s.carried.has(id)) return { type: 'InstanceCarried', inst: id, run: c.run, commit: c.commit };
  return { type: 'InstanceReady', inst: id, attempt: (s.attempts.get(id) ?? 0) + 1, ...(line !== undefined ? { line } : {}) };
}

function effect(inst: InstanceId, input: EffectInput): Ev {
  return { type: 'EffectRequested', id: NEW, inst, input };
}

/** The next action of one step in a scope. */
function step(s: RunState, sc: ScopeState, wf: PlanWf, p: PlanStep): Ev[] | undefined {
  const id = instId(sc.id, p.id);
  const st = s.insts.get(id);
  if (!st) return p.kind === 'trigger' ? [{ type: 'InstanceDone', inst: id }] : [ready(s, id)];
  // done, halted or waiting on the person: only the person moves it
  if (TERMINAL.has(st.status) || st.status === 'halted' || st.status === 'waiting-person') return undefined;
  const fell = broke(st);
  if (fell) return fell;
  switch (p.kind) {
    case 'trigger':
      return [{ type: 'InstanceDone', inst: id }];
    case 'agent':
      return p.items ? itemStep(s, sc, p, p.items, st) : agent(s, sc, p, st);
    case 'script':
    case 'check':
      return script(s, sc, wf, p, st);
    case 'gate':
      return gate(s, sc, wf, p, st);
    case 'workflow':
      return p.copies ? copies(s, sc, p, p.copies, st) : nested(s, sc, p, st);
    case 'end':
      return [{ type: 'InstanceDone', inst: id }, { type: 'ScopeEnded', scope: sc.id, result: p.result }];
  }
}

/* ─────────── routes and loops ─────────── */

/** A plan key (`<wf>.<step>`) as the instance of that step in this scope; a bare workflow id names nothing here. */
function keyInst(sc: ScopeState, key: string): InstanceId | undefined {
  const [, step] = key.split('.');
  return step && /^[A-Za-z0-9_-]+$/.test(step) ? instId(sc.id, step) : undefined;
}

function route(s: RunState, sc: ScopeState, wf: PlanWf, r: PlanRoute, inst: InstanceId, feedback: string | undefined, why: string): Ev[] {
  if ('halt' in r) return [{ type: 'Halted', inst, kind: 'step', why }];
  if ('go' in r) {
    const skips: Ev[] = [];
    for (const k of r.go.skip) {
      const x = keyInst(sc, k);
      if (x && !s.insts.has(x)) skips.push({ type: 'StepSkipped', inst: x });
    }
    return [...skips, { type: 'InstanceDone', inst }];
  }
  return loop(s, sc, wf, r.loop, inst, feedback);
}

/** Back to the loop's target, or (out of tries) a halt or the step the workflow names. */
function loop(s: RunState, sc: ScopeState, wf: PlanWf, l: PlanLoop, from: InstanceId, feedback: string | undefined): Ev[] {
  const key = `${sc.id}|${l.key}`;
  const count = (s.loops.get(key) ?? 0) + 1;
  const broke = overBudget(s, key, l);
  if (count <= l.max && broke === undefined) return [wentBack(sc, l, key, count, from, feedback)];
  if (l.exhausted === 'halt') {
    // ADR-0069: the words say which bound ended it
    if (broke !== undefined) return [{ type: 'Halted', inst: from, kind: 'loop', budget: { spent: broke, limit: must(l.maxTokens, s.runId, `the budget of ${key}`) }, why: `Spent ${tokenWords(broke)} tokens against its budget of ${tokenWords(must(l.maxTokens, s.runId, `the budget of ${key}`))}; no budget left`, loop: key }];
    return [{ type: 'Halted', inst: from, kind: 'loop', why: `Sent back ${times(l.max)}; no tries left`, loop: key }];
  }
  const to = instId(sc.id, l.exhausted);
  const at = (id: string) => wf.stages.findIndex((x) => x.includes(id));
  const upTo = Math.max(at(l.exhausted), at(parseInst(from).step));
  const skipped: InstanceId[] = [];
  for (const stage of wf.stages.slice(1, upTo + 1))
    for (const id of stage) {
      const x = instId(sc.id, id);
      if (x !== to && !TERMINAL.has(s.insts.get(x)?.status ?? 'pending')) skipped.push(x);
    }
  if (!skipped.includes(from) && from !== to) skipped.push(from);
  return [{ type: 'Jumped', from, to, skipped }];
}

/** Whether `r` is a loop that still has a try: its answer goes back, carrying its words as feedback. */
function sendsBack(s: RunState, sc: ScopeState, r: PlanRoute | undefined): boolean {
  if (r === undefined || !('loop' in r)) return false;
  const key = `${sc.id}|${r.loop.key}`;
  return (s.loops.get(key) ?? 0) < r.loop.max && overBudget(s, key, r.loop) === undefined;
}

/** ADR-0069: what a loop with a budget has spent, when that is all of it; undefined while it has some left. */
function overBudget(s: RunState, key: string, l: PlanLoop): number | undefined {
  const spent = s.loopSpent.get(key) ?? 0;
  return l.maxTokens !== undefined && spent >= l.maxTokens ? spent : undefined;
}

export function wentBack(sc: ScopeState, l: PlanLoop, key: string, count: number, from: InstanceId, feedback: string | undefined): Ev {
  const resets = new Set<InstanceId>();
  for (const k of l.resets) {
    const x = keyInst(sc, k);
    if (x) resets.add(x);
  }
  // the step that sent it back runs again too
  resets.add(from);
  resets.add(instId(sc.id, l.to));
  return { type: 'LoopWentBack', loop: key, count, max: l.max, from, to: instId(sc.id, l.to), resets: [...resets], ...(feedback ? { feedback } : {}) };
}

/* ─────────── places (at most n at once) ─────────── */

/** An item or a copy takes a place in its group before it works; undefined: it holds one. */
function place(s: RunState, st: InstState, group: InstanceId, max: number): Ev[] | undefined | null {
  if (st.holds) return undefined;
  if (st.status !== 'ready' && st.status !== 'waiting-slot') return null;
  if ((s.slots.get(group)?.size ?? 0) < max) return [{ type: 'SlotTaken', inst: st.id, group }];
  if (st.status === 'ready') return [{ type: 'WaitingForSlot', inst: st.id, group, max }];
  return null;
}

/* ─────────── text the step gets ─────────── */

/** A field of the plan filled where it is used: the run, the scope's copy, and what the instance adds (its item, line, try). */
function filled(s: RunState, sc: ScopeState, t: string, more: { item?: number; line?: string; attempt?: number } = {}): string {
  return expand(t, { run: s.runId, ...(sc.copy ? { copy: sc.copy.id } : {}), ...more, params: s.params });
}

/* ─────────── agent steps ─────────── */

/**
 * The brief as the workflow wrote it, its placeholders filled: the item and the copy reach the
 * agent only where the brief names them (`{item}`, `{line}`, or the copy's own files). The engine
 * adds no words of its own (finding F1).
 */
/** The `again` the step a loop goes back to has for it (engine/1.11), if any. */
function againOf(wf: PlanWf, l: PlanLoop): string | undefined {
  const to = wf.steps[l.to];
  return to?.kind === 'agent' ? to.brief.again?.[l.key] : undefined;
}

/**
 * A brief's `again`, filled (engine/1.11): `{back}` is the try that sent the step back, `{wrote:<i>}`
 * the try that last wrote output i. A line naming an output no try of the run wrote is left out,
 * so nothing is said that is not so; the rest is filled as the brief is.
 */
function againText(s: RunState, sc: ScopeState, t: string, outputs: readonly string[], back: number, st: InstState, n?: number, line?: string): string {
  const by = (i: string): number | undefined => {
    const path = outputs[Number(i)];
    return path !== undefined ? s.wrote.get(path) : undefined;
  };
  const lines = t
    .split('\n')
    .filter((l) => [...l.matchAll(/\{wrote:([0-9]+)\}/g)].every((m) => by(m[1] ?? '') !== undefined))
    .map((l) => l.replace(/\{back\}/g, String(back)).replace(/\{wrote:([0-9]+)\}/g, (_whole, i: string) => String(by(i) ?? '')));
  const ln = line ?? sc.copy?.line;
  return expand(lines.join('\n'), { run: s.runId, ...(sc.copy ? { copy: sc.copy.id } : {}), ...(n !== undefined ? { item: n } : {}), ...(ln !== undefined ? { line: ln } : {}), attempt: st.attempt, params: s.params, keep: new Set(Object.keys(s.secrets)) });
}

function brief(s: RunState, sc: ScopeState, p: PlanAgent, st: InstState, n?: number, line?: string): string | { missing: string } {
  for (const x of p.brief.params) if (!x.optional && !s.params[x.name] && s.secrets[x.name] === undefined) return { missing: `${x.name} is not set for this repository.` };
  const ln = line ?? sc.copy?.line;
  // a secret stays `{param:<name>}`: the worker fills it from the secret store, so its value never enters the log
  return expand(p.brief.text, { run: s.runId, ...(sc.copy ? { copy: sc.copy.id } : {}), ...(n !== undefined ? { item: n } : {}), ...(ln !== undefined ? { line: ln } : {}), attempt: st.attempt, params: s.params, keep: new Set(Object.keys(s.secrets)) });
}

/** Whether an item or copy has begun its work: past waiting to start (`join: first` cancels it; one not begun is skipped). */
const begun = (it: InstState): boolean => it.status !== 'ready' && it.status !== 'waiting-slot';

/** An item step: its list, then one instance per item, at most `max` at once. */
function itemStep(s: RunState, sc: ScopeState, p: PlanAgent, plan: PlanItems, st: InstState): Ev[] | undefined {
  if (st.effect) return undefined;
  if (st.phase === 'integrate:done' && st.last?.kind === 'integrate') return integrated(s, p, st, st.last);
  if (p.commit && !st.committed) return [effect(st.id, { kind: 'commit', message: `${sc.workflow}: before ${p.name}` })];
  const items = itemsOf(s, sc, plan, st);
  if (items === 'ask') return [listOf(s, sc, st, plan)];
  if (!Array.isArray(items)) return [{ type: 'Halted', inst: st.id, kind: 'step', why: items.why }];
  const done: InstState[] = [];
  for (const { n, line } of items) {
    const id = instId(sc.id, p.id, n);
    const it = s.insts.get(id);
    if (!it) {
      if (plan.first && done.length && !s.redo.has(id)) continue;
      return [ready(s, id, line)];
    }
    if (it.status === 'done') done.push(it);
  }
  // `join: first`: the first done item is enough. What has not started is not started; what has
  // begun is stopped at once and cancelled (assaf, 2026-12-02); work Retry sends to be done again is done again
  if (plan.first && done.length) {
    const first = must(done[0], s.runId, `the first done item of ${st.id}`);
    const why = `${p.name} · ${String(parseInst(first.id).n)} finished first, and the step needs only one.`;
    const rest: Ev[] = [];
    for (const { n } of items) {
      const x = instId(sc.id, p.id, n);
      const it = s.insts.get(x);
      if (s.redo.has(x) || (it && TERMINAL.has(it.status))) continue;
      rest.push(it && begun(it) ? { type: 'Cancelled', inst: x, why } : { type: 'StepSkipped', inst: x });
    }
    if (rest.length) return rest;
  }
  for (const { n, line } of items) {
    // each item was made ready above, or skipped by `join: first`
    const it = must(s.insts.get(instId(sc.id, p.id, n)), s.runId, `item ${String(n)} of ${st.id}`);
    if (TERMINAL.has(it.status) || it.status === 'halted' || it.status === 'waiting-person') continue;
    const pl = place(s, it, st.id, plan.max);
    if (pl === null) continue;
    if (pl) return pl;
    const evs = agent(s, sc, p, it, n, line);
    if (evs?.length) return evs;
  }
  const all = items.every(({ n }) => TERMINAL.has(s.insts.get(instId(sc.id, p.id, n))?.status ?? 'pending'));
  if (!all || !done.length) return undefined;
  if (p.worktree) return [effect(st.id, { kind: 'integrate', inst: st.id, branches: done.map((x) => x.branch ?? '') })];
  return [{ type: 'InstanceDone', inst: st.id }];
}

/** Read an item list (one line per item). */
function listOf(s: RunState, sc: ScopeState, st: InstState, plan: PlanItems): Ev {
  return effect(st.id, { kind: 'list', inst: st.id, list: filled(s, sc, plan.list), ...(plan.match !== undefined ? { match: plan.match } : {}), max: PLAN_LIMITS.items });
}

/** The items a step runs over: from its list (`'ask'`: read it first), or, in a copy per item over the same list, its item alone. */
function itemsOf(s: RunState, sc: ScopeState, items: PlanItems, st: InstState): Array<{ n: number; line: string }> | 'ask' | { why: string } {
  const list = filled(s, sc, items.list);
  // the copy's item, where the step reads the block's list or the copy's own one
  if ((sc.copy?.list === list || sc.copy?.own === list) && sc.copy.line !== undefined) return [{ n: sc.copy.n, line: sc.copy.line }];
  if (st.lines === undefined) return 'ask';
  if (st.lines === null) return { why: `The list ${list} is not there.` };
  if (!st.lines.length) return { why: `The list ${list} has no items.` };
  // bound B3: a list over the limit halts its step (Retry reads it again once it is shorter)
  if (st.lines.length > PLAN_LIMITS.items) return { why: `The list ${list} has more than ${String(PLAN_LIMITS.items)} items, the most one step runs.` };
  return st.lines.map((line, i) => ({ n: i + 1, line }));
}

/**
 * One agent instance until its work is done: its worktree, what its outputs were before, then a
 * turn; a turn is judged by how it ended, its outputs and the checks that prove them. Nothing of
 * the engine's reaches the agent: only its brief, a loop's feedback, the person's words as typed
 * and a check's output as it was written.
 */
function agent(s: RunState, sc: ScopeState, p: PlanAgent, st: InstState, n?: number, line?: string): Ev[] | undefined {
  if (st.effect) return undefined;
  const fell = broke(st);
  if (fell) return fell;
  const single = n === undefined;
  const who = label(st.id, p.agent);
  // a check that left the run checkout, or the step's own worktree, on another branch halts its step before its verdict counts
  const checked = st.phase === 'check:done' && st.last?.kind === 'check' ? strayed(s, st, st.last, label(st.id, p.name)) : undefined;
  if (checked !== undefined) return checked;
  const at = { ...(n !== undefined ? { item: n } : {}), attempt: st.attempt };
  const outputs = p.brief.outputs.map((o) => filled(s, sc, o, at));
  // the file the agent asks through (decision E3): watched like an output, never required
  const qfile = p.brief.question !== undefined ? filled(s, sc, p.brief.question, at) : undefined;
  const notes = (p.sends ?? []).map((m) => ({ to: instId(sc.id, m.to), file: filled(s, sc, m.file, at) }));
  const watched = [...outputs, ...(qfile !== undefined ? [qfile] : []), ...notes.map((m) => m.file)];
  const cwd = st.cwd ? { cwd: st.cwd } : {};
  if (single && st.phase === 'integrate:done' && st.last?.kind === 'integrate') return integrated(s, p, st, st.last);
  // a repository value the brief needs and nobody set: said before any work starts
  const b = brief(s, sc, p, st, n, line);
  if (typeof b !== 'string') return [{ type: 'Halted', inst: st.id, kind: 'step', why: b.missing }];
  if (single && p.commit && !st.committed) return [effect(st.id, { kind: 'commit', message: `${sc.workflow}: before ${p.name}` })];
  if (p.worktree && !st.cwd) return [effect(st.id, { kind: 'worktree', inst: st.id, attempt: st.attempt })];
  // after the worktree: what a checkout holds is not this try's work
  const baseline = st.baseline;
  if (!baseline) return [effect(st.id, { kind: 'snapshot', inst: st.id, paths: watched, ...cwd })];
  const lastCheck = st.last?.kind === 'check' && !st.last.passed ? st.last : undefined;
  // a failed check that printed nothing has nothing to tell the agent: the engine adds no words of its own (finding F1)
  if (lastCheck && (st.checkTries > policy(s).checkTries || st.say === undefined)) {
    const c = must(p.brief.checks[st.check ?? 0], s.runId, `the check that failed at ${st.id}`);
    return [{ type: 'Halted', inst: st.id, kind: 'step', why: lastLines(lastCheck.output) || `The check ${c.name} failed and printed nothing, so there is nothing to send back to ${who}.` }];
  }
  const t = st.turn;
  // the person's note from a halt (ADR-0051; a 1.0 log's Retry kept it on the step itself)
  const note = st.note ?? s.notes.get(st.id);
  if (!t || st.say !== undefined || note !== undefined) {
    const item = line ?? sc.copy?.line;
    const session = st.session;
    // a try a loop sent back is told what the plan says it is told (engine/1.11), nothing of the engine's
    const sent = s.sentBack.get(st.id) ?? s.sentBack.get(instId(sc.id, p.id));
    const told = sent !== undefined ? p.brief.again?.[sent.loop] : undefined;
    const again = told !== undefined && sent !== undefined ? againText(s, sc, told, outputs, sent.back, st, n, line) : '';
    const looped = s.feedback.get(instId(sc.id, p.id)) ?? '';
    // ADR-0063: a step that keeps its session, sent back by a loop, goes on in its last try's session,
    // told what a fresh try's prompt would add to its brief; with nothing to tell, it starts afresh (F1)
    const kept = p.session === 'keep' && session !== undefined && st.turn === undefined && st.say === undefined && st.note === undefined && sent !== undefined;
    const keptSay = kept ? [again, looped, ...(note ? [note] : [])].filter(Boolean).join('\n\n') : '';
    const keeps = keptSay !== '';
    const say = keeps ? keptSay : (st.say ?? st.note);
    // a session goes on only when there is one and words to tell it; else a fresh one starts from the brief
    const fresh = session === undefined || say === undefined;
    const feedback = fresh ? looped : '';
    const prompt = [b, ...(fresh ? [again] : []), feedback, ...(fresh && note ? [note] : [])].filter(Boolean).join('\n\n');
    const needs = p.needs ?? [];
    const bound = s.bindings.filter((x) => needs.some((nd) => nd.capability === x.capability));
    const servers = turnServers(s, p, bound);
    const secret = Object.entries(s.secrets).filter(([name]) => b.includes(`{param:${name}}`));
    // the files its agent reads get the plain values its brief declares, exactly where the workflow
    // named them; a secret never goes to disk, so it stays a placeholder there (ADR-0041)
    const fillParams = Object.fromEntries(p.brief.params.filter((x) => !x.secret && s.secrets[x.name] === undefined).map((x) => [x.name, s.params[x.name] ?? '']));
    return [
      effect(st.id, {
        kind: 'turn',
        inst: st.id,
        agent: p.agent,
        ...(p.harness !== undefined ? { harness: p.harness } : {}),
        ...(p.model !== undefined ? { model: p.model } : {}),
        ...(p.effort !== undefined ? { effort: p.effort } : {}),
        step: p.name,
        fresh,
        prompt,
        ...(session !== undefined && say !== undefined ? { say, session } : {}),
        ...(keeps ? { keep: true as const } : {}),
        ...(item !== undefined ? { item } : {}),
        ...(needs.length ? { needs: needs.map((x) => ({ capability: x.capability, optional: x.optional })) } : {}),
        ...(bound.length ? { bindings: bound } : {}),
        ...(servers.length ? { servers } : {}),
        // ADR-0047 amendment 1: what a server's ${FLOWBENCH_REPOSITORY} is filled with
        ...(servers.length && s.repository !== undefined ? { repository: s.repository } : {}),
        ...(secret.length ? { secrets: secret.map(([param, name]) => ({ param, secret: name })) } : {}),
        ...(p.fills?.length ? { fill: { files: p.fills, params: fillParams } } : {}),
        outputs: watched,
        ...cwd,
      }),
    ];
  }
  if (t.stopReason !== 'end_turn') return [{ type: 'Halted', inst: st.id, kind: 'step', why: `${who} ${STOP_WORDS[t.stopReason] ?? `stopped (${t.stopReason})`}` }];
  if (t.error) return [{ type: 'Halted', inst: st.id, kind: 'step', why: t.error }];
  // FlowBench's run files on its branch: the step whose turn put them there halts, before anything reads its work
  if (t.tracked !== undefined && st.untracked !== true) return [{ type: 'Halted', inst: st.id, kind: 'worker', why: trackedWhy(t.tracked, who), tracked: t.tracked }];
  // the run checkout, or the step's own worktree, left on another branch: its step halts, before anything reads or merges its work (ADR-0049 amendment 3)
  const off = strayed(s, st, t, label(st.id, p.name));
  if (off !== undefined) return off;
  // ADR-0069: a try past its token limit halts at the end of the turn that took it there, its work left in place;
  // read after the turn's own stop, error and branch checks, whose halts have their own ways on
  if (p.maxTokens !== undefined && (st.spent ?? 0) > p.maxTokens) {
    const spent = st.spent ?? 0;
    return [{ type: 'Halted', inst: st.id, kind: 'step', budget: { spent, limit: p.maxTokens }, why: `${who} spent ${tokenWords(spent)} tokens on this try, past its limit of ${tokenWords(p.maxTokens)}.` }];
  }
  // its messages first (ADR-0019): each note it wrote anew goes to its receiver if that one works now
  const sent = st.sending;
  if (sent && st.last?.kind === 'deliver') {
    const r = st.last;
    return [r.delivered ? { type: 'MessageDelivered', inst: st.id, ...sent } : { type: 'MessageDropped', inst: st.id, ...sent, why: r.why }];
  }
  for (const m of notes) {
    const hash = t.hashes[m.file] ?? null;
    if (hash === null || hash === (baseline[m.file] ?? null) || st.sent?.has(`${m.to}|${hash}`)) continue;
    const rx = s.insts.get(m.to);
    const live = rx?.status === 'working' && rx.effect !== undefined && s.effects.get(rx.effect)?.input.kind === 'turn';
    if (!live) return [{ type: 'MessageDropped', inst: st.id, to: m.to, file: m.file, hash, why: `${parseInst(m.to).step} was not working when the message was written; a message never starts a step.` }];
    return [effect(st.id, { kind: 'deliver', inst: st.id, to: m.to, file: m.file, ...cwd })];
  }
  const last = t.last.trim();
  // it asks only by writing its question file anew (decision E3): never by how its reply reads.
  // "Anew" is against what the file held before the step began, and against the question it last
  // asked, so a file left as it was after an answer, or after a Retry, is not asked again.
  const qhash = qfile !== undefined ? (t.hashes[qfile] ?? null) : null;
  const asks = qfile !== undefined && qhash !== null && qhash !== (baseline[qfile] ?? null) && `question:${qhash}` !== st.lastQuestion;
  // an output is delivered when its file exists at the end of the turn (ADR-0051 amendment 1): whether
  // its content changed is a fact the run page shows, never the engine's reason to halt
  const missing = outputs.filter((o) => (t.hashes[o] ?? null) === null);
  if (asks) {
    // the question is the file it wrote, shown to the person as written (a question asked once is never asked again, so it cannot go round in circles)
    const cause = `question:${qhash}`;
    return [{ type: 'AskedPerson', item: NEW, inst: st.id, kind: 'question', question: last || `${who} wrote a question for you in ${qfile}.`, answers: [], commentOn: [], show: [qfile], cause }];
  }
  if (missing.length) {
    // it neither wrote its work nor asked: the step halts, and the person decides: Retry from the brief, or Continue in its session with a note (ADR-0051)
    const names = missing.map((x) => x.split('/').pop() ?? x).join(', ');
    const f = st.turnFacts;
    const facts = f ? { tools: toolCalls(f), ...(f.to !== undefined ? { ms: Date.parse(f.to) - Date.parse(f.from) } : {}) } : undefined;
    return [{ type: 'Halted', inst: st.id, kind: 'step', why: endedWithout(who, names, facts, last) }];
  }
  // the checks that prove the outputs, run where it worked, by the engine
  const ci = st.check ?? 0;
  const c = p.brief.checks[ci];
  if (c) return [effect(st.id, { kind: 'check', inst: st.id, name: c.name, script: c.script, args: c.args.map((x) => filled(s, sc, x, at)), ...cwd })];
  if (p.worktree && !st.saved) return [effect(st.id, { kind: 'save', inst: st.id, message: `${p.name}${n !== undefined ? ` · ${String(n)}` : ''}`, cwd: must(st.cwd, s.runId, `the worktree of ${st.id}`) })];
  if (single && p.worktree) return [effect(st.id, { kind: 'integrate', inst: st.id, branches: [st.branch ?? ''] })];
  return [{ type: 'InstanceDone', inst: st.id, ...(st.branch ? { branch: st.branch } : {}) }];
}

/**
 * A conflict is the workflow's to avoid (work that touches the same lines): it halts, naming the
 * files, and the person decides; the engine never redoes work the workflow did not ask for.
 */
function integrated(s: RunState, p: PlanAgent, st: InstState, r: Extract<NonNullable<InstState['last']>, { kind: 'integrate' }>): Ev[] {
  if (r.ok) return [{ type: 'InstanceDone', inst: st.id, ...(st.branch ? { branch: st.branch } : {}) }];
  const where = r.files.length ? ` in ${r.files.slice(0, 3).join(', ')}${r.files.length > 3 ? ` and ${r.files.length - 3} more` : ''}` : '';
  // Retry does that work again from the run branch as it is now (a person's own merge is kept):
  // the item whose branch conflicts, or the step itself
  const item = p.items ? [...s.insts.values()].find((x) => x.id.startsWith(`${st.id}#`) && x.branch === r.branch) : undefined;
  const who = item ? `${p.name} · ${String(must(parseInst(item.id).n, s.runId, `the item number of ${item.id}`))}` : p.name;
  return [{ type: 'Halted', inst: st.id, kind: 'conflict', why: `${who} conflicts with work merged since it began${where}. Retry does it again on the run branch as it is now; or merge ${r.branch} into the run branch yourself, then retry.`, ...(item ? { redo: item.id } : {}) }];
}

/* ─────────── scripts and checks ─────────── */

/** A path the plan gives relative to the run's own folder, as a plan path (`.work/runs/{run}/…`); one already under `.work/` is taken as it is. */
const runFile = (p: string): string => (p.startsWith('.work/') ? p : `.work/runs/{run}/${p.replace(/^\.\//, '')}`);

function script(s: RunState, sc: ScopeState, wf: PlanWf, p: PlanScript, st: InstState): Ev[] | undefined {
  if (st.effect) return undefined;
  const at = (t: string) => filled(s, sc, t, { attempt: st.attempt });
  if (st.phase !== 'script:done' || st.last?.kind !== 'script') {
    return [
      effect(st.id, {
        kind: 'script',
        inst: st.id,
        script: p.script,
        args: p.args.map(at),
        ...(p.timeout ? { timeout: p.timeout } : {}),
        ...(p.stdout ? { stdout: at(p.stdout) } : {}),
        check: p.kind === 'check',
        // the plan names the report in the run's own folder, as a gather's files are (W7): a worker reads it there
        ...(p.failReport ? { report: at(runFile(p.failReport)) } : {}),
        try: st.attempt,
      }),
    ];
  }
  const r = st.last;
  // a script that left the run checkout on another branch halts, whatever it answered (ADR-0049 amendment 3)
  const off = leftOff(s, r);
  if (off !== undefined) return offHalt(st, off, p.name);
  // a pass route that halts is the workflow's own stop (finding F2: a halt always says why)
  if (r.passed) return route(s, sc, wf, p.pass, st.id, undefined, `${p.name} passed, and the workflow stops here`);
  const why = lastLines(r.output) || `${p.script} failed`;
  if (p.kind === 'script') return [{ type: 'Halted', inst: st.id, kind: 'step', why }];
  // a loop whose step is told the report by its path (engine/1.11) sends it that one way, never pasted as well
  const named = p.failReport !== undefined && 'loop' in p.fail && againOf(wf, p.fail.loop) !== undefined;
  return route(s, sc, wf, p.fail, st.id, named ? undefined : (r.report ?? why), why);
}

/* ─────────── gates ─────────── */

function gate(s: RunState, sc: ScopeState, wf: PlanWf, p: PlanGate, st: InstState): Ev[] | undefined {
  if (st.status === 'waiting-person') return undefined;
  if (!st.answer)
    return [
      {
        type: 'AskedPerson',
        item: NEW,
        inst: st.id,
        kind: 'gate',
        question: p.question,
        answers: [...p.answers],
        // the words of a send-back travel as feedback; a loop with no tries left sends nothing back, so asks for none
        commentOn: p.commentOn.filter((a) => sendsBack(s, sc, p.routes[a])),
        show: p.show.map((x) => filled(s, sc, x)),
      },
    ];
  const a = st.answer;
  // the plan is proven (a route for every answer) and the answer was checked when it was given
  const r = must(p.routes[a.answer], s.runId, `the route of the answer "${a.answer}" at ${st.id}`);
  return route(s, sc, wf, r, st.id, a.comment, `${p.name}: ${a.answer}`);
}

/* ─────────── nested workflows ─────────── */

const succeeded = (r: string | undefined) => r === 'done' || /^success$/i.test(r ?? '');

/** A nested workflow run in place: its inputs, then its steps in a scope of its own. */
function nested(s: RunState, sc: ScopeState, p: PlanWorkflow, st: InstState): Ev[] | undefined {
  if (st.effect) return undefined;
  const child = childScope(st.id);
  const open = s.scopes.get(child);
  if (!open) {
    if (p.copyIn.length && st.phase !== 'files:done')
      return [effect(st.id, { kind: 'files', inst: st.id, copy: p.copyIn.map((c) => ({ from: filled(s, sc, c.from), to: filled(s, sc, c.to) })), write: [] })];
    // a nested workflow run once inside a copy is part of that copy
    return [{ type: 'ScopeOpened', scope: child, workflow: p.workflow, parent: st.id, ...(sc.copy ? { copy: { ...sc.copy } } : {}) }];
  }
  if (open.ended === undefined) return scope(s, open);
  if (succeeded(open.ended)) return [{ type: 'InstanceDone', inst: st.id }];
  return [{ type: 'Halted', inst: st.id, kind: 'step', why: `${p.name} ended: ${open.ended}` }];
}

/**
 * A workflow block run as copies, one per item (or one copy), at most `max` at once. Each copy is
 * the nested workflow in a scope of its own; a copy whose work all waits on the person gives up
 * its place, and takes one again when it can go on. When they are done, what each wrote is merged.
 */
function copies(s: RunState, sc: ScopeState, p: PlanWorkflow, c: NonNullable<PlanWorkflow['copies']>, st: InstState): Ev[] | undefined {
  if (st.effect) return undefined;
  const plan = c.items;
  const items: Array<{ n: number; line?: string }> | 'ask' | { why: string } = plan ? itemsOf(s, sc, plan, st) : [{ n: 1 }];
  if (items === 'ask') return plan ? [listOf(s, sc, st, plan)] : undefined;
  if (!Array.isArray(items)) return [{ type: 'Halted', inst: st.id, kind: 'step', why: items.why }];
  const list = c.items ? filled(s, sc, c.items.list) : undefined;
  // whether one copy is done, read once per decision (not once per copy: that grew as items²)
  const anyDone = items.some(({ n }) => s.insts.get(instId(sc.id, p.id, n))?.status === 'done');
  const done = () => items.filter(({ n }) => s.insts.get(instId(sc.id, p.id, n))?.status === 'done');
  for (const { n, line } of items) {
    const id = instId(sc.id, p.id, n);
    const m = s.insts.get(id);
    if (!m) {
      // `join: first`: the first copy done is enough; what has not started is not started
      if (c.first && anyDone) return [{ type: 'StepSkipped', inst: id }];
      return [ready(s, id, line)];
    }
    if (TERMINAL.has(m.status)) continue;
    // `join: first`: a copy begun is stopped at once, with all inside it (assaf, 2026-12-02)
    if (c.first && anyDone && !s.redo.has(id)) {
      if (!begun(m) && !s.scopes.has(childScope(st.id, n))) return [{ type: 'StepSkipped', inst: id }];
      const first = must(done()[0], s.runId, `the first done copy of ${st.id}`);
      return [{ type: 'Cancelled', inst: id, why: `${p.name} · ${String(first.n)} finished first, and the step needs only one.` }];
    }
    if (m.status === 'halted') continue;
    // a copy's own start (its files) that failed halts the copy, once (FLOW-126): asked again with
    // no halt between, a start that fails at once went round for as long as the run ran
    const fell = broke(m);
    if (fell) return fell;
    const pl = place(s, m, st.id, c.max);
    if (pl === null) continue;
    if (pl) return pl;
    const evs = copy(s, sc, p, c, st, m, n, line, list);
    if (evs?.length) return evs;
  }
  const over = items.every(({ n }) => TERMINAL.has(s.insts.get(instId(sc.id, p.id, n))?.status ?? 'pending'));
  if (!over || !anyDone) return undefined;
  const g = c.gather[st.gathered ?? 0];
  if (st.last?.kind === 'gather' && !st.last.ok) return [{ type: 'Halted', inst: st.id, kind: 'step', why: st.last.error ?? 'Could not merge what the copies wrote.' }];
  if (g)
    return [
      effect(st.id, {
        kind: 'gather',
        inst: st.id,
        out: filled(s, sc, g.out),
        tpl: filled(s, sc, g.tpl),
        copies: done().map(({ n, line }) => ({ n, ...(line !== undefined ? { line } : {}) })),
      }),
    ];
  return [{ type: 'InstanceDone', inst: st.id }];
}

/** One copy, holding its place: its files, its scope, and what to do when it ends or only waits. */
function copy(s: RunState, sc: ScopeState, p: PlanWorkflow, c: NonNullable<PlanWorkflow['copies']>, owner: InstState, m: InstState, n: number, line: string | undefined, list: string | undefined): Ev[] | undefined {
  if (m.effect) return undefined;
  const scopeId: ScopeId = childScope(owner.id, n);
  const open = s.scopes.get(scopeId);
  const id = sc.copy ? `${sc.copy.id}-${n}` : String(n);
  // the copy's own item list, where the plan says (the proven plan names one for a copy per item): the item alone
  const ownAt = c.own;
  const own = line !== undefined && list ? { to: expand(must(ownAt, s.runId, `the own item file of ${owner.id}`), { run: s.runId, copy: id }), text: `${line}\n` } : undefined;
  if (!open) {
    if (m.phase !== 'files:done' && (p.copyIn.length || own)) {
      const copyIn: Array<{ from: string; to: string }> = [];
      const write: Array<{ to: string; text: string }> = [];
      for (const ci of p.copyIn) {
        const to = expand(ci.to, { run: s.runId, copy: id });
        const from = filled(s, sc, ci.from);
        // the copy's input: the item alone where the block's input is the item list
        if (line !== undefined && from === list) write.push({ to, text: `${line}\n` });
        else copyIn.push({ from, to });
      }
      if (own) write.push(own);
      return [effect(m.id, { kind: 'files', inst: m.id, copy: copyIn, write })];
    }
    return [{ type: 'ScopeOpened', scope: scopeId, workflow: p.workflow, parent: m.id, copy: { id, n, ...(line !== undefined ? { line } : {}), ...(list ? { list } : {}), ...(own ? { own: own.to } : {}) } }];
  }
  if (open.ended !== undefined) {
    if (succeeded(open.ended)) return [{ type: 'InstanceDone', inst: m.id }];
    return [{ type: 'Halted', inst: m.id, kind: 'step', why: `${p.name} ${n} ended: ${open.ended}` }];
  }
  const evs = scope(s, open);
  if (evs?.length) return evs;
  // nothing in it can work until the person answers or retries: its place goes to the next copy
  if (m.holds && idleScope(s, scopeId)) return [{ type: 'SlotGiven', inst: m.id, group: owner.id }];
  return undefined;
}


