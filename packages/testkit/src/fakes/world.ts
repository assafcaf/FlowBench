/**
 * A fake world for the engine: workers that do effects in memory and a person who answers. Every
 * choice comes from one seed, effects wait in a pool and are answered in a random order (any
 * interleaving of parallel work), and the engine can be crashed and reopened from its log at any
 * point. It talks to the engine only through the shapes the engine's runtime takes (a log store,
 * workers, the five commands), so it works for any engine that keeps that contract.
 */
import type { EffectInput, EffectResult, EngineEvent, RunPlanContract, StartRunInput } from '@flowbench/contracts';
import type { Rng } from '../rng.js';

/** An event as the log keeps it: the contract's event (engine/1), with its seq and time. */
export type LogEvent = EngineEvent;
/** What the engine asks a worker to do (the contract's EffectInput). */
export type Effect = EffectInput;
export type { EffectResult };

/** The engine's log store, as its runtime takes it. */
export interface LogStore {
  load(runId: string): Promise<LogEvent[]>;
  append(runId: string, events: LogEvent[]): Promise<void>;
}

/** What a fake worker is given with an effect: the part of the runtime's WorkerCtx it reads. */
export interface FakeCtx {
  runId: string;
  id: string;
  signal: AbortSignal;
}

export interface Workers {
  perform(effect: Effect, ctx: FakeCtx): Promise<EffectResult>;
}

/** What an engine run must offer the world (packages/engine `Run` has this shape). */
export interface EngineRun {
  open(): Promise<void>;
  start(cmd: Omit<StartRunInput, 'runId'>): Promise<void>;
  answer(cmd: { item: string; answer: string; comment?: string; by?: string }): Promise<void>;
  resumeHalt(cmd: { halt: string; action: 'retry' | 'continue'; note?: string }): Promise<void>;
  stop(): Promise<void>;
  resume(): Promise<void>;
  close(): void;
  /** Drain the run's queue: every answer already given has been decided on when it resolves. */
  pump(): Promise<void>;
}

export type MakeRun = (runId: string, deps: { log: LogStore; workers: Workers; now: () => string; onError?: (runId: string, error: unknown) => void }) => EngineRun;

/** An append-only log in memory that refuses anything but the next seq, and can fail on purpose. */
export class MemLog implements LogStore {
  runs = new Map<string, LogEvent[]>();
  /** Fail the append that would write this seq (a full disk, a crash while writing). */
  failAt?: number;
  load(id: string): Promise<LogEvent[]> {
    return Promise.resolve(structuredClone(this.runs.get(id) ?? []));
  }
  append(id: string, evs: LogEvent[]): Promise<void> {
    const l = this.runs.get(id) ?? [];
    const failAt = this.failAt;
    if (failAt !== undefined && evs.some((e) => e.seq >= failAt)) return Promise.reject(new Error('the log could not be written'));
    for (const [i, e] of evs.entries()) if (e.seq !== l.length + i + 1) return Promise.reject(new Error(`log append out of order: seq ${String(e.seq)} after ${String(l.length + i)}`));
    // appended in place: copying the whole log on every append made long runs quadratic
    if (!this.runs.has(id)) this.runs.set(id, l);
    l.push(...structuredClone(evs));
    return Promise.resolve();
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
  /** A live session cannot take a note sent to it (ADR-0019). */
  dropMessage: number;
}

/** Which watched paths are a question file or a note (see `World.watch`). */
export interface Watch {
  question(path: string): boolean;
  note(path: string): boolean;
}

/**
 * The question files and notes a plan's agent steps name, as matchers over the paths a turn
 * watches: each `{…}` placeholder (run, item, attempt, a param) stands for one path segment or part
 * of one, the rest must match exactly.
 */
export function watchOf(plan: RunPlanContract): Watch {
  const re = (tpl: string) => new RegExp(`^${tpl.split(/\{[^}]+\}/).map((part) => part.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('[^/]+')}$`);
  const questions: RegExp[] = [];
  const notes: RegExp[] = [];
  for (const wf of Object.values(plan.workflows))
    for (const st of Object.values(wf.steps)) {
      if (st.kind !== 'agent') continue;
      if (st.brief.question !== undefined) questions.push(re(st.brief.question));
      for (const m of st.sends ?? []) notes.push(re(m.file));
    }
  return { question: (p) => questions.some((q) => q.test(p)), note: (p) => notes.some((n) => n.test(p)) };
}

export const CALM: Trouble = { ask: 0, missing: 0, badStop: 0, checkFails: 0, scriptFails: 0, conflict: 0, workerFails: 0, noList: 0, dropMessage: 0 };
export const trouble = (t: number): Trouble => ({ ask: t * 0.4, missing: t * 0.3, badStop: t * 0.1, checkFails: t, scriptFails: t * 0.3, conflict: t * 0.3, workerFails: t * 0.05, noList: t * 0.05, dropMessage: t * 0.1 });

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
  /**
   * Every effect the world carried out, in order: its side effect happened, whether or not the
   * engine lived to record it (design review F4). An effect carried out twice is the same work done
   * twice in the world, which the log alone cannot show.
   */
  carriedOut: Array<{ id: string; effect: Effect }> = [];
  private version = 0;
  constructor(
    private r: Rng,
    public t: Trouble = CALM,
    /** Items a list holds: [min, max]. */
    public items: [number, number] = [1, 4],
    /** Answer an effect yourself (return undefined to let the world answer). */
    public override?: (e: Effect, w: World) => EffectResult | Error | undefined,
  ) {}

