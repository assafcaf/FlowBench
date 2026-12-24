/**
 * The deterministic simulator (docs/engine-spec.md §Proof): a run driven by fake workers and a
 * fake person, every choice from one seeded random source, so a failing seed replays exactly.
 *
 * Effects wait in a pool; the simulator answers one at a time in a random order (any interleaving
 * of parallel work), answers questions and gates, presses Retry, Stop and Resume, and crashes the
 * engine (a new Run from the same log). A worker told to stop lets go only when the simulator says
 * so, as a real one ends its process. After each move it checks the invariants.
 */
import { checkEvent, type EffectInput, type EffectResult, type EngineEvent } from '@flowbench/contracts';
import type { PlanWf, RunPlanContract as RunPlan } from '@flowbench/contracts';
import { Run, fold, instId, parseInst, type WorkerCtx } from '../src/index.js';
import { MemLog, clock, present, PIN } from './support.js';
import { ACTIVE, STARTED_KINDS, TERMINAL, apply, emptyState, haltActions, inFlight, loopOf, runHaltActions, type RunState } from '../src/state.js';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export { MemLog } from './support.js';

interface Pending {
  input: EffectInput;
  id: string;
  inst: string | undefined;
  signal: AbortSignal;
  resolve: (r: EffectResult) => void;
  reject: (e: Error) => void;
}

export interface SimOptions {
  seed: number;
  plan: RunPlan;
  workflow: string;
  /** How likely each kind of trouble is (0..1). */
  trouble?: number;
  /** Stop, Resume and crashes. */
  chaos?: boolean;
  maxMoves?: number;
}

export interface SimResult {
  events: EngineEvent[];
  ended?: string;
  /** Why the simulation stopped without an end (the person gave up on a halt). */
  left?: string;
  moves: number;
}

export class InvariantError extends Error {}

