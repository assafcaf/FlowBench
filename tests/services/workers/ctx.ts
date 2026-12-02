/**
 * A worker context as the engine's runtime gives it (runtime.ts `WorkerCtx`, typed by the contract's
 * Progress), recording what the worker reports; and `perform`, which hands a worker an effect and
 * proves its answer against the contract (checkResult: right shape, same kind) before a test reads it.
 */
import { checkResult, type EffectInput, type EffectResult, type Progress, type RunPlace } from '@flowbench/contracts';

type PermissionAsk = Omit<Extract<Progress, { kind: 'permission' }>, 'kind' | 'item'>;

/** What a run is pinned to (RunStarted, finding F3): the worker proves it serves this before it acts. */
export interface Pinned {
  harness: string;
  place: RunPlace;
}

export interface Ctx {
  runId: string;
  id: string;
  /** Absent: the binding pins the work to the place it made the worker for (the usual case). */
  pinned?: Pinned;
  signal: AbortSignal;
  progress(p: Exclude<Progress, { kind: 'permission' }>): void;
  permission(p: PermissionAsk): Promise<string | undefined>;
  onMessage(take: (text: string) => boolean): void;
}

export interface Recorded {
  ctx: Ctx;
  abort(): void;
  progress: Array<Exclude<Progress, { kind: 'permission' }>>;
  permissions: PermissionAsk[];
  /** Send words to the work in flight, as the person would; false when not taken. */
  say(text: string): boolean;
  /** Resolves with the first progress report that `match` accepts: a signal to act on, never a delay (R8). */
  when(match: (p: Exclude<Progress, { kind: 'permission' }>) => boolean): Promise<void>;
}

export interface Worker {
  perform(effect: EffectInput, ctx: Ctx): Promise<EffectResult>;
}

let n = 0;
export function recorder(o: { choose?: (options: PermissionAsk['options']) => string | undefined; pinned?: Pinned } = {}): Recorded {
  const ac = new AbortController();
  const progress: Recorded['progress'] = [];
  const permissions: Recorded['permissions'] = [];
  const waiting: Array<{ match: (p: Recorded['progress'][number]) => boolean; resolve: () => void }> = [];
  let take: ((t: string) => boolean) | undefined;
  const choose = o.choose ?? ((opts: PermissionAsk['options']) => opts.find((x) => x.kind?.startsWith('allow') === true)?.id ?? opts[0]?.id);
  return {
    ctx: {
      runId: 'run-w',
      id: `e${String(++n)}`,
      ...(o.pinned ? { pinned: o.pinned } : {}),
      signal: ac.signal,
      progress: (p) => {
        progress.push(p);
        for (const w of waiting.splice(0)) if (w.match(p)) w.resolve();
        else waiting.push(w);
      },
      permission: (p) => {
        permissions.push(p);
        return Promise.resolve(choose(p.options));
      },
      onMessage: (t) => {
        take = t;
      },
    },
    abort: () => {
      ac.abort();
    },
    progress,
    permissions,
    say: (t) => take?.(t) ?? false,
    when: (match) =>
      progress.some(match)
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiting.push({ match, resolve });
          }),
  };
}

/** Hand a worker one effect and return its answer, proven against the contract and narrowed to that kind. */
export async function perform<E extends EffectInput>(w: Worker, effect: E, ctx: Ctx): Promise<Extract<EffectResult, { kind: E['kind'] }>> {
  const raw: unknown = await w.perform(effect, ctx);
  const r = checkResult(effect, raw);
  if (!r.ok) throw new Error(`the worker answered a ${effect.kind} effect outside the contract: ${r.error.message}`);
  const v = r.value;
  if (!isKindOf(v, effect)) throw new Error(`the worker answered a ${effect.kind} effect with a ${v.kind} result`);
  return v;
}

/** checkResult already refused a result of another kind; this guard says so to the type checker. */
function isKindOf<E extends EffectInput>(v: EffectResult, e: E): v is Extract<EffectResult, { kind: E['kind'] }> {
  return v.kind === e.kind;
}
