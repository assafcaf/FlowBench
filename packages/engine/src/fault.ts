/** Engineering standard R6: an impossible state is a named fault, never a guess. */
import type { RunFilesTracked } from '@flowbench/contracts';

/** Something the engine's own rules say cannot happen did: a bug, reported loudly with what was found. */
export class EngineFault extends Error {
  constructor(
    readonly runId: string,
    message: string,
  ) {
    super(`Engine fault in run ${runId || '(not started)'}: ${message}`);
    this.name = 'EngineFault';
  }
}

/** A value the proven plan or the fold guarantees: present, or an EngineFault naming what was missing. */
export function must<T>(value: T | undefined, runId: string, what: string): T {
  if (value === undefined) throw new EngineFault(runId, `${what} is missing.`);
  return value;
}

/**
 * ADR-0049 amendment 2: a worker stops an effect because a branch of the run tracks FlowBench's run
 * files. The engine records `EffectFailed` with `tracked`, so the step halts naming them and offers
 * to take them off.
 */
export class RunFilesOnBranch extends Error {
  constructor(readonly tracked: RunFilesTracked) {
    super(`FlowBench's run files are committed to ${tracked.branch} (commit ${tracked.commit.slice(0, 7)}: ${tracked.paths.slice(0, 3).join(', ')}${tracked.paths.length > 3 || tracked.more !== undefined ? ', …' : ''}).`);
    this.name = 'RunFilesOnBranch';
  }
}
