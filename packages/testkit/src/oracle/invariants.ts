/**
 * The neutral oracle: reads a run's event log (engine/1) beside the plan it was pinned to (and,
 * when given, the workflow file it was compiled from) and lists every place where the run broke
 * one of the engine's guarantees. It shares no code with the engine: its reading of the log is
 * its own, from the contract and the design docs ("FlowBench run engine from first principles":
 * nine guarantees; "FlowBench services and contracts": the envelope).
 *
 * Every check is conservative: it only flags what cannot be right under any reading of the spec,
 * so a violation is always worth a look.
 */
import type { EffectInput, EngineEvent, PlanStep, RunPlanContract } from '@flowbench/contracts';
import { readDefinition, type DefinitionConnection } from './definition.js';
import { asEvent, claimedSeq, shapeProblems } from './events.js';
import { inside, isScopeId, openerId, ownerId, parseInstId } from './ids.js';

export type Invariant =
  | 'log' // seq, time, shapes, one start, nothing after the end
  | 'fidelity' // 1: only defined steps, in the defined order and routes, with the defined agent and brief
  | 'limits' // 2: never more working than a fan-out's limit
  | 'no-invention' // 3: no retry, redo, nudge or skip the definition does not say
  | 'durability' // 4: (crash runs) the same outcome as a run without the crash
  | 'exactly-once' // 5: each effect once, results only for what was asked
  | 'one-truth' // 6: every reader agrees with the log
  | 'honest-status' // 7: one state at a time, legal moves only
  | 'identity' // 8: structured ids, scopes opened before use
  | 'generic'; // 9: no platform words in prompts

export interface Violation {
  invariant: Invariant;
  seq?: number;
  message: string;
}

export type Status = 'pending' | 'ready' | 'waiting-slot' | 'working' | 'waiting-person' | 'halted' | 'done' | 'skipped' | 'cancelled';

export interface OracleInput {
  /** The log as read back: each line is proven against the contract before it is read (R4). */
  events: readonly unknown[];
  plan: RunPlanContract;
  /** The workflow file the plan came from (proven against DefinitionView): turns on order-of-connections and brief checks. */
  definition?: unknown;
  /** Words the platform must never put in a prompt (default PLATFORM_WORDS). */
  platformWords?: RegExp[];
}

/** Words that would mean the platform spoke to an agent in its own voice (protocol, engine, sentinels). */
export const PLATFORM_WORDS: RegExp[] = [/fb\.sh/i, /\bflowbench\b/i, /orchestrat/i, /\bRUN_ID\b/, /\bFLOWBENCH_[A-Z_]+/, /\bSTATUS\s*:/, /\bHALT(ED)?\b/, /\bthe engine\b/i, /<\/?(fb|flowbench)[-:]/i];

export interface OracleReport {
  violations: Violation[];
  /** The oracle's own reading: each instance's state after the last event. */
  statuses: Map<string, Status>;
  /** Attempts per instance (from InstanceReady). */
  attempts: Map<string, number>;
  ended?: string;
  /** What still waits after the last event: effects in flight, open questions, halts. With none of these, a settled run must have ended (termination). */
  open: { inFlight: number; asked: number; halted: number };
}

type Licence = 'answer' | 'loop' | 'retry' | 'check' | 'resume';

const WORKING_KINDS = new Set(['turn', 'script', 'check']);
const ONCE_KINDS = new Set(['integrate', 'save', 'gather']);

