/**
 * Git for the workspace worker: one command, never blocking the engine process (review F5), bounded
 * in time and in output (W9), read into a result or a named failure (standard R6). Reading how a git
 * process ended is a pure function, so every way it can end is proven by a test, not only the ones a
 * real repository can be made to show.
 */
import { spawn } from 'node:child_process';
import { asError } from './fail.js';
import { killTree, machineControl, type ProcessControl } from './process.js';

/** The longest one git command may take (bound W9). */
export const GIT_TIMEOUT_MS = 120_000;
/** The most one git command may print, on stdout and stderr together (bound W9). */
export const GIT_OUTPUT_LIMIT = 16 << 20;

/** A git command's words: the subcommand, then its arguments. */
export type GitArgs = readonly [string, ...string[]];

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * What runs a git command in a folder. The workspace takes one, so a test can stand in for a git
 * that fails. `signal`: the effect was given up (Stop, or `join: first` met by another copy): end
 * git at once.
 */
export type Git = (cwd: string, args: GitArgs, signal?: AbortSignal) => Promise<GitResult>;

/** How a git process ended. */
export interface GitEnd {
  /** It could not start (no git, no folder). */
  startError?: Error;
  /** It ran past its time and was ended. */
  timedOut: boolean;
  /** It printed past its bound and was ended. */
  overflowed: boolean;
  /** Its effect was given up, and it was ended. */
  stopped?: boolean;
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** A git process's end as a result. Not starting, running past a bound, or a signal is a failure, never a result. */
export function gitResult(end: GitEnd, cwd: string, args: GitArgs, bounds: { timeoutMs: number; outputLimit: number }): GitResult {
  const what = `git ${args[0]} in ${cwd}`;
  if (end.startError !== undefined) throw new Error(`${what} could not run: ${end.startError.message}`);
  if (end.stopped === true) throw new Error('Stopped.');
  if (end.timedOut) throw new Error(`${what} ran past ${String(bounds.timeoutMs / 1000)} s and was ended.`);
  if (end.overflowed) throw new Error(`${what} printed more than ${String(bounds.outputLimit)} bytes and was ended.`);
  if (end.status === null) throw new Error(`${what} was ended by ${end.signal ?? 'a signal Node did not name'}.`);
  return { code: end.status, stdout: end.stdout, stderr: end.stderr };
}

/**
 * Run git without blocking, within `bounds` (this machine's git uses GIT_TIMEOUT_MS and
 * GIT_OUTPUT_LIMIT). Past a bound, git is killed and the command fails saying which bound.
 */
export function runGit(cwd: string, args: GitArgs, bounds: { timeoutMs: number; outputLimit: number; signal?: AbortSignal }, ctl: ProcessControl = machineControl): Promise<GitResult> {
  return new Promise((done, fail) => {
    if (bounds.signal?.aborted === true) {
      fail(new Error('Stopped.'));
      return;
    }
    // its own process group, so ending it ends what it started too (a hook, an alias)
    const p = spawn('git', args, { cwd, windowsHide: true, detached: ctl.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let startError: Error | undefined;
    let timedOut = false;
    let overflowed = false;
    let stopped = false;
    let settled = false;
    const answer = (f: () => GitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bounds.signal?.removeEventListener('abort', onAbort);
      try {
        done(f());
      } catch (e) {
        fail(asError(e));
      }
    };
    // past a bound: end git and what it started; its output is let go, so the answer never waits on
    // a child that still holds it. A failure to end it is the answer.
    const stop = () => {
      killTree(p.pid, (e) => {
        answer(() => {
          throw new Error(`git ${args[0]} in ${cwd} ran past a bound and could not be ended: ${e.message}`);
        });
      }, ctl);
      p.stdout.destroy();
      p.stderr.destroy();
    };
    const take = (into: Buffer[]) => (d: Buffer) => {
      size += d.length;
      if (size <= bounds.outputLimit) into.push(d);
      else {
        // stop() lets go of both outputs at once, so no more output arrives after this
        overflowed = true;
        stop();
      }
    };
    p.stdout.on('data', take(out));
    p.stderr.on('data', take(err));
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, bounds.timeoutMs);
    const onAbort = () => {
      stopped = true;
      stop();
    };
    bounds.signal?.addEventListener('abort', onAbort);
    p.on('error', (e) => {
      startError ??= e;
    });
    // 'close' comes after 'error' too (Node ends every spawned process with it), once its output has ended
    p.on('close', (status, signal) => {
      answer(() => gitResult({ ...(startError !== undefined ? { startError } : {}), timedOut, overflowed, stopped, status, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }, cwd, args, bounds));
    });
  });
}

/** This machine's git, bounded by GIT_TIMEOUT_MS and GIT_OUTPUT_LIMIT. */
export const git: Git = (cwd, args, signal) => runGit(cwd, args, { timeoutMs: GIT_TIMEOUT_MS, outputLimit: GIT_OUTPUT_LIMIT, ...(signal !== undefined ? { signal } : {}) });

/** The last line of a text, or the text when it has one line. */
const lastLine = (t: string): string => t.trim().replace(/^[\s\S]*\n/, '');

/** What git said about a failure: the last line of its errors, else of its output, else its exit code. */
export function gitSaid(r: GitResult): string {
  return lastLine(r.stderr) || lastLine(r.stdout) || `git exited ${String(r.code)}`;
}

/** Git, which must succeed: its output, or an error that says `what` failed and what git said. */
export async function gitOk(run: Git, cwd: string, args: GitArgs, what: string): Promise<string> {
  const r = await run(cwd, args);
  if (r.code !== 0) throw new Error(`${what}: ${gitSaid(r)}`);
  return r.stdout;
}
