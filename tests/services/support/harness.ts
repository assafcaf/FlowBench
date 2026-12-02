/** Hold one engine run in a test: start it, answer its effects one by one, look at its log. */
import { CALM, MemLog, World, openOf, rng, settle as settleRun, type Effect, type EffectResult, type EngineRun, type LogEvent, type MakeRun, type Trouble } from '@flowbench/testkit';
import { paramsOf, type Compiled } from './plans.js';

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
}

export async function hold(makeRun: MakeRun, c: Compiled, o: { seed?: number; trouble?: Trouble; items?: [number, number]; override?: (e: Effect, w: World) => EffectResult | Error | undefined; start?: boolean; runId?: string; plan?: unknown } = {}): Promise<Held> {
  const runId = o.runId ?? 'r1';
  const log = new MemLog();
  const world = new World(rng(o.seed ?? 1), o.trouble ?? CALM, o.items ?? [3, 3], o.override);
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
  };
  await h.run.open();
  if (o.start !== false) {
    await h.run.start({ plan: o.plan ?? c.plan, versionHash: 'hash-1', version: 1, workflow: c.workflow, inputs: { request: 'Do the thing.' }, params: paramsOf(c.plan) });
    await h.settle();
  }
  return h;
}

/** The first effect of a kind (and instance) the engine asked for. */
export const requested = (h: Held, kind: string, inst?: RegExp) =>
  h.events().filter((e) => e.type === 'EffectRequested' && (e.input as Effect).kind === kind && (!inst || inst.test(String((e.input as Effect).inst ?? e.inst))));

/** Run until something waits on the person (an open question or a halt), or the run ends. */
export const untilPerson = (h: Held) => {
  const o = h.open();
  return o.items.length > 0 || o.halted.length > 0 || o.ended !== undefined;
};

/** A ContractError's code, from a rejected command. */
export async function refusal(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code ?? 'thrown-without-code';
  }
}