export async function simulate(o: SimOptions): Promise<SimResult> {
  const r = rng(o.seed);
  const pick = <T>(xs: T[]): T => present(xs[Math.floor(r() * xs.length)], 'something to pick');
  const trouble = o.trouble ?? 0.15;
  const log = new MemLog();
  const now = clock();
  // an error the engine reports outside a command fails the simulation (R6: nothing is dropped)
  const faults: unknown[] = [];
  const onError = (_run: string, e: unknown) => {
    faults.push(e);
  };
  const files = new Map<string, number>();
  const pending: Pending[] = [];
  /** Workers told to stop that have not let go yet (FLOW-129). */
  const stopping: Pending[] = [];
  /** I17, checked at every hand-out: the effect each instance's worker is at, until its call settles. */
  const atWork = new Map<string, string>();
  let twice: string | undefined;
  let version = 0;
  const work = async (input: EffectInput, ctx: WorkerCtx): Promise<EffectResult> => {
      if (input.kind === 'turn') {
        ctx.progress({ kind: 'text', text: 'Working on it.' });
        ctx.onMessage(() => true);
        // now and then a turn needs the person's leave to use a tool, and goes on only if given
        if (r() < trouble) {
          const ok = await ctx.permission({ title: 'Bash: npm test', options: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] });
          if (ok !== 'allow') return { kind: 'turn', stopReason: 'end_turn', last: 'I was not allowed to run the tests.', ...(input.session ? { session: input.session } : {}), hashes: hashes(input.outputs) };
        }
      }
      return new Promise<EffectResult>((resolve, reject) => {
        const p: Pending = { input, id: ctx.id, inst: 'inst' in input ? input.inst : undefined, signal: ctx.signal, resolve, reject };
        pending.push(p);
        // told to stop, it goes on until the simulator lets it go
        ctx.signal.addEventListener('abort', () => {
          pending.splice(pending.indexOf(p), 1);
          stopping.push(p);
        });
      });
  };
  const workers = {
    perform: async (input: EffectInput, ctx: WorkerCtx): Promise<EffectResult> => {
      const inst = 'inst' in input ? input.inst : undefined;
      if (inst === undefined) return work(input, ctx);
      // I17 never two live workers for one instance: a step's next effect waits for its last worker to let go (FLOW-129)
      const other = atWork.get(inst);
      if (other !== undefined) twice ??= `I17: ${inst} was handed ${ctx.id} while the worker of ${other} had not let go`;
      atWork.set(inst, ctx.id);
      try {
        return await work(input, ctx);
      } finally {
        if (atWork.get(inst) === ctx.id) atWork.delete(inst);
      }
    },
  };
  const hashes = (paths: string[]) => Object.fromEntries(paths.map((p) => [p, files.has(p) ? String(files.get(p)) : null]));
  const answer = (input: EffectInput): EffectResult => {
    switch (input.kind) {
      case 'commit':
      case 'files':
        return { kind: input.kind };
      case 'worktree':
        return { kind: 'worktree', dir: `/wt/${input.inst}`, branch: `b/${input.inst}` };
      case 'snapshot':
        return { kind: 'snapshot', hashes: hashes(input.paths) };
      case 'turn': {
        const x = r();
        if (x < trouble * 0.1) return { kind: 'turn', stopReason: 'max_tokens', last: '', hashes: hashes(input.outputs) };
        // it asks by writing its question file, when its step has one (decision E3); a bare "?" in its reply asks nothing
        if (x < trouble * 0.5) {
          for (const p of input.outputs) if (p.includes('/questions/')) files.set(p, ++version);
          return { kind: 'turn', stopReason: 'end_turn', last: 'Which way should I go?', session: input.session ?? `s-${input.inst}`, hashes: hashes(input.outputs) };
        }
        if (x < trouble) return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: input.session ?? `s-${input.inst}`, hashes: hashes(input.outputs) };
        // its work, and now and then a note to another agent (a message connection's file, `-to-`)
        for (const p of input.outputs) if (!p.includes('/questions/') && (!p.includes('-to-') || r() < 0.5)) files.set(p, ++version);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', session: input.session ?? `s-${input.inst}-${version}`, hashes: hashes(input.outputs), tokens: { input: 10, output: 5 } };
      }
      case 'check':
        return { kind: 'check', passed: r() > trouble, output: 'check output' };
      case 'script':
        return { kind: 'script', passed: r() > trouble * (input.check ? 3 : 0.5), output: 'line 1\nline 2' };
      case 'list':
        return { kind: 'list', lines: r() < trouble * 0.1 ? null : Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => `- item ${i + 1}`) };
      case 'save':
        return { kind: 'save', branch: `b/${input.inst}` };
      case 'integrate':
        return r() < trouble * 0.3 ? { kind: 'integrate', ok: false, branch: input.branches[0] ?? 'b', files: ['src/a.ts'] } : { kind: 'integrate', ok: true };
      case 'gather':
        return { kind: 'gather', ok: true };
      case 'work':
        return { kind: 'work', branch: 'run', commits: 3, dirty: 0 };
      case 'deliver':
        return r() < trouble ? { kind: 'deliver', delivered: false, why: 'Its session had ended.' } : { kind: 'deliver', delivered: true };
    }
  };

  let run = new Run('sim', { log, workers, now, onError });
  await run.open();
  // every repository value a brief names, as the Repos service would give them
  const params: Record<string, string> = {};
  for (const wf of Object.values(o.plan.workflows)) for (const st of Object.values(wf.steps)) if (st.kind === 'agent') for (const p of st.brief.params) params[p.name] = `<${p.name}>`;
  await run.start({ plan: o.plan, ...PIN, workflow: o.workflow, params });
  let moves = 0;
  let retries = 0;
  const max = o.maxMoves ?? 3000;
  for (; moves < max; moves++) {
    await idle(run);
    if (faults.length) throw new InvariantError(`the engine reported: ${String(faults[0])}`);
    if (twice !== undefined) throw new InvariantError(twice);
    const s = run.state;
    if (moves % 25 === 0 || s.ended) check(run, log, pending, stopping);
    if (s.ended) return { events: log.of('sim'), ended: s.ended.result, moves };
    const live = [...pending];
    const open = [...s.items.values()].filter((i) => !i.answered);
    const halted = [...s.insts.values()].filter((i) => i.status === 'halted');
    const x = r();
    if (o.chaos && x < 0.02 && !s.stopped) {
      await run.stop();
      continue;
    }
    if (s.stopped) {
      await run.resume();
      continue;
    }
    if (o.chaos && x < 0.04) {
      // the engine goes down: what was in flight is lost with it, its workers too
      run.close();
      pending.splice(0);
      stopping.splice(0);
      atWork.clear();
      run = new Run('sim', { log, workers, now, onError });
      await run.open();
      continue;
    }
    const can: Array<() => Promise<void>> = [];
    if (stopping.length)
      can.push(() => {
        const p = pick(stopping);
        stopping.splice(stopping.indexOf(p), 1);
        p.reject(new Error('stopped'));
        return Promise.resolve();
      });
    if (live.length)
      can.push(() => {
        const p = pick(live);
        pending.splice(pending.indexOf(p), 1);
        if (r() < trouble * 0.05) p.reject(new Error('the worker could not do it'));
        else p.resolve(answer(p.input));
        return Promise.resolve();
      });
    if (open.length)
      can.push(async () => {
        const it = pick(open);
        const a = it.kind === 'question' ? 'Go on.' : pick(it.answers);
        await run.answer({ item: it.id, answer: a, ...(it.commentOn.includes(a) ? { comment: 'Please fix it.' } : {}) });
      });
    if (halted.length && retries < 40)
      can.push(async () => {
        retries++;
        const st = pick(halted);
        // a note where the step that works next takes one; continue in the agent's session when it may
        const ways = haltActions(run.state, st);
        const way = pick(ways);
        const note = way.note === 'required' || (way.note === 'optional' && r() < 0.5) ? { note: 'Try again.' } : {};
        await run.resumeHalt({ halt: present(st.halt, 'its halt').id, action: way.action, ...note });
      });
    // the run's own halt (its end's reading failed, ADR-0051 amendment 2): its one way on
    const runHalt = s.runHalt;
    if (runHalt && retries < 40)
      can.push(async () => {
        retries++;
        await run.resumeHalt({ halt: runHalt.id, action: pick(runHaltActions(s)).action });
      });
    if (!can.length) {
      check(run, log, pending, stopping);
      if (halted.length) return { events: log.of('sim'), left: `halted: ${halted.map((h) => `${h.id} (${h.halt?.why})`).join('; ')}`, moves };
      if (s.runHalt) return { events: log.of('sim'), left: `the run halted: ${s.runHalt.why}`, moves };
      (globalThis as { simStuck?: RunState }).simStuck = s;
      throw new InvariantError(`Stuck: nothing to do, nobody asked, nothing halted.\n${dump(s)}`);
    }
    await pick(can)();
  }
  throw new InvariantError(`No end after ${max} moves.\n${dump(run.state)}`);
}