export function checkRun(input: OracleInput): OracleReport {
  const v: Violation[] = [];
  const bad = (invariant: Invariant, seq: number | undefined, message: string) => v.push({ invariant, ...(seq !== undefined ? { seq } : {}), message });
  const words = input.platformWords ?? PLATFORM_WORDS;
  const plan = input.plan;
  const definition = input.definition === undefined ? undefined : readDefinition(input.definition);
  const defText = definition ? JSON.stringify(definition) : '';

  const statuses = new Map<string, Status>();
  const attempts = new Map<string, number>();
  const scopeWf = new Map<string, string>();
  const effects = new Map<string, { input: EffectInput; inst?: string; done?: boolean; abandoned?: boolean; started?: boolean; delivered?: boolean; seq: number }>();
  const inFlight = new Set<string>();
  const items = new Map<string, { inst: string; kind: string; answers: string[]; commentOn: string[]; answered?: string; expired?: boolean }>();
  /** Port each gate/check instance took last: an answer, or a check's verdict. */
  const taken = new Map<string, string>();
  /** What may explain the next new attempt / a resumed session / work after a halt, per instance. */
  const licence = new Map<string, Set<Licence>>();
  /** Who holds a place in each group (SlotTaken until SlotGiven). */
  const holders = new Map<string, Set<string>>();
  const groupMax = new Map<string, number>();
  const jumpedTo = new Set<string>();
  /** Bumps when an instance does new work, so saving or merging it again is not a repeat. */
  const epoch = new Map<string, number>();
  const loopFrom = new Map<string, string>();
  const expire = (inst: string) => {
    for (const it of items.values()) if (it.inst === inst && it.answered === undefined) it.expired = true;
  };
  /** Whether an item or copy belongs to a `join: first` group. */
  const joinFirst = (inst: string): boolean => {
    const p = parseInstId(inst);
    const owner = p?.n !== undefined ? ownerId(inst) : (() => {
      // an instance inside a copy: the copy's block
      const segs = p?.scope.split('/') ?? [];
      const tail = segs.length > 1 ? segs[segs.length - 1] : undefined;
      const block = tail !== undefined ? /^(.+)#[0-9]+$/.exec(tail)?.[1] : undefined;
      return block !== undefined ? `${segs.slice(0, -1).join('/')}:${block}` : undefined;
    })();
    const st = owner ? stepOf(owner) : undefined;
    return (st?.kind === 'agent' && st.items?.first === true) || (st?.kind === 'workflow' && st.copies?.first === true);
  };
  const release = (inst: string) => {
    for (const g of holders.values()) g.delete(inst);
  };
  const haltedAt = new Map<string, number>();
  /** The loop each instance's last halt was out of, if any (a Retry on it grants one more way back). */
  const lastHaltLoop = new Map<string, string>();
  const loops = new Map<string, { count: number; granted: number }>();
  const onceDone = new Set<string>();
  const turnsDone = new Map<string, number>();
  let started = false;
  let ended: string | undefined;
  let stopped = false;
  /** Steps a continued run carries from the run it continues (RunStarted.continues.carry). */
  let carry = new Set<string>();
  /** Instances whose started turn or script was lost in a crash: never redone without Retry (D6). */
  const noRedo = new Set<string>();
  /** Notes sent between agents, once per sender, receiver and version (ADR-0019). */
  const notesSent = new Set<string>();
  /** Deliveries a worker made and no MessageDelivered/MessageDropped has reported yet. */
  const deliveries = new Map<string, number>();
  /** Messages sent to each instance that no MessageNotTaken has answered yet. */
  const unanswered = new Map<string, number>();
  let lastAt = -Infinity;
  let rootScope: string | undefined;

  const grant = (inst: string, why: Licence) => {
    const s = licence.get(inst) ?? new Set<Licence>();
    s.add(why);
    licence.set(inst, s);
  };
  const stepOf = (inst: string): PlanStep | undefined => {
    const p = parseInstId(inst);
    if (!p) return undefined;
    const wf = scopeWf.get(p.scope);
    return wf ? plan.workflows[wf]?.steps[p.step] : undefined;
  };
  const setStatus = (inst: string, to: Status, seq: number, legalFrom: Status[] | 'any') => {
    const from = statuses.get(inst) ?? 'pending';
    if (legalFrom !== 'any' && !legalFrom.includes(from)) bad('honest-status', seq, `${inst} went from ${from} to ${to}`);
    statuses.set(inst, to);
  };

  // order of connections, per workflow, from the definition
  const incoming = new Map<string, Map<string, DefinitionConnection[]>>();
  if (definition) {
    for (const w of definition.workflows) {
      const m = new Map<string, DefinitionConnection[]>();
      const kindOf = new Map(w.steps.map((s) => [s.id, s.kind]));
      for (const c of w.connections) {
        if (c.kind === 'loop' || c.kind === 'message') continue;
        if (kindOf.get(c.from.step) === 'trigger') continue;
        m.set(c.to.step, [...(m.get(c.to.step) ?? []), c]);
      }
      incoming.set(w.id, m);
    }
  }
  const kindIn = (wf: string, step: string) => plan.workflows[wf]?.steps[step]?.kind;

  for (let i = 0; i < input.events.length; i++) {
    const raw = input.events[i];
    const e = asEvent(raw);
    if (!e) {
      for (const p of shapeProblems(raw)) bad('log', claimedSeq(raw), p);
      continue;
    }
    const seq = e.seq;
    if (seq !== i + 1) bad('log', seq, `seq should be ${i + 1}, is ${seq} (gap-free from 1)`);
    const at = Date.parse(e.at);
    if (at < lastAt) bad('log', seq, 'time went backwards');
    lastAt = Math.max(lastAt, at);
    if (ended !== undefined) bad('log', seq, `${e.type} after RunEnded`);
    if (!started && e.type !== 'RunStarted') bad('log', seq, `${e.type} before RunStarted`);

    const inst = instOf(e);
    if (inst !== undefined) {
      const p = parseInstId(inst);
      if (!p) bad('identity', seq, `"${inst}" is not an instance id (<scope>:<step>[#n])`);
      else if (!scopeWf.has(p.scope)) bad('identity', seq, `${inst} is in scope ${p.scope}, which was never opened`);
      else if (!stepOf(inst)) bad('fidelity', seq, `${inst}: step ${p.step} is not in workflow ${scopeWf.get(p.scope)}`);
    }

    switch (e.type) {
      case 'RunStarted': {
        if (started) bad('log', seq, 'a second RunStarted');
        started = true;
        rootScope = e.workflow;
        if (!plan.workflows[rootScope]) bad('fidelity', seq, `the run starts ${rootScope}, which the plan does not have`);
        carry = new Set(e.continues?.carry ?? []);
        // the root scope is the workflow id; an engine may also open it with ScopeOpened
        scopeWf.set(rootScope, rootScope);
        break;
      }
      case 'ScopeOpened': {
        const scope = e.scope;
        const wf = e.workflow;
        if (!isScopeId(scope)) bad('identity', seq, `"${scope}" is not a scope id`);
        if (!plan.workflows[wf]) bad('fidelity', seq, `scope ${scope} runs ${wf}, which the plan does not have`);
        const opener = openerId(scope);
        if (opener) {
          const blockInst = ownerId(opener);
          const p = parseInstId(blockInst);
          if (!p || !scopeWf.has(p.scope)) bad('identity', seq, `scope ${scope} opened inside a scope never opened`);
          else {
            const st = stepOf(blockInst);
            if (st && st.kind !== 'workflow') bad('fidelity', seq, `scope ${scope} is opened by ${st.kind} step ${p.step}, not a workflow block`);
            if (st && st.kind === 'workflow' && st.workflow !== wf) bad('fidelity', seq, `scope ${scope} runs ${wf}; its block names ${st.workflow}`);
          }
        } else if (scope !== rootScope) bad('identity', seq, `a second root scope ${scope}`);
        // a scope that runs again starts its loops' counts again
        if (scopeWf.has(scope)) for (const k of [...loops.keys()]) if (k.startsWith(`${scope}|`)) loops.delete(k);
        scopeWf.set(scope, wf);
        break;
      }
      case 'InstanceReady': {
        if (!inst) break;
        const a = e.attempt;
        const before = attempts.get(inst);
        const lic = new Set([...(licence.get(inst) ?? []), ...(licence.get(ownerId(inst)) ?? [])]);
        if (before !== undefined && a > before) {
          if (!lic.has('loop') && !lic.has('retry')) bad('no-invention', seq, `${inst} started try ${a} with no loop or Retry sending it back`);
        }
        if (before !== undefined && a < before) bad('honest-status', seq, `${inst} try went back from ${before} to ${a}`);
        attempts.set(inst, a);
        licence.delete(inst);
        // ADR-0063: a step that keeps its session goes on in it on the try a loop sent back, told what the loop carries
        const kept = stepOf(inst);
        if (lic.has('loop') && kept?.kind === 'agent' && kept.session === 'keep') grant(inst, 'loop');
        setStatus(inst, 'ready', seq, ['pending', 'ready', 'done', 'skipped']);
        // order (I5): every earlier stage of its scope is done or skipped, unless a jump sent the run here
        const p = parseInstId(inst);
        const wf = p ? scopeWf.get(p.scope) : undefined;
        const jumped = jumpedTo.has(inst);
        if (p && wf && p.n === undefined && !jumped) {
          const stages = plan.workflows[wf]?.stages ?? [];
          const at = stages.findIndex((st) => st.includes(p.step));
          if (at > 0)
            for (const st of stages.slice(1, at))
              for (const step of st) {
                const s = statuses.get(`${p.scope}:${step}`);
                if (s !== 'done' && s !== 'skipped') bad('fidelity', seq, `${inst} started while ${p.scope}:${step} of an earlier stage is ${s ?? 'pending'}`);
              }
        }
        jumpedTo.delete(inst);
        // and every source of its connections finished, by the port it took
        if (p && wf && !jumped) {
          for (const c of incoming.get(wf)?.get(p.step) ?? []) {
            const src = `${p.scope}:${c.from.step}`;
            const k = kindIn(wf, c.from.step);
            const took = taken.get(src);
            if ((k === 'gate' || k === 'check') && c.from.port && took !== undefined && took !== c.from.port) bad('fidelity', seq, `${inst} started from ${src}'s "${c.from.port}", but it took "${took}"`);
          }
        }
        break;
      }
      case 'WaitingForSlot':
        if (inst) setStatus(inst, 'waiting-slot', seq, ['ready', 'waiting-slot', 'waiting-person']);
        groupMax.set(e.group, e.max);
        break;
      case 'SlotTaken': {
        // a copy that gave its place back while it waited on the person takes one again when it goes on
        if (inst) setStatus(inst, 'working', seq, ['ready', 'waiting-slot', 'working', 'waiting-person']);
        const g = holders.get(e.group) ?? new Set<string>();
        if (inst && g.has(inst)) bad('honest-status', seq, `${inst} takes a place in ${e.group} it already holds`);
        if (inst) g.add(inst);
        holders.set(e.group, g);
        const max = groupMax.get(e.group) ?? limitOf(e.group);
        if (max !== undefined && g.size > max) bad('limits', seq, `${g.size} hold a place in ${e.group}; its limit is ${max}`);
        break;
      }
      case 'SlotGiven':
        if (inst && holders.get(e.group)?.delete(inst) !== true) bad('honest-status', seq, `${inst} gives up a place in ${e.group} it does not hold`);
        // engine-spec, Places: SlotGiven is only for a copy whose work all waits on the person
        if (inst && (statuses.get(inst) === 'working' || statuses.get(inst) === 'ready')) statuses.set(inst, 'waiting-person');
        break;
      case 'EffectRequested': {
        const id = e.id;
        const inp = e.input;
        if (effects.has(id)) bad('exactly-once', seq, `effect ${id} asked twice`);
        if (stopped) bad('no-invention', seq, `effect ${id} (${inp.kind}) asked while the run is stopped`);
        const target = inst ?? ('inst' in inp ? inp.inst : undefined);
        effects.set(id, { input: inp, ...(target ? { inst: target } : {}), seq });
        inFlight.add(id);
        const kind = inp.kind;
        if (target && WORKING_KINDS.has(kind)) {
          const s = statuses.get(target) ?? 'pending';
          if (s === 'halted') bad('no-invention', seq, `${target} is halted, yet ${kind} was started for it without Retry`);
          if (s === 'done' || s === 'skipped' || s === 'pending') bad('honest-status', seq, `${kind} started for ${target} while it is ${s}`);
          if (s === 'waiting-slot') bad('limits', seq, `${target} works while it waits for a slot`);
          if (noRedo.has(target) && (kind === 'turn' || kind === 'script')) bad('no-invention', seq, `${target}'s ${kind} had started when the engine went down, and was started again without Retry (D6)`);
        }
        // any effect for a ready instance puts it to work (spec §3: ready ──EffectRequested──▶ working)
        if (target && (statuses.get(target) === 'ready' || (statuses.get(target) === 'waiting-person' && WORKING_KINDS.has(kind)))) statuses.set(target, 'working');
        if (target && inp.kind === 'turn') {
          const step = stepOf(target);
          if (step && step.kind !== 'agent' && step.kind !== 'workflow') bad('fidelity', seq, `an agent turn for ${target}, a ${step.kind} step`);
          if (step?.kind === 'agent' && inp.agent !== step.agent) bad('fidelity', seq, `${target} runs agent ${inp.agent}; the definition names ${step.agent}`);
          const prompt = `${inp.prompt}\n${inp.say ?? ''}`;
          for (const w of words) if (w.test(prompt) && !w.test(defText)) bad('generic', seq, `the prompt to ${target} has the platform's words: ${String(w)}`);
          if (step?.kind === 'agent' && inp.fresh && !briefMatches(step.brief.text, inp.prompt)) bad('fidelity', seq, `${target}'s first message is not its defined brief`);
          const lic = licence.get(target);
          if (!inp.fresh && !lic?.size) bad('no-invention', seq, `${target}'s session was told something no person, loop or Retry said`);
          const tries = attempts.get(target) ?? 0;
          if (inp.fresh && (turnsDone.get(`${target}|${tries}`) ?? 0) > 0 && !lic?.size) bad('no-invention', seq, `${target} try ${tries} got a new session again with nothing asking for it`);
          licence.delete(target);
        }
        if (target && inp.kind === 'script') {
          const step = stepOf(target);
          if (step && (step.kind === 'script' || step.kind === 'check') && inp.script !== step.script) bad('fidelity', seq, `${target} runs script ${inp.script}; the definition names ${step.script}`);
        }
        if (target && ONCE_KINDS.has(kind)) {
          const key = `${kind}|${target}|${epoch.get(target) ?? 0}|${JSON.stringify(inp)}`;
          if (onceDone.has(key)) bad('exactly-once', seq, `${kind} for ${target} asked again after it was done`);
        }
        break;
      }
      case 'EffectDone':
      case 'EffectFailed': {
        const id = e.id;
        const ef = effects.get(id);
        if (!ef) {
          bad('exactly-once', seq, `a result for effect ${id}, which nobody asked for`);
          break;
        }
        if (ef.done) bad('exactly-once', seq, `a second result for effect ${id}`);
        if (ef.abandoned) bad('exactly-once', seq, `a result for effect ${id}, which was given up at a stop or restart`);
        if ((ef.input.kind === 'turn' || ef.input.kind === 'script') && ef.started !== true) bad('exactly-once', seq, `a result for ${ef.input.kind} ${id}, which was never recorded as started (I15)`);
        ef.done = true;
        if (e.type === 'EffectDone' && e.result.kind === 'deliver' && ef.input.kind === 'deliver') {
          const k = `${ef.input.inst}|${ef.input.to}|${ef.input.file}|${e.result.delivered ? 'yes' : 'no'}`;
          deliveries.set(k, (deliveries.get(k) ?? 0) + 1);
        }
        inFlight.delete(id);
        if (e.type === 'EffectDone') {
          const r = e.result;
          if (r.kind !== ef.input.kind) bad('exactly-once', seq, `effect ${id} asked ${ef.input.kind}, answered ${r.kind}`);
          const kind = ef.input.kind;
          const passed = r.kind === 'check' || r.kind === 'script' ? r.passed : undefined;
          if (ef.inst && ONCE_KINDS.has(kind)) onceDone.add(`${kind}|${ef.inst}|${epoch.get(ef.inst) ?? 0}|${JSON.stringify(ef.input)}`);
          // new work (a turn) makes a new save, integrate or gather legitimate
          if (ef.inst && kind === 'turn') epoch.set(ef.inst, (epoch.get(ef.inst) ?? 0) + 1);
          if (ef.inst && kind === 'turn') {
            const key = `${ef.inst}|${attempts.get(ef.inst) ?? 0}`;
            turnsDone.set(key, (turnsDone.get(key) ?? 0) + 1);
          }
          // a failed check of an agent's work goes back to that agent: the workflow says so
          if (ef.inst && kind === 'check' && passed === false) grant(ef.inst, 'check');
          if (ef.inst && passed !== undefined) {
            const st = stepOf(ef.inst);
            if (st?.kind === 'check' || st?.kind === 'script') taken.set(ef.inst, passed ? 'pass' : 'fail');
          }
        }
        break;
      }
      case 'AskedPerson': {
        const item = e.item;
        const prev = items.get(item);
        if (prev && prev.answered === undefined) bad('honest-status', seq, `item ${item} asked again while still open`);
        items.set(item, { inst: e.inst, kind: e.kind, answers: e.answers, commentOn: e.commentOn });
        setStatus(e.inst, 'waiting-person', seq, ['ready', 'working', 'waiting-person', 'waiting-slot']);
        release(e.inst);
        if (e.kind === 'gate') {
          const st = stepOf(e.inst);
          if (st && st.kind !== 'gate') bad('fidelity', seq, `a gate question for ${e.inst}, a ${st.kind} step`);
          if (st?.kind === 'gate') {
            const want = [...st.answers].sort().join(',');
            const got = [...e.answers].sort().join(',');
            if (want !== got) bad('fidelity', seq, `gate ${e.inst} offers ${got}; the definition says ${want}`);
          }
        }
        break;
      }
      case 'Answered': {
        const item = e.item;
        const it = items.get(item);
        if (!it) {
          bad('honest-status', seq, `an answer to ${item}, which nobody asked`);
          break;
        }
        if (it.expired) bad('honest-status', seq, `${item} was answered after its step no longer needed it (it should have been refused)`);
        else if (it.answered !== undefined) bad('exactly-once', seq, `${item} answered twice`);
        if (it.kind === 'gate' && !it.answers.includes(e.answer)) bad('fidelity', seq, `"${e.answer}" is not an answer of gate ${it.inst}`);
        if (it.commentOn.includes(e.answer) && !(e.comment ?? '').trim()) bad('fidelity', seq, `"${e.answer}" needs a comment, none given`);
        it.answered = e.answer;
        if (it.kind === 'gate') taken.set(it.inst, e.answer);
        grant(it.inst, 'answer');
        if (statuses.get(it.inst) === 'waiting-person') statuses.set(it.inst, 'ready');
        break;
      }
      case 'InstanceDone':
        if (inst) {
          setStatus(inst, 'done', seq, ['ready', 'working', 'waiting-person', 'waiting-slot']);
          release(inst);
          expire(inst);
          epoch.set(inst, (epoch.get(inst) ?? 0) + 1);
        }
        break;
      case 'StepSkipped':
        if (inst) {
          // only the person moves what waits on them (I9), except a join-first block that no longer
          // needs it; its questions then expire (I11)
          const was = statuses.get(inst);
          if ((was === 'waiting-person' || was === 'halted') && !joinFirst(inst)) bad('no-invention', seq, `${inst} waited on the person (${was}) and was skipped without them`);
          setStatus(inst, 'skipped', seq, ['pending', 'skipped', 'ready', 'waiting-slot', 'waiting-person', 'halted']);
          release(inst);
          expire(inst);
        }
        break;
      case 'LoopWentBack': {
        const key = e.loop;
        const l = loops.get(key) ?? { count: 0, granted: 0 };
        loopFrom.set(key, e.from);
        l.count++;
        if (e.count !== l.count) bad('honest-status', seq, `loop ${key} says try ${e.count}, it is the ${l.count}th time back`);
        if (l.count > e.max) bad('fidelity', seq, `loop ${key} went back ${l.count} times; it may go ${e.max}`);
        loops.set(key, l);
        // every other loop sent from a step this one resets starts its count again
        const reset = new Set([...e.resets, e.to]);
        for (const [k, from] of loopFrom) if (k !== key && reset.has(from)) loops.delete(k);
        for (const r of [...e.resets, e.to]) {
          const rp = parseInstId(r);
          if (!rp) {
            bad('identity', seq, `loop ${key} resets "${r}", not an instance id`);
            continue;
          }
          grant(r, 'loop');
          noRedo.delete(r);
          // its items and anything inside a scope it opened start over too
          const opened = `${rp.scope}/${rp.step}`;
          for (const k of [...statuses.keys()])
            if (k === r || ownerId(k) === r || inside(k, opened) || k.startsWith(`${opened}#`)) {
              statuses.set(k, 'pending');
              grant(k, 'loop');
              release(k);
            }
          for (const it of items.values()) if (it.inst === r) it.answered ??= '(reset)';
          taken.delete(r);
        }
        break;
      }
      case 'Jumped':
        for (const s of e.skipped) statuses.set(s, 'skipped');
        jumpedTo.add(e.to);
        grant(e.to, 'loop');
        break;
      case 'Halted':
        if (inst) {
          setStatus(inst, 'halted', seq, ['ready', 'working', 'waiting-person', 'waiting-slot', 'halted', 'pending']);
          release(inst);
          haltedAt.set(inst, seq);
          if (e.loop !== undefined) loops.set(e.loop, loops.get(e.loop) ?? { count: 0, granted: 0 });
        }
        break;
      case 'RetryPressed':
      case 'HaltResumed':
        if (inst) {
          if (statuses.get(inst) !== 'halted') bad('honest-status', seq, `Retry on ${inst}, which is ${statuses.get(inst) ?? 'pending'}, not halted`);
          statuses.set(inst, 'ready');
          grant(inst, 'retry');
          noRedo.delete(inst);
          epoch.set(inst, (epoch.get(inst) ?? 0) + 1);
        }
        break;
      case 'ScopeEnded':
        break;
      case 'Stopped':
      case 'Resumed': {
        stopped = e.type === 'Stopped';
        const crash = e.type === 'Resumed' && e.crash === true;
        // what was in flight is given up; the scheduler may ask for it again, except a turn or a
        // script that had started when the engine went down: its step halts and the person decides (D6)
        for (const id of inFlight) {
          const ef = effects.get(id);
          if (!ef) continue; // in flight only after it was asked: always present
          ef.abandoned = true;
          if (!ef.inst) continue;
          if (crash && ef.started === true && (ef.input.kind === 'turn' || ef.input.kind === 'script')) noRedo.add(ef.inst);
          else grant(ef.inst, 'resume');
        }
        inFlight.clear();
        break;
      }
      case 'EffectWaiting':
        // ADR-0061: an effect waits for room on the machine before it starts, never after
        if (!effects.has(e.id)) bad('exactly-once', seq, `effect ${e.id} waits, but nobody asked for it`);
        break;
      case 'EffectStarted': {
        const ef = effects.get(e.id);
        if (!ef) {
          bad('exactly-once', seq, `effect ${e.id} started, but nobody asked for it`);
          break;
        }
        if (ef.input.kind !== 'turn' && ef.input.kind !== 'script') bad('honest-status', seq, `${ef.input.kind} effect ${e.id} recorded as started; only a turn or a script is (D6)`);
        if (ef.started === true) bad('exactly-once', seq, `effect ${e.id} started twice`);
        if (ef.done === true || ef.abandoned === true) bad('exactly-once', seq, `effect ${e.id} started after it was ${ef.done === true ? 'answered' : 'given up'}`);
        ef.started = true;
        break;
      }
      case 'Cancelled':
        if (inst) {
          // only join: first stops one that began; it and everything inside it stop at once
          if (!joinFirst(inst)) bad('no-invention', seq, `${inst} was cancelled, but only join: first cancels`);
          setStatus(inst, 'cancelled', seq, ['ready', 'waiting-slot', 'working', 'waiting-person', 'halted']);
          const p = parseInstId(inst);
          const opened = p ? `${p.scope}/${p.step}${p.n !== undefined ? `#${String(p.n)}` : ''}` : inst;
          const gone = new Set([inst, ...[...statuses.keys()].filter((k) => inside(k, opened))]);
          for (const k of gone) {
            const was = statuses.get(k);
            if (was !== 'done' && was !== 'skipped') statuses.set(k, 'cancelled');
            release(k);
            expire(k);
          }
          for (const id of [...inFlight]) {
            const ef = effects.get(id);
            if (ef?.inst !== undefined && gone.has(ef.inst)) {
              ef.abandoned = true;
              inFlight.delete(id);
            }
          }
        }
        break;
      case 'InstanceCarried':
        if (inst) {
          // a continued run does not redo a step it carries: only the steps it named, as done there
          if (!carry.has(inst)) bad('fidelity', seq, `${inst} was carried from ${e.run}, but the start did not name it to carry`);
          setStatus(inst, 'done', seq, ['pending', 'ready']);
        }
        break;
      case 'MessageDelivered':
      case 'MessageDropped':
        if (inst) {
          const st = stepOf(inst);
          const to = parseInstId(e.to);
          if (st?.kind !== 'agent' || !(st.sends ?? []).some((m) => m.to === to?.step)) bad('fidelity', seq, `${inst} sent a note to ${e.to}; its step sends none there`);
          const once = `${inst}|${e.to}|${e.hash}`;
          if (notesSent.has(once)) bad('exactly-once', seq, `${inst}'s note to ${e.to} (version ${e.hash}) was sent twice`);
          notesSent.add(once);
          // delivered only through a worker that said so; a drop needs no worker when the receiver was not working
          const k = `${inst}|${e.to}|${e.file}|${e.type === 'MessageDelivered' ? 'yes' : 'no'}`;
          const n = deliveries.get(k) ?? 0;
          if (e.type === 'MessageDelivered' && n === 0) bad('honest-status', seq, `${inst}'s note to ${e.to} is reported delivered, but no worker delivered it`);
          if (n > 0) deliveries.set(k, n - 1);
        }
        break;
      // ADR-0051 amendment 2: the run's own halt and its way on name no step (anything after the end is a 'log' fault above)
      case 'RunHalted':
      case 'RunHaltResumed':
        break;
      case 'RunControlled':
        // ADR-0060: a control paces a live run; an ended run has nothing left to pace
        if (ended !== undefined) bad('honest-status', seq, 'a run control after the run ended');
        break;
      case 'WorkCommitted':
        // a person's commit of an ended run's work: a fact about its branch, after the end only
        if (ended === undefined) bad('honest-status', seq, 'a commit of the work of a run that has not ended');
        break;
      case 'RunEnded':
        ended = e.result;
        break;
      case 'RunFaulted':
        // the engine says it broke one of its own rules: that is never a correct run
        bad('honest-status', seq, `the engine faulted: ${e.why}`);
        ended = 'faulted';
        break;
      case 'EffectProgress':
        break;
      case 'Messaged':
        // words go only to work in flight (engine-spec §5 `message`), and none is in flight while stopped
        if (inst) {
          if (stopped) bad('honest-status', seq, `words were sent to ${inst} while the run is stopped`);
          else if (statuses.get(inst) !== 'working') bad('honest-status', seq, `words were sent to ${inst}, which is ${statuses.get(inst) ?? 'pending'}, not working`);
          unanswered.set(inst, (unanswered.get(inst) ?? 0) + 1);
        }
        break;
      case 'MessageNotTaken':
        // says one message was not taken: there must be one, and it is said once
        if (inst) {
          const open = unanswered.get(inst) ?? 0;
          if (open === 0) bad('exactly-once', seq, `${inst}: a message was "not taken", but none was sent to it`);
          else unanswered.set(inst, open - 1);
        }
        break;
    }

    // a Retry on a halt of a loop out of tries buys exactly one more way back
    if (e.type === 'RetryPressed' || e.type === 'HaltResumed') {
      const haltLoop = lastHaltLoop.get(e.inst);
      if (haltLoop !== undefined) {
        const l = loops.get(haltLoop) ?? { count: 0, granted: 0 };
        // Retry on a loop out of tries starts its count again: one more way back (LoopWentBack count 1)
        l.count = 0;
        l.granted++;
        loops.set(haltLoop, l);
      }
    }
    if (e.type === 'Halted') {
      if (e.loop !== undefined) lastHaltLoop.set(e.inst, e.loop);
      else lastHaltLoop.delete(e.inst);
    }

    // limits: at no moment more busy members of a fan-out than its limit
    if (e.type === 'EffectRequested' || e.type === 'SlotTaken') checkLimits(seq);
  }

  /** A group's limit from the plan, when the group is named by the instance that owns it. */
  function limitOf(group: string): number | undefined {
    const st = parseInstId(group) ? stepOf(group) : undefined;
    return st?.kind === 'agent' ? st.items?.max : st?.kind === 'workflow' ? st.copies?.max : undefined;
  }

  function checkLimits(seq: number): void {
    const busy = new Map<string, Set<string>>();
    for (const id of inFlight) {
      const ef = effects.get(id);
      if (!ef?.inst || !WORKING_KINDS.has(ef.input.kind)) continue;
      // an item of a step: …:step#n; a copy: anything inside scope …/block#n
      const p = parseInstId(ef.inst);
      if (!p) continue;
      if (p.n !== undefined) add(busy, `${p.scope}:${p.step}`, String(p.n));
      const segs = p.scope.split('/');
      for (let k = 1; k < segs.length; k++) {
        const m = /^(.+)#([0-9]+)$/.exec(segs[k] ?? '');
        const block = m?.[1];
        const n = m?.[2];
        if (block !== undefined && n !== undefined) add(busy, `${segs.slice(0, k).join('/')}:${block}`, n);
      }
    }
    for (const [owner, members] of busy) {
      const st = stepOf(owner);
      const max = st?.kind === 'agent' ? st.items?.max : st?.kind === 'workflow' ? st.copies?.max : undefined;
      if (max !== undefined && members.size > max) bad('limits', seq, `${members.size} of ${owner} work at once; its limit is ${max}`);
    }
  }

  const open = { inFlight: inFlight.size, asked: [...items.values()].filter((x) => x.answered === undefined && !x.expired).length, halted: [...statuses.values()].filter((x) => x === 'halted').length };
  return { violations: v, statuses, attempts, open, ...(ended !== undefined ? { ended } : {}) };
}

