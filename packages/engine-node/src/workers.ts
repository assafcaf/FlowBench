/** The workers of one run on this machine, as the engine's `Workers`. */
import type { EffectInput, EffectResult } from '@flowbench/contracts';
import type { WorkerCtx, Workers } from '@flowbench/engine';
import { runTurn, type TurnRunner } from './agent.js';
import { runScript, scriptEnv } from './script.js';
import { Workspace, type RunPlace } from './workspace.js';

export interface NodeWorkersOptions {
  place: RunPlace;
  runner: TurnRunner;
  /** The bash that runs `.sh` scripts: `bash` on PATH, or on Windows Git Bash (never WSL's). Found by whoever starts the engine. */
  bash: string;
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
      switch (e.kind) {
        case 'turn':
          return runTurn(ws, o.runner, e, ctx);
        case 'script':
        case 'check':
          return runScript(ws, e, ctx.signal, { env, bash: o.bash });
        case 'commit':
        case 'worktree':
        case 'snapshot':
        case 'files':
        case 'save':
        case 'integrate':
        case 'gather':
        case 'list':
        case 'work':
          return ws.perform(e);
      }
    },
  };
}
