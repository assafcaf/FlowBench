/** Hold one engine run in a test: start it, answer its effects one by one, look at its log. */
import { CALM, MemLog, World, openOf, pinFor, rng, watchOf, settle as settleRun, type Effect, type EffectResult, type EngineRun, type LogEvent, type MakeRun, type Trouble } from '@flowbench/testkit';
import type { RunPlanContract } from '@flowbench/contracts';
import { ofType, paramsOf, type Compiled } from './plans.js';

export interface Held {
  run: EngineRun;
  world: World;
  log: MemLog;
  runId: string;
  events(): LogEvent[];
  settle(): Promise<void>;
  /** Answer waiting effects until none wait, or `until` holds (max `limit` answers). */
  work(until?: (h: Held) => boolean, limit?: number): Promise<void>;
  /** Crash: the engine and its workers go; a new engine opens the same log. */
  crash(): Promise<void>;
  open(): ReturnType<typeof openOf>;
  /** The person resumes the halt `inst` waits on (ADR-0051): by `action` (default retry), with a note for the next turn. */
  resume(inst: string, note?: string, action?: 'retry' | 'continue'): Promise<void>;
}

export async function hold(makeRun: MakeRun, c: Compiled, o: { seed?: number; trouble?: Trouble; items?: [number, number]; override?: (e: Effect, w: World) => EffectResult | Error | undefined; start?: boolean; runId?: string; plan?: RunPlanContract } = {}): Promise<Held> {
  const runId = o.runId ?? 'r1';
  const log = new MemLog();
  const world = new World(rng(o.seed ?? 1), o.trouble ?? CALM, o.items ?? [3, 3], o.override);
  world.watch = watchOf(o.plan ?? c.plan);
  let clock = Date.parse('2026-12-02T09:00:00Z');
  const now = () => new Date((clock += 1000)).toISOString();
  const h: Held = {
    run: makeRun(runId, { log, workers: world.workers, now }),
    world,
    log,
    runId,
    // a snapshot: the store appends in place, and a caller may keep what it read
    events: () => [...(log.runs.get(runId) ?? [])],
    settle: () => settleRun(h.run),
    async work(until, limit = 5000) {
      for (let i = 0; i < limit; i++) {
        if (until?.(h)) return;
        if (!world.step()) return;
        await h.settle();
      }
    },
    async crash() {
      h.run.close();
      world.crash();
      h.run = makeRun(runId, { log, workers: world.workers, now });
      await h.run.open();
      await h.settle();
    },
    open: () => openOf(h.events()),
    resume: (inst, note, action = 'retry') => {
      const halt = openOf(h.events()).halts.find((x) => x.inst === inst)?.halt ?? `no-halt-on-${inst}`;
      return h.run.resumeHalt({ halt, action, ...(note !== undefined ? { note } : {}) });
    },
  };
  await h.run.open();
  if (o.start !== false) {
    const plan = o.plan ?? c.plan;
    await h.run.start({ plan, ...pinFor(plan), versionHash: 'hash-1', version: 1, workflow: c.workflow, inputs: { request: 'Do the thing.' }, params: paramsOf(c.plan) });
    await h.settle();
  }
  return h;
}

/** The effects of a kind (and instance) the engine asked for, in order. */
export function requested<K extends Effect['kind']>(h: Held, kind: K, inst?: RegExp): Array<Extract<LogEvent, { type: 'EffectRequested' }> & { input: Extract<Effect, { kind: K }> }> {
  return ofType(h.events(), 'EffectRequested').filter((e): e is Extract<LogEvent, { type: 'EffectRequested' }> & { input: Extract<Effect, { kind: K }> } => {
    if (e.input.kind !== kind) return false;
    const of = 'inst' in e.input ? e.input.inst : e.inst;
    return inst === undefined || inst.test(of ?? '');
  });
}

/** Run until something waits on the person (an open question or a halt), or the run ends. */
export const untilPerson = (h: Held): boolean => {
  const o = h.open();
  return o.items.length > 0 || o.halted.length > 0 || o.ended !== undefined;
};

/** A ContractError's code, from a rejected command. */
export async function refusal(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string') return e.code;
    return 'thrown-without-code';
  }
}

/** The first of a list, or a failure that names what was expected. */
export function first<T>(list: readonly T[], what: string): T {
  const v = list[0];
  if (v === undefined) throw new Error(`expected ${what}, found none`);
  return v;
}

/** The last of a list, or a failure that names what was expected. */
export function last<T>(list: readonly T[], what: string): T {
  const v = list.at(-1);
  if (v === undefined) throw new Error(`expected ${what}, found none`);
  return v;
}

/** The element at i, or a failure that names what was expected. */
export function nth<T>(list: readonly T[], i: number, what: string): T {
  const v = list[i];
  if (v === undefined) throw new Error(`expected ${what} at ${String(i)}, found none`);
  return v;
}