/**
 * Let every answer a fake worker gave reach the run. Promise callbacks are microtasks, and the
 * event loop runs all of them before the next macrotask (setImmediate): a guarantee of the
 * language, not a wait on time. Then the run's queue is drained.
 */
async function idle(run: Run): Promise<void> {
  await new Promise((r) => setImmediate(r));
  await run.pump();
}

function dump(s: RunState): string {
  return [...s.insts.values()].map((i) => `${i.id} ${i.status}${i.holds ? ' (holds)' : ''}${i.effect ? ` fx=${i.effect}` : ''} phase=${i.phase ?? ''}`).join('\n');
}

/* ─────────── invariants ─────────── */

function maxOf(s: RunState, group: string): number {
  const p = parseInst(group);
  const sc = s.scopes.get(p.scope);
  const st = sc ? s.plan.workflows[sc.workflow]?.steps[p.step] : undefined;
  if (st?.kind === 'agent' && st.items) return Math.max(1, st.items.max);
  if (st?.kind === 'workflow' && st.copies) return Math.max(1, st.copies.max);
  return Infinity;
}

function stageOf(wf: PlanWf, id: string): number {
  return wf.stages.findIndex((x) => x.includes(id));
}

/** Every invariant, checked over the whole log by folding it again event by event. */
export function check(run: Run, log: MemLog, pending: Pending[], stopping: readonly Pending[] = []): void {
  const evs = log.runs.get('sim') ?? [];
  const s = emptyState();
  const done = new Set<string>();
  const asked = new Set<string>();
  const kinds = new Map<string, EffectInput['kind']>();
  const startedFx = new Set<string>();
  function fail(m: string): never {
    throw new InvariantError(m);
  }
  let prev: EngineEvent | undefined;
  // I19's own count of what each loop with a budget has spent, kept apart from the engine's fold
  const budgets = new Map<string, number>();
  for (const e of evs) {
    // I13 every line the engine wrote is one the contract reads back (finding F2)
    const proven = checkEvent(e);
    if (!proven.ok) fail(`I13: seq ${String(e.seq)} (${e.type}) breaks the event contract: ${proven.error.message}`);
    // I5 stage order: a step is made ready only when every earlier stage of its scope is through
    if (e.type === 'InstanceReady') {
      const p = parseInst(e.inst);
      const sc = s.scopes.get(p.scope);
      const wf = sc ? s.plan.workflows[sc.workflow] : undefined;
      // I2 only steps of the plan run
      if (!wf?.steps[p.step]) fail(`I2: ${e.inst} is not a step of its workflow`);
      const at = stageOf(wf, p.step);
      const owner = instId(p.scope, p.step);
      if (p.n === undefined && !s.forced.has(owner) && at > 0)
        for (const [i, stage] of wf.stages.slice(0, at).entries()) {
          if (i === 0) continue;
          for (const id of stage) {
            const st = s.insts.get(instId(p.scope, id))?.status ?? 'pending';
            if (!TERMINAL.has(st)) fail(`I5: ${e.inst} started while ${id} (stage ${String(i)}) is ${st}`);
          }
        }
    }
    if (e.type === 'EffectRequested') {
      // a turn told something goes into the session it was in
      if (e.input.kind === 'turn' && !e.input.fresh && !e.input.session) fail(`I10: ${e.inst} continued with no session`);
      // I18 a step never takes a turn on a try that has spent past its token limit (ADR-0069)
      if (e.input.kind === 'turn' && e.inst !== undefined) {
        const p = parseInst(e.inst);
        const sc = s.scopes.get(p.scope);
        const limit = sc ? s.plan.workflows[sc.workflow]?.steps[p.step] : undefined;
        const spent = s.insts.get(e.inst)?.spent ?? 0;
        if (limit?.kind === 'agent' && limit.maxTokens !== undefined && spent > limit.maxTokens) fail(`I18: ${e.inst} took a turn after spending ${String(spent)} of ${String(limit.maxTokens)} tokens`);
      }
      if (asked.has(e.id)) fail(`I4: effect ${e.id} asked twice`);
      asked.add(e.id);
      kinds.set(e.id, e.input.kind);
    }
    if (e.type === 'EffectStarted') startedFx.add(e.id);
    if (e.type === 'EffectDone' || e.type === 'EffectFailed') {
      // I4 each effect is answered once, and only one that was asked
      if (!asked.has(e.id)) fail(`I4: ${e.id} answered but never asked`);
      if (done.has(e.id)) fail(`I4: ${e.id} answered twice`);
      done.add(e.id);
      // I15 a turn or a script is answered only after it was recorded as started (decision D6)
      if (e.type === 'EffectDone' && STARTED_KINDS.has(kinds.get(e.id) ?? 'work') && !startedFx.has(e.id)) fail(`I15: ${e.id} answered but never recorded as started`);
    }
    // I9 what waits on the person or is halted moves only when the person acts (or a loop or jump takes it back, or `join: first` is met without it)
    if ('inst' in e && e.inst && e.type !== 'RetryPressed' && e.type !== 'HaltResumed') {
      const st = s.insts.get(e.inst)?.status;
      if ((st === 'waiting-person' || st === 'halted') && e.type !== 'StepSkipped' && e.type !== 'Cancelled') fail(`I9: ${e.type} on ${e.inst} while it is ${st}`);
    }
    // I16 an effect that failed halts its step once (FLOW-126): the next thing the scheduler does to
    // that step is its halt; nothing is asked for it again until the person acts (or `join: first` ends it)
    if ('inst' in e && e.inst && e.type !== 'Halted' && e.type !== 'StepSkipped' && e.type !== 'Cancelled') {
      const st = s.insts.get(e.inst);
      if (st?.phase === 'failed' && st.status !== 'halted') fail(`I16: ${e.type} on ${e.inst} after its effect failed, with no halt between`);
    }
    // I16 for the run itself (ADR-0051 amendment 2, FLOW-130): after a run-level effect fails, the next
    // thing done to the run is its halt; nothing else, the run's end above all, comes first but a person's command
    const failedRunFx = [...s.effects.values()].some((ef) => ef.inst === undefined && ef.error !== undefined && ef.retried !== true);
    if (failedRunFx && !s.runHalt && !s.ended && e.type !== 'RunHalted' && e.type !== 'Stopped' && e.type !== 'Resumed' && e.type !== 'RunControlled' && !(e.type === 'RunEnded' && e.result === 'abandoned'))
      fail(`I16: ${e.type} after a run-level effect failed, with no run halt between`);
    // I3 a loop never goes round more often than the workflow allows
    if (e.type === 'LoopWentBack' && e.count > e.max) fail(`I3: ${e.loop} went back ${e.count} times, max ${e.max}`);
    // I19 a loop never goes back once its token budget is spent, but for the one more try a person's Retry gives (ADR-0069)
    if (e.type === 'EffectDone' && e.result.kind === 'turn' && e.result.tokens) {
      const inst = s.effects.get(e.id)?.inst;
      if (inst !== undefined && !s.effects.get(e.id)?.result) spendOn(s, budgets, inst, e.result.tokens.input + e.result.tokens.output + (e.result.tokens.cacheWrite ?? 0));
    }
    if (e.type === 'LoopWentBack') {
      const spent = budgets.get(e.loop) ?? 0;
      if ((s.loopSpent.get(e.loop) ?? 0) !== spent) fail(`I19: the engine counts ${String(s.loopSpent.get(e.loop) ?? 0)} tokens for ${e.loop}, the simulator ${String(spent)}`);
      const l = loopOf(s, e.from, e.loop);
      if (prev?.type !== 'HaltResumed' && l?.maxTokens !== undefined && spent >= l.maxTokens) fail(`I19: ${e.loop} went back after spending ${String(spent)} of its ${String(l.maxTokens)} tokens`);
      // what the loop runs again starts its inner loops' budgets again; its own stays
      for (const k of [...budgets.keys()]) {
        if (k === e.loop) continue;
        const scope = k.slice(0, k.lastIndexOf('|'));
        if (e.resets.some((r) => inside(scope, childScopeOf(r)) || sourceIn(s, k, r))) budgets.delete(k);
      }
    }
    prev = e;
    apply(s, e);
    // I14 while the run is stopped no instance is working, and while it runs none is stopped (G8: one status, no flag beside it)
    for (const i of s.insts.values()) if ((s.stopped && i.status === 'working') || (!s.stopped && i.status === 'stopped')) fail(`I14: ${i.id} is ${i.status} while the run is ${s.stopped ? 'stopped' : 'running'}`);
    // I11 nothing stays asked of the person for an instance that is done or skipped
    for (const it of s.items.values()) if (!it.answered && TERMINAL.has(s.insts.get(it.inst)?.status ?? 'pending')) fail(`I11: ${it.id} is still open on ${it.inst}, which is ${s.insts.get(it.inst)?.status}`);
    // I1 never more at once than the workflow allows
    for (const [g, set] of s.slots) if (set.size > maxOf(s, g)) fail(`I1: ${g} has ${set.size} at once, max ${maxOf(s, g)}`);
    // I6 a holder is a live instance
    // (a stopped instance keeps its place: it works again on Resume)
    for (const set of s.slots.values()) for (const id of set) if (!ACTIVE.has(s.insts.get(id)?.status ?? 'pending') && s.insts.get(id)?.status !== 'stopped') fail(`I6: ${id} holds a place while ${s.insts.get(id)?.status}`);
  }
  // I7 the state is the fold of the log, nothing else
  const again = fold(evs);
  if (JSON.stringify(view(again)) !== JSON.stringify(view(run.state))) fail('I7: the run state is not the fold of its log');
  // I12 the indexes are exactly what they index: every instance under its scope, every scope under its opener's
  const byScope = new Map<string, string[]>();
  for (const id of run.state.insts.keys()) byScope.set(parseInst(id).scope, [...(byScope.get(parseInst(id).scope) ?? []), id]);
  for (const [sc, ids] of run.state.inScope) if (ids.size && JSON.stringify([...ids].sort()) !== JSON.stringify((byScope.get(sc) ?? []).sort())) fail(`I12: the index of scope ${sc} is not its instances`);
  for (const [sc, ids] of byScope) if ((run.state.inScope.get(sc)?.size ?? 0) !== ids.length) fail(`I12: scope ${sc} has instances the index lacks`);
  for (const sc of run.state.scopes.values())
    if (sc.opener !== undefined && !run.state.kids.get(parseInst(sc.opener).scope)?.has(sc.id)) fail(`I12: scope ${sc.id} is not under its opener's scope`);
  for (const [, ids] of run.state.kids) for (const id of ids) if (!run.state.scopes.has(id)) fail(`I12: the index names scope ${id}, which is gone`);
  // I8 an effect in flight has a worker (no silent wait), or waits for its own step's last worker, told to stop, to let go (FLOW-129)
  if (!run.state.stopped)
    for (const ef of inFlight(run.state))
      if (!pending.some((p) => p.id === ef.id && !p.signal.aborted) && ![...run.state.items.values()].some((i) => i.effect === ef.id && !i.answered) && !stopping.some((p) => p.inst !== undefined && p.inst === ef.inst))
        fail(`I8: effect ${ef.id} (${ef.input.kind}) has no worker`);
}

