/** The workers of one run on this machine, as the engine's `Workers`. */
import type { EffectInput, EffectResult } from '@flowbench/contracts';
import type { WorkerCtx, Workers } from '@flowbench/engine';
import { runTurn, type TurnRunner } from './agent.js';
import { runScript } from './script.js';
import { Workspace, type RunPlace } from './workspace.js';

export function nodeWorkers(place: RunPlace, runner: TurnRunner): Workers & { workspace: Workspace } {
  const ws = new Workspace(place);
  return {
    workspace: ws,
    async perform(e: EffectInput, ctx: WorkerCtx): Promise<EffectResult> {
      if (e.kind === 'turn') return runTurn(ws, runner, e, ctx);
      if (e.kind === 'script' || e.kind === 'check') return runScript(ws, e, ctx.signal);
      const r = ws.perform(e);
      if (!r) throw new Error(`No worker does "${e.kind}".`);
      return r;
    },
  };
}
