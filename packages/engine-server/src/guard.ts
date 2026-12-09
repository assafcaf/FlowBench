/**
 * What the engine process puts around every worker (docs/engine-service-spec.md ES17, ES18):
 *
 * - **A deadline per effect.** An agent turn has `turnDeadlineMs`; every other effect
 *   `effectDeadlineMs`. At the deadline the worker is told to stop (its signal aborts) and the
 *   effect fails, naming the deadline, whether or not the worker ever answers.
 * - **Secrets on use.** A turn that names secret params gets their values read from the secret
 *   store when it starts, handed to the runner for that call only, and forgotten when it ends.
 *   Every value read is replaced by `[secret <name>]` in whatever the call reports or answers,
 *   so no secret reaches the log (SE2).
 */
import { stderrEnd, type EffectInput, type EffectResult } from '@flowbench/contracts';
import { CheckoutOffBranch, RunFilesOnBranch, type WorkerCtx, type Workers } from '@flowbench/engine';
import { redact, redactDeep, type SecretSource } from './secrets.js';

/**
 * The secret values of the calls under way, by call (effect id): param name → value. The runner
 * reads its call's values from here; nothing else does.
 */
export class CallSecrets {
  private readonly calls = new Map<string, ReadonlyMap<string, string>>();

  of(call: string): ReadonlyMap<string, string> {
    return this.calls.get(call) ?? new Map<string, string>();
  }

  set(call: string, values: ReadonlyMap<string, string>): void {
    this.calls.set(call, values);
  }

  forget(call: string): void {
    this.calls.delete(call);
  }

  /** How many calls hold values now (a test proves it goes back to 0). */
  get size(): number {
    return this.calls.size;
  }
}

export interface GuardOptions {
  turnDeadlineMs: number;
  effectDeadlineMs: number;
  secrets: SecretSource;
  calls: CallSecrets;
  /** Values the run holds besides its turns' own (ADR-0048 amendment 5: its push credential), by secret name: redacted from everything its workers say. */
  held?: () => ReadonlyMap<string, string>;
}

export class DeadlineError extends Error {
  constructor(kind: string, ms: number) {
    super(`The ${kind} did not answer within ${describe(ms)}, so it was stopped.`);
    this.name = 'DeadlineError';
  }
}

function describe(ms: number): string {
  if (ms % 3_600_000 === 0) return `${String(ms / 3_600_000)} h`;
  if (ms % 60_000 === 0) return `${String(ms / 60_000)} min`;
  return `${String(ms / 1000)} s`;
}

export function guarded(inner: Workers, o: GuardOptions): Workers {
  return {
    async perform(e: EffectInput, ctx: WorkerCtx): Promise<EffectResult> {
      const ms = e.kind === 'turn' ? o.turnDeadlineMs : o.effectDeadlineMs;
      const what = e.kind === 'turn' ? 'agent turn' : `${e.kind} step`;
      // secret values by secret name (for redaction) and by param (for the runner)
      const byName = new Map<string, string>(o.held?.() ?? []);
      const byParam = new Map<string, string>();
      if (e.kind === 'turn') {
        for (const s of e.secrets ?? []) {
          const v = await o.secrets.read(s.secret);
          byName.set(s.secret, v);
          byParam.set(s.param, v);
        }
      }
      o.calls.set(ctx.id, byParam);
      const stop = new AbortController();
      const signal = AbortSignal.any([ctx.signal, stop.signal]);
      const inside: WorkerCtx = {
        ...ctx,
        signal,
        progress: (p) => {
          ctx.progress(redactDeep(p, byName));
        },
        permission: (p) => ctx.permission(redactDeep(p, byName)),
      };
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // the deadline settles first, so a worker that fails at once on the abort cannot hide it
          reject(new DeadlineError(what, ms));
          stop.abort();
        }, ms);
      });
      let failure: Error;
      try {
        const r = await Promise.race([inner.perform(e, inside), late]);
        const clean = redactDeep(r, byName);
        // a mark can be longer than the value it hides, so the redacted stderr may outgrow its bound
        if (clean.kind === 'turn' && clean.stderr !== undefined) return { ...clean, stderr: stderrEnd(clean.stderr, false) };
        return clean;
      } catch (err) {
        // a new Error with no cause, not the original: the original's message, stack and causes
        // may hold a value, so none of them goes on
        // run files on a branch (ADR-0049 amendment 2) carry paths and a commit, a checkout off its branch
        // (amendment 3) branch names and a count, never a value: kept, so the step halts naming them
        failure = err instanceof RunFilesOnBranch || err instanceof CheckoutOffBranch ? err : new Error(redact(err instanceof Error ? err.message : String(err), byName));
      } finally {
        clearTimeout(timer);
        o.calls.forget(ctx.id);
      }
      throw failure;
    },
  };
}