/** The instance an event is about, when it names one. */
function instOf(e: EngineEvent): string | undefined {
  return 'inst' in e ? e.inst : undefined;
}

function add(m: Map<string, Set<string>>, k: string, x: string): void {
  const s = m.get(k) ?? new Set<string>();
  s.add(x);
  m.set(k, s);
}

/** Whether a prompt is the brief with its placeholders ({run}, {item}, {attempt}, {param:x}, …) filled in. */
export function briefMatches(template: string, prompt: string): boolean {
  const parts = template.split(/\{[A-Za-z][A-Za-z0-9_:-]*\}/);
  const re = new RegExp(parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\n]*?'), 's');
  return re.test(prompt);
}

/** Violations as one readable block for a failing test. */
export function explain(vs: readonly Violation[], max = 12): string {
  return vs
    .slice(0, max)
    .map((x) => `  [${x.invariant}]${x.seq !== undefined ? ` #${x.seq}` : ''} ${x.message}`)
    .join('\n') + (vs.length > max ? `\n  … and ${vs.length - max} more` : '');
}

/**
 * Durability: what a run did, without how it got there (interleaving, crashes, re-asked effects
 * that never finished). A run crashed and resumed must have the same outcome as one that was not.
 */
export function outcomeOf(events: readonly unknown[]): { ended?: string; done: string[]; skipped: string[]; cancelled: string[]; loops: Record<string, number>; answers: Record<string, string> } {
  const done = new Set<string>();
  const skipped = new Set<string>();
  const cancelled = new Set<string>();
  const loops: Record<string, number> = {};
  const answers: Record<string, string> = {};
  let ended: string | undefined;
  // item ids are positions in the log, so a crashed twin names them differently: key by instance
  const itemInst = new Map<string, string>();
  const nth = new Map<string, number>();
  for (const raw of events) {
    const e = asEvent(raw);
    if (!e) continue; // a broken line is the log check's to report
    switch (e.type) {
      case 'AskedPerson':
        itemInst.set(e.item, e.inst);
        break;
      case 'InstanceDone':
      case 'InstanceCarried':
        done.add(e.inst);
        break;
      case 'StepSkipped':
        skipped.add(e.inst);
        break;
      case 'Cancelled':
        cancelled.add(e.inst);
        break;
      case 'LoopWentBack':
        loops[e.loop] = (loops[e.loop] ?? 0) + 1;
        break;
      case 'Answered': {
        const inst = itemInst.get(e.item) ?? e.item;
        const k = (nth.get(inst) ?? 0) + 1;
        nth.set(inst, k);
        answers[`${inst} #${String(k)}`] = e.answer;
        break;
      }
      case 'RunEnded':
        ended = e.result;
        break;
      case 'RunStarted':
      case 'ScopeOpened':
      case 'ScopeEnded':
      case 'InstanceReady':
      case 'WaitingForSlot':
      case 'EffectStarted':
      case 'EffectWaiting':
      case 'MessageDelivered':
      case 'MessageDropped':
      case 'SlotTaken':
      case 'SlotGiven':
      case 'EffectRequested':
      case 'EffectDone':
      case 'EffectFailed':
      case 'EffectProgress':
      case 'Messaged':
      case 'MessageNotTaken':
      case 'Jumped':
      case 'Halted':
      case 'RetryPressed':
      case 'HaltResumed':
      case 'RunHalted':
      case 'RunHaltResumed':
      case 'Stopped':
      case 'Resumed':
      case 'RunFaulted':
      case 'WorkCommitted':
      case 'RunControlled':
        break;
    }
  }
  return { ...(ended !== undefined ? { ended } : {}), done: [...done].sort(), skipped: [...skipped].sort(), cancelled: [...cancelled].sort(), loops, answers };
}