  /**
   * Which paths a turn watches are its question file and the notes it sends (decision E3, ADR-0019):
   * the world writes a question file only when its agent asks, and notes with its work. Set from the
   * plan with `watchOf`; with none, every watched path is an output.
   */
  watch: Watch = { question: () => false, note: () => false };

  workers: Workers = {
    perform: (effect, ctx) =>
      new Promise<EffectResult>((resolve, reject) => {
        this.performed.push({ id: ctx.id, effect: structuredClone(effect) });
        this.pending.push({ id: ctx.id, effect, signal: ctx.signal, resolve, reject });
        ctx.signal.addEventListener('abort', () => {
          reject(new Error('stopped'));
        });
      }),
  };

  private hashes(paths: readonly string[]): Record<string, string | null> {
    return Object.fromEntries(paths.map((p) => [p, this.hashOf(p)]));
  }

  private hashOf(p: string): string | null {
    const v = this.files.get(p);
    return v === undefined ? null : String(v);
  }

  /** What the world answers to an effect. */
  answer(e: Effect): EffectResult | Error {
    const o = this.override?.(e, this);
    if (o !== undefined) return o;
    const r = this.r;
    if (r.chance(this.t.workerFails)) return new Error('the worker could not do it');
    switch (e.kind) {
      case 'commit':
      case 'files':
        return { kind: e.kind };
      case 'worktree':
        return { kind: 'worktree', dir: `/wt/${e.inst}-a${String(e.attempt)}`, branch: `fb/${e.inst}-a${String(e.attempt)}` };
      case 'snapshot':
        return { kind: 'snapshot', hashes: this.hashes(e.paths) };
      case 'turn': {
        const x = r();
        const t = this.t;
        const questions = e.outputs.filter((p) => this.watch.question(p));
        const notes = e.outputs.filter((p) => this.watch.note(p));
        const outputs = e.outputs.filter((p) => !questions.includes(p) && !notes.includes(p));
        if (x < t.badStop) return { kind: 'turn', stopReason: r.pick(['max_tokens', 'refusal'] as const), last: '', hashes: this.hashes(e.outputs) };
        // it asks only by writing its question file anew (E3); a step with none cannot ask, and its agent just works
        if (x < t.badStop + t.ask && questions.length) {
          for (const p of questions) this.files.set(p, ++this.version);
          return { kind: 'turn', stopReason: 'end_turn', last: 'Which one should I take: the first or the second?', hashes: this.hashes(e.outputs) };
        }
        if (x < t.badStop + t.ask + t.missing) return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: this.hashes(e.outputs) };
        for (const p of [...outputs, ...notes]) this.files.set(p, ++this.version);
        return { kind: 'turn', stopReason: 'end_turn', last: 'Done.', hashes: this.hashes(e.outputs), tokens: { input: 100, output: 20 } };
      }
      case 'check':
        return { kind: 'check', passed: !r.chance(this.t.checkFails), output: 'checked: 3 of 3 lines' };
      case 'script':
        return e.check ? { kind: 'script', passed: !r.chance(this.t.checkFails), output: 'line 1\nline 2', report: 'what failed' } : { kind: 'script', passed: !r.chance(this.t.scriptFails), output: 'ok' };
      case 'list':
        // as a worker reads it: at most max + 1 lines, enough to say the list is too long (B3)
        return { kind: 'list', lines: r.chance(this.t.noList) ? null : Array.from({ length: Math.min(r.int(this.items[0], this.items[1]), e.max + 1) }, (_, i) => `- item ${String(i + 1)}`) };
      case 'save':
        return { kind: 'save', branch: `fb/${e.inst}` };
      case 'integrate':
        return r.chance(this.t.conflict) ? { kind: 'integrate', ok: false, branch: e.branches[0] ?? 'fb/x', files: ['src/shared.ts'] } : { kind: 'integrate', ok: true };
      case 'gather':
        return { kind: 'gather', ok: true };
      case 'work':
        return { kind: 'work', branch: 'fb/run', commits: 2, dirty: 0 };
      case 'deliver':
        // a live session takes a note, unless the world says it could not (ADR-0019)
        return r.chance(this.t.dropMessage) ? { kind: 'deliver', delivered: false, why: 'The session could not take it.' } : { kind: 'deliver', delivered: true };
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
    else {
      this.carriedOut.push({ id: p.id, effect: structuredClone(p.effect) });
      p.resolve(a);
    }
    return true;
  }

  /** The engine went down: whatever workers were doing is lost with it. */
  crash(): void {
    this.pending = [];
  }
}

/**
 * Let the run take in everything the world already answered, without waiting on time (R8).
 * A fake worker's answer resolves a promise; promise callbacks are microtasks, and the event loop
 * runs all of them before the next macrotask (setImmediate): a guarantee of the language. Then the
 * run's queue is drained.
 */
export async function settle(run: EngineRun): Promise<void> {
  await new Promise<void>((r) => setImmediate(r));
  await run.pump();
}
