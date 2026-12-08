/** Engineering standard R6: an impossible state is a named fault, never a guess. */
import type { OffBranch, RunFilesTracked } from '@flowbench/contracts';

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

/**
 * ADR-0049 amendment 3: the words of a checkout of the run left on another branch than its own.
 * `who`: the step whose turn, script or check ended so, in the checkout `folder` names (the run
 * checkout, or its own worktree, FLOW-133); else `folder` says which checkout an effect met so. The
 * other branch is named with the commits it holds, never touched.
 */
export function offBranchWhy(o: OffBranch, who?: string, folder: 'checkout' | 'worktree' = 'checkout'): string {
  const on = o.on ?? 'no branch';
  const head =
    who !== undefined
      ? folder === 'checkout'
        ? `${who} ended with the run checkout on ${on}, not on the run branch ${o.expected}.`
        : `${who} ended with its worktree on ${on}, not on its branch ${o.expected}.`
      : folder === 'checkout'
        ? `The run checkout is on ${on}, not on the run branch ${o.expected}.`
        : `A worktree of the run is on ${on}, not on its branch ${o.expected}.`;
  const n = o.commits ?? 0;
  const held = n > 0 ? ` ${o.on ?? 'Its commit'} holds ${String(n)} ${n === 1 ? 'commit' : 'commits'} ${o.expected} does not; it is left as it is.` : '';
  return `${head}${held}`;
}

/**
 * ADR-0049 amendment 3: a worker stops an effect (a commit, a worktree, a save, an integration, a
 * mirror) because a checkout of the run is not on its branch. The engine records `EffectFailed`
 * with `offBranch`, so the step halts naming it and offers to put the checkout back.
 */
export class CheckoutOffBranch extends Error {
  constructor(
    readonly offBranch: OffBranch,
    folder: 'checkout' | 'worktree' = 'checkout',
  ) {
    super(offBranchWhy(offBranch, undefined, folder));
    this.name = 'CheckoutOffBranch';
  }
}
