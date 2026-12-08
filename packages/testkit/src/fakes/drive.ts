/**
 * Drive one run through the fake world: answer effects in a random order, play the person
 * (answers, Retry, giving up), press Stop and Resume, and crash the engine, all from one seed.
 * The driver reads only the log (never the engine's state), so the same driver judges any
 * engine that keeps the contract.
 */
import { ContractError, type RunPlanContract } from '@flowbench/contracts';
import { rng, type Rng } from '../rng.js';
import { CALM, MemLog, World, settle as settleRun, watchOf, type LogEvent, type MakeRun, type EngineRun, type Trouble } from './world.js';
import { pinFor } from './pin.js';
import { inside, parseInstId } from '../oracle/ids.js';

export interface PersonPolicy {
  /** Pick a gate's answer (default: a random one, approve twice as often). */
  gate?: (q: OpenItem, r: Rng) => { answer: string; comment?: string };
  /** Answer an agent's question (default: a short answer). */
  question?: (q: OpenItem, r: Rng) => string;
  /** Chance the person presses Retry on a halt rather than giving up (default 0.8). */
  retry?: number;
  /** How many Retries in all before the person gives up (default 20). */
  maxRetries?: number;
}

export interface OpenItem {
  item: string;
  inst: string;
  kind: string;
  answers: string[];
  commentOn: string[];
  question: string;
}

export interface DriveOptions {
  seed: number;
  plan: RunPlanContract;
  workflow: string;
  makeRun: MakeRun;
  trouble?: Trouble;
  items?: [number, number];
  /** Stop/Resume and crashes. */
  chaos?: boolean | { stop: number; crash: number };
  person?: PersonPolicy;
  maxMoves?: number;
  params?: Record<string, string>;
  /** Called after every move with the log so far (invariant checks). */
  onMove?: (events: readonly LogEvent[], move: string) => void;
  /** Override a worker answer. */
  override?: World['override'];
  runId?: string;
}

export interface DriveResult {
  events: LogEvent[];
  ended?: string;
  /** Why the drive stopped without an end. */
  left?: 'gave-up' | 'stuck' | 'moves';
  moves: string[];
  world: World;
  log: MemLog;
}

/**
 * What is open in a log: questions not answered, halts not resumed (`halts`: each halted step with its halt's id, `halt<seq>`, ADR-0051),
 * and `runHalt`, the id of the run's own halt not answered (ADR-0051 amendment 2).
 */
export function openOf(events: readonly LogEvent[]): { items: OpenItem[]; halted: string[]; halts: Array<{ inst: string; halt: string }>; runHalt?: string; stopped: boolean; ended?: string } {
  const items = new Map<string, OpenItem>();
  /** Each halted step and the id of its halt. */
  const halted = new Map<string, string>();
  let stopped = false;
  let ended: string | undefined;
  let runHalt: string | undefined;
  const permissionOf = new Map<string, string[]>();
  for (const e of events) {
    switch (e.type) {
      case 'AskedPerson':
        items.set(e.item, { item: e.item, inst: e.inst, kind: e.kind, answers: e.answers, commentOn: e.commentOn, question: e.question });
        break;
      case 'EffectProgress':
        // a permission inside a turn is a question to the person too
        if (e.progress.kind === 'permission') {
          items.set(e.progress.item, { item: e.progress.item, inst: '', kind: 'permission', answers: e.progress.options.map((x) => x.id), commentOn: [], question: e.progress.title });
          permissionOf.set(e.id, [...(permissionOf.get(e.id) ?? []), e.progress.item]);
        }
        break;
      case 'EffectDone':
      case 'EffectFailed':
        // a permission belongs to its turn: when the turn is over, nobody can answer it
        for (const item of permissionOf.get(e.id) ?? []) items.delete(item);
        permissionOf.delete(e.id);
        break;
      case 'Answered':
        items.delete(e.item);
        break;
      case 'Halted':
        halted.set(e.inst, `halt${String(e.seq)}`);
        break;
      case 'RetryPressed':
      case 'HaltResumed':
        halted.delete(e.inst);
        break;
      case 'InstanceDone':
      case 'StepSkipped':
        // a block that no longer needs it lets its question go (I11)
        for (const [k, it] of items) if (it.inst === e.inst) items.delete(k);
        halted.delete(e.inst);
        break;
      case 'Cancelled': {
        // join: first stops it and everything inside it: nothing there waits on the person any more
        const p = parseInstId(e.inst);
        const opened = p ? `${p.scope}/${p.step}${p.n !== undefined ? `#${String(p.n)}` : ''}` : e.inst;
        const gone = (x: string) => x === e.inst || inside(x, opened);
        for (const [k, it] of items) if (gone(it.inst)) items.delete(k);
        for (const h of [...halted.keys()]) if (gone(h)) halted.delete(h);
        break;
      }
      case 'LoopWentBack':
        for (const r of [...e.resets, e.to]) {
          halted.delete(r);
          for (const [k, it] of items) if (it.inst === r || it.inst.startsWith(`${r}#`)) items.delete(k);
        }
        break;
      case 'Stopped':
        stopped = true;
        break;
      case 'Resumed':
        stopped = false;
        break;
      case 'RunEnded':
        ended = e.result;
        runHalt = undefined;
        break;
      case 'RunFaulted':
        ended = 'faulted';
        break;
      case 'RunHalted':
        runHalt = `halt${String(e.seq)}`;
        break;
      case 'RunHaltResumed':
        runHalt = undefined;
        break;
      case 'WorkCommitted':
      case 'RunControlled':
      case 'RunStarted':
      case 'ScopeOpened':
      case 'ScopeEnded':
      case 'InstanceReady':
      case 'WaitingForSlot':
      case 'SlotTaken':
      case 'SlotGiven':
      case 'EffectRequested':
      case 'Messaged':
      case 'MessageNotTaken':
      case 'EffectStarted':
      case 'EffectWaiting':
      case 'InstanceCarried':
      case 'MessageDelivered':
      case 'MessageDropped':
      case 'Jumped':
        break;
    }
  }
  return { items: [...items.values()], halted: [...halted.keys()], halts: [...halted].map(([inst, halt]) => ({ inst, halt })), ...(runHalt !== undefined ? { runHalt } : {}), stopped, ...(ended !== undefined ? { ended } : {}) };
}

