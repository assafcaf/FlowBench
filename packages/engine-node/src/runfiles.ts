/**
 * FlowBench's run files on a branch of the run (ADR-0049 amendment 2): what breaks the invariant,
 * and the stop that names it.
 */
import { RUN_FILES_NAMED, type RunFilesTracked } from '@flowbench/contracts';
import { RunFilesOnBranch } from '@flowbench/engine';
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

