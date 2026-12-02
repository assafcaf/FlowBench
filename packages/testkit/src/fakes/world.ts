/**
 * A fake world for the engine: workers that do effects in memory and a person who answers. Every
 * choice comes from one seed, effects wait in a pool and are answered in a random order (any
 * interleaving of parallel work), and the engine can be crashed and reopened from its log at any
 * point. It talks to the engine only through the shapes the engine's runtime takes (a log store,
 * workers, the five commands), so it works for any engine that keeps that contract.
 */
import type { Rng } from '../rng.js';

/** An event as the log keeps it (engine/1): a body with its seq and time. */
export type LogEvent = { type: string; seq: number; at: string } & Record<string, unknown>;
export type Effect = { kind: string; inst?: string; outputs?: string[]; paths?: string[]; branches?: string[]; prompt?: string; say?: string; fresh?: boolean } & Record<string, unknown>;
export type EffectResult = { kind: string } & Record<string, unknown>;

export interface LogStore {
  load(runId: string): Promise<LogEvent[]>;
  append(runId: string, events: LogEvent[]): Promise<void>;
}

export interface Workers {
  perform(effect: Effect, ctx: { runId: string; id: string; signal: AbortSignal }): Promise<EffectResult>;
}

/** What an engine run must offer the world (packages/engine `Run` has this shape). */
export interface EngineRun {
  open(): Promise<void>;
  start(cmd: { plan: unknown; versionHash: string; version?: number; workflow: string; inputs?: Record<string, string>; params?: Record<string, string> }): Promise<void>;
  answer(cmd: { item: string; answer: string; comment?: string; by?: string }): Promise<void>;
  retry(cmd: { inst: string; note?: string }): Promise<void>;
  stop(): Promise<void>;
  resume(): Promise<void>;
  close(): void;
}

export type MakeRun = (runId: string, deps: { log: LogStore; workers: Workers; now: () => string }) => EngineRun;

/** An append-only log in memory that refuses anything but the next seq, and can fail on purpose. */
export class MemLog implements LogStore {
  runs = new Map<string, LogEvent[]>();
  /** Fail the append that would write this seq (a full disk, a crash while writing). */
  failAt?: number;
  async load(id: string): Promise<LogEvent[]> {
    return structuredClone(this.runs.get(id) ?? []);
  }
  async append(id: string, evs: LogEvent[]): Promise<void> {
    const l = this.runs.get(id) ?? [];
    if (this.failAt !== undefined && evs.some((e) => e.seq >= this.failAt!)) throw new Error('the log could not be written');
    evs.forEach((e, i) => {
      if (e.seq !== l.length + i + 1) throw new Error(`log append out of order: seq ${e.seq} after ${l.length + i}`);
    });
    this.runs.set(id, [...l, ...structuredClone(evs)]);
  }
}

/** How the fake world misbehaves; each a chance in 0..1. */
export interface Trouble {
  /** A turn ends with a question and without its outputs. */
  ask: number;
  /** A turn ends without writing its outputs. */
  missing: number;
  /** A turn stops for another reason than end_turn (max_tokens, refusal). */
  badStop: number;
  /** A check or a check step fails. */
  checkFails: number;
  /** A script step fails. */
  scriptFails: number;
  /** A merge conflicts. */
  conflict: number;
  /** The worker cannot do it at all (EffectFailed). */
  workerFails: number;
  /** A list comes back empty or unreadable. */
  noList: number;
}

export const CALM: Trouble = { ask: 0, missing: 0, badStop: 0, checkFails: 0, scriptFails: 0, conflict: 0, workerFails: 0, noList: 0 };
export const trouble = (t: number): Trouble => ({ ask: t * 0.4, missing: t * 0.3, badStop: t * 0.1, checkFails: t, scriptFails: t * 0.3, conflict: t * 0.3, workerFails: t * 0.05, noList: t * 0.05 });

interface Pending {
  id: string;
  effect: Effect;
  signal: AbortSignal;
  resolve: (r: EffectResult) => void;
  reject: (e: Error) => void;
}

/** Files, branches and calls of the fake world, for assertions. */
export class World {
  files = new Map<string, number>();
  pending: Pending[] = [];
  /** Every effect handed to a worker, in order (including ones later given up). */
  performed: Array<{ id: string; effect: Effect }> = [];
  private version = 0;
  constructor(
    private r: Rng,
    public t: Trouble = CALM,
    /** Items a list holds: [min, max]. */
    public items: [number, number] = [1, 4],
    /** Answer an effect yourself (return undefined to let the world answer). */
    public override?: (e: Effect, w: World) => EffectResult | Error | undefined,
  ) {}

