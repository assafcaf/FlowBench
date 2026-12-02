/** The workers of one run on this machine, as the engine's `Workers`. */
import type { EffectInput, EffectResult } from '@flowbench/contracts';
import type { WorkerCtx, Workers } from '@flowbench/engine';
import { runTurn, type TurnRunner } from './agent.js';
import { runScript, scriptEnv, type MachineTools } from './script.js';
import { Workspace, type RunPlace } from './workspace.js';

export interface NodeWorkersOptions {
  place: RunPlace;
  runner: TurnRunner;
  /** The programs that run scripts (bash, Python), found by whoever starts the engine. */
  tools: MachineTools;
  /** Variables the run's project gives its scripts, on top of the few passed from the machine (W17). */
  env?: Readonly<Record<string, string>>;
  /** The machine's environment to pass from (default: this process's). */
  machine?: NodeJS.ProcessEnv;
}

export function nodeWorkers(o: NodeWorkersOptions): Workers & { workspace: Workspace } {
  const ws = new Workspace(o.place);
  const env = scriptEnv(o.machine ?? process.env, o.env);
  return {
    workspace: ws,
    perform(e: EffectInput, ctx: WorkerCtx): Promise<EffectResult> {
      // the run was pinned to where it began (RunStarted, finding F3): these workers serve that place only
      if (ctx.pinned.place.base !== o.place.base) {
        return Promise.reject(new Error(`This run began from ${ctx.pinned.place.base}, and the workers here were given a checkout that began from ${o.place.base}.`));
      }
      switch (e.kind) {
        case 'turn':
          return runTurn(ws, o.runner, e, ctx);
        case 'script':
        case 'check':
          return runScript(ws, e, ctx.signal, { env, tools: o.tools });
        case 'commit':
        case 'worktree':
        case 'snapshot':
        case 'files':
        case 'save':
        case 'integrate':
        case 'gather':
        case 'list':
        case 'work':
          return ws.perform(e, ctx.signal);
      }
    },
  };
}