function view(s: RunState) {
  return { seq: s.seq, insts: [...s.insts.values()].map((i) => [i.id, i.status, i.phase ?? '']), loops: [...s.loops], slots: [...s.slots].map(([g, x]) => [g, [...x]]) };
}

/** I19: a turn's spend, toward every loop with a budget whose reset steps hold its step, at its level and each level above. */
function spendOn(s: RunState, budgets: Map<string, number>, inst: string, n: number): void {
  for (let at: string | undefined = inst; at !== undefined; ) {
    const p = parseInst(at);
    const wf = s.scopes.get(p.scope)?.workflow;
    for (const step of Object.values((wf ? s.plan.workflows[wf]?.steps : undefined) ?? {})) {
      const routes = step.kind === 'gate' ? Object.values(step.routes) : step.kind === 'check' || step.kind === 'script' ? [step.pass, step.fail] : [];
      for (const r of routes) if ('loop' in r && r.loop.maxTokens !== undefined && r.loop.resets.includes(`${String(wf)}.${p.step}`)) budgets.set(`${p.scope}|${r.loop.key}`, (budgets.get(`${p.scope}|${r.loop.key}`) ?? 0) + n);
    }
    const slash = p.scope.lastIndexOf('/');
    if (slash < 0) break;
    at = `${p.scope.slice(0, slash)}:${p.scope.slice(slash + 1)}`;
  }
}

/** The scope a reset instance opens (`main:n#2` → `main/n#2`), as the prefix of scopes inside it. */
const childScopeOf = (inst: string): string => {
  const at = inst.lastIndexOf(':');
  return `${inst.slice(0, at)}/${inst.slice(at + 1).replace(/#\d+$/, '')}`;
};

const inside = (scope: string, c: string): boolean => scope === c || scope.startsWith(`${c}/`) || scope.startsWith(`${c}#`);

/** Whether a budget's loop goes back from the reset instance `r` (its source step is run again). */
function sourceIn(s: RunState, key: string, r: string): boolean {
  const at = key.lastIndexOf('|');
  const scope = key.slice(0, at);
  const p = parseInst(r);
  if (p.scope !== scope) return false;
  const step = s.plan.workflows[s.scopes.get(scope)?.workflow ?? '']?.steps[p.step];
  const routes = step ? (step.kind === 'gate' ? Object.values(step.routes) : step.kind === 'check' || step.kind === 'script' ? [step.pass, step.fail] : []) : [];
  return routes.some((x) => 'loop' in x && x.loop.key === key.slice(at + 1));
}