  workers: Workers = {
    perform: (effect, ctx) =>
      new Promise<EffectResult>((resolve, reject) => {
        this.performed.push({ id: ctx.id, effect: structuredClone(effect) });
        this.pending.push({ id: ctx.id, effect, signal: ctx.signal, resolve, reject });
        ctx.signal.addEventListener('abort', () => reject(new Error('stopped')));
      }),
  };

  private hashes(paths: string[] = []): Record<string, string | null> {
    return Object.fromEntries(paths.map((p) => [p, this.files.has(p) ? String(this.files.get(p)) : null]));
  }

  /** What the world answers to an effect. */
  answer(e: Effect): EffectResult | Error {
    const o = this.override?.(e, this);
    if (o) return o;
    const r = this.r;
    if (r.chance(this.t.workerFails)) return new Error('the worker could not do it');
    switch (e.kind) {
      case 'commit':
      case 'files':
        return { kind: e.kind };
      case 'worktree':
        return { kind: 'worktree', dir: `/wt/${e.inst}`, branch: `fb/${e.inst}` };
      case 'snapshot':
        return { kind: 'snapshot', hashes: this.hashes(e.paths) };
      case 'turn': {
        const x = r();
        const t = this.t;
        if (x < t.badStop) return { kind: 'turn', stopReason: r.pick(['max_tokens', 'refusal']), last: '', hashes: this.hashes(e.outputs) };
        if (x < t.badStop + t.ask) return { kind: 'turn', stopReason: 'end_turn', last: 'Which one should I take: the first or the second?', hashes: this.hashes(e.outputs) };
        if (x < t.badStop + t.ask + t.missing) return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: this.hashes(e.outputs) };
        for (const p of e.outputs ?? []) this.files.set(p, ++this.version);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: this.hashes(e.outputs), tokens: { input: 100, output: 20 } };
      }
      case 'check':
        return { kind: 'check', passed: !r.chance(this.t.checkFails), output: 'checked: 3 of 3 lines' };
      case 'script':
        return e.check ? { kind: 'script', passed: !r.chance(this.t.checkFails), output: 'line 1\nline 2', report: 'what failed' } : { kind: 'script', passed: !r.chance(this.t.scriptFails), output: 'ok' };
      case 'list':
        return { kind: 'list', lines: r.chance(this.t.noList) ? null : Array.from({ length: r.int(this.items[0], this.items[1]) }, (_, i) => `- item ${i + 1}`) };
      case 'save':
        return { kind: 'save', branch: `fb/${e.inst}` };
      case 'integrate':
        return r.chance(this.t.conflict) ? { kind: 'integrate', ok: false, branch: e.branches?.[0] ?? 'fb/x', files: ['src/shared.ts'] } : { kind: 'integrate', ok: true };
      case 'gather':
        return { kind: 'gather', ok: true };
      case 'work':
        return { kind: 'work', branch: 'fb/run', commits: 2, dirty: 0 };
      default:
        return new Error(`the fake world does not know effect ${e.kind}`);
    }
  }

  /** Answer one waiting effect, chosen at random (or by `pick`). */
  step(pick?: (p: Pending[]) => Pending | undefined): boolean {
    const live = this.pending.filter((p) => !p.signal.aborted);
    this.pending = live;
    if (!live.length) return false;
    const p = pick?.(live) ?? this.r.pick(live);
    this.pending.splice(this.pending.indexOf(p), 1);
    const a = this.answer(p.effect);
    if (a instanceof Error) p.reject(a);
    else p.resolve(a);
    return true;
  }

  /** The engine went down: whatever workers were doing is lost with it. */
  crash(): void {
    this.pending = [];
  }
}

/** Let the engine finish what it does after a move: wait until the log stops growing. */
export async function quiet(log: MemLog, runId: string, rounds = 200): Promise<void> {
  let last = -1;
  let still = 0;
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setImmediate(r));
    const n = log.runs.get(runId)?.length ?? 0;
    if (n === last && ++still >= 3) return;
    if (n !== last) still = 0;
    last = n;
  }
}
