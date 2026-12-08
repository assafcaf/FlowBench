/** The workers of one run on this machine, as the engine's `Workers`. */
import { readFileSync } from 'node:fs';
import type { EffectInput, EffectResult } from '@flowbench/contracts';
import type { WorkerCtx, Workers } from '@flowbench/engine';
import { runTurn, type TurnRunner } from './agent.js';
import { runScript, scriptEnv, type MachineTools } from './script.js';
import { asError, settle } from './fail.js';
import { RUN_KIT_SH, Workspace, type RunPlace } from './workspace.js';

/** A note, as its sender wrote it, into the live session of the turn `to` is taking now (ADR-0019). */
function deliver(ws: Workspace, takes: ReadonlyMap<string, (text: string) => boolean>, e: Extract<EffectInput, { kind: 'deliver' }>): EffectResult {
  const text = ws.read(e.file, e.cwd);
  if (text === undefined || !text.trim()) return { kind: 'deliver', delivered: false, why: `The note ${e.file} is not there.` };
  const take = takes.get(e.to);
  if (!take) return { kind: 'deliver', delivered: false, why: `${e.to} is not taking words now.` };
  return take(text) ? { kind: 'deliver', delivered: true } : { kind: 'deliver', delivered: false, why: `${e.to}'s turn ended as the note arrived.` };
}

export interface NodeWorkersOptions {
  place: RunPlace;
  runner: TurnRunner;
  /** The programs that run scripts (bash, Python), found by whoever starts the engine. */
  tools: MachineTools;
  /** Variables the run's project gives its scripts, on top of the few passed from the machine (W17). */
  env?: Readonly<Record<string, string>>;
  /** The machine's environment to pass from (default: this process's). */
  machine?: NodeJS.ProcessEnv;
  /** The run kit's text (ADR-0035); default: the one this package ships (RUN_KIT_SH). */
  kit?: string;
  /**
   * ADR-0048 item 6: show the run branch in the person's repository after each move of it (a commit,
   * an integration, the end's reading and the person's commit). A failure fails that effect, named.
   */
  mirror?: () => Promise<void>;
  /** Secrets no agent of the run inherits from the machine, by name (ADR-0048 amendment 5: its push credential, which only git is given). */
  withheld?: readonly string[];
}

/**
 * A worker told to stop does nothing more after the work it was stopped in (FLOW-135): no git
 * reading, no mirror, so nothing it starts outlives the engine's shutdown in the checkout.
 */
function going(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Stopped.');
}

export function nodeWorkers(o: NodeWorkersOptions): Workers & { workspace: Workspace } {
  const ws = new Workspace(o.place);
  const env = scriptEnv(o.machine ?? process.env, o.env);
  // the live sessions that take words now: each turn's own, while it runs (ADR-0019)
  const takes = new Map<string, (text: string) => boolean>();
  const kit = o.kit ?? readFileSync(RUN_KIT_SH, 'utf8');
  // the run kit is put in place before the run's first effect here, and again after a restart (ADR-0035)
  let kitReady = false;
  return {
    workspace: ws,
    perform(e: EffectInput, ctx: WorkerCtx): Promise<EffectResult> {
      // the run was pinned to where it began (RunStarted, finding F3): these workers serve that place only
      if (ctx.pinned.place.base !== o.place.base) {
        return Promise.reject(new Error(`This run began from ${ctx.pinned.place.base}, and the workers here were given a checkout that began from ${o.place.base}.`));
      }
      if (!kitReady) {
        try {
          ws.prepareKit(kit, { repo: ctx.pinned.place.repo, branch: ctx.pinned.place.branch, base: ctx.pinned.place.base, baseRef: ctx.pinned.place.baseRef });
        } catch (err) {
          return Promise.reject(new Error(`Could not put the run kit in place: ${asError(err).message}`, { cause: err }));
        }
        kitReady = true;
      }
      switch (e.kind) {
        case 'turn': {
          const own: WorkerCtx = {
            ...ctx,
            onMessage: (take) => {
              takes.set(e.inst, take);
              ctx.onMessage(take);
            },
          };
          return runTurn(ws, o.runner, e, own, o.withheld)
            .finally(() => takes.delete(e.inst))
            .then(async (r) => {
              // ADR-0049 amendment 2: FlowBench's run files on the branch it worked on are named with its result, so its own step halts
              if (r.kind !== 'turn') return r;
              going(ctx.signal);
              const tracked = await ws.runFiles(e.cwd);
              going(ctx.signal);
              // ADR-0049 amendment 3: the run checkout left on another branch is named with it, so its own step halts
              const off = await ws.offBranch();
              going(ctx.signal);
              // FLOW-133: and the step's own worktree, when it worked in one, read only if not stopped
              const wt = e.cwd !== undefined ? await ws.standsAt(e.cwd) : undefined;
              going(ctx.signal);
              return { ...(tracked === undefined ? r : { ...r, tracked }), head: await ws.head(), ...(off !== undefined ? { offBranch: off } : {}), ...(wt !== undefined ? { worktree: wt } : {}) };
            });
        }
        case 'deliver':
          return settle(() => deliver(ws, takes, e));
        case 'script':
        case 'check':
          return runScript(ws, e, ctx.signal, { env, tools: o.tools }).then(async (r) => {
            // ADR-0059 amendment 1: the run files a script step wrote (its stdout, its report), and where the checkout stands after it
            const wrote = e.kind === 'script' ? [e.stdout, e.report].filter((x): x is string => x !== undefined) : [];
            going(ctx.signal);
            // ADR-0049 amendment 3: a script or check that left the run checkout on another branch says so
            const off = r.kind === 'script' || r.kind === 'check' ? await ws.offBranch() : undefined;
            const offBranch = off !== undefined ? { offBranch: off } : {};
            going(ctx.signal);
            if (r.kind === 'script') return { ...r, ...(wrote.length ? { hashes: ws.hashes(wrote) } : {}), head: await ws.head(), ...offBranch };
            if (r.kind !== 'check') return r;
            // FLOW-133: a check that ran in its step's own worktree says where that worktree stands too
            const wt = e.kind === 'check' && e.cwd !== undefined ? await ws.standsAt(e.cwd) : undefined;
            going(ctx.signal);
            return { ...r, head: await ws.head(), ...offBranch, ...(wt !== undefined ? { worktree: wt } : {}) };
          });
        case 'commit':
        case 'integrate':
        case 'work':
          return ws.perform(e, ctx.signal).then(async (r) => {
            // a mirror skipped at Stop loses nothing: the effect is given up, asked again at Resume, and every later mirror pushes the branch head
            going(ctx.signal);
            if (o.mirror !== undefined) await o.mirror();
            going(ctx.signal);
            // ADR-0059 amendment 1: where the run checkout stands after it
            return r.kind === 'commit' || r.kind === 'integrate' || r.kind === 'work' ? { ...r, head: await ws.head() } : r;
          });
        case 'worktree':
        case 'snapshot':
        case 'files':
        case 'save':
        case 'gather':
        case 'list':
          return ws.perform(e, ctx.signal);
      }
    },
  };
}