export async function drive(o: DriveOptions): Promise<DriveResult> {
  const r = rng(o.seed);
  const runId = o.runId ?? `run-${o.seed}`;
  const log = new MemLog();
  const world = new World(rng(o.seed * 7919 + 1), o.trouble ?? CALM, o.items, o.override);
  world.watch = watchOf(o.plan);
  let clock = Date.parse('2026-12-02T09:00:00Z');
  const now = () => new Date((clock += 1000)).toISOString();
  const chaos = o.chaos === true ? { stop: 0.02, crash: 0.02 } : o.chaos || { stop: 0, crash: 0 };
  const person = o.person ?? {};
  const moves: string[] = [];
  let retries = 0;
  let run: EngineRun = o.makeRun(runId, { log, workers: world.workers, now });
  const events = () => log.runs.get(runId) ?? [];
  const settle = () => settleRun(run);
  const move = (m: string) => {
    moves.push(m);
    o.onMove?.(events(), m);
  };

  await run.open();
  await run.start({ plan: o.plan, ...pinFor(o.plan), versionHash: `hash-${o.seed}`, version: 1, workflow: o.workflow, inputs: { request: 'Do the thing.' }, params: o.params ?? paramsFor(o.plan) });
  await settle();
  move('start');

  const max = o.maxMoves ?? 4000;
  while (moves.length < max) {
    const open = openOf(events());
    if (open.ended !== undefined) return { events: events(), ended: open.ended, moves, world, log };
    const x = r();
    if (open.stopped) {
      await run.resume();
      await settle();
      move('resume');
      continue;
    }
    if (x < chaos.stop) {
      await run.stop();
      await settle();
      move('stop');
      continue;
    }
    if (x < chaos.stop + chaos.crash) {
      run.close();
      world.crash();
      run = o.makeRun(runId, { log, workers: world.workers, now });
      await run.open();
      await settle();
      move('crash');
      continue;
    }
    const can: Array<[string, () => Promise<void>]> = [];
    if (world.pending.some((p) => !p.signal.aborted))
      can.push([
        'effect',
        () => {
          world.step();
          return Promise.resolve();
        },
      ]);
    for (const q of open.items)
      can.push([
        `answer ${q.item}`,
        async () => {
          if (q.kind === 'gate') {
            const a = person.gate?.(q, r) ?? defaultGate(q, r);
            await run.answer({ item: q.item, ...a, by: 'sim' });
          } else if (q.kind === 'permission') {
            await run.answer({ item: q.item, answer: q.answers[0] ?? 'allow', by: 'sim' });
          } else await run.answer({ item: q.item, answer: person.question?.(q, r) ?? 'Take the first one.', by: 'sim' });
        },
      ]);
    for (const h of open.halts)
      can.push([
        `retry ${h.inst}`,
        async () => {
          if (retries >= (person.maxRetries ?? 20) || !r.chance(person.retry ?? 0.8)) throw new GaveUp();
          retries++;
          // with a note where the step that works next takes one (an agent); a script or a block takes none
          try {
            await run.resumeHalt({ halt: h.halt, action: 'retry', note: 'Try again.' });
          } catch (e) {
            if (!(e instanceof ContractError && e.code === 'invalid')) throw e;
            await run.resumeHalt({ halt: h.halt, action: 'retry' });
          }
        },
      ]);
    // the run's own halt (its end could not read the checkout, ADR-0051 amendment 2): Retry, with no note
    const runHalt = open.runHalt;
    if (runHalt !== undefined)
      can.push([
        'retry the run',
        async () => {
          if (retries >= (person.maxRetries ?? 20) || !r.chance(person.retry ?? 0.8)) throw new GaveUp();
          retries++;
          await run.resumeHalt({ halt: runHalt, action: 'retry' });
        },
      ]);
    if (!can.length) return { events: events(), left: 'stuck', moves, world, log };
    const [name, act] = r.pick(can);
    try {
      await act();
    } catch (e) {
      if (e instanceof GaveUp) return { events: events(), left: 'gave-up', moves, world, log };
      throw e;
    }
    await settle();
    move(name);
  }
  return { events: events(), left: 'moves', moves, world, log };
}

class GaveUp extends Error {}

/** A value for every repository value (`{param:<name>}`) the plan names, as Repos would resolve them. */
export function paramsFor(plan: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of JSON.stringify(plan).matchAll(/\{param:([A-Za-z0-9_-]+)\}/g)) {
    const name = m[1];
    if (name !== undefined) out[name] = name === 'test_command' ? 'npm test' : `value-of-${name}`;
  }
  return out;
}

function defaultGate(q: OpenItem, r: Rng): { answer: string; comment?: string } {
  const pool = q.answers.flatMap((a) => (a === 'approve' ? [a, a] : [a]));
  const answer = r.pick(pool.length ? pool : ['approve']);
  return q.commentOn.includes(answer) ? { answer, comment: 'Please fix it: shorter, and name the file.' } : { answer };
}
