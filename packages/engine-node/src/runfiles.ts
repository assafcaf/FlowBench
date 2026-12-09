/**
 * The run's invariants on its branches: FlowBench's run files on none of them (ADR-0049 amendment 2),
 * and each checkout of the run on its own branch (amendment 3): what breaks each, and the stop that
 * names it.
 */
import { RUN_FILES_NAMED, type OffBranch, type RunFilesTracked } from '@flowbench/contracts';
import { CheckoutOffBranch, RunFilesOnBranch } from '@flowbench/engine';
import { git as machineGit, gitOk, type Git } from './git.js';

/**
 * ADR-0049 amendment 2, the one invariant: no path under `.work/` (FlowBench's own) is tracked on a
 * branch of the run that the run's base did not track. Ignoring `.work/` keeps it out of an
 * ordinary commit; `git add -f` beats that, so the engine checks the branch itself, after each turn,
 * before it integrates or adds a worktree, and before it mirrors the run branch. Answers what
 * breaks it on `ref` of the repository at `dir` (named `branch`), or undefined, with every path in `all`.
 */
export async function runFilesOn(dir: string, base: string, ref: string, branch: string, git: Git = machineGit): Promise<(RunFilesTracked & { all: string[] }) | undefined> {
  const list = async (r: string) => (await gitOk(git, dir, ['ls-tree', '-r', '-z', '--full-tree', '--name-only', r, '--', '.work'], `Could not list what ${r} tracks under .work/ in ${dir}`)).split('\0').filter(Boolean);
  const before = new Set(await list(base));
  const all = (await list(ref)).filter((p) => !before.has(p));
  if (!all.length) return undefined;
  const added = await gitOk(git, dir, ['log', '--format=%H', '--diff-filter=A', '--reverse', `${base}..${ref}`, '--', ...all.slice(0, RUN_FILES_NAMED)], `Could not find the commit that added ${all[0] ?? ''} on ${branch}`);
  const commit = added.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? (await gitOk(git, dir, ['rev-parse', ref], `Could not read ${ref}`)).trim();
  return { branch, commit, paths: all.slice(0, RUN_FILES_NAMED), ...(all.length > RUN_FILES_NAMED ? { more: all.length - RUN_FILES_NAMED } : {}), all };
}

/** `runFilesOn` as the contract carries it: without the full list. */
export const named = (t: RunFilesTracked & { all: string[] }): RunFilesTracked => ({ branch: t.branch, commit: t.commit, paths: t.paths, ...(t.more !== undefined ? { more: t.more } : {}) });

/** Stops the effect when `ref` breaks the invariant (`runFilesOn`): the step halts naming the files (ADR-0049 amendment 2). */
export async function holdRunFiles(dir: string, base: string, ref: string, branch: string, git: Git = machineGit): Promise<void> {
  const t = await runFilesOn(dir, base, ref, branch, git);
  if (t !== undefined) throw new RunFilesOnBranch(named(t));
}


/**
 * ADR-0049 amendment 3: where the checkout at `dir` is when it is not on `expected` (its branch, or
 * undefined when it is), with how many commits HEAD holds that `expected` does not.
 */
export async function offBranchOf(dir: string, expected: string, git: Git = machineGit): Promise<OffBranch | undefined> {
  const on = (await gitOk(git, dir, ['rev-parse', '--abbrev-ref', 'HEAD'], `Could not read the branch of ${dir}`)).trim();
  if (on === expected) return undefined;
  const commits = Number((await gitOk(git, dir, ['rev-list', '--count', 'HEAD', '--not', `refs/heads/${expected}`, '--'], `Could not count the commits ${dir} holds that ${expected} does not`)).trim());
  return { expected, ...(on && on !== 'HEAD' ? { on } : {}), commits };
}

/**
 * Stops the effect when the checkout at `dir` is not on `expected` (`offBranchOf`): before the
 * engine commits, adds a worktree, integrates or mirrors from it, so nothing lands on a branch the
 * run does not own, and nothing on the other branch is silently left out (ADR-0049 amendment 3).
 */
export async function holdBranch(dir: string, expected: string, git: Git = machineGit, folder: 'checkout' | 'worktree' = 'checkout'): Promise<void> {
  const o = await offBranchOf(dir, expected, git);
  if (o !== undefined) throw new CheckoutOffBranch(o, folder);
}
