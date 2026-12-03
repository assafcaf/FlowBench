/**
 * The run kit as the server sees it: an injectable `fb.sh` runner. The launch runs the harness's
 * preflight with it before a run starts; runs themselves are the engine's (docs/cutover-spec.md).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { fbBash } from '@flowbench/kit/node';
import { installEngine } from './engine.js';

export interface FbResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** How long one fb.sh call may take, and what stops it early. */
export interface FbOptions {
  /** Milliseconds before the call is stopped; 0 = no limit. Default FB_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Stops the call (and everything it started) when aborted. */
  signal?: AbortSignal;
  /** Where the call runs, when not the checkout itself (an agent's own worktree: a check reads its files there). */
  cwd?: string;
}

/** Runs fb.sh `<args>` for the dressed checkout `folder` (cwd); stdin is written when given. */
export type Fb = (folder: string, args: string[], stdin?: string, opts?: FbOptions) => Promise<FbResult>;

/** The limit for fb.sh's own bookkeeping calls.  */
export const FB_TIMEOUT_MS = 60_000;

/**
 * Stop a process and everything it started. Windows: taskkill /T walks the process tree (Git
 * Bash's children are real Windows processes). Elsewhere: SIGTERM, which fb.sh traps to stop the
 * script it runs (a script runs in its own process group), then SIGKILL if it is still there.
 */
export function stopTree(p: ChildProcess): void {
  if (p.exitCode !== null || p.signalCode !== null || p.pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => p.kill());
    return;
  }
  p.kill('SIGTERM');
  const hard = setTimeout(() => p.kill('SIGKILL'), 5_000);
  hard.unref();
  p.once('close', () => clearTimeout(hard));
}

/**
 * The real runner: the app's own engine (engine.ts), never the copy dressed into the repo, run on
 * the checkout's harness (FLOWBENCH_HARNESS); bash is Git Bash on Windows, never WSL's.
 */
export const shellFb: Fb = (folder, args, stdin, opts = {}) =>
  new Promise((resolve) => {
    let bash: string;
    let engine: string;
    try {
      bash = fbBash();
      engine = installEngine(folder);
    } catch (e) {
      resolve({ code: 127, stdout: '', stderr: `fb.sh: ${(e as Error).message}\n` });
      return;
    }
    const env = { ...process.env, FLOWBENCH_HARNESS: join(folder, '.flowbench') };
    const p = spawn(bash, [engine, ...args], { cwd: opts.cwd ?? folder, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const limit = opts.timeoutMs ?? FB_TIMEOUT_MS;
    const timer = limit > 0 ? setTimeout(() => stopTree(p), limit) : undefined;
    const onAbort = () => stopTree(p);
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    p.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
    p.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
    p.on('error', (e) => {
      done();
      resolve({ code: 127, stdout, stderr: `${stderr}${e.message}` });
    });
    p.on('close', (code) => {
      done();
      resolve({ code: code ?? 1, stdout, stderr });
    });
    p.stdin.end(stdin ?? '');
  });

