/**
 * Git for the workspace worker: one command, with a time bound, read into a result or a named
 * failure (standard R6). Reading what `spawnSync` gave back is a pure function, so every way a git
 * command can end is proven by a test, not only the ones a real repository can be made to show.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

/** The longest one git command may take (bound W9). */
export const GIT_TIMEOUT_MS = 120_000;

/** A git command's words: the subcommand, then its arguments. */
export type GitArgs = readonly [string, ...string[]];

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** What runs a git command in a folder. The workspace takes one, so a test can stand in for a git that fails. */
export type Git = (cwd: string, args: GitArgs) => GitResult;

/** How a git process ended, as `spawnSync` reports it. */
export type GitEnd = Pick<SpawnSyncReturns<string>, 'error' | 'status' | 'signal' | 'stdout' | 'stderr'>;

/**
 * A git process's end as a result. It is a failure, never a result, when git could not start,
 * ran past its bound (Node reports that as the error ETIMEDOUT), or was ended by a signal.
 */
export function gitResult(end: GitEnd, cwd: string, args: GitArgs): GitResult {
  const what = `git ${args[0]} in ${cwd}`;
  if (end.error !== undefined) {
    if ('code' in end.error && end.error.code === 'ETIMEDOUT') throw new Error(`${what} ran past ${String(GIT_TIMEOUT_MS / 1000)} s and was ended.`);
    throw new Error(`${what} could not run: ${end.error.message}`);
  }
  if (end.status === null) throw new Error(`${what} was ended by ${end.signal ?? 'a signal Node did not name'}.`);
  return { code: end.status, stdout: end.stdout, stderr: end.stderr };
}

/** Run git on this machine, bounded by GIT_TIMEOUT_MS. */
export const git: Git = (cwd, args) => gitResult(spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS }), cwd, args);

/** The last line of a text, or the text when it has one line. */
const lastLine = (t: string): string => t.trim().replace(/^[\s\S]*\n/, '');

/** What git said about a failure: the last line of its errors, else of its output, else its exit code. */
export function gitSaid(r: GitResult): string {
  return lastLine(r.stderr) || lastLine(r.stdout) || `git exited ${String(r.code)}`;
}

/** Git, which must succeed: its output, or an error that says `what` failed and what git said. */
export function gitOk(run: Git, cwd: string, args: GitArgs, what: string): string {
  const r = run(cwd, args);
  if (r.code !== 0) throw new Error(`${what}: ${gitSaid(r)}`);
  return r.stdout;
}
